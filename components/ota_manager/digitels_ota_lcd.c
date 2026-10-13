/**
 * @file digitels_ota_lcd.c
 * @brief LCD Pure OTA implementation
 *
 * LCD Pure berbeda dengan Gateway:
 * - Tidak punya TCP/IP stack saat boot (wifi_init_pure)
 * - Aktifkan WiFi untuk OTA
 * - Status dikirim via MQTT langsung ke broker
 * - ESP-NOW channel harus dipertahankan
 *
 * Alur OTA LCD Pure:
 * 1. Terima command dari gateway via ESP-NOW
 * 2. Aktifkan WiFi dan MQTT
 * 3. Download firmware via HTTP
 * 4. Flash ke Nextion via UART
 * 5. Pulihkan ESP-NOW channel
 */

#include "digitels_ota.h"

#include <string.h>
#include <stdlib.h>

#include "cJSON.h"
#include "esp_err.h"
#include "esp_event.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_now.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "mqtt_client.h"
#include "nvs.h"
#include "radio_link.h"

static const char *TAG = "OTA_LCD";

#define OTA_WIFI_CONNECTED_BIT  BIT0
#define OTA_WIFI_FAIL_BIT       BIT1
#define OTA_WIFI_WAIT_MS       20000
#define OTA_TASK_STACK         8192
#define OTA_DOWNLOAD_BUFFER     4096

// =============================================================================
// Internal State
// =============================================================================

static bool s_ota_running = false;
static bool s_ota_download_complete = false;
static bool s_tcpip_ready = false;
static bool s_ctx_ready = false;
static int s_node_id = 0;

static EventGroupHandle_t s_wifi_event_group = NULL;
static int s_wifi_retry = 0;
static uint8_t s_saved_espnow_channel = 0;

// Store current job URL for backend URL extraction
static char s_current_job_url[384] = {0};

// Store gateway MAC for status reporting
static uint8_t s_gw_mac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

// MQTT state
static esp_mqtt_client_handle_t s_mqtt_client = NULL;
static bool s_mqtt_connected = false;
static char s_mqtt_room_base[64] = {0};
static char s_mqtt_topic_base[128] = {0};

// Current OTA job
typedef struct {
    char url[256];
    char version[32];
    int reboot_ms;
} ota_job_t;

// Status queue for sending after ESP-NOW restores
#define OTA_STATUS_QUEUE_SIZE 8
typedef struct {
    char status[32];
    char message[128];
    int progress;
    int total_bytes;
    bool valid;
} ota_status_entry_t;
static ota_status_entry_t s_status_queue[OTA_STATUS_QUEUE_SIZE];
static int s_status_queue_count = 0;

// =============================================================================
// Public API - Gateway MAC
// =============================================================================

void digitels_ota_set_gw_mac(const uint8_t *mac) {
    if (mac) {
        memcpy(s_gw_mac, mac, 6);
        ESP_LOGI(TAG, "GW MAC set: " MACSTR, MAC2STR(mac));
    }
}

// Load gateway MAC from NVS (call this at init or before OTA)
static bool load_gw_mac_for_ota(void) {
    // Load from NVS via lcd_store
    extern bool lcd_store_load_gw_mac(uint8_t *mac_out);
    uint8_t mac[6];
    if (lcd_store_load_gw_mac(mac)) {
        memcpy(s_gw_mac, mac, 6);
        ESP_LOGI(TAG, "GW MAC loaded from NVS: " MACSTR, MAC2STR(mac));
        return true;
    }
    return false;
}

// =============================================================================
// Forward Declarations
// =============================================================================

static void ota_task(void *arg);
static void wifi_event_handler(void *arg, esp_event_base_t event_base, int32_t event_id, void *event_data);
static bool init_tcpip_for_ota(void);
static bool connect_wifi_ota(const char *ssid, const char *password);
static bool download_and_flash_firmware(const char *url, int *out_total);
static void send_ota_status(const char *status, const char *message, int progress, int total_bytes);
static bool send_via_esnow(const char *status, const char *message, int progress, int total_bytes);
static void send_http_status(const char *status, const char *message, int progress, int total_bytes);

// =============================================================================
// ESP-NOW Status to Gateway
// =============================================================================

static bool send_via_esnow(const char *status, const char *message, int progress, int total_bytes) {
    // Check if gateway MAC is valid
    if (s_gw_mac[0] == 0xFF && s_gw_mac[1] == 0xFF) {
        ESP_LOGW(TAG, "ESPNOW: No gateway MAC set");
        return false;
    }

    // Build JSON status message
    cJSON *root = cJSON_CreateObject();
    if (!root) return false;

    cJSON_AddStringToObject(root, "type", "cmd");
    cJSON_AddStringToObject(root, "from", "lcd");
    cJSON_AddStringToObject(root, "to", "gw");
    cJSON_AddStringToObject(root, "cmd", "ota_status");
    cJSON_AddStringToObject(root, "status", status ? status : "");
    cJSON_AddStringToObject(root, "message", message ? message : "");
    cJSON_AddNumberToObject(root, "progress", progress);
    cJSON_AddNumberToObject(root, "total_bytes", total_bytes);
    cJSON_AddStringToObject(root, "role", "lcd");

    char *json_str = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (!json_str) return false;

    // Send via radio_link (ESP-NOW)
    bool sent = radio_link_send_urgent(s_gw_mac, json_str);
    if (sent) {
        ESP_LOGI(TAG, "ESPNOW: Status sent [%s]", status);
    } else {
        ESP_LOGW(TAG, "ESPNOW: Failed [%s]", status);
    }

    free(json_str);
    return sent;
}

// =============================================================================
// Status Queue - Queue status while ESP-NOW is down, send after restore
// =============================================================================

