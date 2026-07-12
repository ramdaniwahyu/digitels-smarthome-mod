#include "lcd_store.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "esp_log.h"
#include <string.h>
#include <stdlib.h>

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

void lcd_store_load_routes(lamp_route_t *routes, int route_count) {
    if (!routes || route_count <= 0) return;
    memset(routes, 0, sizeof(lamp_route_t) * route_count);

    nvs_handle_t h;
    if (nvs_open("lcd_routes", NVS_READONLY, &h) != ESP_OK) return;

    size_t stored_size = 0;
    if (nvs_get_blob(h, "map", NULL, &stored_size) == ESP_OK && stored_size > 0) {
        size_t max_size = sizeof(lamp_route_t) * route_count;
        size_t copy_size = stored_size < max_size ? stored_size : max_size;
        void *tmp = calloc(1, stored_size);
        if (tmp) {
            size_t read_size = stored_size;
            if (nvs_get_blob(h, "map", tmp, &read_size) == ESP_OK) {
                memcpy(routes, tmp, copy_size);
            }
            free(tmp);
        }
    }
    nvs_close(h);
}

void lcd_store_save_routes(const lamp_route_t *routes, int route_count) {
    if (!routes || route_count <= 0) return;

    nvs_handle_t h;
    if (nvs_open("lcd_routes", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_blob(h, "map", routes, sizeof(lamp_route_t) * route_count);
    nvs_commit(h);
    nvs_close(h);
}

void lcd_store_load_nodes(node_entry_t *nodes, int *node_count, int max_nodes) {
    if (!nodes || !node_count || max_nodes <= 0) return;

    memset(nodes, 0, sizeof(node_entry_t) * max_nodes);
    *node_count = 0;

    nvs_handle_t h;
    if (nvs_open("lcd_nodes", NVS_READONLY, &h) != ESP_OK) return;

    uint32_t cnt = 0;
    nvs_get_u32(h, "count", &cnt);
    if ((int)cnt > max_nodes) cnt = max_nodes;

    size_t required = sizeof(node_entry_t) * cnt;
    if (cnt > 0) {
        nvs_get_blob(h, "list", nodes, &required);
    }
    *node_count = (int)cnt;
    nvs_close(h);
}

void lcd_store_save_nodes(const node_entry_t *nodes, int node_count) {
    if (!nodes || node_count < 0) return;

    nvs_handle_t h;
    if (nvs_open("lcd_nodes", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_u32(h, "count", (uint32_t)node_count);
    if (node_count > 0) {
        nvs_set_blob(h, "list", nodes, sizeof(node_entry_t) * node_count);
    }
    nvs_commit(h);
    nvs_close(h);
}
