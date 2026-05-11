#include "gateway_protocol.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_mqtt.h"
#include "gateway_sync.h"
#include "proto.h"
#include "lamp_catalog.h"
#include "app_config.h"
#include "radio_link.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "esp_log.h"
#include "cJSON.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <time.h>

#define RETRY_TICK_MS        20
#define PAIRING_DURATION_MS  60000UL

static const char *TAG = "GW_PROTO";

typedef struct {
    uint16_t id;
    uint8_t mac[6];
    char msg[256];
    uint32_t last_send_ms;
    uint8_t retry;
    bool used;
} pending_cmd_t_local;

typedef struct {
    uint8_t mac[6];
    uint16_t id;
    uint32_t ts_ms;
} recent_msg_t_local;

static pending_cmd_t_local s_pending[MAX_PENDING];
static recent_msg_t_local s_recent[RECENT_MSG_HISTORY];
static uint8_t s_recent_idx = 0;
static uint16_t s_msg_counter = 1;

static bool s_pairing_mode = false;
static uint32_t s_pairing_end_ms = 0;
static volatile bool s_pairing_start_requested = false;
static volatile bool s_pairing_stop_requested = false;

static void start_pairing_mode(void);
static void stop_pairing_mode(void);

static bool mac_equal(const uint8_t *a, const uint8_t *b) {
    return memcmp(a, b, 6) == 0;
}

static bool is_recent_msg(const uint8_t *mac, uint16_t id) {
    if (id == 0) return false;
    uint32_t now = radio_link_now_ms();

    for (int i = 0; i < RECENT_MSG_HISTORY; i++) {
        if (s_recent[i].id == id &&
            mac_equal(s_recent[i].mac, mac) &&
            (now - s_recent[i].ts_ms) < 10000UL) {
            return true;
        }
    }
    return false;
}

static void remember_recent_msg(const uint8_t *mac, uint16_t id) {
    memcpy(s_recent[s_recent_idx].mac, mac, 6);
    s_recent[s_recent_idx].id = id;
    s_recent[s_recent_idx].ts_ms = radio_link_now_ms();
    s_recent_idx = (s_recent_idx + 1) % RECENT_MSG_HISTORY;
}

static void send_ack_fast(const uint8_t *mac, uint16_t ack_id) {
    cJSON *ack = proto_make_ack(ack_id);
    char *msg = proto_print_unformatted(ack);
    cJSON_Delete(ack);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static void save_pending(uint16_t id, const uint8_t *mac, const char *msg) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) {
            s_pending[i].used = true;
            s_pending[i].id = id;
            memcpy(s_pending[i].mac, mac, 6);
            strncpy(s_pending[i].msg, msg, sizeof(s_pending[i].msg) - 1);
            s_pending[i].msg[sizeof(s_pending[i].msg) - 1] = '\0';
            s_pending[i].last_send_ms = radio_link_now_ms();
            s_pending[i].retry = 0;
            return;
        }
    }
}

static void remove_pending_by_ack(uint16_t id, const uint8_t *mac) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used &&
            s_pending[i].id == id &&
            mac_equal(s_pending[i].mac, mac)) {
            s_pending[i].used = false;
            ESP_LOGD(TAG, "ACK diterima id=%u", id);
            return;
        }
    }
}

bool gw_protocol_send_json_with_ack(const uint8_t *mac, cJSON *root) {
    uint16_t id = s_msg_counter++;
    if (s_msg_counter == 0) s_msg_counter = 1;

    cJSON_AddNumberToObject(root, "id_ack", id);

    char *msg = proto_print_unformatted(root);
    if (!msg) return false;

    bool ok = radio_link_send_queued(mac, msg, true);
    if (ok) {
        save_pending(id, mac, msg);
    }

    free(msg);
    return ok;
}

