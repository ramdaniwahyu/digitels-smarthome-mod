#include "gateway_routes.h"
#include "gateway_registry.h"
#include "gateway_protocol.h"
#include "gateway_store.h"
#include "radio_link.h"
#include "proto.h"
#include "lamp_catalog.h"

#include <string.h>
#include <stdlib.h>
#include "esp_log.h"
#include "cJSON.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "GW_ROUTES";
#define COMPACT_FROM_GW 2
#define COMPACT_ROLE_RELAY 1
#define COMPACT_ROLE_DIMMER 2

static lamp_route_t s_routes[MAX_LAMPS];
static rf_route_t s_rf_routes[MAX_RF_ROUTES];
static SemaphoreHandle_t s_routes_mutex = NULL;

typedef struct {
    char role[sizeof(((lamp_route_t *)0)->role)];
    int node_id;
    int start;
    int pin_count;
} route_send_batch_t;

static void ensure_routes_mutex(void) {
    if (!s_routes_mutex) {
        s_routes_mutex = xSemaphoreCreateRecursiveMutex();
        if (!s_routes_mutex) {
            ESP_LOGE(TAG, "routes mutex gagal dibuat");
        }
    }
}

static int compact_role_code(const char *role) {
    if (!role) return 0;
    if (strcmp(role, "relay") == 0) return COMPACT_ROLE_RELAY;
    if (strcmp(role, "dimmer") == 0) return COMPACT_ROLE_DIMMER;
    return 0;
}

void gw_routes_lock(void) {
    ensure_routes_mutex();
    if (s_routes_mutex) {
        xSemaphoreTakeRecursive(s_routes_mutex, portMAX_DELAY);
    }
}

void gw_routes_unlock(void) {
    if (s_routes_mutex) {
        xSemaphoreGiveRecursive(s_routes_mutex);
    }
}

static bool send_set_command_to_node(const char *role, int node_id, const int *pins, int pin_count, int value) {
    if (!role || !pins || pin_count <= 0) return false;

    int idx = gw_find_node_by_role_id(role, node_id);
    if (idx < 0) {
        ESP_LOGW(TAG, "Node tujuan tidak ditemukan role=%s node=%d", role, node_id);
        gw_protocol_hmi_logf("Node %s:%d tidak ada", role, node_id);
        return false;
    }

    node_entry_t *node = gw_node_at(idx);
    if (!node) {
        ESP_LOGW(TAG, "Entry node invalid index=%d role=%s node=%d", idx, role, node_id);
        gw_protocol_hmi_logf("Node %s:%d invalid", role, node_id);
        return false;
    }

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "t", "c");
    cJSON_AddNumberToObject(root, "f", COMPACT_FROM_GW);
    cJSON_AddNumberToObject(root, "r", compact_role_code(role));
    cJSON_AddNumberToObject(root, "n", node_id);
    cJSON_AddStringToObject(root, "c", "s");
    if (pin_count == 1) {
        cJSON_AddNumberToObject(root, "p", pins[0]);
    } else {
        cJSON *arr = cJSON_AddArrayToObject(root, "p");
        for (int i = 0; i < pin_count; i++) {
            cJSON_AddItemToArray(arr, cJSON_CreateNumber(pins[i]));
        }
    }
    cJSON_AddNumberToObject(root, "v", value);

    bool ok = gw_protocol_send_json_with_ack(node->mac, root);
    ESP_LOGI(TAG, "Kirim route role=%s node=%d pins=%d value=%d ke %02X:%02X:%02X:%02X:%02X:%02X ok=%d",
             role, node_id, pin_count, value,
             node->mac[0], node->mac[1], node->mac[2], node->mac[3], node->mac[4], node->mac[5],
             ok ? 1 : 0);
    gw_protocol_hmi_logf("Kirim %s:%d pin=%d v=%d %s",
                         role, node_id, pin_count, value, ok ? "OK" : "GAGAL");
    cJSON_Delete(root);
    return ok;
}

void gw_routes_init(void) {
    ensure_routes_mutex();
    gw_routes_lock();
    memset(s_routes, 0, sizeof(s_routes));
    memset(s_rf_routes, 0, sizeof(s_rf_routes));
    gw_routes_unlock();
}

void gw_routes_load_from_store(void) {
    gw_routes_lock();
    gw_store_load_routes(s_routes, MAX_LAMPS);
    gw_store_load_rf_routes(s_rf_routes, MAX_RF_ROUTES);
    gw_routes_unlock();
}

void gw_routes_save_to_store(void) {
    gw_routes_lock();
    gw_store_save_routes(s_routes, MAX_LAMPS);
    gw_store_save_rf_routes(s_rf_routes, MAX_RF_ROUTES);
    gw_routes_unlock();
}

lamp_route_t *gw_lamp_routes(void) {
    return s_routes;
}

rf_route_t *gw_rf_routes(void) {
    return s_rf_routes;
}

int gw_find_lamp_by_role_node_pin(const char *role, int node_id, int pin) {
    int found = -1;
    gw_routes_lock();
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!lamp_catalog_is_active(i)) continue;
        if (!s_routes[i].assigned) continue;
        if (strcmp(s_routes[i].role, role) == 0 &&
            s_routes[i].node_id == node_id &&
            s_routes[i].pin == pin) {
            found = i;
            break;
        }
    }
    gw_routes_unlock();
    return found;
}

