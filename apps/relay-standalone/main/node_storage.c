#include "node_storage.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "esp_log.h"
#include <string.h>

static const char *TAG = "node_storage";

// Firmware version untuk detect firmware baru saat flash
#define FW_VERSION_KEY "fw_ver"

static void get_fw_version_str(char *buf, size_t buf_size) {
    snprintf(buf, buf_size, "%s_%s", __DATE__, __TIME__);
}

static bool is_firmware_changed(void) {
    nvs_handle_t h;
    char stored_ver[32] = {0};
    char current_ver[32] = {0};
    size_t len = sizeof(stored_ver);

    get_fw_version_str(current_ver, sizeof(current_ver));

    if (nvs_open("fw", NVS_READONLY, &h) == ESP_OK) {
        esp_err_t err = nvs_get_blob(h, FW_VERSION_KEY, stored_ver, &len);
        nvs_close(h);

        if (err == ESP_OK && strcmp(stored_ver, current_ver) == 0) {
            return false;  // Version sama, bukan firmware baru
        }
    }
    return true;  // Version berbeda atau belum ada
}

static void save_firmware_version(void) {
    nvs_handle_t h;
    char current_ver[32] = {0};
    get_fw_version_str(current_ver, sizeof(current_ver));

    if (nvs_open("fw", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, FW_VERSION_KEY, current_ver, strlen(current_ver) + 1);
        nvs_commit(h);
        nvs_close(h);
    }
}

void node_storage_init(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }

    // Firmware baru: bersihkan pairing RF saja.
    // Kredensial WiFi sengaja TIDAK dihapus supaya user tidak perlu
    // memasukkan SSID/password lagi setiap kali flash firmware baru.
    if (is_firmware_changed()) {
        ESP_LOGI(TAG, "Firmware baru detected, cleaning RF pairing data...");

        nvs_handle_t h;
        if (nvs_open("rf", NVS_READWRITE, &h) == ESP_OK) {
            nvs_erase_all(h);
            nvs_commit(h);
            nvs_close(h);
        }

        save_firmware_version();
        ESP_LOGI(TAG, "Pembersihan data RF selesai, kredensial WiFi dipertahankan");
    }
}

void node_storage_load_rf(node_rf_route_t *routes) {
    memset(routes, 0, sizeof(node_rf_route_t) * MAX_LOCAL_RF_ROUTES);
    nvs_handle_t h;
    if (nvs_open("rf", NVS_READONLY, &h) == ESP_OK) {
        size_t len = sizeof(node_rf_route_t) * MAX_LOCAL_RF_ROUTES;
        nvs_get_blob(h, "routes", routes, &len);
        nvs_close(h);
    }
}

void node_storage_save_rf(const node_rf_route_t *routes) {
    nvs_handle_t h;
    if (nvs_open("rf", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, "routes", routes, sizeof(node_rf_route_t) * MAX_LOCAL_RF_ROUTES);
        nvs_commit(h);
        nvs_close(h);
    }
}

void node_storage_factory_reset(void) {
    nvs_handle_t h;
    if (nvs_open("rf", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h);
        nvs_commit(h);
        nvs_close(h);
    }
}

// --- Konfigurasi jaringan ---
void node_storage_load_net(wifi_net_mode_t *mode,
                           char *ap_ssid, size_t ap_ssid_size,
                           char *ap_pass, size_t ap_pass_size,
                           uint8_t *ap_channel) {
    if (mode) *mode = WIFI_MODE_AP_ONLY;
    if (ap_ssid && ap_ssid_size) {
        strncpy(ap_ssid, NODE_AP_SSID_DEFAULT, ap_ssid_size - 1);
        ap_ssid[ap_ssid_size - 1] = '\0';
    }
    if (ap_pass && ap_pass_size) {
        strncpy(ap_pass, NODE_AP_PASS_DEFAULT, ap_pass_size - 1);
        ap_pass[ap_pass_size - 1] = '\0';
    }
    if (ap_channel) *ap_channel = NODE_AP_CHANNEL_DEFAULT;

    nvs_handle_t h;
    if (nvs_open("net", NVS_READONLY, &h) != ESP_OK) return;

    uint8_t m = WIFI_MODE_AP_ONLY;
    if (nvs_get_u8(h, "mode", &m) == ESP_OK && m <= WIFI_MODE_AP_STA) {
        if (mode) *mode = (wifi_net_mode_t)m;
    }

    if (ap_ssid && ap_ssid_size) {
        size_t req = ap_ssid_size;
        if (nvs_get_str(h, "ap_ssid", ap_ssid, &req) != ESP_OK || ap_ssid[0] == '\0') {
            strncpy(ap_ssid, NODE_AP_SSID_DEFAULT, ap_ssid_size - 1);
            ap_ssid[ap_ssid_size - 1] = '\0';
        }
    }

    if (ap_pass && ap_pass_size) {
        size_t req = ap_pass_size;
        if (nvs_get_str(h, "ap_pass", ap_pass, &req) != ESP_OK || ap_pass[0] == '\0') {
            strncpy(ap_pass, NODE_AP_PASS_DEFAULT, ap_pass_size - 1);
            ap_pass[ap_pass_size - 1] = '\0';
        }
    }

    uint8_t ch = NODE_AP_CHANNEL_DEFAULT;
    if (nvs_get_u8(h, "ap_ch", &ch) == ESP_OK && ch >= 1 && ch <= 13) {
        if (ap_channel) *ap_channel = ch;
    }

    nvs_close(h);
}

void node_storage_save_net(wifi_net_mode_t mode,
                           const char *ap_ssid,
                           const char *ap_pass,
                           uint8_t ap_channel) {
    nvs_handle_t h;
    if (nvs_open("net", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_u8(h, "mode", (uint8_t)mode);
    if (ap_ssid) nvs_set_str(h, "ap_ssid", ap_ssid);
    if (ap_pass) nvs_set_str(h, "ap_pass", ap_pass);
    nvs_set_u8(h, "ap_ch", ap_channel);
    nvs_commit(h);
    nvs_close(h);
}
