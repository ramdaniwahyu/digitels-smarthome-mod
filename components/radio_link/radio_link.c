#include "radio_link.h"

#include <string.h>
#include <stdio.h>
#include <stdlib.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"

#include "esp_log.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_netif.h"

#include "crypto_port.h"

#define TAG "RADIO"

#define RADIO_TX_QUEUE_LEN      64
#define RADIO_RX_QUEUE_LEN      32
#define RADIO_QUEUE_WAIT_MS     80
#define RADIO_LOW_QUEUE_WAIT_MS 0
#define RADIO_SEND_STUCK_MS     500
#define RADIO_COALESCE_SLOTS    24
#define RADIO_COALESCE_KEY_LEN  32

typedef struct {
    uint8_t mac[6];
    char payload[256];
    char coalesce_key[RADIO_COALESCE_KEY_LEN];
    uint32_t coalesce_seq;
    bool coalesced;
    bool high_priority;
} radio_tx_item_t;

typedef struct {
    uint8_t mac[6];
    uint8_t data[256];
    int len;
} radio_rx_item_t;

static QueueHandle_t s_tx_queue = NULL;
static QueueHandle_t s_tx_prio_queue = NULL;
static QueueHandle_t s_rx_queue = NULL;
static TaskHandle_t s_tx_task_handle = NULL;
static portMUX_TYPE s_coalesce_mux = portMUX_INITIALIZER_UNLOCKED;

typedef struct {
    bool used;
    bool queued;
    uint8_t mac[6];
    char key[RADIO_COALESCE_KEY_LEN];
    char payload[256];
    uint32_t seq;
} radio_coalesce_slot_t;

static radio_coalesce_slot_t s_coalesce[RADIO_COALESCE_SLOTS];

static volatile bool s_ready_to_send = true;
static radio_rx_handler_t s_rx_handler = NULL;
static uint8_t s_current_channel = 1;
static bool s_wifi_ready = false;
static bool s_espnow_ready = false;
static bool s_pure_mode = false;

// WiFi connectivity state for suppressing logs during disconnect
static bool s_wifi_connected = true;
static bool s_wifi_offline_logged = false;
static uint32_t s_fail_count_since_offline = 0;

static bool ensure_peer_registered(const uint8_t *mac) {
    if (!mac || !s_espnow_ready) return false;
    if (esp_now_is_peer_exist(mac)) return true;

    esp_now_peer_info_t peer;
    memset(&peer, 0, sizeof(peer));
    memcpy(peer.peer_addr, mac, 6);
    // Use specific channel instead of wildcard (0) for better reliability during channel switches
    peer.channel = s_current_channel;
    peer.ifidx = WIFI_IF_STA;
    peer.encrypt = false;

    esp_err_t err = esp_now_add_peer(&peer);
    if (err == ESP_OK) return true;
    if (err == ESP_ERR_ESPNOW_EXIST) return true;

    ESP_LOGW(TAG, "add peer %02X:%02X:%02X:%02X:%02X:%02X gagal: %d",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], err);
    return false;
}

static const char *send_err_name(esp_err_t err) {
    switch (err) {
        case ESP_ERR_ESPNOW_NOT_INIT: return "NOT_INIT";
        case ESP_ERR_ESPNOW_ARG: return "ARG";
        case ESP_ERR_ESPNOW_NO_MEM: return "NO_MEM";
        case ESP_ERR_ESPNOW_FULL: return "FULL";
        case ESP_ERR_ESPNOW_NOT_FOUND: return "NOT_FOUND";
        case ESP_ERR_ESPNOW_EXIST: return "EXIST";
        default: return "UNKNOWN";
    }
}

static uint32_t now_ms(void) {
    return (uint32_t)(xTaskGetTickCount() * portTICK_PERIOD_MS);
}

uint32_t radio_link_now_ms(void) {
    return now_ms();
}

static void wifi_init_pure(void) {
    // Pure ESP-NOW mode: minimal initialization without TCP/IP stack
    // This avoids interference with ESP-NOW channel during gateway communication
    if (s_wifi_ready) return;

    // Create event loop for WiFi events (needed by esp_wifi_start)
    // But WITHOUT TCP/IP stack initialization
    ESP_ERROR_CHECK(esp_event_loop_create_default());

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));

    s_wifi_ready = true;
    ESP_LOGI(TAG, "WiFi PURE mode: ESP-NOW only, no TCP/IP stack");
}

