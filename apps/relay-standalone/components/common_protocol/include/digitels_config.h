#pragma once

#include <stdbool.h>
#include <stdint.h>

#define DIGITELS_DEFAULT_AES_KEY { \
    0x10, 0x22, 0x33, 0x44, \
    0x55, 0x66, 0x77, 0x88, \
    0x90, 0xAB, 0xBC, 0xCD, \
    0xDE, 0xEF, 0x12, 0x34  \
}

#define DIGITELS_WIFI_SSID      "Mi TV"
#define DIGITELS_WIFI_PASSWORD  "803612016"

#define DIGITELS_DEFAULT_ROOM_NAME ""

#define DIGITELS_TIMEZONE       "WITA-8"
#define DIGITELS_SNTP_SERVER    "pool.ntp.org"

#define DIGITELS_GW_WIFI_CHANNEL 1

#define DIGITELS_LCD_NEXTION_TX_PIN 17
#define DIGITELS_LCD_NEXTION_RX_PIN 16

#define DIGITELS_DEFAULT_LCD_NODE_ID    5
#define DIGITELS_DEFAULT_RELAY_NODE_ID  1
#define DIGITELS_DEFAULT_DIMMER_NODE_ID 1

typedef enum {
    DIGITELS_DEVICE_GATEWAY = 0,
    DIGITELS_DEVICE_LCD,
    DIGITELS_DEVICE_RELAY,
    DIGITELS_DEVICE_DIMMER,
} digitels_device_role_t;

typedef enum {
    DIGITELS_LCD_ZONE_MASTER = 0,
    DIGITELS_LCD_ZONE_GUEST = 1,
} digitels_lcd_zone_t;

#ifndef DIGITELS_DEFAULT_LCD_ZONE
#define DIGITELS_DEFAULT_LCD_ZONE DIGITELS_LCD_ZONE_MASTER
#endif

// Backend server URL for HTTP OTA status
#define DIGITELS_OTA_BACKEND_URL   "http://172.16.0.75:3001"

typedef struct {
    uint8_t aes_key[16];
    char wifi_ssid[33];
    char wifi_password[65];
    char room_name[64];
    char timezone[32];
    char backend_url[128];  // HTTP backend for OTA status
    int node_id;
    uint8_t gw_channel;
    digitels_lcd_zone_t lcd_zone;
} digitels_runtime_config_t;

static inline void digitels_default_aes_key(uint8_t key_out[16]) {
    const uint8_t key[16] = DIGITELS_DEFAULT_AES_KEY;
    for (int i = 0; i < 16; i++) {
        key_out[i] = key[i];
    }
}

void digitels_config_load(digitels_runtime_config_t *cfg, digitels_device_role_t role);
const digitels_runtime_config_t *digitels_config_current(void);
int digitels_config_get_node_id(int fallback);
void digitels_config_load_room_name(char *name_out, int max_len);
bool digitels_config_parse_aes_hex(const char *hex, uint8_t out[16]);
bool digitels_config_save_aes_hex(const char *hex);
void digitels_config_console_start(digitels_device_role_t role);

// --- Tambahan untuk relay standalone (setting WiFi lewat web UI) ---
// Menyimpan SSID/password WiFi ke NVS namespace "digitels" (key: ssid/pass).
bool digitels_config_save_wifi(const char *ssid, const char *password);

// Mengambil SSID yang tersimpan (tidak termasuk password).
const char *digitels_config_get_wifi_ssid(void);
