#include "gateway_mqtt.h"
#include "gateway_routes.h"

#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <ctype.h>
#include <stdbool.h>
#include "esp_log.h"
#include "mqtt_client.h"
#include "cJSON.h"
#include "gateway_registry.h"
#include "gateway_protocol.h"
#include "radio_link.h"
#include "gateway_store.h"
#include "digitels_config.h"
#include "app_config.h"
#include "digitels_ota.h"
#include "lamp_catalog.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_mac.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern void gw_protocol_set_pairing(bool enable);

// Forward declaration for LCD logic Nextion OTA (called from app's lcd_logic.c)
extern void lcd_logic_trigger_nextion_ota(const char *url, const char *type);

static const char *TAG = "GW_MQTT";
static bool s_heartbeat_started = false;
static volatile bool s_mqtt_connected = false;
static bool s_mqtt_started = false;
static bool s_mqtt_start_requested = false;
static uint32_t s_last_mqtt_disconnect_time = 0;
static gw_mqtt_room_update_cb_t s_room_update_cb = NULL;

// MQTT reconnection state
static TaskHandle_t s_mqtt_reconnect_task = NULL;
static volatile bool s_mqtt_reconnect_requested = false;

// Rate limiting for lamp state publishing
#define LAMP_RATE_LIMIT_MS 200  // Minimum interval between publishes for same lamp
static int64_t s_last_lamp_publish[MAX_LAMPS] = {0};
static int s_last_lamp_value[MAX_LAMPS] = {-1};

// OTA cmd_id tracking
static char s_ota_cmd_id[64] = {0};

// Pastikan wajib ada awalan "mqtt://" agar library tahu protokol apa yang digunakan
#ifndef DIGITELS_MQTT_URI
#define DIGITELS_MQTT_URI   "mqtt://engineering:engineering2026@172.16.0.8:1883"
#endif
#define MQTT_URI            DIGITELS_MQTT_URI
#define MQTT_TOPIC_ROOT     "wrart"
#define MQTT_LEGACY_BASE_TOPIC "wrart"
#define MQTT_LEGACY_GATEWAY_TOPIC "wrart"
#define MQTT_CMD_TOPIC      "cmd"

static esp_mqtt_client_handle_t s_mqtt = NULL;
static char s_mqtt_uri[160];

static void mqtt_subscribe_room_topics(void);

// Forward declaration for reconnect task
static void mqtt_reconnect_task(void *arg);

static bool build_mqtt_uri(char *out, size_t out_sz) {
    const char *scheme = strstr(MQTT_URI, "://");
    if (!out || out_sz == 0 || !scheme) return false;

    const char *host_start = scheme + 3;
    const char *userinfo_end = strchr(host_start, '@');
    if (userinfo_end) host_start = userinfo_end + 1;

    const char *port_start = strrchr(host_start, ':');
    if (!port_start) return false;

    const char *server_ip = digitels_config_current()->server_ip;
    if (!server_ip || server_ip[0] == '\0') return false;

    size_t prefix_len = (size_t)(host_start - MQTT_URI);
    int written = snprintf(out, out_sz, "%.*s%s%s", (int)prefix_len,
                           MQTT_URI, server_ip, port_start);
    return written >= 0 && (size_t)written < out_sz;
}

static void sanitize_topic_token(const char *input, char *out, size_t out_sz) {
    if (!out || out_sz == 0) return;

    const char *src = input && input[0] ? input : "room";
    size_t w = 0;
    bool last_dash = false;

    for (size_t i = 0; src[i] && w + 1 < out_sz; i++) {
        unsigned char ch = (unsigned char)src[i];
        if (isalnum(ch)) {
            out[w++] = (char)tolower(ch);
            last_dash = false;
        } else if (ch == ' ' || ch == '_' || ch == '-') {
            if (w > 0 && !last_dash) {
                out[w++] = '-';
                last_dash = true;
            }
        }
    }

    while (w > 0 && out[w - 1] == '-') w--;
    if (w == 0) {
        strncpy(out, "room", out_sz - 1);
        out[out_sz - 1] = '\0';
        return;
    }

    out[w] = '\0';
}

static void mqtt_base_topic(char *out, size_t out_sz) {
    if (!out || out_sz == 0) return;

    char stored_topic[128];
    gw_store_load_base_topic(stored_topic, sizeof(stored_topic));
    if (stored_topic[0] != '\0') {
        strncpy(out, stored_topic, out_sz - 1);
        out[out_sz - 1] = '\0';
        return;
    }

    char room_name[64];
    char room_slug[64];
    gw_store_load_room_name(room_name, sizeof(room_name));
    if (room_name[0] == '\0') {
        strncpy(out, MQTT_LEGACY_BASE_TOPIC, out_sz - 1);
        out[out_sz - 1] = '\0';
        return;
    }
    sanitize_topic_token(room_name, room_slug, sizeof(room_slug));
    snprintf(out, out_sz, "%s/%s", MQTT_TOPIC_ROOT, room_slug);
}

static void mqtt_topic(char *out, size_t out_sz, const char *suffix) {
    if (!out || out_sz == 0) return;

    char base[160];
    mqtt_base_topic(base, sizeof(base));
    snprintf(out, out_sz, "%s/%s", base, suffix);
}

#if DIGITELS_HAS_STANDALONE_LCD
static cJSON *make_room_name_resp(const char *name) {
    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "room_name");
    cJSON_AddStringToObject(resp, "name", name ? name : "");
    return resp;
}
#endif

static void broadcast_room_name(const char *name) {
    if (!name) return;

    if (s_room_update_cb) {
        s_room_update_cb(name);
    }

#if DIGITELS_HAS_STANDALONE_LCD
    cJSON *resp = make_room_name_resp(name);
    char *msg = cJSON_PrintUnformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
        radio_link_send_queued(bcast, msg, true);
        free(msg);
    }

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active || strcmp(n->role, "lcd") != 0) continue;

        cJSON *direct = make_room_name_resp(name);
        if (!direct) continue;
        gw_protocol_send_json_with_ack(n->mac, direct);
        cJSON_Delete(direct);
    }
#endif
}

static void mqtt_publish_json(const char *topic, cJSON *root) {
    if (!s_mqtt) {
        ESP_LOGW(TAG, "mqtt_publish_json: s_mqtt is NULL, cannot publish to %s", topic);
        return;
    }
    if (!s_mqtt_connected) {
        ESP_LOGW(TAG, "mqtt_publish_json: MQTT not connected, cannot publish to %s", topic);
        return;
    }
    if (!root) {
        ESP_LOGW(TAG, "mqtt_publish_json: root is NULL");
        return;
    }
    if (!topic) {
        ESP_LOGW(TAG, "mqtt_publish_json: topic is NULL");
        return;
    }

    char *payload = cJSON_PrintUnformatted(root);
    if (!payload) {
        ESP_LOGW(TAG, "mqtt_publish_json: failed to print JSON payload");
        return;
    }

    ESP_LOGW(TAG, "mqtt_publish_json: publishing to %s, payload_len=%d", topic, strlen(payload));

    // Gunakan esp_mqtt_client_publish langsung untuk guarantee delivery
    // signature: esp_mqtt_client_publish(client, topic, data, len, qos, retain)
    int msg_id = esp_mqtt_client_publish(s_mqtt, topic, payload, strlen(payload), 1, 0);
    if (msg_id >= 0) {
        ESP_LOGW(TAG, "mqtt_publish_json: SUCCESS, msg_id=%d", msg_id);
    } else {
        ESP_LOGE(TAG, "mqtt_publish_json: FAILED, error=%d", msg_id);
    }
    cJSON_free(payload);
}

static void mqtt_publish_command_ack(const char *cmd_id, const char *stage, bool ok, const char *message) {
    if (!cmd_id || cmd_id[0] == '\0') return;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "cmd_id", cmd_id);
    cJSON_AddStringToObject(root, "stage", stage ? stage : "unknown");
    cJSON_AddBoolToObject(root, "ok", ok ? 1 : 0);
    if (message) cJSON_AddStringToObject(root, "message", message);

    char topic[192];
    char suffix[96];
    snprintf(suffix, sizeof(suffix), "state/ack/%s", cmd_id);
    mqtt_topic(topic, sizeof(topic), suffix);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

static bool mqtt_payload_cmd_id(const char *payload, char *out, size_t out_sz) {
    if (!out || out_sz == 0) return false;
    out[0] = '\0';
    if (!payload || payload[0] != '{') return false;

    cJSON *root = cJSON_Parse(payload);
    if (!root) return false;
    cJSON *jid = cJSON_GetObjectItem(root, "cmd_id");
    if (cJSON_IsString(jid) && jid->valuestring && jid->valuestring[0] != '\0') {
        strncpy(out, jid->valuestring, out_sz - 1);
        out[out_sz - 1] = '\0';
    }
    cJSON_Delete(root);
    return out[0] != '\0';
}

static void mqtt_publish_room_name_state_on_base(const char *base, const char *name) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "name", name ? name : "");

    char topic[192];
    snprintf(topic, sizeof(topic), "%s/state/gateway/room", base ? base : MQTT_LEGACY_BASE_TOPIC);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

static void mqtt_publish_room_name_state(const char *name) {
    char base[160];
    mqtt_base_topic(base, sizeof(base));
    mqtt_publish_room_name_state_on_base(base, name);
}