// Queue status for sending after ESP-NOW restores
static void queue_status(const char *status, const char *message, int progress, int total_bytes) {
    if (s_status_queue_count >= OTA_STATUS_QUEUE_SIZE) {
        // Queue full, drop oldest
        memmove(&s_status_queue[0], &s_status_queue[1],
                sizeof(ota_status_entry_t) * (OTA_STATUS_QUEUE_SIZE - 1));
        s_status_queue_count = OTA_STATUS_QUEUE_SIZE - 1;
    }
    ota_status_entry_t *entry = &s_status_queue[s_status_queue_count];
    entry->valid = true;
    strncpy(entry->status, status ? status : "", sizeof(entry->status) - 1);
    strncpy(entry->message, message ? message : "", sizeof(entry->message) - 1);
    entry->progress = progress;
    entry->total_bytes = total_bytes;
    s_status_queue_count++;
    ESP_LOGI(TAG, "OTA: Status queued [%s] (%d/%d)", status, s_status_queue_count, OTA_STATUS_QUEUE_SIZE);
}

// Flush queued status messages via ESP-NOW
static void flush_status_queue(void) {
    if (s_status_queue_count == 0) return;

    if (s_gw_mac[0] == 0xFF && s_gw_mac[1] == 0xFF) {
        ESP_LOGW(TAG, "OTA: No gateway MAC, cannot flush status queue");
        s_status_queue_count = 0;
        return;
    }

    ESP_LOGI(TAG, "OTA: Flushing %d status messages via ESP-NOW", s_status_queue_count);
    for (int i = 0; i < s_status_queue_count; i++) {
        ota_status_entry_t *entry = &s_status_queue[i];
        if (entry->valid) {
            send_via_esnow(entry->status, entry->message, entry->progress, entry->total_bytes);
            entry->valid = false;
        }
    }
    s_status_queue_count = 0;
}

// =============================================================================
// HTTP Status to Backend (fallback)
// =============================================================================

static esp_http_client_handle_t s_http_client = NULL;

static void close_http_client(void) {
    if (s_http_client) {
        esp_http_client_close(s_http_client);
        esp_http_client_cleanup(s_http_client);
        s_http_client = NULL;
    }
}

static void send_http_status(const char *status, const char *message, int progress, int total_bytes) {
    if (!s_tcpip_ready) {
        return;
    }

    // Always use fixed backend URL for LCD HTTP status
    // Note: Firmware URL host (PocketBase) may differ from backend IP (192.168.55.6)
    char full_url[256];
    snprintf(full_url, sizeof(full_url), "%s/api/ota/status", DIGITELS_OTA_BACKEND_URL);

    // Build message
    char detailed_msg[256] = {0};
    if (message && message[0]) {
        if (progress >= 0) {
            snprintf(detailed_msg, sizeof(detailed_msg), "%s [%d%%]", message, progress);
        } else {
            snprintf(detailed_msg, sizeof(detailed_msg), "%s", message);
        }
    } else if (progress >= 0) {
        snprintf(detailed_msg, sizeof(detailed_msg), "Progress: %d%%", progress);
    }

    char post_data[512];
    int len = snprintf(post_data, sizeof(post_data),
        "{\"role\":\"lcd\",\"node\":%d,\"status\":\"%s\",\"message\":\"%s\",\"source\":\"http\"",
        s_node_id, status ? status : "", detailed_msg);

    if (progress >= 0) {
        len += snprintf(post_data + len, sizeof(post_data) - len, ",\"progress\":%d", progress);
    }
    if (total_bytes > 0) {
        len += snprintf(post_data + len, sizeof(post_data) - len, ",\"total_bytes\":%d", total_bytes);
    }
    snprintf(post_data + len, sizeof(post_data) - len, "}");

    close_http_client();

    ESP_LOGI(TAG, "HTTP: Sending [%s] to %s", status, full_url);

    esp_http_client_config_t config = {
        .url = full_url,
        .method = HTTP_METHOD_POST,
        .timeout_ms = 5000,
        .keep_alive_enable = false,
        .skip_cert_common_name_check = true,
    };

    s_http_client = esp_http_client_init(&config);
    if (!s_http_client) {
        ESP_LOGW(TAG, "HTTP: Init failed");
        return;
    }

    esp_http_client_set_header(s_http_client, "Content-Type", "application/json");
    esp_http_client_set_post_field(s_http_client, post_data, strlen(post_data));

    esp_err_t err = esp_http_client_open(s_http_client, 0);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "HTTP: Open failed: %s", esp_err_to_name(err));
        close_http_client();
        return;
    }

    char resp_buf[128] = {0};
    int content_length = esp_http_client_fetch_headers(s_http_client);
    if (content_length > 0 && content_length < sizeof(resp_buf)) {
        int read = esp_http_client_read(s_http_client, resp_buf, content_length);
        resp_buf[read] = '\0';
    }

    int status_code = esp_http_client_get_status_code(s_http_client);
    ESP_LOGI(TAG, "HTTP: [%s] -> code=%d", status, status_code);

    close_http_client();
}

// =============================================================================
// MQTT Client for Direct Status Reporting
// =============================================================================

static void mqtt_event_handler(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data) {
    (void)handler_args;
    (void)base;
    esp_mqtt_event_handle_t event = (esp_mqtt_event_handle_t)event_data;

    switch ((esp_mqtt_event_id_t)event_id) {
    case MQTT_EVENT_CONNECTED:
        ESP_LOGI(TAG, "MQTT: Connected to broker");
        s_mqtt_connected = true;
        break;

    case MQTT_EVENT_DISCONNECTED:
        ESP_LOGI(TAG, "MQTT: Disconnected from broker");
        s_mqtt_connected = false;
        break;

    case MQTT_EVENT_ERROR:
        ESP_LOGE(TAG, "MQTT: Error occurred");
        break;

    default:
        break;
    }
}

