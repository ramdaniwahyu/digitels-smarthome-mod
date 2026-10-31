#include "esp_log.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "esp_system.h"
#include "nvs_flash.h"
#include "mdns.h"

#include "wifi_manager.h"
#include "digitels_config.h"
#include "relay_logic.h"
#include "node_storage.h"

#include <string.h>
#include <stdio.h>

static const char *TAG = "wifi_manager";

// Password WPA2 minimal 8 karakter (standar WiFi)
#define AP_PASS_MIN_LEN 8
#define WIFI_MDNS_HOSTNAME "wrart"

static bool s_connected = false;
static bool s_ap_active = false;
static int s_rssi = 0;
static char s_ip[16] = {0};
static char s_ssid[33] = {0};
static char s_password[65] = {0};

// Konfigurasi Access Point
static char s_ap_ssid[NODE_AP_SSID_MAX] = {0};
static char s_ap_pass[NODE_AP_PASS_MAX] = {0};
static uint8_t s_ap_channel = NODE_AP_CHANNEL_DEFAULT;
static wifi_net_mode_t s_mode = WIFI_MODE_AP_ONLY;

static esp_netif_t *s_sta_netif = NULL;
static esp_netif_t *s_ap_netif = NULL;

static void sta_connect(void);
static void apply_ap_config(void);
static void apply_sta_config(void);
static void apply_mode(void);

static void update_ip_from_netif(void) {
    if (!s_sta_netif) return;
    esp_netif_ip_info_t ip;
    if (esp_netif_get_ip_info(s_sta_netif, &ip) == ESP_OK && ip.ip.addr != 0) {
        snprintf(s_ip, sizeof(s_ip), IPSTR, IP2STR(&ip.ip));
    }
}

static void wifi_event_handler(void *arg, esp_event_base_t event_base, int32_t event_id, void *event_data) {
    (void)arg;

    if (event_base == WIFI_EVENT) {
        switch (event_id) {
            case WIFI_EVENT_STA_START: {
                sta_connect();
                break;
            }
            case WIFI_EVENT_STA_CONNECTED: {
                wifi_event_sta_connected_t *e = (wifi_event_sta_connected_t *)event_data;
                snprintf(s_ssid, sizeof(s_ssid), "%s", e->ssid);
                s_connected = true;
                s_rssi = 0;

                relay_logic_log("WiFi terhubung: %s", s_ssid);
                ESP_LOGI(TAG, "STA terhubung ke %s", s_ssid);
                break;
            }
            case WIFI_EVENT_STA_DISCONNECTED: {
                s_connected = false;
                s_ip[0] = '\0';

                if (s_mode == WIFI_MODE_AP_STA) {
                    ESP_LOGI(TAG, "AP tetap aktif sebagai akses lokal");
                }
                if (s_mode != WIFI_MODE_AP_ONLY && s_ssid[0] != '\0') {
                    esp_err_t err = esp_wifi_connect();
                    if (err != ESP_OK) {
                        ESP_LOGW(TAG, "Gagal mencoba ulang koneksi router: %s",
                                 esp_err_to_name(err));
                    }
                }
                relay_logic_log("WiFi terputus");
                ESP_LOGW(TAG, "STA terputus");
                break;
            }
            case WIFI_EVENT_AP_START: {
                s_ap_active = true;
                ESP_LOGI(TAG, "Access Point aktif: '%s' - buka http://%s.local/ "
                              "(alternatif http://192.168.4.1/)",
                         s_ap_ssid, WIFI_MDNS_HOSTNAME);
                break;
            }
            case WIFI_EVENT_AP_STOP: {
                s_ap_active = false;
                break;
            }
            default:
                break;
        }
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        update_ip_from_netif();
        ip_event_got_ip_t *e = (ip_event_got_ip_t *)event_data;
        ESP_LOGI(TAG, "STA mendapat IP: " IPSTR, IP2STR(&e->ip_info.ip));
        ESP_LOGI(TAG, "Web UI dapat diakses melalui http://%s.local/",
                 WIFI_MDNS_HOSTNAME);
    }
}

// --- Konfigurasi Access Point ---
// Catatan: setting AP hanya boleh diubah saat AP sedang tidak aktif,
//          karena itu seluruh konfigurasi dibaca ulang saat boot.
static void apply_ap_config(void) {
    wifi_config_t ap_cfg;
    memset(&ap_cfg, 0, sizeof(ap_cfg));

    ap_cfg.ap.ssid_len = (uint8_t)strlen(s_ap_ssid);
    memcpy(ap_cfg.ap.ssid, s_ap_ssid, ap_cfg.ap.ssid_len);
    ap_cfg.ap.channel = s_ap_channel;
    ap_cfg.ap.max_connection = WIFI_AP_MAX_CONN;

    if (s_ap_pass[0] != '\0') {
        ap_cfg.ap.authmode = WIFI_AUTH_WPA2_PSK;
        memcpy(ap_cfg.ap.password, s_ap_pass, strlen(s_ap_pass));
    } else {
        ap_cfg.ap.authmode = WIFI_AUTH_OPEN;
    }
    ap_cfg.ap.pmf_cfg.required = false;

    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap_cfg));
}

