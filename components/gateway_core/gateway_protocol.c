#include "gateway_protocol.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_mqtt.h"
#include "gateway_sync.h"
#include "proto.h"
#include "lamp_catalog.h"
#include "app_config.h"
#include "digitels_power.h"
#include "radio_link.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "esp_log.h"
#include "esp_random.h"
#include "cJSON.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <time.h>
#include <stdarg.h>

#define RETRY_TICK_MS        50  // Reduced from 20 to reduce CPU load
#define PAIRING_DURATION_MS  60000UL
#define COMPACT_ROLE_RELAY   1
#define COMPACT_ROLE_DIMMER  2

static const char *TAG = "GW_PROTO";

// Forward declaration for broadcast function
static void broadcast_lamp_state_to_lcds(int lamp_id, int value);

typedef struct {
    uint16_t id;
    uint8_t mac[6];
    char msg[256];
    char summary[96];
    char coalesce_key[64];
    uint32_t last_send_ms;
    uint32_t next_retry_ms;
    uint8_t retry;
    bool urgent;
    bool used;
} pending_cmd_t_local;

typedef struct {
    uint8_t mac[6];
    uint16_t id;
    uint32_t ts_ms;
} recent_msg_t_local;

typedef struct {
    int lamp_id;
    int value;
} status_update_t;

static pending_cmd_t_local s_pending[MAX_PENDING];
static recent_msg_t_local s_recent[RECENT_MSG_HISTORY];
static uint8_t s_recent_idx = 0;
static uint16_t s_msg_counter = 1;

static bool s_pairing_mode = false;
static uint32_t s_pairing_end_ms = 0;
static volatile bool s_pairing_start_requested = false;
static volatile bool s_pairing_stop_requested = false;
static gw_protocol_hmi_log_cb_t s_hmi_log_cb = NULL;
static gw_protocol_lamp_state_cb_t s_lamp_state_cb = NULL;

static void start_pairing_mode(void);
static void stop_pairing_mode(void);
static void log_pairing_summary(const char *reason);
static const char *compact_role_name(int role);

// Broadcast MAC address for channel change notifications
static const uint8_t s_broadcast_mac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

static bool mac_equal(const uint8_t *a, const uint8_t *b) {
    return memcmp(a, b, 6) == 0;
}

void gw_protocol_set_hmi_log_callback(gw_protocol_hmi_log_cb_t cb) {
    s_hmi_log_cb = cb;
}

void gw_protocol_set_lamp_state_callback(gw_protocol_lamp_state_cb_t cb) {
    s_lamp_state_cb = cb;
}

void gw_protocol_hmi_logf(const char *fmt, ...) {
    if (!s_hmi_log_cb || !fmt) return;

    char msg[96];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof(msg), fmt, ap);
    va_end(ap);
    s_hmi_log_cb(msg);
}

static void build_packet_summary(cJSON *root, char *out, size_t out_sz) {
    if (!out || out_sz == 0) return;
    out[0] = '\0';
    if (!root) return;

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    cJSON *jto = cJSON_GetObjectItem(root, "to");
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    cJSON *jid = cJSON_GetObjectItem(root, "id");
    cJSON *jp = cJSON_GetObjectItem(root, "p");
    cJSON *jv = cJSON_GetObjectItem(root, "v");
    cJSON *jt = cJSON_GetObjectItem(root, "t");
    cJSON *jc = cJSON_GetObjectItem(root, "c");
    cJSON *jr = cJSON_GetObjectItem(root, "r");
    cJSON *jn = cJSON_GetObjectItem(root, "n");

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "control") == 0) {
        const char *target = cJSON_IsString(jtarget) ? jtarget->valuestring : "-";
        snprintf(out, out_sz, "control %s:%d v=%d",
                 target, cJSON_IsNumber(jid) ? jid->valueint : -1, cJSON_IsNumber(jv) ? jv->valueint : -1);
        return;
    }

    if (cJSON_IsString(jtype) && cJSON_IsString(jcmd) && strcmp(jtype->valuestring, "cmd") == 0) {
        const char *to = cJSON_IsString(jto) ? jto->valuestring : "-";
        int node = cJSON_IsNumber(jid) ? jid->valueint : -1;
        if (strcmp(jcmd->valuestring, "set") == 0) {
            if (cJSON_IsArray(jp)) {
                snprintf(out, out_sz, "cmd:%s %s:%d pins[] v=%d",
                         jcmd->valuestring, to, node, cJSON_IsNumber(jv) ? jv->valueint : -1);
            } else if (cJSON_IsNumber(jp)) {
                snprintf(out, out_sz, "cmd:%s %s:%d p=%d v=%d",
                         jcmd->valuestring, to, node, jp->valueint, cJSON_IsNumber(jv) ? jv->valueint : -1);
            } else {
                snprintf(out, out_sz, "cmd:%s %s:%d", jcmd->valuestring, to, node);
            }
            return;
        }
        snprintf(out, out_sz, "cmd:%s %s:%d", jcmd->valuestring, to, node);
        return;
    }

    if (cJSON_IsString(jt) && cJSON_IsString(jc) && strcmp(jt->valuestring, "c") == 0 && strcmp(jc->valuestring, "s") == 0) {
        const char *role = cJSON_IsNumber(jr) ? compact_role_name(jr->valueint) : NULL;
        snprintf(out, out_sz, "compact %s:%d p=%s v=%d",
                 role ? role : "?",
                 cJSON_IsNumber(jn) ? jn->valueint : -1,
                 cJSON_IsArray(jp) ? "[]" : (cJSON_IsNumber(jp) ? "1" : "-"),
                 cJSON_IsNumber(jv) ? jv->valueint : -1);
        return;
    }

    if (cJSON_IsString(jtype)) {
        snprintf(out, out_sz, "%s", jtype->valuestring);
        return;
    }

    snprintf(out, out_sz, "packet");
}