void digitels_ota_set_mqtt_room(const char *room_base) {
    if (!room_base) return;

    strncpy(s_mqtt_room_base, room_base, sizeof(s_mqtt_room_base) - 1);
    s_mqtt_room_base[sizeof(s_mqtt_room_base) - 1] = '\0';

    // Build topic base: room_base/lcd/<mac>
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(s_mqtt_topic_base, sizeof(s_mqtt_topic_base),
             "%s/lcd/" MACSTR, room_base, MAC2STR(mac));

    ESP_LOGI(TAG, "MQTT: Room set to '%s', topic base: %s", room_base, s_mqtt_topic_base);
}

static bool init_mqtt_client(void) {
    if (s_mqtt_client) {
        ESP_LOGI(TAG, "MQTT: Client already initialized");
        return true;
    }

    // Check if TCP/IP stack is ready
    // s_tcpip_ready = true means dedicated OTA TCP/IP is active
    // esp_netif_get_handle = true means normal WiFi TCP/IP is active
    bool tcpip_ready = s_tcpip_ready || (esp_netif_get_handle_from_ifkey("WIFI_STA_DEF") != NULL);

    if (!tcpip_ready) {
        ESP_LOGW(TAG, "MQTT: TCP/IP not ready, skipping init");
        return false;
    }

    if (!s_mqtt_room_base[0]) {
        ESP_LOGW(TAG, "MQTT: Room not set, using default");
        digitels_ota_set_mqtt_room("rooms/default");
    }

    ESP_LOGI(TAG, "MQTT: Connecting to %s...", DIGITELS_OTA_MQTT_URI);

    esp_mqtt_client_config_t mqtt_cfg = {
        .broker.address.uri = DIGITELS_OTA_MQTT_URI,
        .credentials.client_id = "lcd_ota",
        .credentials.username = "engineering",
        .credentials.authentication.password = "engineering2026",
        .buffer.out_size = 2048,
    };

    s_mqtt_client = esp_mqtt_client_init(&mqtt_cfg);
    if (!s_mqtt_client) {
        ESP_LOGE(TAG, "MQTT: Init failed");
        return false;
    }

    esp_mqtt_client_register_event(s_mqtt_client, MQTT_EVENT_ANY, mqtt_event_handler, NULL);

    esp_err_t err = esp_mqtt_client_start(s_mqtt_client);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "MQTT: Start failed: %s", esp_err_to_name(err));
        esp_mqtt_client_destroy(s_mqtt_client);
        s_mqtt_client = NULL;
        return false;
    }

    ESP_LOGI(TAG, "MQTT: Client start called, waiting for connection...");

    // Wait for connection with timeout
    int wait_count = 0;
    while (!s_mqtt_connected && wait_count < 20) {
        vTaskDelay(pdMS_TO_TICKS(500));
        wait_count++;
        ESP_LOGI(TAG, "MQTT: Waiting for connection... (%d/20)", wait_count);
    }

    if (s_mqtt_connected) {
        ESP_LOGI(TAG, "MQTT: Connected successfully!");
        return true;
    } else {
        ESP_LOGW(TAG, "MQTT: Connection timeout, will retry on publish");
        return false;
    }
}

void digitels_ota_mqtt_publish(const char *phase, int progress, int speed_kbps,
                               int eta_seconds, int bytes_current, int bytes_total,
                               const char *message) {
    // Check if TCP/IP stack is ready
    // s_tcpip_ready = true means dedicated OTA TCP/IP is active
    // esp_netif_get_handle = true means normal WiFi TCP/IP is active
    bool tcpip_ready = s_tcpip_ready || (esp_netif_get_handle_from_ifkey("WIFI_STA_DEF") != NULL);

    // Try to init MQTT if not connected yet
    if (!s_mqtt_client || !s_mqtt_connected) {
        if (tcpip_ready && !s_mqtt_client) {
            ESP_LOGI(TAG, "MQTT: Attempting to init client...");
            if (!init_mqtt_client()) {
                ESP_LOGW(TAG, "MQTT: Init failed, will retry next publish");
                return;
            }
        }
        if (!s_mqtt_connected) {
            ESP_LOGW(TAG, "MQTT: Not connected yet, skipping publish");
            return;
        }
    }

    // Build topic: room_base/lcd/<mac>/ota
    char topic[256];
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(topic, sizeof(topic), "%s/lcd/" MACSTR "/ota",
             s_mqtt_room_base[0] ? s_mqtt_room_base : "rooms/default",
             MAC2STR(mac));

    // Build JSON payload
    cJSON *root = cJSON_CreateObject();
    if (!root) return;

    cJSON_AddStringToObject(root, "type", "nextion_ota");
    cJSON_AddStringToObject(root, "device", "lcd");
    cJSON_AddStringToObject(root, "mac", "XX:XX:XX:XX:XX:XX");  // Will be replaced below
    cJSON_AddStringToObject(root, "phase", phase ? phase : "");
    cJSON_AddNumberToObject(root, "progress", progress);
    cJSON_AddNumberToObject(root, "speed_kbps", speed_kbps);
    cJSON_AddNumberToObject(root, "eta_seconds", eta_seconds);
    cJSON_AddNumberToObject(root, "bytes_current", bytes_current);
    cJSON_AddNumberToObject(root, "bytes_total", bytes_total);

    // Format MAC string
    char mac_str[18];
    snprintf(mac_str, sizeof(mac_str), MACSTR, MAC2STR(mac));
    cJSON_ReplaceItemInObject(root, "mac", cJSON_CreateString(mac_str));

    if (message && message[0]) {
        cJSON_AddStringToObject(root, "message", message);
    }

    // Add timestamp
    cJSON_AddNumberToObject(root, "timestamp", esp_log_timestamp() / 1000);

    char *json_str = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (!json_str) return;

    int msg_id = esp_mqtt_client_publish(s_mqtt_client, topic, json_str, 0, 1, 0);
    if (msg_id >= 0) {
        ESP_LOGI(TAG, "MQTT: Published [%s] progress=%d%%", phase, progress);
    } else {
        ESP_LOGW(TAG, "MQTT: Publish failed for [%s]", phase);
    }

    free(json_str);
}

