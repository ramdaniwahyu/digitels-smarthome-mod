#include "gateway_nextion.h"

#include "app_config.h"
#include "digitels_config.h"
#include "gateway_mqtt.h"
#include "gateway_protocol.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_sync.h"
#include "lamp_catalog.h"
#include "proto_defs.h"
#include "radio_link.h"

#include "driver/uart.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "cJSON.h"

#include <stdbool.h>
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define NEXTION_UART_NUM UART_NUM_2
#define NEXTION_BAUD_RATE 115200
#define NEXTION_RX_BUF_SIZE 1024
#define WIFI_ICON_PIC_OFF 14
#define WIFI_ICON_PIC_ON 15
#define GATEWAY_SLIDER_THROTTLE_MS 120

static const char *TAG = "GW_NEXTION";
static int s_selected_map_lamp = 0;
static int8_t s_lamp_display_state[MAX_LAMPS];
static int8_t s_group_display_state[MAX_GROUPS];
static uint32_t s_slider_last_send_ms[MAX_GROUPS];
static int s_slider_last_value[MAX_GROUPS];
static bool s_nextion_ready = false;

typedef struct {
    const char *alias;
    const char *button;
    int id;
} button_alias_t;

static const button_alias_t s_lamp_aliases[] = {
    {"LivTrack", "btLivTrack", 0},
    {"LivCeil", "btLivCeil", 1},
    {"LivWall", "btLivWall", 2},
    {"LivEntrance", "btLivEntrance", 24},
    {"LivSymphony", "btLivSymphony", 25},
    {"kitDine", "btKitDine", 3},
    {"KitPend", "btKitPend", 4},
    {"KitCeil", "btKitCeil", 5},
    {"KitWall", "btKitWall", 6},
    {"kitTrack", "btkitTrack", 23},
    {"BalCeil", "btBalCeil", 7},
    {"BalStor", "btBalStor", 8},
};

static const button_alias_t s_group_aliases[] = {
    {"Living", "btGrpLiving", 0},
    {"Kitchen", "btGrpKitchen", 1},
    {"Balkon", "btGrpBalkon", 2},
    {"Balcony", "btGrpBalkon", 2},
};

static bool send_node_admin_command(const char *role, int node_id, const char *cmd_name, int pin);
static bool send_node_set_command(const char *role, int node_id, int pin, int value);

static int parse_id_or_catalog(const char *value) {
    if (!value || value[0] == '\0') return -1;

    int catalog_id = lamp_catalog_find_id(value);
    if (catalog_id >= 0) return catalog_id;

    char *end = NULL;
    long parsed = strtol(value, &end, 10);
    if (end && *end == '\0') return (int)parsed;

    return -1;
}

static void trim_token(char *value) {
    if (!value) return;

    char *start = value;
    while (*start && isspace((unsigned char)*start)) start++;
    if (start != value) memmove(value, start, strlen(start) + 1);

    size_t len = strlen(value);
    while (len > 0 && isspace((unsigned char)value[len - 1])) {
        value[--len] = '\0';
    }
}

static void normalize_role(char *role) {
    trim_token(role);
    if (!role) return;
    for (char *p = role; *p; p++) {
        *p = (char)tolower((unsigned char)*p);
    }
}

static int parse_group_id(const char *value, int lamp_id) {
    if (!value || value[0] == '\0') return lamp_catalog_group(lamp_id);
    if (strcmp(value, "Living") == 0 || strcmp(value, "LIV") == 0 ||
        strcmp(value, "GrpLiving") == 0 || strcmp(value, "btGrpLiving") == 0) return 0;
    if (strcmp(value, "Kitchen") == 0 || strcmp(value, "KIT") == 0 ||
        strcmp(value, "GrpKitchen") == 0 || strcmp(value, "btGrpKitchen") == 0) return 1;
    if (strcmp(value, "Balkon") == 0 || strcmp(value, "Balcony") == 0 ||
        strcmp(value, "BAL") == 0 || strcmp(value, "GrpBalkon") == 0 ||
        strcmp(value, "btGrpBalkon") == 0) return 2;
    if (strcmp(value, "MBath") == 0 || strcmp(value, "MasterBath") == 0 ||
        strcmp(value, "RoomBath") == 0) return 3;
    if (strcmp(value, "MBed") == 0 || strcmp(value, "MasterBed") == 0 ||
        strcmp(value, "RoomBed") == 0) return 4;
    if (strcmp(value, "GBath") == 0 || strcmp(value, "GuestBath") == 0) return 5;
    if (strcmp(value, "GBed") == 0 || strcmp(value, "GuestBed") == 0) return 6;

    int group = parse_id_or_catalog(value);
    if (group >= 0 && group < MAX_GROUPS) return group;
    return lamp_catalog_group(lamp_id);
}

static int slider_mode_to_value(int mode) {
    if (mode <= 0) return 0;
    if (mode == 1) return 128;
    return 255;
}

static bool slider_group_tx_allowed(int group_id, int value) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return false;

    uint32_t now = radio_link_now_ms();
    if (s_slider_last_value[group_id] == value &&
        (now - s_slider_last_send_ms[group_id]) < GATEWAY_SLIDER_THROTTLE_MS) {
        return false;
    }

    s_slider_last_value[group_id] = value;
    s_slider_last_send_ms[group_id] = now;
    return true;
}