static void retry_pending_tick(void) {
    uint32_t now = radio_link_now_ms();

    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) continue;

        if ((now - s_pending[i].last_send_ms) > ACK_TIMEOUT_MS) {
            if (s_pending[i].retry >= ACK_RETRY_MAX) {
                ESP_LOGW(TAG, "ACK timeout id=%u, command dibatalkan", s_pending[i].id);
                s_pending[i].used = false;
                continue;
            }

            radio_link_send_queued(s_pending[i].mac, s_pending[i].msg, true);
            s_pending[i].last_send_ms = now;
            s_pending[i].retry++;
            ESP_LOGW(TAG, "Retry command id=%u percobaan=%u", s_pending[i].id, s_pending[i].retry);
            break;
        }
    }
}

static void protocol_tick_task(void *arg) {
    uint32_t last_time_broadcast = 0;
    while (1) {
        if (s_pairing_start_requested) {
            s_pairing_start_requested = false;
            s_pairing_stop_requested = false;
            start_pairing_mode();
        } else if (s_pairing_stop_requested) {
            s_pairing_stop_requested = false;
            stop_pairing_mode();
        }

        retry_pending_tick();

        if (s_pairing_mode && radio_link_now_ms() > s_pairing_end_ms) {
            s_pairing_mode = false;
            gw_mqtt_publish_pairing_state(0);
        }

        uint32_t now = radio_link_now_ms();
        if (now - last_time_broadcast >= 60000) {
            last_time_broadcast = now;
            
            time_t t_now;
            struct tm timeinfo;
            time(&t_now);
            localtime_r(&t_now, &timeinfo);
            
            char t_str[16];
            char d_str[32];
            strftime(t_str, sizeof(t_str), "%H:%M", &timeinfo);
            strftime(d_str, sizeof(d_str), "%A, %d %B %Y", &timeinfo);
            
            cJSON *resp = cJSON_CreateObject();
            cJSON_AddStringToObject(resp, "type", "time");
            cJSON_AddStringToObject(resp, "time", t_str);
            cJSON_AddStringToObject(resp, "date", d_str);
            cJSON_AddBoolToObject(resp, "wifi", gw_sync_is_wifi_connected());
            
            char *msg = cJSON_PrintUnformatted(resp);
            cJSON_Delete(resp);
            if (msg) {
                uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
                radio_link_send_queued(bcast, msg, false);
                free(msg);
            }
        }

        vTaskDelay(pdMS_TO_TICKS(RETRY_TICK_MS));
    }
}

static void send_req_to_node(const uint8_t *mac, const char *role, int node_id) {
    cJSON *req = proto_make_req("gw", role, node_id);
    gw_protocol_send_json_with_ack(mac, req);
    cJSON_Delete(req);
}

static void send_lamp_map_resp(const uint8_t *mac, int lamp_id) {
    lamp_route_t *routes = gw_lamp_routes();

    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "lamp_map");
    cJSON_AddNumberToObject(resp, "lamp", lamp_id);

    if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
        cJSON_AddStringToObject(resp, "name", lamp_catalog_name(lamp_id));
        cJSON_AddStringToObject(resp, "alias", lamp_catalog_alias(lamp_id));
        cJSON_AddBoolToObject(resp, "assigned", routes[lamp_id].assigned ? 1 : 0);
        cJSON_AddStringToObject(resp, "role", routes[lamp_id].role);
        cJSON_AddNumberToObject(resp, "node", routes[lamp_id].node_id);
        cJSON_AddNumberToObject(resp, "pin", routes[lamp_id].pin);
        cJSON_AddNumberToObject(resp, "group", routes[lamp_id].assigned ? routes[lamp_id].group_id : lamp_catalog_group(lamp_id));
        cJSON_AddNumberToObject(resp, "state", routes[lamp_id].last_state);
    } else {
        cJSON_AddBoolToObject(resp, "assigned", 0);
    }

    char *msg = proto_print_unformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static void broadcast_lamp_map_resp(int lamp_id) {
    lamp_route_t *routes = gw_lamp_routes();

    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "lamp_map");
    cJSON_AddNumberToObject(resp, "lamp", lamp_id);

    if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
        cJSON_AddStringToObject(resp, "name", lamp_catalog_name(lamp_id));
        cJSON_AddStringToObject(resp, "alias", lamp_catalog_alias(lamp_id));
        cJSON_AddBoolToObject(resp, "assigned", routes[lamp_id].assigned ? 1 : 0);
        cJSON_AddStringToObject(resp, "role", routes[lamp_id].role);
        cJSON_AddNumberToObject(resp, "node", routes[lamp_id].node_id);
        cJSON_AddNumberToObject(resp, "pin", routes[lamp_id].pin);
        cJSON_AddNumberToObject(resp, "group", routes[lamp_id].assigned ? routes[lamp_id].group_id : lamp_catalog_group(lamp_id));
        cJSON_AddNumberToObject(resp, "state", routes[lamp_id].last_state);
    } else {
        cJSON_AddBoolToObject(resp, "assigned", 0);
    }

    char *msg = proto_print_unformatted(resp);
    cJSON_Delete(resp);
    if (!msg) return;

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        if (strcmp(n->role, "lcd") == 0) {
            radio_link_send_direct(n->mac, msg);
        }
    }

    free(msg);
}

