#pragma once
#include <stdint.h>
#include <stddef.h>
#include <stdbool.h>
#include "app_config.h"

#ifdef __cplusplus
extern "C" {
#endif

#define MAX_LOCAL_RF_ROUTES 20

// Mode jaringan ESP32
typedef enum {
    WIFI_MODE_AP_ONLY = 0,  // ESP32 memancarkan WiFi (Access Point) - mode utama
    WIFI_MODE_STA_ONLY = 1, // ESP32 hanya connect ke router
    WIFI_MODE_AP_STA = 2,   // Connect ke router + AP ESP32 tetap aktif
} wifi_net_mode_t;

#define NODE_AP_SSID_MAX 33
#define NODE_AP_PASS_MAX 65
#define NODE_AP_CHANNEL_DEFAULT 1
#define NODE_AP_SSID_DEFAULT "wrart"
#define NODE_AP_SSID_LEGACY "Digitels-Relay"
#define NODE_AP_PASS_DEFAULT "digitels123"

typedef struct {
    bool used;
    uint32_t code;
    uint8_t channel; // 0-5
} node_rf_route_t;

void node_storage_init(void);

void node_storage_load_rf(node_rf_route_t *routes);
void node_storage_save_rf(const node_rf_route_t *routes);

// Menghapus semua route RF (data WiFi tetap dipertahankan)
void node_storage_factory_reset(void);

// --- Konfigurasi jaringan (Access Point / router) ---
void node_storage_load_net(wifi_net_mode_t *mode,
                           char *ap_ssid, size_t ap_ssid_size,
                           char *ap_pass, size_t ap_pass_size,
                           uint8_t *ap_channel);
void node_storage_save_net(wifi_net_mode_t mode,
                           const char *ap_ssid,
                           const char *ap_pass,
                           uint8_t ap_channel);

#ifdef __cplusplus
}
#endif
