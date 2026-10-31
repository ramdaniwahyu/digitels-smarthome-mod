#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include "node_storage.h"

#ifdef __cplusplus
extern "C" {
#endif

#define WIFI_AP_MAX_CONN 4

// Memulai WiFi dalam mode jaringan dan konfigurasi yang tersimpan.
void wifi_manager_start(void);

wifi_net_mode_t wifi_manager_get_mode(void);
const char *wifi_manager_mode_name(void);
void wifi_manager_get_ap_config(char *ssid, size_t ssid_size,
                                char *password, size_t password_size,
                                uint8_t *channel);
bool wifi_manager_save_ap_config(const char *ssid, const char *password, int channel);
bool wifi_manager_set_mode(wifi_net_mode_t mode);

bool wifi_manager_is_connected(void);
int  wifi_manager_get_rssi(void);
void wifi_manager_get_ip(char *out, size_t out_size);
void wifi_manager_get_ssid(char *out, size_t out_size);
bool wifi_manager_is_ap_active(void);

// Simpan kredensial WiFi baru lalu coba hubungkan kembali.
bool wifi_manager_reconnect(const char *ssid, const char *password);

#ifdef __cplusplus
}
#endif