static void mqtt_publish_aes_rotate_state(const char *status, int nodes, const char *message) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "status", status ? status : "unknown");
    cJSON_AddNumberToObject(root, "nodes", nodes);
    if (message) cJSON_AddStringToObject(root, "message", message);

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/gateway/aes");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_ota_status_ex(const char *role, int node_id, const char *status, const char *message,
                                    int progress, const char *from_version, const char *to_version) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "role", role ? role : "gateway");
    cJSON_AddNumberToObject(root, "node", node_id);
    cJSON_AddStringToObject(root, "status", status ? status : "unknown");
    if (message) cJSON_AddStringToObject(root, "message", message);
    if (progress >= 0) cJSON_AddNumberToObject(root, "progress", progress);
    if (from_version) cJSON_AddStringToObject(root, "from_version", from_version);
    if (to_version) cJSON_AddStringToObject(root, "to_version", to_version);
    if (s_ota_cmd_id[0]) cJSON_AddStringToObject(root, "cmd_id", s_ota_cmd_id);
    cJSON_AddNumberToObject(root, "timestamp", esp_timer_get_time() / 1000ULL);

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/ota");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_ota_status(const char *role, int node_id, const char *status, const char *message) {
    gw_mqtt_publish_ota_status_ex(role, node_id, status, message, -1, NULL, NULL);
}

// Publish online status with specific cmd_id (used after OTA reboot to indicate completion)
void gw_mqtt_publish_ota_online_with_cmd_id(const char *cmd_id) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "role", "gateway");
    cJSON_AddNumberToObject(root, "node", 0);
    cJSON_AddStringToObject(root, "status", "online");
    cJSON_AddStringToObject(root, "message", "Gateway online - OTA selesai");
    if (cmd_id && cmd_id[0] != '\0') {
        cJSON_AddStringToObject(root, "cmd_id", cmd_id);
        ESP_LOGI(TAG, "Publishing online status with OTA cmd_id: %s", cmd_id);
    }
    cJSON_AddNumberToObject(root, "timestamp", esp_timer_get_time() / 1000ULL);

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/ota");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

static void gateway_ota_status_cb(const char *status, const char *message) {
    gw_mqtt_publish_ota_status("gateway", 0, status, message);
}

// Get current OTA command ID (for OTA manager to use before reboot)
const char* gw_mqtt_get_current_cmd_id(void) {
    return s_ota_cmd_id;
}

static void mqtt_publish_gateway_heartbeat(void) {
    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/gateway/heartbeat");

    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "online", 1);
    cJSON_AddNumberToObject(root, "uptime_ms", (double)(esp_timer_get_time() / 1000ULL));
    cJSON_AddNumberToObject(root, "free_heap", esp_get_free_heap_size());
    cJSON_AddNumberToObject(root, "nodes", gw_node_count());
    cJSON_AddNumberToObject(root, "lamp_count", lamp_catalog_count());

    ESP_LOGW(TAG, "Publishing heartbeat to: %s", topic);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

static void heartbeat_task(void *arg) {
    ESP_LOGW(TAG, "Heartbeat task started");
    while (1) {
        ESP_LOGW(TAG, "Heartbeat task: publishing gateway heartbeat");
        mqtt_publish_gateway_heartbeat();
        vTaskDelay(pdMS_TO_TICKS(10000));
    }
}

void gw_mqtt_publish_lamp_map_state(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    lamp_route_t *routes = gw_lamp_routes();
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "lamp", lamp_id);
    cJSON_AddStringToObject(root, "name", lamp_catalog_name(lamp_id));
    cJSON_AddStringToObject(root, "alias", lamp_catalog_alias(lamp_id));

    gw_routes_lock();
    cJSON_AddBoolToObject(root, "assigned", routes[lamp_id].assigned ? 1 : 0);
    cJSON_AddStringToObject(root, "role", routes[lamp_id].role);
    cJSON_AddNumberToObject(root, "node", routes[lamp_id].node_id);
    cJSON_AddNumberToObject(root, "pin", routes[lamp_id].pin);
    cJSON_AddNumberToObject(root, "group", routes[lamp_id].assigned ? routes[lamp_id].group_id : lamp_catalog_group(lamp_id));
    cJSON_AddNumberToObject(root, "state", routes[lamp_id].last_state);
    gw_routes_unlock();

    char topic[192];
    char suffix[48];
    snprintf(suffix, sizeof(suffix), "state/map/lamp/%d", lamp_id);
    mqtt_topic(topic, sizeof(topic), suffix);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_all_lamp_map_state(void) {
    lamp_route_t *routes = gw_lamp_routes();
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "mapping_catalog");
    cJSON_AddNumberToObject(root, "count", lamp_catalog_count());

    cJSON *mappings = cJSON_AddArrayToObject(root, "mappings");
    gw_routes_lock();
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp_id = lamp_catalog_ordered_id(order);
        if (lamp_id < 0 || lamp_id >= MAX_LAMPS) continue;

        cJSON *item = cJSON_CreateObject();
        cJSON_AddNumberToObject(item, "lamp", lamp_id);
        cJSON_AddStringToObject(item, "name", lamp_catalog_name(lamp_id));
        cJSON_AddStringToObject(item, "alias", lamp_catalog_alias(lamp_id));
        cJSON_AddBoolToObject(item, "assigned", routes[lamp_id].assigned ? 1 : 0);
        cJSON_AddStringToObject(item, "role", routes[lamp_id].role);
        cJSON_AddNumberToObject(item, "node", routes[lamp_id].node_id);
        cJSON_AddNumberToObject(item, "pin", routes[lamp_id].pin);
        cJSON_AddNumberToObject(item, "group", routes[lamp_id].assigned ? routes[lamp_id].group_id : lamp_catalog_group(lamp_id));
        cJSON_AddNumberToObject(item, "state", routes[lamp_id].last_state);
        cJSON_AddItemToArray(mappings, item);
    }
    gw_routes_unlock();

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/map/lamp/all");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
    ESP_LOGI(TAG, "Published all lamp mappings: %d lamps", lamp_catalog_count());
}

static void gw_mqtt_publish_lamp_catalog(void) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "count", lamp_catalog_count());
    cJSON_AddStringToObject(root, "profile", lamp_catalog_profile_name());

    cJSON *groups = cJSON_AddArrayToObject(root, "groups");
    for (int g = 0; g < lamp_catalog_group_count(); g++) {
        cJSON *gitem = cJSON_CreateObject();
        cJSON_AddNumberToObject(gitem, "id", g);
        cJSON_AddStringToObject(gitem, "name", lamp_catalog_group_name(g));
        cJSON_AddItemToArray(groups, gitem);
    }

    cJSON *items = cJSON_AddArrayToObject(root, "lamps");

    lamp_route_t *routes = gw_lamp_routes();
    gw_routes_lock();
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int i = lamp_catalog_ordered_id(order);
        if (i < 0) continue;
        cJSON *item = cJSON_CreateObject();
        cJSON_AddNumberToObject(item, "id", i);
        cJSON_AddNumberToObject(item, "order", order);
        cJSON_AddStringToObject(item, "name", lamp_catalog_name(i));
        cJSON_AddStringToObject(item, "alias", lamp_catalog_alias(i));
        cJSON_AddNumberToObject(item, "group", routes[i].assigned ? routes[i].group_id : lamp_catalog_group(i));
        cJSON_AddBoolToObject(item, "assigned", routes[i].assigned ? 1 : 0);
        cJSON_AddNumberToObject(item, "state", routes[i].last_state);
        cJSON_AddItemToArray(items, item);
    }
    gw_routes_unlock();

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/lamp/catalog");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_rf_map_state(int index) {
    if (index < 0 || index >= MAX_RF_ROUTES) return;

    rf_route_t *rf = gw_rf_routes();
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "index", index);
    gw_routes_lock();
    cJSON_AddBoolToObject(root, "used", rf[index].used ? 1 : 0);
    cJSON_AddNumberToObject(root, "code", (double)rf[index].code);
    cJSON_AddNumberToObject(root, "targetType", rf[index].target_type);
    cJSON_AddNumberToObject(root, "targetId", rf[index].target_id);
    cJSON_AddNumberToObject(root, "value", rf[index].value);
    cJSON_AddNumberToObject(root, "mode", rf[index].mode);
    cJSON_AddStringToObject(root, "mirrorRole", rf[index].mirror_role);
    cJSON_AddNumberToObject(root, "mirrorNode", rf[index].mirror_node);
    cJSON_AddNumberToObject(root, "mirrorPin", rf[index].mirror_pin);
    gw_routes_unlock();

    char topic[192];
    char suffix[48];
    snprintf(suffix, sizeof(suffix), "state/map/rf/%d", index);
    mqtt_topic(topic, sizeof(topic), suffix);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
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
        if (cJSON_IsString(jv) && jv->valuestring) {
            int v = atoi(jv->valuestring);
            cJSON_Delete(root);
            return v;
        }
        cJSON_Delete(root);
    }

    if (strcmp(payload, "ON") == 0 || strcmp(payload, "on") == 0) return 255;
    if (strcmp(payload, "OFF") == 0 || strcmp(payload, "off") == 0) return 0;

    return atoi(payload);
}

static int parse_lamp_token_from_suffix(const char *value) {
    if (!value) return -1;
    char token[80];
    size_t i = 0;
    while (value[i] != '\0' && value[i] != '/' && i + 1 < sizeof(token)) {
        token[i] = value[i];
        i++;
    }
    token[i] = '\0';
    return lamp_catalog_find_id(token);
}