static void send_lamp_catalog_resp(const uint8_t *mac) {
    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "lamp_catalog");
    cJSON_AddNumberToObject(resp, "count", lamp_catalog_count());

    char *msg = proto_print_unformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static void send_node_list_resp(const uint8_t *mac) {
    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "node_list");

    cJSON *arr = cJSON_AddArrayToObject(resp, "nodes");

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n) continue;

        cJSON *o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "role", n->role);
        cJSON_AddNumberToObject(o, "node", n->node_id);
        cJSON_AddBoolToObject(o, "active", n->active ? 1 : 0);
        cJSON_AddItemToArray(arr, o);
    }

    char *msg = proto_print_unformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static void send_rf_route_resp(const uint8_t *mac, int index) {
    rf_route_t *rf = gw_rf_routes();

    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "rf_route");
    cJSON_AddNumberToObject(resp, "index", index);

    if (index >= 0 && index < MAX_RF_ROUTES && rf[index].used) {
        cJSON_AddBoolToObject(resp, "used", 1);
        cJSON_AddNumberToObject(resp, "code", (double)rf[index].code);
        cJSON_AddNumberToObject(resp, "targetType", rf[index].target_type);
        cJSON_AddNumberToObject(resp, "targetId", rf[index].target_id);
        cJSON_AddNumberToObject(resp, "value", rf[index].value);
        cJSON_AddNumberToObject(resp, "mode", rf[index].mode);
        cJSON_AddStringToObject(resp, "mirrorRole", rf[index].mirror_role);
        cJSON_AddNumberToObject(resp, "mirrorNode", rf[index].mirror_node);
        cJSON_AddNumberToObject(resp, "mirrorPin", rf[index].mirror_pin);
    } else {
        cJSON_AddBoolToObject(resp, "used", 0);
    }

    char *msg = proto_print_unformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static void start_pairing_mode(void) {
    s_pairing_mode = true;
    s_pairing_end_ms = radio_link_now_ms() + PAIRING_DURATION_MS;
    gw_mqtt_publish_pairing_state(1);

    /* Broadcast a pairing request so unpaired nodes quickly capture the gateway MAC and pair */
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    cJSON *req = proto_make_req("gw", "all", 0);
    char *msg = proto_print_unformatted(req);
    cJSON_Delete(req);
    if (msg) {
        radio_link_send_queued(bcast, msg, true);
        free(msg);
    }
}

static void stop_pairing_mode(void) {
    s_pairing_mode = false;
    gw_mqtt_publish_pairing_state(0);
}

static void broadcast_factory_reset_all(void) {
    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cmd");
    cJSON_AddStringToObject(cmd, "from", "gw");
    cJSON_AddStringToObject(cmd, "to", "all");
    cJSON_AddNumberToObject(cmd, "id", 0);
    cJSON_AddStringToObject(cmd, "cmd", "factory_reset");

    char *msg = proto_print_unformatted(cmd);
    cJSON_Delete(cmd);

    if (!msg) return;

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        radio_link_send_queued(n->mac, msg, true);
    }

    free(msg);
}

