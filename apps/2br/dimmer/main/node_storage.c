#include "node_storage.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "esp_log.h"
#include <string.h>

static const char *TAG = "node_storage";

// Firmware version untuk detect firmware baru saat flash
// Jika firmware version berbeda dari yang tersimpan di NVS, lakukan factory reset
#define FW_VERSION_KEY "fw_ver"

// Gunakan build timestamp sebagai version identifier
// Ini unik untuk setiap compile firmware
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
    // Cek apakah firmware berubah (firmware baru di-flash)
    if (is_firmware_changed()) {
        ESP_LOGI("node_storage", "Firmware baru detected, melakukan factory reset...");

        // Hapus partisi NVS
        nvs_flash_deinit();
        esp_err_t err = nvs_flash_erase();
        if (err != ESP_OK) {
            ESP_LOGW("node_storage", "NVS erase gagal: %d", err);
        }
        nvs_flash_init();

        // Simpan version firmware baru
        save_firmware_version();
        ESP_LOGI("node_storage", "Factory reset selesai, version disimpan");
    } else {
        // Firmware sama, init normal
        esp_err_t err = nvs_flash_init();
        if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
            nvs_flash_erase();
            nvs_flash_init();
        }
    }
}

bool node_storage_load_gw_mac(uint8_t *mac) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READONLY, &h) != ESP_OK) return false;
    size_t len = 6;
    esp_err_t err = nvs_get_blob(h, "gw_mac", mac, &len);
    nvs_close(h);
    return err == ESP_OK;
}

void node_storage_save_gw_mac(const uint8_t *mac) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, "gw_mac", mac, 6);
        nvs_commit(h); nvs_close(h);
    }
}

void node_storage_erase_gw_mac(void) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_key(h, "gw_mac");
        nvs_commit(h); nvs_close(h);
    }
}

bool node_storage_load_gw_channel(uint8_t *channel) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READONLY, &h) != ESP_OK) return false;
    esp_err_t err = nvs_get_u8(h, "gw_chan", channel);
    nvs_close(h);
    return err == ESP_OK;
}

void node_storage_save_gw_channel(uint8_t channel) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_u8(h, "gw_chan", channel);
        nvs_commit(h); 
        nvs_close(h);
    }
}

void node_storage_load_rf(dimmer_rf_route_t *routes) {
    memset(routes, 0, sizeof(dimmer_rf_route_t) * MAX_LOCAL_RF_ROUTES);
    nvs_handle_t h;
    if (nvs_open("rf", NVS_READONLY, &h) == ESP_OK) {
        size_t len = sizeof(dimmer_rf_route_t) * MAX_LOCAL_RF_ROUTES;
        nvs_get_blob(h, "routes", routes, &len);
        nvs_close(h);
    }
}

void node_storage_save_rf(const dimmer_rf_route_t *routes) {
    nvs_handle_t h;
    if (nvs_open("rf", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, "routes", routes, sizeof(dimmer_rf_route_t) * MAX_LOCAL_RF_ROUTES);
        nvs_commit(h); nvs_close(h);
    }
}

void node_storage_factory_reset(void) {
    node_storage_erase_gw_mac();
    // Tambahkan pembersihan partisi spesifik lain jika perlu
}
