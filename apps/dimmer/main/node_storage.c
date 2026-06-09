#include "node_storage.h"
#include "nvs_flash.h"
#include "nvs.h"
#include <string.h>

void node_storage_init(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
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

int node_storage_load_lcd_allowlist(uint8_t macs[DIGITELS_MAX_LCD_CONTROLLERS][6]) {
    if (!macs) return 0;
    memset(macs, 0, DIGITELS_MAX_LCD_CONTROLLERS * 6);

    nvs_handle_t h;
    if (nvs_open("node", NVS_READONLY, &h) != ESP_OK) return 0;

    uint8_t count = 0;
    nvs_get_u8(h, "lcd_cnt", &count);
    if (count > DIGITELS_MAX_LCD_CONTROLLERS) count = DIGITELS_MAX_LCD_CONTROLLERS;

    size_t len = count * 6;
    esp_err_t err = len > 0 ? nvs_get_blob(h, "lcd_list", macs, &len) : ESP_FAIL;

    if (err != ESP_OK) {
        uint8_t legacy[6];
        len = sizeof(legacy);
        if (nvs_get_blob(h, "lcd_mac", legacy, &len) == ESP_OK) {
            memcpy(macs[0], legacy, 6);
            count = 1;
        } else {
            count = 0;
        }
    }

    nvs_close(h);
    return count;
}

void node_storage_save_lcd_allowlist(const uint8_t macs[DIGITELS_MAX_LCD_CONTROLLERS][6], int count) {
    if (!macs) return;
    if (count < 0) count = 0;
    if (count > DIGITELS_MAX_LCD_CONTROLLERS) count = DIGITELS_MAX_LCD_CONTROLLERS;

    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_u8(h, "lcd_cnt", (uint8_t)count);
        if (count > 0) {
            nvs_set_blob(h, "lcd_list", macs, count * 6);
        } else {
            nvs_erase_key(h, "lcd_list");
        }
        nvs_erase_key(h, "lcd_mac");
        nvs_commit(h); nvs_close(h);
    }
}

void node_storage_erase_lcd_allowlist(void) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_key(h, "lcd_list");
        nvs_erase_key(h, "lcd_cnt");
        nvs_erase_key(h, "lcd_mac");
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
    node_storage_erase_lcd_allowlist();
    // Tambahkan pembersihan partisi spesifik lain jika perlu
}