void digitels_ota_mqtt_disconnect(void) {
    if (s_mqtt_client) {
        ESP_LOGI(TAG, "MQTT: Disconnecting");
        esp_mqtt_client_stop(s_mqtt_client);
        esp_mqtt_client_destroy(s_mqtt_client);
        s_mqtt_client = NULL;
        s_mqtt_connected = false;
    }
}

// =============================================================================
// Status Publisher via MQTT - Status sent via MQTT to backend
// =============================================================================

static void publish_status_via_mqtt(const char *status, const char *message, int progress, int total_bytes) {
    if (!s_tcpip_ready) {
        ESP_LOGW(TAG, "MQTT: TCP/IP not ready, cannot send status");
        return;
    }

    // Try to init MQTT if not connected yet
    if (!s_mqtt_client || !s_mqtt_connected) {
        ESP_LOGI(TAG, "MQTT: Initializing client (client=%p, connected=%d)...", s_mqtt_client, s_mqtt_connected);
        if (!init_mqtt_client()) {
            ESP_LOGW(TAG, "MQTT: Init failed, cannot send status");
            return;
        }
    }

    if (!s_mqtt_connected) {
        ESP_LOGW(TAG, "MQTT: Not connected yet, cannot send status");
        return;
    }

    ESP_LOGI(TAG, "MQTT: Publishing status [%s] progress=%d%%", status, progress);

    // Build topic: room_base/lcd/<mac>/ota
    char topic[256];
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(topic, sizeof(topic), "%s/lcd/" MACSTR "/ota",
             s_mqtt_room_base[0] ? s_mqtt_room_base : "wrart",
             MAC2STR(mac));

    // Build JSON payload with type "nextion_ota" for backend compatibility
    cJSON *root = cJSON_CreateObject();
    if (!root) return;

    cJSON_AddStringToObject(root, "type", "nextion_ota");
    cJSON_AddStringToObject(root, "device", "lcd");

    // Format MAC string
    char mac_str[18];
    snprintf(mac_str, sizeof(mac_str), MACSTR, MAC2STR(mac));
    cJSON_AddStringToObject(root, "mac", mac_str);

    // Map ESP32 OTA status to phase for backend compatibility
    // ESP32 statuses: received, downloading, downloaded, failed, online
    // Nextion phases: started, download, flash, done, failed
    const char *phase = "progress";
    if (strcmp(status, "received") == 0) phase = "started";
    else if (strcmp(status, "downloading") == 0) phase = "download";
    else if (strcmp(status, "downloaded") == 0) phase = "done";
    else if (strcmp(status, "failed") == 0) phase = "failed";
    else if (strcmp(status, "online") == 0) phase = "done";

    cJSON_AddStringToObject(root, "phase", phase);
    cJSON_AddNumberToObject(root, "progress", progress);
    cJSON_AddNumberToObject(root, "bytes_total", total_bytes);
    cJSON_AddNumberToObject(root, "bytes_current", (total_bytes * progress) / 100);

    if (message && message[0]) {
        cJSON_AddStringToObject(root, "message", message);
    }

    // Add timestamp
    cJSON_AddNumberToObject(root, "timestamp", esp_log_timestamp() / 1000);

    // Add status for ESP32 OTA tracking
    cJSON_AddStringToObject(root, "status", status ? status : "");

    char *json_str = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (!json_str) return;

    int msg_id = esp_mqtt_client_publish(s_mqtt_client, topic, json_str, 0, 1, 0);
    if (msg_id >= 0) {
        ESP_LOGI(TAG, "MQTT: Status sent [%s] progress=%d%%", status, progress);
    } else {
        ESP_LOGW(TAG, "MQTT: Status send failed [%s]", status);
    }

    free(json_str);
}

// =============================================================================
// Main Status Sender - Try ESP-NOW first, then MQTT, then queue
// =============================================================================

static void send_ota_status(const char *status, const char *message, int progress, int total_bytes) {
    // Try ESP-NOW first (only if channel is 0 - means ESP-NOW is still active and not preserved)
    // When s_saved_espnow_channel > 0, ESP-NOW is deinit (preserved for later restore)
    if (s_saved_espnow_channel == 0) {
        if (send_via_esnow(status, message, progress, total_bytes)) {
            return;
        }
    }

    // Fallback to MQTT (works after WiFi connects during OTA)
    if (s_tcpip_ready) {
        publish_status_via_mqtt(status, message, progress, total_bytes);
        return;
    }

    // If neither works, queue for later (after ESP-NOW restores)
    queue_status(status, message, progress, total_bytes);
}

// =============================================================================
// WiFi Event Handler
// =============================================================================

static void wifi_event_handler(void *arg, esp_event_base_t event_base, int32_t event_id, void *event_data) {
    (void)arg;
    (void)event_data;

    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        if (s_wifi_retry < 5) {
            s_wifi_retry++;
            esp_wifi_connect();
            ESP_LOGI(TAG, "WiFi: Reconnecting (attempt %d)", s_wifi_retry);
        } else {
            ESP_LOGE(TAG, "WiFi: Max retries reached");
            if (s_wifi_event_group) {
                xEventGroupSetBits(s_wifi_event_group, OTA_WIFI_FAIL_BIT);
            }
        }
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        if (s_wifi_event_group) {
            xEventGroupSetBits(s_wifi_event_group, OTA_WIFI_CONNECTED_BIT);
        }
    }
}

// =============================================================================
// Initialize TCP/IP Stack for LCD
// =============================================================================

