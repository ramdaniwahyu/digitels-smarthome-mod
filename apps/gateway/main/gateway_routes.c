#include "gateway_routes.h"
#include "gateway_registry.h"
#include "gateway_store.h"
#include "radio_link.h"
#include "proto.h"

#include <string.h>
#include <stdlib.h>
#include "cJSON.h"

static lamp_route_t s_routes[MAX_LAMPS];
static rf_route_t s_rf_routes[MAX_RF_ROUTES];

static bool send_set_command_to_route(const lamp_route_t *r, int value) {
    if (!r) return false;

    int idx = gw_find_node_by_role_id(r->role, r->node_id);
    if (idx < 0) return false;

    node_entry_t *node = gw_node_at(idx);
    if (!node) return false;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "cmd");
    cJSON_AddStringToObject(root, "from", "gw");
    cJSON_AddStringToObject(root, "to", r->role);
    cJSON_AddNumberToObject(root, "id", r->node_id);
    cJSON_AddStringToObject(root, "cmd", "set");
    cJSON_AddNumberToObject(root, "p", r->pin);
    cJSON_AddNumberToObject(root, "v", value);

    char *msg = proto_print_unformatted(root);
    cJSON_Delete(root);

    if (!msg) return false;
    bool ok = radio_link_send_queued(node->mac, msg, true);
    free(msg);
    return ok;
}

void gw_routes_init(void) {
    memset(s_routes, 0, sizeof(s_routes));
    memset(s_rf_routes, 0, sizeof(s_rf_routes));
}

void gw_routes_load_from_store(void) {
    gw_store_load_routes(s_routes, MAX_LAMPS);
    gw_store_load_rf_routes(s_rf_routes, MAX_RF_ROUTES);
}

void gw_routes_save_to_store(void) {
    gw_store_save_routes(s_routes, MAX_LAMPS);
    gw_store_save_rf_routes(s_rf_routes, MAX_RF_ROUTES);
}

lamp_route_t *gw_lamp_routes(void) {
    return s_routes;
}

rf_route_t *gw_rf_routes(void) {
    return s_rf_routes;
}

int gw_find_lamp_by_role_node_pin(const char *role, int node_id, int pin) {
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!s_routes[i].assigned) continue;
        if (strcmp(s_routes[i].role, role) == 0 &&
            s_routes[i].node_id == node_id &&
            s_routes[i].pin == pin) {
            return i;
        }
    }
    return -1;
}

void gw_control_lamp_virtual(int lamp_id, int value) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;
    if (!s_routes[lamp_id].assigned) return;

    if (send_set_command_to_route(&s_routes[lamp_id], value)) {
        s_routes[lamp_id].last_state = value;
    }
}

void gw_control_group(int group_id, int value) {
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!s_routes[i].assigned) continue;
        if (s_routes[i].group_id == group_id) {
            gw_control_lamp_virtual(i, value);
        }
    }
}

int gw_find_rf_route_by_code(uint32_t code) {
    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (s_rf_routes[i].used && s_rf_routes[i].code == code) return i;
    }
    return -1;
}

void gw_execute_rf_route(const rf_route_t *route) {
    if (!route) return;

    if (route->target_type == RF_LAMP) {
        int lamp_id = route->target_id;
        if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
            int target = route->value;
            if (route->value == 254) {
                target = (s_routes[lamp_id].last_state > 0) ? 0 : 255;
            }
            gw_control_lamp_virtual(lamp_id, target);
        }
    } else if (route->target_type == RF_GROUP) {
        int group_id = route->target_id;
        int target = route->value;

        if (route->value == 254) {
            bool any_on = false;
            for (int i = 0; i < MAX_LAMPS; i++) {
                if (s_routes[i].assigned &&
                    s_routes[i].group_id == group_id &&
                    s_routes[i].last_state > 0) {
                    any_on = true;
                    break;
                }
            }
            target = any_on ? 0 : 255;
        }

        gw_control_group(group_id, target);
    }
}

int gw_clear_rf_routes_by_mirror(const char *role, int node_id, int pin, bool match_pin_only) {
    int removed = 0;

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

    return removed;
}