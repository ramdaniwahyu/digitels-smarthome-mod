#include "gateway_mqtt.h"
#include "gateway_routes.h"

#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "esp_log.h"
#include "mqtt_client.h"
#include "cJSON.h"
#include "gateway_registry.h"
#include "radio_link.h"
#include "gateway_store.h"

extern void gw_protocol_set_pairing(bool enable);

static const char *TAG = "GW_MQTT";

// Pastikan wajib ada awalan "mqtt://" agar library tahu protokol apa yang digunakan
#define MQTT_URI            "mqtt://broker.hivemq.com" 
#define MQTT_BASE_TOPIC     "TUS"
#define MQTT_CMD_TOPIC      "cmd"

static esp_mqtt_client_handle_t s_mqtt = NULL;

static void broadcast_room_name(const char *name) {
    if (!name) return;

    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "room_name");
    cJSON_AddStringToObject(resp, "name", name);

    char *msg = cJSON_PrintUnformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
        radio_link_send_queued(bcast, msg, true);
        free(msg);
    }
}

static void mqtt_publish_json(const char *topic, cJSON *root) {
    if (!s_mqtt || !root || !topic) return;

    char *payload = cJSON_PrintUnformatted(root);
    if (!payload) return;

    esp_mqtt_client_publish(s_mqtt, topic, payload, 0, 0, 0);
    cJSON_free(payload);
}

void gw_mqtt_publish_lamp_map_state(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    lamp_route_t *routes = gw_lamp_routes();
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "lamp", lamp_id);
    cJSON_AddBoolToObject(root, "assigned", routes[lamp_id].assigned ? 1 : 0);
    cJSON_AddStringToObject(root, "role", routes[lamp_id].role);
    cJSON_AddNumberToObject(root, "node", routes[lamp_id].node_id);
    cJSON_AddNumberToObject(root, "pin", routes[lamp_id].pin);
    cJSON_AddNumberToObject(root, "group", routes[lamp_id].group_id);
    cJSON_AddNumberToObject(root, "state", routes[lamp_id].last_state);

    char topic[64];
    snprintf(topic, sizeof(topic), "%s/state/map/lamp/%d", MQTT_BASE_TOPIC, lamp_id);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_rf_map_state(int index) {
    if (index < 0 || index >= MAX_RF_ROUTES) return;

    rf_route_t *rf = gw_rf_routes();
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "index", index);
    cJSON_AddBoolToObject(root, "used", rf[index].used ? 1 : 0);
    cJSON_AddNumberToObject(root, "code", (double)rf[index].code);
    cJSON_AddNumberToObject(root, "targetType", rf[index].target_type);
    cJSON_AddNumberToObject(root, "targetId", rf[index].target_id);
    cJSON_AddNumberToObject(root, "value", rf[index].value);
    cJSON_AddNumberToObject(root, "mode", rf[index].mode);
    cJSON_AddStringToObject(root, "mirrorRole", rf[index].mirror_role);
    cJSON_AddNumberToObject(root, "mirrorNode", rf[index].mirror_node);
    cJSON_AddNumberToObject(root, "mirrorPin", rf[index].mirror_pin);

    char topic[64];
    snprintf(topic, sizeof(topic), "%s/state/map/rf/%d", MQTT_BASE_TOPIC, index);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

static void broadcast_lamp_map_to_lcd(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    lamp_route_t *routes = gw_lamp_routes();
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "cfg_resp");
    cJSON_AddStringToObject(root, "resp", "lamp_map");
    cJSON_AddNumberToObject(root, "lamp", lamp_id);
    cJSON_AddBoolToObject(root, "assigned", routes[lamp_id].assigned ? 1 : 0);
    cJSON_AddStringToObject(root, "role", routes[lamp_id].role);
    cJSON_AddNumberToObject(root, "node", routes[lamp_id].node_id);
    cJSON_AddNumberToObject(root, "pin", routes[lamp_id].pin);
    cJSON_AddNumberToObject(root, "group", routes[lamp_id].group_id);
    cJSON_AddNumberToObject(root, "state", routes[lamp_id].last_state);

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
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

static int parse_value_from_payload(const char *payload) {
    if (!payload) return 0;

    cJSON *root = cJSON_Parse(payload);
    if (root) {
        cJSON *jv = cJSON_GetObjectItem(root, "value");
        if (!cJSON_IsNumber(jv)) jv = cJSON_GetObjectItem(root, "v");
        if (cJSON_IsNumber(jv)) {
            int v = jv->valueint;
            cJSON_Delete(root);
            return v;
        }
        cJSON_Delete(root);
    }

    if (strcmp(payload, "ON") == 0 || strcmp(payload, "on") == 0) return 255;
    if (strcmp(payload, "OFF") == 0 || strcmp(payload, "off") == 0) return 0;

    return atoi(payload);
}