static bool init_tcpip_for_ota(void) {
    ESP_LOGI(TAG, "TCPIP: Initializing for LCD OTA...");

    // Step 1: Initialize TCP/IP adapter (creates lwIP mailboxes)
    ESP_LOGI(TAG, "TCPIP: Step 1 - esp_netif_init()");
    esp_err_t err = esp_netif_init();
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        ESP_LOGE(TAG, "TCPIP: esp_netif_init failed: %s", esp_err_to_name(err));
        return false;
    }
    if (err == ESP_ERR_INVALID_STATE) {
        ESP_LOGI(TAG, "TCPIP: Already initialized (OK)");
    }

    // Step 2: Create event loop
    ESP_LOGI(TAG, "TCPIP: Step 2 - esp_event_loop_create_default()");
    err = esp_event_loop_create_default();
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        ESP_LOGE(TAG, "TCPIP: Event loop failed: %s", esp_err_to_name(err));
        return false;
    }
    if (err == ESP_ERR_INVALID_STATE) {
        ESP_LOGI(TAG, "TCPIP: Event loop already exists (OK)");
    }

    // Step 3: Create WiFi STA netif
    ESP_LOGI(TAG, "TCPIP: Step 3 - esp_netif_create_default_wifi_sta()");
    esp_netif_t *netif = esp_netif_create_default_wifi_sta();
    if (netif == NULL) {
        ESP_LOGI(TAG, "TCPIP: Netif already exists (OK)");
    } else {
        ESP_LOGI(TAG, "TCPIP: Netif created");
    }

    // Step 4: Initialize WiFi driver (may already be initialized)
    ESP_LOGI(TAG, "TCPIP: Step 4 - esp_wifi_init()");
    wifi_init_config_t wifi_cfg = WIFI_INIT_CONFIG_DEFAULT();
    err = esp_wifi_init(&wifi_cfg);
    if (err == ESP_ERR_INVALID_STATE) {
        ESP_LOGI(TAG, "TCPIP: WiFi already initialized (OK)");
    } else if (err != ESP_OK) {
        ESP_LOGE(TAG, "TCPIP: esp_wifi_init failed: %s", esp_err_to_name(err));
        return false;
    } else {
        ESP_LOGI(TAG, "TCPIP: WiFi driver initialized");
    }

    // Step 5: Set mode to STA (may already be set)
    ESP_LOGI(TAG, "TCPIP: Step 5 - esp_wifi_set_mode(WIFI_MODE_STA)");
    err = esp_wifi_set_mode(WIFI_MODE_STA);
    if (err == ESP_ERR_INVALID_STATE) {
        ESP_LOGI(TAG, "TCPIP: WiFi mode already set (OK)");
    } else if (err != ESP_OK) {
        ESP_LOGE(TAG, "TCPIP: esp_wifi_set_mode failed: %s", esp_err_to_name(err));
        return false;
    }

    // Step 6: Start WiFi
    ESP_LOGI(TAG, "TCPIP: Step 6 - esp_wifi_start()");
    err = esp_wifi_start();
    if (err == ESP_ERR_INVALID_STATE) {
        ESP_LOGI(TAG, "TCPIP: WiFi already started (OK)");
    } else if (err != ESP_OK) {
        ESP_LOGE(TAG, "TCPIP: esp_wifi_start failed: %s", esp_err_to_name(err));
        return false;
    }

    ESP_LOGI(TAG, "TCPIP: Initialization complete");
    return true;
}

// =============================================================================
// Connect to WiFi for OTA
// =============================================================================

static bool connect_wifi_ota(const char *ssid, const char *password) {
    if (!ssid || ssid[0] == '\0') {
        ESP_LOGE(TAG, "WiFi: SSID is empty");
        return false;
    }

    ESP_LOGI(TAG, "WiFi: Connecting to SSID='%s'", ssid);

    // Create event group
    if (!s_wifi_event_group) {
        s_wifi_event_group = xEventGroupCreate();
    }
    if (!s_wifi_event_group) return false;

    xEventGroupClearBits(s_wifi_event_group, OTA_WIFI_CONNECTED_BIT | OTA_WIFI_FAIL_BIT);
    s_wifi_retry = 0;

    // Register event handlers
    esp_event_handler_instance_t wifi_any = NULL;
    esp_event_handler_instance_t got_ip = NULL;
    ESP_ERROR_CHECK(esp_event_handler_instance_register(
        WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event_handler, NULL, &wifi_any));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(
        IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event_handler, NULL, &got_ip));

    // Configure WiFi
    wifi_config_t wifi_config = {
        .sta = {
            .threshold = {.authmode = WIFI_AUTH_WPA2_PSK},
            .pmf_cfg = {.capable = true, .required = false},
        },
    };
    strncpy((char *)wifi_config.sta.ssid, ssid, sizeof(wifi_config.sta.ssid) - 1);
    if (password) {
        strncpy((char *)wifi_config.sta.password, password, sizeof(wifi_config.sta.password) - 1);
    }

    ESP_LOGI(TAG, "WiFi: Setting config and connecting...");
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_config));
    ESP_ERROR_CHECK(esp_wifi_connect());

    radio_link_set_wifi_connected(true);

    // Wait for connection
    ESP_LOGI(TAG, "WiFi: Waiting for connection (timeout=%dms)...", OTA_WIFI_WAIT_MS);
    EventBits_t bits = xEventGroupWaitBits(
        s_wifi_event_group,
        OTA_WIFI_CONNECTED_BIT | OTA_WIFI_FAIL_BIT,
        pdFALSE,
        pdFALSE,
        pdMS_TO_TICKS(OTA_WIFI_WAIT_MS)
    );

    // Cleanup handlers
    if (wifi_any) esp_event_handler_instance_unregister(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_any);
    if (got_ip)   esp_event_handler_instance_unregister(IP_EVENT, IP_EVENT_STA_GOT_IP, got_ip);

    if (bits & OTA_WIFI_CONNECTED_BIT) {
        ESP_LOGI(TAG, "WiFi: Connected successfully!");
        return true;
    }

    ESP_LOGE(TAG, "WiFi: Connection failed or timed out");
    radio_link_set_wifi_connected(false);
    return false;
}