// --- Konfigurasi router (STA) ---
static void apply_sta_config(void) {
    wifi_config_t sta_cfg;
    memset(&sta_cfg, 0, sizeof(sta_cfg));

    if (s_ssid[0] == '\0') return;

    if (s_password[0] == '\0') {
        sta_cfg.sta.threshold.authmode = WIFI_AUTH_OPEN;
    } else {
        sta_cfg.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
    }
    sta_cfg.sta.pmf_cfg.required = false;
    memcpy(sta_cfg.sta.ssid, s_ssid, strlen(s_ssid));
    memcpy(sta_cfg.sta.password, s_password, strlen(s_password));

    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &sta_cfg));
}

static void sta_connect(void) {
    if (s_mode == WIFI_MODE_AP_ONLY) return;   // tidak ada router yang dituju
    if (s_ssid[0] == '\0') {
        ESP_LOGI(TAG, "Tidak ada SSID router tersimpan");
        return;
    }
    ESP_LOGI(TAG, "Menghubungkan ke WiFi '%s'...", s_ssid);
    esp_err_t err = esp_wifi_connect();
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Gagal memulai koneksi router: %s", esp_err_to_name(err));
    }
}

static void apply_mode(void) {
    switch (s_mode) {
        case WIFI_MODE_AP_ONLY:
            ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
            break;
        case WIFI_MODE_STA_ONLY:
            ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
            break;
        case WIFI_MODE_AP_STA:
        default:
            ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
            break;
    }
}

static void start_mdns(void) {
    ESP_ERROR_CHECK(mdns_init());
    ESP_ERROR_CHECK(mdns_hostname_set(WIFI_MDNS_HOSTNAME));
    ESP_ERROR_CHECK(mdns_instance_name_set("Relay Standalone"));
    ESP_ERROR_CHECK(mdns_service_add("Relay Standalone", "_http", "_tcp", 80, NULL, 0));
    ESP_LOGI(TAG, "mDNS aktif: http://%s.local/", WIFI_MDNS_HOSTNAME);
}

void wifi_manager_start(void) {
    // Muat mode + konfigurasi AP dari NVS
    node_storage_load_net(&s_mode, s_ap_ssid, sizeof(s_ap_ssid),
                          s_ap_pass, sizeof(s_ap_pass), &s_ap_channel);
    if (strcmp(s_ap_ssid, NODE_AP_SSID_LEGACY) == 0) {
        snprintf(s_ap_ssid, sizeof(s_ap_ssid), "%s", NODE_AP_SSID_DEFAULT);
        node_storage_save_net(s_mode, s_ap_ssid, s_ap_pass, s_ap_channel);
        ESP_LOGI(TAG, "SSID AP lama dimigrasikan menjadi '%s'", s_ap_ssid);
    }

    // Muat kredensial router dari NVS
    const digitels_runtime_config_t *cfg = digitels_config_current();
    snprintf(s_ssid, sizeof(s_ssid), "%s", cfg->wifi_ssid);
    snprintf(s_password, sizeof(s_password), "%s", cfg->wifi_password);

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());

    s_sta_netif = esp_netif_create_default_wifi_sta();
    s_ap_netif = esp_netif_create_default_wifi_ap();

    wifi_init_config_t init_cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init_cfg));

    ESP_ERROR_CHECK(esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID,
                                                        wifi_event_handler, NULL, NULL));
    ESP_ERROR_CHECK(esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                                        wifi_event_handler, NULL, NULL));

    // Konfigurasi harus dibuat dalam mode APSTA (satu-satunya mode yang
    // mengizinkan set config AP maupun STA), baru mode akhir dipasang.
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_APSTA));
    apply_ap_config();
    apply_sta_config();
    apply_mode();

    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));
    start_mdns();

    ESP_LOGI(TAG, "Mode jaringan: %s", wifi_manager_mode_name());
    if (s_mode == WIFI_MODE_AP_ONLY) {
        ESP_LOGI(TAG, "ESP32 memancarkan WiFi '%s' - buka http://%s.local/ "
                      "(alternatif http://192.168.4.1/)",
                 s_ap_ssid, WIFI_MDNS_HOSTNAME);
    }
}

wifi_net_mode_t wifi_manager_get_mode(void) {
    return s_mode;
}

