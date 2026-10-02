#include "gateway_store.h"

#include <string.h>
#include <stdlib.h>
#include "nvs_flash.h"
#include "nvs.h"
#include "esp_log.h"
#include "digitels_config.h"

static const char *TAG = "GW_STORE";

void gw_store_init(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
}

void gw_store_load_routes(lamp_route_t *routes, int route_count) {
    if (!routes || route_count <= 0) return;

    memset(routes, 0, sizeof(lamp_route_t) * route_count);

    nvs_handle_t h;
    if (nvs_open("routes", NVS_READONLY, &h) != ESP_OK) return;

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

void gw_store_save_routes(const lamp_route_t *routes, int route_count) {
    if (!routes || route_count <= 0) return;

    nvs_handle_t h;
    if (nvs_open("routes", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_blob(h, "map", routes, sizeof(lamp_route_t) * route_count);
    nvs_commit(h);
    nvs_close(h);
}

void gw_store_load_rf_routes(rf_route_t *routes, int route_count) {
    if (!routes || route_count <= 0) return;

    memset(routes, 0, sizeof(rf_route_t) * route_count);

    nvs_handle_t h;
    if (nvs_open("rfroute", NVS_READONLY, &h) != ESP_OK) return;

    size_t required = sizeof(rf_route_t) * route_count;
    nvs_get_blob(h, "list", routes, &required);
    nvs_close(h);
}

void gw_store_save_rf_routes(const rf_route_t *routes, int route_count) {
    if (!routes || route_count <= 0) return;

    nvs_handle_t h;
    if (nvs_open("rfroute", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_blob(h, "list", routes, sizeof(rf_route_t) * route_count);
    nvs_commit(h);
    nvs_close(h);
}

void gw_store_load_nodes(node_entry_t *nodes, int *node_count, int max_nodes) {
    if (!nodes || !node_count || max_nodes <= 0) return;

    memset(nodes, 0, sizeof(node_entry_t) * max_nodes);
    *node_count = 0;

    nvs_handle_t h;
    if (nvs_open("nodes", NVS_READONLY, &h) != ESP_OK) return;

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

void gw_store_save_nodes(const node_entry_t *nodes, int node_count) {
    if (!nodes || node_count < 0) return;

    nvs_handle_t h;
    if (nvs_open("nodes", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_u32(h, "count", (uint32_t)node_count);
    if (node_count > 0) {
        nvs_set_blob(h, "list", nodes, sizeof(node_entry_t) * node_count);
    }
    nvs_commit(h);
    nvs_close(h);
}

void gw_store_factory_reset_local(void) {
    nvs_handle_t h;

    if (nvs_open("routes", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h); nvs_commit(h); nvs_close(h);
    }
    if (nvs_open("rfroute", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h); nvs_commit(h); nvs_close(h);
    }
    if (nvs_open("nodes", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h); nvs_commit(h); nvs_close(h);
    }
    if (nvs_open("scenes", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h); nvs_commit(h); nvs_close(h);
    }
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_all(h); nvs_commit(h); nvs_close(h);
    }

    ESP_LOGI(TAG, "factory reset local selesai");
}

void gw_store_load_room_name(char *name_out, int max_len) {
    if (!name_out || max_len <= 0) return;
    name_out[0] = '\0';
    
    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READONLY, &h) != ESP_OK) {
        digitels_config_load_room_name(name_out, max_len);
        if (name_out[0] == '\0') {
            strncpy(name_out, DIGITELS_DEFAULT_ROOM_NAME, max_len - 1);
            name_out[max_len - 1] = '\0';
        }
        return;
    }
    
    size_t req = max_len;
    if (nvs_get_str(h, "room_name", name_out, &req) != ESP_OK) {
        digitels_config_load_room_name(name_out, max_len);
        if (name_out[0] == '\0') {
            strncpy(name_out, DIGITELS_DEFAULT_ROOM_NAME, max_len - 1);
            name_out[max_len - 1] = '\0';
        }
    }
    nvs_close(h);
}

void gw_store_save_room_name(const char *name) {
    if (!name) return;
    
    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) != ESP_OK) return;
    
    nvs_set_str(h, "room_name", name);
    nvs_commit(h);
    nvs_close(h);

    if (nvs_open("digitels", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "room", name);
        nvs_commit(h);
        nvs_close(h);
    }
}

void gw_store_load_base_topic(char *topic_out, int max_len) {
    if (!topic_out || max_len <= 0) return;
    topic_out[0] = '\0';

    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READONLY, &h) != ESP_OK) return;

    size_t req = max_len;
    if (nvs_get_str(h, "base_topic", topic_out, &req) != ESP_OK) {
        topic_out[0] = '\0';
    }
    nvs_close(h);
}

void gw_store_save_base_topic(const char *topic) {
    if (!topic) return;

    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_str(h, "base_topic", topic);
    nvs_commit(h);
    nvs_close(h);
}

void gw_store_clear_base_topic(void) {
    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_erase_key(h, "base_topic");
    nvs_commit(h);
    nvs_close(h);
}

void gw_store_save_pair_on_boot(bool enable) {
    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) != ESP_OK) return;

    nvs_set_u8(h, "pair_boot", enable ? 1 : 0);
    nvs_commit(h);
    nvs_close(h);
}

bool gw_store_take_pair_on_boot(void) {
    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) != ESP_OK) return false;

    uint8_t value = 0;
    bool enabled = nvs_get_u8(h, "pair_boot", &value) == ESP_OK && value == 1;
    if (enabled) {
        nvs_set_u8(h, "pair_boot", 0);
        nvs_commit(h);
    }
    nvs_close(h);
    return enabled;
}