static void handle_mqtt_room_name(const char *payload) {
    if (!payload) return;

    char room_name[64];
    room_name[0] = '\0';

    cJSON *root = cJSON_Parse(payload);
    if (root) {
        if (cJSON_IsString(root)) {
            strncpy(room_name, root->valuestring, sizeof(room_name) - 1);
            room_name[sizeof(room_name) - 1] = '\0';
        } else {
            cJSON *jname = cJSON_GetObjectItem(root, "name");
            if (!cJSON_IsString(jname)) jname = cJSON_GetObjectItem(root, "room");
            if (!cJSON_IsString(jname)) jname = cJSON_GetObjectItem(root, "room_name");
            if (!cJSON_IsString(jname)) jname = cJSON_GetObjectItem(root, "value");

            if (cJSON_IsString(jname)) {
                strncpy(room_name, jname->valuestring, sizeof(room_name) - 1);
                room_name[sizeof(room_name) - 1] = '\0';
            }
        }
        cJSON_Delete(root);
    }

    if (room_name[0] == '\0') {
        strncpy(room_name, payload, sizeof(room_name) - 1);
        room_name[sizeof(room_name) - 1] = '\0';
    }

    gw_store_save_room_name(room_name);
    ESP_LOGI(TAG, "Room name updated to: %s", room_name);
    broadcast_room_name(room_name);
}

static void handle_mqtt_map_lamp(int lamp_id, const char *action, const char *payload) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;
    lamp_route_t *routes = gw_lamp_routes();

    if (strcmp(action, "set") == 0) {
        cJSON *d = cJSON_Parse(payload);
        if (!d) return;

        routes[lamp_id].assigned = true;

        cJSON *jrole = cJSON_GetObjectItem(d, "role");
        cJSON *jnode = cJSON_GetObjectItem(d, "node");
        cJSON *jpin  = cJSON_GetObjectItem(d, "pin");
        cJSON *jgrp  = cJSON_GetObjectItem(d, "group");

        if (cJSON_IsString(jrole)) strncpy(routes[lamp_id].role, jrole->valuestring, sizeof(routes[lamp_id].role) - 1);
        if (cJSON_IsNumber(jnode)) routes[lamp_id].node_id = jnode->valueint;
        if (cJSON_IsNumber(jpin))  routes[lamp_id].pin = jpin->valueint;
        if (cJSON_IsNumber(jgrp))  routes[lamp_id].group_id = jgrp->valueint;

        ESP_LOGI(TAG, "Lampu Virtual %d di-mapping ke %s Node %d Pin %d", lamp_id, routes[lamp_id].role, routes[lamp_id].node_id, routes[lamp_id].pin);
        gw_routes_save_to_store();
        cJSON_Delete(d);
        gw_mqtt_publish_lamp_map_state(lamp_id);
        broadcast_lamp_map_to_lcd(lamp_id);
    } else if (strcmp(action, "clear") == 0) {
        memset(&routes[lamp_id], 0, sizeof(lamp_route_t));
        ESP_LOGI(TAG, "Mapping Lampu Virtual %d dihapus", lamp_id);
        gw_routes_save_to_store();
        gw_mqtt_publish_lamp_map_state(lamp_id);
        broadcast_lamp_map_to_lcd(lamp_id);
    } else if (strcmp(action, "get") == 0) {
        gw_mqtt_publish_lamp_map_state(lamp_id);
    }
}