static void request_node_status_from_mqtt_map(const char *role, int node_id) {
    int idx = gw_find_node_by_role_id(role, node_id);
    if (idx < 0) return;

    node_entry_t *node = gw_node_at(idx);
    if (!node || !node->active) return;

    cJSON *cmd = cJSON_CreateObject();
    if (!cmd) return;

    cJSON_AddStringToObject(cmd, "type", "cmd");
    cJSON_AddStringToObject(cmd, "from", "gw");
    cJSON_AddStringToObject(cmd, "to", role);
    cJSON_AddNumberToObject(cmd, "id", node_id);
    cJSON_AddStringToObject(cmd, "cmd", "status");

    radio_link_add_peer(node->mac);
    gw_protocol_send_json_with_ack(node->mac, cmd);
    cJSON_Delete(cmd);
}

typedef struct {
    char aes_hex[33];
    int node_count;
} aes_rotate_task_arg_t;

static bool payload_extract_aes_hex(const char *payload, char *out, size_t out_sz) {
    if (!payload || !out || out_sz < 33) return false;

    char candidate[96] = {0};
    cJSON *root = cJSON_Parse(payload);
    if (root) {
        if (cJSON_IsString(root)) {
            strncpy(candidate, root->valuestring, sizeof(candidate) - 1);
        } else {
            cJSON *jaes = cJSON_GetObjectItem(root, "aes");
            if (!cJSON_IsString(jaes)) jaes = cJSON_GetObjectItem(root, "key");
            if (!cJSON_IsString(jaes)) jaes = cJSON_GetObjectItem(root, "aes_key");
            if (!cJSON_IsString(jaes)) jaes = cJSON_GetObjectItem(root, "value");
            if (cJSON_IsString(jaes)) {
                strncpy(candidate, jaes->valuestring, sizeof(candidate) - 1);
            }
        }
        cJSON_Delete(root);
    }

    if (candidate[0] == '\0') {
        strncpy(candidate, payload, sizeof(candidate) - 1);
    }

    uint8_t key16[16];
    if (!digitels_config_parse_aes_hex(candidate, key16)) return false;

    int n = 0;
    for (const char *p = candidate; *p && n < 32; p++) {
        if (isxdigit((unsigned char)*p)) {
            out[n++] = (char)toupper((unsigned char)*p);
        }
    }
    out[n] = '\0';
    return n == 32;
}

static void gateway_aes_rotate_reboot_task(void *arg) {
    aes_rotate_task_arg_t *task_arg = (aes_rotate_task_arg_t *)arg;
    if (!task_arg) {
        vTaskDelete(NULL);
        return;
    }

    int delay_ms = task_arg->node_count > 0 ? 12000 : 2000;
    vTaskDelay(pdMS_TO_TICKS(delay_ms));

    if (!digitels_config_save_aes_hex(task_arg->aes_hex)) {
        mqtt_publish_aes_rotate_state("failed", task_arg->node_count, "gateway gagal menyimpan AES");
        free(task_arg);
        vTaskDelete(NULL);
        return;
    }

    gw_store_save_pair_on_boot(true);
    mqtt_publish_aes_rotate_state("gateway_rebooting", task_arg->node_count, "gateway menyimpan AES dan reboot terakhir");
    free(task_arg);

    vTaskDelay(pdMS_TO_TICKS(1000));
    esp_restart();
}

static void handle_mqtt_rotate_aes(const char *payload) {
    char aes_hex[33];
    if (!payload_extract_aes_hex(payload, aes_hex, sizeof(aes_hex))) {
        mqtt_publish_aes_rotate_state("rejected", 0, "AES harus 32 karakter hex");
        return;
    }

    int sent = 0;
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;

        cJSON *cmd = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd, "type", "cmd");
        cJSON_AddStringToObject(cmd, "from", "gw");
        cJSON_AddStringToObject(cmd, "to", n->role);
        cJSON_AddNumberToObject(cmd, "id", n->node_id);
        cJSON_AddStringToObject(cmd, "cmd", "rotate_aes");
        cJSON_AddStringToObject(cmd, "aes", aes_hex);
        cJSON_AddNumberToObject(cmd, "reboot_ms", 3500 + (sent * 250));

        if (gw_protocol_send_json_with_ack(n->mac, cmd)) {
            sent++;
        }
        cJSON_Delete(cmd);
    }

    aes_rotate_task_arg_t *task_arg = calloc(1, sizeof(*task_arg));
    if (!task_arg) {
        mqtt_publish_aes_rotate_state("failed", sent, "memori gateway tidak cukup");
        return;
    }

    strncpy(task_arg->aes_hex, aes_hex, sizeof(task_arg->aes_hex) - 1);
    task_arg->node_count = sent;

    mqtt_publish_aes_rotate_state("nodes_notified", sent, "node menerima command ACK/retry, gateway reboot terakhir");
    if (xTaskCreate(gateway_aes_rotate_reboot_task, "gw_aes_rotate", 4096, task_arg, 5, NULL) != pdPASS) {
        mqtt_publish_aes_rotate_state("failed", sent, "task rotasi AES gagal dibuat");
        free(task_arg);
    }
}

static void json_put_string(cJSON *root, const char *key, const char *value) {
    cJSON_DeleteItemFromObjectCaseSensitive(root, key);
    cJSON_AddStringToObject(root, key, value ? value : "");
}

static void json_put_number(cJSON *root, const char *key, int value) {
    cJSON_DeleteItemFromObjectCaseSensitive(root, key);
    cJSON_AddNumberToObject(root, key, value);
}

static bool ota_module_includes_gateway(cJSON *root) {
    cJSON *jmodule = cJSON_GetObjectItem(root, "module");
    if (!cJSON_IsString(jmodule)) return true;
    return strcmp(jmodule->valuestring, "all") == 0 || strcmp(jmodule->valuestring, "gateway") == 0;
}

static bool ota_target_includes_gateway(cJSON *root) {
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    if (!cJSON_IsString(jtarget)) return true;
    return strcmp(jtarget->valuestring, "all") == 0 || strcmp(jtarget->valuestring, "gateway") == 0 || strcmp(jtarget->valuestring, "gateway:0") == 0;
}

static bool ota_firmware_for_role(cJSON *root, const char *role, const char **url, const char **sha) {
    if (!root || !role || !url) return false;
    *url = NULL;
    if (sha) *sha = NULL;

    // First check: direct URL at root level (from website)
    cJSON *jurl = cJSON_GetObjectItem(root, "url");
    if (cJSON_IsString(jurl) && jurl->valuestring[0] != '\0') {
        *url = jurl->valuestring;
        cJSON *jsha = cJSON_GetObjectItem(root, "sha256");
        if (sha && cJSON_IsString(jsha)) *sha = jsha->valuestring;
        return true;
    }

    // Second check: nested firmware.role.url structure
    cJSON *firmware = cJSON_GetObjectItem(root, "firmware");
    cJSON *role_fw = cJSON_IsObject(firmware) ? cJSON_GetObjectItem(firmware, role) : NULL;
    if (!cJSON_IsObject(role_fw)) return false;

    jurl = cJSON_GetObjectItem(role_fw, "url");
    if (!cJSON_IsString(jurl) || jurl->valuestring[0] == '\0') return false;

    *url = jurl->valuestring;
    cJSON *jsha = cJSON_GetObjectItem(role_fw, "sha256");
    if (sha && cJSON_IsString(jsha)) *sha = jsha->valuestring;
    return true;
}

static bool ota_target_matches_node(cJSON *root, const char *role, int node_id) {
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    if (!cJSON_IsString(jtarget) || jtarget->valuestring[0] == '\0') return true;
    if (strcmp(jtarget->valuestring, "all") == 0) return true;

    const char *target = jtarget->valuestring;

    // Jika target hanya nama role (tanpa node_id), cocokkan berdasarkan role saja
    // Contoh: target="lcd" akan cocok dengan semua LCD (master dan guest)
    if (strcmp(target, role) == 0) return true;

    // Exact match dengan node_id: role:node_id
    char expected[32];
    snprintf(expected, sizeof(expected), "%s:%d", role ? role : "", node_id);
    return strcmp(target, expected) == 0;
}

static bool ota_nextion_url(cJSON *root, const char **url, const char **type) {
    if (!root || !url) return false;
    *url = NULL;
    if (type) *type = NULL;

    cJSON *nextion = cJSON_GetObjectItem(root, "nextion");
    if (!cJSON_IsObject(nextion)) return false;

    cJSON *jurl = cJSON_GetObjectItem(nextion, "url");
    if (!cJSON_IsString(jurl) || jurl->valuestring[0] == '\0') return false;
    *url = jurl->valuestring;

    cJSON *jtype = cJSON_GetObjectItem(nextion, "type");
    if (type && cJSON_IsString(jtype)) *type = jtype->valuestring;
    return true;
}

typedef struct {
    cJSON *manifest;
    uint32_t delay_ms;
} gateway_ota_task_arg_t;

// =============================================================================
// Gateway Reboot Handler
// =============================================================================