static const button_alias_t *find_alias_entry(const button_alias_t *aliases, int count, int id) {
    for (int i = 0; i < count; i++) {
        if (aliases[i].id == id) return &aliases[i];
    }
    return NULL;
}

static void nextion_send_cmd(const char *cmd) {
    if (!cmd) return;
    if (!s_nextion_ready) return;

    static const uint8_t end[3] = {0xFF, 0xFF, 0xFF};
    uart_write_bytes(NEXTION_UART_NUM, cmd, strlen(cmd));
    uart_write_bytes(NEXTION_UART_NUM, (const char *)end, sizeof(end));
}

static void nextion_log(const char *msg) {
    char cmd[128];
    snprintf(cmd, sizeof(cmd), "tLog.txt=\"%s\"", msg ? msg : "");
    nextion_send_cmd(cmd);
}

void gateway_nextion_log(const char *msg) {
    nextion_log(msg);
}

static void send_hmi_button_value(const char *name, int value) {
    if (!name || name[0] == '\0') return;

    char cmd[96];
    snprintf(cmd, sizeof(cmd), "%s.val=%d", name, value);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "ref %s", name);
    nextion_send_cmd(cmd);
}

static void update_lamp_button_display(int lamp_id, int on) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    int val = on ? 1 : 0;
    if (s_lamp_display_state[lamp_id] == val) return;

    const button_alias_t *alias = find_alias_entry(
        s_lamp_aliases,
        sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]),
        lamp_id
    );

    if (alias) {
        send_hmi_button_value(alias->button, val);
    } else {
        char name[32];
        snprintf(name, sizeof(name), "btLamp%d", lamp_id);
        send_hmi_button_value(name, val);
    }

    s_lamp_display_state[lamp_id] = val;
}

static void update_group_button_display(int group_id, int on) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return;

    int val = on ? 1 : 0;
    if (s_group_display_state[group_id] == val) return;

    const button_alias_t *alias = find_alias_entry(
        s_group_aliases,
        sizeof(s_group_aliases) / sizeof(s_group_aliases[0]),
        group_id
    );

    if (alias) {
        send_hmi_button_value(alias->button, val);
    } else {
        char name[32];
        snprintf(name, sizeof(name), "btGroup%d", group_id);
        send_hmi_button_value(name, val);
    }

    s_group_display_state[group_id] = val;
}

static void invalidate_hmi_state_cache(void) {
    memset(s_lamp_display_state, -1, sizeof(s_lamp_display_state));
    memset(s_group_display_state, -1, sizeof(s_group_display_state));
}

static void refresh_group_button_from_routes(int group_id) {
    lamp_route_t *routes = gw_lamp_routes();
    bool has_lamps = false;
    bool all_on = true;

    gw_routes_lock();
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp = lamp_catalog_ordered_id(order);
        if (lamp < 0) continue;
        if (!routes[lamp].assigned || routes[lamp].group_id != group_id) continue;
        has_lamps = true;
        if (routes[lamp].last_state <= 0) {
            all_on = false;
            break;
        }
    }
    gw_routes_unlock();

    update_group_button_display(group_id, has_lamps && all_on);
}

static void sync_all_hmi_state(void) {
    lamp_route_t *routes = gw_lamp_routes();

    gw_routes_lock();
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp = lamp_catalog_ordered_id(order);
        if (lamp < 0) continue;
        update_lamp_button_display(lamp, routes[lamp].assigned && routes[lamp].last_state > 0);
    }
    gw_routes_unlock();

    for (int group = 0; group < MAX_GROUPS; group++) {
        refresh_group_button_from_routes(group);
    }
}

static void update_room_name_display(const char *name) {
    char cmd[96];
    const char *room = name ? name : "";
    int room_num = atoi(room);

    snprintf(cmd, sizeof(cmd), "tRoomName.txt=\"%s\"", room);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "tRoom.txt=\"%s\"", room);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "nRoom.val=%d", room_num);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "vaRoom.val=%d", room_num);
    nextion_send_cmd(cmd);
}

static void update_time_display(void) {
    time_t now;
    struct tm timeinfo;
    char jam[16];
    char tgl[48];
    char cmd[96];

    time(&now);
    localtime_r(&now, &timeinfo);
    strftime(jam, sizeof(jam), "%H:%M", &timeinfo);
    strftime(tgl, sizeof(tgl), "%A, %d %B %Y", &timeinfo);

    snprintf(cmd, sizeof(cmd), "tJam.txt=\"%s\"", jam);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "tTanggal.txt=\"%s\"", tgl);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "p0.pic=%d", gw_sync_is_wifi_connected() ? WIFI_ICON_PIC_ON : WIFI_ICON_PIC_OFF);
    nextion_send_cmd(cmd);
}

static void update_room_and_time_display(void) {
    char room_name[64];
    gw_store_load_room_name(room_name, sizeof(room_name));
    update_room_name_display(room_name);
    update_time_display();
}