static void handle_mqtt_map_rf(int index, const char *action, const char *payload) {
    if (index < 0 || index >= MAX_RF_ROUTES) return;
    rf_route_t *rf = gw_rf_routes();

    if (strcmp(action, "set") == 0) {
        cJSON *d = cJSON_Parse(payload);
        if (!d) return;

        rf[index].used = true;

        cJSON *jcode = cJSON_GetObjectItem(d, "code");
        cJSON *jtt   = cJSON_GetObjectItem(d, "targetType");
        cJSON *jtid  = cJSON_GetObjectItem(d, "targetId");
        cJSON *jval  = cJSON_GetObjectItem(d, "value");
        cJSON *jmode = cJSON_GetObjectItem(d, "mode");
        cJSON *jmrole= cJSON_GetObjectItem(d, "mirrorRole");
        cJSON *jmnode= cJSON_GetObjectItem(d, "mirrorNode");
        cJSON *jmpin = cJSON_GetObjectItem(d, "mirrorPin");

        if (cJSON_IsNumber(jcode)) rf[index].code = (uint32_t)jcode->valuedouble;
        if (cJSON_IsNumber(jtt))   rf[index].target_type = (uint8_t)jtt->valueint;
        if (cJSON_IsNumber(jtid))  rf[index].target_id = (uint8_t)jtid->valueint;
        if (cJSON_IsNumber(jval))  rf[index].value = (uint8_t)jval->valueint;
        if (cJSON_IsNumber(jmode)) rf[index].mode = (uint8_t)jmode->valueint;
        if (cJSON_IsString(jmrole)) strncpy(rf[index].mirror_role, jmrole->valuestring, sizeof(rf[index].mirror_role)-1);
        if (cJSON_IsNumber(jmnode)) rf[index].mirror_node = (uint8_t)jmnode->valueint;
        if (cJSON_IsNumber(jmpin))  rf[index].mirror_pin = (uint8_t)jmpin->valueint;

        cJSON_Delete(d);
        gw_routes_save_to_store();
        gw_mqtt_publish_rf_map_state(index);
    } else if (strcmp(action, "clear") == 0) {
        memset(&rf[index], 0, sizeof(rf_route_t));
        gw_routes_save_to_store();
        gw_mqtt_publish_rf_map_state(index);
    } else if (strcmp(action, "get") == 0) {
        gw_mqtt_publish_rf_map_state(index);
    }
}

static void process_mqtt_command(const char *topic, const char *payload) {
    char prefix[64];
    snprintf(prefix, sizeof(prefix), "%s/%s/", MQTT_BASE_TOPIC, MQTT_CMD_TOPIC);

    if (strncmp(topic, prefix, strlen(prefix)) != 0) {
        if (strcmp(topic, "home/cmd/gateway/pair/start") == 0) {
            gw_protocol_set_pairing(true);
        }
        if (strcmp(topic, "home/cmd/gateway/pair/stop") == 0) {
            gw_protocol_set_pairing(false);
        }
        if (strcmp(topic, "home/cmd/gateway/room") == 0 ||
            strcmp(topic, "home/cmd/gateway/room/set_room_name") == 0 ||
            strcmp(topic, "digitels/gw/set_room_name") == 0) {
            handle_mqtt_room_name(payload);
        }
        return;
    }

    const char *suffix = topic + strlen(prefix);

    if (strncmp(suffix, "lamp/", 5) == 0) {
        int lamp_id = atoi(suffix + 5);
        if (strstr(suffix, "/set")) {
            int value = parse_value_from_payload(payload);
            gw_control_lamp_virtual(lamp_id, value);
        }
        return;
    }

    if (strncmp(suffix, "group/", 6) == 0) {
        int group_id = atoi(suffix + 6);
        if (strstr(suffix, "/set")) {
            int value = parse_value_from_payload(payload);
            gw_control_group(group_id, value);
        }
        return;
    }

    if (strncmp(suffix, "map/lamp/", 9) == 0) {
        int lamp_id = atoi(suffix + 9);
        const char *act = strstr(suffix + 9, "/");
        if (act) handle_mqtt_map_lamp(lamp_id, act + 1, payload);
        return;
    }

    if (strncmp(suffix, "map/rf/", 7) == 0) {
        int idx = atoi(suffix + 7);
        const char *act = strstr(suffix + 7, "/");
        if (act) handle_mqtt_map_rf(idx, act + 1, payload);
        return;
    }

    if (strcmp(suffix, "gateway/room") == 0 ||
        strcmp(suffix, "gateway/room/set_room_name") == 0 ||
        strcmp(suffix, "gateway/set_room_name") == 0) {
        handle_mqtt_room_name(payload);
        return;
    }

    // Format: TUS/cmd/node/<role>/<id>/<command>[/<param>]
    // Contoh: TUS/cmd/node/dimmer/1/set/0 (Set channel 0), TUS/cmd/node/dimmer/1/pair/0 (Pair RF ch 0)
    if (strncmp(suffix, "node/", 5) == 0) {
        char role[16] = {0};
        int node_id = 0;
        char cmd[32] = {0};
        int param = -1;
        int parsed = sscanf(suffix + 5, "%15[^/]/%d/%31[^/]/%d", role, &node_id, cmd, &param);
        
        if (parsed >= 3) {
            int idx = gw_find_node_by_role_id(role, node_id);
            if (idx >= 0) {
                node_entry_t *n = gw_node_at(idx);
                if (n) {
                    cJSON *cmd_out = cJSON_CreateObject();
                    cJSON_AddStringToObject(cmd_out, "type", "cmd");
                    cJSON_AddStringToObject(cmd_out, "from", "gw");
                    cJSON_AddStringToObject(cmd_out, "to", role);
                    cJSON_AddNumberToObject(cmd_out, "id", node_id);
                    cJSON_AddStringToObject(cmd_out, "cmd", cmd);
                    
                    if (strcmp(cmd, "set") == 0) {
                        if (parsed >= 4) {
                            cJSON_AddNumberToObject(cmd_out, "p", param);
                        } else {
                            cJSON *payload_json = cJSON_Parse(payload);
                            if (payload_json && cJSON_HasObjectItem(payload_json, "p")) {
                                cJSON_AddItemToObject(cmd_out, "p", cJSON_Duplicate(cJSON_GetObjectItem(payload_json, "p"), 1));
                            } else {
                                cJSON_AddNumberToObject(cmd_out, "p", -1);
                            }
                            if (payload_json) cJSON_Delete(payload_json);
                        }
                        cJSON_AddNumberToObject(cmd_out, "v", parse_value_from_payload(payload));
                    } else if (parsed >= 4) {
                        cJSON_AddNumberToObject(cmd_out, "p", param);
                    }
                    
                    char *msg = cJSON_PrintUnformatted(cmd_out);
                    cJSON_Delete(cmd_out);
                    if (msg) {
                        radio_link_send_queued(n->mac, msg, true);
                        free(msg);
                    }
                }
            }
        }
        return;
    }
}

