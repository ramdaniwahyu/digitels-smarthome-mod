/**
 * @file digitels_ota.c
 * @brief Common OTA functions - Digunakan oleh Gateway dan LCD
 *
 * File ini berisi kode umum yang dipakai oleh semua device:
 * - JSON parsing
 * - NVS operations
 * - Target matching
 * - Partition operations
 */

#include "digitels_ota.h"

#include <string.h>
#include <stdlib.h>

#include "cJSON.h"
#include "esp_app_desc.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "nvs.h"
#include "radio_link.h"

static const char *TAG = "DIGITELS_OTA";

#define OTA_NVS_NAMESPACE   "digitels_ota"
#define OTA_NVS_KEY_CMD_ID "last_ota_cmd_id"

// Weak function - bisa di-override oleh LCD-specific implementation
// Default implementation untuk Gateway (WiFi sudah ready)
__attribute__((weak))
bool digitels_ota_ensure_wifi(void) {
    // Untuk Gateway: WiFi sudah terkoneksi, tinggal cek status
    wifi_ap_record_t ap_info = {0};
    esp_err_t err = esp_wifi_sta_get_ap_info(&ap_info);
    if (err == ESP_OK) {
        ESP_LOGI(TAG, "WiFi: Already connected to %s (ch=%d)",
                 ap_info.ssid, ap_info.primary);
        return true;
    }

    ESP_LOGW(TAG, "WiFi: Not connected");
    return false;
}

// =============================================================================
// NVS Operations
// =============================================================================

/**
 * @brief Save last OTA command ID to NVS
 */
void digitels_ota_save_cmd_id(const char *cmd_id) {
    if (!cmd_id || cmd_id[0] == '\0') return;

    nvs_handle_t handle;
    esp_err_t err = nvs_open(OTA_NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "NVS: Failed to open for cmd_id: %s", esp_err_to_name(err));
        return;
    }

    err = nvs_set_str(handle, OTA_NVS_KEY_CMD_ID, cmd_id);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "NVS: Failed to set cmd_id: %s", esp_err_to_name(err));
    } else {
        err = nvs_commit(handle);
        if (err == ESP_OK) {
            ESP_LOGI(TAG, "NVS: Saved cmd_id=%s", cmd_id);
        }
    }
    nvs_close(handle);
}

/**
 * @brief Get last OTA command ID from NVS
 */
const char* digitels_ota_get_last_cmd_id(void) {
    static char s_last_cmd_id[64] = {0};
    s_last_cmd_id[0] = '\0';

    nvs_handle_t handle;
    esp_err_t err = nvs_open(OTA_NVS_NAMESPACE, NVS_READONLY, &handle);
    if (err != ESP_OK) {
        return s_last_cmd_id;
    }

    size_t required_size = sizeof(s_last_cmd_id);
    err = nvs_get_str(handle, OTA_NVS_KEY_CMD_ID, s_last_cmd_id, &required_size);
    if (err == ESP_OK) {
        ESP_LOGI(TAG, "NVS: Retrieved cmd_id=%s", s_last_cmd_id);
    }
    nvs_close(handle);

    return s_last_cmd_id;
}

// =============================================================================
// Role Name
// =============================================================================

const char* digitels_ota_role_name(digitels_device_role_t role) {
    switch (role) {
        case DIGITELS_DEVICE_GATEWAY: return "gateway";
        case DIGITELS_DEVICE_LCD:     return "lcd";
        case DIGITELS_DEVICE_RELAY:    return "relay";
        case DIGITELS_DEVICE_DIMMER:   return "dimmer";
        default:                       return "unknown";
    }
}