static void handle_mqtt_gateway_reboot(const char *payload) {
    ESP_LOGW(TAG, "Gateway: Reboot command received", payload ? payload : "(no payload)");

    // Publish status before reboot
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "role", "gateway");
    cJSON_AddNumberToObject(root, "node", 0);
    cJSON_AddStringToObject(root, "status", "rebooting");
    cJSON_AddStringToObject(root, "message", "Gateway reboot dari website");

    char topic[192];
    char suffix[64] = "state/gateway/status";
    mqtt_topic(topic, sizeof(topic), suffix);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);

    // Small delay to let the status publish
    vTaskDelay(pdMS_TO_TICKS(500));

    // Reboot
    ESP_LOGW(TAG, "Gateway: Rebooting now...");
    esp_restart();
}

// =============================================================================
// Gateway Mapping Inject Handler
// =============================================================================

static void handle_mqtt_mapping_inject(const char *payload) {
    ESP_LOGW(TAG, "Gateway: Mapping inject command received");

    if (!payload) {
        ESP_LOGE(TAG, "Gateway: Mapping inject - payload is NULL");
        return;
    }

    int payload_len = strlen(payload);
    ESP_LOGW(TAG, "Gateway: Mapping inject payload len=%d", payload_len);

    // Log first and last 100 chars
    if (payload_len > 200) {
        ESP_LOGW(TAG, "Gateway: Payload start: %.100s", payload);
        ESP_LOGW(TAG, "Gateway: Payload end: ...%s", payload + payload_len - 100);
    } else {
        ESP_LOGW(TAG, "Gateway: Payload: %s", payload);
    }

    // Check if payload is an object with "mappings" array or a direct array
    cJSON *root = cJSON_Parse(payload);
    if (!root) {
        ESP_LOGE(TAG, "Gateway: Mapping inject - failed to parse JSON");
        // Try to find the error
        const char *err_ptr = cJSON_GetErrorPtr();
        if (err_ptr) {
            ESP_LOGE(TAG, "Gateway: JSON parse error near: %.50s", err_ptr);
        }
        return;
    }

    // If it's an object with "mappings" key, extract the array
    cJSON *mappings_array = root;
    if (cJSON_IsObject(root)) {
        cJSON *mappings = cJSON_GetObjectItem(root, "mappings");
        if (cJSON_IsArray(mappings)) {
            mappings_array = mappings;
            ESP_LOGW(TAG, "Gateway: Mapping inject - extracted mappings from object");
        } else {
            ESP_LOGE(TAG, "Gateway: Mapping inject - no 'mappings' array in payload");
            cJSON_Delete(root);
            return;
        }
    }

    if (!cJSON_IsArray(mappings_array)) {
        ESP_LOGE(TAG, "Gateway: Mapping inject - payload must be JSON array");
        cJSON_Delete(root);
        return;
    }

    int count = cJSON_GetArraySize(mappings_array);
    ESP_LOGW(TAG, "Gateway: Injecting %d mapping entries...", count);

    int success = 0;
    int fail = 0;

    // Also set up routes for group control
    lamp_route_t *routes = gw_lamp_routes();
    gw_routes_lock();

    cJSON *mapping = NULL;
    cJSON_ArrayForEach(mapping, mappings_array) {
        cJSON *jrole = cJSON_GetObjectItem(mapping, "role");
        cJSON *jnode = cJSON_GetObjectItem(mapping, "node_id");
        cJSON *jpin = cJSON_GetObjectItem(mapping, "pin");
        cJSON *jlamp = cJSON_GetObjectItem(mapping, "lamp_alias");
        cJSON *jlamp_id = cJSON_GetObjectItem(mapping, "lamp_id");
        cJSON *jgroup_id = cJSON_GetObjectItem(mapping, "group_id");

        if (!cJSON_IsString(jrole) || !cJSON_IsNumber(jnode) || !cJSON_IsNumber(jpin)) {
            fail++;
            continue;
        }

        const char *role = jrole->valuestring;
        int node_id = jnode->valueint;
        int pin = jpin->valueint;
        int lamp_id = cJSON_IsNumber(jlamp_id) ? jlamp_id->valueint : -1;
        int group_id = cJSON_IsNumber(jgroup_id) ? jgroup_id->valueint : 0;
        const char *lamp_alias = jlamp && cJSON_IsString(jlamp) ? jlamp->valuestring : "";

        // Set up route for group control
        if (lamp_id >= 0 && lamp_id < MAX_LAMPS && lamp_catalog_is_active(lamp_id)) {
            memset(&routes[lamp_id], 0, sizeof(lamp_route_t));
            routes[lamp_id].assigned = true;
            strncpy(routes[lamp_id].role, role, sizeof(routes[lamp_id].role) - 1);
            routes[lamp_id].node_id = node_id;
            routes[lamp_id].pin = pin;
            routes[lamp_id].group_id = group_id;
            ESP_LOGW(TAG, "Gateway: Route set lamp_id=%d -> %s:%d:%d (group=%d)", lamp_id, role, node_id, pin, group_id);
        }

        // Find the node
        int idx = gw_find_node_by_role_id(role, node_id);
        if (idx < 0) {
            ESP_LOGW(TAG, "Gateway: Node %s:%d not found, skipping", role, node_id);
            fail++;
            continue;
        }

        node_entry_t *n = gw_node_at(idx);
        if (!n) {
            fail++;
            continue;
        }

        // Send mapping command to node
        cJSON *cmd = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd, "type", "cmd");
        cJSON_AddStringToObject(cmd, "from", "gw");
        cJSON_AddStringToObject(cmd, "to", role);
        cJSON_AddNumberToObject(cmd, "id", node_id);
        cJSON_AddStringToObject(cmd, "cmd", "set");
        cJSON_AddNumberToObject(cmd, "p", pin);
        cJSON_AddNumberToObject(cmd, "v", -1);  // Query current state
        if (lamp_alias[0]) {
            cJSON_AddStringToObject(cmd, "lamp", lamp_alias);
        }

        bool sent = gw_protocol_send_json_with_ack(n->mac, cmd);
        cJSON_Delete(cmd);

        if (sent) {
            success++;
            ESP_LOGW(TAG, "Gateway: Sent mapping %s:%d:%d -> %s", role, node_id, pin, lamp_alias);
        } else {
            fail++;
            ESP_LOGW(TAG, "Gateway: Failed to send mapping %s:%d:%d", role, node_id, pin);
        }

        vTaskDelay(pdMS_TO_TICKS(50));  // Small delay between sends
    }

    // Save routes to NVS
    gw_routes_save_to_store();
    gw_routes_unlock();

    cJSON_Delete(root);
    ESP_LOGW(TAG, "Gateway: Mapping inject complete - success=%d, fail=%d", success, fail);
}

