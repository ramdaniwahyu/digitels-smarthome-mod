#include "node_protocol.h"
#include "node_storage.h"
#include "dimmer_pwm.h"
#include "radio_link.h"
#include "digitels_config.h"
#include "digitels_power.h"
// digitels_ota.h removed - OTA disabled for dimmer
#include "app_config.h"
#include "proto.h"
#include "cJSON.h"
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "esp_log.h"
#include "esp_system.h"
#include <string.h>

#ifndef CONFIG_DIGITELS_NODE_ID
#define CONFIG_DIGITELS_NODE_ID DIGITELS_DEFAULT_DIMMER_NODE_ID
#endif

static const char *TAG = "DIM_PROTO";
#define COMPACT_ROLE_DIMMER 2
#define COMPACT_FROM_LCD 1
#define COMPACT_FROM_GW 2
static uint8_t s_gw_mac[6] = {0};
static bool s_gw_paired = false;

// Track known LCD controllers for status broadcast
static uint8_t s_known_lcd_macs[DIGITELS_MAX_LCD_CONTROLLERS][6];
static int s_known_lcd_count = 0;

static dimmer_rf_route_t s_rf_routes[MAX_LOCAL_RF_ROUTES];
static bool s_rf_pairing_mode = false;
static int s_rf_pairing_channel = -1;
static uint32_t s_rf_pairing_timeout = 0;

static bool s_lcd_pairing_mode = false;
static uint32_t s_lcd_pairing_timeout = 0;
static bool s_gw_pairing_mode = false;
static uint32_t s_gw_pairing_timeout = 0;
static int s_rf_pairing_retry_count = 0;  // For robust RF pairing
#define STATUS_INTERVAL_MS 30000UL
#define GW_PAIRING_HELLO_MS 1500UL
// Lebih lama dari total retry pengirim (LCD ~2 dtk, gateway ~4 dtk). Setelah itu
// nomor yang sama dianggap perintah baru, mis. setelah pengirim reboot.
#define CMD_DEDUP_WINDOW_MS 8000UL

#define RF_SAVE_DEFER_MS 500UL
#define RF_PAIRING_DUP_MS 1000UL

static uint32_t s_last_status_ms = 0;
static uint32_t s_last_pairing_hello_ms = 0;
static uint32_t s_last_rf_code = 0;
static uint32_t s_last_rf_ms = 0;
static bool s_rf_routes_dirty = false;
static uint32_t s_rf_dirty_since_ms = 0;
static uint16_t s_last_executed_cmd_id = 0;

typedef struct {
    uint8_t mac[6];
    uint16_t id;
    uint32_t seen_ms;
} recent_cmd_t;

static recent_cmd_t s_recent_cmds[16];
static uint8_t s_recent_cmd_idx = 0;

typedef struct {
    uint8_t mac[6];
    char json_str[256];
} node_rx_item_t;

static QueueHandle_t s_node_rx_queue = NULL;

static int node_id(void) {
    return digitels_config_get_node_id(CONFIG_DIGITELS_NODE_ID);
}

static void send_ack_fast(const uint8_t *mac, uint16_t ack_id) {
    cJSON *ack = proto_make_ack(ack_id);
    char *msg = cJSON_PrintUnformatted(ack);
    cJSON_Delete(ack);

    if (msg) {
        radio_link_send_direct(mac, msg);
        cJSON_free(msg);
    }
}

static bool mac_equal(const uint8_t *a, const uint8_t *b) {
    return memcmp(a, b, 6) == 0;
}

static bool remember_controller_cmd_id(const uint8_t *mac, uint16_t cmd_id) {
    uint32_t now = radio_link_now_ms();
    for (int i = 0; i < 16; i++) {
        if (s_recent_cmds[i].id == cmd_id && mac_equal(s_recent_cmds[i].mac, mac) &&
            (now - s_recent_cmds[i].seen_ms) < CMD_DEDUP_WINDOW_MS) {
            return false;
        }
    }

    memcpy(s_recent_cmds[s_recent_cmd_idx].mac, mac, 6);
    s_recent_cmds[s_recent_cmd_idx].id = cmd_id;
    s_recent_cmds[s_recent_cmd_idx].seen_ms = now;
    s_recent_cmd_idx = (s_recent_cmd_idx + 1) % 16;
    return true;
}