// =============================================================================
// Download and Flash Firmware
// =============================================================================

static bool download_and_flash_firmware(const char *url, int *out_total) {
    if (!url || !out_total) return false;
    *out_total = 0;

    if (!s_tcpip_ready) {
        ESP_LOGE(TAG, "Flash: TCP/IP not ready!");
        return false;
    }

    ESP_LOGI(TAG, "Flash: Starting download - URL=%s", url);

    // Send initial status
    send_ota_status("downloading", "Download dimulai...", 0, 0);

    // Get OTA partition
    const esp_partition_t *update_partition = esp_ota_get_next_update_partition(NULL);
    if (!update_partition) {
        ESP_LOGE(TAG, "Flash: No OTA partition found");
        return false;
    }
    ESP_LOGI(TAG, "Flash: Partition=%s size=%d", update_partition->label, update_partition->size);

    // Initialize HTTP client
    esp_http_client_config_t config = {
        .url = url,
        .timeout_ms = 120000,
        .keep_alive_enable = false,
    };

    esp_http_client_handle_t client = esp_http_client_init(&config);
    if (!client) {
        ESP_LOGE(TAG, "Flash: HTTP client init failed");
        return false;
    }

    // Open connection
    esp_err_t err = esp_http_client_open(client, 0);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Flash: HTTP open failed: %s", esp_err_to_name(err));
        esp_http_client_cleanup(client);
        return false;
    }

    // Get content length
    int content_length = esp_http_client_fetch_headers(client);
    if (content_length <= 0) {
        ESP_LOGE(TAG, "Flash: Invalid content length: %d", content_length);
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    *out_total = content_length;
    ESP_LOGI(TAG, "Flash: Content-Length=%d bytes", content_length);

    // Check size
    if (content_length > update_partition->size) {
        ESP_LOGE(TAG, "Flash: Firmware too large (%d > %d)", content_length, update_partition->size);
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    // Begin OTA
    esp_ota_handle_t ota_handle = 0;
    err = esp_ota_begin(update_partition, content_length, &ota_handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Flash: esp_ota_begin failed: %s", esp_err_to_name(err));
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }
    ESP_LOGI(TAG, "Flash: OTA begin succeeded");

    // Download buffer
    uint8_t *buffer = malloc(OTA_DOWNLOAD_BUFFER);
    if (!buffer) {
        ESP_LOGE(TAG, "Flash: Buffer alloc failed");
        esp_ota_abort(ota_handle);
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        return false;
    }

    // Download loop
    int downloaded = 0;
    int last_percent = -1;

    while (downloaded < content_length) {
        int to_read = content_length - downloaded;
        if (to_read > OTA_DOWNLOAD_BUFFER) {
            to_read = OTA_DOWNLOAD_BUFFER;
        }

        int read = esp_http_client_read(client, (char *)buffer, to_read);
        if (read < 0) {
            ESP_LOGE(TAG, "Flash: Read error at %d/%d", downloaded, content_length);
            free(buffer);
            esp_ota_abort(ota_handle);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            return false;
        }
        if (read == 0) {
            ESP_LOGW(TAG, "Flash: EOF at %d/%d", downloaded, content_length);
            break;
        }

        // Write to partition
        err = esp_ota_write(ota_handle, buffer, read);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "Flash: esp_ota_write failed at %d: %s", downloaded, esp_err_to_name(err));
            free(buffer);
            esp_ota_abort(ota_handle);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            return false;
        }

        downloaded += read;

        // Report progress every 5%
        int percent = (downloaded * 100) / content_length;
        if (percent >= last_percent + 5 || percent == 100) {
            last_percent = percent;

            // Format bytes for display
            char msg[128];
            if (content_length > 1024 * 1024) {
                // Show in MB
                snprintf(msg, sizeof(msg), "%.1f / %.1f MB",
                    downloaded / (1024.0 * 1024.0),
                    content_length / (1024.0 * 1024.0));
            } else {
                // Show in KB
                snprintf(msg, sizeof(msg), "%d KB / %d KB",
                    downloaded / 1024,
                    content_length / 1024);
            }

            send_ota_status("downloading", msg, percent, content_length);

            ESP_LOGI(TAG, "Flash: %d/%d bytes (%d%%)", downloaded, content_length, percent);
        }
    }

    free(buffer);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);

    // Verify download
    if (downloaded != content_length) {
        ESP_LOGE(TAG, "Flash: Incomplete download %d/%d", downloaded, content_length);
        esp_ota_abort(ota_handle);
        return false;
    }

    // Complete OTA
    err = esp_ota_end(ota_handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Flash: esp_ota_end failed: %s", esp_err_to_name(err));
        return false;
    }

    // Set boot partition
    err = esp_ota_set_boot_partition(update_partition);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Flash: esp_ota_set_boot_partition failed: %s", esp_err_to_name(err));
        return false;
    }

    ESP_LOGI(TAG, "Flash: Complete! %d bytes written and set as boot partition", downloaded);
    return true;
}

// =============================================================================
// Main OTA Task for LCD
// =============================================================================