static void mqtt_event_handler(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data) {
    esp_mqtt_event_handle_t event = event_data;

    switch ((esp_mqtt_event_id_t)event_id) {
        case MQTT_EVENT_CONNECTED: {
            ESP_LOGI(TAG, "MQTT connected");

            char sub_topic[64];
            snprintf(sub_topic, sizeof(sub_topic), "%s/%s/#", MQTT_BASE_TOPIC, MQTT_CMD_TOPIC);
            esp_mqtt_client_subscribe(s_mqtt, sub_topic, 0);

            esp_mqtt_client_subscribe(s_mqtt, "home/cmd/gateway/pair/start", 0);
            esp_mqtt_client_subscribe(s_mqtt, "home/cmd/gateway/pair/stop", 0);
            esp_mqtt_client_subscribe(s_mqtt, "home/cmd/gateway/room", 0);
            esp_mqtt_client_subscribe(s_mqtt, "home/cmd/gateway/room/set_room_name", 0);
            esp_mqtt_client_subscribe(s_mqtt, "digitels/gw/set_room_name", 0);
            break;
        }

        case MQTT_EVENT_DATA: {
            char topic[128];
            char payload[256];

            memset(topic, 0, sizeof(topic));
            memset(payload, 0, sizeof(payload));

            // Batasi panjang agar tidak terjadi buffer overflow jika pesan > 256 byte
            int t_len = event->topic_len < sizeof(topic) - 1 ? event->topic_len : sizeof(topic) - 1;
            int p_len = event->data_len < sizeof(payload) - 1 ? event->data_len : sizeof(payload) - 1;

            memcpy(topic, event->topic, t_len);
            memcpy(payload, event->data, p_len);

            process_mqtt_command(topic, payload);
            break;
        }

        default:
            break;
    }
}

void gw_mqtt_init(void) {
    esp_mqtt_client_config_t cfg = {
        .broker.address.uri = MQTT_URI,
    };

    s_mqtt = esp_mqtt_client_init(&cfg);
    esp_mqtt_client_register_event(s_mqtt, ESP_EVENT_ANY_ID, mqtt_event_handler, NULL);
}

void gw_mqtt_start(void) {
    if (s_mqtt) esp_mqtt_client_start(s_mqtt);
}

void gw_mqtt_publish_lamp_state(int lamp_id, int value) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "lamp", lamp_id);
    cJSON_AddNumberToObject(root, "value", value);
    cJSON_AddBoolToObject(root, "on", value > 0);

    char topic[64];
    snprintf(topic, sizeof(topic), "%s/state/lamp/%d", MQTT_BASE_TOPIC, lamp_id);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_group_state(int group_id, int value) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "group", group_id);
    cJSON_AddNumberToObject(root, "value", value);
    cJSON_AddBoolToObject(root, "on", value > 0);

    char topic[64];
    snprintf(topic, sizeof(topic), "%s/state/group/%d", MQTT_BASE_TOPIC, group_id);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_pairing_state(int active) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "active", active ? 1 : 0);
    mqtt_publish_json("home/state/gateway/pair", root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_rf_event(unsigned long code) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "code", (double)code);
    mqtt_publish_json("TUS/event/rf", root);
    cJSON_Delete(root);
}