const char *wifi_manager_mode_name(void) {
    switch (s_mode) {
        case WIFI_MODE_AP_ONLY:  return "Access Point (ESP32 memancarkan WiFi)";
        case WIFI_MODE_STA_ONLY: return "Router (hanya connect ke WiFi rumah)";
        case WIFI_MODE_AP_STA:
        default:                 return "Keduanya (router + AP cadangan)";
    }
}

void wifi_manager_get_ap_config(char *ssid, size_t ssid_size,
                                char *pass, size_t pass_size,
                                uint8_t *channel) {
    if (ssid && ssid_size) {
        strncpy(ssid, s_ap_ssid, ssid_size - 1);
        ssid[ssid_size - 1] = '\0';
    }
    if (pass && pass_size) {
        strncpy(pass, s_ap_pass, pass_size - 1);
        pass[pass_size - 1] = '\0';
    }
    if (channel) *channel = s_ap_channel;
}

bool wifi_manager_is_ap_active(void) {
    return s_ap_active;
}

bool wifi_manager_save_ap_config(const char *ssid, const char *password, int channel) {
    if (!ssid || ssid[0] == '\0') return false;
    if (strlen(ssid) >= NODE_AP_SSID_MAX) return false;

    // Password WAJIB minimal 8 karakter (WPA2)
    if (!password || strlen(password) < AP_PASS_MIN_LEN) return false;
    if (strlen(password) >= NODE_AP_PASS_MAX) return false;

    if (channel < 1 || channel > 13) channel = NODE_AP_CHANNEL_DEFAULT;

    snprintf(s_ap_ssid, sizeof(s_ap_ssid), "%s", ssid);
    snprintf(s_ap_pass, sizeof(s_ap_pass), "%s", password);
    s_ap_channel = (uint8_t)channel;

    node_storage_save_net(s_mode, s_ap_ssid, s_ap_pass, s_ap_channel);

    ESP_LOGI(TAG, "Konfigurasi AP disimpan: '%s' channel %d (berlaku setelah restart)",
             s_ap_ssid, s_ap_channel);
    return true;
}

bool wifi_manager_set_mode(wifi_net_mode_t mode) {
    if (mode > WIFI_MODE_AP_STA) return false;

    s_mode = mode;
    node_storage_save_net(s_mode, s_ap_ssid, s_ap_pass, s_ap_channel);

    ESP_LOGI(TAG, "Mode jaringan disimpan: %s (berlaku setelah restart)", wifi_manager_mode_name());
    return true;
}

bool wifi_manager_is_connected(void) {
    return s_connected;
}

int wifi_manager_get_rssi(void) {
    if (!s_connected) return 0;
    wifi_ap_record_t ap_info;
    if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
        s_rssi = ap_info.rssi;
    }
    return s_rssi;
}

void wifi_manager_get_ip(char *out, size_t out_size) {
    if (!out || out_size == 0) return;
    update_ip_from_netif();
    if (s_connected && s_ip[0] != '\0') {
        snprintf(out, out_size, "%s", s_ip);
    } else if (s_ap_active) {
        snprintf(out, out_size, "192.168.4.1");
    } else {
        snprintf(out, out_size, "0.0.0.0");
    }
}

void wifi_manager_get_ssid(char *out, size_t out_size) {
    if (!out || out_size == 0) return;
    if (s_connected) {
        snprintf(out, out_size, "%s", s_ssid);
    } else {
        snprintf(out, out_size, "%s", s_ap_ssid);
    }
}

bool wifi_manager_reconnect(const char *ssid, const char *password) {
    if (!ssid) return false;

    if (!digitels_config_save_wifi(ssid, password ? password : "")) {
        ESP_LOGE(TAG, "Gagal menyimpan kredensial WiFi ke NVS");
        return false;
    }

    snprintf(s_ssid, sizeof(s_ssid), "%s", ssid);
    snprintf(s_password, sizeof(s_password), "%s", password ? password : "");

    ESP_LOGI(TAG, "Kredensial router disimpan: '%s'", s_ssid);
    relay_logic_log("WiFi router disimpan: %s", s_ssid);

    if (s_mode == WIFI_MODE_AP_ONLY) {
        // Tetap di mode AP, kredensial router dipakai saat mode router diaktifkan
        ESP_LOGI(TAG, "Mode tetap Access Point, kredensial router disimpan untuk nanti");
        return true;
    }

    // Mode router / AP+router: set config STA (diizinkan pada mode STA & APSTA)
    apply_sta_config();
    s_connected = false;
    s_ip[0] = '\0';

    esp_err_t err = esp_wifi_disconnect();
    if (err == ESP_ERR_WIFI_NOT_CONNECT) {
        sta_connect();
    } else if (err != ESP_OK) {
        ESP_LOGE(TAG, "Gagal memutus koneksi router sebelum reconnect: %s",
                 esp_err_to_name(err));
        return false;
    }

    return true;
}