static void ota_task(void *arg) {
    ota_job_t *job = (ota_job_t *)arg;
    s_ota_download_complete = false;
    int total_bytes = 0;

    ESP_LOGI(TAG, "OTA: Task started for LCD Pure");
    ESP_LOGI(TAG, "OTA: URL=%s", job->url);

    // Send "started" status immediately
    send_ota_status("received", "OTA LCD dimulai...", 0, 0);

    // Stage 1: Preserving ESP-NOW channel
    s_saved_espnow_channel = radio_link_current_channel();
    ESP_LOGI(TAG, "OTA: Preserving ESP-NOW channel=%d", s_saved_espnow_channel);

    // Stage 2: Stop ESP-NOW
    ESP_LOGI(TAG, "OTA: Stopping ESP-NOW...");
    esp_now_deinit();
    vTaskDelay(pdMS_TO_TICKS(500));

    // Stop WiFi first
    esp_wifi_disconnect();
    vTaskDelay(pdMS_TO_TICKS(100));
    esp_wifi_stop();
    vTaskDelay(pdMS_TO_TICKS(100));
    esp_wifi_deinit();
    vTaskDelay(pdMS_TO_TICKS(200));

    // Try to deinit TCP/IP (may fail if not initialized)
    esp_netif_deinit();
    vTaskDelay(pdMS_TO_TICKS(100));

    // Stage 3: Initialize TCP/IP
    ESP_LOGI(TAG, "OTA: Stage 3 - Initializing TCP/IP...");
    send_ota_status("downloading", "Init TCP/IP stack...", 0, 0);
    if (!init_tcpip_for_ota()) {
        ESP_LOGE(TAG, "OTA: TCP/IP init failed");
        send_ota_status("failed", "TCP/IP init gagal", 0, 0);
        goto cleanup;
    }

    // Get WiFi credentials
    const digitels_runtime_config_t *cfg = digitels_config_current();
    if (!cfg || cfg->wifi_ssid[0] == '\0') {
        ESP_LOGE(TAG, "OTA: WiFi SSID empty");
        send_ota_status("failed", "WiFi SSID OTA kosong", 0, 0);
        goto cleanup;
    }

    // Stage 4: Connect to WiFi
    ESP_LOGI(TAG, "OTA: Stage 4 - Connecting to WiFi...");
    send_ota_status("downloading", "Connect WiFi...", 0, 0);
    if (!connect_wifi_ota(cfg->wifi_ssid, cfg->wifi_password)) {
        ESP_LOGE(TAG, "OTA: WiFi connect failed");
        send_ota_status("failed", "WiFi tidak tersambung", 0, 0);
        goto cleanup;
    }

    // TCP/IP is now ready
    s_tcpip_ready = true;
    vTaskDelay(pdMS_TO_TICKS(500));  // Stabilization delay

    // Stage 5: Download and flash
    ESP_LOGI(TAG, "OTA: Stage 5 - Downloading and flashing...");
    send_ota_status("downloading", "Download firmware...", 0, 0);

    if (!download_and_flash_firmware(job->url, &total_bytes)) {
        ESP_LOGE(TAG, "OTA: Flash failed");
        send_ota_status("failed", "Flash firmware gagal", 0, 0);
        goto cleanup;
    }

    // Stage 6: Success - reboot
    ESP_LOGI(TAG, "OTA: Stage 6 - SUCCESS! Rebooting in %dms...", job->reboot_ms);
    char success_msg[128];
    snprintf(success_msg, sizeof(success_msg), "OTA LCD Pure selesai! %.2f MB", total_bytes / (1024.0 * 1024.0));
    send_ota_status("downloaded", success_msg, 100, total_bytes);

    s_ota_download_complete = true;

cleanup:
    // Cleanup WiFi before reboot
    esp_wifi_disconnect();
    vTaskDelay(pdMS_TO_TICKS(100));

    // Clear job URL
    s_current_job_url[0] = '\0';

    // Restore ESP-NOW
    radio_link_set_wifi_connected(false);
    if (s_saved_espnow_channel > 0) {
        radio_link_restart(s_saved_espnow_channel);
        ESP_LOGI(TAG, "OTA: ESP-NOW restored to channel %d", s_saved_espnow_channel);

        // Re-add gateway peer for status reporting
        if (s_gw_mac[0] != 0xFF || s_gw_mac[1] != 0xFF) {
            radio_link_add_peer(s_gw_mac);
            ESP_LOGI(TAG, "OTA: Gateway peer re-added");

            // First, flush any queued status messages from during download
            flush_status_queue();

            // Then send final status
            if (s_ota_download_complete) {
                char final_msg[128];
                snprintf(final_msg, sizeof(final_msg), "OTA LCD selesai! %.2f MB",
                         total_bytes / (1024.0 * 1024.0));
                send_via_esnow("downloaded", final_msg, 100, total_bytes);
            }
        }
    }
    s_saved_espnow_channel = 0;
    s_tcpip_ready = false;

    // Reboot
    vTaskDelay(pdMS_TO_TICKS(job->reboot_ms));
    esp_restart();
}

// =============================================================================
// Public API
// =============================================================================

void digitels_ota_lcd_init(void) {
    ESP_LOGI(TAG, "LCD OTA initialized - Pure mode with MQTT");
    s_ctx_ready = true;
    s_tcpip_ready = false;
    esp_log_level_set(TAG, ESP_LOG_INFO);
}

