#include "lcd_store.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "esp_log.h"
#include <string.h>

static const char *TAG = "lcd_store";

void lcd_store_init(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    ESP_LOGI(TAG, "LCD Storage Initialized");
}

bool lcd_store_load_gw_mac(uint8_t *mac_out) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READONLY, &h) != ESP_OK) return false;
    size_t len = 6;
    esp_err_t err = nvs_get_blob(h, "gw_mac", mac_out, &len);
    nvs_close(h);
    return err == ESP_OK;
}

void lcd_store_save_gw_mac(const uint8_t *mac) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_blob(h, "gw_mac", mac, 6);
        nvs_commit(h); nvs_close(h);
    }
}

void lcd_store_erase_gw_mac(void) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_key(h, "gw_mac");
        nvs_commit(h); nvs_close(h);
    }
}

bool lcd_store_load_gw_channel(uint8_t *ch_out) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READONLY, &h) != ESP_OK) return false;
    esp_err_t err = nvs_get_u8(h, "gw_chan", ch_out);
    nvs_close(h);
    return err == ESP_OK;
}

void lcd_store_save_gw_channel(uint8_t ch) {
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_u8(h, "gw_chan", ch);
        nvs_commit(h); nvs_close(h);
    }
}

void lcd_store_factory_reset(void) {
    lcd_store_erase_gw_mac();
    ESP_LOGW(TAG, "LCD Factory reset complete!");
}

bool lcd_store_load_room_name(char *name_out, int max_len) {
    if (!name_out || max_len <= 0) return false;
    nvs_handle_t h;
    if (nvs_open("node", NVS_READONLY, &h) != ESP_OK) return false;
    size_t req = max_len;
    esp_err_t err = nvs_get_str(h, "room_name", name_out, &req);
    nvs_close(h);
    return err == ESP_OK;
}

void lcd_store_save_room_name(const char *name) {
    if (!name) return;
    nvs_handle_t h;
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "room_name", name);
        nvs_commit(h);
        nvs_close(h);
    }
}
