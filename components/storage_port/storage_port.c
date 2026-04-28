#include "storage_port.h"
#include "nvs.h"
#include "nvs_flash.h"

bool storage_save_blob(const char *ns, const char *key, const void *data, size_t len) {
    nvs_handle_t h;
    if (nvs_open(ns, NVS_READWRITE, &h) != ESP_OK) return false;
    bool ok = (nvs_set_blob(h, key, data, len) == ESP_OK) && (nvs_commit(h) == ESP_OK);
    nvs_close(h);
    return ok;
}

bool storage_load_blob(const char *ns, const char *key, void *data, size_t *len) {
    nvs_handle_t h;
    if (nvs_open(ns, NVS_READONLY, &h) != ESP_OK) return false;
    bool ok = nvs_get_blob(h, key, data, len) == ESP_OK;
    nvs_close(h);
    return ok;
}

bool storage_clear_namespace(const char *ns) {
    nvs_handle_t h;
    if (nvs_open(ns, NVS_READWRITE, &h) != ESP_OK) return false;
    bool ok = (nvs_erase_all(h) == ESP_OK) && (nvs_commit(h) == ESP_OK);
    nvs_close(h);
    return ok;
}