static void mark_rf_routes_dirty(void) {
    s_rf_routes_dirty = true;
    s_rf_dirty_since_ms = radio_link_now_ms();
}

static void flush_rf_routes_if_due(uint32_t now) {
    if (!s_rf_routes_dirty || (now - s_rf_dirty_since_ms) < RF_SAVE_DEFER_MS) return;

    node_storage_save_rf(s_rf_routes);
    s_rf_routes_dirty = false;
    ESP_LOGI(TAG, "RF routes disimpan ke NVS");
}

static void update_pairing_led(void) {
    // Update LED based on active pairing modes
    // Priority: GW > RF > LCD > OFF
    if (s_gw_pairing_mode) {
        digitels_power_watchdog_set_pairing_indicator_mode(PAIRING_MODE_GW);
    } else if (s_rf_pairing_mode) {
        digitels_power_watchdog_set_pairing_indicator_mode(PAIRING_MODE_RF);
    } else if (s_lcd_pairing_mode) {
        digitels_power_watchdog_set_pairing_indicator_mode(PAIRING_MODE_GW);
    } else {
        digitels_power_watchdog_set_pairing_indicator(false);
    }
}

static void node_protocol_send_status_priority(bool urgent) {
    // NOTE: Jika tidak paired dengan gateway, tetap broadcast status ke LCD
    // Ini agar LCD standalone bisa dapat update status meskipun gateway mati

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "t", "s");
    cJSON_AddNumberToObject(root, "r", COMPACT_ROLE_DIMMER);
    cJSON_AddNumberToObject(root, "n", node_id());
    if (s_last_executed_cmd_id > 0) {
        cJSON_AddNumberToObject(root, "cmd_id", s_last_executed_cmd_id);
    }

    cJSON *arr = cJSON_AddArrayToObject(root, "ch");
    for (int i = 0; i < DIMMER_CHANNELS; i++) {
        cJSON *item = cJSON_CreateArray();
        cJSON_AddItemToArray(item, cJSON_CreateNumber(i));
        cJSON_AddItemToArray(item, cJSON_CreateNumber(dimmer_pwm_get(i)));
        cJSON_AddItemToArray(arr, item);
    }

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (msg) {
        // Kirim ke gateway jika paired
        if (s_gw_paired) {
            if (urgent) {
                radio_link_send_urgent(s_gw_mac, msg);
            } else {
                radio_link_send_queued(s_gw_mac, msg, false);
            }
        }
        // Broadcast ke semua LCD yang dikenal
        for (int i = 0; i < s_known_lcd_count; i++) {
            radio_link_add_peer(s_known_lcd_macs[i]);
            radio_link_send_queued(s_known_lcd_macs[i], msg, urgent);
        }
        s_last_executed_cmd_id = 0;
        cJSON_free(msg);
    }
}

void node_protocol_send_status(void) {
    node_protocol_send_status_priority(false);
}

static bool add_known_lcd(const uint8_t *mac) {
    if (!mac) return false;
    // Cek apakah sudah ada
    for (int i = 0; i < s_known_lcd_count; i++) {
        if (memcmp(s_known_lcd_macs[i], mac, 6) == 0) return false;
    }
    // Tambah jika belum penuh
    if (s_known_lcd_count < DIGITELS_MAX_LCD_CONTROLLERS) {
        memcpy(s_known_lcd_macs[s_known_lcd_count], mac, 6);
        s_known_lcd_count++;
        radio_link_add_peer(mac);
        ESP_LOGI(TAG, "LCD ditambahkan ke known list: total=%d", s_known_lcd_count);
        return true;
    }
    return false;
}

static void send_hello_packet(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "hello", true);
    cJSON_AddStringToObject(root, "role", "dimmer");
    cJSON_AddNumberToObject(root, "node", node_id());
    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (msg) { radio_link_send_urgent(bcast, msg); cJSON_free(msg); }
}

void node_protocol_reset_pairing(void) {
    node_storage_erase_gw_mac();
    s_gw_paired = false;
    memset(s_gw_mac, 0, 6);
    s_gw_pairing_mode = true;
    s_last_pairing_hello_ms = 0;
    s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000); // 2 menit timeout
    ESP_LOGI(TAG, "Pairing di-reset secara halus. Masuk mode pairing gateway 2 menit...");
    send_hello_packet();
    update_pairing_led(); // Langsung update LED indicator
}