static void wait_ready_to_send(void) {
    uint32_t start = now_ms();

    while (!s_ready_to_send) {
        if ((now_ms() - start) > RADIO_SEND_STUCK_MS) {
            ESP_LOGW(TAG, "send callback timeout, radio tx state dipulihkan");
            s_ready_to_send = true;
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}

// Non-blocking wait with timeout - returns true if ready, false if timeout
static bool wait_ready_to_send_timeout(uint32_t timeout_ms) {
    uint32_t start = now_ms();

    while (!s_ready_to_send) {
        uint32_t elapsed = now_ms() - start;
        if (elapsed > timeout_ms) {
            ESP_LOGD(TAG, "send wait timeout after %ums", elapsed);
            return false;
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    return true;
}

static void wifi_init_once(void) {
    if (s_wifi_ready) return;

    // Use pure mode if already set (no TCP/IP stack)
    if (s_pure_mode) {
        wifi_init_pure();
        return;
    }

    esp_netif_init();
    esp_event_loop_create_default();
    esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    esp_wifi_init(&cfg);
    esp_wifi_set_mode(WIFI_MODE_STA);
    esp_wifi_start();
    esp_wifi_set_ps(WIFI_PS_NONE);

    s_wifi_ready = true;
}

static bool set_channel(uint8_t channel) {
    if (!s_wifi_ready) wifi_init_once();

    uint8_t primary;
    wifi_second_chan_t second;
    if (esp_wifi_get_channel(&primary, &second) == ESP_OK) {
        if (primary == channel) return true;
    }

    esp_err_t err = esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
    return err == ESP_OK;
}

bool radio_link_set_channel(uint8_t channel) {
    s_current_channel = channel;
    return set_channel(channel);
}

static int find_coalesce_slot_locked(const uint8_t *mac, const char *key, int *free_slot) {
    int free_idx = -1;
    for (int i = 0; i < RADIO_COALESCE_SLOTS; i++) {
        if (s_coalesce[i].used &&
            memcmp(s_coalesce[i].mac, mac, 6) == 0 &&
            strcmp(s_coalesce[i].key, key) == 0) {
            if (free_slot) *free_slot = -1;
            return i;
        }
        if (free_idx < 0 && !s_coalesce[i].used) {
            free_idx = i;
        }
    }
    if (free_slot) *free_slot = free_idx;
    return -1;
}

static bool enqueue_tx_item(const radio_tx_item_t *item) {
    if (!item || !s_tx_queue || !s_tx_prio_queue) return false;

    bool ok;
    if (item->coalesced) {
        ok = item->high_priority
            ? xQueueSendToFront(s_tx_prio_queue, item, pdMS_TO_TICKS(RADIO_QUEUE_WAIT_MS)) == pdPASS
            : xQueueSend(s_tx_queue, item, pdMS_TO_TICKS(RADIO_QUEUE_WAIT_MS)) == pdPASS;
    } else if (item->high_priority) {
        ok = xQueueSend(s_tx_prio_queue, item, pdMS_TO_TICKS(RADIO_QUEUE_WAIT_MS)) == pdPASS;
    } else {
        ok = xQueueSend(s_tx_queue, item, pdMS_TO_TICKS(RADIO_LOW_QUEUE_WAIT_MS)) == pdPASS;
    }

    if (ok && s_tx_task_handle) xTaskNotifyGive(s_tx_task_handle);
    return ok;
}

uint8_t radio_link_current_channel(void) {
    return s_current_channel;
}

void radio_link_set_wifi_connected(bool connected) {
    if (s_wifi_connected != connected) {
        s_wifi_connected = connected;
        if (!connected) {
            s_fail_count_since_offline = 0;
            s_wifi_offline_logged = false;
            ESP_LOGI(TAG, "WiFi offline - ESP-NOW fail logs silenced");
        } else {
            s_wifi_offline_logged = false;
            ESP_LOGI(TAG, "WiFi online - ESP-NOW fail logs normal");
        }
    }
}

static void espnow_deinit_safe(void) {
    if (s_espnow_ready) {
        esp_now_deinit();
        s_espnow_ready = false;
        s_ready_to_send = false;  // Not ready until ESP-NOW is reinitialized
    }
}

static void tx_task(void *arg) {
    radio_tx_item_t item;
    while (1) {
        if (xQueueReceive(s_tx_prio_queue, &item, 0) != pdPASS &&
            xQueueReceive(s_tx_queue, &item, 0) != pdPASS) {
            ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(20));
            continue;
        }

        if (item.coalesced) {
            taskENTER_CRITICAL(&s_coalesce_mux);
            radio_coalesce_slot_t *slot = NULL;
            for (int i = 0; i < RADIO_COALESCE_SLOTS; i++) {
                if (s_coalesce[i].used &&
                    memcmp(s_coalesce[i].mac, item.mac, 6) == 0 &&
                    strcmp(s_coalesce[i].key, item.coalesce_key) == 0) {
                    slot = &s_coalesce[i];
                    break;
                }
            }
            if (!slot) {
                taskEXIT_CRITICAL(&s_coalesce_mux);
                continue;
            }
            strncpy(item.payload, slot->payload, sizeof(item.payload) - 1);
            item.payload[sizeof(item.payload) - 1] = '\0';
            item.coalesce_seq = slot->seq;
            taskEXIT_CRITICAL(&s_coalesce_mux);
        }

        uint8_t out[256];
        int len = crypto_port_encrypt_padded(item.payload, out, sizeof(out));
        if (len <= 0) {
            ESP_LOGW(TAG, "payload queue gagal dienkripsi len=%u coalesced=%d",
                     (unsigned)strlen(item.payload), item.coalesced ? 1 : 0);
            if (item.coalesced) {
                taskENTER_CRITICAL(&s_coalesce_mux);
                for (int i = 0; i < RADIO_COALESCE_SLOTS; i++) {
                    if (s_coalesce[i].used &&
                        memcmp(s_coalesce[i].mac, item.mac, 6) == 0 &&
                        strcmp(s_coalesce[i].key, item.coalesce_key) == 0 &&
                        s_coalesce[i].seq == item.coalesce_seq) {
                        s_coalesce[i].queued = false;
                        break;
                    }
                }
                taskEXIT_CRITICAL(&s_coalesce_mux);
            }
            continue;
        }

        wait_ready_to_send();

        if (!ensure_peer_registered(item.mac)) {
            if (item.coalesced) {
                taskENTER_CRITICAL(&s_coalesce_mux);
                for (int i = 0; i < RADIO_COALESCE_SLOTS; i++) {
                    if (s_coalesce[i].used &&
                        memcmp(s_coalesce[i].mac, item.mac, 6) == 0 &&
                        strcmp(s_coalesce[i].key, item.coalesce_key) == 0 &&
                        s_coalesce[i].seq == item.coalesce_seq) {
                        s_coalesce[i].queued = false;
                        break;
                    }
                }
                taskEXIT_CRITICAL(&s_coalesce_mux);
            }
            continue;
        }

        s_ready_to_send = false;
        esp_err_t err = esp_now_send(item.mac, out, len);
        ESP_LOGD(TAG, "ESP-NOW TX: %02X:%02X:%02X:%02X:%02X:%02X len=%d result=%d",
                 item.mac[0], item.mac[1], item.mac[2], item.mac[3], item.mac[4], item.mac[5],
                 len, err);
        if (err == ESP_ERR_ESPNOW_NOT_FOUND && ensure_peer_registered(item.mac)) {
            err = esp_now_send(item.mac, out, len);
            ESP_LOGD(TAG, "ESP-NOW TX retry: %02X:%02X:%02X:%02X:%02X:%02X result=%d",
                     item.mac[0], item.mac[1], item.mac[2], item.mac[3], item.mac[4], item.mac[5], err);
        }
        if (err != ESP_OK) {
            s_ready_to_send = true;
            ESP_LOGW(TAG, "esp_now_send %02X:%02X:%02X:%02X:%02X:%02X gagal: %d %s",
                     item.mac[0], item.mac[1], item.mac[2], item.mac[3], item.mac[4], item.mac[5],
                     err, send_err_name(err));
        }

        if (item.coalesced) {
            taskENTER_CRITICAL(&s_coalesce_mux);
            radio_coalesce_slot_t *slot = NULL;
            for (int i = 0; i < RADIO_COALESCE_SLOTS; i++) {
                if (s_coalesce[i].used &&
                    memcmp(s_coalesce[i].mac, item.mac, 6) == 0 &&
                    strcmp(s_coalesce[i].key, item.coalesce_key) == 0) {
                    slot = &s_coalesce[i];
                    break;
                }
            }
            if (slot) {
                bool needs_retry = slot->seq != item.coalesce_seq;
                slot->queued = needs_retry;
                if (needs_retry) {
                    radio_tx_item_t retry = item;
                    retry.coalesce_seq = slot->seq;
                    taskEXIT_CRITICAL(&s_coalesce_mux);
                    if (!enqueue_tx_item(&retry)) {
                        taskENTER_CRITICAL(&s_coalesce_mux);
                        if (slot->seq == retry.coalesce_seq) slot->queued = false;
                        taskEXIT_CRITICAL(&s_coalesce_mux);
                    }
                    continue;
                }
                slot->queued = false;
            }
            taskEXIT_CRITICAL(&s_coalesce_mux);
        }
    }
}

static void rx_task(void *arg) {
    radio_rx_item_t item;
    char json_str[256];

    while (1) {
        if (xQueueReceive(s_rx_queue, &item, portMAX_DELAY) == pdPASS) {
            int n = crypto_port_decrypt_padded(item.data, item.len, json_str, sizeof(json_str));
            if (n > 0 && s_rx_handler) {
                s_rx_handler(item.mac, json_str);
            }
        }
    }
}

static void IRAM_ATTR on_send_cb(const esp_now_send_info_t *tx_info, esp_now_send_status_t status) {
    if (status == ESP_NOW_SEND_SUCCESS) {
        ESP_LOGD(TAG, "ESP-NOW CB: SUCCESS %02X:%02X:%02X:%02X:%02X:%02X",
                 tx_info->src_addr[0], tx_info->src_addr[1], tx_info->src_addr[2],
                 tx_info->src_addr[3], tx_info->src_addr[4], tx_info->src_addr[5]);
    } else {
        if (!s_wifi_connected) {
            // When WiFi is offline, log only once and count failures silently
            if (!s_wifi_offline_logged) {
                ESP_LOGW(TAG, "ESP-NOW CB: FAIL %02X:%02X:%02X:%02X:%02X:%02X (WiFi offline - fails silenced)",
                         tx_info->src_addr[0], tx_info->src_addr[1], tx_info->src_addr[2],
                         tx_info->src_addr[3], tx_info->src_addr[4], tx_info->src_addr[5]);
                s_wifi_offline_logged = true;
            }
            s_fail_count_since_offline++;
        } else {
            ESP_LOGW(TAG, "ESP-NOW CB: FAIL %02X:%02X:%02X:%02X:%02X:%02X",
                     tx_info->src_addr[0], tx_info->src_addr[1], tx_info->src_addr[2],
                     tx_info->src_addr[3], tx_info->src_addr[4], tx_info->src_addr[5]);
        }
    }
    s_ready_to_send = true;
}

static void IRAM_ATTR on_recv_cb(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
    if (!info || !data || len <= 0 || len > 256) return;
    if (!s_rx_queue) return;

    // Debug: log received ESP-NOW data
    ESP_LOGD(TAG, "ESP-NOW recv %d bytes from %02x:%02x:%02x:%02x:%02x:%02x",
             len, info->src_addr[0], info->src_addr[1], info->src_addr[2],
             info->src_addr[3], info->src_addr[4], info->src_addr[5]);

    radio_rx_item_t item;
    memcpy(item.mac, info->src_addr, 6);
    memcpy(item.data, data, len);
    item.len = len;

    BaseType_t hp = pdFALSE;
    if (xQueueSendFromISR(s_rx_queue, &item, &hp) != pdPASS) {
        radio_rx_item_t dropped;
        (void)xQueueReceiveFromISR(s_rx_queue, &dropped, &hp);
        (void)xQueueSendFromISR(s_rx_queue, &item, &hp);
    }
    if (hp == pdTRUE) {
        portYIELD_FROM_ISR();
    }
}

static bool espnow_init_on_current_channel(void) {
    espnow_deinit_safe();

    if (esp_now_init() != ESP_OK) {
        ESP_LOGE(TAG, "esp_now_init gagal");
        return false;
    }

    if (esp_now_register_send_cb(on_send_cb) != ESP_OK) {
        ESP_LOGE(TAG, "register send cb gagal");
        esp_now_deinit();
        return false;
    }

    if (esp_now_register_recv_cb(on_recv_cb) != ESP_OK) {
        ESP_LOGE(TAG, "register recv cb gagal");
        esp_now_deinit();
        return false;
    }

    s_espnow_ready = true;
    s_ready_to_send = true;  // Ready to send after ESP-NOW is initialized
    return true;
}

bool radio_link_init(uint8_t channel, radio_rx_handler_t handler) {
    s_rx_handler = handler;
    s_current_channel = channel;

    wifi_init_once();

    if (!set_channel(channel)) {
        ESP_LOGE(TAG, "set channel gagal: %u", channel);
        return false;
    }

    if (!espnow_init_on_current_channel()) {
        return false;
    }

    if (!s_tx_queue) {
        s_tx_queue = xQueueCreate(RADIO_TX_QUEUE_LEN, sizeof(radio_tx_item_t));
    }
    if (!s_tx_prio_queue) {
        s_tx_prio_queue = xQueueCreate(RADIO_TX_QUEUE_LEN, sizeof(radio_tx_item_t));
    }
    if (!s_rx_queue) {
        s_rx_queue = xQueueCreate(RADIO_RX_QUEUE_LEN, sizeof(radio_rx_item_t));
    }

    static bool tasks_started = false;
    if (!tasks_started) {
        xTaskCreate(tx_task, "radio_tx", 4096, NULL, 6, &s_tx_task_handle);
        xTaskCreate(rx_task, "radio_rx", 4096, NULL, 5, NULL);
        tasks_started = true;
    }

    ESP_LOGD(TAG, "radio_link init OK ch=%u", channel);
    return true;
}

bool radio_link_init_pure(uint8_t channel, radio_rx_handler_t handler) {
    s_pure_mode = true;
    s_rx_handler = handler;
    s_current_channel = channel;

    // Use pure WiFi init (no TCP/IP stack) for ESP-NOW only
    wifi_init_pure();

    if (!set_channel(channel)) {
        ESP_LOGE(TAG, "set channel gagal: %u", channel);
        return false;
    }

    if (!espnow_init_on_current_channel()) {
        return false;
    }

    if (!s_tx_queue) {
        s_tx_queue = xQueueCreate(RADIO_TX_QUEUE_LEN, sizeof(radio_tx_item_t));
    }
    if (!s_tx_prio_queue) {
        s_tx_prio_queue = xQueueCreate(RADIO_TX_QUEUE_LEN, sizeof(radio_tx_item_t));
    }
    if (!s_rx_queue) {
        s_rx_queue = xQueueCreate(RADIO_RX_QUEUE_LEN, sizeof(radio_rx_item_t));
    }

    static bool tasks_started = false;
    if (!tasks_started) {
        xTaskCreate(tx_task, "radio_tx", 4096, NULL, 6, &s_tx_task_handle);
        xTaskCreate(rx_task, "radio_rx", 4096, NULL, 5, NULL);
        tasks_started = true;
    }

    ESP_LOGI(TAG, "radio_link PURE init OK ch=%u (ESP-NOW only, no WiFi stack)", channel);
    return true;
}

bool radio_link_restart(uint8_t channel) {
    s_current_channel = channel;

    wifi_init_once();

    espnow_deinit_safe();

    vTaskDelay(pdMS_TO_TICKS(10));

    if (!set_channel(channel)) {
        ESP_LOGE(TAG, "restart set channel gagal: %u", channel);
        return false;
    }

    if (!espnow_init_on_current_channel()) {
        return false;
    }

    ESP_LOGD(TAG, "radio_link restart OK ch=%u", channel);
    return true;
}

bool radio_link_add_peer(const uint8_t *mac) {
    return ensure_peer_registered(mac);
}

bool radio_link_remove_peer(const uint8_t *mac) {
    if (!mac) return false;
    if (!esp_now_is_peer_exist(mac)) return true;

    return esp_now_del_peer(mac) == ESP_OK;
}

// Remove all registered peers
void radio_link_remove_all_peers(void) {
    ESP_LOGW(TAG, "radio_link: removing all peers");

    // Clear all ESP-NOW peers by deinit/reinit
    esp_now_deinit();
    esp_err_t err = esp_now_init();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "ESP-NOW re-init failed: %s", esp_err_to_name(err));
        return;
    }

    // Restore broadcast peer
    uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
    ensure_peer_registered(bcast);

    ESP_LOGW(TAG, "radio_link: all peers removed");
}

// Refresh all registered peers - call after channel switch for reliable re-registration
// Note: ESP-NOW doesn't expose peer enumeration API, so we just ensure the
// next send will re-register peers with correct channel
void radio_link_refresh_all_peers(void) {
    if (!s_espnow_ready) return;

    ESP_LOGI(TAG, "Peer refresh: peers will be re-registered with channel %u on next send", s_current_channel);

    // Since ESP-NOW doesn't provide peer enumeration, we rely on ensure_peer_registered
    // which is called on every send. It will use the current channel.
    // The key fix is in ensure_peer_registered: it now uses s_current_channel
    // instead of 0 (wildcard), ensuring correct channel binding.
}

bool radio_link_send_direct(const uint8_t *mac, const char *payload) {
    if (!mac || !payload) return false;

    uint8_t out[256];
    int len = crypto_port_encrypt_padded(payload, out, sizeof(out));
    if (len <= 0) {
        ESP_LOGW(TAG, "payload direct gagal dienkripsi len=%u", (unsigned)strlen(payload));
        return false;
    }

    wait_ready_to_send();

    if (!ensure_peer_registered(mac)) return false;

    s_ready_to_send = false;
    esp_err_t err = esp_now_send(mac, out, len);
    if (err == ESP_ERR_ESPNOW_NOT_FOUND && ensure_peer_registered(mac)) {
        err = esp_now_send(mac, out, len);
    }
    if (err != ESP_OK) {
        s_ready_to_send = true;
        ESP_LOGW(TAG, "send direct %02X:%02X:%02X:%02X:%02X:%02X gagal: %d %s",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], err, send_err_name(err));
        return false;
    }

    return true;
}