static void handle_mqtt_ota_start(const char *payload) {
    int plen = payload ? strlen(payload) : 0;
    ESP_LOGW(TAG, "OTA: handle_mqtt_ota_start called, payload_len=%d", plen);
    if (payload) {
        ESP_LOGW(TAG, "OTA: payload=%.*s", plen > 200 ? 200 : plen, payload);
    }

    // Check if OTA is already running (using OTA module's internal flag)
    if (digitels_ota_is_running()) {
        ESP_LOGW(TAG, "OTA: rejected - another OTA already in progress");
        gw_mqtt_publish_ota_status("gateway", 0, "busy", "OTA sedang berjalan - tunggu selesai");
        return;
    }

    // Clear previous cmd_id
    s_ota_cmd_id[0] = '\0';

    cJSON *root = cJSON_Parse(payload);
    if (!root || !cJSON_IsObject(root)) {
        gw_mqtt_publish_ota_status("gateway", 0, "rejected", "Manifest OTA bukan JSON object");
        if (root) cJSON_Delete(root);
        return;
    }

    // Extract cmd_id from payload if present
    cJSON *jcmdid = cJSON_GetObjectItem(root, "cmd_id");
    if (cJSON_IsString(jcmdid) && jcmdid->valuestring) {
        strncpy(s_ota_cmd_id, jcmdid->valuestring, sizeof(s_ota_cmd_id) - 1);
        s_ota_cmd_id[sizeof(s_ota_cmd_id) - 1] = '\0';
        ESP_LOGW(TAG, "OTA: cmd_id=%s", s_ota_cmd_id);
    }

    // Extract target to validate
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    const char *target = cJSON_IsString(jtarget) ? jtarget->valuestring : NULL;

    // Extract firmware info for logging
    cJSON *jrole = cJSON_GetObjectItem(root, "role");
    cJSON *jversion = cJSON_GetObjectItem(root, "version");
    const char *role = cJSON_IsString(jrole) ? jrole->valuestring : "unknown";
    const char *version = cJSON_IsString(jversion) ? jversion->valuestring : "?";

    // Publish "received" status immediately to confirm command was received
    char recv_msg[128];
    snprintf(recv_msg, sizeof(recv_msg), "Cmd OTA diterima [%s v%s], target=%s", role, version, target ? target : "gateway");
    gw_mqtt_publish_ota_status("gateway", 0, "received", recv_msg);

    ESP_LOGW(TAG, "OTA: Received command - role=%s, version=%s, target=%s, cmd_id=%s",
              role, version, target ? target : "gateway", s_ota_cmd_id);

    // Debug: log target and module
    cJSON *jmodule = cJSON_GetObjectItem(root, "module");
    const char *module_str = jmodule ? jmodule->valuestring : "(null)";
    ESP_LOGD(TAG, "OTA: target=%s module=%s", target ? target : "gateway", module_str);

    int sent = 0;
    const char *module = cJSON_IsString(jmodule) ? jmodule->valuestring : "all";

    ESP_LOGW(TAG, "OTA: Processing module=%s target=%s", module, target ? target : "gateway");

    // ============================================================
    // Handle Nextion OTA - Simple direct targeting
    // ============================================================
    if (strcmp(module, "nextion") == 0) {
        const char *url = NULL;
        const char *type = NULL;
        if (!ota_nextion_url(root, &url, &type)) {
            ESP_LOGW(TAG, "OTA: Nextion URL not found in manifest");
            gw_mqtt_publish_ota_status("gateway", 0, "failed", "Nextion URL tidak ditemukan");
            cJSON_Delete(root);
            return;
        }
        ESP_LOGW(TAG, "OTA: Nextion url=%s type=%s", url, type ? type : "?");

        // target="gateway" -> integrated gateway LCD (handled internally, not via ESP-NOW)
        // target="lcd" or "all" -> LCD pure devices via ESP-NOW
        if (DIGITELS_HAS_STANDALONE_LCD &&
            target && (strcmp(target, "lcd") == 0 || strcmp(target, "all") == 0)) {
            // Send to all LCD pure nodes (node_id > 0, role = lcd)
            for (int i = 0; i < gw_node_count(); i++) {
                node_entry_t *n = gw_node_at(i);
                if (!n || !n->active) continue;
                if (strcmp(n->role, "lcd") != 0) continue;
                if (n->node_id <= 0) continue;  // Skip integrated gateway LCD (node_id=0)

                cJSON *cmd = cJSON_CreateObject();
                if (!cmd) continue;
                json_put_string(cmd, "type", "cmd");
                json_put_string(cmd, "from", "gw");
                json_put_string(cmd, "to", n->role);
                json_put_number(cmd, "id", n->node_id);
                json_put_string(cmd, "cmd", "nextion_ota");
                json_put_string(cmd, "url", url);
                if (type) json_put_string(cmd, "nextion_type", type);

                ESP_LOGW(TAG, "OTA: Sending nextion to LCD node=%d", n->node_id);
                if (gw_protocol_send_json_with_ack(n->mac, cmd)) sent++;
                cJSON_Delete(cmd);
            }
        }

        if (target && strcmp(target, "gateway") == 0) {
            // For integrated gateway LCD, call lcd_logic directly
            ESP_LOGW(TAG, "OTA: Nextion gateway target - triggering integrated LCD");
            lcd_logic_trigger_nextion_ota(url, type);
            sent++;
        }

        char status_msg[64];
        snprintf(status_msg, sizeof(status_msg), "Nextion OTA dikirim ke %d LCD", sent);
        gw_mqtt_publish_ota_status("gateway", 0, sent > 0 ? "nextion_sent" : "no_lcd", status_msg);
        ESP_LOGW(TAG, "OTA: Nextion sent=%d", sent);
        cJSON_Delete(root);
        return;
    }

    // ============================================================
    // Handle Firmware OTA (gateway, relay, dimmer, lcd)
    // ============================================================

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        if (!DIGITELS_HAS_STANDALONE_LCD && strcmp(n->role, "lcd") == 0) continue;

        if (!ota_target_matches_node(root, n->role, n->node_id)) continue;
        if (strcmp(module, "all") != 0 && strcmp(module, n->role) != 0) continue;

        const char *url = NULL;
        const char *sha = NULL;
        if (!ota_firmware_for_role(root, n->role, &url, &sha)) continue;

        ESP_LOGW(TAG, "OTA: Forwarding firmware to %s:%d", n->role, n->node_id);

        cJSON *cmd = cJSON_CreateObject();
        if (!cmd) continue;
        json_put_string(cmd, "type", "cmd");
        json_put_string(cmd, "from", "gw");
        json_put_string(cmd, "to", n->role);
        json_put_number(cmd, "id", n->node_id);
        json_put_string(cmd, "cmd", "ota_start");
        json_put_string(cmd, "target", "all");
        json_put_string(cmd, "module", n->role);
        json_put_string(cmd, "url", url);
        if (sha) json_put_string(cmd, "sha256", sha);
        cJSON *jversion = cJSON_GetObjectItem(root, "version");
        if (cJSON_IsString(jversion)) json_put_string(cmd, "version", jversion->valuestring);
        json_put_number(cmd, "reboot_ms", 1200 + (i * 250));

        if (gw_protocol_send_json_with_ack(n->mac, cmd)) sent++;
        cJSON_Delete(cmd);
    }

    gw_mqtt_publish_ota_status("gateway", 0, "nodes_notified", sent > 0 ? "Manifest OTA dikirim ke node aktif" : "Tidak ada node target aktif");

    ESP_LOGW(TAG, "OTA: nodes_notified sent=%d", sent);
    ESP_LOGW(TAG, "OTA: checking gateway OTA conditions...");
    ESP_LOGW(TAG, "OTA: ota_module_includes_gateway=%d", ota_module_includes_gateway(root));
    ESP_LOGW(TAG, "OTA: ota_target_includes_gateway=%d", ota_target_includes_gateway(root));

    if (ota_module_includes_gateway(root) && ota_target_includes_gateway(root)) {
        ESP_LOGW(TAG, "OTA: Creating gateway OTA task...");
        gateway_ota_task_arg_t *task_arg = calloc(1, sizeof(*task_arg));
        if (!task_arg) {
            gw_mqtt_publish_ota_status("gateway", 0, "failed", "Memori task OTA gateway tidak cukup");
            cJSON_Delete(root);
            return;
        }
        task_arg->manifest = root;
        task_arg->delay_ms = 100 + (sent * 50);  // Minimal delay, just for task scheduling
        ESP_LOGW(TAG, "OTA: delay_ms=%lu", (unsigned long)task_arg->delay_ms);

        // Create task with sufficient stack and run directly (no delayed task)
        // Just call OTA directly - the ota_task handles everything
        ESP_LOGW(TAG, "OTA: Calling digitels_ota_start_from_json directly...");
        bool started = digitels_ota_start_from_json(root);
        if (!started) {
            gw_mqtt_publish_ota_status("gateway", 0, "failed", "OTA start gagal");
            cJSON_Delete(root);
            free(task_arg);
        } else {
            ESP_LOGW(TAG, "OTA: digitels_ota_start_from_json returned success");
            // Don't delete root - OTA task will do it
            free(task_arg);
        }
        return;
    }

    ESP_LOGW(TAG, "OTA: Gateway OTA skipped - conditions not met");
    cJSON_Delete(root);
}

static void handle_mqtt_room_name(const char *payload) {
    if (!payload) return;

    char old_base[96];
    mqtt_base_topic(old_base, sizeof(old_base));

    char room_name[64];
    room_name[0] = '\0';
    char new_base_topic[128];
    new_base_topic[0] = '\0';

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

            // Extract base_topic if provided (format: wrart/1205 or wrart/3308)
            cJSON *jbase = cJSON_GetObjectItem(root, "base_topic");
            if (cJSON_IsString(jbase) && jbase->valuestring && jbase->valuestring[0] != '\0') {
                strncpy(new_base_topic, jbase->valuestring, sizeof(new_base_topic) - 1);
                new_base_topic[sizeof(new_base_topic) - 1] = '\0';
            }
        }
        cJSON_Delete(root);
    }

    if (room_name[0] == '\0') {
        strncpy(room_name, payload, sizeof(room_name) - 1);
        room_name[sizeof(room_name) - 1] = '\0';
    }

    gw_store_save_room_name(room_name);

    // Save base_topic if provided, otherwise clear so it regenerates from room_name
    if (new_base_topic[0] != '\0') {
        gw_store_save_base_topic(new_base_topic);
        ESP_LOGD(TAG, "Room name updated to: %s, base_topic: %s", room_name, new_base_topic);
    } else {
        gw_store_clear_base_topic();
        ESP_LOGD(TAG, "Room name updated to: %s", room_name);
    }

    mqtt_subscribe_room_topics();
    mqtt_publish_room_name_state(room_name);
    if (strcmp(old_base, MQTT_LEGACY_BASE_TOPIC) == 0) {
        mqtt_publish_room_name_state_on_base(old_base, room_name);
    }
    broadcast_room_name(room_name);
}