void node_protocol_start_gw_pairing(uint32_t timeout_ms) {
    s_gw_pairing_mode = true;
    s_last_pairing_hello_ms = 0;
    s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(timeout_ms);
    ESP_LOGI(TAG, "Gateway Pairing mode aktif (%lu ms)", (unsigned long)timeout_ms);
    send_hello_packet();
    update_pairing_led(); // Langsung update LED
}

void node_protocol_start_lcd_pairing(uint32_t timeout_ms) {
    s_lcd_pairing_mode = true;
    s_lcd_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(timeout_ms);
    ESP_LOGI(TAG, "LCD pairing mode aktif (%lu ms)", (unsigned long)timeout_ms);
    update_pairing_led(); // Langsung update LED indicator
}

void node_protocol_stop_lcd_pairing(void) {
    s_lcd_pairing_mode = false;
    ESP_LOGI(TAG, "LCD pairing mode dinonaktifkan");
}

void node_protocol_reset_all_rf(void) {
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
        s_rf_routes[i].used = false;
    }
    mark_rf_routes_dirty();
    ESP_LOGI(TAG, "Semua pairing RF Saklar Kinetik telah dihapus!");
}

static void delayed_reboot_task(void *arg) {
    uint32_t delay_ms = (uint32_t)(uintptr_t)arg;
    vTaskDelay(pdMS_TO_TICKS(delay_ms));
    esp_restart();
}

static void handle_rotate_aes(cJSON *root) {
    cJSON *jaes = cJSON_GetObjectItem(root, "aes");
    if (!cJSON_IsString(jaes) || !digitels_config_save_aes_hex(jaes->valuestring)) {
        ESP_LOGE(TAG, "rotate_aes gagal: AES tidak valid atau NVS gagal");
        return;
    }

    node_storage_erase_gw_mac();
    memset(s_gw_mac, 0, sizeof(s_gw_mac));
    s_gw_paired = false;
    s_gw_pairing_mode = true;
    s_last_pairing_hello_ms = 0;
    s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);

    int reboot_ms = 3000;
    cJSON *jreboot = cJSON_GetObjectItem(root, "reboot_ms");
    if (cJSON_IsNumber(jreboot) && jreboot->valueint >= 500) reboot_ms = jreboot->valueint;

    ESP_LOGW(TAG, "AES baru tersimpan. Reboot otomatis dalam %d ms dan masuk pairing gateway.", reboot_ms);
    xTaskCreate(delayed_reboot_task, "aes_reboot", 2048, (void *)(uintptr_t)reboot_ms, 8, NULL);
}

static void publish_ota_status(const char *status, const char *message) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "ota_status");
    cJSON_AddStringToObject(root, "from", "dimmer");
    cJSON_AddNumberToObject(root, "id", node_id());
    cJSON_AddStringToObject(root, "status", status ? status : "");
    cJSON_AddStringToObject(root, "message", message ? message : "");

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!msg) return;

    if (s_gw_paired) radio_link_send_queued(s_gw_mac, msg, true);
    cJSON_free(msg);
}