static const char *group_name(int group_id) {
    switch (group_id) {
        case 0: return "Living";
        case 1: return "Kitchen";
        case 2: return "Balkon";
        case 3: return "Master Bath";
        case 4: return "Master Bed";
        case 5: return "Guest Bath";
        case 6: return "Guest Bed";
        default: return "Kosong";
    }
}

static void update_selected_lamp_display(int lamp_id) {
    char cmd[64];

    snprintf(cmd, sizeof(cmd), "nLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "vaLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "vaIndex.val=%d", lamp_id);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "nMapLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "vaMapLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd);
}

static void update_map_fields(const char *role, int node, int pin, int group) {
    char cmd[96];

    snprintf(cmd, sizeof(cmd), "tRole.txt=\"%s\"", role ? role : "");
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "nNode.val=%d", node);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "nPin.val=%d", pin);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "vaGrp.val=%d", group);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "nGrp.val=%d", group);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "nGroup.val=%d", group);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "tGrpName.txt=\"%s\"", group_name(group));
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "tGrp.txt=\"%s\"", group_name(group));
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "tGroup.txt=\"%s\"", group_name(group));
    nextion_send_cmd(cmd);
}

static void clear_map_fields(void) {
    update_map_fields("", 0, 0, -1);
}

static void send_lamp_map_to_lcd(const uint8_t *mac, int lamp_id) {
    lamp_route_t *routes = gw_lamp_routes();

    cJSON *root = cJSON_CreateObject();
    if (!root) return;

    cJSON_AddStringToObject(root, "type", "cfg_resp");
    cJSON_AddStringToObject(root, "resp", "lamp_map");
    cJSON_AddNumberToObject(root, "lamp", lamp_id);

    if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
        cJSON_AddStringToObject(root, "name", lamp_catalog_name(lamp_id));
        cJSON_AddStringToObject(root, "alias", lamp_catalog_alias(lamp_id));
        gw_routes_lock();
        cJSON_AddBoolToObject(root, "assigned", routes[lamp_id].assigned);
        cJSON_AddStringToObject(root, "role", routes[lamp_id].role);
        cJSON_AddNumberToObject(root, "node", routes[lamp_id].node_id);
        cJSON_AddNumberToObject(root, "pin", routes[lamp_id].pin);
        cJSON_AddNumberToObject(root, "group", routes[lamp_id].assigned ? routes[lamp_id].group_id : lamp_catalog_group(lamp_id));
        cJSON_AddNumberToObject(root, "state", routes[lamp_id].last_state);
        gw_routes_unlock();
    } else {
        cJSON_AddBoolToObject(root, "assigned", false);
    }

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (msg) {
        radio_link_send_queued(mac, msg, false);
        cJSON_free(msg);
    }
}

static void send_node_list_to_lcd(const uint8_t *mac) {
    cJSON *root = cJSON_CreateObject();
    if (!root) return;

    cJSON_AddStringToObject(root, "type", "cfg_resp");
    cJSON_AddStringToObject(root, "resp", "node_list");
    cJSON *nodes = cJSON_AddArrayToObject(root, "nodes");

    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;

        cJSON *obj = cJSON_CreateObject();
        cJSON_AddStringToObject(obj, "role", n->role);
        cJSON_AddNumberToObject(obj, "node", n->node_id);
        cJSON_AddBoolToObject(obj, "active", n->active);

        cJSON *mac_arr = cJSON_AddArrayToObject(obj, "mac");
        for (int b = 0; b < 6; b++) {
            cJSON_AddItemToArray(mac_arr, cJSON_CreateNumber(n->mac[b]));
        }

        char mac_text[18];
        snprintf(mac_text, sizeof(mac_text), "%02X:%02X:%02X:%02X:%02X:%02X",
                 n->mac[0], n->mac[1], n->mac[2], n->mac[3], n->mac[4], n->mac[5]);
        cJSON_AddStringToObject(obj, "mac_text", mac_text);
        cJSON_AddItemToArray(nodes, obj);
    }

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (msg) {
        radio_link_send_queued(mac, msg, false);
        cJSON_free(msg);
    }
}

static void send_room_name_to_lcd(const uint8_t *mac) {
    char room_name[64];
    gw_store_load_room_name(room_name, sizeof(room_name));

    cJSON *root = cJSON_CreateObject();
    if (!root) return;

    cJSON_AddStringToObject(root, "type", "cfg_resp");
    cJSON_AddStringToObject(root, "resp", "room_name");
    cJSON_AddStringToObject(root, "name", room_name);

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (msg) {
        radio_link_send_queued(mac, msg, false);
        cJSON_free(msg);
    }
}

static void sync_node_list_to_lcds(void) {
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active || strcmp(n->role, "lcd") != 0) continue;
        radio_link_add_peer(n->mac);
        send_room_name_to_lcd(n->mac);
        send_node_list_to_lcd(n->mac);
    }
}

static void add_mac_array(cJSON *arr, const uint8_t *mac) {
    cJSON *item = cJSON_CreateArray();
    if (!item) return;

    for (int i = 0; i < 6; i++) {
        cJSON_AddItemToArray(item, cJSON_CreateNumber(mac[i]));
    }
    cJSON_AddItemToArray(arr, item);
}

