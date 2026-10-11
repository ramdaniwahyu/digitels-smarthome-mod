#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "cJSON.h"
#include "digitels_config.h"

// Default MQTT broker URL for LCD Direct MQTT
#ifndef DIGITELS_OTA_MQTT_URI
#define DIGITELS_OTA_MQTT_URI "mqtt://engineering:engineering2026@172.16.0.75:1883"
#endif

// Default backend URL for HTTP status (LCD fallback)
#ifndef DIGITELS_OTA_BACKEND_URL
#define DIGITELS_OTA_BACKEND_URL "http://192.168.55.6:3001"
#endif

// =============================================================================
// COMMON API - Digunakan oleh semua device
// =============================================================================

const char* digitels_ota_get_last_cmd_id(void);
bool digitels_ota_start_from_json(cJSON *root);
bool digitels_ota_is_running(void);
bool digitels_ota_is_download_complete(void);
const char* digitels_ota_role_name(digitels_device_role_t role);

// =============================================================================
// GATEWAY API - Untuk Gateway LCD (1br/2br)
// =============================================================================

typedef void (*digitels_ota_status_cb_t)(const char *status, const char *message);

typedef struct {
    digitels_device_role_t role;
    const char *role_name;
    int node_id;
    digitels_ota_status_cb_t status_cb;
} digitels_ota_context_t;

/**
 * @brief Initialize OTA untuk Gateway
 * Gateway menggunakan MQTT untuk status dan esp_http_client untuk download
 */
void digitels_ota_gateway_init(const digitels_ota_context_t *ctx);

/**
 * @brief Check if WiFi is configured for OTA
 * Hanya untuk Gateway
 */
bool digitels_ota_is_wifi_configured(void);

/**
 * @brief Force restore ESP-NOW channel (for error recovery)
 * Untuk Gateway, ini tidak diperlukan
 */
void digitels_ota_restore_espnow_channel(void);

// =============================================================================
// LCD API - Untuk LCD Pure
// =============================================================================

/**
 * @brief Initialize OTA untuk LCD Pure
 * LCD Pure menggunakan HTTP untuk status dan download
 * Tidak menggunakan MQTT
 */
void digitels_ota_lcd_init(void);

/**
 * @brief Get saved ESP-NOW channel (for LCD only)
 */
uint8_t digitels_ota_get_saved_channel(void);

/**
 * @brief Ensure WiFi is ready for Nextion OTA download
 * Initializes TCP/IP stack if needed and connects to WiFi
 * For LCD Pure only
 */
bool digitels_ota_ensure_wifi(void);

/**
 * @brief Check if WiFi/TCP-IP is ready for HTTP operations
 * For LCD Pure only
 */
bool digitels_ota_is_wifi_ready(void);

/**
 * @brief Set gateway MAC for status reporting
 * Call this before starting OTA so LCD can send status to gateway
 */
void digitels_ota_set_gw_mac(const uint8_t *mac);

/**
 * @brief Set MQTT room base topic for LCD OTA status
 * Call this before starting Nextion OTA
 * Example: "wrart/living-room-2br"
 */
void digitels_ota_set_mqtt_room(const char *room_base);

/**
 * @brief Publish Nextion OTA progress via MQTT
 * For LCD Pure only - sends direct to MQTT broker
 */
void digitels_ota_mqtt_publish(const char *phase, int progress, int speed_kbps,
                               int eta_seconds, int bytes_current, int bytes_total,
                               const char *message);

/**
 * @brief Disconnect MQTT for LCD Pure
 * Called after OTA completes to restore ESP-NOW
 */
void digitels_ota_mqtt_disconnect(void);

// =============================================================================
// INTERNAL - Dipakai oleh LCD OTA
// =============================================================================

/**
 * @brief HTTP status sender untuk LCD
 * Pastikan TCP/IP stack ready sebelum memanggil ini
 */
void digitels_ota_http_status(const char *status, const char *message, int progress, int total_bytes);