static void build_coalesce_key(cJSON *root, char *out, size_t out_sz) {
    if (!out || out_sz == 0) return;
    out[0] = '\0';
    if (!root) return;

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    cJSON *jto = cJSON_GetObjectItem(root, "to");
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    cJSON *jid = cJSON_GetObjectItem(root, "id");
    cJSON *jp = cJSON_GetObjectItem(root, "p");
    cJSON *jt = cJSON_GetObjectItem(root, "t");
    cJSON *jc = cJSON_GetObjectItem(root, "c");
    cJSON *jr = cJSON_GetObjectItem(root, "r");
    cJSON *jn = cJSON_GetObjectItem(root, "n");

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "control") == 0 &&
        cJSON_IsString(jtarget) && cJSON_IsNumber(jid)) {
        snprintf(out, out_sz, "control:%s:%d", jtarget->valuestring, jid->valueint);
        return;
    }

    if (cJSON_IsString(jtype) && cJSON_IsString(jcmd) && strcmp(jtype->valuestring, "cmd") == 0 &&
        strcmp(jcmd->valuestring, "set") == 0 && cJSON_IsString(jto) && cJSON_IsNumber(jid)) {
        if (cJSON_IsNumber(jp)) {
            snprintf(out, out_sz, "cmd:set:%s:%d:%d", jto->valuestring, jid->valueint, jp->valueint);
        } else if (cJSON_IsArray(jp)) {
            snprintf(out, out_sz, "cmd:set:%s:%d:arr", jto->valuestring, jid->valueint);
        }
        return;
    }

    if (cJSON_IsString(jt) && cJSON_IsString(jc) && strcmp(jt->valuestring, "c") == 0 && strcmp(jc->valuestring, "s") == 0 &&
        cJSON_IsNumber(jr) && cJSON_IsNumber(jn)) {
        if (cJSON_IsNumber(jp)) {
            snprintf(out, out_sz, "c:s:%d:%d:%d", jr->valueint, jn->valueint, jp->valueint);
        } else if (cJSON_IsArray(jp)) {
            snprintf(out, out_sz, "c:s:%d:%d:arr", jr->valueint, jn->valueint);
        }
        return;
    }
}

static void log_packet_status(const char *stage, uint16_t id, const uint8_t *mac,
                              bool ok, uint8_t retry, const char *summary) {
    if (ok && retry == 0 &&
        (!stage || strcmp(stage, "sent") == 0 || strcmp(stage, "acked") == 0)) {
        return;
    }

    char mac_text[18] = "-";
    if (mac) {
        snprintf(mac_text, sizeof(mac_text), "%02X:%02X:%02X:%02X:%02X:%02X",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    }
    gw_protocol_hmi_logf("PKT %u %s %s retry=%u %s%s%s",
                         (unsigned)id,
                         stage ? stage : "unknown",
                         ok ? "OK" : "FAIL",
                         (unsigned)retry,
                         mac_text,
                         (summary && summary[0] != '\0') ? " " : "",
                         (summary && summary[0] != '\0') ? summary : "");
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

static bool is_set_command_json(cJSON *root) {
    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "set") == 0) {
        return true;
    }

    cJSON *jt = cJSON_GetObjectItem(root, "t");
    cJSON *jc = cJSON_GetObjectItem(root, "c");
    return cJSON_IsString(jt) && strcmp(jt->valuestring, "c") == 0 &&
           cJSON_IsString(jc) && strcmp(jc->valuestring, "s") == 0;
}

static void remove_pending_by_coalesce_key(const uint8_t *mac, const char *coalesce_key) {
    if (!mac || !coalesce_key || coalesce_key[0] == '\0') return;

    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used &&
            s_pending[i].coalesce_key[0] != '\0' &&
            mac_equal(s_pending[i].mac, mac) &&
            strcmp(s_pending[i].coalesce_key, coalesce_key) == 0) {
            ESP_LOGD(TAG, "Pending id=%u diganti oleh command terbaru key=%s",
                     s_pending[i].id, coalesce_key);
            s_pending[i].used = false;
        }
    }
}

static void save_pending(uint16_t id, const uint8_t *mac, const char *msg, bool urgent,
                         const char *summary, const char *coalesce_key) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) {
            s_pending[i].used = true;
            s_pending[i].id = id;
            memcpy(s_pending[i].mac, mac, 6);
            strncpy(s_pending[i].msg, msg, sizeof(s_pending[i].msg) - 1);
            s_pending[i].msg[sizeof(s_pending[i].msg) - 1] = '\0';
            if (summary) {
                strncpy(s_pending[i].summary, summary, sizeof(s_pending[i].summary) - 1);
                s_pending[i].summary[sizeof(s_pending[i].summary) - 1] = '\0';
            } else {
                s_pending[i].summary[0] = '\0';
            }
            if (coalesce_key) {
                strncpy(s_pending[i].coalesce_key, coalesce_key, sizeof(s_pending[i].coalesce_key) - 1);
                s_pending[i].coalesce_key[sizeof(s_pending[i].coalesce_key) - 1] = '\0';
            } else {
                s_pending[i].coalesce_key[0] = '\0';
            }
            s_pending[i].last_send_ms = radio_link_now_ms();
            s_pending[i].next_retry_ms = s_pending[i].last_send_ms + ACK_TIMEOUT_MS + (esp_random() % 101);
            s_pending[i].retry = 0;
            s_pending[i].urgent = urgent;
            return;
        }
    }

    ESP_LOGW(TAG, "Pending penuh, id=%u tidak dilacak", id);
}

static void send_heartbeat_ack(const uint8_t *mac) {
    cJSON *ack = cJSON_CreateObject();
    cJSON_AddStringToObject(ack, "type", "hb_ack");
    cJSON_AddStringToObject(ack, "from", "gw");
    cJSON_AddNumberToObject(ack, "ch", radio_link_current_channel());

    char *msg = proto_print_unformatted(ack);
    cJSON_Delete(ack);

    if (msg) {
        radio_link_send_urgent(mac, msg);
        free(msg);
    }
}

static const char *compact_role_name(int role) {
    if (role == COMPACT_ROLE_RELAY) return "relay";
    if (role == COMPACT_ROLE_DIMMER) return "dimmer";
    return NULL;
}

static void apply_status_update(const char *role, int node_id, int pin, int value,
                                status_update_t *updates, int *update_count) {
    if (!role || !updates || !update_count) return;

    int lamp_id = gw_find_lamp_by_role_node_pin(role, node_id, pin);
    if (lamp_id < 0) return;

    lamp_route_t *routes = gw_lamp_routes();
    bool changed = false;
    gw_routes_lock();
    changed = routes[lamp_id].last_state != value;
    routes[lamp_id].last_state = value;
    gw_routes_unlock();

    if (changed && *update_count < MAX_LAMPS) {
        updates[(*update_count)++] = (status_update_t){
            .lamp_id = lamp_id,
            .value = value,
        };
    }
}