static void send_lcd_allowlist_to_executor(node_entry_t *node) {
    if (!node || !node->active) return;
    if (strcmp(node->role, "dimmer") != 0 && strcmp(node->role, "relay") != 0) return;

    cJSON *root = cJSON_CreateObject();
    if (!root) return;

    cJSON_AddStringToObject(root, "type", "cmd");
    cJSON_AddStringToObject(root, "from", "gw");
    cJSON_AddStringToObject(root, "to", node->role);
    cJSON_AddNumberToObject(root, "id", node->node_id);
    cJSON_AddStringToObject(root, "cmd", "lcd_allow");

    cJSON *lcd = cJSON_AddArrayToObject(root, "lcd");
    int count = 0;
    for (int i = 0; i < gw_node_count() && count < DIGITELS_MAX_LCD_CONTROLLERS; i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active || strcmp(n->role, "lcd") != 0) continue;
        add_mac_array(lcd, n->mac);
        count++;
    }
    cJSON_AddNumberToObject(root, "count", count);

    radio_link_add_peer(node->mac);
    gw_protocol_send_json_with_ack(node->mac, root);
    cJSON_Delete(root);
}

static void sync_lcd_allowlists_to_executors(void) {
    for (int i = 0; i < gw_node_count(); i++) {
        send_lcd_allowlist_to_executor(gw_node_at(i));
    }
}

static void sync_lamp_map_to_lcds(int lamp_id) {
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active || strcmp(n->role, "lcd") != 0) continue;
        radio_link_add_peer(n->mac);
        send_node_list_to_lcd(n->mac);
        send_lamp_map_to_lcd(n->mac, lamp_id);
    }
}

static void sync_all_maps_to_lcds(void) {
    sync_node_list_to_lcds();
    sync_lcd_allowlists_to_executors();
    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp = lamp_catalog_ordered_id(order);
        if (lamp < 0) continue;
        sync_lamp_map_to_lcds(lamp);
    }
}

static void show_lamp_map(int lamp_id) {
    lamp_route_t *routes = gw_lamp_routes();

    if (lamp_id >= 0 && lamp_id < MAX_LAMPS && lamp_catalog_is_active(lamp_id)) {
        s_selected_map_lamp = lamp_id;
    }

    int lamp = s_selected_map_lamp;
    update_selected_lamp_display(lamp);

    if (lamp < 0 || lamp >= MAX_LAMPS) {
        clear_map_fields();
        nextion_log("Lampu KOSONG");
        return;
    }

    gw_routes_lock();
    if (routes[lamp].assigned) {
        update_map_fields(routes[lamp].role, routes[lamp].node_id, routes[lamp].pin, routes[lamp].group_id);
        nextion_log("Map gateway dimuat");
    } else {
        clear_map_fields();
        nextion_log("Lampu KOSONG");
    }
    gw_routes_unlock();
}

static void save_lamp_map(int lamp_id, const char *role, int node_id, int pin, int group_id) {
    lamp_route_t *routes = gw_lamp_routes();
    char role_buf[16] = "";

    if (role) {
        strncpy(role_buf, role, sizeof(role_buf) - 1);
        normalize_role(role_buf);
    }

    if (lamp_id < 0 || lamp_id >= MAX_LAMPS || role_buf[0] == '\0') {
        nextion_log("Map tidak valid");
        return;
    }
    if (strcmp(role_buf, "dimmer") != 0 && strcmp(role_buf, "relay") != 0) {
        nextion_log("Role tidak valid");
        return;
    }

    if (!lamp_catalog_is_active(lamp_id)) {
        nextion_log("Lampu tidak aktif");
        return;
    }

    gw_routes_lock();
    memset(&routes[lamp_id], 0, sizeof(routes[lamp_id]));
    routes[lamp_id].assigned = true;
    strncpy(routes[lamp_id].role, role_buf, sizeof(routes[lamp_id].role) - 1);
    routes[lamp_id].node_id = node_id;
    routes[lamp_id].pin = pin;
    routes[lamp_id].group_id = group_id;

    gw_routes_save_to_store();
    gw_routes_unlock();
    gw_mqtt_publish_lamp_map_state(lamp_id);
    sync_lcd_allowlists_to_executors();
    send_node_admin_command(role, node_id, "status", -1);
    sync_lamp_map_to_lcds(lamp_id);
    show_lamp_map(lamp_id);
    nextion_log("Map gateway tersimpan");
}

static void clear_lamp_map(int lamp_id) {
    lamp_route_t *routes = gw_lamp_routes();
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) {
        nextion_log("Lampu tidak valid");
        return;
    }

    if (!lamp_catalog_is_active(lamp_id)) {
        nextion_log("Lampu tidak aktif");
        return;
    }

    gw_routes_lock();
    memset(&routes[lamp_id], 0, sizeof(routes[lamp_id]));
    gw_routes_save_to_store();
    gw_routes_unlock();
    gw_mqtt_publish_lamp_map_state(lamp_id);
    sync_lamp_map_to_lcds(lamp_id);

    if (s_selected_map_lamp == lamp_id) clear_map_fields();
    nextion_log("Map gateway dihapus");
}