bool radio_link_send_queued(const uint8_t *mac, const char *payload, bool high_priority) {
    if (!mac || !payload || !s_tx_queue || !s_tx_prio_queue) return false;

    radio_tx_item_t item;
    memset(&item, 0, sizeof(item));
    memcpy(item.mac, mac, 6);
    strncpy(item.payload, payload, sizeof(item.payload) - 1);
    item.high_priority = high_priority;
    return enqueue_tx_item(&item);
}

bool radio_link_send_urgent(const uint8_t *mac, const char *payload) {
    if (!mac || !payload || !s_tx_prio_queue) return false;

    radio_tx_item_t item;
    memset(&item, 0, sizeof(item));
    memcpy(item.mac, mac, 6);
    strncpy(item.payload, payload, sizeof(item.payload) - 1);
    item.high_priority = true;
    return enqueue_tx_item(&item);
}

bool radio_link_send_coalesced(const uint8_t *mac, const char *payload, bool high_priority, const char *coalesce_key) {
    if (!mac || !payload || !coalesce_key || coalesce_key[0] == '\0') {
        return radio_link_send_queued(mac, payload, high_priority);
    }
    if (!s_tx_queue || !s_tx_prio_queue) return false;

    bool enqueue_needed = false;
    radio_tx_item_t item;
    memset(&item, 0, sizeof(item));
    memcpy(item.mac, mac, 6);
    strncpy(item.payload, payload, sizeof(item.payload) - 1);
    strncpy(item.coalesce_key, coalesce_key, sizeof(item.coalesce_key) - 1);
    item.high_priority = high_priority;
    item.coalesced = true;

    taskENTER_CRITICAL(&s_coalesce_mux);
    int free_slot = -1;
    int slot_idx = find_coalesce_slot_locked(mac, coalesce_key, &free_slot);
    radio_coalesce_slot_t *slot = NULL;
    if (slot_idx >= 0) {
        slot = &s_coalesce[slot_idx];
    } else if (free_slot >= 0) {
        slot = &s_coalesce[free_slot];
        memset(slot, 0, sizeof(*slot));
        slot->used = true;
        memcpy(slot->mac, mac, 6);
        strncpy(slot->key, coalesce_key, sizeof(slot->key) - 1);
        enqueue_needed = true;
    }

    if (!slot) {
        taskEXIT_CRITICAL(&s_coalesce_mux);
        return radio_link_send_queued(mac, payload, high_priority);
    }

    strncpy(slot->payload, payload, sizeof(slot->payload) - 1);
    slot->payload[sizeof(slot->payload) - 1] = '\0';
    slot->seq++;
    item.coalesce_seq = slot->seq;
    item.high_priority = high_priority || slot->queued;
    if (!slot->queued) {
        slot->queued = true;
        enqueue_needed = true;
    }
    taskEXIT_CRITICAL(&s_coalesce_mux);

    if (!enqueue_needed) return true;
    if (!enqueue_tx_item(&item)) {
        taskENTER_CRITICAL(&s_coalesce_mux);
        if (slot && slot->seq == item.coalesce_seq) {
            slot->queued = false;
        }
        taskEXIT_CRITICAL(&s_coalesce_mux);
        return false;
    }
    return true;
}