static void handle_mqtt_map_lamp(int lamp_id, const char *action, const char *payload) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS || !lamp_catalog_is_active(lamp_id)) return;
    lamp_route_t *routes = gw_lamp_routes();

    if (strcmp(action, "set") == 0) {
        cJSON *d = cJSON_Parse(payload);
        if (!d) return;

        gw_routes_lock();
        memset(&routes[lamp_id], 0, sizeof(lamp_route_t));
        routes[lamp_id].assigned = true;

        cJSON *jrole = cJSON_GetObjectItem(d, "role");
        cJSON *jnode = cJSON_GetObjectItem(d, "node");
        cJSON *jpin  = cJSON_GetObjectItem(d, "pin");
        cJSON *jgrp  = cJSON_GetObjectItem(d, "group");

        if (cJSON_IsString(jrole)) strncpy(routes[lamp_id].role, jrole->valuestring, sizeof(routes[lamp_id].role) - 1);
        if (cJSON_IsNumber(jnode)) routes[lamp_id].node_id = jnode->valueint;
        if (cJSON_IsNumber(jpin))  routes[lamp_id].pin = jpin->valueint;
        routes[lamp_id].group_id = cJSON_IsNumber(jgrp) ? jgrp->valueint : lamp_catalog_group(lamp_id);

        char route_role[sizeof(routes[lamp_id].role)] = "";
        int route_node_id = routes[lamp_id].node_id;
        int route_pin = routes[lamp_id].pin;
        strncpy(route_role, routes[lamp_id].role, sizeof(route_role) - 1);
        gw_routes_save_to_store();
        gw_routes_unlock();

        ESP_LOGD(TAG, "Lampu Virtual %d di-mapping ke %s Node %d Pin %d", lamp_id, route_role, route_node_id, route_pin);
        request_node_status_from_mqtt_map(route_role, route_node_id);
        cJSON_Delete(d);
        gw_protocol_broadcast_lamp_map(lamp_id);
        gw_mqtt_publish_lamp_map_state(lamp_id);
    } else if (strcmp(action, "clear") == 0) {
        gw_routes_lock();
        memset(&routes[lamp_id], 0, sizeof(lamp_route_t));
        ESP_LOGD(TAG, "Mapping Lampu Virtual %d dihapus", lamp_id);
        gw_routes_save_to_store();
        gw_routes_unlock();
        gw_protocol_broadcast_lamp_map(lamp_id);
        gw_mqtt_publish_lamp_map_state(lamp_id);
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

        gw_routes_lock();
        memset(&rf[index], 0, sizeof(rf_route_t));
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
        gw_routes_unlock();
        gw_mqtt_publish_rf_map_state(index);
    } else if (strcmp(action, "clear") == 0) {
        gw_routes_lock();
        memset(&rf[index], 0, sizeof(rf_route_t));
        gw_routes_save_to_store();
        gw_routes_unlock();
        gw_mqtt_publish_rf_map_state(index);
    } else if (strcmp(action, "get") == 0) {
        gw_mqtt_publish_rf_map_state(index);
    }
}

static const char *mqtt_cmd_suffix_for_base(const char *topic, const char *base) {
    if (!topic || !base) return NULL;

    char prefix[128];
    snprintf(prefix, sizeof(prefix), "%s/%s/", base, MQTT_CMD_TOPIC);

    size_t len = strlen(prefix);
    if (strncmp(topic, prefix, len) == 0) {
        return topic + len;
    }
    return NULL;
}