static void clear_all_maps(void) {
    lamp_route_t *routes = gw_lamp_routes();
    gw_routes_lock();
    memset(routes, 0, sizeof(lamp_route_t) * MAX_LAMPS);
    gw_routes_save_to_store();
    gw_routes_unlock();

    for (int order = 0; order < lamp_catalog_count(); order++) {
        int lamp = lamp_catalog_ordered_id(order);
        if (lamp < 0) continue;
        gw_mqtt_publish_lamp_map_state(lamp);
    }

    sync_all_maps_to_lcds();
    clear_map_fields();
    nextion_log("Semua map dihapus");
}

static bool control_lamp_and_sync(int lamp_id, int value) {
    bool ok = gw_control_lamp_virtual(lamp_id, value);
    if (ok) {
        lamp_route_t *routes = gw_lamp_routes();
        gw_routes_lock();
        update_lamp_button_display(lamp_id, routes[lamp_id].last_state > 0);
        if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
            refresh_group_button_from_routes(routes[lamp_id].group_id);
        }
        gw_routes_unlock();
    }
    return ok;
}

static bool control_group_and_sync(int group_id, int value) {
    bool ok = gw_control_group(group_id, value);
    if (ok) {
        lamp_route_t *routes = gw_lamp_routes();
        gw_routes_lock();
        for (int order = 0; order < lamp_catalog_count(); order++) {
            int lamp = lamp_catalog_ordered_id(order);
            if (lamp < 0) continue;
            if (routes[lamp].assigned && routes[lamp].group_id == group_id) {
                update_lamp_button_display(lamp, routes[lamp].last_state > 0);
            }
        }
        gw_routes_unlock();
        refresh_group_button_from_routes(group_id);
    }
    return ok;
}

static bool send_node_admin_command(const char *role, int node_id, const char *cmd_name, int pin) {
    if (!role || !cmd_name) return false;

    int idx = gw_find_node_by_role_id(role, node_id);
    if (idx < 0) return false;

    node_entry_t *node = gw_node_at(idx);
    if (!node || !node->active) return false;

    cJSON *root = cJSON_CreateObject();
    if (!root) return false;

    cJSON_AddStringToObject(root, "type", "cmd");
    cJSON_AddStringToObject(root, "from", "gw");
    cJSON_AddStringToObject(root, "to", role);
    cJSON_AddNumberToObject(root, "id", node_id);
    cJSON_AddStringToObject(root, "cmd", cmd_name);
    if (pin >= 0) cJSON_AddNumberToObject(root, "p", pin);

    radio_link_add_peer(node->mac);
    bool ok = gw_protocol_send_json_with_ack(node->mac, root);
    cJSON_Delete(root);
    return ok;
}

static bool send_node_set_command(const char *role, int node_id, int pin, int value) {
    if (!role || pin < 0) return false;

    char role_buf[16] = "";
    strncpy(role_buf, role, sizeof(role_buf) - 1);
    normalize_role(role_buf);
    if (strcmp(role_buf, "dimmer") != 0 && strcmp(role_buf, "relay") != 0) return false;

    int idx = gw_find_node_by_role_id(role_buf, node_id);
    if (idx < 0) return false;

    node_entry_t *node = gw_node_at(idx);
    if (!node || !node->active) return false;

    cJSON *root = cJSON_CreateObject();
    if (!root) return false;

    cJSON_AddStringToObject(root, "type", "cmd");
    cJSON_AddStringToObject(root, "from", "gw");
    cJSON_AddStringToObject(root, "to", role_buf);
    cJSON_AddNumberToObject(root, "id", node_id);
    cJSON_AddStringToObject(root, "cmd", "set");
    cJSON_AddNumberToObject(root, "p", pin);
    cJSON_AddNumberToObject(root, "v", value);

    radio_link_add_peer(node->mac);
    bool ok = gw_protocol_send_json_with_ack(node->mac, root);
    cJSON_Delete(root);

    if (ok) {
        int lamp = gw_find_lamp_by_role_node_pin(role_buf, node_id, pin);
        if (lamp >= 0 && lamp < MAX_LAMPS) {
            lamp_route_t *routes = gw_lamp_routes();
            int group_id;
            gw_routes_lock();
            routes[lamp].last_state = value;
            group_id = routes[lamp].group_id;
            gw_routes_unlock();
            update_lamp_button_display(lamp, value > 0);
            refresh_group_button_from_routes(group_id);
            gw_mqtt_publish_lamp_state(lamp, value);
        }
    }
    return ok;
}

static bool send_lamp_admin_command(int lamp_id, const char *cmd_name) {
    lamp_route_t *routes = gw_lamp_routes();
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS || !lamp_catalog_is_active(lamp_id)) return false;

    int pin = -1;
    int node_id = 0;
    char role[sizeof(routes[lamp_id].role)] = "";

    gw_routes_lock();
    if (!routes[lamp_id].assigned) {
        gw_routes_unlock();
        return false;
    }
    if (strcmp(cmd_name, "pair") == 0 || strcmp(cmd_name, "unpair") == 0) {
        pin = routes[lamp_id].pin;
    }
    node_id = routes[lamp_id].node_id;
    strncpy(role, routes[lamp_id].role, sizeof(role) - 1);
    gw_routes_unlock();

    return send_node_admin_command(role, node_id, cmd_name, pin);
}