bool digitels_ota_start_from_json(cJSON *root) {
    if (!s_ctx_ready || !root) {
        ESP_LOGW(TAG, "OTA: start failed - not ready or NULL root");
        return false;
    }

    if (s_ota_running) {
        ESP_LOGW(TAG, "OTA: rejected - another OTA in progress");
        return false;
    }

    // Check target matches "lcd"
    const char *target = NULL;
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    if (cJSON_IsString(jtarget)) {
        target = jtarget->valuestring;
    }

    // Accept if target is "all", "lcd", or not specified
    bool match = false;
    if (!target || strcmp(target, "all") == 0 || strcmp(target, "lcd") == 0) {
        match = true;
    }

    if (!match) {
        ESP_LOGW(TAG, "OTA: rejected - target mismatch (target=%s, role=lcd)", target ? target : "NULL");
        return false;
    }

    // Extract firmware URL
    const char *url = NULL;
    cJSON *jurl = cJSON_GetObjectItem(root, "url");
    if (cJSON_IsString(jurl) && jurl->valuestring[0] != '\0') {
        url = jurl->valuestring;
    }

    if (!url) {
        ESP_LOGW(TAG, "OTA: rejected - no URL");
        return false;
    }

    ESP_LOGI(TAG, "OTA: Starting - URL=%s", url);

    // Store URL for backend URL extraction
    strncpy(s_current_job_url, url, sizeof(s_current_job_url) - 1);

    // Load gateway MAC from NVS for status reporting
    if (s_gw_mac[0] == 0xFF && s_gw_mac[1] == 0xFF) {
        if (load_gw_mac_for_ota()) {
            ESP_LOGI(TAG, "OTA: Will report status via ESP-NOW to gateway");
        } else {
            ESP_LOGW(TAG, "OTA: No gateway MAC available, will use HTTP fallback");
        }
    }

    // Create job
    ota_job_t *job = calloc(1, sizeof(*job));
    if (!job) {
        ESP_LOGE(TAG, "OTA: failed to allocate job");
        s_current_job_url[0] = '\0';
        return false;
    }

    strncpy(job->url, url, sizeof(job->url) - 1);

    cJSON *jversion = cJSON_GetObjectItem(root, "version");
    if (cJSON_IsString(jversion)) {
        strncpy(job->version, jversion->valuestring, sizeof(job->version) - 1);
    }

    cJSON *jreboot = cJSON_GetObjectItem(root, "reboot_ms");
    job->reboot_ms = cJSON_IsNumber(jreboot) && jreboot->valueint >= 500 ? jreboot->valueint : 2000;

    // Start OTA task
    s_ota_running = true;
    xTaskCreate(ota_task, "ota_lcd", OTA_TASK_STACK, job, 5, NULL);

    return true;
}

bool digitels_ota_is_running(void) {
    return s_ota_running;
}

bool digitels_ota_is_download_complete(void) {
    return s_ota_download_complete;
}

uint8_t digitels_ota_get_saved_channel(void) {
    return s_saved_espnow_channel;
}

void digitels_ota_restore_espnow_channel(void) {
    if (s_saved_espnow_channel > 0) {
        radio_link_restart(s_saved_espnow_channel);
        s_saved_espnow_channel = 0;
    }
}

// =============================================================================
// WiFi Setup for Nextion OTA - Follow ESP32 Firmware OTA Pattern
// =============================================================================

bool digitels_ota_ensure_wifi(void) {
    // Check if already ready
    if (s_tcpip_ready) {
        ESP_LOGI(TAG, "NextionOTA: TCP/IP already ready");
        return true;
    }

    // Save ESP-NOW channel first
    if (s_saved_espnow_channel == 0) {
        s_saved_espnow_channel = radio_link_current_channel();
        ESP_LOGI(TAG, "NextionOTA: Preserving ESP-NOW channel=%d", s_saved_espnow_channel);
    }

    // Get WiFi credentials
    const digitels_runtime_config_t *cfg = digitels_config_current();
    if (!cfg || cfg->wifi_ssid[0] == '\0') {
        ESP_LOGE(TAG, "NextionOTA: WiFi SSID empty");
        radio_link_restart(s_saved_espnow_channel);
        s_saved_espnow_channel = 0;
        return false;
    }

    ESP_LOGI(TAG, "NextionOTA: Setting up WiFi for Nextion download...");

    // Stage 1: Stop ESP-NOW
    ESP_LOGI(TAG, "NextionOTA: Stage 1 - Stopping ESP-NOW...");
    esp_now_deinit();
    vTaskDelay(pdMS_TO_TICKS(500));

    // Stage 2: Stop WiFi if running (clean state)
    ESP_LOGI(TAG, "NextionOTA: Stage 2 - Stopping WiFi (if any)...");
    esp_wifi_disconnect();
    vTaskDelay(pdMS_TO_TICKS(100));
    esp_wifi_stop();
    vTaskDelay(pdMS_TO_TICKS(100));
    esp_wifi_deinit();
    vTaskDelay(pdMS_TO_TICKS(200));

    // Try to deinit TCP/IP (may fail if not initialized)
    ESP_LOGI(TAG, "NextionOTA: Stage 2b - Deinit TCP/IP (if any)...");
    esp_netif_deinit();
    vTaskDelay(pdMS_TO_TICKS(100));

    // Stage 3: Initialize TCP/IP fresh
    ESP_LOGI(TAG, "NextionOTA: Stage 3 - Initializing TCP/IP fresh...");
    if (!init_tcpip_for_ota()) {
        ESP_LOGE(TAG, "NextionOTA: TCP/IP init failed, restoring ESP-NOW...");
        radio_link_restart(s_saved_espnow_channel);
        s_saved_espnow_channel = 0;
        return false;
    }

    // Stage 4: Connect to WiFi
    ESP_LOGI(TAG, "NextionOTA: Stage 4 - Connecting to WiFi...");
    if (!connect_wifi_ota(cfg->wifi_ssid, cfg->wifi_password)) {
        ESP_LOGE(TAG, "NextionOTA: WiFi connect failed, restoring ESP-NOW...");
        radio_link_restart(s_saved_espnow_channel);
        s_saved_espnow_channel = 0;
        return false;
    }

    s_tcpip_ready = true;
    vTaskDelay(pdMS_TO_TICKS(500));  // Stabilization delay

    ESP_LOGI(TAG, "NextionOTA: WiFi ready for download");
    return true;
}

bool digitels_ota_is_wifi_ready(void) {
    return s_tcpip_ready;
}