static void handle_cfg_from_lcd(const uint8_t *mac, cJSON *root) {
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    if (!cJSON_IsString(jcmd)) return;

    const char *cmd = jcmd->valuestring;
    lamp_route_t *routes = gw_lamp_routes();
    rf_route_t *rf = gw_rf_routes();

    if (strcmp(cmd, "factory_reset_all") == 0) {
        cJSON *resp = proto_make_cfg_resp("factory_reset_all", true);
        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);

        if (msg) {
            radio_link_send_direct(mac, msg);
            free(msg);
        }

        broadcast_factory_reset_all();
        gw_store_factory_reset_local();
        return;
    }

    if (strcmp(cmd, "map_lamp") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        if (cJSON_IsNumber(jlamp)) {
            int lamp = jlamp->valueint;
            if (lamp >= 0 && lamp < MAX_LAMPS) {
                memset(&routes[lamp], 0, sizeof(lamp_route_t));
                routes[lamp].assigned = true;

                cJSON *jrole = cJSON_GetObjectItem(root, "role");
                cJSON *jnode = cJSON_GetObjectItem(root, "node");
                cJSON *jpin  = cJSON_GetObjectItem(root, "pin");
                cJSON *jgrp  = cJSON_GetObjectItem(root, "group");

                if (cJSON_IsString(jrole)) strncpy(routes[lamp].role, jrole->valuestring, sizeof(routes[lamp].role) - 1);
                if (cJSON_IsNumber(jnode)) routes[lamp].node_id = jnode->valueint;
                if (cJSON_IsNumber(jpin))  routes[lamp].pin = jpin->valueint;
                routes[lamp].group_id = cJSON_IsNumber(jgrp) ? jgrp->valueint : lamp_catalog_group(lamp);

                gw_store_save_routes(routes, MAX_LAMPS);
                send_lamp_map_resp(mac, lamp);
                broadcast_lamp_map_resp(lamp);
                gw_mqtt_publish_lamp_map_state(lamp);
            }
        }
        return;
    }

    if (strcmp(cmd, "clear_lamp_map") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        if (cJSON_IsNumber(jlamp)) {
            int lamp = jlamp->valueint;
            if (lamp >= 0 && lamp < MAX_LAMPS) {
                memset(&routes[lamp], 0, sizeof(lamp_route_t));
                gw_store_save_routes(routes, MAX_LAMPS);
                send_lamp_map_resp(mac, lamp);
                broadcast_lamp_map_resp(lamp);
                gw_mqtt_publish_lamp_map_state(lamp);
            }
        }
        return;
    }

    if (strcmp(cmd, "clear_all_lamp_maps") == 0 ||
        strcmp(cmd, "clear_all_maps") == 0) {
        memset(routes, 0, sizeof(lamp_route_t) * MAX_LAMPS);
        gw_store_save_routes(routes, MAX_LAMPS);

        for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
            broadcast_lamp_map_resp(lamp);
            gw_mqtt_publish_lamp_map_state(lamp);
        }

        cJSON *resp = proto_make_cfg_resp("clear_all_lamp_maps", true);
        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);
        if (msg) {
            radio_link_send_direct(mac, msg);
            free(msg);
        }
        return;
    }

    if (strcmp(cmd, "get_lamp_map") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        if (cJSON_IsNumber(jlamp)) {
            send_lamp_map_resp(mac, jlamp->valueint);
        }
        return;
    }

    if (strcmp(cmd, "get_lamp_catalog") == 0) {
        send_lamp_catalog_resp(mac);
        return;
    }

    if (strcmp(cmd, "get_room_name") == 0) {
        char rname[64];
        gw_store_load_room_name(rname, sizeof(rname));
        
        cJSON *resp = cJSON_CreateObject();
        cJSON_AddStringToObject(resp, "type", "cfg_resp");
        cJSON_AddStringToObject(resp, "resp", "room_name");
        cJSON_AddStringToObject(resp, "name", rname);
        char *msg = cJSON_PrintUnformatted(resp);
        cJSON_Delete(resp);
        if (msg) {
            radio_link_send_direct(mac, msg);
            free(msg);
        }
        return;
    }

    if (strcmp(cmd, "list_nodes") == 0) {
        send_node_list_resp(mac);
        return;
    }

    if (strcmp(cmd, "map_rf") == 0) {
        cJSON *jindex = cJSON_GetObjectItem(root, "index");
        if (cJSON_IsNumber(jindex)) {
            int index = jindex->valueint;
            if (index >= 0 && index < MAX_RF_ROUTES) {
                rf[index].used = true;

                cJSON *jcode  = cJSON_GetObjectItem(root, "code");
                cJSON *jtt    = cJSON_GetObjectItem(root, "targetType");
                cJSON *jtid   = cJSON_GetObjectItem(root, "targetId");
                cJSON *jval   = cJSON_GetObjectItem(root, "value");
                cJSON *jmode  = cJSON_GetObjectItem(root, "mode");
                cJSON *jmrole = cJSON_GetObjectItem(root, "mirrorRole");
                cJSON *jmnode = cJSON_GetObjectItem(root, "mirrorNode");
                cJSON *jmpin  = cJSON_GetObjectItem(root, "mirrorPin");

                if (cJSON_IsNumber(jcode))  rf[index].code = (uint32_t)jcode->valuedouble;
                if (cJSON_IsNumber(jtt))    rf[index].target_type = (uint8_t)jtt->valueint;
                if (cJSON_IsNumber(jtid))   rf[index].target_id = (uint8_t)jtid->valueint;
                if (cJSON_IsNumber(jval))   rf[index].value = (uint8_t)jval->valueint;
                if (cJSON_IsNumber(jmode))  rf[index].mode = (uint8_t)jmode->valueint;
                if (cJSON_IsString(jmrole)) strncpy(rf[index].mirror_role, jmrole->valuestring, sizeof(rf[index].mirror_role)-1);
                if (cJSON_IsNumber(jmnode)) rf[index].mirror_node = (uint8_t)jmnode->valueint;
                if (cJSON_IsNumber(jmpin))  rf[index].mirror_pin = (uint8_t)jmpin->valueint;

                gw_store_save_rf_routes(rf, MAX_RF_ROUTES);
                send_rf_route_resp(mac, index);
            }
        }
        return;
    }

    if (strcmp(cmd, "get_rf_route") == 0) {
        cJSON *jindex = cJSON_GetObjectItem(root, "index");
        if (cJSON_IsNumber(jindex)) send_rf_route_resp(mac, jindex->valueint);
        return;
    }

    if (strcmp(cmd, "clear_rf_route") == 0) {
        cJSON *jindex = cJSON_GetObjectItem(root, "index");
        if (cJSON_IsNumber(jindex)) {
            int index = jindex->valueint;
            if (index >= 0 && index < MAX_RF_ROUTES) {
                memset(&rf[index], 0, sizeof(rf_route_t));
                gw_store_save_rf_routes(rf, MAX_RF_ROUTES);
                send_rf_route_resp(mac, index);
            }
        }
        return;
    }

    if (strcmp(cmd, "start_pairing") == 0) {
        start_pairing_mode();

        cJSON *resp = cJSON_CreateObject();
        cJSON_AddStringToObject(resp, "type", "cfg_resp");
        cJSON_AddStringToObject(resp, "resp", "pairing");
        cJSON_AddBoolToObject(resp, "active", 1);
        cJSON_AddNumberToObject(resp, "timeout", PAIRING_DURATION_MS);

        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);

        if (msg) {
            radio_link_send_direct(mac, msg);
            free(msg);
        }
        return;
    }

    if (strcmp(cmd, "stop_pairing") == 0) {
        stop_pairing_mode();

        cJSON *resp = cJSON_CreateObject();
        cJSON_AddStringToObject(resp, "type", "cfg_resp");
        cJSON_AddStringToObject(resp, "resp", "pairing");
        cJSON_AddBoolToObject(resp, "active", 0);
        cJSON_AddNumberToObject(resp, "timeout", 0);

        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);

        if (msg) {
            radio_link_send_direct(mac, msg);
            free(msg);
        }
        return;
    }

    if (strcmp(cmd, "pair_rf_channel") == 0 ||
        strcmp(cmd, "unpair_rf_channel") == 0 ||
        strcmp(cmd, "unpair_rf_all") == 0 ||
        strcmp(cmd, "unpair_rf_master") == 0 ||
        strcmp(cmd, "reset_node") == 0 ||
        strcmp(cmd, "factory_reset_node") == 0) {

        cJSON *jrole = cJSON_GetObjectItem(root, "role");
        cJSON *jnode = cJSON_GetObjectItem(root, "node");
        cJSON *jch   = cJSON_GetObjectItem(root, "ch");

        if (!cJSON_IsString(jrole) || !cJSON_IsNumber(jnode)) return;

        int idx = gw_find_node_by_role_id(jrole->valuestring, jnode->valueint);
        if (idx < 0) return;

        node_entry_t *n = gw_node_at(idx);
        if (!n) return;

        cJSON *cmd_out = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd_out, "type", "cmd");
        cJSON_AddStringToObject(cmd_out, "from", "gw");
        cJSON_AddStringToObject(cmd_out, "to", jrole->valuestring);
        cJSON_AddNumberToObject(cmd_out, "id", jnode->valueint);

        if (strcmp(cmd, "pair_rf_channel") == 0) {
            cJSON_AddStringToObject(cmd_out, "cmd", "pair");
            if (cJSON_IsNumber(jch)) cJSON_AddNumberToObject(cmd_out, "p", jch->valueint);
        } else if (strcmp(cmd, "unpair_rf_channel") == 0) {
            cJSON_AddStringToObject(cmd_out, "cmd", "unpair");
            if (cJSON_IsNumber(jch)) cJSON_AddNumberToObject(cmd_out, "p", jch->valueint);
        } else if (strcmp(cmd, "unpair_rf_all") == 0) {
            cJSON_AddStringToObject(cmd_out, "cmd", "unpair_all");
        } else if (strcmp(cmd, "unpair_rf_master") == 0) {
            cJSON_AddStringToObject(cmd_out, "cmd", "unpair_master");
        } else if (strcmp(cmd, "reset_node") == 0) {
            cJSON_AddStringToObject(cmd_out, "cmd", "reset");
        } else if (strcmp(cmd, "factory_reset_node") == 0) {
            cJSON_AddStringToObject(cmd_out, "cmd", "factory_reset");
        }

        gw_protocol_send_json_with_ack(n->mac, cmd_out);
        cJSON_Delete(cmd_out);

        if (strcmp(cmd, "unpair_rf_channel") == 0 && cJSON_IsNumber(jch)) {
            gw_clear_rf_routes_by_mirror(jrole->valuestring, jnode->valueint, jch->valueint, true);
        } else if (strcmp(cmd, "unpair_rf_all") == 0 || strcmp(cmd, "unpair_rf_master") == 0) {
            gw_clear_rf_routes_by_mirror(jrole->valuestring, jnode->valueint, -1, false);
        }

        cJSON *resp = proto_make_cfg_resp(cmd, true);
        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);

        if (msg) {
            radio_link_send_direct(mac, msg);
            free(msg);
        }
        return;
    }
}