static void publish_status_updates(status_update_t *updates, int update_count) {
    for (int i = 0; i < update_count; i++) {
        gw_mqtt_publish_lamp_state(updates[i].lamp_id, updates[i].value);
        // Forward status before updating the local HMI, which may wait for UART access.
        broadcast_lamp_state_to_lcds(updates[i].lamp_id, updates[i].value);
        if (s_lamp_state_cb) {
            s_lamp_state_cb(updates[i].lamp_id, updates[i].value);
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
    bool urgent = is_set_command_json(root);
    char summary[96];
    build_packet_summary(root, summary, sizeof(summary));

    cJSON_AddNumberToObject(root, "id_ack", id);

    char *msg = proto_print_unformatted(root);
    if (!msg) return false;

    char coalesce_key[64];
    build_coalesce_key(root, coalesce_key, sizeof(coalesce_key));
    bool ok = coalesce_key[0] != '\0'
        ? radio_link_send_coalesced(mac, msg, urgent, coalesce_key)
        : (urgent ? radio_link_send_urgent(mac, msg) : radio_link_send_queued(mac, msg, true));
    if (ok) {
        remove_pending_by_coalesce_key(mac, coalesce_key);
        save_pending(id, mac, msg, urgent, summary, coalesce_key);
        log_packet_status("sent", id, mac, true, 0, summary);
    } else {
        log_packet_status("send_fail", id, mac, false, 0, summary);
    }

    free(msg);
    return ok;
}

// Clear all pending commands when WiFi disconnects - fail fast instead of retrying
static void clear_all_pending_commands(const char *reason) {
    int cleared = 0;
    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used) {
            cleared++;
            log_packet_status("wifi_offline", s_pending[i].id, s_pending[i].mac, false,
                              s_pending[i].retry, s_pending[i].summary);
            s_pending[i].used = false;
        }
    }
    if (cleared > 0) {
        ESP_LOGW(TAG, "WiFi offline: %d command dibatalkan", cleared);
        gw_protocol_hmi_logf("WiFi offline: %d cmd dibatalkan", cleared);
    }
}

void gw_protocol_on_wifi_disconnect(void) {
    clear_all_pending_commands("wifi_disconnect");
}

static void retry_pending_tick(void) {
    uint32_t now = radio_link_now_ms();

    // Skip retry when WiFi is disconnected - commands will be cleared on disconnect
    if (!gw_sync_is_wifi_connected()) {
        return;
    }

    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) continue;

        if ((int32_t)(now - s_pending[i].next_retry_ms) >= 0) {
            if (s_pending[i].retry >= ACK_RETRY_MAX) {
                ESP_LOGW(TAG, "ACK timeout id=%u, command dibatalkan", s_pending[i].id);
                gw_protocol_hmi_logf("ACK timeout id=%u", s_pending[i].id);
                log_packet_status("timeout", s_pending[i].id, s_pending[i].mac, false,
                                  s_pending[i].retry, s_pending[i].summary);
                s_pending[i].used = false;
                continue;
            }

            bool sent = s_pending[i].coalesce_key[0] != '\0' ?
                radio_link_send_coalesced(s_pending[i].mac, s_pending[i].msg, s_pending[i].urgent, s_pending[i].coalesce_key) :
                (s_pending[i].urgent ?
                    radio_link_send_urgent(s_pending[i].mac, s_pending[i].msg) :
                    radio_link_send_queued(s_pending[i].mac, s_pending[i].msg, true));
            if (sent) {
                s_pending[i].last_send_ms = now;
                s_pending[i].next_retry_ms = now + ACK_TIMEOUT_MS + 20 + (esp_random() % 121);
                s_pending[i].retry++;
                ESP_LOGW(TAG, "Retry command id=%u percobaan=%u", s_pending[i].id, s_pending[i].retry);
                gw_protocol_hmi_logf("Retry id=%u #%u", s_pending[i].id, s_pending[i].retry);
                log_packet_status("retry", s_pending[i].id, s_pending[i].mac, true,
                                  s_pending[i].retry, s_pending[i].summary);
            }
            break;
        }
    }
}

static void protocol_tick_task(void *arg) {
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
            digitels_power_watchdog_set_pairing_indicator(false);
            gw_mqtt_publish_pairing_state(0);
            log_pairing_summary("timeout/closed");
        }

        vTaskDelay(pdMS_TO_TICKS(RETRY_TICK_MS));
    }
}

static void send_req_to_node(const uint8_t *mac, const char *role, int node_id) {
    cJSON *req = proto_make_req("gw", role, node_id);
    cJSON_AddNumberToObject(req, "ch", radio_link_current_channel());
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
        gw_routes_lock();
        cJSON_AddBoolToObject(resp, "assigned", routes[lamp_id].assigned ? 1 : 0);
        cJSON_AddStringToObject(resp, "role", routes[lamp_id].role);
        cJSON_AddNumberToObject(resp, "node", routes[lamp_id].node_id);
        cJSON_AddNumberToObject(resp, "pin", routes[lamp_id].pin);
        cJSON_AddNumberToObject(resp, "group", routes[lamp_id].assigned ? routes[lamp_id].group_id : lamp_catalog_group(lamp_id));
        cJSON_AddNumberToObject(resp, "state", routes[lamp_id].last_state);
        gw_routes_unlock();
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

static void broadcast_lamp_map_resp_to_lcds(int lamp_id, const uint8_t *except_mac) {
#if !DIGITELS_HAS_STANDALONE_LCD
    // 1BR: tidak ada LCD terpisah. Update untuk LCD dikirim via gateway_lcd internal.
    (void)lamp_id;
    (void)except_mac;
    return;
#else
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active || strcmp(n->role, "lcd") != 0) continue;
        if (except_mac && mac_equal(n->mac, except_mac)) continue;
        send_lamp_map_resp(n->mac, lamp_id);
    }
#endif
}