static bool execute_cmd(const char *cmd, cJSON *root) {
    if (strcmp(cmd, "set") == 0) {
        cJSON *p_item = cJSON_GetObjectItem(root, "p");
        int v = cJSON_GetObjectItem(root, "v") ? cJSON_GetObjectItem(root, "v")->valueint : -1;
        bool changed = false;
        
        if (v >= 0 && p_item != NULL) {
            if (cJSON_IsArray(p_item)) {
                int arr_size = cJSON_GetArraySize(p_item);
                for (int i = 0; i < arr_size; i++) {
                    cJSON *ch_item = cJSON_GetArrayItem(p_item, i);
                    if (cJSON_IsNumber(ch_item) && ch_item->valueint >= 0) {
                        dimmer_pwm_set(ch_item->valueint, v);
                        changed = true;
                    }
                }
            } else if (cJSON_IsNumber(p_item)) {
                int p = p_item->valueint;
                if (p >= 0) {
                    dimmer_pwm_set(p, v);
                    changed = true;
                } else if (p == -1) {
                    for (int i = 0; i < DIMMER_CHANNELS; i++) {
                        dimmer_pwm_set(i, v);
                    }
                    changed = true;
                }
            }
        }
        return changed;
    } else if (strcmp(cmd, "reset") == 0) {
        esp_restart();
    } else if (strcmp(cmd, "rotate_aes") == 0) {
        handle_rotate_aes(root);
    // OTA disabled for dimmer - dimmer tidak memiliki WiFi dan tidak bisa OTA
    // } else if (strcmp(cmd, "ota_start") == 0 || strcmp(cmd, "ota") == 0) {
    //     digitels_ota_start_from_json(root);
    } else if (strcmp(cmd, "status") == 0 || strcmp(cmd, "get_status") == 0) {
        node_protocol_send_status();
    } else if (strcmp(cmd, "factory_reset") == 0) {
        node_storage_factory_reset();
        esp_restart();
    } else if (strcmp(cmd, "unpair_gw") == 0) {
        node_protocol_reset_pairing(); // Gunakan soft reset alih-alih restart hardware
    } else if (strcmp(cmd, "pair") == 0) { // Pair RF
        int p = cJSON_GetObjectItem(root, "p") ? cJSON_GetObjectItem(root, "p")->valueint : -1;
        if (p >= 0) {
            s_rf_pairing_mode = true;
            s_rf_pairing_channel = p;
            s_last_rf_code = 0;
            s_last_rf_ms = 0;
            s_rf_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(60000);
            ESP_LOGI(TAG, "Mode Pairing RF Aktif untuk Channel %d", p);
        }
    } else if (strcmp(cmd, "unpair") == 0) { // Unpair RF ch
        int p = cJSON_GetObjectItem(root, "p") ? cJSON_GetObjectItem(root, "p")->valueint : -1;
        if (p >= 0) {
            for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
                if (s_rf_routes[i].used && s_rf_routes[i].channel == p) s_rf_routes[i].used = false;
            }
            mark_rf_routes_dirty();
        }
    } else if (strcmp(cmd, "unpair_all") == 0) {
        for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) s_rf_routes[i].used = false;
        mark_rf_routes_dirty();
    }
    return false;
}

static bool handle_compact_runtime_cmd(const uint8_t *mac, cJSON *root) {
    cJSON *jt = cJSON_GetObjectItem(root, "t");
    cJSON *jc = cJSON_GetObjectItem(root, "c");
    if (!cJSON_IsString(jt) || strcmp(jt->valuestring, "c") != 0 ||
        !cJSON_IsString(jc) || strcmp(jc->valuestring, "s") != 0) {
        return false;
    }

    cJSON *jf = cJSON_GetObjectItem(root, "f");
    cJSON *jr = cJSON_GetObjectItem(root, "r");
    cJSON *jn = cJSON_GetObjectItem(root, "n");
    cJSON *jid_ack = cJSON_GetObjectItem(root, "id_ack");
    bool has_ack_id = cJSON_IsNumber(jid_ack);
    uint16_t cmd_id = has_ack_id ? (uint16_t)jid_ack->valueint : 0;

    bool from_gateway = s_gw_paired && mac_equal(s_gw_mac, mac);
    bool req_from_lcd = cJSON_IsNumber(jf) && jf->valueint == COMPACT_FROM_LCD;
    bool req_from_gw = cJSON_IsNumber(jf) && jf->valueint == COMPACT_FROM_GW;
    bool target_matches_node =
        cJSON_IsNumber(jr) && jr->valueint == COMPACT_ROLE_DIMMER &&
        (!cJSON_IsNumber(jn) || jn->valueint == node_id() || jn->valueint == 0);

    bool direct_lcd_controller = req_from_lcd && target_matches_node;
    bool from_lcd = req_from_lcd;
    bool controller_can_execute = from_gateway || direct_lcd_controller;
    bool execute_packet = controller_can_execute;

    ESP_LOGD(TAG, "Compact cmd: from_gw=%d from_lcd=%d req_lcd=%d req_gw=%d target=%d",
             from_gateway, from_lcd, req_from_lcd, req_from_gw, target_matches_node);

    if (direct_lcd_controller) {
        // Agar LCD langsung menerima status walau node baru reboot
        add_known_lcd(mac);
    }
    if (has_ack_id) {
        if (from_gateway || from_lcd || (req_from_gw && from_gateway)) {
            execute_packet = controller_can_execute && remember_controller_cmd_id(mac, cmd_id);
            if (!execute_packet) {
                ESP_LOGD(TAG, "  ACK dikirim (duplicate)");
                send_ack_fast(mac, cmd_id);
            } else {
                ESP_LOGD(TAG, "  ACK akan dikirim setelah execute");
            }
        } else {
            ESP_LOGW(TAG, "  ACK TIDAK dikirim - from_gw=%d from_lcd=%d req_gw=%d",
                     from_gateway, from_lcd, req_from_gw);
            execute_packet = false;
        }
    }

    if (execute_packet && controller_can_execute) {
        if (has_ack_id) s_last_executed_cmd_id = cmd_id;
        bool status_after_execute = execute_cmd("set", root);
        if (has_ack_id) {
            ESP_LOGD(TAG, "  Execute OK, ACK dikirim");
            send_ack_fast(mac, cmd_id);
        }
        if (status_after_execute) {
            node_protocol_send_status_priority(true);
        }
    }

    return true;
}