void gw_protocol_init(void) {
    memset(s_pending, 0, sizeof(s_pending));
    memset(s_recent, 0, sizeof(s_recent));
    s_pairing_mode = false;
    s_pairing_end_ms = 0;
}

void gw_protocol_start(void) {
    xTaskCreate(protocol_tick_task, "gw_proto_tick", 4096, NULL, 5, NULL);
}

void gw_protocol_process_json(const uint8_t *mac, const char *json_str) {
    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *jack = cJSON_GetObjectItem(root, "ack");
    if (cJSON_IsNumber(jack)) {
        remove_pending_by_ack((uint16_t)jack->valueint, mac);
        cJSON_Delete(root);
        return;
    }

    cJSON *jid_ack = cJSON_GetObjectItem(root, "id_ack");
    if (cJSON_IsNumber(jid_ack)) {
        uint16_t id = (uint16_t)jid_ack->valueint;
        send_ack_fast(mac, id);

        if (is_recent_msg(mac, id)) {
            cJSON_Delete(root);
            return;
        }
        remember_recent_msg(mac, id);
    }

    cJSON *jhello = cJSON_GetObjectItem(root, "hello");
    if (cJSON_IsBool(jhello) && cJSON_IsTrue(jhello)) {
        cJSON *jrole = cJSON_GetObjectItem(root, "role");
        cJSON *jnode = cJSON_GetObjectItem(root, "node");

        if (cJSON_IsString(jrole) && cJSON_IsNumber(jnode)) {
            gw_register_or_update_node(mac, jrole->valuestring, jnode->valueint);
            radio_link_add_peer(mac);

            if (s_pairing_mode || strcmp(jrole->valuestring, "lcd") == 0) {
                send_req_to_node(mac, jrole->valuestring, jnode->valueint);
            }

            if (strcmp(jrole->valuestring, "lcd") == 0) {
                gw_sync_send_time_to_lcds();
            }
        }

        cJSON_Delete(root);
        return;
    }

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "route_sync") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        cJSON *jassigned = cJSON_GetObjectItem(root, "assigned");

        if (cJSON_IsNumber(jlamp) && jlamp->valueint >= 0 && jlamp->valueint < MAX_LAMPS) {
            lamp_route_t *routes = gw_lamp_routes();
            int lamp_id = jlamp->valueint;

            memset(&routes[lamp_id], 0, sizeof(lamp_route_t));
            if (cJSON_IsBool(jassigned) && cJSON_IsTrue(jassigned)) {
                cJSON *jrole = cJSON_GetObjectItem(root, "role");
                cJSON *jnode = cJSON_GetObjectItem(root, "node");
                cJSON *jpin = cJSON_GetObjectItem(root, "pin");
                cJSON *jgroup = cJSON_GetObjectItem(root, "group");
                cJSON *jstate = cJSON_GetObjectItem(root, "state");

                if (cJSON_IsString(jrole) && cJSON_IsNumber(jnode) &&
                    cJSON_IsNumber(jpin) && cJSON_IsNumber(jgroup)) {
                    routes[lamp_id].assigned = true;
                    strncpy(routes[lamp_id].role, jrole->valuestring, sizeof(routes[lamp_id].role) - 1);
                    routes[lamp_id].node_id = jnode->valueint;
                    routes[lamp_id].pin = jpin->valueint;
                    routes[lamp_id].group_id = jgroup->valueint;
                    if (cJSON_IsNumber(jstate)) routes[lamp_id].last_state = jstate->valueint;
                }
            }

            gw_routes_save_to_store();
            broadcast_lamp_map_resp(lamp_id);
            gw_mqtt_publish_lamp_map_state(lamp_id);
            ESP_LOGI(TAG, "Route cache dari LCD lamp=%d assigned=%d", lamp_id, routes[lamp_id].assigned ? 1 : 0);
        }

        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cfg") == 0) {
        handle_cfg_from_lcd(mac, root);
        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "control") == 0) {
        cJSON *jtarget = cJSON_GetObjectItem(root, "target");
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jval = cJSON_GetObjectItem(root, "value");

        if (cJSON_IsString(jtarget) && cJSON_IsNumber(jid) && cJSON_IsNumber(jval)) {
            if (strcmp(jtarget->valuestring, "lamp") == 0) {
                gw_control_lamp_virtual(jid->valueint, jval->valueint);
            } else if (strcmp(jtarget->valuestring, "group") == 0) {
                gw_control_group(jid->valueint, jval->valueint);
            }
        }
        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "ota_status") == 0) {
        cJSON *jfrom = cJSON_GetObjectItem(root, "from");
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jstatus = cJSON_GetObjectItem(root, "status");
        cJSON *jmessage = cJSON_GetObjectItem(root, "message");

        if (cJSON_IsString(jfrom) && cJSON_IsNumber(jid) && cJSON_IsString(jstatus)) {
            gw_mqtt_publish_ota_status(
                jfrom->valuestring,
                jid->valueint,
                jstatus->valuestring,
                cJSON_IsString(jmessage) ? jmessage->valuestring : NULL
            );
        }
        cJSON_Delete(root);
        return;
    }

    cJSON *jevent = cJSON_GetObjectItem(root, "event");
    if (cJSON_IsString(jevent) && strcmp(jevent->valuestring, "pair_ok") == 0) {
        cJSON *jfrom = cJSON_GetObjectItem(root, "from");
        cJSON *jid   = cJSON_GetObjectItem(root, "id");
        cJSON *jch   = cJSON_GetObjectItem(root, "ch");
        cJSON *jcode = cJSON_GetObjectItem(root, "code");

        if (cJSON_IsString(jfrom) && cJSON_IsNumber(jid) &&
            cJSON_IsNumber(jch) && cJSON_IsNumber(jcode)) {

            int lamp_id = gw_find_lamp_by_role_node_pin(
                jfrom->valuestring,
                jid->valueint,
                jch->valueint
            );

            if (lamp_id >= 0) {
                rf_route_t *rf = gw_rf_routes();

                int slot = -1;
                for (int i = 0; i < MAX_RF_ROUTES; i++) {
                    if (rf[i].used && rf[i].code == (uint32_t)jcode->valuedouble) {
                        slot = i;
                        break;
                    }
                }
                if (slot < 0) {
                    for (int i = 0; i < MAX_RF_ROUTES; i++) {
                        if (!rf[i].used) {
                            slot = i;
                            break;
                        }
                    }
                }

                if (slot >= 0) {
                    memset(&rf[slot], 0, sizeof(rf_route_t));
                    rf[slot].used = true;
                    rf[slot].code = (uint32_t)jcode->valuedouble;
                    rf[slot].target_type = RF_LAMP;
                    rf[slot].target_id = lamp_id;
                    rf[slot].value = 254;
                    rf[slot].mode = RF_GW_ONLY;
                    strncpy(rf[slot].mirror_role, jfrom->valuestring, sizeof(rf[slot].mirror_role) - 1);
                    rf[slot].mirror_node = (uint8_t)jid->valueint;
                    rf[slot].mirror_pin = (uint8_t)jch->valueint;

                    gw_store_save_rf_routes(rf, MAX_RF_ROUTES);
                }
            }
        }

        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "status") == 0) {
        cJSON *jfrom = cJSON_GetObjectItem(root, "from");
        cJSON *jid   = cJSON_GetObjectItem(root, "id");

        if (cJSON_IsString(jfrom) && cJSON_IsNumber(jid)) {
            cJSON *jch = cJSON_GetObjectItem(root, "ch");
            if (cJSON_IsArray(jch)) {
                int count = cJSON_GetArraySize(jch);
                lamp_route_t *routes = gw_lamp_routes();

                for (int i = 0; i < count; i++) {
                    cJSON *obj = cJSON_GetArrayItem(jch, i);
                    cJSON *jp = cJSON_GetObjectItem(obj, "p");
                    cJSON *jv = cJSON_GetObjectItem(obj, "v");

                    if (!cJSON_IsNumber(jp) || !cJSON_IsNumber(jv)) continue;

                    int lamp_id = gw_find_lamp_by_role_node_pin(
                        jfrom->valuestring,
                        jid->valueint,
                        jp->valueint
                    );

                    if (lamp_id >= 0) {
                        routes[lamp_id].last_state = jv->valueint;
                        gw_mqtt_publish_lamp_state(lamp_id, jv->valueint);
                    }
                }
            }
        }

        cJSON_Delete(root);
        return;
    }

    cJSON_Delete(root);
}

void gw_protocol_set_pairing(bool enable) {
    if (enable) start_pairing_mode();
    else stop_pairing_mode();
}

void gw_protocol_request_pairing(bool enable) {
    if (enable) {
        s_pairing_start_requested = true;
    } else {
        s_pairing_stop_requested = true;
    }
}