// Broadcast lamp state update to all LCD nodes
static void broadcast_lamp_state_to_lcds(int lamp_id, int value) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;
#if !DIGITELS_HAS_STANDALONE_LCD
    // 1BR: tidak ada LCD terpisah. Update untuk LCD dikirim via gateway_lcd internal.
    (void)value;
    return;
#else
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        if (strcmp(n->role, "lcd") != 0) continue;

        cJSON *resp = cJSON_CreateObject();
        cJSON_AddStringToObject(resp, "type", "lamp_state");
        cJSON_AddNumberToObject(resp, "lamp", lamp_id);
        cJSON_AddNumberToObject(resp, "value", value);

        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);

        if (msg) {
            radio_link_send_urgent(n->mac, msg);
            free(msg);
        }
    }
#endif
}

void gw_protocol_broadcast_lamp_map(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS || !lamp_catalog_is_active(lamp_id)) return;
    broadcast_lamp_map_resp_to_lcds(lamp_id, NULL);
}

void gw_protocol_broadcast_all_lamp_maps(void) {
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp = lamp_catalog_ordered_id(order);
        if (lamp >= 0) gw_protocol_broadcast_lamp_map(lamp);
    }
}

// Phase 1-3: Broadcast channel change to all registered nodes
// Retries 5 times with urgent priority to ensure all nodes receive the message
static uint32_t s_last_channel_change_seq = 0;

void gw_protocol_broadcast_channel_change(uint8_t new_channel) {
    s_last_channel_change_seq++;

    cJSON *msg = cJSON_CreateObject();
    cJSON_AddStringToObject(msg, "type", "ch_change");
    cJSON_AddNumberToObject(msg, "ch", new_channel);
    cJSON_AddNumberToObject(msg, "seq", s_last_channel_change_seq);

    char *json_str = cJSON_PrintUnformatted(msg);
    cJSON_Delete(msg);

    if (!json_str) return;

    // Broadcast 5 times with short delay for reliable delivery
    // Uses urgent queue for higher priority
    for (int retry = 0; retry < 5; retry++) {
        radio_link_send_urgent(s_broadcast_mac, json_str);
        if (retry < 4) {
            vTaskDelay(pdMS_TO_TICKS(50));  // 50ms delay between retries
        }
    }

    ESP_LOGI(TAG, "Broadcast channel change to ch=%d (seq=%u)", new_channel, s_last_channel_change_seq);
    free(json_str);
}

// Kirim beacon extra di channel baru untuk membantu LCD menemukan gateway
// Dipanggil setelah gateway switch ke channel baru
void gw_protocol_send_channel_announce_beacon(uint8_t new_channel) {
    uint8_t bmac[6] = {0xff,0xff,0xff,0xff,0xff,0xff};
    static uint32_t announce_seq = 0;

    // Kirim 10 beacon extra dengan interval 100ms
    // Ini membantu LCD yang belum terima ch_change broadcast untuk menemukan gateway
    for (int i = 0; i < 10; i++) {
        cJSON *root = cJSON_CreateObject();
        cJSON_AddStringToObject(root, "type", "beacon");
        cJSON_AddBoolToObject(root, "gw", true);
        cJSON_AddNumberToObject(root, "ch", new_channel);
        cJSON_AddNumberToObject(root, "seq", announce_seq++);
        cJSON_AddNumberToObject(root, "ts", (int)(esp_log_timestamp() / 1000));
        cJSON_AddBoolToObject(root, "announce", true);  // Flag untuk indicate ini beacon announce

        char *msg = cJSON_PrintUnformatted(root);
        cJSON_Delete(root);

        if (msg) {
            radio_link_send_urgent(bmac, msg);
            free(msg);
        }

        if (i < 9) {
            vTaskDelay(pdMS_TO_TICKS(100));
        }
    }

    ESP_LOGI(TAG, "Channel announce beacons sent on ch=%d", new_channel);
}

static void broadcast_all_lamp_map_resp_to_lcds(const uint8_t *except_mac) {
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp = lamp_catalog_ordered_id(order);
        if (lamp >= 0) broadcast_lamp_map_resp_to_lcds(lamp, except_mac);
    }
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

static bool node_slot_is_paired(const char *role, int node_id) {
    int idx = gw_find_node_by_role_id(role, node_id);
    if (idx < 0) return false;

    node_entry_t *n = gw_node_at(idx);
    return n && n->active;
}

static void mac_to_text(const uint8_t *mac, char *out, size_t out_sz) {
    if (!mac || !out || out_sz == 0) return;
    snprintf(out, out_sz, "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

static void log_pairing_summary(const char *reason) {
    int dimmer_paired = 0;
    int relay_paired = 0;
    char missing[96] = "";

    for (int id = 1; id <= DIGITELS_EXPECTED_DIMMER_NODES; id++) {
        if (node_slot_is_paired("dimmer", id)) {
            dimmer_paired++;
        } else {
            char label[16];
            snprintf(label, sizeof(label), "dimmer:%d", id);
            if (missing[0] != '\0') strncat(missing, ", ", sizeof(missing) - strlen(missing) - 1);
            strncat(missing, label, sizeof(missing) - strlen(missing) - 1);
        }
    }

    for (int id = 1; id <= DIGITELS_EXPECTED_RELAY_NODES; id++) {
        if (node_slot_is_paired("relay", id)) {
            relay_paired++;
        } else {
            char label[16];
            snprintf(label, sizeof(label), "relay:%d", id);
            if (missing[0] != '\0') strncat(missing, ", ", sizeof(missing) - strlen(missing) - 1);
            strncat(missing, label, sizeof(missing) - strlen(missing) - 1);
        }
    }

    ESP_LOGD(TAG, "PAIRING %s: dimmer=%d/%d relay=%d/%d missing=%s",
             reason ? reason : "status",
             dimmer_paired, DIGITELS_EXPECTED_DIMMER_NODES,
             relay_paired, DIGITELS_EXPECTED_RELAY_NODES,
             missing[0] ? missing : "-");
    gw_protocol_hmi_logf("Pair %s D%d/%d R%d/%d miss:%s",
                         reason ? reason : "status",
                         dimmer_paired, DIGITELS_EXPECTED_DIMMER_NODES,
                         relay_paired, DIGITELS_EXPECTED_RELAY_NODES,
                         missing[0] ? missing : "-");

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n) continue;

        char mac_text[18];
        mac_to_text(n->mac, mac_text, sizeof(mac_text));
        ESP_LOGD(TAG, "PAIRING node[%d] role=%s id=%d active=%d mac=%s",
                 i, n->role, n->node_id, n->active ? 1 : 0, mac_text);
    }
}