static void node_rx_task(void *arg) {
    node_rx_item_t item;
    while (1) {
        if (xQueueReceive(s_node_rx_queue, &item, portMAX_DELAY) == pdPASS) {
            ESP_LOGD(TAG, "RX: menerima pesan dari %02X:%02X:%02X:%02X:%02X:%02X",
                     item.mac[0], item.mac[1], item.mac[2], item.mac[3], item.mac[4], item.mac[5]);
            cJSON *root = cJSON_Parse(item.json_str);
            if (root) {
                cJSON *jt = cJSON_GetObjectItem(root, "t");
                cJSON *jc = cJSON_GetObjectItem(root, "c");
                cJSON *jf = cJSON_GetObjectItem(root, "f");
                cJSON *jr = cJSON_GetObjectItem(root, "r");
                cJSON *jn = cJSON_GetObjectItem(root, "n");
                cJSON *jid_ack = cJSON_GetObjectItem(root, "id_ack");
                if (cJSON_IsString(jt) && cJSON_IsString(jc)) {
                    ESP_LOGD(TAG, "RX: t=%s c=%s f=%d r=%d n=%d id_ack=%d",
                             jt->valuestring, jc->valuestring,
                             cJSON_IsNumber(jf) ? jf->valueint : -1,
                             cJSON_IsNumber(jr) ? jr->valueint : -1,
                             cJSON_IsNumber(jn) ? jn->valueint : -1,
                             cJSON_IsNumber(jid_ack) ? jid_ack->valueint : -1);
                }

                if (handle_compact_runtime_cmd(item.mac, root)) {
                    cJSON_Delete(root);
                    continue;
                }

                cJSON *jtype = cJSON_GetObjectItem(root, "type");
                cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
                cJSON *jfrom = cJSON_GetObjectItem(root, "from");
                bool has_ack_id = cJSON_IsNumber(jid_ack);
                uint16_t cmd_id = has_ack_id ? (uint16_t)jid_ack->valueint : 0;
                bool execute_packet = true;

                /* Pairing: gateway and LCD are separate controllers. Keep both MACs. */
                bool req_from_lcd = cJSON_IsString(jfrom) && strcmp(jfrom->valuestring, "lcd") == 0;
                bool req_from_gw = cJSON_IsString(jfrom) && strcmp(jfrom->valuestring, "gw") == 0;
                bool from_gateway = s_gw_paired && mac_equal(s_gw_mac, item.mac);

                // Channel ESP-NOW tetap: info channel dari gateway diabaikan
                if (cJSON_IsString(jtype) &&
                    (strcmp(jtype->valuestring, "hb_ack") == 0 ||
                     strcmp(jtype->valuestring, "ch_change") == 0 ||
                     strcmp(jtype->valuestring, "beacon") == 0)) {
                    cJSON_Delete(root);
                    continue;
                }

                // Handle LCD hello packet - LCD tidak perlu di-allowlist, AES sudah jadi security
                cJSON *jhello = cJSON_GetObjectItem(root, "hello");
                cJSON *jrole = cJSON_GetObjectItem(root, "role");
                if (cJSON_IsBool(jhello) && cJSON_IsTrue(jhello) &&
                    cJSON_IsString(jrole) && strcmp(jrole->valuestring, "lcd") == 0) {
                    // Hanya LCD yang sudah mendaftarkan node ini (bind). Hello broadcast
                    // diabaikan agar LCD unit lain tidak mengisi daftar LCD.
                    if (!cJSON_IsTrue(cJSON_GetObjectItem(root, "bind"))) {
                        cJSON_Delete(root);
                        continue;
                    }
                    add_known_lcd(item.mac);
                    ESP_LOGI(TAG, "LCD hello diterima: %02X:%02X:%02X:%02X:%02X:%02X (AES security aktif)",
                             item.mac[0], item.mac[1], item.mac[2], item.mac[3], item.mac[4], item.mac[5]);
                    // Kirim ack ke LCD agar tahu dimmer sudah menerima
                    cJSON *jnode = cJSON_GetObjectItem(root, "node");
                    if (cJSON_IsNumber(jnode)) {
                        cJSON *ack_root = cJSON_CreateObject();
                        cJSON_AddStringToObject(ack_root, "type", "cmd");
                        cJSON_AddStringToObject(ack_root, "cmd", "ack");
                        cJSON_AddStringToObject(ack_root, "from", "dimmer");
                        cJSON_AddNumberToObject(ack_root, "id", jnode->valueint);
                        cJSON_AddStringToObject(ack_root, "role", "dimmer");
                        char *ack_msg = cJSON_PrintUnformatted(ack_root);
                        cJSON_Delete(ack_root);
                        if (ack_msg) {
                            radio_link_send_queued(item.mac, ack_msg, true);
                            free(ack_msg);
                        }
                    }
                    // Selalu kirim status: LCD yang baru reboot butuh state terbaru
                    node_protocol_send_status_priority(true);
                    cJSON_Delete(root);
                    continue;
                }

                bool target_matches_node = false;
                if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0) {
                    cJSON *jto = cJSON_GetObjectItem(root, "to");
                    cJSON *jid = cJSON_GetObjectItem(root, "id");
                    target_matches_node =
                        cJSON_IsString(jto) &&
                        (strcmp(jto->valuestring, "dimmer") == 0 || strcmp(jto->valuestring, "all") == 0) &&
                        (!cJSON_IsNumber(jid) || jid->valueint == node_id() || jid->valueint == 0);
                }
                if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
                    cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "req") == 0) {

                    if (req_from_gw && (!s_gw_paired || from_gateway || target_matches_node)) {
                        memcpy(s_gw_mac, item.mac, 6);
                        s_gw_paired = true;
                        s_gw_pairing_mode = false; // Matikan mode pairing gateway
                        node_storage_save_gw_mac(s_gw_mac);
                        radio_link_add_peer(s_gw_mac);
                        ESP_LOGI(TAG, "Berhasil Pairing ke Gateway di Channel %d!", radio_link_current_channel());
                        update_pairing_led(); // Matikan LED indicator
                    }
                }

                bool direct_lcd_controller = req_from_lcd && target_matches_node;
                if (direct_lcd_controller) {
                    // AES sudah jadi security layer
                    add_known_lcd(item.mac);
                }

                bool from_lcd = req_from_lcd;
                bool controller_can_execute = from_gateway || direct_lcd_controller;
                bool set_cmd = cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
                               cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "set") == 0;
                bool ack_after_execute = has_ack_id && controller_can_execute && set_cmd;
                if (has_ack_id) {
                    if (from_gateway || from_lcd || direct_lcd_controller) {
                        execute_packet = controller_can_execute && remember_controller_cmd_id(item.mac, cmd_id);
                        if (!ack_after_execute || !execute_packet) {
                            send_ack_fast(item.mac, cmd_id);
                        }
                    } else {
                        execute_packet = false;
                    }
                }

                if (execute_packet && controller_can_execute) {
                    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 && cJSON_IsString(jcmd)) {
                        bool lcd_runtime_cmd = direct_lcd_controller &&
                            (strcmp(jcmd->valuestring, "set") == 0 ||
                             strcmp(jcmd->valuestring, "pair") == 0 ||
                             strcmp(jcmd->valuestring, "unpair") == 0 ||
                             strcmp(jcmd->valuestring, "unpair_all") == 0 ||
                             strcmp(jcmd->valuestring, "reset") == 0);
                        if (from_gateway || lcd_runtime_cmd) {
                            if (has_ack_id) s_last_executed_cmd_id = cmd_id;
                            bool status_after_execute = execute_cmd(jcmd->valuestring, root);
                            if (ack_after_execute) {
                                send_ack_fast(item.mac, cmd_id);
                            }
                            if (status_after_execute) {
                                node_protocol_send_status_priority(true);
                            }
                        }
                    }
                }

                cJSON_Delete(root);
            }
        }
    }
}