static void handle_nextion_command(const char *str) {
    if (!str) return;

    ESP_LOGI(TAG, "Nextion: %s", str);

    if (strncmp(str, "prh ", 4) == 0) {
        int id = atoi(str + 4);
        if (id == 900) {
            show_lamp_map(s_selected_map_lamp);
        } else if (id == 901) {
            clear_all_maps();
        } else if (id == 902) {
            sync_all_maps_to_lcds();
            show_lamp_map(s_selected_map_lamp);
            nextion_log("Mapping disinkronkan");
        } else if (id >= 100 && id < 100 + MAX_LAMPS) {
            int lamp = id - 100;
            nextion_log(control_lamp_and_sync(lamp, 254) ? "Lampu dikirim" : "Lampu gagal");
        } else if (id >= 200 && id < 200 + MAX_GROUPS) {
            int group = id - 200;
            nextion_log(control_group_and_sync(group, 254) ? "Group dikirim" : "Group gagal");
        } else if (id == 302) {
            nextion_log(control_group_and_sync(0, 254) ? "Living dikirim" : "Living gagal");
        } else if (id == 303) {
            nextion_log(control_group_and_sync(1, 254) ? "Kitchen dikirim" : "Kitchen gagal");
        }
        return;
    }

    if (strncmp(str, "CMD:", 4) != 0) return;

    char buf[160];
    strncpy(buf, str + 4, sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';

    char *token = strtok(buf, ":");
    if (!token) return;

    if (strcmp(token, "GWPAIR") == 0 ||
        strcmp(token, "NODEPAIR") == 0) {
        gw_protocol_request_pairing(true);
        nextion_log("Pairing gateway dibuka");
        return;
    }

    if (strcmp(token, "LCDPAIR") == 0) {
        gw_protocol_request_pairing(true);
        nextion_log("Pairing LCD dibuka");
        return;
    }

    if (strcmp(token, "GETMAPS") == 0 ||
        strcmp(token, "MAPPING") == 0 ||
        strcmp(token, "LOADMAPS") == 0 ||
        strcmp(token, "MAPLOAD") == 0 ||
        strcmp(token, "LOAD_MAPPING") == 0 ||
        strcmp(token, "GET_MAPPING") == 0 ||
        strcmp(token, "NODELIST") == 0) {
        sync_all_maps_to_lcds();
        show_lamp_map(s_selected_map_lamp);
        nextion_log("Mapping disinkronkan");
        return;
    }

    if (strcmp(token, "LAMP") == 0) {
        char *lamp_str = strtok(NULL, ":");
        int lamp = lamp_str ? parse_id_or_catalog(lamp_str) : -1;
        if (lamp >= 0 && lamp < MAX_LAMPS && lamp_catalog_is_active(lamp)) {
            lamp_route_t *routes = gw_lamp_routes();
            gw_routes_lock();
            int value = routes[lamp].last_state > 0 ? 0 : 255;
            gw_routes_unlock();
            nextion_log(control_lamp_and_sync(lamp, value) ? "Lampu dikirim" : "Lampu gagal");
        } else {
            nextion_log("Lampu tidak valid");
        }
        return;
    }

    if (strcmp(token, "LAMP_SET") == 0) {
        char *lamp_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        int lamp = lamp_str ? parse_id_or_catalog(lamp_str) : -1;
        if (lamp >= 0 && lamp < MAX_LAMPS && val_str) {
            int value = atoi(val_str) > 0 ? 255 : 0;
            nextion_log(control_lamp_and_sync(lamp, value) ? "Lampu dikirim" : "Lampu gagal");
        } else {
            nextion_log("Lampu tidak valid");
        }
        return;
    }

    if (strcmp(token, "GROUP") == 0) {
        char *group_str = strtok(NULL, ":");
        int group = parse_group_id(group_str, 0);
        if (group >= 0 && group < MAX_GROUPS) {
            nextion_log(control_group_and_sync(group, 254) ? "Group dikirim" : "Group gagal");
        } else {
            nextion_log("Group tidak valid");
        }
        return;
    }

    if (strcmp(token, "GROUP_SET") == 0) {
        char *group_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        int group = parse_group_id(group_str, 0);
        if (group >= 0 && group < MAX_GROUPS && val_str) {
            int value = atoi(val_str) > 0 ? 255 : 0;
            nextion_log(control_group_and_sync(group, value) ? "Group dikirim" : "Group gagal");
        } else {
            nextion_log("Group tidak valid");
        }
        return;
    }

    if (strcmp(token, "DIM") == 0) {
        char *target = strtok(NULL, ":");
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (target && id_str && val_str && strcmp(target, "GROUP") == 0) {
            int group = parse_group_id(id_str, 0);
            nextion_log(control_group_and_sync(group, atoi(val_str)) ? "Dim group dikirim" : "Dim group gagal");
        } else if (id_str && val_str) {
            int lamp = parse_id_or_catalog(id_str);
            nextion_log(control_lamp_and_sync(lamp, atoi(val_str)) ? "Dim lampu dikirim" : "Dim lampu gagal");
        } else {
            nextion_log("Dim tidak valid");
        }
        return;
    }

    if (strcmp(token, "SLIDER") == 0 || strcmp(token, "SLIDER_RAW") == 0) {
        char *mode_str = strtok(NULL, ":");
        char *group_str = strtok(NULL, ":");
        if (!mode_str || !group_str) {
            nextion_log("Slider tidak valid");
            return;
        }

        int mode = atoi(mode_str);
        if (strcmp(token, "SLIDER_RAW") == 0) {
            if (mode < 25) mode = 0;
            else if (mode > 75) mode = 2;
            else mode = 1;
        }

        int value = slider_mode_to_value(mode);
        int sent_count = 0;
        while (group_str) {
            int group = parse_group_id(group_str, 0);
            if (group >= 0 && group < MAX_GROUPS &&
                slider_group_tx_allowed(group, value) &&
                control_group_and_sync(group, value)) {
                sent_count++;
            }
            group_str = strtok(NULL, ":");
        }
        nextion_log(sent_count > 0 ? "Slider dikirim" : "Slider gagal");
        return;
    }

    if (strcmp(token, "CH") == 0 ||
        strcmp(token, "CHANNEL") == 0 ||
        strcmp(token, "TESTCH") == 0 ||
        strcmp(token, "CH_SET") == 0 ||
        strcmp(token, "CHANNEL_SET") == 0 ||
        strcmp(token, "NODE_SET") == 0 ||
        strcmp(token, "CH_ON") == 0 ||
        strcmp(token, "CH_OFF") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *pin = strtok(NULL, ":");
        char *val = strtok(NULL, ":");

        char role_buf[16] = "";
        int node_id = 0;
        int channel = -1;
        int value = 254;

        if (role && node && pin) {
            strncpy(role_buf, role, sizeof(role_buf) - 1);
            normalize_role(role_buf);
            node_id = atoi(node);
            channel = atoi(pin);
        } else {
            lamp_route_t *routes = gw_lamp_routes();
            gw_routes_lock();
            if (s_selected_map_lamp >= 0 && s_selected_map_lamp < MAX_LAMPS &&
                routes[s_selected_map_lamp].assigned) {
                strncpy(role_buf, routes[s_selected_map_lamp].role, sizeof(role_buf) - 1);
                node_id = routes[s_selected_map_lamp].node_id;
                channel = routes[s_selected_map_lamp].pin;
            }
            gw_routes_unlock();
        }

        if (strcmp(token, "CH_ON") == 0) {
            value = 255;
        } else if (strcmp(token, "CH_OFF") == 0) {
            value = 0;
        } else if (val) {
            value = atoi(val);
            if (value > 0 && value <= 1) value = 255;
        }

        if (value == 254) {
            int lamp = gw_find_lamp_by_role_node_pin(role_buf, node_id, channel);
            if (lamp >= 0 && lamp < MAX_LAMPS) {
                lamp_route_t *routes = gw_lamp_routes();
                gw_routes_lock();
                value = routes[lamp].last_state > 0 ? 0 : 255;
                gw_routes_unlock();
            } else {
                value = 255;
            }
        }

        bool ok = send_node_set_command(role_buf, node_id, channel, value);
        if (ok) {
            char msg[64];
            snprintf(msg, sizeof(msg), "CH %s:%d.%d v=%d", role_buf, node_id, channel, value);
            nextion_log(msg);
        } else {
            nextion_log("CH set gagal");
        }
        return;
    }

    if (strcmp(token, "PAIR") == 0 || strcmp(token, "RFPAIR") == 0 || strcmp(token, "PAIRRF") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *pin = strtok(NULL, ":");
        bool ok;
        if (role && node) {
            ok = send_node_admin_command(role, atoi(node), "pair", pin ? atoi(pin) : -1);
        } else {
            ok = send_lamp_admin_command(s_selected_map_lamp, "pair");
        }
        nextion_log(ok ? "Pair RF dikirim" : "Pair RF gagal");
        return;
    }

    if (strcmp(token, "UNPAIR") == 0 || strcmp(token, "RFUNPAIR") == 0 || strcmp(token, "UNPAIRRF") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *pin = strtok(NULL, ":");
        bool ok;
        if (role && node) {
            ok = send_node_admin_command(role, atoi(node), pin ? "unpair" : "unpair_all", pin ? atoi(pin) : -1);
        } else {
            ok = send_lamp_admin_command(s_selected_map_lamp, "unpair");
        }
        nextion_log(ok ? "Unpair RF dikirim" : "Unpair RF gagal");
        return;
    }

    if (strcmp(token, "RESET") == 0 || strcmp(token, "RESET_NODE") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        bool ok;
        if (role && node) {
            ok = send_node_admin_command(role, atoi(node), "reset", -1);
        } else {
            ok = send_lamp_admin_command(s_selected_map_lamp, "reset");
        }
        nextion_log(ok ? "Reset node dikirim" : "Reset node gagal");
        return;
    }

    if (strcmp(token, "MAPSEL") == 0 ||
        strcmp(token, "SELECTMAP") == 0 ||
        strcmp(token, "SELECT_LAMP") == 0 ||
        strcmp(token, "GETMAP") == 0) {
        char *lamp_str = strtok(NULL, ":");
        int lamp = lamp_str ? parse_id_or_catalog(lamp_str) : s_selected_map_lamp;
        show_lamp_map(lamp);
        return;
    }

    if (strcmp(token, "MAP") == 0) {
        char *lamp_str = strtok(NULL, ":");
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *pin = strtok(NULL, ":");
        char *group = strtok(NULL, ":");

        if (!lamp_str) {
            sync_all_maps_to_lcds();
            show_lamp_map(s_selected_map_lamp);
            return;
        }

        int lamp = parse_id_or_catalog(lamp_str);
        if (!role && !node && !pin && !group) {
            show_lamp_map(lamp);
            return;
        }

        if (role && node && pin) {
            int group_id = group ? parse_group_id(group, lamp) : lamp_catalog_group(lamp);
            save_lamp_map(lamp, role, atoi(node), atoi(pin), group_id);
            return;
        }
    }

    if (strcmp(token, "UNMAP") == 0) {
        char *lamp_str = strtok(NULL, ":");
        int lamp = lamp_str ? parse_id_or_catalog(lamp_str) : s_selected_map_lamp;
        clear_lamp_map(lamp);
        return;
    }

    if (strcmp(token, "CLEAR_MAPS") == 0 ||
        strcmp(token, "CLEAR_ALL_MAPS") == 0 ||
        strcmp(token, "UNMAP_ALL") == 0) {
        clear_all_maps();
        return;
    }

    nextion_log("CMD gateway tidak valid");
}

static void dispatch_ascii(uint8_t *data, int *index) {
    if (*index <= 0) return;
    data[*index] = '\0';
    handle_nextion_command((char *)data);
    *index = 0;
}

static void nextion_rx_task(void *arg) {
    (void)arg;

    uint8_t *data = malloc(NEXTION_RX_BUF_SIZE);
    int index = 0;
    if (!data) {
        ESP_LOGE(TAG, "RX buffer gagal dialokasi");
        vTaskDelete(NULL);
        return;
    }

    while (1) {
        int len = uart_read_bytes(NEXTION_UART_NUM, data + index, 1, pdMS_TO_TICKS(100));
        if (len <= 0) continue;

        if ((data[index] == '\n' || data[index] == '\r') && index > 0) {
            dispatch_ascii(data, &index);
            continue;
        }

        index++;

        if (index >= 3 &&
            data[index - 1] == 0xFF &&
            data[index - 2] == 0xFF &&
            data[index - 3] == 0xFF) {
            if (index >= 5 && data[0] == 0x66) {
                invalidate_hmi_state_cache();
                sync_all_hmi_state();
                update_room_and_time_display();
                show_lamp_map(s_selected_map_lamp);
            } else if (data[0] >= 0x20 && data[0] <= 0x7E) {
                data[index - 3] = '\0';
                handle_nextion_command((char *)data);
            }
            index = 0;
        }

        if (index >= NEXTION_RX_BUF_SIZE - 1) {
            index = 0;
        }
    }
}

static void nextion_display_task(void *arg) {
    (void)arg;
    TickType_t last_info = 0;

    while (1) {
        sync_all_hmi_state();

        TickType_t now = xTaskGetTickCount();
        if (last_info == 0 || now - last_info >= pdMS_TO_TICKS(30000)) {
            update_room_and_time_display();
            last_info = now;
        }

        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

void gateway_nextion_start(void) {
    invalidate_hmi_state_cache();
    memset(s_slider_last_value, -1, sizeof(s_slider_last_value));

    uart_config_t uart_config = {
        .baud_rate = NEXTION_BAUD_RATE,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    if (uart_param_config(NEXTION_UART_NUM, &uart_config) != ESP_OK) {
        ESP_LOGE(TAG, "uart_param_config gagal");
        return;
    }

    if (uart_set_pin(NEXTION_UART_NUM,
                     DIGITELS_LCD_NEXTION_TX_PIN,
                     DIGITELS_LCD_NEXTION_RX_PIN,
                     UART_PIN_NO_CHANGE,
                     UART_PIN_NO_CHANGE) != ESP_OK) {
        ESP_LOGE(TAG, "uart_set_pin gagal");
        return;
    }

    if (uart_driver_install(NEXTION_UART_NUM, NEXTION_RX_BUF_SIZE * 2, 0, 0, NULL, 0) != ESP_OK) {
        ESP_LOGE(TAG, "uart_driver_install gagal");
        return;
    }

    s_nextion_ready = true;
    gw_protocol_set_hmi_log_callback(gateway_nextion_log);
    xTaskCreate(nextion_rx_task, "gw_nextion_rx", 4096, NULL, 5, NULL);
    xTaskCreate(nextion_display_task, "gw_nextion_ui", 3072, NULL, 3, NULL);
    update_room_and_time_display();
    sync_all_hmi_state();
    nextion_log("Gateway siap");
    ESP_LOGI(TAG, "Nextion gateway aktif TX=%d RX=%d",
             DIGITELS_LCD_NEXTION_TX_PIN,
             DIGITELS_LCD_NEXTION_RX_PIN);
}