static void process_mqtt_command(const char *topic, const char *payload) {
    char room_base[160];
    mqtt_base_topic(room_base, sizeof(room_base));
    bool using_default_topic = strcmp(room_base, MQTT_LEGACY_BASE_TOPIC) == 0;

    ESP_LOGW(TAG, "MQTT RX topic=%s base=%s", topic, room_base);

    // Log payload info for debugging
    int payload_len = payload ? strlen(payload) : 0;
    ESP_LOGW(TAG, "MQTT RX payload len=%d: %.150s...", payload_len, payload ? payload : "(null)");

    const char *suffix = mqtt_cmd_suffix_for_base(topic, room_base);
    if (!suffix && using_default_topic) {
        suffix = mqtt_cmd_suffix_for_base(topic, MQTT_LEGACY_BASE_TOPIC);
    }

    if (!suffix && using_default_topic) {
        if (strcmp(topic, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/start") == 0) {
            gw_protocol_set_pairing(true);
        }
        if (strcmp(topic, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/stop") == 0) {
            gw_protocol_set_pairing(false);
        }
        if (strcmp(topic, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room") == 0 ||
            strcmp(topic, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room/set_room_name") == 0 ||
            strcmp(topic, MQTT_LEGACY_GATEWAY_TOPIC "/gw/set_room_name") == 0) {
            handle_mqtt_room_name(payload);
        }
        return;
    }

    if (!suffix) {
        ESP_LOGW(TAG, "MQTT topic diabaikan karena bukan namespace room aktif: %s", topic);
        return;
    }

    char cmd_id[64];
    bool has_cmd_id = mqtt_payload_cmd_id(payload, cmd_id, sizeof(cmd_id));
    if (has_cmd_id) {
        mqtt_publish_command_ack(cmd_id, "received", true, "gateway menerima command");
    }

    if (strcmp(suffix, "gateway/pair/start") == 0) {
        gw_protocol_set_pairing(true);
        return;
    }

    if (strcmp(suffix, "gateway/pair/stop") == 0) {
        gw_protocol_set_pairing(false);
        return;
    }

    if (strcmp(suffix, "gateway/lamp_catalog/get") == 0 ||
        strcmp(suffix, "lamp/catalog/get") == 0) {
        gw_mqtt_publish_lamp_catalog();
        return;
    }

    if (strncmp(suffix, "lamp/", 5) == 0) {
        int lamp_id = parse_lamp_token_from_suffix(suffix + 5);
        if (strstr(suffix, "/set")) {
            int value = parse_value_from_payload(payload);
            bool ok = lamp_catalog_is_active(lamp_id) && gw_control_lamp_virtual(lamp_id, value);
            mqtt_publish_command_ack(cmd_id, "executed", ok, ok ? "lamp command terkirim" : "lamp command gagal");
        }
        return;
    }

    if (strncmp(suffix, "group/", 6) == 0) {
        int group_id = atoi(suffix + 6);
        if (strstr(suffix, "/set")) {
            int value = parse_value_from_payload(payload);
            bool ok = gw_control_group(group_id, value);
            mqtt_publish_command_ack(cmd_id, "executed", ok, ok ? "group command terkirim" : "group command gagal");
        }
        return;
    }

    // Handle request for all lamp mappings at once - MUST be before "map/lamp/" check
    // because strncmp would incorrectly match "map/lamp/all" as a lamp ID
    if (strcmp(suffix, "map/lamp/all/get") == 0 ||
        strcmp(suffix, "map/lamp/all") == 0) {
        gw_mqtt_publish_all_lamp_map_state();
        mqtt_publish_command_ack(cmd_id, "executed", true, "semua mapping lamp dikirim");
        ESP_LOGI(TAG, "Published all lamp mappings (count=%d)", lamp_catalog_count());
        return;
    }

    if (strncmp(suffix, "map/lamp/", 9) == 0) {
        int lamp_id = parse_lamp_token_from_suffix(suffix + 9);
        const char *act = strstr(suffix + 9, "/");
        if (act) handle_mqtt_map_lamp(lamp_id, act + 1, payload);
        mqtt_publish_command_ack(cmd_id, "executed",
                                 lamp_id >= 0 && lamp_id < MAX_LAMPS && lamp_catalog_is_active(lamp_id),
                                 "mapping lamp diproses");
        return;
    }

    if (strncmp(suffix, "map/rf/", 7) == 0) {
        int idx = atoi(suffix + 7);
        const char *act = strstr(suffix + 7, "/");
        if (act) handle_mqtt_map_rf(idx, act + 1, payload);
        mqtt_publish_command_ack(cmd_id, "executed", idx >= 0 && idx < MAX_RF_ROUTES, "mapping RF diproses");
        return;
    }

    if (strcmp(suffix, "gateway/room") == 0 ||
        strcmp(suffix, "gateway/room/set_room_name") == 0 ||
        strcmp(suffix, "gateway/set_room_name") == 0) {
        handle_mqtt_room_name(payload);
        mqtt_publish_command_ack(cmd_id, "executed", true, "room name diproses");
        return;
    }

    if (strcmp(suffix, "gateway/aes/rotate") == 0 ||
        strcmp(suffix, "gateway/aes/set") == 0 ||
        strcmp(suffix, "gateway/rotate_aes") == 0) {
        handle_mqtt_rotate_aes(payload);
        mqtt_publish_command_ack(cmd_id, "executed", true, "rotasi AES diproses");
        return;
    }

    if (strcmp(suffix, "ota/start") == 0 ||
        strcmp(suffix, "gateway/ota/start") == 0) {
        handle_mqtt_ota_start(payload);
        mqtt_publish_command_ack(cmd_id, "executed", true, "OTA diproses");
        return;
    }

    // Gateway reboot command - will reboot the gateway
    if (strcmp(suffix, "gateway/reboot") == 0 ||
        strcmp(suffix, "cmd/gateway/reboot") == 0) {
        ESP_LOGW(TAG, "Gateway: Received reboot command from MQTT");
        handle_mqtt_gateway_reboot(payload);
        // Note: after this, gateway will reboot so no ACK response needed
        return;
    }

    // Gateway mapping inject command - restore mapping from database
    if (strcmp(suffix, "gateway/mapping/inject") == 0 ||
        strcmp(suffix, "cmd/gateway/mapping/inject") == 0) {
        ESP_LOGW(TAG, "Gateway: Mapping inject command detected, suffix=%s", suffix);
        handle_mqtt_mapping_inject(payload);
        mqtt_publish_command_ack(cmd_id, "executed", true, "mapping inject diproses");
        return;
    }

    ESP_LOGW(TAG, "Gateway: Unknown command suffix: %s", suffix);

    // Format: wrart/<room_slug>/cmd/node/<role>/<id>/<command>[/<param>]
    // Legacy TUS/cmd/node/... masih diterima untuk transisi.
    if (strncmp(suffix, "node/", 5) == 0) {
        char role[16] = {0};
        int node_id = 0;
        char cmd[32] = {0};
        int param = -1;
        int parsed = sscanf(suffix + 5, "%15[^/]/%d/%31[^/]/%d", role, &node_id, cmd, &param);
        
        if (parsed >= 3) {
            int idx = gw_find_node_by_role_id(role, node_id);
            bool ok = false;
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
                    
                    ok = gw_protocol_send_json_with_ack(n->mac, cmd_out);
                    cJSON_Delete(cmd_out);
                }
            }
            mqtt_publish_command_ack(cmd_id, "executed", ok, ok ? "node command dikirim" : "node tidak ditemukan");
        }
        return;
    }
}

static void mqtt_subscribe_room_topics(void) {
    if (!s_mqtt) {
        ESP_LOGW(TAG, "mqtt_subscribe_room_topics: s_mqtt is NULL!");
        return;
    }

    char room_base[160];
    char sub_topic[192];
    mqtt_base_topic(room_base, sizeof(room_base));

    ESP_LOGW(TAG, "mqtt_subscribe_room_topics: room_base=%s", room_base);

    // Subscribe room command topic (wrart/cmd/# or wrart/<room>/cmd/#)
    snprintf(sub_topic, sizeof(sub_topic), "%s/%s/#", room_base, MQTT_CMD_TOPIC);
    int sub_id = esp_mqtt_client_subscribe(s_mqtt, sub_topic, 0);
    ESP_LOGW(TAG, "Subscribe [%d]: %s (QoS=0)", sub_id, sub_topic);

    // Subscribe additional legacy topics for default base
    if (strcmp(room_base, MQTT_LEGACY_BASE_TOPIC) == 0) {
        ESP_LOGW(TAG, "Subscribing legacy topics (room_base == MQTT_LEGACY_BASE_TOPIC)");
        sub_id = esp_mqtt_client_subscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/start", 0);
        ESP_LOGW(TAG, "Subscribe [%d]: %s", sub_id, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/start");
        sub_id = esp_mqtt_client_subscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/stop", 0);
        ESP_LOGW(TAG, "Subscribe [%d]: %s", sub_id, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/stop");
        sub_id = esp_mqtt_client_subscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room", 0);
        ESP_LOGW(TAG, "Subscribe [%d]: %s", sub_id, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room");
        sub_id = esp_mqtt_client_subscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room/set_room_name", 0);
        ESP_LOGW(TAG, "Subscribe [%d]: %s", sub_id, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room/set_room_name");
        sub_id = esp_mqtt_client_subscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/gw/set_room_name", 0);
        ESP_LOGW(TAG, "Subscribe [%d]: %s", sub_id, MQTT_LEGACY_GATEWAY_TOPIC "/gw/set_room_name");
        ESP_LOGW(TAG, "Subscribed legacy topics for WRART base");
    } else {
        ESP_LOGW(TAG, "Unsubscribing legacy topics, using custom base: %s", room_base);
        // If configured with custom base_topic, unsubscribe legacy topics
        snprintf(sub_topic, sizeof(sub_topic), "%s/%s/#", MQTT_LEGACY_BASE_TOPIC, MQTT_CMD_TOPIC);
        esp_mqtt_client_unsubscribe(s_mqtt, sub_topic);
        esp_mqtt_client_unsubscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/start");
        esp_mqtt_client_unsubscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/pair/stop");
        esp_mqtt_client_unsubscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room");
        esp_mqtt_client_unsubscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/cmd/gateway/room/set_room_name");
        esp_mqtt_client_unsubscribe(s_mqtt, MQTT_LEGACY_GATEWAY_TOPIC "/gw/set_room_name");
    }
}

static void mqtt_event_handler(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data) {
    esp_mqtt_event_handle_t event = event_data;

    // Log semua event MQTT untuk debugging (gunakan ESP_LOGW karena level default = WARN)
    ESP_LOGW(TAG, "MQTT event: %d", event_id);

    switch ((esp_mqtt_event_id_t)event_id) {
        case MQTT_EVENT_BEFORE_CONNECT:
            ESP_LOGW(TAG, "MQTT connecting...");
            break;

        case MQTT_EVENT_CONNECTED: {
            s_mqtt_connected = true;
            ESP_LOGW(TAG, "MQTT CONNECTED successfully");
            mqtt_subscribe_room_topics();

            // Publish initial state
            char room_name[64];
            gw_store_load_room_name(room_name, sizeof(room_name));
            mqtt_publish_room_name_state(room_name);
            gw_mqtt_publish_lamp_catalog();
            mqtt_publish_gateway_heartbeat();

            // Check if there was an OTA command that completed (cmd_id saved in NVS before reboot)
            const char *saved_cmd_id = digitels_ota_get_last_cmd_id();
            if (saved_cmd_id && saved_cmd_id[0] != '\0') {
                // This is a post-OTA reboot - publish online with cmd_id to indicate completion
                gw_mqtt_publish_ota_online_with_cmd_id(saved_cmd_id);
                // Note: We don't erase cmd_id from NVS - next OTA will overwrite it
                ESP_LOGI(TAG, "Published OTA completion status with cmd_id: %s", saved_cmd_id);
            } else {
                // Normal boot - publish regular online status
                gw_mqtt_publish_ota_status("gateway", 0, "online", "Gateway online");
            }

            if (!s_heartbeat_started) {
                s_heartbeat_started = true;
                ESP_LOGW(TAG, "Starting heartbeat task...");
                xTaskCreate(heartbeat_task, "mqtt_heartbeat", 3072, NULL, 4, NULL);
            }
            break;
        }

        case MQTT_EVENT_DISCONNECTED:
            s_mqtt_connected = false;
            s_mqtt_started = false;  // Mark as not started so start() can be called again
            s_last_mqtt_disconnect_time = (uint32_t)(xTaskGetTickCount() * portTICK_PERIOD_MS);
            ESP_LOGW(TAG, "MQTT disconnected");

            // If OTA download is in progress, DON'T request reconnect
            // The OTA process needs stable WiFi and will handle MQTT restart itself
            // Only request reconnect if download is complete (cleanup phase) or no OTA at all
            if (digitels_ota_is_running() && !digitels_ota_is_download_complete()) {
                ESP_LOGW(TAG, "OTA download in progress, skipping MQTT reconnect to preserve WiFi stability");
                s_mqtt_reconnect_requested = false;
                break;
            }

            // Request MQTT reconnect via task (non-blocking)
            ESP_LOGW(TAG, "Requesting MQTT reconnect...");
            s_mqtt_reconnect_requested = true;
            if (s_mqtt_reconnect_task != NULL) {
                xTaskNotifyGive(s_mqtt_reconnect_task);
            }
            break;

        case MQTT_EVENT_ERROR:
            s_mqtt_connected = false;
            ESP_LOGE(TAG, "MQTT error");
            break;

        case MQTT_EVENT_SUBSCRIBED:
            ESP_LOGW(TAG, "MQTT subscribed, msg_id=%d", event->msg_id);
            break;

        case MQTT_EVENT_UNSUBSCRIBED:
            ESP_LOGW(TAG, "MQTT unsubscribed, msg_id=%d", event->msg_id);
            break;

        case MQTT_EVENT_PUBLISHED:
            ESP_LOGW(TAG, "MQTT published, msg_id=%d", event->msg_id);
            break;

        case MQTT_EVENT_DATA: {
            // Use static buffers for fragmented message handling (6KB for mapping payloads)
            static char s_topic[256] = {0};
            static char s_payload[6144] = {0};  // 6KB buffer
            static int s_payload_offset = 0;
            static int s_total_len = 0;
            static bool s_fragmented = false;

            // Check for fragmentation - total_data_len indicates total message size
            if (event->total_data_len > 0 && event->total_data_len != s_total_len) {
                // New message starting
                memset(s_topic, 0, sizeof(s_topic));
                memset(s_payload, 0, sizeof(s_payload));
                s_payload_offset = 0;
                s_total_len = event->total_data_len;
                s_fragmented = (event->data_len < s_total_len);

                // Copy topic
                int t_len = event->topic_len < sizeof(s_topic) - 1 ? event->topic_len : sizeof(s_topic) - 1;
                memcpy(s_topic, event->topic, t_len);
            }

            // Append data to payload
            if (s_payload_offset < sizeof(s_payload) - 1) {
                int p_len = event->data_len < (sizeof(s_payload) - s_payload_offset - 1) ?
                             event->data_len : (sizeof(s_payload) - s_payload_offset - 1);
                memcpy(s_payload + s_payload_offset, event->data, p_len);
                s_payload_offset += p_len;
                // Ensure null terminator for string parsing
                s_payload[s_payload_offset] = '\0';
            } else {
                ESP_LOGW(TAG, "WARNING: Payload buffer overflow! offset=%d, data_len=%d", s_payload_offset, event->data_len);
            }

            ESP_LOGW(TAG, "MQTT DATA: topic=%s (offset=%d, data_len=%d, total=%d, fragmented=%s)",
                     s_topic, s_payload_offset, event->data_len, event->total_data_len, s_fragmented ? "yes" : "no");

            // Only process when we have the complete message
            if (s_payload_offset >= s_total_len && s_total_len > 0) {
                ESP_LOGW(TAG, "MQTT DATA complete: processing %d bytes", s_payload_offset);
                process_mqtt_command(s_topic, s_payload);
                // Reset for next message
                memset(s_topic, 0, sizeof(s_topic));
                memset(s_payload, 0, sizeof(s_payload));
                s_payload_offset = 0;
                s_total_len = 0;
                s_fragmented = false;
            }
            break;
        }

        default:
            ESP_LOGW(TAG, "MQTT unhandled event: %d", event_id);
            break;
    }
}

void gw_mqtt_init(void) {
    if (!build_mqtt_uri(s_mqtt_uri, sizeof(s_mqtt_uri))) {
        ESP_LOGE(TAG, "Failed to build MQTT URI from configured server IP");
        return;
    }
    ESP_LOGI(TAG, "MQTT broker host: %s", digitels_config_current()->server_ip);
    esp_mqtt_client_config_t cfg = {
        .broker.address.uri = s_mqtt_uri,
        // Enable auto-reconnect features
        .session = {
            .keepalive = 30,
            .disable_clean_session = false,
        },
        .network = {
            .timeout_ms = 10000,
            .refresh_connection_after_ms = 60000,
        },
        // Buffer size for gateway (6KB for mapping payloads)
        .buffer = {
            .size = 6144,
            .out_size = 6144,
        },
    };

    s_mqtt = esp_mqtt_client_init(&cfg);
    esp_mqtt_client_register_event(s_mqtt, ESP_EVENT_ANY_ID, mqtt_event_handler, NULL);

    ESP_LOGW(TAG, "MQTT client initialized");

    digitels_ota_context_t ota_ctx = {
        .role = DIGITELS_DEVICE_GATEWAY,
        .role_name = "gateway",
        .node_id = 0,
        .status_cb = gateway_ota_status_cb,
    };
    digitels_ota_gateway_init(&ota_ctx);

    // Create MQTT reconnect task for robust reconnection handling
    xTaskCreate(mqtt_reconnect_task, "mqtt_reconnect", 4096, NULL, 2, &s_mqtt_reconnect_task);
}

// MQTT reconnect task - handles automatic reconnection with exponential backoff
static void mqtt_reconnect_task(void *arg) {
    (void)arg;
    uint8_t attempts = 0;

    while (1) {
        // Wait for reconnect request
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);

        if (!s_mqtt_reconnect_requested) continue;

        // Reset attempts if last disconnect was long ago (> 60 seconds)
        uint32_t now = (uint32_t)(xTaskGetTickCount() * portTICK_PERIOD_MS);
        if (s_last_mqtt_disconnect_time > 0 && (now - s_last_mqtt_disconnect_time) > 60000) {
            attempts = 0;
        }
        s_last_mqtt_disconnect_time = now;

        attempts++;
        if (attempts > 10) attempts = 10;  // Cap at max

        // Calculate delay with exponential backoff (1s, 2s, 4s, 8s, ... max 30s)
        uint32_t delay_ms = 1000 << (attempts - 1);
        if (delay_ms > 30000) delay_ms = 30000;

        ESP_LOGI(TAG, "MQTT reconnect attempt %u, waiting %ums", attempts, delay_ms);

        // Small delay before attempting reconnect
        vTaskDelay(pdMS_TO_TICKS(500));

        // Check if MQTT is already connected
        if (s_mqtt_connected) {
            ESP_LOGI(TAG, "MQTT already connected, skipping reconnect");
            s_mqtt_reconnect_requested = false;
            continue;
        }

        // Try to restart MQTT client if it was stopped
        if (s_mqtt && !s_mqtt_started) {
            esp_err_t err = esp_mqtt_client_start(s_mqtt);
            if (err == ESP_OK) {
                s_mqtt_started = true;
                ESP_LOGI(TAG, "MQTT client restarted successfully");
            } else {
                ESP_LOGW(TAG, "Failed to restart MQTT client: %d", err);
            }
        }

        // Reset request flag
        s_mqtt_reconnect_requested = false;

        // Wait before allowing next reconnect attempt
        vTaskDelay(pdMS_TO_TICKS(delay_ms));

        // Check if still disconnected, request another reconnect if needed
        // IMPORTANT: During active OTA download, do NOT attempt reconnection
        // because we want to keep the WiFi connection stable for the download
        if (!s_mqtt_connected && !s_mqtt_reconnect_requested && s_mqtt_started) {
            if (digitels_ota_is_running() && !digitels_ota_is_download_complete()) {
                ESP_LOGW(TAG, "OTA download in progress, not auto-reconnecting to preserve WiFi stability");
                vTaskDelay(pdMS_TO_TICKS(10000));  // Wait 10 seconds before checking again
                continue;
            }
            s_mqtt_reconnect_requested = true;
            xTaskNotifyGive(s_mqtt_reconnect_task);
        }
    }
}

void gw_mqtt_start(void) {
    if (s_mqtt && !s_mqtt_started) {
        esp_mqtt_client_start(s_mqtt);
        s_mqtt_started = true;
        s_mqtt_start_requested = true;
        ESP_LOGI(TAG, "MQTT client started");
    }
}

void gw_mqtt_stop(void) {
    if (s_mqtt) {
        if (s_mqtt_started) {
            esp_mqtt_client_stop(s_mqtt);
            s_mqtt_started = false;
        }
        s_mqtt_connected = false;
        ESP_LOGI(TAG, "MQTT client stopped");
    }
}

void gw_mqtt_restart(void) {
    ESP_LOGI(TAG, "MQTT restart requested");

    if (!build_mqtt_uri(s_mqtt_uri, sizeof(s_mqtt_uri))) {
        ESP_LOGE(TAG, "Failed to build MQTT URI from configured server IP");
        return;
    }

    // Stop MQTT if running
    if (s_mqtt_started) {
        esp_mqtt_client_stop(s_mqtt);
        vTaskDelay(pdMS_TO_TICKS(200));  // Wait for clean stop
        s_mqtt_started = false;
        s_mqtt_connected = false;
    }

    // Destroy old client and create new one
    if (s_mqtt) {
        esp_mqtt_client_destroy(s_mqtt);
        s_mqtt = NULL;
    }

    // Small delay
    vTaskDelay(pdMS_TO_TICKS(100));

    // Create new MQTT client
    ESP_LOGI(TAG, "Creating new MQTT client for broker host: %s",
             digitels_config_current()->server_ip);

    esp_mqtt_client_config_t mqtt_cfg = {
        .broker.address.uri = s_mqtt_uri,
        // Increase buffer size for large payloads
        .buffer = {
            .size = 8192,
            .out_size = 8192,
        },
    };

    s_mqtt = esp_mqtt_client_init(&mqtt_cfg);
    if (s_mqtt == NULL) {
        ESP_LOGE(TAG, "Failed to create MQTT client");
        return;
    }

    // Register event handler
    esp_mqtt_client_register_event(s_mqtt, ESP_EVENT_ANY_ID, mqtt_event_handler, NULL);

    // Start MQTT
    esp_err_t err = esp_mqtt_client_start(s_mqtt);
    if (err == ESP_OK) {
        s_mqtt_started = true;
        ESP_LOGI(TAG, "MQTT client restarted successfully");
    } else {
        ESP_LOGW(TAG, "Failed to start MQTT client: %s", esp_err_to_name(err));
    }
}

void gw_mqtt_network_down(void) {
    s_mqtt_connected = false;
}

void gw_mqtt_set_room_update_callback(gw_mqtt_room_update_cb_t cb) {
    s_room_update_cb = cb;
}

void gw_mqtt_publish_lamp_state(int lamp_id, int value) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    // Rate limiting: skip if published recently with same value
    int64_t now = esp_timer_get_time() / 1000;  // ms
    if (s_last_lamp_value[lamp_id] == value &&
        (now - s_last_lamp_publish[lamp_id]) < LAMP_RATE_LIMIT_MS) {
        return;  // Skip duplicate publish
    }

    s_last_lamp_publish[lamp_id] = now;
    s_last_lamp_value[lamp_id] = value;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "lamp", lamp_id);
    cJSON_AddStringToObject(root, "name", lamp_catalog_name(lamp_id));
    cJSON_AddStringToObject(root, "alias", lamp_catalog_alias(lamp_id));
    cJSON_AddNumberToObject(root, "value", value);
    cJSON_AddBoolToObject(root, "on", value > 0);

    char topic[192];
    char suffix[48];
    snprintf(suffix, sizeof(suffix), "state/lamp/%d", lamp_id);
    mqtt_topic(topic, sizeof(topic), suffix);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

// Rate limiting for group state publishing
#define GROUP_RATE_LIMIT_MS 200
static int64_t s_last_group_publish[16] = {0};  // Max 16 groups
static int s_last_group_value[16] = {-1};

void gw_mqtt_publish_group_state(int group_id, int value) {
    if (group_id < 0 || group_id >= 16) return;

    // Rate limiting
    int64_t now = esp_timer_get_time() / 1000;
    if (s_last_group_value[group_id] == value &&
        (now - s_last_group_publish[group_id]) < GROUP_RATE_LIMIT_MS) {
        return;
    }

    s_last_group_publish[group_id] = now;
    s_last_group_value[group_id] = value;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "group", group_id);
    cJSON_AddNumberToObject(root, "value", value);
    cJSON_AddBoolToObject(root, "on", value > 0);

    char topic[192];
    char suffix[48];
    snprintf(suffix, sizeof(suffix), "state/group/%d", group_id);
    mqtt_topic(topic, sizeof(topic), suffix);
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_pairing_state(int active) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "active", active ? 1 : 0);

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "state/gateway/pair");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}

void gw_mqtt_publish_rf_event(unsigned long code) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "code", (double)code);

    char topic[192];
    mqtt_topic(topic, sizeof(topic), "event/rf");
    mqtt_publish_json(topic, root);
    cJSON_Delete(root);
}
