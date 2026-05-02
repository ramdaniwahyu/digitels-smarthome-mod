#include "esp_log.h"
#include "radio_link.h"
#include "nextion_uart.h"
#include "cJSON.h"
#include "lcd_store.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <string.h>

#ifndef CONFIG_DIGITELS_NODE_ID
#define CONFIG_DIGITELS_NODE_ID 5 // Misal ID LCD adalah 5
#endif

#define NEXTION_TX_PIN 17
#define NEXTION_RX_PIN 16

static const char *TAG = "lcd_logic";
static uint8_t s_gw_mac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF}; 
static bool s_gw_paired = false;
static bool s_gw_pairing_mode = false;
static uint32_t s_gw_pairing_timeout = 0;
static uint8_t s_current_channel = 1;

static void send_hello_packet(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "hello", true);
    cJSON_AddStringToObject(root, "role", "lcd");
    cJSON_AddNumberToObject(root, "node", CONFIG_DIGITELS_NODE_ID);
    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (msg) { radio_link_send_queued(bcast, msg, false); free(msg); }
}

static void lcd_on_recv(const uint8_t *mac, const char *json_str) {
    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    cJSON *jfrom = cJSON_GetObjectItem(root, "from");

    // Pairing konfirmasi dari gateway
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "req") == 0 &&
        cJSON_IsString(jfrom) && strcmp(jfrom->valuestring, "gw") == 0 &&
        !s_gw_paired) {

        memcpy(s_gw_mac, mac, 6);
        s_gw_paired = true;
        s_gw_pairing_mode = false; 
        
        lcd_store_save_gw_mac(s_gw_mac);
        lcd_store_save_gw_channel(s_current_channel);
        radio_link_add_peer(s_gw_mac);
        
        ESP_LOGI(TAG, "Berhasil Pairing ke Gateway di Channel %d!", s_current_channel);
    }
    // Jika ada command dari gateway untuk LCD, tangani di sini:
    // else if (s_gw_paired && memcmp(s_gw_mac, mac, 6) == 0) { ... }
    
    cJSON_Delete(root);
}

// Struktur untuk pemetaan ID Komponen Nextion ke fungsi Gateway
typedef enum {
    TARGET_NONE,
    TARGET_LAMP,
    TARGET_GROUP
} target_type_t;

typedef struct {
    uint8_t page_id;
    uint8_t comp_id;
    target_type_t target;
    int target_id;
} nextion_map_t;

// --- TABEL MAPPING ---
static const nextion_map_t s_mappings[] = {
    { 0, 1, TARGET_LAMP, 0 }, 
    { 0, 2, TARGET_LAMP, 1 }, 
    { 0, 3, TARGET_LAMP, 2 }, 
    { 0, 4, TARGET_LAMP, 3 }, 
    { 0, 5, TARGET_LAMP, 4 }, 
    { 0, 6, TARGET_LAMP, 5 }, 
    
    { 1, 2, TARGET_GROUP, 0 }, 
    { 1, 3, TARGET_GROUP, 1 }, 
    { 1, 5, TARGET_GROUP, 2 }, 
};
#define MAPPING_COUNT (sizeof(s_mappings) / sizeof(s_mappings[0]))

static void on_nextion_touch(uint8_t page, uint8_t component, bool pressed) {
    if (!pressed) return; 
    if (!s_gw_paired) {
        ESP_LOGW(TAG, "Belum pairing dengan Gateway, perintah diabaikan.");
        return;
    }

    const nextion_map_t *map = NULL;
    for (int i = 0; i < MAPPING_COUNT; i++) {
        if (s_mappings[i].page_id == page && s_mappings[i].comp_id == component) {
            map = &s_mappings[i];
            break;
        }
    }

    if (!map || map->target == TARGET_NONE) {
        ESP_LOGD(TAG, "Unmapped Nextion Touch - Page: %d, Comp: %d", page, component);
        return;
    }

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "control");
    
    if (map->target == TARGET_LAMP) {
        cJSON_AddStringToObject(cmd, "target", "lamp");
    } else if (map->target == TARGET_GROUP) {
        cJSON_AddStringToObject(cmd, "target", "group");
    }
    
    cJSON_AddNumberToObject(cmd, "id", map->target_id);
    cJSON_AddNumberToObject(cmd, "value", 254); // 254 = Toggle (Auto ON/OFF)

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (msg) {
        ESP_LOGI(TAG, "Sending control to gateway: %s", msg);
        // Kirim hanya ke gateway yg sudah dipairing
        radio_link_send_queued(s_gw_mac, msg, true);
        free(msg);
    }
}

static void lcd_tick_task(void *arg) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    while (1) {
        if (!s_gw_paired) {
            if (s_gw_pairing_mode) {
                s_current_channel++;
                if (s_current_channel > 13) s_current_channel = 1;
                ESP_LOGI(TAG, "Mencari gateway di channel %d...", s_current_channel);
                radio_link_restart(s_current_channel);
                radio_link_add_peer(bcast);
                vTaskDelay(pdMS_TO_TICKS(100)); // Beri waktu chip radio mengunci frekuensi
                send_hello_packet();
                
                if (xTaskGetTickCount() > s_gw_pairing_timeout) {
                    ESP_LOGW(TAG, "Timeout mencari gateway, mode pairing dihentikan.");
                    s_gw_pairing_mode = false;
                } else {
                    vTaskDelay(pdMS_TO_TICKS(1400)); // Pindah channel setiap 1.5 detik
                }
            } else {
                vTaskDelay(pdMS_TO_TICKS(1000));
            }
        } else {
            // Bisa mengirim status LCD / ping ke gateway jika perlu
            vTaskDelay(pdMS_TO_TICKS(30000));
        }
    }
}

void lcd_logic_init(void) {
    lcd_store_init();
    
    if (!lcd_store_load_gw_channel(&s_current_channel)) {
        s_current_channel = 1;
    }
    
    radio_link_init(s_current_channel, lcd_on_recv);
    
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    radio_link_add_peer(bcast);

    if (lcd_store_load_gw_mac(s_gw_mac)) {
        s_gw_paired = true;
        radio_link_add_peer(s_gw_mac);
        ESP_LOGI(TAG, "Gateway MAC loaded dari NVS. Sudah terhubung.");
    } else {
        s_gw_pairing_mode = true;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        ESP_LOGI(TAG, "Gateway MAC tidak ditemukan. Masuk mode pairing 2 menit.");
    }

    nextion_init(NEXTION_TX_PIN, NEXTION_RX_PIN, on_nextion_touch);
    
    xTaskCreate(lcd_tick_task, "lcd_tick", 4096, NULL, 5, NULL);
    
    ESP_LOGI(TAG, "lcd logic initialized");
}