static void add_pairing_status_fields(cJSON *resp) {
    int dimmer_paired = 0;
    int relay_paired = 0;
    int lcd_paired = 0;
    char missing[96] = "";

    cJSON *missing_arr = cJSON_AddArrayToObject(resp, "missing");

    for (int id = 1; id <= DIGITELS_EXPECTED_DIMMER_NODES; id++) {
        if (node_slot_is_paired("dimmer", id)) {
            dimmer_paired++;
        } else {
            char label[16];
            snprintf(label, sizeof(label), "dimmer:%d", id);
            cJSON_AddItemToArray(missing_arr, cJSON_CreateString(label));
            if (missing[0] != '\0') strncat(missing, ", ", sizeof(missing) - strlen(missing) - 1);
            strncat(missing, label, sizeof(missing) - strlen(missing) - 1);
        }
    }

    for (int id = 1; id <= DIGITELS_EXPECTED_RELAY_NODES; id++) {
        if (node_slot_is_paired("relay", id)) {
            relay_paired++;
        } else {
            char label[16];
            snprintf(label, sizeof(label), "relay:%d", id);
            cJSON_AddItemToArray(missing_arr, cJSON_CreateString(label));
            if (missing[0] != '\0') strncat(missing, ", ", sizeof(missing) - strlen(missing) - 1);
            strncat(missing, label, sizeof(missing) - strlen(missing) - 1);
        }
    }

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (DIGITELS_HAS_STANDALONE_LCD &&
            n && n->active && strcmp(n->role, "lcd") == 0) {
            lcd_paired++;
        }
    }

    bool complete = dimmer_paired == DIGITELS_EXPECTED_DIMMER_NODES &&
                    relay_paired == DIGITELS_EXPECTED_RELAY_NODES;

    cJSON_AddBoolToObject(resp, "complete", complete ? 1 : 0);
    cJSON_AddNumberToObject(resp, "dimmer_paired", dimmer_paired);
    cJSON_AddNumberToObject(resp, "dimmer_expected", DIGITELS_EXPECTED_DIMMER_NODES);
    cJSON_AddNumberToObject(resp, "relay_paired", relay_paired);
    cJSON_AddNumberToObject(resp, "relay_expected", DIGITELS_EXPECTED_RELAY_NODES);
    cJSON_AddNumberToObject(resp, "lcd_paired", lcd_paired);
    cJSON_AddNumberToObject(resp, "lcd_expected", DIGITELS_HAS_STANDALONE_LCD ? DIGITELS_MAX_LCD_CONTROLLERS : 0);
    cJSON_AddStringToObject(resp, "missing_text", missing);
}

static void send_node_list_resp(const uint8_t *mac) {
    int total = gw_node_count();
    if (total <= 0) {
        cJSON *resp = cJSON_CreateObject();
        cJSON_AddStringToObject(resp, "type", "cfg_resp");
        cJSON_AddStringToObject(resp, "resp", "node_list");
        cJSON_AddBoolToObject(resp, "chunk", true);
        cJSON_AddBoolToObject(resp, "reset", true);
        cJSON_AddNumberToObject(resp, "index", 0);
        cJSON_AddNumberToObject(resp, "total", 0);
        cJSON_AddArrayToObject(resp, "nodes");

        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);
        if (msg) {
            bool ok = radio_link_send_direct(mac, msg);
            if (!ok) ESP_LOGW(TAG, "node_list kosong gagal dikirim");
            free(msg);
        }
        return;
    }

    for (int i = 0; i < total; i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n) continue;

        cJSON *resp = cJSON_CreateObject();
        cJSON_AddStringToObject(resp, "type", "cfg_resp");
        cJSON_AddStringToObject(resp, "resp", "node_list");
        cJSON_AddBoolToObject(resp, "chunk", true);
        cJSON_AddBoolToObject(resp, "reset", i == 0);
        cJSON_AddNumberToObject(resp, "index", i);
        cJSON_AddNumberToObject(resp, "total", total);
        cJSON_AddBoolToObject(resp, "done", i == (total - 1));

        cJSON *arr = cJSON_AddArrayToObject(resp, "nodes");
        cJSON *o = cJSON_CreateObject();
        cJSON_AddStringToObject(o, "role", n->role);
        cJSON_AddNumberToObject(o, "node", n->node_id);
        cJSON_AddBoolToObject(o, "active", n->active ? 1 : 0);
        cJSON *mac_arr = cJSON_AddArrayToObject(o, "mac");
        for (int b = 0; b < 6; b++) {
            cJSON_AddItemToArray(mac_arr, cJSON_CreateNumber(n->mac[b]));
        }
        cJSON_AddItemToArray(arr, o);

        char *msg = proto_print_unformatted(resp);
        cJSON_Delete(resp);

        if (msg) {
            bool ok = radio_link_send_direct(mac, msg);
            if (!ok) ESP_LOGW(TAG, "node_list chunk %d/%d gagal dikirim", i + 1, total);
            free(msg);
        }
    }
}

static void send_pairing_status_resp(const uint8_t *mac) {
    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "pairing_status");
    add_pairing_status_fields(resp);

    char *msg = proto_print_unformatted(resp);
    cJSON_Delete(resp);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static bool is_executor_role(const char *role) {
    return role && (strcmp(role, "dimmer") == 0 || strcmp(role, "relay") == 0);
}

static void add_mac_array(cJSON *arr, const uint8_t *mac) {
    cJSON *item = cJSON_CreateArray();
    for (int i = 0; i < 6; i++) {
        cJSON_AddItemToArray(item, cJSON_CreateNumber(mac[i]));
    }
    cJSON_AddItemToArray(arr, item);
}