static void node_tick_task(void *arg) {
    while (1) {
        flush_rf_routes_if_due(radio_link_now_ms());
        update_pairing_led();

        // Check LCD pairing timeout
        if (s_lcd_pairing_mode && xTaskGetTickCount() > s_lcd_pairing_timeout) {
            s_lcd_pairing_mode = false;
            ESP_LOGI(TAG, "LCD pairing timeout, mode pairing dinonaktifkan");
            update_pairing_led();
        }

        uint32_t now = radio_link_now_ms();

        // Channel tetap: pairing gateway cukup mengirim hello berkala tanpa pindah channel
        // Juga berlaku bila sudah pairing gateway: LCD belajar node dari hello ini
        if (s_gw_pairing_mode) {
            if (s_last_pairing_hello_ms == 0 || (now - s_last_pairing_hello_ms) >= GW_PAIRING_HELLO_MS) {
                s_last_pairing_hello_ms = now;
                send_hello_packet();
            }

            if (xTaskGetTickCount() > s_gw_pairing_timeout) {
                ESP_LOGW(TAG, "Timeout mencari gateway, mode pairing dihentikan.");
                s_gw_pairing_mode = false;
                update_pairing_led();
            }
        }

        // Status dikirim ke LCD (dan gateway bila ada) walau belum pairing gateway
        if (s_last_status_ms == 0 || (now - s_last_status_ms) >= STATUS_INTERVAL_MS) {
            s_last_status_ms = now;
            node_protocol_send_status();
        }

        vTaskDelay(pdMS_TO_TICKS(100));

        if (s_rf_pairing_mode && xTaskGetTickCount() > s_rf_pairing_timeout) {
            s_rf_pairing_mode = false;
            ESP_LOGW(TAG, "Timeout Pairing RF");
            update_pairing_led();
        }
    }
}