bool gw_control_lamp_virtual(int lamp_id, int value) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return false;
    if (!lamp_catalog_is_active(lamp_id)) return false;

    char role[sizeof(s_routes[lamp_id].role)] = "";
    int node_id = 0;
    int pin = -1;

    gw_routes_lock();
    if (!s_routes[lamp_id].assigned) {
        ESP_LOGW(TAG, "Lamp virtual %d belum dimapping", lamp_id);
        gw_protocol_hmi_logf("Lamp %d belum map", lamp_id);
        gw_routes_unlock();
        return false;
    }

    if (value == 254) {
        value = (s_routes[lamp_id].last_state > 0) ? 0 : 255;
    }

    strncpy(role, s_routes[lamp_id].role, sizeof(role) - 1);
    node_id = s_routes[lamp_id].node_id;
    pin = s_routes[lamp_id].pin;
    gw_routes_unlock();

    bool ok = send_set_command_to_node(role, node_id, &pin, 1, value);
    ESP_LOGI(TAG, "Control lamp=%d role=%s node=%d pin=%d value=%d ok=%d",
             lamp_id, role, node_id, pin, value, ok ? 1 : 0);
    gw_protocol_hmi_logf("Control lamp %d %s", lamp_id, ok ? "OK" : "GAGAL");

    if (ok) {
        gw_routes_lock();
        s_routes[lamp_id].last_state = value;
        gw_routes_unlock();
        return true;
    }
    return false;
}

bool gw_control_group(int group_id, int value) {
    bool any_sent = false;
    route_send_batch_t batches[MAX_LAMPS];
    int batch_pins[MAX_LAMPS];
    int batch_lamp_ids[MAX_LAMPS];
    int batch_count = 0;
    int batch_pin_total = 0;
    int resolved_value = value;

    gw_routes_lock();
    if (value == 254) {
        bool any_on = false;
        for (int i = 0; i < MAX_LAMPS; i++) {
            if (!lamp_catalog_is_active(i)) continue;
            if (s_routes[i].assigned &&
                s_routes[i].group_id == group_id &&
                s_routes[i].last_state > 0) {
                any_on = true;
                break;
            }
        }
        resolved_value = any_on ? 0 : 255;
    }

    bool sent[MAX_LAMPS];
    memset(sent, 0, sizeof(sent));
    memset(batches, 0, sizeof(batches));

    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!lamp_catalog_is_active(i)) continue;
        if (sent[i] || !s_routes[i].assigned || s_routes[i].group_id != group_id) continue;

        route_send_batch_t *batch = &batches[batch_count];
        strncpy(batch->role, s_routes[i].role, sizeof(batch->role) - 1);
        batch->node_id = s_routes[i].node_id;
        batch->start = batch_pin_total;

        for (int j = i; j < MAX_LAMPS; j++) {
            if (!lamp_catalog_is_active(j)) continue;
            if (sent[j] || !s_routes[j].assigned || s_routes[j].group_id != group_id) continue;
            if (strcmp(s_routes[j].role, s_routes[i].role) != 0) continue;
            if (s_routes[j].node_id != s_routes[i].node_id) continue;

            batch_pins[batch_pin_total] = s_routes[j].pin;
            batch_lamp_ids[batch_pin_total] = j;
            batch_pin_total++;
            batch->pin_count++;
            sent[j] = true;
        }

        if (batch->pin_count > 0) batch_count++;
    }
    gw_routes_unlock();

    ESP_LOGI(TAG, "Control group=%d value=%d resolved=%d batches=%d pins=%d",
             group_id, value, resolved_value, batch_count, batch_pin_total);
    if (batch_count == 0) {
        ESP_LOGW(TAG, "Group %d tidak punya route aktif", group_id);
        gw_protocol_hmi_logf("Group %d route kosong", group_id);
    }

    for (int b = 0; b < batch_count; b++) {
        route_send_batch_t *batch = &batches[b];
        if (send_set_command_to_node(batch->role, batch->node_id, &batch_pins[batch->start], batch->pin_count, resolved_value)) {
            any_sent = true;
            gw_routes_lock();
            for (int k = 0; k < batch->pin_count; k++) {
                int lamp_id = batch_lamp_ids[batch->start + k];
                if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
                    s_routes[lamp_id].last_state = resolved_value;
                }
            }
            gw_routes_unlock();
        }
    }

    ESP_LOGI(TAG, "Control group=%d result=%s", group_id, any_sent ? "OK" : "GAGAL");
    gw_protocol_hmi_logf("Control group %d %s", group_id, any_sent ? "OK" : "GAGAL");
    return any_sent;
}

int gw_find_rf_route_by_code(uint32_t code) {
    int found = -1;
    gw_routes_lock();
    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (s_rf_routes[i].used && s_rf_routes[i].code == code) {
            found = i;
            break;
        }
    }
    gw_routes_unlock();
    return found;
}

void gw_execute_rf_route(const rf_route_t *route) {
    if (!route) return;

    if (route->target_type == RF_LAMP) {
        (void)gw_control_lamp_virtual(route->target_id, route->value);
    } else if (route->target_type == RF_GROUP) {
        (void)gw_control_group(route->target_id, route->value);
    }
}

int gw_clear_rf_routes_by_mirror(const char *role, int node_id, int pin, bool match_pin_only) {
    int removed = 0;

    gw_routes_lock();
    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (!s_rf_routes[i].used) continue;
        if (strcmp(s_rf_routes[i].mirror_role, role) != 0) continue;
        if (s_rf_routes[i].mirror_node != node_id) continue;
        if (match_pin_only && s_rf_routes[i].mirror_pin != pin) continue;

        memset(&s_rf_routes[i], 0, sizeof(rf_route_t));
        removed++;
    }

    if (removed > 0) {
        gw_store_save_rf_routes(s_rf_routes, MAX_RF_ROUTES);
    }

    gw_routes_unlock();
    return removed;
}