static void request_status_from_node(const char *role, int node_id) {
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

static void send_rf_route_resp(const uint8_t *mac, int index) {
    rf_route_t *rf = gw_rf_routes();

    cJSON *resp = cJSON_CreateObject();
    cJSON_AddStringToObject(resp, "type", "cfg_resp");
    cJSON_AddStringToObject(resp, "resp", "rf_route");
    cJSON_AddNumberToObject(resp, "index", index);

    gw_routes_lock();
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
    gw_routes_unlock();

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
    digitels_power_watchdog_set_pairing_indicator(true);
    gw_mqtt_publish_pairing_state(1);
    log_pairing_summary("opened");

    /* Broadcast a pairing request so unpaired nodes quickly capture the gateway MAC and pair */
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    cJSON *req = proto_make_req("gw", "all", 0);
    cJSON_AddNumberToObject(req, "ch", radio_link_current_channel());
    char *msg = proto_print_unformatted(req);
    cJSON_Delete(req);
    if (msg) {
        radio_link_send_queued(bcast, msg, true);
        free(msg);
    }
}

static void stop_pairing_mode(void) {
    s_pairing_mode = false;
    digitels_power_watchdog_set_pairing_indicator(false);
    gw_mqtt_publish_pairing_state(0);
    log_pairing_summary("closed");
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
            if (lamp >= 0 && lamp < MAX_LAMPS && lamp_catalog_is_active(lamp)) {
                char route_role[sizeof(routes[lamp].role)] = "";
                int route_node_id = 0;

                gw_routes_lock();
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
                strncpy(route_role, routes[lamp].role, sizeof(route_role) - 1);
                route_node_id = routes[lamp].node_id;

                gw_store_save_routes(routes, MAX_LAMPS);
                gw_routes_unlock();
                request_status_from_node(route_role, route_node_id);
                send_lamp_map_resp(mac, lamp);
                broadcast_lamp_map_resp_to_lcds(lamp, mac);
                gw_mqtt_publish_lamp_map_state(lamp);
            }
        }
        return;
    }

    if (strcmp(cmd, "clear_lamp_map") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        if (cJSON_IsNumber(jlamp)) {
            int lamp = jlamp->valueint;
            if (lamp >= 0 && lamp < MAX_LAMPS && lamp_catalog_is_active(lamp)) {
                gw_routes_lock();
                memset(&routes[lamp], 0, sizeof(lamp_route_t));
                gw_store_save_routes(routes, MAX_LAMPS);
                gw_routes_unlock();
                send_lamp_map_resp(mac, lamp);
                broadcast_lamp_map_resp_to_lcds(lamp, mac);
                gw_mqtt_publish_lamp_map_state(lamp);
            }
        }
        return;
    }

    if (strcmp(cmd, "clear_all_lamp_maps") == 0 ||
        strcmp(cmd, "clear_all_maps") == 0) {
        gw_routes_lock();
        memset(routes, 0, sizeof(lamp_route_t) * MAX_LAMPS);
        gw_store_save_routes(routes, MAX_LAMPS);
        gw_routes_unlock();

        for (int order = 0; order < lamp_catalog_count(); order++) {
            int lamp = lamp_catalog_ordered_id(order);
            if (lamp < 0) continue;
            gw_mqtt_publish_lamp_map_state(lamp);
        }
        broadcast_all_lamp_map_resp_to_lcds(mac);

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

    if (strcmp(cmd, "pairing_status") == 0 ||
        strcmp(cmd, "get_pairing_status") == 0) {
        send_pairing_status_resp(mac);
        return;
    }

    if (strcmp(cmd, "map_rf") == 0) {
        cJSON *jindex = cJSON_GetObjectItem(root, "index");
        if (cJSON_IsNumber(jindex)) {
            int index = jindex->valueint;
            if (index >= 0 && index < MAX_RF_ROUTES) {
                gw_routes_lock();
                memset(&rf[index], 0, sizeof(rf_route_t));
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
                gw_routes_unlock();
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
                gw_routes_lock();
                memset(&rf[index], 0, sizeof(rf_route_t));
                gw_store_save_rf_routes(rf, MAX_RF_ROUTES);
                gw_routes_unlock();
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
        add_pairing_status_fields(resp);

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
        add_pairing_status_fields(resp);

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
    digitels_power_watchdog_set_pairing_indicator(false);
}

void gw_protocol_start(void) {
    xTaskCreate(protocol_tick_task, "gw_proto_tick", 4096, NULL, 5, NULL);
}

// Map LCD Nextion OTA statuses to standard OTA statuses for website display
static const char* normalize_nextion_status(const char *status) {
    if (!status) return status;
    if (strcmp(status, "nextion_started") == 0) return "downloading";
    if (strcmp(status, "nextion_progress") == 0) return "downloading";
    if (strcmp(status, "nextion_done") == 0) return "downloaded";
    if (strcmp(status, "nextion_failed") == 0) return "failed";
    if (strcmp(status, "nextion_busy") == 0) return "busy";
    return status;
}

void gw_protocol_process_json(const uint8_t *mac, const char *json_str) {
    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *jack = cJSON_GetObjectItem(root, "ack");
    if (cJSON_IsNumber(jack)) {
        log_packet_status("acked", (uint16_t)jack->valueint, mac, true, 0, "ACK diterima");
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

        // Debug: log hello yang diterima
        ESP_LOGI(TAG, "GW: hello diterima ch=%u pairing=%d", radio_link_current_channel(), s_pairing_mode ? 1 : 0);

        if (cJSON_IsString(jrole) && cJSON_IsNumber(jnode)) {
            int old_mac_idx = gw_find_node_by_mac(mac);
            int old_slot_idx = gw_find_node_by_role_id(jrole->valuestring, jnode->valueint);
            bool known_mac = old_mac_idx >= 0;
            bool is_lcd_role = strcmp(jrole->valuestring, "lcd") == 0;
            bool known_slot = old_slot_idx >= 0;
            char mac_text[18];
            char old_slot_mac[18] = "-";
            mac_to_text(mac, mac_text, sizeof(mac_text));
            if (old_slot_idx >= 0) {
                node_entry_t *old_slot = gw_node_at(old_slot_idx);
                if (old_slot) mac_to_text(old_slot->mac, old_slot_mac, sizeof(old_slot_mac));
            }

            // Debug: log kondisi pairing decision
            ESP_LOGI(TAG, "GW: pairing check role=%s id=%d is_lcd=%d pairing=%d known_mac=%d",
                     jrole->valuestring, jnode->valueint, is_lcd_role ? 1 : 0,
                     s_pairing_mode ? 1 : 0, known_mac ? 1 : 0);

            // 1BR: tidak ada LCD master/guest terpisah, jadi hello dengan role "lcd"
            // tidak boleh mendaftarkan node baru (LCD 1BR adalah gateway_lcd sendiri).
            bool accept_hello = DIGITELS_HAS_STANDALONE_LCD
                ? (s_pairing_mode || known_mac || is_lcd_role)
                : (!is_lcd_role && (s_pairing_mode || known_mac));

            if (accept_hello) {
                gw_register_or_update_node(mac, jrole->valuestring, jnode->valueint);
                radio_link_add_peer(mac);
                send_req_to_node(mac, jrole->valuestring, jnode->valueint);
                ESP_LOGD(TAG, "PAIRING hello diterima role=%s id=%d mac=%s known_mac=%d known_slot=%d old_slot_mac=%s pairing_open=%d",
                         jrole->valuestring,
                         jnode->valueint,
                         mac_text,
                         known_mac ? 1 : 0,
                         known_slot ? 1 : 0,
                         old_slot_mac,
                         s_pairing_mode ? 1 : 0);
                gw_protocol_hmi_logf("%s:%d paired %s",
                                     jrole->valuestring,
                                     jnode->valueint,
                                     known_mac || known_slot ? "known" : "new");
                log_pairing_summary("node-updated");

                if (is_lcd_role) {
                    send_node_list_resp(mac);
                    send_pairing_status_resp(mac);
                    gw_sync_send_time_to_lcds();
                }
            } else {
                // Debug: log penolakan hello
                ESP_LOGW(TAG, "GW: hello DITOLAK pairing_mode=%d known_mac=%d is_lcd=%d",
                         s_pairing_mode ? 1 : 0, known_mac ? 1 : 0, is_lcd_role ? 1 : 0);
                gw_protocol_hmi_logf("Tolak %s:%d pairing off", jrole->valuestring, jnode->valueint);
            }
        }

        cJSON_Delete(root);
        return;
    }

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "route_sync") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        cJSON *jassigned = cJSON_GetObjectItem(root, "assigned");

        if (cJSON_IsNumber(jlamp) && jlamp->valueint >= 0 && jlamp->valueint < MAX_LAMPS &&
            lamp_catalog_is_active(jlamp->valueint)) {
            lamp_route_t *routes = gw_lamp_routes();
            int lamp_id = jlamp->valueint;

            gw_routes_lock();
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
            bool assigned = routes[lamp_id].assigned;
            char role[sizeof(routes[lamp_id].role)] = "";
            int node_id = routes[lamp_id].node_id;
            if (assigned) strncpy(role, routes[lamp_id].role, sizeof(role) - 1);
            gw_routes_unlock();
            if (assigned) {
                request_status_from_node(role, node_id);
            }
            send_lamp_map_resp(mac, lamp_id);
            broadcast_lamp_map_resp_to_lcds(lamp_id, mac);
            gw_mqtt_publish_lamp_map_state(lamp_id);
            ESP_LOGD(TAG, "Route cache dari LCD lamp=%d assigned=%d", lamp_id, assigned ? 1 : 0);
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
        bool ok = false;

        if (cJSON_IsString(jtarget) && cJSON_IsNumber(jid) && cJSON_IsNumber(jval)) {
            if (strcmp(jtarget->valuestring, "lamp") == 0) {
                ok = gw_control_lamp_virtual(jid->valueint, jval->valueint);
            } else if (strcmp(jtarget->valuestring, "group") == 0) {
                ok = gw_control_group(jid->valueint, jval->valueint);
            }
            ESP_LOGD(TAG, "Control dari LCD target=%s id=%d value=%d result=%s",
                     jtarget->valuestring, jid->valueint, jval->valueint, ok ? "OK" : "GAGAL");
            if (!ok) {
                gw_protocol_hmi_logf("LCD control %s:%d GAGAL",
                                     jtarget->valuestring, jid->valueint);
            }
        }
        cJSON_Delete(root);
        return;
    }

    // Handle ota_status from LCD (via ESP-NOW) - accept both "type" and "cmd" fields
    cJSON *jtype_ota = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd_ota = cJSON_GetObjectItem(root, "cmd");
    bool is_ota_status = false;
    if (cJSON_IsString(jtype_ota) && strcmp(jtype_ota->valuestring, "ota_status") == 0) {
        is_ota_status = true;
    }
    if (cJSON_IsString(jcmd_ota) && strcmp(jcmd_ota->valuestring, "ota_status") == 0) {
        is_ota_status = true;
    }

    if (is_ota_status) {
        cJSON *jfrom = cJSON_GetObjectItem(root, "from");
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jstatus = cJSON_GetObjectItem(root, "status");
        cJSON *jmessage = cJSON_GetObjectItem(root, "message");
        cJSON *jprogress = cJSON_GetObjectItem(root, "progress");
        cJSON *jrole = cJSON_GetObjectItem(root, "role");

        const char *role = "lcd";
        int node_id = 0;

        // Get role from jfrom or jrole
        if (cJSON_IsString(jfrom)) {
            role = jfrom->valuestring;
        }
        if (cJSON_IsString(jrole)) {
            role = jrole->valuestring;
        }

        // Get node_id from jid
        if (cJSON_IsNumber(jid)) {
            node_id = jid->valueint;
        }

        // Extract progress if available
        int progress = -1;
        if (cJSON_IsNumber(jprogress)) {
            progress = jprogress->valueint;
        }

        // Build message with progress if available
        const char *msg = NULL;
        char progress_msg[128] = {0};
        if (cJSON_IsString(jmessage)) {
            if (progress >= 0) {
                snprintf(progress_msg, sizeof(progress_msg), "%s [%d%%]", jmessage->valuestring, progress);
                msg = progress_msg;
            } else {
                msg = jmessage->valuestring;
            }
        }

        ESP_LOGI(TAG, "GW: OTA status from %s:%d - status=%s progress=%d%%",
                 role, node_id,
                 cJSON_IsString(jstatus) ? jstatus->valuestring : "?",
                 progress);

        // Publish to MQTT
        if (cJSON_IsString(jstatus)) {
            gw_mqtt_publish_ota_status_ex(
                role,
                node_id,
                jstatus->valuestring,
                msg,
                progress,
                NULL,  // from_version
                NULL   // to_version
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
                gw_routes_lock();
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
                gw_routes_unlock();
            }
        }

        cJSON_Delete(root);
        return;
    }

    // Handle compact control command from LCD: t=c, c=s
    cJSON *jt_compact = cJSON_GetObjectItem(root, "t");
    cJSON *jc_cmd = cJSON_GetObjectItem(root, "c");
    if (cJSON_IsString(jt_compact) && strcmp(jt_compact->valuestring, "c") == 0 &&
        cJSON_IsString(jc_cmd) && strcmp(jc_cmd->valuestring, "s") == 0) {
        // Compact control command: {"t":"c","f":1,"r":<role>,"n":<node>,"c":"s","p":<pin>,"v":<value>}
        const char *role = cJSON_IsNumber(cJSON_GetObjectItem(root, "r")) ?
            compact_role_name(cJSON_GetObjectItem(root, "r")->valueint) : NULL;
        int node_id = cJSON_IsNumber(cJSON_GetObjectItem(root, "n")) ?
            cJSON_GetObjectItem(root, "n")->valueint : -1;

        if (role && node_id >= 0) {
            int idx = gw_find_node_by_role_id(role, node_id);
            if (idx >= 0) {
                // Forward the command to the relay/dimmer node
                gw_protocol_send_json_with_ack(gw_node_at(idx)->mac, root);
                ESP_LOGI(TAG, "GW: Forward compact control to %s:%d", role, node_id);
            } else {
                ESP_LOGW(TAG, "GW: Node not found for compact control: %s:%d", role, node_id);
            }
        }
        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jt_compact) && strcmp(jt_compact->valuestring, "s") == 0) {
        cJSON *jr = cJSON_GetObjectItem(root, "r");
        cJSON *jn = cJSON_GetObjectItem(root, "n");
        cJSON *jch = cJSON_GetObjectItem(root, "ch");
        cJSON *jcmd_id = cJSON_GetObjectItem(root, "cmd_id");
        const char *role = cJSON_IsNumber(jr) ? compact_role_name(jr->valueint) : NULL;

        if (role && cJSON_IsNumber(jn) && cJSON_IsArray(jch)) {
            send_heartbeat_ack(mac);
            status_update_t updates[MAX_LAMPS];
            int update_count = 0;
            int count = cJSON_GetArraySize(jch);

            for (int i = 0; i < count; i++) {
                cJSON *item = cJSON_GetArrayItem(jch, i);
                cJSON *jp = NULL;
                cJSON *jv = NULL;

                if (cJSON_IsArray(item) && cJSON_GetArraySize(item) >= 2) {
                    jp = cJSON_GetArrayItem(item, 0);
                    jv = cJSON_GetArrayItem(item, 1);
                } else {
                    jp = cJSON_GetObjectItem(item, "p");
                    jv = cJSON_GetObjectItem(item, "v");
                }

                if (cJSON_IsNumber(jp) && cJSON_IsNumber(jv)) {
                    apply_status_update(role, jn->valueint, jp->valueint, jv->valueint,
                                        updates, &update_count);
                }
            }

            publish_status_updates(updates, update_count);
            if (cJSON_IsNumber(jcmd_id) && jcmd_id->valueint > 0) {
                log_packet_status("executed", (uint16_t)jcmd_id->valueint, mac, true, 0, "status diterima");
            }
        }

        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "status") == 0) {
        cJSON *jfrom = cJSON_GetObjectItem(root, "from");
        cJSON *jid   = cJSON_GetObjectItem(root, "id");
        cJSON *jcmd_id = cJSON_GetObjectItem(root, "cmd_id");

        if (cJSON_IsString(jfrom) && cJSON_IsNumber(jid)) {
            send_heartbeat_ack(mac);
            status_update_t updates[MAX_LAMPS];
            int update_count = 0;
            cJSON *jch = cJSON_GetObjectItem(root, "ch");
            if (cJSON_IsArray(jch)) {
                int count = cJSON_GetArraySize(jch);

                for (int i = 0; i < count; i++) {
                    cJSON *obj = cJSON_GetArrayItem(jch, i);
                    cJSON *jp = cJSON_GetObjectItem(obj, "p");
                    cJSON *jv = cJSON_GetObjectItem(obj, "v");

                    if (!cJSON_IsNumber(jp) || !cJSON_IsNumber(jv)) continue;
                    apply_status_update(jfrom->valuestring, jid->valueint, jp->valueint, jv->valueint,
                                        updates, &update_count);
                }
            } else {
                cJSON *jp = cJSON_GetObjectItem(root, "p");
                cJSON *jv = cJSON_GetObjectItem(root, "v");

                if (cJSON_IsNumber(jp) && cJSON_IsNumber(jv)) {
                    apply_status_update(jfrom->valuestring, jid->valueint, jp->valueint, jv->valueint,
                                        updates, &update_count);
                }
            }

            publish_status_updates(updates, update_count);
            if (cJSON_IsNumber(jcmd_id) && jcmd_id->valueint > 0) {
                log_packet_status("executed", (uint16_t)jcmd_id->valueint, mac, true, 0, "status diterima");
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

void gw_protocol_reset_all_nodes(void) {
    ESP_LOGW(TAG, "=== GW PROTOCOL: RESET ALL NODES ===");

    // Hapus semua data node relay/dimmer dari registry
    gw_registry_reset_all();

    // Hapus semua lamp routes
    lamp_route_t *routes = gw_lamp_routes();
    if (routes) {
        memset(routes, 0, sizeof(lamp_route_t) * MAX_LAMPS);
        gw_routes_save_to_store();
    }

    // Hapus RF routes
    rf_route_t *rf_routes = gw_rf_routes();
    if (rf_routes) {
        memset(rf_routes, 0, sizeof(rf_route_t) * MAX_RF_ROUTES);
        gw_store_save_rf_routes(rf_routes, MAX_RF_ROUTES);
    }

    // Broadcast factory reset ke semua node
    broadcast_factory_reset_all();

    // Request pairing mode
    gw_protocol_request_pairing(true);

    ESP_LOGW(TAG, "All nodes reset, pairing requested!");
}