void node_protocol_init(void) {
    s_node_rx_queue = xQueueCreate(16, sizeof(node_rx_item_t));
    if (node_storage_load_gw_mac(s_gw_mac)) {
        s_gw_paired = true;
    } else {
        // Jika belum pairing saat boot, otomatis masuk mode pairing gateway
        s_gw_pairing_mode = true;
        s_last_pairing_hello_ms = 0;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
    }
    node_storage_load_rf(s_rf_routes);

    // OTA disabled for dimmer - dimmer tidak memiliki WiFi dan tidak bisa OTA
    // digitels_ota_context_t ota_ctx = {
    //     .role = DIGITELS_DEVICE_DIMMER,
    //     .role_name = "dimmer",
    //     .node_id = node_id(),
    //     .status_cb = publish_ota_status,
    // };
    // digitels_ota_init(&ota_ctx);
}

void node_protocol_start(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    radio_link_add_peer(bcast);
    if (s_gw_paired) {
        radio_link_add_peer(s_gw_mac);
    }

    xTaskCreate(node_rx_task, "node_rx", 4096, NULL, 6, NULL);
    xTaskCreate(node_tick_task, "node_tick", 4096, NULL, 5, NULL);
}

void node_protocol_process_json(const uint8_t *mac, const char *json_str) {
    node_rx_item_t item;
    memcpy(item.mac, mac, 6);
    strncpy(item.json_str, json_str, sizeof(item.json_str) - 1);
    item.json_str[sizeof(item.json_str) - 1] = '\0';
    if (xQueueSend(s_node_rx_queue, &item, 0) != pdPASS) {
        node_rx_item_t dropped;
        (void)xQueueReceive(s_node_rx_queue, &dropped, 0);
        (void)xQueueSend(s_node_rx_queue, &item, 0);
        ESP_LOGW(TAG, "RX queue penuh, paket lama dibuang");
    }
}

void node_protocol_process_rf(uint32_t code) {
    if (code == 0) return;

    if (s_rf_pairing_mode) {
        uint32_t now = radio_link_now_ms();
        if (code == s_last_rf_code && (now - s_last_rf_ms) < RF_PAIRING_DUP_MS) {
            ESP_LOGD(TAG, "RF pairing duplicate diabaikan code=%lu dt=%lu", code, now - s_last_rf_ms);
            return;
        }
        s_last_rf_code = code;
        s_last_rf_ms = now;

        bool updated = false;
        for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
            if (s_rf_routes[i].used && s_rf_routes[i].code == code) {
                s_rf_routes[i].channel = s_rf_pairing_channel;
                ESP_LOGI(TAG, "RF Code %lu diupdate ke channel %d", code, s_rf_pairing_channel);
                s_rf_pairing_mode = false;
                mark_rf_routes_dirty();
                updated = true;
                break;
            }
        }
        
        if (!updated) {
            for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
                if (!s_rf_routes[i].used) {
                    s_rf_routes[i].used = true;
                    s_rf_routes[i].channel = s_rf_pairing_channel;
                    s_rf_routes[i].code = code;
                    ESP_LOGI(TAG, "RF Code %luipasangkan ke channel %d", code, s_rf_pairing_channel);
                    mark_rf_routes_dirty();
                    break;
                }
            }
        }

        // Handle retry count for robust pairing
        if (s_rf_pairing_retry_count > 1) {
            s_rf_pairing_retry_count--;
            ESP_LOGI(TAG, "RF pairing retry remaining: %d", s_rf_pairing_retry_count);
            // Keep pairing mode active, reset duplicate detection for next code
            s_last_rf_code = 0;
            s_last_rf_ms = 0;
        } else {
            // All retries complete, exit pairing mode
            s_rf_pairing_mode = false;
            ESP_LOGI(TAG, "RF pairing channel %d selesai", s_rf_pairing_channel);
            update_pairing_led(); // Matikan LED indicator
        }
        return; // Hentikan proses jika sedang mode pairing
    }

    uint32_t now = radio_link_now_ms();
    if (code == s_last_rf_code && (now - s_last_rf_ms) < RF_DEDUP_MS) {
        ESP_LOGD(TAG, "RF duplicate diabaikan code=%lu dt=%lu", code, now - s_last_rf_ms);
        return;
    }
    s_last_rf_code = code;
    s_last_rf_ms = now;

    bool matched = false;
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
        if (s_rf_routes[i].used && s_rf_routes[i].code == code) {
            matched = true;
            if (s_rf_routes[i].channel >= DIMMER_CHANNELS) {
                ESP_LOGW(TAG, "RF route invalid code=%lu channel=%u", code, s_rf_routes[i].channel);
                continue;
            }
            int target = dimmer_pwm_get(s_rf_routes[i].channel) > 0 ? 0 : 255;
            dimmer_pwm_set(s_rf_routes[i].channel, target);
            ESP_LOGI(TAG, "RF code=%lu toggle channel=%u target=%d", code, s_rf_routes[i].channel, target);
            node_protocol_send_status_priority(true);
            break;
        }
    }

    if (!matched) {
        ESP_LOGW(TAG, "RF code=%lu diterima tapi belum dipair ke channel dimmer", code);
    }
}

void node_protocol_start_rf_pairing(int channel) {
    s_rf_pairing_mode = true;
    s_rf_pairing_channel = channel;
    s_rf_pairing_retry_count = 1;  // Default 1x
    s_last_rf_code = 0;
    s_last_rf_ms = 0;
    s_rf_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(60000);
    ESP_LOGI(TAG, "Mode Pairing RF Aktif untuk Channel %d (via Tombol)", channel);
}

void node_protocol_start_rf_pairing_with_retry(int channel, int retry_count) {
    s_rf_pairing_mode = true;
    s_rf_pairing_channel = channel;
    s_rf_pairing_retry_count = (retry_count > 0) ? retry_count : 1;
    s_last_rf_code = 0;
    s_last_rf_ms = 0;
    s_rf_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(60000);
    ESP_LOGI(TAG, "Mode Pairing RF Channel %d, retry %dx (via Tombol)",
             channel, s_rf_pairing_retry_count);
    update_pairing_led(); // Langsung update LED
}
