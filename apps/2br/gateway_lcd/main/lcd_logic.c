#include "esp_log.h"
#include "esp_wifi.h"
#include "radio_link.h"
#include "nextion_uart.h"
#include "driver/uart.h"
#include "cJSON.h"
#include "lcd_store.h"
#include "digitels_config.h"
#include "digitels_power.h"
#include "digitels_ota.h"
#include "gateway_protocol.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_sync.h"
#include "proto.h"
#include "proto_defs.h"
#include "lamp_catalog.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_crt_bundle.h"
#include "esp_err.h"
#include "esp_http_client.h"
#include "esp_random.h"
#include "esp_system.h"
#include "driver/gpio.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <time.h>

#ifndef CONFIG_DIGITELS_NODE_ID
#define CONFIG_DIGITELS_NODE_ID DIGITELS_DEFAULT_LCD_NODE_ID
#endif

#define SLIDER_MIDDLE_VALUE 128
#define LCD_ACK_TIMEOUT_MS 350
#define LCD_ACK_RETRY_MAX 3
#define LCD_SLIDER_THROTTLE_MS 120
#define HMI_CMD_LAMP_BASE 100
#define HMI_CMD_GROUP_BASE 200
#define WIFI_ICON_PIC_OFF 14
#define WIFI_ICON_PIC_ON 15
#define ROOM_ICON_PIC_GUEST 30
#define ROOM_ICON_PIC_MASTER 31
#define HMI_CMD_ROOM_MASTER 300
#define HMI_CMD_ROOM_GUEST 301
#define HMI_CMD_ROOM_GROUP_BATH 302
#define HMI_CMD_ROOM_GROUP_BED 303
#define HMI_CMD_ROOM_BATH_CEIL 310
#define HMI_CMD_ROOM_BATH_WALL 311
#define HMI_CMD_ROOM_BATH_BLUR 312
#define HMI_CMD_ROOM_BED_CEIL 320
#define HMI_CMD_ROOM_BED_TRACK 321
#define HMI_CMD_ROOM_BED_WALL 322
#define HMI_CMD_ROOM_BED_HEAD 323
#define HMI_CMD_ROOM_BED_SYMPHONY 324
#define HMI_CMD_SYNC 900
#define HMI_CMD_CLEAR_ALL_MAPS 901
#define HMI_CMD_RESET_PAIRED_NODES 902
#define HMI_CMD_REQUEST_GATEWAY_MAPS 903
#define NEXTION_OTA_CHUNK_SIZE 4096
#define NEXTION_OTA_TASK_STACK 8192
// Use 115200 - same as ESPNexUpload library which works!
#define NEXTION_OTA_BAUD 115200
#define NEXTION_OTA_HTTP_RETRY_MAX 5
#define LCD_PAIRING_BUTTON_GPIO GPIO_NUM_0
#define LCD_PAIRING_BUTTON_HOLD_MS 2000
#define LCD_PAIRING_BUTTON_STACK 3072
#define LCD_HELLO_REFRESH_MS 30000UL

static const char *TAG = "lcd_logic";
#define COMPACT_FROM_LCD 1
#define COMPACT_FROM_GW 2
#define COMPACT_ROLE_RELAY 1
#define COMPACT_ROLE_DIMMER 2
static uint8_t s_gw_mac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF}; 
static bool s_gw_paired = false;
static bool s_gw_pairing_mode = false;
static uint32_t s_gw_pairing_timeout = 0;
static uint8_t s_current_channel = 1;
static digitels_lcd_zone_t s_lcd_zone = DIGITELS_LCD_ZONE_MASTER;
static node_entry_t s_nodes[MAX_NODE];
static int s_node_count = 0;
static lamp_route_t s_routes[MAX_LAMPS];
static int8_t s_lamp_display_state[MAX_LAMPS];
static int8_t s_group_display_state[MAX_GROUPS];
static bool s_lamp_ui_pending[MAX_LAMPS];
static portMUX_TYPE s_lamp_ui_mux = portMUX_INITIALIZER_UNLOCKED;
static TaskHandle_t s_lamp_ui_task_handle = NULL;
static bool s_room_context_master = true;
static bool s_node_pairing_mode = false;
static uint32_t s_node_pairing_timeout = 0;
static uint16_t s_lcd_msg_counter = 1;
static bool s_nextion_ota_running = false;
static bool s_nextion_ready = false;
static bool s_integrated_gateway = false;
static uint32_t s_last_hello_ms = 0;

typedef struct {
    char url[256];
    char type[16];
    int node_id;
} nextion_ota_job_t;

typedef struct {
    esp_http_client_handle_t client;
    int content_length;
} nextion_http_stream_t;
static int s_pending_load_map_lamp = -1;
static int s_selected_map_lamp = 0;
static uint32_t s_slider_last_send_ms[MAX_GROUPS];
static int s_slider_last_value[MAX_GROUPS];
static bool s_slider_last_sent_valid[MAX_GROUPS];

typedef struct {
    bool used;
    uint16_t id;
    uint8_t mac[6];
    char msg[256];
    char coalesce_key[64];
    uint32_t last_send_ms;
    uint32_t next_retry_ms;
    uint8_t retry;
    bool urgent;
} lcd_pending_cmd_t;

static lcd_pending_cmd_t s_pending[MAX_PENDING];

static void nextion_log(const char *msg);
static void lamp_ui_task(void *arg);
void lcd_logic_post_log(const char *msg);
static void update_map_fields_display(const char *role, int node, int pin, int group);
static void start_gateway_pairing_from_lcd(void);
static void send_hello_packet(void);
static void clear_all_local_maps(void);

static int lcd_node_id(void) {
    return digitels_config_get_node_id(CONFIG_DIGITELS_NODE_ID);
}

typedef struct {
    const char *alias;
    const char *button;
    int id;
} button_alias_t;

static const button_alias_t s_lamp_aliases[] = {
    // === LIVING (Group 0) ===
    {"Entrance",                  "btEntrance",              0},
    {"LivTrack",                  "btLivTrack",              1},
    {"LivCeil",                   "btLivCeil",              2},
    {"LivWall",                   "btLivWall",              3},
    {"SymphonyLiving",            "btSymphonyLiving",       4},

    // === KITCHEN / DINING (Group 1) ===
    {"LivDine",                   "btLivDine",              5},
    {"KitTrackDining",            "btKitTrackDining",       6},
    {"KitPend",                   "btKitPend",              7},
    {"KitCeil",                   "btKitCeil",              8},
    {"KitWall",                   "btKitWall",              9},

    // === BALKON (Group 2) ===
    {"BalCeil",                   "btBalCeil",             10},
    {"BalStor",                   "btBalStor",             11},

    // === MASTER BATH (Group 3) ===
    {"MBathCeil",                 "btMBathCeil",           12},
    {"MBathWall",                 "btMBathWall",           13},
    {"MBathBlur",                 "btMBathBlur",           14},

    // === MASTER BEDROOM (Group 4) ===
    {"MBedCeil",                  "btMBedCeil",           15},
    {"MBedTrack",                 "btMBedTrack",           16},
    {"MBedWall",                  "btMBedWall",           17},
    {"MBedHead",                  "btMBedHead",           18},
    {"SymphonyMasterBedroom",     "btSymphonyMasterBedroom",19},

    // === GUEST BATH (Group 5) ===
    {"GBathCeil",                 "btGBathCeil",          20},
    {"GBathWall",                 "btGBathWall",          21},
    {"GBathBlur",                 "btGBathBlur",          22},

    // === GUEST BEDROOM (Group 6) ===
    {"GBedCeil",                  "btGBedCeil",           23},
    {"GBedTrack",                 "btGBedTrack",           24},
    {"GBedWall",                  "btGBedWall",           25},
    {"GBedHead",                  "btGBedHead",           26},
    {"SymphonyGuestBedroom",      "btSymphonyGuestBedroom",27},
};

static const button_alias_t s_group_aliases[] = {
    {"Living", "btGrpLiving", 0},
    {"Kitchen", "btGrpKitchen", 1},
    {"Balkon", "btGrpBalkon", 2},
    {"MBath", "btGrpMBath", 3},
    {"M.Bath", "btGrpMBath", 3},
    {"MasterBath", "btGrpMBath", 3},
    {"MBed", "btGrpMBed", 4},
    {"M.Bed", "btGrpMBed", 4},
    {"MasterBed", "btGrpMBed", 4},
    {"GBath", "btGrpGBath", 5},
    {"G.Bath", "btGrpGBath", 5},
    {"GuestBath", "btGrpGBath", 5},
    {"GBed", "btGrpGBed", 6},
    {"G.Bed", "btGrpGBed", 6},
    {"GuestBed", "btGrpGBed", 6},
    {"LIV", "btGrpLiving", 0},
    {"KIT", "btGrpKitchen", 1},
    {"BAL", "btGrpBalkon", 2},
    {"MBA", "btGrpMBath", 3},
    {"MBR", "btGrpMBed", 4},
    {"GBA", "btGrpGBath", 5},
    {"GBR", "btGrpGBed", 6},
    {"GrpLiving", "btGrpLiving", 0},
    {"GrpKitchen", "btGrpKitchen", 1},
    {"GrpBalkon", "btGrpBalkon", 2},
    {"GrpMBath", "btGrpMBath", 3},
    {"GrpMBed", "btGrpMBed", 4},
    {"GrpGBath", "btGrpGBath", 5},
    {"GrpGBed", "btGrpGBed", 6},
};

static const char *s_group_display_names[MAX_GROUPS] = {
    "Living",
    "Kitchen",
    "Balkon",
    "M.Bath",
    "M.Bed",
    "G.Bath",
    "G.Bed",
};

static bool str_eq_any3(const char *value, const char *a, const char *b, const char *c) {
    if (!value) return false;
    return (a && strcmp(value, a) == 0) ||
           (b && strcmp(value, b) == 0) ||
           (c && strcmp(value, c) == 0);
}

static bool is_room_bath_alias(const char *value) {
    return str_eq_any3(value, "RoomBath", "Bath", "btRoomBath");
}

static bool is_room_bed_alias(const char *value) {
    return str_eq_any3(value, "RoomBed", "Bed", "btRoomBed");
}

static bool is_room_bath_ceil_alias(const char *value) {
    return str_eq_any3(value, "RoomBathCeil", "BathCeil", "btRoomBathCeil");
}

static bool is_room_bath_wall_alias(const char *value) {
    // "btRoombathWall" adalah typo yang dipakai di desain Nextion
    return str_eq_any3(value, "RoomBathWall", "BathWall", "btRoomBathWall") ||
           (value && strcmp(value, "btRoombathWall") == 0);
}

static bool is_room_bath_blur_alias(const char *value) {
    return str_eq_any3(value, "RoomBathBlur", "BathBlur", "btRoomBathBlur");
}

static bool is_room_bed_ceil_alias(const char *value) {
    return str_eq_any3(value, "RoomBedCeil", "BedCeil", "btRoomBedCeil");
}

static bool is_room_bed_track_alias(const char *value) {
    return str_eq_any3(value, "RoomBedTrack", "BedTrack", "btRoomBedTrack");
}

static bool is_room_bed_wall_alias(const char *value) {
    return str_eq_any3(value, "RoomBedWall", "BedWall", "btRoomBedWall");
}

static bool is_room_bed_head_alias(const char *value) {
    return str_eq_any3(value, "RoomBedHead", "BedHead", "btRoomBedHead");
}

static bool is_room_bed_symphony_alias(const char *value) {
    return str_eq_any3(value, "RoomSymphony", "Symphony", "btRoomSymphony");
}

// Lampu halaman kamar 2BR.
//
// id diambil dari katalog (components/common_protocol/lamp_catalog.c) - bukan
// angka hardcode - supaya mapping HMI otomatis ikut saat katalog berubah.
//   Master Bath (group 3): MBathCeil/MBathWall/MBathBlur
//   Master Bed  (group 4): MBedCeil/MBedTrack/MBedWall/MBedHead/SymphonyMasterBedroom
//   Guest  Bath (group 5): GBathCeil/GBathWall/GBathBlur
//   Guest  Bed  (group 6): GBedCeil/GBedTrack/GBedWall/GBedHead/SymphonyGuestBedroom
typedef struct {
    int bath_ceil;
    int bath_wall;
    int bath_blur;
    int bed_ceil;
    int bed_track;
    int bed_wall;
    int bed_head;
    int bed_symphony;
} room_lamp_ids_t;

// Default -1 supaya tidak salah match kalau init_room_lamp_ids() belum jalan.
static room_lamp_ids_t s_master_room_lamps = {
    -1, -1, -1, -1, -1, -1, -1, -1
};
static room_lamp_ids_t s_guest_room_lamps = {
    -1, -1, -1, -1, -1, -1, -1, -1
};

static room_lamp_ids_t room_lamp_ids_from_catalog(const char *bath_ceil,
                                                   const char *bath_wall,
                                                   const char *bath_blur,
                                                   const char *bed_ceil,
                                                   const char *bed_track,
                                                   const char *bed_wall,
                                                   const char *bed_head,
                                                   const char *bed_symphony) {
    room_lamp_ids_t ids;
    ids.bath_ceil = lamp_catalog_find_id(bath_ceil);
    ids.bath_wall = lamp_catalog_find_id(bath_wall);
    ids.bath_blur = lamp_catalog_find_id(bath_blur);
    ids.bed_ceil = lamp_catalog_find_id(bed_ceil);
    ids.bed_track = lamp_catalog_find_id(bed_track);
    ids.bed_wall = lamp_catalog_find_id(bed_wall);
    ids.bed_head = lamp_catalog_find_id(bed_head);
    ids.bed_symphony = lamp_catalog_find_id(bed_symphony);
    return ids;
}

static void init_room_lamp_ids(void) {
    s_master_room_lamps = room_lamp_ids_from_catalog(
        "MBathCeil", "MBathWall", "MBathBlur",
        "MBedCeil", "MBedTrack", "MBedWall", "MBedHead", "SymphonyMasterBedroom");
    s_guest_room_lamps = room_lamp_ids_from_catalog(
        "GBathCeil", "GBathWall", "GBathBlur",
        "GBedCeil", "GBedTrack", "GBedWall", "GBedHead", "SymphonyGuestBedroom");
}

static const room_lamp_ids_t *room_lamp_ids_for_zone(bool guest_zone) {
    return guest_zone ? &s_guest_room_lamps : &s_master_room_lamps;
}

// Lampu yang tampil di halaman kamar (bukan tombol utama).
static bool is_room_lamp_id(int lamp_id, const room_lamp_ids_t *ids) {
    if (!ids) return false;
    return lamp_id == ids->bath_ceil || lamp_id == ids->bath_wall ||
           lamp_id == ids->bath_blur || lamp_id == ids->bed_ceil ||
           lamp_id == ids->bed_track || lamp_id == ids->bed_wall ||
           lamp_id == ids->bed_head || lamp_id == ids->bed_symphony;
}

static const button_alias_t *find_alias_entry(const button_alias_t *aliases, int count, int id) {
    for (int i = 0; i < count; i++) {
        if (aliases[i].id == id) return &aliases[i];
    }
    return NULL;
}

static int parse_alias_id(const button_alias_t *aliases, int count, const char *value) {
    if (!value) return -1;

    for (int i = 0; i < count; i++) {
        if (strcmp(value, aliases[i].alias) == 0 ||
            strcmp(value, aliases[i].button) == 0) {
            return aliases[i].id;
        }
    }

    char *end = NULL;
    long parsed = strtol(value, &end, 10);
    if (end && *end == '\0') return (int)parsed;

    return -1;
}

static int parse_group_id(const char *value) {
    if (is_room_bath_alias(value)) return s_room_context_master ? 3 : 5;
    if (is_room_bed_alias(value)) return s_room_context_master ? 4 : 6;

    return parse_alias_id(s_group_aliases, sizeof(s_group_aliases) / sizeof(s_group_aliases[0]), value);
}

static int parse_lamp_id(const char *value) {
    // Lampu halaman kamar mengikuti konteks room yang sedang tampil.
    const room_lamp_ids_t *ids = room_lamp_ids_for_zone(!s_room_context_master);
    if (is_room_bath_ceil_alias(value)) return ids->bath_ceil;
    if (is_room_bath_wall_alias(value)) return ids->bath_wall;
    if (is_room_bath_blur_alias(value)) return ids->bath_blur;
    if (is_room_bed_ceil_alias(value)) return ids->bed_ceil;
    if (is_room_bed_track_alias(value)) return ids->bed_track;
    if (is_room_bed_wall_alias(value)) return ids->bed_wall;
    if (is_room_bed_head_alias(value)) return ids->bed_head;
    if (is_room_bed_symphony_alias(value)) return ids->bed_symphony;

    int lamp_id = parse_alias_id(s_lamp_aliases, sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]), value);
    if (lamp_id >= 0) return lamp_id;
    return lamp_catalog_find_id(value);
}

static int room_group_id_from_hmi(int id) {
    if (id == HMI_CMD_ROOM_GROUP_BATH) return s_room_context_master ? 3 : 5;
    if (id == HMI_CMD_ROOM_GROUP_BED) return s_room_context_master ? 4 : 6;
    return -1;
}

static int room_lamp_id_from_hmi(int id) {
    // Lampu halaman kamar mengikuti konteks room yang sedang tampil.
    const room_lamp_ids_t *ids = room_lamp_ids_for_zone(!s_room_context_master);
    if (id == HMI_CMD_ROOM_BATH_CEIL) return ids->bath_ceil;
    if (id == HMI_CMD_ROOM_BATH_WALL) return ids->bath_wall;
    if (id == HMI_CMD_ROOM_BATH_BLUR) return ids->bath_blur;
    if (id == HMI_CMD_ROOM_BED_CEIL) return ids->bed_ceil;
    if (id == HMI_CMD_ROOM_BED_TRACK) return ids->bed_track;
    if (id == HMI_CMD_ROOM_BED_WALL) return ids->bed_wall;
    if (id == HMI_CMD_ROOM_BED_HEAD) return ids->bed_head;
    if (id == HMI_CMD_ROOM_BED_SYMPHONY) return ids->bed_symphony;
    return -1;
}

static bool lcd_group_allowed(int group_id) {
    if (s_integrated_gateway) return true;
    if (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST) {
        return group_id == 5 || group_id == 6;
    }
    return group_id == 3 || group_id == 4;
}

static bool lcd_lamp_allowed(int lamp_id) {
    if (s_integrated_gateway) return true;
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return false;
    // Allow all lamps regardless of their group - the zone restriction is for display only
    // Lamp buttons should always be controllable
    return true;
}

static const char *group_display_name(int group_id) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return "Kosong";
    return s_group_display_names[group_id];
}

static void sync_all_hmi_state(void);
static void clear_map_fields_display(void);
static void show_selected_lamp_map(int lamp_id);
static void update_lamp_button_display(int lamp_id, int on);
static void update_group_button_display(int group_id, int on);

static void send_hmi_button_value(const char *name, int value) {
    if (!name || name[0] == '\0') return;

    char cmd_buf[96];
    snprintf(cmd_buf, sizeof(cmd_buf), "%s.val=%d", name, value);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "ref %s", name);
    nextion_send_cmd(cmd_buf);
}

static void send_hmi_picture_value(const char *name, int pic) {
    if (!name || name[0] == '\0') return;

    char cmd_buf[96];
    snprintf(cmd_buf, sizeof(cmd_buf), "%s.pic=%d", name, pic);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "ref %s", name);
    nextion_send_cmd(cmd_buf);
}

static const char *lcd_zone_label(void) {
    return s_lcd_zone == DIGITELS_LCD_ZONE_GUEST ? "Guest" : "Master";
}

static void update_room_context_display(void) {
    char cmd_buf[96];
    static const char *room_picture_fields[] = {"pRoom", "pProfile", "pZone", "pRoomIcon"};
    int room_pic = s_lcd_zone == DIGITELS_LCD_ZONE_GUEST ? ROOM_ICON_PIC_GUEST : ROOM_ICON_PIC_MASTER;

    snprintf(cmd_buf, sizeof(cmd_buf), "tRoomTitle.txt=\"%s\"", lcd_zone_label());
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "vaRoom.val=%d", s_room_context_master ? 0 : 1);
    nextion_send_cmd(cmd_buf);

    for (size_t i = 0; i < sizeof(room_picture_fields) / sizeof(room_picture_fields[0]); i++) {
        send_hmi_picture_value(room_picture_fields[i], room_pic);
    }
}

static void update_wifi_icon_display(bool wifi_connected) {
    static const char *wifi_fields[] = {"p0", "pWifi", "pWiFi"};
    int wifi_pic = wifi_connected ? WIFI_ICON_PIC_ON : WIFI_ICON_PIC_OFF;

    for (size_t i = 0; i < sizeof(wifi_fields) / sizeof(wifi_fields[0]); i++) {
        send_hmi_picture_value(wifi_fields[i], wifi_pic);
    }
}

static void show_wifi_channel_in_log(void) {
    uint8_t primary;
    wifi_second_chan_t second;
    if (esp_wifi_get_channel(&primary, &second) == ESP_OK) {
        char log_msg[64];
        snprintf(log_msg, sizeof(log_msg), "WiFi Ch: %d", primary);
        nextion_log(log_msg);
        ESP_LOGI(TAG, "WiFi Channel: %d", primary);
    } else {
        nextion_log("WiFi Ch: -");
        ESP_LOGW(TAG, "Failed to get WiFi channel");
    }
}

static void set_room_context(bool master) {
    (void)master;
    s_room_context_master = s_lcd_zone != DIGITELS_LCD_ZONE_GUEST;
    update_room_context_display();
    sync_all_hmi_state();
}

static void apply_room_context_from_config(void) {
    s_room_context_master = s_lcd_zone != DIGITELS_LCD_ZONE_GUEST;
    update_room_context_display();
    sync_all_hmi_state();
}

static bool mac_equal(const uint8_t *a, const uint8_t *b) {
    return memcmp(a, b, 6) == 0;
}

static int find_node_by_mac(const uint8_t *mac) {
    for (int i = 0; i < s_node_count; i++) {
        if (mac_equal(s_nodes[i].mac, mac)) return i;
    }
    return -1;
}

static int find_node_by_role_id(const char *role, int node_id) {
    if (!role) return -1;
    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active &&
            s_nodes[i].node_id == node_id &&
            strcmp(s_nodes[i].role, role) == 0) {
            return i;
        }
    }
    return -1;
}

static void save_node_registry(void) {
    lcd_store_save_nodes(s_nodes, s_node_count);
}

static void restore_known_local_peers(void) {
    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active) {
            radio_link_add_peer(s_nodes[i].mac);
        }
    }
}

static node_entry_t *resolve_control_node(const char *role, int node_id) {
    if (!role) return NULL;

    if (s_integrated_gateway) {
        int gw_idx = gw_find_node_by_role_id(role, node_id);
        if (gw_idx >= 0) return gw_node_at(gw_idx);
    }

    int local_idx = find_node_by_role_id(role, node_id);
    if (local_idx >= 0) return &s_nodes[local_idx];

    return NULL;
}

static bool is_urgent_control_json(cJSON *root) {
    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    if (cJSON_IsString(jtype)) {
        if (strcmp(jtype->valuestring, "control") == 0) return true;
        if (strcmp(jtype->valuestring, "cmd") == 0 &&
            cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "set") == 0) {
            return true;
        }
    }

    cJSON *jt = cJSON_GetObjectItem(root, "t");
    cJSON *jc = cJSON_GetObjectItem(root, "c");
    return cJSON_IsString(jt) && strcmp(jt->valuestring, "c") == 0 &&
           cJSON_IsString(jc) && strcmp(jc->valuestring, "s") == 0;
}

static const char *packet_status_code(const char *stage, bool ok) {
    if (stage) {
        if (strcmp(stage, "sent") == 0) return "200";
        if (strcmp(stage, "acked") == 0) return "201";
        if (strcmp(stage, "retry") == 0) return "102";
        if (strcmp(stage, "timeout") == 0) return "408";
        if (strcmp(stage, "send_fail") == 0) return "503";
    }
    return ok ? "200" : "500";
}

static const char *packet_status_name(const char *stage, bool ok) {
    if (stage) {
        if (strcmp(stage, "sent") == 0) return "TX OK";
        if (strcmp(stage, "acked") == 0) return "ACK OK";
        if (strcmp(stage, "retry") == 0) return "RETRY";
        if (strcmp(stage, "timeout") == 0) return "TIMEOUT";
        if (strcmp(stage, "send_fail") == 0) return "TX FAIL";
    }
    return ok ? "OK" : "FAIL";
}

static void lcd_packet_log(const char *stage, uint16_t id, bool ok, uint8_t retry, const char *summary) {
    char msg[128];
    const char *code = packet_status_code(stage, ok);
    const char *name = packet_status_name(stage, ok);

    if (summary && summary[0] != '\0') {
        snprintf(msg, sizeof(msg), "%s %s | id=%u | r=%u | %s",
                 code, name, (unsigned)id, (unsigned)retry, summary);
    } else {
        snprintf(msg, sizeof(msg), "%s %s | id=%u | r=%u",
                 code, name, (unsigned)id, (unsigned)retry);
    }
    if (ok) ESP_LOGD(TAG, "%s", msg);
    else ESP_LOGW(TAG, "%s", msg);
    nextion_log(msg);
}

static void remove_pending_by_coalesce_key(const uint8_t *mac, const char *coalesce_key) {
    if (!mac || !coalesce_key || coalesce_key[0] == '\0') return;

    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used &&
            s_pending[i].coalesce_key[0] != '\0' &&
            mac_equal(s_pending[i].mac, mac) &&
            strcmp(s_pending[i].coalesce_key, coalesce_key) == 0) {
            ESP_LOGD(TAG, "Pending LCD id=%u diganti key=%s", s_pending[i].id, coalesce_key);
            s_pending[i].used = false;
        }
    }
}

static void save_pending(uint16_t id, const uint8_t *mac, const char *msg, bool urgent, const char *coalesce_key) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) {
            s_pending[i].used = true;
            s_pending[i].id = id;
            memcpy(s_pending[i].mac, mac, 6);
            strncpy(s_pending[i].msg, msg, sizeof(s_pending[i].msg) - 1);
            s_pending[i].msg[sizeof(s_pending[i].msg) - 1] = '\0';
            if (coalesce_key) {
                strncpy(s_pending[i].coalesce_key, coalesce_key, sizeof(s_pending[i].coalesce_key) - 1);
                s_pending[i].coalesce_key[sizeof(s_pending[i].coalesce_key) - 1] = '\0';
            } else {
                s_pending[i].coalesce_key[0] = '\0';
            }
            s_pending[i].last_send_ms = radio_link_now_ms();
            s_pending[i].next_retry_ms = s_pending[i].last_send_ms + LCD_ACK_TIMEOUT_MS + (esp_random() % 101);
            s_pending[i].retry = 0;
            s_pending[i].urgent = urgent;
            return;
        }
    }

    ESP_LOGW(TAG, "Pending ACK LCD penuh, id=%u tidak dilacak", id);
}

static void remove_pending_by_ack(uint16_t id, const uint8_t *mac) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used &&
            s_pending[i].id == id &&
            mac_equal(s_pending[i].mac, mac)) {
            lcd_packet_log("acked", id, true, s_pending[i].retry, s_pending[i].coalesce_key);
            s_pending[i].used = false;
            ESP_LOGD(TAG, "ACK node diterima id=%u", id);
            return;
        }
    }
}

static void send_ack_fast(const uint8_t *mac, uint16_t ack_id) {
    cJSON *ack = proto_make_ack(ack_id);
    char *msg = cJSON_PrintUnformatted(ack);
    cJSON_Delete(ack);

    if (msg) {
        radio_link_send_direct(mac, msg);
        free(msg);
    }
}

static bool send_json_with_ack(const uint8_t *mac, cJSON *root) {
    if (!mac || !root) return false;

    uint16_t id = s_lcd_msg_counter++;
    if (s_lcd_msg_counter == 0) s_lcd_msg_counter = 1;
    bool urgent = is_urgent_control_json(root);
    cJSON_AddNumberToObject(root, "id_ack", id);

    char *msg = cJSON_PrintUnformatted(root);
    if (!msg) return false;

    char coalesce_key[64];
    coalesce_key[0] = '\0';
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
        snprintf(coalesce_key, sizeof(coalesce_key), "control:%s:%d", jtarget->valuestring, jid->valueint);
    } else if (cJSON_IsString(jtype) && cJSON_IsString(jcmd) && strcmp(jtype->valuestring, "cmd") == 0 &&
               strcmp(jcmd->valuestring, "set") == 0 && cJSON_IsString(jto) && cJSON_IsNumber(jid)) {
        if (cJSON_IsNumber(jp)) {
            snprintf(coalesce_key, sizeof(coalesce_key), "cmd:set:%s:%d:%d", jto->valuestring, jid->valueint, jp->valueint);
        } else if (cJSON_IsArray(jp)) {
            snprintf(coalesce_key, sizeof(coalesce_key), "cmd:set:%s:%d:arr", jto->valuestring, jid->valueint);
        }
    } else if (cJSON_IsString(jt) && cJSON_IsString(jc) && strcmp(jt->valuestring, "c") == 0 && strcmp(jc->valuestring, "s") == 0 &&
               cJSON_IsNumber(jr) && cJSON_IsNumber(jn)) {
        if (cJSON_IsNumber(jp)) {
            snprintf(coalesce_key, sizeof(coalesce_key), "c:s:%d:%d:%d", jr->valueint, jn->valueint, jp->valueint);
        } else if (cJSON_IsArray(jp)) {
            snprintf(coalesce_key, sizeof(coalesce_key), "c:s:%d:%d:arr", jr->valueint, jn->valueint);
        }
    }

    bool ok = coalesce_key[0] != '\0'
        ? radio_link_send_coalesced(mac, msg, urgent, coalesce_key)
        : (urgent ? radio_link_send_urgent(mac, msg) : radio_link_send_queued(mac, msg, true));
    if (ok) {
        remove_pending_by_coalesce_key(mac, coalesce_key);
        save_pending(id, mac, msg, urgent, coalesce_key);
        lcd_packet_log("sent", id, true, 0, coalesce_key);
    } else {
        lcd_packet_log("send_fail", id, false, 0, coalesce_key);
    }

    free(msg);
    return ok;
}

static void clear_all_maps_local_and_gateway(void) {
    bool sent = false;

    if (s_integrated_gateway) {
        lamp_route_t *gw_routes = gw_lamp_routes();
        if (gw_routes) {
            memset(gw_routes, 0, sizeof(lamp_route_t) * MAX_LAMPS);
            gw_routes_save_to_store();
            gw_protocol_broadcast_all_lamp_maps();
            sent = true;
        }
        clear_all_local_maps();
        nextion_log(sent ? "Semua map dihapus" : "Map lokal dihapus");
        return;
    }

    if (s_gw_paired) {
        cJSON *cmd = cJSON_CreateObject();
        if (cmd) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "clear_all_lamp_maps");
            sent = send_json_with_ack(s_gw_mac, cmd);
            cJSON_Delete(cmd);
        }
    }

    clear_all_local_maps();
    nextion_log(sent ? "Semua map dihapus" : "Map lokal dihapus");
}

static void reset_all_paired_nodes_and_start_pairing(void) {
    ESP_LOGW(TAG, "=== RESET PAIRED NODES ===");
    nextion_log("Reset pairing...");

    // Hapus semua data node dari memori lokal
    memset(s_nodes, 0, sizeof(s_nodes));
    s_node_count = 0;
    lcd_store_save_nodes(s_nodes, 0);

    // Hapus juga lamp routes (mapping)
    clear_all_local_maps();

    // Hapus semua peer dari radio link
    radio_link_remove_all_peers();

    // Beri tahu integrated gateway untuk reset semua node
    if (s_integrated_gateway) {
        gw_protocol_reset_all_nodes();
        nextion_log("Node GW direset");
    } else if (s_gw_paired) {
        // Kirim perintah ke gateway untuk reset semua node
        cJSON *cmd = cJSON_CreateObject();
        if (cmd) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "reset_all_nodes");
            char *msg = cJSON_PrintUnformatted(cmd);
            cJSON_Delete(cmd);
            if (msg) {
                radio_link_send_queued(s_gw_mac, msg, true);
                free(msg);
            }
        }
        nextion_log("Node direset GW");
    }

    // Langsung aktifkan mode pairing
    if (s_integrated_gateway) {
        s_node_pairing_mode = true;
        s_node_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        gw_protocol_request_pairing(true);
        nextion_log("Pairing dibuka otomatis");
        digitels_power_watchdog_set_pairing_indicator(true);
        ESP_LOGW(TAG, "Pairing node aktif - 2 menit");
    } else {
        // Reset gateway pairing juga untuk mencari ulang
        lcd_store_erase_gw_mac();
        memset(s_gw_mac, 0xFF, sizeof(s_gw_mac));
        s_gw_paired = false;
        s_gw_pairing_mode = true;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        s_current_channel = 1;
        radio_link_restart(s_current_channel);
        digitels_power_watchdog_set_pairing_indicator(true);
        uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
        radio_link_add_peer(bcast);
        send_hello_packet();
        nextion_log("Pairing dibuka otomatis");
        ESP_LOGW(TAG, "Gateway search aktif - 2 menit");
    }

    ESP_LOGW(TAG, "Semua node direset dan pairing dibuka!");
}

static void delayed_reboot_task(void *arg) {
    uint32_t delay_ms = (uint32_t)(uintptr_t)arg;
    vTaskDelay(pdMS_TO_TICKS(delay_ms));
    esp_restart();
}

static void handle_rotate_aes(cJSON *root) {
    cJSON *jaes = cJSON_GetObjectItem(root, "aes");
    if (!cJSON_IsString(jaes) || !digitels_config_save_aes_hex(jaes->valuestring)) {
        ESP_LOGE(TAG, "rotate_aes gagal: AES tidak valid atau NVS gagal");
        nextion_log("AES gagal");
        return;
    }

    lcd_store_erase_gw_mac();
    memset(s_gw_mac, 0xFF, sizeof(s_gw_mac));
    s_gw_paired = false;
    s_gw_pairing_mode = true;
    s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);

    int reboot_ms = 3000;
    cJSON *jreboot = cJSON_GetObjectItem(root, "reboot_ms");
    if (cJSON_IsNumber(jreboot) && jreboot->valueint >= 500) reboot_ms = jreboot->valueint;

    nextion_log("AES disimpan, reboot");
    ESP_LOGW(TAG, "AES baru tersimpan. Reboot otomatis dalam %d ms dan masuk pairing gateway.", reboot_ms);
    xTaskCreate(delayed_reboot_task, "aes_reboot", 2048, (void *)(uintptr_t)reboot_ms, 8, NULL);
}

static void publish_ota_status(const char *status, const char *message) {
    if (!s_nextion_ota_running) {
        char log_buf[96];
        snprintf(log_buf, sizeof(log_buf), "OTA %s", status ? status : "-");
        nextion_log(log_buf);
    }

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "ota_status");
    cJSON_AddStringToObject(root, "from", "lcd");
    cJSON_AddNumberToObject(root, "id", lcd_node_id());
    cJSON_AddStringToObject(root, "status", status ? status : "");
    cJSON_AddStringToObject(root, "message", message ? message : "");

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!msg) return;

    if (s_gw_paired) radio_link_send_queued(s_gw_mac, msg, false);
    free(msg);
}

static void nextion_http_close(nextion_http_stream_t *stream) {
    if (!stream || !stream->client) return;
    esp_http_client_close(stream->client);
    esp_http_client_cleanup(stream->client);
    stream->client = NULL;
    stream->content_length = 0;
}

static bool nextion_http_open(const char *url, int offset, nextion_http_stream_t *stream) {
    if (!url || !stream) return false;
    memset(stream, 0, sizeof(*stream));

    esp_http_client_config_t config = {
        .url = url,
        .timeout_ms = 60000,
        .keep_alive_enable = false,
        .crt_bundle_attach = esp_crt_bundle_attach,
    };
    stream->client = esp_http_client_init(&config);
    if (!stream->client) return false;

    char range[48];
    if (offset > 0) {
        snprintf(range, sizeof(range), "bytes=%d-", offset);
        esp_http_client_set_header(stream->client, "Range", range);
    }

    esp_err_t err = esp_http_client_open(stream->client, 0);
    if (err != ESP_OK) {
        nextion_http_close(stream);
        return false;
    }

    stream->content_length = esp_http_client_fetch_headers(stream->client);
    int status = esp_http_client_get_status_code(stream->client);
    if (offset > 0 && status != 206) {
        ESP_LOGE(TAG, "HTTP Range tidak didukung status=%d", status);
        nextion_http_close(stream);
        return false;
    }
    if (offset == 0 && status >= 400) {
        ESP_LOGE(TAG, "HTTP status=%d", status);
        nextion_http_close(stream);
        return false;
    }
    return stream->content_length > 0;
}

static void nextion_ota_task(void *arg) {
    nextion_ota_job_t *job = (nextion_ota_job_t *)arg;
    if (!job) {
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    publish_ota_status("nextion_started", job->url);

    if (!digitels_ota_ensure_wifi()) {
        publish_ota_status("nextion_failed", "WiFi tidak siap");
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    nextion_http_stream_t stream = {0};
    if (!nextion_http_open(job->url, 0, &stream)) {
        publish_ota_status("nextion_failed", "HTTP open gagal");
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    int content_length = stream.content_length;
    ESP_LOGW(TAG, "NextionOTA: HTTP Content-Length: %d bytes (%d MB)", content_length, content_length / 1024 / 1024);
    if (content_length <= 0) {
        publish_ota_status("nextion_failed", "Content-Length .tft kosong");
        nextion_http_close(&stream);
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    uint8_t *chunk = malloc(NEXTION_OTA_CHUNK_SIZE);
    if (!chunk) {
        publish_ota_status("nextion_failed", "Memori chunk tidak cukup");
        nextion_http_close(&stream);
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    bool ok = false;
    int total = 0;
    int fill = 0;
    int last_percent = -1;
    int zero_reads = 0;
    int http_retries = 0;

    if (!nextion_begin_exclusive(pdMS_TO_TICKS(2000))) {
        publish_ota_status("nextion_failed", "UART Nextion sibuk");
        goto done;
    }

    if (!nextion_upload_begin((size_t)content_length, NEXTION_OTA_BAUD, pdMS_TO_TICKS(30000))) {
        publish_ota_status("nextion_failed", "Nextion tidak ACK mode upload");
        nextion_end_exclusive();
        goto done;
    }
    publish_ota_status("nextion_progress", "Nextion upload baud 115200");

    while (total < content_length) {
        int need = NEXTION_OTA_CHUNK_SIZE - fill;
        int remain = content_length - total - fill;
        if (need > remain) need = remain;

        int read = esp_http_client_read(stream.client, (char *)chunk + fill, need);
        if (read < 0) {
            if (http_retries++ >= NEXTION_OTA_HTTP_RETRY_MAX) {
                publish_ota_status("nextion_failed", "HTTP read gagal");
                break;
            }
            int resume_at = total + fill;
            char msg[80];
            snprintf(msg, sizeof(msg), "HTTP retry %d @%d", http_retries, resume_at);
            publish_ota_status("nextion_progress", msg);
            nextion_http_close(&stream);
            if (!nextion_http_open(job->url, resume_at, &stream)) {
                publish_ota_status("nextion_failed", "HTTP resume gagal");
                break;
            }
            zero_reads = 0;
            continue;
        }
        if (read == 0) {
            if (++zero_reads > 500) {
                publish_ota_status("nextion_failed", "HTTP read timeout");
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(20));
            continue;
        }
        zero_reads = 0;
        http_retries = 0;

        fill += read;
        if (fill == NEXTION_OTA_CHUNK_SIZE || total + fill == content_length) {
            if (!nextion_upload_write_chunk(chunk, (size_t)fill, pdMS_TO_TICKS(30000))) {
                publish_ota_status("nextion_failed", "Nextion chunk gagal dikirim");
                break;
            }
            total += fill;
            fill = 0;

            int percent = (total * 100) / content_length;
            if (percent >= last_percent + 10 || percent == 100) {
                char msg[64];
                snprintf(msg, sizeof(msg), "Nextion %d%%", percent);
                publish_ota_status("nextion_progress", msg);
                last_percent = percent;
            }
        }
    }

    bool transfer_complete = nextion_upload_finish();
    ok = total == content_length && transfer_complete;
    if (!ok && total == content_length) {
        publish_ota_status("nextion_failed", "Transfer Nextion tidak lengkap");
    }
    nextion_end_exclusive();

done:
    free(chunk);
    nextion_http_close(&stream);

    if (ok) {
        publish_ota_status("nextion_done", job->type[0] ? job->type : "tft");
        nextion_log("Nextion OTA selesai");
    }
    free(job);
    s_nextion_ota_running = false;
    vTaskDelete(NULL);
}

static bool start_nextion_ota_from_json(cJSON *root) {
    if (!root) {
        ESP_LOGE(TAG, "NextionOTA: root is NULL");
        return false;
    }
    if (s_nextion_ota_running) {
        ESP_LOGW(TAG, "NextionOTA: Already running, rejecting");
        publish_ota_status("nextion_busy", "Nextion OTA masih berjalan");
        return false;
    }

    cJSON *jid = cJSON_GetObjectItem(root, "id");
    int local_id = lcd_node_id();
    ESP_LOGW(TAG, "NextionOTA: local_id=%d, target_id=%d", local_id, jid ? jid->valueint : -1);
    if (cJSON_IsNumber(jid) && jid->valueint != local_id) {
        ESP_LOGW(TAG, "NextionOTA: ID mismatch, ignored");
        return false;
    }

    cJSON *jurl = cJSON_GetObjectItem(root, "url");
    if (!cJSON_IsString(jurl) || jurl->valuestring[0] == '\0') {
        ESP_LOGE(TAG, "NextionOTA: URL is empty");
        publish_ota_status("nextion_failed", "URL .tft kosong");
        return false;
    }
    ESP_LOGW(TAG, "NextionOTA: URL=%s", jurl->valuestring);

    nextion_ota_job_t *job = calloc(1, sizeof(*job));
    if (!job) {
        ESP_LOGE(TAG, "NextionOTA: Memory alloc failed");
        publish_ota_status("nextion_failed", "Memori job tidak cukup");
        return false;
    }

    strncpy(job->url, jurl->valuestring, sizeof(job->url) - 1);
    cJSON *jtype = cJSON_GetObjectItem(root, "nextion_type");
    if (cJSON_IsString(jtype)) strncpy(job->type, jtype->valuestring, sizeof(job->type) - 1);
    job->node_id = lcd_node_id();

    s_nextion_ota_running = true;
    ESP_LOGW(TAG, "NextionOTA: Starting task...");
    if (xTaskCreate(nextion_ota_task, "nextion_ota", NEXTION_OTA_TASK_STACK, job, 5, NULL) != pdPASS) {
        s_nextion_ota_running = false;
        free(job);
        ESP_LOGE(TAG, "NextionOTA: Task creation failed");
        publish_ota_status("nextion_failed", "Task Nextion OTA gagal");
        return false;
    }
    ESP_LOGW(TAG, "NextionOTA: Task started successfully");
    return true;
}

// Public function for gateway MQTT to trigger integrated LCD Nextion OTA
// For integrated LCD, skip ID check (id=0 means integrated LCD)
void lcd_logic_trigger_nextion_ota(const char *url, const char *type) {
    if (!url || url[0] == '\0') {
        ESP_LOGE(TAG, "LCD_NextionOTA: URL is empty");
        publish_ota_status("nextion_failed", "URL kosong");
        return;
    }

    cJSON *cmd = cJSON_CreateObject();
    if (!cmd) {
        ESP_LOGE(TAG, "LCD_NextionOTA: JSON create failed");
        publish_ota_status("nextion_failed", "Memori tidak cukup");
        return;
    }

    // For integrated LCD, use actual node_id (not 0) so ID check passes
    cJSON_AddNumberToObject(cmd, "id", lcd_node_id());
    cJSON_AddStringToObject(cmd, "url", url);
    if (type) cJSON_AddStringToObject(cmd, "nextion_type", type);

    ESP_LOGW(TAG, "LCD_NextionOTA: Triggering for integrated LCD id=%d url=%s", lcd_node_id(), url);
    start_nextion_ota_from_json(cmd);
    // start_nextion_ota_from_json takes ownership of cmd
}

static void retry_pending_tick(void) {
    uint32_t now = radio_link_now_ms();

    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) continue;

        if ((int32_t)(now - s_pending[i].next_retry_ms) >= 0) {
            if (s_pending[i].retry >= LCD_ACK_RETRY_MAX) {
                ESP_LOGW(TAG, "ACK node timeout id=%u, command dihentikan", s_pending[i].id);
                lcd_packet_log("timeout", s_pending[i].id, false, s_pending[i].retry, s_pending[i].coalesce_key);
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
                s_pending[i].next_retry_ms = now + LCD_ACK_TIMEOUT_MS + 20 + (esp_random() % 121);
                s_pending[i].retry++;
                ESP_LOGW(TAG, "Retry command LCD id=%u percobaan=%u", s_pending[i].id, s_pending[i].retry);
                lcd_packet_log("retry", s_pending[i].id, true, s_pending[i].retry, s_pending[i].coalesce_key);
            }
            break;
        }
    }
}

static void register_or_update_node(const uint8_t *mac, const char *role, int node_id) {
    if (!mac || !role || role[0] == '\0') return;

    int idx = find_node_by_role_id(role, node_id);
    if (idx < 0) idx = find_node_by_mac(mac);

    if (idx < 0) {
        if (s_node_count >= MAX_NODE) {
            ESP_LOGW(TAG, "Registry node lokal penuh");
            return;
        }
        idx = s_node_count++;
    }

    memcpy(s_nodes[idx].mac, mac, 6);
    strncpy(s_nodes[idx].role, role, sizeof(s_nodes[idx].role) - 1);
    s_nodes[idx].role[sizeof(s_nodes[idx].role) - 1] = '\0';
    s_nodes[idx].node_id = node_id;
    s_nodes[idx].active = true;
    radio_link_add_peer(mac);
    save_node_registry();

    ESP_LOGD(TAG, "Node lokal role=%s id=%d mac=%02X:%02X:%02X:%02X:%02X:%02X",
             role, node_id, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
}

static void update_room_name_display(const char *name) {
    if (!name) return;

    char cmd_buf[96];
    int room_num = atoi(name);

    snprintf(cmd_buf, sizeof(cmd_buf), "t2.txt=\"%s\"", name);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "tRoomName.txt=\"%s\"", name);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "tRoom.txt=\"%s\"", name);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "nRoom.val=%d", room_num);
    nextion_send_cmd(cmd_buf);
}

static void clear_all_local_maps(void) {
    memset(s_routes, 0, sizeof(s_routes));
    lcd_store_save_routes(s_routes, MAX_LAMPS);
    clear_map_fields_display();

    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        update_lamp_button_display(lamp, 0);
    }
    for (int group = 0; group < MAX_GROUPS; group++) {
        update_group_button_display(group, 0);
    }
}

static void load_routes_from_integrated_gateway(void) {
    lamp_route_t *gw_routes = gw_lamp_routes();
    if (!gw_routes) return;

    memcpy(s_routes, gw_routes, sizeof(s_routes));
    lcd_store_save_routes(s_routes, MAX_LAMPS);
}

static void load_nodes_from_integrated_gateway(void) {
    s_node_count = 0;
    memset(s_nodes, 0, sizeof(s_nodes));

    for (int i = 0; i < gw_node_count() && s_node_count < MAX_NODE; i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        s_nodes[s_node_count++] = *n;
        radio_link_add_peer(n->mac);
    }

    lcd_store_save_nodes(s_nodes, s_node_count);
}

static void request_room_name_from_gateway(void) {
    if (s_integrated_gateway) {
        char room_name[64];
        gw_store_load_room_name(room_name, sizeof(room_name));
        if (room_name[0] != '\0') {
            lcd_store_save_room_name(room_name);
            update_room_name_display(room_name);
        }
        return;
    }

    if (!s_gw_paired) return;

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", "get_room_name");

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (msg) {
        radio_link_send_queued(s_gw_mac, msg, false);
        free(msg);
    }
}

static void request_node_list_from_gateway(void) {
    if (s_integrated_gateway) {
        load_nodes_from_integrated_gateway();
        return;
    }

    if (!s_gw_paired) return;

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", "list_nodes");

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (msg) {
        radio_link_send_queued(s_gw_mac, msg, true);
        free(msg);
    }
}

static void request_pairing_status_from_gateway(void) {
    if (s_integrated_gateway) return;
    if (!s_gw_paired) return;

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", "pairing_status");

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (msg) {
        radio_link_send_queued(s_gw_mac, msg, false);
        free(msg);
    }
}

static void request_lamp_map_from_gateway(int lamp_id, bool show_on_response) {
    if (s_integrated_gateway) {
        if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

        lamp_route_t *gw_routes = gw_lamp_routes();
        if (!gw_routes) return;

        s_routes[lamp_id] = gw_routes[lamp_id];
        lcd_store_save_routes(s_routes, MAX_LAMPS);

        if (show_on_response) {
            if (s_routes[lamp_id].assigned) {
                update_map_fields_display(
                    s_routes[lamp_id].role,
                    s_routes[lamp_id].node_id,
                    s_routes[lamp_id].pin,
                    s_routes[lamp_id].group_id
                );
                nextion_log("Map gateway dimuat");
            } else {
                clear_map_fields_display();
                nextion_log("Lampu KOSONG");
            }
        }
        sync_all_hmi_state();
        return;
    }

    if (!s_gw_paired || lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    if (show_on_response) {
        s_pending_load_map_lamp = lamp_id;
    }

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", "get_lamp_map");
    cJSON_AddNumberToObject(cmd, "lamp", lamp_id);

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (msg) {
        radio_link_send_queued(s_gw_mac, msg, show_on_response);
        free(msg);
    }
}

static void request_all_lamp_maps_from_gateway(void) {
    if (s_integrated_gateway) {
        load_routes_from_integrated_gateway();
        sync_all_hmi_state();
        return;
    }

    if (!s_gw_paired) return;

    for (int i = 0; i < lamp_catalog_count(); i++) {
        int lamp_id = lamp_catalog_ordered_id(i);
        if (lamp_id >= 0) request_lamp_map_from_gateway(lamp_id, false);
    }
}

static void request_gateway_mapping_from_hmi(void) {
    if (s_integrated_gateway) {
        request_node_list_from_gateway();
        request_all_lamp_maps_from_gateway();
        show_selected_lamp_map(s_selected_map_lamp);
        nextion_log("Mapping lokal dimuat");
        return;
    }

    if (!s_gw_paired) {
        nextion_log("Gateway belum paired");
        return;
    }

    request_node_list_from_gateway();
    request_all_lamp_maps_from_gateway();
    show_selected_lamp_map(s_selected_map_lamp);
    nextion_log("Minta mapping GW...");
}

static bool request_gateway_pairing_from_nextion(void) {
    if (s_integrated_gateway) {
        start_gateway_pairing_from_lcd();
        return true;
    }

    if (!s_gw_paired) {
        nextion_log("Gateway belum paired");
        return false;
    }

    cJSON *cmd = cJSON_CreateObject();
    if (!cmd) return false;

    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", "start_pairing");
    bool ok = send_json_with_ack(s_gw_mac, cmd);
    cJSON_Delete(cmd);

    nextion_log(ok ? "Membuka GW Pair..." : "GW Pair gagal");
    return ok;
}

static void sync_route_to_gateway(int lamp_id) {
    if (s_integrated_gateway) {
        if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

        lamp_route_t *gw_routes = gw_lamp_routes();
        if (!gw_routes) return;

        gw_routes[lamp_id] = s_routes[lamp_id];
        gw_routes_save_to_store();
        gw_protocol_broadcast_lamp_map(lamp_id);
        return;
    }

    if (!s_gw_paired || lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "route_sync");
    cJSON_AddNumberToObject(root, "lamp", lamp_id);
    cJSON_AddBoolToObject(root, "assigned", s_routes[lamp_id].assigned);

    if (s_routes[lamp_id].assigned) {
        cJSON_AddStringToObject(root, "role", s_routes[lamp_id].role);
        cJSON_AddNumberToObject(root, "node", s_routes[lamp_id].node_id);
        cJSON_AddNumberToObject(root, "pin", s_routes[lamp_id].pin);
        cJSON_AddNumberToObject(root, "group", s_routes[lamp_id].group_id);
        cJSON_AddNumberToObject(root, "state", s_routes[lamp_id].last_state);
    }

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (msg) {
        radio_link_send_queued(s_gw_mac, msg, false);
        free(msg);
    }
}

static bool send_control_to_gateway(const char *target, int id, int value) {
    if (s_integrated_gateway) {
        if (!target) return false;

        bool ok = false;
        if (strcmp(target, "lamp") == 0) {
            ok = gw_control_lamp_virtual(id, value);
        } else if (strcmp(target, "group") == 0) {
            ok = gw_control_group(id, value);
        }
        if (ok) load_routes_from_integrated_gateway();
        return ok;
    }

    if (!s_gw_paired || !target) return false;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "control");
    cJSON_AddStringToObject(root, "target", target);
    cJSON_AddNumberToObject(root, "id", id);
    cJSON_AddNumberToObject(root, "value", value);

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!msg) return false;

    char coalesce_key[48];
    snprintf(coalesce_key, sizeof(coalesce_key), "control:%s:%d", target, id);
    bool ok = radio_link_send_coalesced(s_gw_mac, msg, true, coalesce_key);
    free(msg);
    return ok;
}

static void update_selected_map_lamp_display(int lamp_id) {
    char cmd_buf[64];

    snprintf(cmd_buf, sizeof(cmd_buf), "nLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "vaLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "nMapLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "vaMapLamp.val=%d", lamp_id);
    nextion_send_cmd(cmd_buf);
}

static void show_selected_lamp_map(int lamp_id) {
    if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
        s_selected_map_lamp = lamp_id;
    }

    int lamp = s_selected_map_lamp;
    if (lamp < 0 || lamp >= MAX_LAMPS) {
        clear_map_fields_display();
        nextion_log("Lampu KOSONG");
        return;
    }

    update_selected_map_lamp_display(lamp);

    if (s_integrated_gateway || s_gw_paired) {
        request_lamp_map_from_gateway(lamp, true);
        nextion_log(s_integrated_gateway ? "Map lokal dimuat" : "Load memori GW...");
    } else if (s_routes[lamp].assigned) {
        update_map_fields_display(s_routes[lamp].role, s_routes[lamp].node_id, s_routes[lamp].pin, s_routes[lamp].group_id);
        nextion_log("Map lokal dimuat");
    } else {
        clear_map_fields_display();
        nextion_log("Lampu KOSONG");
    }
}

static bool send_node_admin_command(const char *role, int node_id, const char *cmd_name, int pin) {
    if (!role || !cmd_name) return false;

    if (s_integrated_gateway) {
        node_entry_t *node = resolve_control_node(role, node_id);
        if (!node || !radio_link_add_peer(node->mac)) return false;

        cJSON *cmd = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd, "type", "cmd");
        cJSON_AddStringToObject(cmd, "from", "gw");
        cJSON_AddStringToObject(cmd, "to", role);
        cJSON_AddNumberToObject(cmd, "id", node_id);
        cJSON_AddStringToObject(cmd, "cmd", cmd_name);
        if (pin >= 0) cJSON_AddNumberToObject(cmd, "p", pin);

        bool ok = s_integrated_gateway ? gw_protocol_send_json_with_ack(node->mac, cmd) : send_json_with_ack(node->mac, cmd);
        cJSON_Delete(cmd);
        return ok;
    }

    if (!s_gw_paired) return false;

    const char *gw_cmd = NULL;
    if (strcmp(cmd_name, "pair") == 0) {
        gw_cmd = "pair_rf_channel";
    } else if (strcmp(cmd_name, "unpair") == 0) {
        gw_cmd = "unpair_rf_channel";
    } else if (strcmp(cmd_name, "unpair_all") == 0) {
        gw_cmd = "unpair_rf_all";
    } else if (strcmp(cmd_name, "reset") == 0) {
        gw_cmd = "reset_node";
    } else if (strcmp(cmd_name, "factory_reset") == 0) {
        gw_cmd = "factory_reset_node";
    }
    if (!gw_cmd) return false;

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", gw_cmd);
    cJSON_AddStringToObject(cmd, "role", role);
    cJSON_AddNumberToObject(cmd, "node", node_id);
    if (pin >= 0) cJSON_AddNumberToObject(cmd, "ch", pin);

    bool ok = send_json_with_ack(s_gw_mac, cmd);
    cJSON_Delete(cmd);
    return ok;
}
static char *trim_cmd_field(char *value) {
    if (!value) return NULL;
    while (*value == ' ' || *value == '\t' || *value == '\r' || *value == '\n' || *value == '"') value++;

    char *end = value + strlen(value);
    while (end > value) {
        char c = end[-1];
        if (c != ' ' && c != '\t' && c != '\r' && c != '\n' && c != '"') break;
        *--end = '\0';
    }
    return value;
}

static void uppercase_ascii(char *value) {
    if (!value) return;
    for (; *value; value++) {
        if (*value >= 'a' && *value <= 'z') *value = (char)(*value - 'a' + 'A');
    }
}
static const char *normalize_node_role(char *role) {
    role = trim_cmd_field(role);
    if (!role) return NULL;
    if (strcmp(role, "relay") == 0 || strcmp(role, "RELAY") == 0 || strcmp(role, "Relay") == 0) return "relay";
    if (strcmp(role, "dimmer") == 0 || strcmp(role, "DIMMER") == 0 || strcmp(role, "Dimmer") == 0) return "dimmer";
    return role;
}

static int normalize_node_set_value(const char *value) {
    if (!value) return -1;
    if (strcmp(value, "ON") == 0 || strcmp(value, "on") == 0 || strcmp(value, "On") == 0) return 255;
    if (strcmp(value, "OFF") == 0 || strcmp(value, "off") == 0 || strcmp(value, "Off") == 0) return 0;

    char buf[24];
    strncpy(buf, value, sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';
    char *clean = trim_cmd_field(buf);

    if (strcmp(clean, "ON") == 0 || strcmp(clean, "on") == 0 || strcmp(clean, "On") == 0) return 255;
    if (strcmp(clean, "OFF") == 0 || strcmp(clean, "off") == 0 || strcmp(clean, "Off") == 0) return 0;

    char *end = NULL;
    long parsed = strtol(clean, &end, 10);
    if (!end || *end != '\0') return -1;
    if (parsed == 1) return 255;
    if (parsed < 0) return 0;
    if (parsed > 255) return 255;
    return (int)parsed;
}

static int compact_role_code(const char *role) {
    if (!role) return 0;
    if (strcmp(role, "relay") == 0) return COMPACT_ROLE_RELAY;
    if (strcmp(role, "dimmer") == 0) return COMPACT_ROLE_DIMMER;
    return 0;
}

static int compact_from_code(void) {
    return s_integrated_gateway ? COMPACT_FROM_GW : COMPACT_FROM_LCD;
}

static const char *compact_role_name(int role) {
    if (role == COMPACT_ROLE_RELAY) return "relay";
    if (role == COMPACT_ROLE_DIMMER) return "dimmer";
    return NULL;
}

static bool send_node_set_command(const char *role, int node_id, int pin, int value) {
    if (!role) return false;
    if (strcmp(role, "relay") != 0 && strcmp(role, "dimmer") != 0) return false;
    if (node_id < 0 || pin < -1 || value < 0 || value > 255) return false;

    node_entry_t *node = resolve_control_node(role, node_id);
    if (!node) {
        ESP_LOGW(TAG, "Node tidak ditemukan role=%s node=%d", role, node_id);
        return false;
    }
    if (!radio_link_add_peer(node->mac)) {
        ESP_LOGW(TAG, "Peer node gagal dipulihkan role=%s node=%d", role, node_id);
        return false;
    }

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "t", "c");
    cJSON_AddNumberToObject(cmd, "f", compact_from_code());
    cJSON_AddNumberToObject(cmd, "r", compact_role_code(role));
    cJSON_AddNumberToObject(cmd, "n", node_id);
    cJSON_AddStringToObject(cmd, "c", "s");
    cJSON_AddNumberToObject(cmd, "p", pin);
    cJSON_AddNumberToObject(cmd, "v", value);

    bool ok = s_integrated_gateway ? gw_protocol_send_json_with_ack(node->mac, cmd) : send_json_with_ack(node->mac, cmd);
    cJSON_Delete(cmd);
    return ok;
}
static int slider_mode_to_value(int mode) {
    if (mode <= 0) return 0;
    if (mode == 1) return SLIDER_MIDDLE_VALUE;
    if (mode == 2) return 255;
    if (mode >= 255) return 255;
    return SLIDER_MIDDLE_VALUE;
}

static int slider_raw_to_mode(int raw) {
    if (raw < 0) raw = 0;
    if (raw > 100) raw = 100;
    if (raw < 25) return 0;
    if (raw > 75) return 2;
    return 1;
}

static bool slider_group_tx_allowed(int group_id, int value, bool force) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return false;

    if (!force && s_slider_last_sent_valid[group_id] && s_slider_last_value[group_id] == value) return false;
    s_slider_last_value[group_id] = value;
    s_slider_last_send_ms[group_id] = radio_link_now_ms();
    s_slider_last_sent_valid[group_id] = true;
    return true;
}

static void update_lamp_button_display(int lamp_id, int on);
static void update_group_button_display(int group_id, int on);
static void refresh_group_button_from_routes(int group_id);
static void set_route_state_local(int lamp_id, int value);
static void set_group_state_local(int group_id, int value);
static void set_group_state_local_if_valid(int group_id, int value);
static void set_lamp_state_local_if_valid(int lamp_id, int value);
static void sync_all_hmi_state(void);
static bool handle_hmi_command_id(int id);
static void clear_all_maps_local_and_gateway(void);
static void reset_all_paired_nodes_and_start_pairing(void);

static bool send_group_value(int group_id, int value) {
    if (!lcd_group_allowed(group_id)) {
        nextion_log("Di luar zona LCD");
        return false;
    }

    bool any = false;
    bool sent[MAX_LAMPS];
    memset(sent, 0, sizeof(sent));

    for (int i = 0; i < MAX_LAMPS; i++) {
        if (sent[i] || !lamp_catalog_is_active(i) ||
            !s_routes[i].assigned || s_routes[i].group_id != group_id) continue;

        int pins[MAX_LAMPS];
        int count = 0;

        for (int j = i; j < MAX_LAMPS; j++) {
            if (sent[j] || !lamp_catalog_is_active(j) ||
                !s_routes[j].assigned || s_routes[j].group_id != group_id) continue;
            if (strcmp(s_routes[j].role, s_routes[i].role) != 0) continue;
            if (s_routes[j].node_id != s_routes[i].node_id) continue;

            pins[count++] = s_routes[j].pin;
            sent[j] = true;
        }

        node_entry_t *node = resolve_control_node(s_routes[i].role, s_routes[i].node_id);
        if (!node) {
            ESP_LOGW(TAG, "Node tidak ditemukan role=%s node=%d", s_routes[i].role, s_routes[i].node_id);
            continue;
        }
        if (!radio_link_add_peer(node->mac)) {
            ESP_LOGW(TAG, "Peer node gagal dipulihkan role=%s node=%d", s_routes[i].role, s_routes[i].node_id);
            continue;
        }

        cJSON *cmd = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd, "t", "c");
        cJSON_AddNumberToObject(cmd, "f", compact_from_code());
        cJSON_AddNumberToObject(cmd, "r", compact_role_code(s_routes[i].role));
        cJSON_AddNumberToObject(cmd, "n", s_routes[i].node_id);
        cJSON_AddStringToObject(cmd, "c", "s");
        if (count == 1) {
            cJSON_AddNumberToObject(cmd, "p", pins[0]);
        } else {
            cJSON *arr = cJSON_AddArrayToObject(cmd, "p");
            for (int p = 0; p < count; p++) cJSON_AddItemToArray(arr, cJSON_CreateNumber(pins[p]));
        }
        cJSON_AddNumberToObject(cmd, "v", value);

        bool ok = s_integrated_gateway ? gw_protocol_send_json_with_ack(node->mac, cmd) : send_json_with_ack(node->mac, cmd);
        cJSON_Delete(cmd);
        any = any || ok;
    }

    if (any) set_group_state_local(group_id, value);

    // Langsung kirim ke relay/dimmer - jika ada yang berhasil, return true
    if (any) return true;

    // Fallback: coba via integrated gateway jika direct gagal (hanya untuk integrated mode)
    if (s_integrated_gateway && gw_control_group(group_id, value)) {
        set_group_state_local(group_id, value);
        return true;
    }

    // Direct control gagal - relay/dimmer mungkin belum punya MAC LCD
    // Request node list dari gateway untuk refresh MAC
    if (!s_integrated_gateway && s_gw_paired) {
        request_node_list_from_gateway();
    }

    return false;
}
static bool send_route_value(const lamp_route_t *route, int value) {
    if (!route || !route->assigned) return false;

    node_entry_t *node = resolve_control_node(route->role, route->node_id);
    if (!node) {
        ESP_LOGW(TAG, "Node tidak ditemukan role=%s node=%d", route->role, route->node_id);
        return false;
    }
    if (!radio_link_add_peer(node->mac)) {
        ESP_LOGW(TAG, "Peer node gagal dipulihkan role=%s node=%d", route->role, route->node_id);
        return false;
    }

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "t", "c");
    cJSON_AddNumberToObject(cmd, "f", compact_from_code());
    cJSON_AddNumberToObject(cmd, "r", compact_role_code(route->role));
    cJSON_AddNumberToObject(cmd, "n", route->node_id);
    cJSON_AddStringToObject(cmd, "c", "s");
    cJSON_AddNumberToObject(cmd, "p", route->pin);
    cJSON_AddNumberToObject(cmd, "v", value);

    bool ok = s_integrated_gateway ? gw_protocol_send_json_with_ack(node->mac, cmd) : send_json_with_ack(node->mac, cmd);
    cJSON_Delete(cmd);
    return ok;
}
static bool send_lamp_value(int lamp_id, int value) {
    if (!lcd_lamp_allowed(lamp_id)) {
        nextion_log("Di luar zona LCD");
        return false;
    }

    if (lamp_id < 0 || lamp_id >= MAX_LAMPS ||
        !lamp_catalog_is_active(lamp_id) || !s_routes[lamp_id].assigned) return false;

    // Langsung kirim ke relay/dimmer tanpa via gateway
    bool ok = send_route_value(&s_routes[lamp_id], value);
    if (ok) {
        set_route_state_local(lamp_id, value);
        return true;
    }

    // Fallback: coba via gateway jika direct gagal (hanya untuk integrated mode)
    if (s_integrated_gateway && gw_control_lamp_virtual(lamp_id, value)) {
        set_route_state_local(lamp_id, value);
        return true;
    }

    // Direct control gagal - relay/dimmer mungkin belum punya MAC LCD
    // Request node list dari gateway untuk refresh MAC
    if (!s_integrated_gateway && s_gw_paired) {
        request_node_list_from_gateway();
    }

    return false;
}

static bool send_group_value_stream(int group_id, int value) {
    if (!lcd_group_allowed(group_id)) {
        nextion_log("Di luar zona LCD");
        return false;
    }

    bool any = false;
    bool sent[MAX_LAMPS];
    memset(sent, 0, sizeof(sent));

    for (int i = 0; i < MAX_LAMPS; i++) {
        if (sent[i] || !lamp_catalog_is_active(i) ||
            !s_routes[i].assigned || s_routes[i].group_id != group_id) continue;

        int pins[MAX_LAMPS];
        int count = 0;

        for (int j = i; j < MAX_LAMPS; j++) {
            if (sent[j] || !lamp_catalog_is_active(j) ||
                !s_routes[j].assigned || s_routes[j].group_id != group_id) continue;
            if (strcmp(s_routes[j].role, s_routes[i].role) != 0) continue;
            if (s_routes[j].node_id != s_routes[i].node_id) continue;

            pins[count++] = s_routes[j].pin;
            sent[j] = true;
        }

        node_entry_t *node = resolve_control_node(s_routes[i].role, s_routes[i].node_id);
        if (!node) continue;
        if (!radio_link_add_peer(node->mac)) continue;

        cJSON *cmd = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd, "t", "c");
        cJSON_AddNumberToObject(cmd, "f", compact_from_code());
        cJSON_AddNumberToObject(cmd, "r", compact_role_code(s_routes[i].role));
        cJSON_AddNumberToObject(cmd, "n", s_routes[i].node_id);
        cJSON_AddStringToObject(cmd, "c", "s");
        if (count == 1) {
            cJSON_AddNumberToObject(cmd, "p", pins[0]);
        } else {
            cJSON *arr = cJSON_AddArrayToObject(cmd, "p");
            for (int p = 0; p < count; p++) cJSON_AddItemToArray(arr, cJSON_CreateNumber(pins[p]));
        }
        cJSON_AddNumberToObject(cmd, "v", value);

        char *msg = cJSON_PrintUnformatted(cmd);
        cJSON_Delete(cmd);
        if (!msg) continue;

        char coalesce_key[48];
        snprintf(coalesce_key, sizeof(coalesce_key), "slider:%s:%d:%d", s_routes[i].role, s_routes[i].node_id, group_id);
        bool ok = radio_link_send_coalesced(node->mac, msg, false, coalesce_key);
        free(msg);
        any = any || ok;
    }

    if (any) set_group_state_local(group_id, value);
    return any;
}

static int group_toggle_value(int group_id) {
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (lamp_catalog_is_active(i) && s_routes[i].assigned &&
            s_routes[i].group_id == group_id && s_routes[i].last_state > 0) {
            return 0;
        }
    }
    return 255;
}

static void update_lamp_button_display(int lamp_id, int on) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;
    if (!lamp_catalog_is_active(lamp_id)) return;

    int val = on ? 1 : 0;

    // Lampu halaman kamar (bath/bed) memakai tombol khusus halaman kamar.
    // Master: MBath*/MBed*/SymphonyMasterBedroom, Guest: GBath*/GBed*/SymphonyGuestBedroom
    // id diambil dari katalog, lihat init_room_lamp_ids().
    bool is_guest_zone = (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST);
    const room_lamp_ids_t *ids = room_lamp_ids_for_zone(is_guest_zone);
    bool is_room_lamp = is_room_lamp_id(lamp_id, ids);

    if (!is_room_lamp) {
        // Non-room lamps: use alias or fallback btLamp{N}
        const button_alias_t *alias = find_alias_entry(
            s_lamp_aliases,
            sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]),
            lamp_id
        );

        if (alias) {
            send_hmi_button_value(alias->button, val);
        } else {
            char name_buf[32];
            snprintf(name_buf, sizeof(name_buf), "btLamp%d", lamp_id);
            send_hmi_button_value(name_buf, val);
        }
    }

    // Tombol halaman kamar untuk zone LCD ini
    if (lamp_id == ids->bath_ceil) send_hmi_button_value("btRoomBathCeil", val);
    if (lamp_id == ids->bath_wall) send_hmi_button_value("btRoomBathWall", val);
    if (lamp_id == ids->bath_blur) send_hmi_button_value("btRoomBathBlur", val);
    if (lamp_id == ids->bed_ceil) send_hmi_button_value("btRoomBedCeil", val);
    if (lamp_id == ids->bed_track) send_hmi_button_value("btRoomBedTrack", val);
    if (lamp_id == ids->bed_wall) send_hmi_button_value("btRoomBedWall", val);
    if (lamp_id == ids->bed_head) send_hmi_button_value("btRoomBedHead", val);
    if (lamp_id == ids->bed_symphony) send_hmi_button_value("btRoomSymphony", val);

    s_lamp_display_state[lamp_id] = on;
}

static void update_group_button_display(int group_id, int on) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return;

    int val = on ? 1 : 0;

    // Check if this is a room group (bath or bed) - use room-specific button only
    // Room groups: Master(3,4), Guest(5,6)
    // These use room buttons like btRoomBath, btRoomBed
    bool is_room_group = (group_id >= 3 && group_id <= 6);

    if (!is_room_group) {
        // Non-room groups: use alias or fallback btGroup{N}
        const button_alias_t *alias = find_alias_entry(
            s_group_aliases,
            sizeof(s_group_aliases) / sizeof(s_group_aliases[0]),
            group_id
        );

        if (alias) {
            send_hmi_button_value(alias->button, val);
        } else {
            char name_buf[32];
            snprintf(name_buf, sizeof(name_buf), "btGroup%d", group_id);
            send_hmi_button_value(name_buf, val);
        }
    }

    // Group mapping based on s_lcd_zone (konfigurasi TETAP LCD):
    // LCD Master: group 3=bath, group 4=bed
    // LCD Guest:  group 5=bath, group 6=bed
    bool is_guest_zone = (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST);

    if (is_guest_zone) {
        if (group_id == 5) send_hmi_button_value("btRoomBath", val);
        if (group_id == 6) send_hmi_button_value("btRoomBed", val);
    } else {
        if (group_id == 3) send_hmi_button_value("btRoomBath", val);
        if (group_id == 4) send_hmi_button_value("btRoomBed", val);
    }

    s_group_display_state[group_id] = on;
}

static void refresh_group_button_from_routes(int group_id) {
    bool has_lamps = false;
    bool all_on = true;

    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (!lamp_catalog_is_active(lamp) ||
            !s_routes[lamp].assigned || s_routes[lamp].group_id != group_id) continue;
        has_lamps = true;
        if (s_routes[lamp].last_state <= 0) {
            all_on = false;
            break;
        }
    }

    if (has_lamps) update_group_button_display(group_id, all_on);
}

static void sync_all_hmi_state(void) {
    update_room_context_display();

    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (!lamp_catalog_is_active(lamp) || !s_routes[lamp].assigned) continue;
        update_lamp_button_display(lamp, s_routes[lamp].last_state > 0);
    }

    for (int g = 0; g < MAX_GROUPS; g++) {
        refresh_group_button_from_routes(g);
    }
}

static void set_route_state_local(int lamp_id, int value) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS || !s_routes[lamp_id].assigned) return;

    s_routes[lamp_id].last_state = value;
    sync_all_hmi_state();
}

static void set_group_state_local(int group_id, int value) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return;

    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (!s_routes[lamp].assigned || s_routes[lamp].group_id != group_id) continue;
        s_routes[lamp].last_state = value;
    }

    sync_all_hmi_state();
}

static void set_group_state_local_if_valid(int group_id, int value) {
    if (group_id >= 0 && group_id < MAX_GROUPS) {
        set_group_state_local(group_id, value);
    }
}

static void set_lamp_state_local_if_valid(int lamp_id, int value) {
    if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
        set_route_state_local(lamp_id, value);
    }
}

static void send_hello_packet(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "hello", true);
    cJSON_AddStringToObject(root, "role", "lcd");
    cJSON_AddNumberToObject(root, "node", lcd_node_id());
    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (msg) {
        radio_link_send_urgent(bcast, msg);
        if (s_gw_paired) {
            radio_link_send_urgent(s_gw_mac, msg);
        }
        free(msg);
    }
    s_last_hello_ms = radio_link_now_ms();
}

static void start_gateway_pairing_from_lcd(void) {
    s_node_pairing_mode = true;
    s_node_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
    gw_protocol_request_pairing(true);
    nextion_log("Pairing dibuka");
    ESP_LOGD(TAG, "GPIO0: mode gateway membuka pairing node/LCD selama 2 menit");
}

static void start_lcd_gateway_search_from_button(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};

    lcd_store_erase_gw_mac();
    memset(s_gw_mac, 0xFF, sizeof(s_gw_mac));
    s_gw_paired = false;
    s_gw_pairing_mode = true;
    s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
    s_current_channel = 1;

    radio_link_restart(s_current_channel);
    radio_link_add_peer(bcast);
    send_hello_packet();

    nextion_log("Mencari GW...");
    ESP_LOGD(TAG, "GPIO0: mode LCD node mencari gateway selama 2 menit");
}

static void trigger_pairing_from_button(void) {
    if (s_integrated_gateway) {
        start_gateway_pairing_from_lcd();
    } else {
        start_lcd_gateway_search_from_button();
    }
}

static void nextion_log(const char *msg) {
    if (!s_nextion_ready || !msg || msg[0] == '\0') return;
    char buf[128];
    snprintf(buf, sizeof(buf), "tLog.txt=\"%s\"", msg);
    nextion_send_cmd(buf);
}

void lcd_logic_post_log(const char *msg) {
    nextion_log(msg);
}

void lcd_logic_show_time(bool wifi_connected) {
    static char last_logged_jam[16] = "";
    static const char *time_fields[] = {"tJam", "tTime", "tClock"};
    static const char *date_fields[] = {"tTanggal", "tDate", "tTgl"};
    time_t now;
    struct tm timeinfo;
    char jam[16];
    char tgl_long[48];
    char cmd_buf[96];

    time(&now);
    localtime_r(&now, &timeinfo);
    strftime(jam, sizeof(jam), "%H:%M", &timeinfo);
    strftime(tgl_long, sizeof(tgl_long), "%A, %d %B %Y", &timeinfo);

    for (size_t i = 0; i < sizeof(time_fields) / sizeof(time_fields[0]); i++) {
        snprintf(cmd_buf, sizeof(cmd_buf), "%s.txt=\"%s\"", time_fields[i], jam);
        nextion_send_cmd(cmd_buf);
        snprintf(cmd_buf, sizeof(cmd_buf), "ref %s", time_fields[i]);
        nextion_send_cmd(cmd_buf);
    }
    for (size_t i = 0; i < sizeof(date_fields) / sizeof(date_fields[0]); i++) {
        snprintf(cmd_buf, sizeof(cmd_buf), "%s.txt=\"%s\"", date_fields[i], tgl_long);
        nextion_send_cmd(cmd_buf);
        snprintf(cmd_buf, sizeof(cmd_buf), "ref %s", date_fields[i]);
        nextion_send_cmd(cmd_buf);
    }
    update_wifi_icon_display(wifi_connected);

    if (strcmp(last_logged_jam, jam) != 0) {
        strncpy(last_logged_jam, jam, sizeof(last_logged_jam) - 1);
        last_logged_jam[sizeof(last_logged_jam) - 1] = '\0';
        ESP_LOGD(TAG, "Update jam lokal Nextion: tJam.txt=\"%s\" wifi=%d", jam, wifi_connected ? 1 : 0);
    }
}

static void update_map_fields_display(const char *role, int node, int pin, int group) {
    char cmd_buf[96];
    const char *group_name = group_display_name(group);

    if (role) {
        snprintf(cmd_buf, sizeof(cmd_buf), "tRole.txt=\"%s\"", role);
        nextion_send_cmd(cmd_buf);
    }

    snprintf(cmd_buf, sizeof(cmd_buf), "nNode.val=%d", node);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "nPin.val=%d", pin);
    nextion_send_cmd(cmd_buf);

    snprintf(cmd_buf, sizeof(cmd_buf), "vaGrp.val=%d", group);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "nGrp.val=%d", group);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "nGroup.val=%d", group);
    nextion_send_cmd(cmd_buf);

    snprintf(cmd_buf, sizeof(cmd_buf), "tGrpName.txt=\"%s\"", group_name);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "tGrp.txt=\"%s\"", group_name);
    nextion_send_cmd(cmd_buf);
    snprintf(cmd_buf, sizeof(cmd_buf), "tGroup.txt=\"%s\"", group_name);
    nextion_send_cmd(cmd_buf);

}

static void clear_map_fields_display(void) {
    update_map_fields_display("", 0, 0, -1);
}

static void apply_lamp_map_response(cJSON *root) {
    cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
    cJSON *jassigned = cJSON_GetObjectItem(root, "assigned");
    if (!cJSON_IsNumber(jlamp)) return;

    int lamp = jlamp->valueint;
    if (lamp < 0 || lamp >= MAX_LAMPS || !lamp_catalog_is_active(lamp)) return;

    bool assigned = cJSON_IsBool(jassigned) && cJSON_IsTrue(jassigned);
    bool show = (s_pending_load_map_lamp == lamp);

    if (assigned) {
        cJSON *jrole = cJSON_GetObjectItem(root, "role");
        cJSON *jnode = cJSON_GetObjectItem(root, "node");
        cJSON *jpin  = cJSON_GetObjectItem(root, "pin");
        cJSON *jgrp  = cJSON_GetObjectItem(root, "group");
        cJSON *jstate = cJSON_GetObjectItem(root, "state");

        if (cJSON_IsString(jrole) && cJSON_IsNumber(jnode) &&
            cJSON_IsNumber(jpin) && cJSON_IsNumber(jgrp)) {
            memset(&s_routes[lamp], 0, sizeof(lamp_route_t));
            s_routes[lamp].assigned = true;
            strncpy(s_routes[lamp].role, jrole->valuestring, sizeof(s_routes[lamp].role) - 1);
            s_routes[lamp].node_id = jnode->valueint;
            s_routes[lamp].pin = jpin->valueint;
            s_routes[lamp].group_id = jgrp->valueint;
            if (cJSON_IsNumber(jstate)) s_routes[lamp].last_state = jstate->valueint;
            lcd_store_save_routes(s_routes, MAX_LAMPS);
            sync_all_hmi_state();

            if (show) {
                update_map_fields_display(s_routes[lamp].role, s_routes[lamp].node_id, s_routes[lamp].pin, s_routes[lamp].group_id);
                nextion_log("Memori gateway dimuat");
                s_pending_load_map_lamp = -1;
            }
        }
    } else {
        memset(&s_routes[lamp], 0, sizeof(lamp_route_t));
        lcd_store_save_routes(s_routes, MAX_LAMPS);
        sync_all_hmi_state();

        if (show) {
            clear_map_fields_display();
            nextion_log("Lampu KOSONG");
            s_pending_load_map_lamp = -1;
        }
    }
}

static bool parse_node_mac(cJSON *obj, uint8_t mac[6]) {
    cJSON *jmac = cJSON_GetObjectItem(obj, "mac");
    if (cJSON_IsArray(jmac) && cJSON_GetArraySize(jmac) >= 6) {
        for (int i = 0; i < 6; i++) {
            cJSON *b = cJSON_GetArrayItem(jmac, i);
            if (!cJSON_IsNumber(b) || b->valueint < 0 || b->valueint > 255) return false;
            mac[i] = (uint8_t)b->valueint;
        }
        return true;
    }

    cJSON *jtext = cJSON_GetObjectItem(obj, "mac_text");
    if (!cJSON_IsString(jtext)) jtext = cJSON_GetObjectItem(obj, "mac_str");
    if (!cJSON_IsString(jtext)) return false;

    unsigned int b[6];
    if (sscanf(jtext->valuestring, "%02x:%02x:%02x:%02x:%02x:%02x",
               &b[0], &b[1], &b[2], &b[3], &b[4], &b[5]) != 6) {
        return false;
    }

    for (int i = 0; i < 6; i++) mac[i] = (uint8_t)b[i];
    return true;
}

static void apply_node_list_response(cJSON *root) {
    cJSON *nodes = cJSON_GetObjectItem(root, "nodes");
    if (!cJSON_IsArray(nodes)) return;

    memset(s_nodes, 0, sizeof(s_nodes));
    s_node_count = 0;

    int count = cJSON_GetArraySize(nodes);
    for (int i = 0; i < count && s_node_count < MAX_NODE; i++) {
        cJSON *obj = cJSON_GetArrayItem(nodes, i);
        cJSON *jrole = cJSON_GetObjectItem(obj, "role");
        cJSON *jnode = cJSON_GetObjectItem(obj, "node");
        cJSON *jactive = cJSON_GetObjectItem(obj, "active");
        uint8_t mac[6];

        if (!cJSON_IsString(jrole) || !cJSON_IsNumber(jnode) || !parse_node_mac(obj, mac)) {
            continue;
        }

        node_entry_t *entry = &s_nodes[s_node_count++];
        memcpy(entry->mac, mac, sizeof(entry->mac));
        strncpy(entry->role, jrole->valuestring, sizeof(entry->role) - 1);
        entry->role[sizeof(entry->role) - 1] = '\0';
        entry->node_id = jnode->valueint;
        entry->active = !cJSON_IsBool(jactive) || cJSON_IsTrue(jactive);
        if (entry->active) radio_link_add_peer(entry->mac);
    }

    lcd_store_save_nodes(s_nodes, s_node_count);
    ESP_LOGD(TAG, "Node list dari gateway disimpan: %d node", s_node_count);

    cJSON *jcomplete = cJSON_GetObjectItem(root, "complete");
    if (cJSON_IsBool(jcomplete) && !cJSON_IsTrue(jcomplete)) {
        cJSON *jmissing = cJSON_GetObjectItem(root, "missing_text");
        if (cJSON_IsString(jmissing) && jmissing->valuestring[0] != '\0') {
            char msg[96];
            snprintf(msg, sizeof(msg), "Belum paired: %s", jmissing->valuestring);
            nextion_log(msg);
        } else {
            nextion_log("Pairing belum lengkap");
        }
    } else if (cJSON_IsBool(jcomplete) && cJSON_IsTrue(jcomplete)) {
        nextion_log("Pairing lengkap");
    }
}

static void apply_pairing_status_response(cJSON *root) {
    cJSON *jcomplete = cJSON_GetObjectItem(root, "complete");
    cJSON *jmissing = cJSON_GetObjectItem(root, "missing_text");

    if (cJSON_IsBool(jcomplete) && cJSON_IsTrue(jcomplete)) {
        nextion_log("Pairing lengkap");
        return;
    }

    if (cJSON_IsString(jmissing) && jmissing->valuestring[0] != '\0') {
        char msg[96];
        snprintf(msg, sizeof(msg), "Belum paired: %s", jmissing->valuestring);
        nextion_log(msg);
    } else {
        nextion_log("Pairing belum lengkap");
    }
}

static bool handle_hmi_command_id(int id) {
    if (id == HMI_CMD_SYNC) {
        sync_all_hmi_state();
        request_node_list_from_gateway();
        request_all_lamp_maps_from_gateway();
        return true;
    }

    if (id == HMI_CMD_REQUEST_GATEWAY_MAPS) {
        request_gateway_mapping_from_hmi();
        return true;
    }

    if (id == HMI_CMD_CLEAR_ALL_MAPS) {
        clear_all_maps_local_and_gateway();
        return true;
    }

    if (id == HMI_CMD_RESET_PAIRED_NODES) {
        reset_all_paired_nodes_and_start_pairing();
        return true;
    }

    if (id == HMI_CMD_ROOM_MASTER) {
        set_room_context(true);
        return true;
    }

    if (id == HMI_CMD_ROOM_GUEST) {
        set_room_context(false);
        return true;
    }

    int room_lamp_id = room_lamp_id_from_hmi(id);
    if (room_lamp_id >= 0 && room_lamp_id < MAX_LAMPS && lamp_catalog_is_active(room_lamp_id)) {
        int value = (s_routes[room_lamp_id].last_state > 0) ? 0 : 255;
        // Always update local state first (optimistic update)
        if (room_lamp_id >= 0 && room_lamp_id < MAX_LAMPS && s_routes[room_lamp_id].assigned) {
            s_routes[room_lamp_id].last_state = value;
            update_lamp_button_display(room_lamp_id, value > 0);
        }
        if (!send_lamp_value(room_lamp_id, value)) {
            nextion_log("Lampu gagal");
        }
        return true;
    }

    int room_group_id = room_group_id_from_hmi(id);
    if (room_group_id >= 0 && room_group_id < MAX_GROUPS) {
        int value = group_toggle_value(room_group_id);
        // Always update local state first (optimistic update)
        set_group_state_local(room_group_id, value);
        if (!send_group_value(room_group_id, value)) {
            nextion_log("Group gagal");
        }
        return true;
    }

    if (id >= HMI_CMD_LAMP_BASE && id < (HMI_CMD_LAMP_BASE + MAX_LAMPS)) {
        int lamp_id = id - HMI_CMD_LAMP_BASE;
        if (!lamp_catalog_is_active(lamp_id)) return true;
        int value = (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].last_state > 0) ? 0 : 255;
        // Always update local state first (optimistic update)
        if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
            s_routes[lamp_id].last_state = value;
            update_lamp_button_display(lamp_id, value > 0);
        }
        if (!send_lamp_value(lamp_id, value)) {
            nextion_log("Lampu gagal");
        }
        return true;
    }

    if (id >= HMI_CMD_GROUP_BASE && id < (HMI_CMD_GROUP_BASE + MAX_GROUPS)) {
        int group_id = id - HMI_CMD_GROUP_BASE;
        int value = group_toggle_value(group_id);
        // Always update local state first (optimistic update)
        set_group_state_local(group_id, value);
        if (!send_group_value(group_id, value)) {
            nextion_log("Group gagal");
        }
        return true;
    }

    return false;
}

static void lcd_on_recv(const uint8_t *mac, const char *json_str) {
    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *jack = cJSON_GetObjectItem(root, "ack");
    if (cJSON_IsNumber(jack)) {
        remove_pending_by_ack((uint16_t)jack->valueint, mac);
        cJSON_Delete(root);
        return;
    }

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    cJSON *jfrom = cJSON_GetObjectItem(root, "from");
    cJSON *jid_ack = cJSON_GetObjectItem(root, "id_ack");
    bool from_gateway = s_gw_paired && mac_equal(s_gw_mac, mac);
    bool pairing_req_from_gateway =
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "req") == 0 &&
        cJSON_IsString(jfrom) && strcmp(jfrom->valuestring, "gw") == 0;

    // Debug: log all messages from gateway
    if (from_gateway && cJSON_IsString(jtype)) {
        ESP_LOGI(TAG, "LCD RX from GW: type=%s", jtype->valuestring);
    }

    if (cJSON_IsNumber(jid_ack) && (from_gateway || pairing_req_from_gateway)) {
        send_ack_fast(mac, (uint16_t)jid_ack->valueint);
    }

    if (from_gateway &&
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "rotate_aes") == 0) {
        handle_rotate_aes(root);
        cJSON_Delete(root);
        return;
    }

    if (from_gateway &&
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) &&
        (strcmp(jcmd->valuestring, "ota_start") == 0 || strcmp(jcmd->valuestring, "ota") == 0)) {
        digitels_ota_start_from_json(root);
        cJSON_Delete(root);
        return;
    }

    if (from_gateway &&
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "nextion_ota") == 0) {
        ESP_LOGW(TAG, "GW-LCD: Received nextion_ota command from gateway");
        start_nextion_ota_from_json(root);
        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "sync_lamp") == 0) {
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jv = cJSON_GetObjectItem(root, "v");
        // Update display state even if route not assigned - display should always sync
        if (cJSON_IsNumber(jid) && cJSON_IsNumber(jv) &&
            jid->valueint >= 0 && jid->valueint < MAX_LAMPS) {
            int lamp_id = jid->valueint;
            int value = jv->valueint > 0 ? 255 : 0;
            s_routes[lamp_id].last_state = value;
            // Update display for this lamp only (faster than full sync)
            if (lamp_catalog_is_active(lamp_id)) {
                update_lamp_button_display(lamp_id, value > 0);
            }
        }
        cJSON_Delete(root);
        return;
    }

    if (cJSON_IsString(jtype) &&
        (strcmp(jtype->valuestring, "sync_grup") == 0 ||
         strcmp(jtype->valuestring, "sync_group") == 0)) {
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jv = cJSON_GetObjectItem(root, "v");
        if (cJSON_IsNumber(jid) && cJSON_IsNumber(jv) &&
            jid->valueint >= 0 && jid->valueint < MAX_GROUPS) {
            update_group_button_display(jid->valueint, jv->valueint > 0);
        }
        cJSON_Delete(root);
        return;
    }

    cJSON *jhello = cJSON_GetObjectItem(root, "hello");
    if (cJSON_IsBool(jhello) && cJSON_IsTrue(jhello)) {
        cJSON *jrole = cJSON_GetObjectItem(root, "role");
        cJSON *jnode = cJSON_GetObjectItem(root, "node");
        if (s_integrated_gateway &&
            cJSON_IsString(jrole) && cJSON_IsNumber(jnode) &&
            (strcmp(jrole->valuestring, "dimmer") == 0 || strcmp(jrole->valuestring, "relay") == 0) &&
            (s_node_pairing_mode || find_node_by_role_id(jrole->valuestring, jnode->valueint) >= 0)) {

            register_or_update_node(mac, jrole->valuestring, jnode->valueint);

            cJSON *req = proto_make_req("lcd", jrole->valuestring, jnode->valueint);
            char *msg = cJSON_PrintUnformatted(req);
            cJSON_Delete(req);
            if (msg) {
                radio_link_send_queued(mac, msg, true);
                free(msg);
            }
            nextion_log("Node ditemukan");
        }
    }

    // Pairing konfirmasi dari gateway
    if (pairing_req_from_gateway && !s_gw_paired) {

        memcpy(s_gw_mac, mac, 6);
        s_gw_paired = true;
        s_gw_pairing_mode = false; 
        
        lcd_store_save_gw_mac(s_gw_mac);
        lcd_store_save_gw_channel(s_current_channel);
        radio_link_add_peer(s_gw_mac);
        restore_known_local_peers();
        
        ESP_LOGD(TAG, "Berhasil Pairing ke Gateway di Channel %d!", s_current_channel);
        nextion_log("Terkoneksi ke GW!");
        request_room_name_from_gateway();
        request_node_list_from_gateway();
        request_pairing_status_from_gateway();
        request_all_lamp_maps_from_gateway();
    }
    
    // Tangkap data waktu dari Gateway
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "time") == 0) {
        cJSON *jtime = cJSON_GetObjectItem(root, "time");
        if (!cJSON_IsString(jtime)) jtime = cJSON_GetObjectItem(root, "jam");
        cJSON *jdate = cJSON_GetObjectItem(root, "date");
        if (!cJSON_IsString(jdate)) jdate = cJSON_GetObjectItem(root, "tgl");
        cJSON *jwifi = cJSON_GetObjectItem(root, "wifi");

        char cmd_buf[64];
        if (cJSON_IsString(jtime)) {
            snprintf(cmd_buf, sizeof(cmd_buf), "tJam.txt=\"%s\"", jtime->valuestring);
            nextion_send_cmd(cmd_buf);
        }
        if (cJSON_IsString(jdate)) {
            snprintf(cmd_buf, sizeof(cmd_buf), "tTanggal.txt=\"%s\"", jdate->valuestring);
            nextion_send_cmd(cmd_buf);
        }
        if (cJSON_IsBool(jwifi)) {
            update_wifi_icon_display(cJSON_IsTrue(jwifi));
        }
    }
    
    // Tangkap balasan dari Gateway untuk Nextion
    if (from_gateway &&
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cfg_resp") == 0) {
        cJSON *jresp = cJSON_GetObjectItem(root, "resp");
        if (cJSON_IsString(jresp)) {
            if (strcmp(jresp->valuestring, "lamp_map") == 0) {
                apply_lamp_map_response(root);
            } else if (strcmp(jresp->valuestring, "pairing") == 0) {
                cJSON *jact = cJSON_GetObjectItem(root, "active");
                if (cJSON_IsBool(jact) && cJSON_IsTrue(jact)) nextion_log("GW Pairing Dibuka");
                else nextion_log("GW Pairing Ditutup");
                apply_pairing_status_response(root);
            } else if (strcmp(jresp->valuestring, "pair_rf_channel") == 0) {
                nextion_log("Kinetik Dipairing");
            } else if (strcmp(jresp->valuestring, "unpair_rf_channel") == 0 || strcmp(jresp->valuestring, "unpair_rf_all") == 0) {
                nextion_log("Kinetik Dihapus");
            } else if (strcmp(jresp->valuestring, "room_name") == 0) {
                cJSON *jname = cJSON_GetObjectItem(root, "name");
                if (cJSON_IsString(jname)) {
                    if (jname->valuestring[0] != '\0') {
                        lcd_store_save_room_name(jname->valuestring);
                        update_room_name_display(jname->valuestring);
                    }
                }
            } else if (strcmp(jresp->valuestring, "node_list") == 0) {
                apply_node_list_response(root);
            } else if (strcmp(jresp->valuestring, "pairing_status") == 0) {
                apply_pairing_status_response(root);
            } else if (strcmp(jresp->valuestring, "clear_all_lamp_maps") == 0) {
                nextion_log("Map gateway dihapus");
            } else if (strcmp(jresp->valuestring, "reset_node") == 0) {
                nextion_log("Node Di-restart");
            } else if (strcmp(jresp->valuestring, "factory_reset_node") == 0) {
                nextion_log("Node Di-reset");
            }
        }
    }

    // Handle lamp_state broadcast from gateway (real-time status update)
    if (from_gateway &&
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "lamp_state") == 0) {
        cJSON *jlamp = cJSON_GetObjectItem(root, "lamp");
        cJSON *jvalue = cJSON_GetObjectItem(root, "value");
        ESP_LOGI(TAG, "LCD: received lamp_state from GW: from_gateway=%d", from_gateway);
        if (cJSON_IsNumber(jlamp) && cJSON_IsNumber(jvalue)) {
            int lamp_id = jlamp->valueint;
            int value = jvalue->valueint;
            ESP_LOGI(TAG, "LCD: lamp_state lamp=%d value=%d assigned=%d",
                     lamp_id, value,
                     (lamp_id >= 0 && lamp_id < MAX_LAMPS) ? s_routes[lamp_id].assigned : -1);
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                s_routes[lamp_id].last_state = value;
                update_lamp_button_display(lamp_id, value > 0);
                ESP_LOGI(TAG, "LCD: Lamp state update applied: lamp=%d value=%d", lamp_id, value);
            }
        }
    }

    cJSON *jt_compact = cJSON_GetObjectItem(root, "t");
    if (cJSON_IsString(jt_compact) && strcmp(jt_compact->valuestring, "s") == 0) {
        cJSON *jr = cJSON_GetObjectItem(root, "r");
        cJSON *jid = cJSON_GetObjectItem(root, "n");
        cJSON *jch = cJSON_GetObjectItem(root, "ch");
        const char *role = cJSON_IsNumber(jr) ? compact_role_name(jr->valueint) : NULL;

        if (role && cJSON_IsNumber(jid) && cJSON_IsArray(jch)) {
            register_or_update_node(mac, role, jid->valueint);
            bool matched_route = false;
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
                if (!cJSON_IsNumber(jp) || !cJSON_IsNumber(jv)) continue;

                for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
                    if (!s_routes[lamp].assigned) continue;
                    if (strcmp(s_routes[lamp].role, role) == 0 &&
                        s_routes[lamp].node_id == jid->valueint &&
                        s_routes[lamp].pin == jp->valueint) {
                        s_routes[lamp].last_state = jv->valueint;
                        matched_route = true;
                    }
                }
            }

            if (matched_route) {
                sync_all_hmi_state();
            }
        }
    } else if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "status") == 0) {
        cJSON *jfrom_status = cJSON_GetObjectItem(root, "from");
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jch = cJSON_GetObjectItem(root, "ch");
        if (cJSON_IsString(jfrom_status) && cJSON_IsNumber(jid) && cJSON_IsArray(jch)) {
            register_or_update_node(mac, jfrom_status->valuestring, jid->valueint);
            bool matched_route = false;
            int count = cJSON_GetArraySize(jch);
            for (int i = 0; i < count; i++) {
                cJSON *obj = cJSON_GetArrayItem(jch, i);
                cJSON *jp = cJSON_GetObjectItem(obj, "p");
                cJSON *jv = cJSON_GetObjectItem(obj, "v");
                if (!cJSON_IsNumber(jp) || !cJSON_IsNumber(jv)) continue;

                for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
                    if (!s_routes[lamp].assigned) continue;
                    if (strcmp(s_routes[lamp].role, jfrom_status->valuestring) == 0 &&
                        s_routes[lamp].node_id == jid->valueint &&
                        s_routes[lamp].pin == jp->valueint) {
                        s_routes[lamp].last_state = jv->valueint;
                        matched_route = true;
                    }
                }
            }

            if (matched_route) {
                sync_all_hmi_state();
            }
        }
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "control") == 0) {
        cJSON *jtarget = cJSON_GetObjectItem(root, "target");
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jvalue = cJSON_GetObjectItem(root, "value");
        if (cJSON_IsString(jtarget) && cJSON_IsNumber(jid) && cJSON_IsNumber(jvalue)) {
            if (strcmp(jtarget->valuestring, "lamp") == 0) {
                send_lamp_value(jid->valueint, jvalue->valueint);
            } else if (strcmp(jtarget->valuestring, "group") == 0) {
                send_group_value(jid->valueint, jvalue->valueint);
            }
        }
    }

    cJSON_Delete(root);
}

static void on_nextion_touch(uint8_t page, uint8_t component, bool pressed) {
    if (!pressed) return;
    ESP_LOGD(TAG, "Touch event: Page %d, Comp %d", page, component);
    if (component == 0xFF) {
        sync_all_hmi_state();
        return;
    }
    // Handle LAMP buttons (IDs 100-127) and GROUP buttons (IDs 200-206)
    // via touch events from Nextion
    if (component >= HMI_CMD_LAMP_BASE ||
        (component >= HMI_CMD_GROUP_BASE && component < HMI_CMD_GROUP_BASE + MAX_GROUPS)) {
        handle_hmi_command_id(component);
    }
}

static void on_nextion_str(const char *str) {
    ESP_LOGD(TAG, "Parsing Nextion String: %s", str);

    const char *cmd_str = str;
    while (*cmd_str == ' ' || *cmd_str == '\t' || *cmd_str == '\r' || *cmd_str == '\n' || *cmd_str == '"') cmd_str++;

    if (strncmp(cmd_str, "prh ", 4) == 0 || strncmp(cmd_str, "PRH ", 4) == 0) {
        int id = atoi(cmd_str + 4);
        if (!handle_hmi_command_id(id)) {
            ESP_LOGW(TAG, "ID HMI tidak dikenal: %d", id);
        }
        return;
    }

    // Format: CMD:LAMP:<id>
    // Format: CMD:LAMP_SET:<id>:<0|1>
    // Format: CMD:ROOM:<MASTER|GUEST>
    // Format: CMD:GROUP:<id>
    // Format: CMD:GROUP_SET:<id>:<0|1>
    // Format: CMD:LCDPAIR
    // Format: CMD:NODEPAIR
    // Format: CMD:NODE_SET:<role>:<node>:<ch>[:<0|1|0-255|ON|OFF>]
    // Format: CMD:CH_SET:<role>:<node>:<ch>[:<0|1|0-255|ON|OFF>]
    // Format: CMD:SET:<role>:<node>:<ch>[:<0|1|0-255|ON|OFF>]
    // Format: CMD:RELAY:<node>:<ch>[:<0|1|ON|OFF>]
    // Format: CMD:DIMMER:<node>:<ch>[:<0-255>]
    // Format: CMD:PAIR:<role>:<node>:<ch>
    // Format: CMD:UNPAIR:<role>:<node>:<ch>
    // Format: CMD:SLIDER:<mode>:<group_id>[:<group_id>...]
    // Format: CMD:SLIDER_RAW:<0-100>:<group_id>[:<group_id>...]
    // Format: CMD:SYNC
    // Format: CMD:RESET:<role>:<node>
    // Format: CMD:REBOOT or CMD:RESET_SELF
    // Format: CMD:MAPSEL:<lamp_id>
    // Format: CMD:MAP:<lamp_id>:<role>:<node>:<pin>:<group_id>
    // Format: CMD:UNMAP:<lamp_id>
    // Format: CMD:CLEAR_MAPS
    // Format: CMD:GETMAP[:<lamp_id>]

    if (!(strncmp(cmd_str, "CMD:", 4) == 0 || strncmp(cmd_str, "cmd:", 4) == 0 || strncmp(cmd_str, "Cmd:", 4) == 0)) return;

    cJSON *cmd = cJSON_CreateObject();
    bool send = false;
    
    // Copy str because strtok modifies the string
    char buf[128];
    strncpy(buf, cmd_str + 4, sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';

    char *token = trim_cmd_field(strtok(buf, ":"));
    if (!token) {
        cJSON_Delete(cmd);
        return;
    }
    uppercase_ascii(token);

    bool handled = false;

    if (strcmp(token, "SYNC") == 0 ||
        strcmp(token, "REFRESH") == 0 ||
        strcmp(token, "PAGE") == 0) {
        handled = true;
        sync_all_hmi_state();
        request_node_list_from_gateway();
        request_pairing_status_from_gateway();
        request_all_lamp_maps_from_gateway();
        nextion_log("Minta config GW...");
    } else if (strcmp(token, "CH") == 0 ||
               strcmp(token, "CHANNEL") == 0 ||
               strcmp(token, "CH_WIFI") == 0) {
        handled = true;
        show_wifi_channel_in_log();
    } else if (strcmp(token, "GETMAPS") == 0 ||
               strcmp(token, "MAPPING") == 0 ||
               strcmp(token, "LOAD") == 0 ||
               strcmp(token, "LOADMEM") == 0 ||
               strcmp(token, "LOAD_MEM") == 0 ||
               strcmp(token, "LOAD_MEMORY") == 0 ||
               strcmp(token, "MEMORY") == 0 ||
               strcmp(token, "MEMLOAD") == 0 ||
               strcmp(token, "MEM_LOAD") == 0 ||
               strcmp(token, "LOADMAPS") == 0 ||
               strcmp(token, "MAPLOAD") == 0 ||
               strcmp(token, "LOAD_MAPPING") == 0 ||
               strcmp(token, "GET_MAPPING") == 0 ||
               strcmp(token, "NODELIST") == 0) {
        handled = true;
        request_gateway_mapping_from_hmi();
    } else if (strcmp(token, "LAMP") == 0) {
        char *id_str = strtok(NULL, ":");
        if (id_str) {
            int lamp_id = parse_lamp_id(id_str);
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS) s_selected_map_lamp = lamp_id;
            int value = (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].last_state > 0) ? 0 : 255;
            handled = true;
            // Always update local state first (optimistic update)
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                s_routes[lamp_id].last_state = value;
                update_lamp_button_display(lamp_id, value > 0);
            }
            if (!send_lamp_value(lamp_id, value)) nextion_log("Lampu gagal");
        }
    } else if (strcmp(token, "LAMP_SET") == 0) {
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (id_str && val_str) {
            int lamp_id = parse_lamp_id(id_str);
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS) s_selected_map_lamp = lamp_id;
            int value = atoi(val_str) > 0 ? 255 : 0;
            handled = true;
            // Always update local state first (optimistic update)
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                s_routes[lamp_id].last_state = value;
                update_lamp_button_display(lamp_id, value > 0);
            }
            if (!send_lamp_value(lamp_id, value)) nextion_log("Lampu gagal");
        }
    } else if (strcmp(token, "MAPSEL") == 0 ||
               strcmp(token, "SELECTMAP") == 0 ||
               strcmp(token, "SELECT_LAMP") == 0) {
        char *id_str = strtok(NULL, ":");
        handled = true;
        if (id_str) {
            int lamp_id = parse_lamp_id(id_str);
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
                show_selected_lamp_map(lamp_id);
            } else {
                nextion_log("Lampu tidak valid");
            }
        }
    } else if (strcmp(token, "ROOM") == 0) {
        char *room_str = strtok(NULL, ":");
        handled = true;
        if (room_str) {
            if (strcmp(room_str, "MASTER") == 0 || strcmp(room_str, "Master") == 0 ||
                strcmp(room_str, "MBR") == 0 || strcmp(room_str, "M") == 0) {
                set_room_context(true);
            } else if (strcmp(room_str, "GUEST") == 0 || strcmp(room_str, "Guest") == 0 ||
                       strcmp(room_str, "GBR") == 0 || strcmp(room_str, "G") == 0) {
                set_room_context(false);
            } else {
                nextion_log("Room tidak valid");
            }
        }
    } else if (strcmp(token, "GROUP") == 0) {
        char *id_str = strtok(NULL, ":");
        if (id_str) {
            int group_id = parse_group_id(id_str);
            int value = group_toggle_value(group_id);
            handled = true;
            // Always update local state first (optimistic update)
            set_group_state_local(group_id, value);
            if (!send_group_value(group_id, value)) nextion_log("Group gagal");
        }
    } else if (strcmp(token, "GROUP_SET") == 0) {
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (id_str && val_str) {
            int group_id = parse_group_id(id_str);
            int value = atoi(val_str) > 0 ? 255 : 0;
            handled = true;
            // Always update local state first (optimistic update)
            set_group_state_local(group_id, value);
            if (!send_group_value(group_id, value)) nextion_log("Group gagal");
        }
    } else if (strcmp(token, "DIM") == 0) {
        char *target = strtok(NULL, ":");
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (target && id_str && val_str) {
            handled = true;
            if (strcmp(target, "GROUP") == 0) {
                int group_id = parse_group_id(id_str);
                int value = atoi(val_str);
                // Always update local state first (optimistic update)
                set_group_state_local(group_id, value);
                if (!send_group_value(group_id, value)) nextion_log("Dim group gagal");
            } else {
                int lamp_id = parse_lamp_id(id_str);
                int value = atoi(val_str);
                // Always update local state first (optimistic update)
                if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                    s_routes[lamp_id].last_state = value;
                    update_lamp_button_display(lamp_id, value > 0);
                }
                if (!send_lamp_value(lamp_id, value)) nextion_log("Dim lampu gagal");
            }
        }
    } else if (strcmp(token, "SLIDER") == 0 || strcmp(token, "SLIDER_RAW") == 0 ||
               strcmp(token, "SLIDER_LIVE") == 0 || strcmp(token, "SLIDER_RAW_LIVE") == 0 ||
               strcmp(token, "SLIDER_END") == 0 || strcmp(token, "SLIDER_RAW_END") == 0) {
        char *mode_str = strtok(NULL, ":");
        char *group_str = strtok(NULL, ":");
        handled = true;
        if (mode_str && group_str) {
            int mode = atoi(mode_str);
            bool raw = strcmp(token, "SLIDER_RAW") == 0 || strcmp(token, "SLIDER_RAW_LIVE") == 0 || strcmp(token, "SLIDER_RAW_END") == 0;
            bool live = strcmp(token, "SLIDER_LIVE") == 0 || strcmp(token, "SLIDER_RAW_LIVE") == 0;
            bool force = strcmp(token, "SLIDER_END") == 0 || strcmp(token, "SLIDER_RAW_END") == 0;
            if (raw) {
                mode = slider_raw_to_mode(mode);
            }
            int value = slider_mode_to_value(mode);
            int sent_count = 0;

            while (group_str) {
                int group_id = parse_group_id(group_str);
                if (group_id >= 0 && slider_group_tx_allowed(group_id, value, force)) {
                    // Always update local state first (optimistic update)
                    set_group_state_local(group_id, value);
                    if (live) {
                        if (send_group_value_stream(group_id, value)) sent_count++;
                    } else {
                        if (send_group_value(group_id, value)) sent_count++;
                    }
                }
                group_str = strtok(NULL, ":");
            }

            if (sent_count == 0) {
                nextion_log("Slider gagal");
            }
        } else {
            ESP_LOGE(TAG, "Format CMD:SLIDER kurang argumen");
        }
    } else if (strcmp(token, "GWPAIR") == 0) {
        handled = true;
        if (s_integrated_gateway) {
            request_gateway_pairing_from_nextion();
        } else {
            nextion_log("Gunakan LCDPAIR");
        }
    } else if (strcmp(token, "NODEPAIR") == 0) {
        handled = true;
        if (s_integrated_gateway) {
            request_gateway_pairing_from_nextion();
        } else {
            nextion_log("Pair node di gateway");
        }
    } else if (strcmp(token, "LCDPAIR") == 0) {
        handled = true;
        if (s_integrated_gateway) {
            start_gateway_pairing_from_lcd();
        } else {
            start_lcd_gateway_search_from_button();
        }
    } else if (strcmp(token, "NODE_SET") == 0 ||
               strcmp(token, "CH_SET") == 0 ||
               strcmp(token, "NODE") == 0 ||
               strcmp(token, "SET") == 0) {
        char *role = trim_cmd_field(strtok(NULL, ":"));
        char *node = trim_cmd_field(strtok(NULL, ":"));
        char *ch   = trim_cmd_field(strtok(NULL, ":"));
        char *val  = trim_cmd_field(strtok(NULL, ":"));
        if (role && node && ch) {
            int value = val ? normalize_node_set_value(val) : 255;
            handled = true;
            if (send_node_set_command(normalize_node_role(role), atoi(node), atoi(ch), value)) {
                nextion_log("Node set dikirim");
            } else {
                nextion_log("Node set gagal");
            }
        }
    } else if (strcmp(token, "RELAY") == 0 || strcmp(token, "RELAY_SET") == 0 ||
               strcmp(token, "DIMMER") == 0 || strcmp(token, "DIMMER_SET") == 0) {
        const char *role = (strncmp(token, "RELAY", 5) == 0) ? "relay" : "dimmer";
        char *node = trim_cmd_field(strtok(NULL, ":"));
        char *ch   = trim_cmd_field(strtok(NULL, ":"));
        char *val  = trim_cmd_field(strtok(NULL, ":"));
        if (node && ch) {
            int value = val ? normalize_node_set_value(val) : 255;
            handled = true;
            if (send_node_set_command(role, atoi(node), atoi(ch), value)) {
                nextion_log("Node set dikirim");
            } else {
                nextion_log("Node set gagal");
            }
        }
    } else if (strcmp(token, "PAIR") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *ch   = strtok(NULL, ":");
        if (role && node && ch) {
            handled = true;
            if (send_node_admin_command(role, atoi(node), "pair", atoi(ch))) {
                nextion_log("Pair RF dikirim");
            } else {
                nextion_log("Pair RF gagal");
            }
        }
    } else if (strcmp(token, "UNPAIR") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *ch   = strtok(NULL, ":");
        if (role && node && ch) {
            int ch_val = atoi(ch);
            handled = true;
            const char *cmd_name = ch_val < 0 ? "unpair_all" : "unpair";
            if (send_node_admin_command(role, atoi(node), cmd_name, ch_val)) {
                nextion_log("Unpair RF dikirim");
            } else {
                nextion_log("Unpair RF gagal");
            }
        }
    } else if (strcmp(token, "REBOOT") == 0 ||
               strcmp(token, "RESET_SELF") == 0 ||
               strcmp(token, "SELF_RESET") == 0 ||
               strcmp(token, "LCD_RESET") == 0) {
        handled = true;
        nextion_log("LCD restart...");
        xTaskCreate(delayed_reboot_task, "lcd_self_reset", 2048, (void *)(uintptr_t)500, 8, NULL);
    } else if (strcmp(token, "RESET") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        if (role && node) {
            handled = true;
            if (send_node_admin_command(role, atoi(node), "reset", -1)) {
                nextion_log("Reset node dikirim");
            } else {
                nextion_log("Reset node gagal");
            }
        }
    } else if (strcmp(token, "MAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        char *role    = strtok(NULL, ":");
        char *node    = strtok(NULL, ":");
        char *pin     = strtok(NULL, ":");
        char *group   = strtok(NULL, ":");
        if (!lamp_id) {
            handled = true;
            request_gateway_mapping_from_hmi();
        } else if (!role && !node && !pin && !group) {
            int lamp = parse_lamp_id(lamp_id);
            handled = true;
            if (lamp >= 0 && lamp < MAX_LAMPS) {
                show_selected_lamp_map(lamp);
            } else {
                nextion_log("Lampu tidak valid");
            }
        } else if (role && node && pin && group) {
            int lamp = parse_lamp_id(lamp_id);
            handled = true;
            if (lamp >= 0 && lamp < MAX_LAMPS) {
                int group_id = parse_group_id(group);
                if (group_id < 0 || group_id >= MAX_GROUPS) {
                    nextion_log("Group tidak valid");
                    cJSON_Delete(cmd);
                    return;
                }

                s_selected_map_lamp = lamp;
                memset(&s_routes[lamp], 0, sizeof(lamp_route_t));
                s_routes[lamp].assigned = true;
                strncpy(s_routes[lamp].role, role, sizeof(s_routes[lamp].role) - 1);
                s_routes[lamp].node_id = atoi(node);
                s_routes[lamp].pin = atoi(pin);
                s_routes[lamp].group_id = group_id;
                lcd_store_save_routes(s_routes, MAX_LAMPS);
                sync_route_to_gateway(lamp);
                update_selected_map_lamp_display(lamp);
                update_map_fields_display(s_routes[lamp].role, s_routes[lamp].node_id, s_routes[lamp].pin, s_routes[lamp].group_id);
                nextion_log("Map lokal tersimpan");
            }
        }
    } else if (strcmp(token, "UNMAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        if (lamp_id) {
            int lamp = parse_lamp_id(lamp_id);
            handled = true;
            if (lamp >= 0 && lamp < MAX_LAMPS) {
                memset(&s_routes[lamp], 0, sizeof(lamp_route_t));
                lcd_store_save_routes(s_routes, MAX_LAMPS);
                sync_route_to_gateway(lamp);
                if (s_selected_map_lamp == lamp) clear_map_fields_display();
                nextion_log("Map lokal dihapus");
            }
        }
    } else if (strcmp(token, "CLEAR_MAPS") == 0 ||
               strcmp(token, "CLEAR_ALL_MAPS") == 0 ||
               strcmp(token, "UNMAP_ALL") == 0) {
        handled = true;
        clear_all_maps_local_and_gateway();
    } else if (strcmp(token, "CLEAR_NODES") == 0 ||
               strcmp(token, "RESET_PAIRS") == 0 ||
               strcmp(token, "RESET_NODES") == 0 ||
               strcmp(token, "CLEAR_PAIRING") == 0 ||
               strcmp(token, "RESET_PAIRING") == 0) {
        handled = true;
        reset_all_paired_nodes_and_start_pairing();
    } else if (strcmp(token, "GETMAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        int lamp = lamp_id ? parse_lamp_id(lamp_id) : s_selected_map_lamp;
        handled = true;
        show_selected_lamp_map(lamp);
    }

    if (send) {
        if (!s_gw_paired) {
            nextion_log("Gateway belum paired");
        } else {
            char *msg = cJSON_PrintUnformatted(cmd);
            if (msg) {
                ESP_LOGD(TAG, "Sending JSON to Gateway: %s", msg);
                if (is_urgent_control_json(cmd)) {
                    radio_link_send_urgent(s_gw_mac, msg);
                } else {
                    radio_link_send_queued(s_gw_mac, msg, true);
                }
                free(msg);
            }
        }
    } else if (!handled) {
        ESP_LOGE(TAG, "Format CMD tidak valid atau argumen kurang: %s", cmd_str);
    }

    cJSON_Delete(cmd);
}

// Task health monitoring state
static volatile uint32_t s_last_task_heartbeat = 0;
static volatile uint32_t s_task_stuck_count = 0;
static TaskHandle_t s_lcd_tick_task_handle = NULL;

// Watchdog task to detect if main tick task is stuck
static void lcd_watchdog_task(void *arg) {
    (void)arg;
    uint32_t last_heartbeat = 0;
    uint32_t missed_heartbeats = 0;

    ESP_LOGI(TAG, "LCD watchdog task started");

    while (1) {
        vTaskDelay(pdMS_TO_TICKS(5000));  // Check every 5 seconds

        uint32_t current_heartbeat = s_last_task_heartbeat;

        if (last_heartbeat == current_heartbeat && current_heartbeat != 0) {
            missed_heartbeats++;
            ESP_LOGW(TAG, "LCD tick task stuck detected! missed=%u", missed_heartbeats);

            if (missed_heartbeats >= 3) {
                // Task is stuck for too long, trigger recovery
                ESP_LOGE(TAG, "LCD tick task stuck for %u intervals, triggering recovery...", missed_heartbeats);

                // Reset the task heartbeat
                s_last_task_heartbeat = 0;
                s_task_stuck_count++;
                missed_heartbeats = 0;

                // Force resync with gateway if integrated
                if (s_integrated_gateway) {
                    // Re-initialize LCD display state
                    sync_all_hmi_state();
                    ESP_LOGI(TAG, "LCD display resynced after stuck recovery");
                } else if (s_gw_paired) {
                    // Request fresh data from gateway
                    request_node_list_from_gateway();
                    request_all_lamp_maps_from_gateway();
                    ESP_LOGI(TAG, "Requested gateway data after stuck recovery");
                }
            }
        } else {
            if (missed_heartbeats > 0) {
                ESP_LOGI(TAG, "LCD tick task recovered, missed_heartbeats=%u", missed_heartbeats);
            }
            missed_heartbeats = 0;
        }

        last_heartbeat = current_heartbeat;
    }
}

static void lcd_tick_task(void *arg) {
    (void)arg;
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    uint32_t last_local_time_ms = 0;

    s_lcd_tick_task_handle = xTaskGetCurrentTaskHandle();

    while (1) {
        // Update heartbeat for watchdog monitoring
        s_last_task_heartbeat = xTaskGetTickCount();

        retry_pending_tick();
        digitels_power_watchdog_set_pairing_indicator(s_gw_pairing_mode || s_node_pairing_mode);

        if (s_integrated_gateway) {
            bool wifi_connected = gw_sync_is_wifi_connected();
            uint32_t now_ms = radio_link_now_ms();

            if (last_local_time_ms == 0 || (now_ms - last_local_time_ms) >= 1000UL) {
                lcd_logic_show_time(wifi_connected);
                last_local_time_ms = now_ms;
            }
            if (s_node_pairing_mode && xTaskGetTickCount() > s_node_pairing_timeout) {
                s_node_pairing_mode = false;
                nextion_log("Pair node ditutup");
            }
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }

        if (!s_gw_paired) {
            if (s_gw_pairing_mode) {
                s_current_channel++;
                if (s_current_channel > 13) s_current_channel = 1;
                ESP_LOGD(TAG, "Mencari gateway di channel %d...", s_current_channel);
                radio_link_restart(s_current_channel);
                radio_link_add_peer(bcast);
                vTaskDelay(pdMS_TO_TICKS(100)); // Beri waktu chip radio mengunci frekuensi
                send_hello_packet();

                if (xTaskGetTickCount() > s_gw_pairing_timeout) {
                    ESP_LOGW(TAG, "Timeout mencari gateway, mode pairing dihentikan.");
                    s_gw_pairing_mode = false;
                } else {
                    vTaskDelay(pdMS_TO_TICKS(1400)); // Pindah channel setiap 1.5 detik
                }
            } else {
                vTaskDelay(pdMS_TO_TICKS(1000));
            }
        } else {
            uint32_t now = radio_link_now_ms();
            if (s_last_hello_ms == 0 || (now - s_last_hello_ms) >= LCD_HELLO_REFRESH_MS) {
                send_hello_packet();
            }
            if (s_node_pairing_mode && xTaskGetTickCount() > s_node_pairing_timeout) {
                s_node_pairing_mode = false;
                nextion_log("Pair node ditutup");
            }
            vTaskDelay(pdMS_TO_TICKS(50));
        }
    }
}

static void lcd_pairing_button_task(void *arg) {
    (void)arg;

    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << LCD_PAIRING_BUTTON_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);

    uint32_t press_start_ms = 0;
    bool action_triggered = false;

    ESP_LOGD(TAG, "GPIO%d pairing button ready", LCD_PAIRING_BUTTON_GPIO);

    while (1) {
        bool pressed = gpio_get_level(LCD_PAIRING_BUTTON_GPIO) == 0;
        uint32_t now_ms = xTaskGetTickCount() * portTICK_PERIOD_MS;

        if (pressed) {
            if (press_start_ms == 0) {
                press_start_ms = now_ms;
                action_triggered = false;
            } else if (!action_triggered && (now_ms - press_start_ms) >= LCD_PAIRING_BUTTON_HOLD_MS) {
                action_triggered = true;
                trigger_pairing_from_button();
            }
        } else {
            press_start_ms = 0;
            action_triggered = false;
        }

        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

void lcd_logic_on_recv(const uint8_t *mac, const char *json_str) {
    lcd_on_recv(mac, json_str);
}

void lcd_logic_init(bool integrated_gateway) {
    s_integrated_gateway = integrated_gateway;
    const digitels_runtime_config_t *cfg = digitels_config_current();
    s_lcd_zone = cfg->lcd_zone;

    // Resolve id lampu halaman kamar dari katalog (1x saat boot)
    init_room_lamp_ids();

    lcd_store_init();
    memset(s_lamp_display_state, -1, sizeof(s_lamp_display_state));
    memset(s_group_display_state, -1, sizeof(s_group_display_state));
    memset(s_slider_last_value, -1, sizeof(s_slider_last_value));
    memset(s_slider_last_sent_valid, 0, sizeof(s_slider_last_sent_valid));
    
    if (!lcd_store_load_gw_channel(&s_current_channel)) {
        s_current_channel = 1;
    }
    lcd_store_load_routes(s_routes, MAX_LAMPS);
    lcd_store_load_nodes(s_nodes, &s_node_count, MAX_NODE);

    if (s_integrated_gateway) {
        s_gw_paired = true;
        s_gw_pairing_mode = false;
        load_routes_from_integrated_gateway();
    } else {
        radio_link_init(s_current_channel, lcd_on_recv);
    }
    
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    radio_link_add_peer(bcast);

    if (s_integrated_gateway) {
        ESP_LOGD(TAG, "Mode integrated: LCD memakai gateway lokal.");
    } else if (lcd_store_load_gw_mac(s_gw_mac)) {
        s_gw_paired = true;
        radio_link_add_peer(s_gw_mac);
        ESP_LOGD(TAG, "Gateway MAC loaded dari NVS. Sudah terhubung.");
        send_hello_packet();
    } else {
        s_gw_pairing_mode = true;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        ESP_LOGD(TAG, "Gateway MAC tidak ditemukan. Masuk mode pairing 2 menit.");
    }

    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active) radio_link_add_peer(s_nodes[i].mac);
    }

    s_nextion_ready = nextion_init(DIGITELS_LCD_NEXTION_TX_PIN, DIGITELS_LCD_NEXTION_RX_PIN, on_nextion_touch, on_nextion_str);
    if (!s_nextion_ready) {
        ESP_LOGW(TAG, "Nextion UART belum siap, log HMI hanya tampil di serial");
    }
    apply_room_context_from_config();
    if (s_integrated_gateway) {
        lcd_logic_show_time(gw_sync_is_wifi_connected());
    }
    sync_all_hmi_state();

    char room_name[64];
    if (lcd_store_load_room_name(room_name, sizeof(room_name))) {
        update_room_name_display(room_name);
    } else {
        const digitels_runtime_config_t *cfg = digitels_config_current();
        if (cfg->room_name[0] != '\0') {
            update_room_name_display(cfg->room_name);
        }
    }

    request_room_name_from_gateway();
    request_node_list_from_gateway();
    request_all_lamp_maps_from_gateway();

    digitels_ota_context_t ota_ctx = {
        .role = DIGITELS_DEVICE_LCD,
        .role_name = "lcd",
        .node_id = lcd_node_id(),
        .status_cb = publish_ota_status,
    };
    digitels_ota_gateway_init(&ota_ctx);

    // Initialize heartbeat counter
    s_last_task_heartbeat = 0;
    s_task_stuck_count = 0;

    if (s_integrated_gateway) {
        if (xTaskCreate(lamp_ui_task, "lamp_ui", 3072, NULL, 4, &s_lamp_ui_task_handle) == pdPASS) {
            xTaskNotifyGive(s_lamp_ui_task_handle);
        } else {
            s_lamp_ui_task_handle = NULL;
            ESP_LOGE(TAG, "Failed to create lamp UI task; gateway status handling remains active");
        }
    }

    xTaskCreate(lcd_tick_task, "lcd_tick", 4096, NULL, 5, NULL);
    xTaskCreate(lcd_pairing_button_task, "lcd_pair_btn", LCD_PAIRING_BUTTON_STACK, NULL, 5, NULL);
    xTaskCreate(lcd_watchdog_task, "lcd_watchdog", 3072, NULL, 3, NULL);  // Watchdog task with lower priority

    ESP_LOGD(TAG, "lcd logic initialized");
}

// Check if all lamps in a group are ON (helper for group button update)
static bool is_group_all_on(int group_id) {
    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (!lamp_catalog_is_active(lamp) ||
            !s_routes[lamp].assigned ||
            s_routes[lamp].group_id != group_id) continue;
        if (s_routes[lamp].last_state <= 0) {
            return false;  // At least one lamp is OFF
        }
    }
    return true;  // All lamps are ON
}

// Update only the group button (lightweight, no room context buttons)
static void update_group_button_only(int group_id, bool on) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return;

    int val = on ? 1 : 0;
    const button_alias_t *alias = find_alias_entry(
        s_group_aliases,
        sizeof(s_group_aliases) / sizeof(s_group_aliases[0]),
        group_id
    );

    if (alias) {
        send_hmi_button_value(alias->button, val);
    } else {
        char name_buf[32];
        snprintf(name_buf, sizeof(name_buf), "btGroup%d", group_id);
        send_hmi_button_value(name_buf, val);
    }
    s_group_display_state[group_id] = on;
}

static void lamp_ui_task(void *arg) {
    (void)arg;

    while (1) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);

        for (int lamp_id = 0; lamp_id < MAX_LAMPS; lamp_id++) {
            bool pending;
            int value = 0;
            int group_id = 0;

            taskENTER_CRITICAL(&s_lamp_ui_mux);
            pending = s_lamp_ui_pending[lamp_id];
            if (pending) {
                s_lamp_ui_pending[lamp_id] = false;
                value = s_routes[lamp_id].last_state;
                group_id = s_routes[lamp_id].group_id;
            }
            taskEXIT_CRITICAL(&s_lamp_ui_mux);

            if (!pending) continue;

            update_lamp_button_display(lamp_id, value > 0);
            update_group_button_only(group_id, is_group_all_on(group_id));
        }
    }
}

// Callback for integrated gateway to receive lamp state updates directly
// Keep radio RX processing free of UART waits; the UI task handles display updates.
void lcd_logic_on_gateway_lamp_state(int lamp_id, int value) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return;
    if (!s_routes[lamp_id].assigned) return;
    if (!lamp_catalog_is_active(lamp_id)) return;

    taskENTER_CRITICAL(&s_lamp_ui_mux);
    s_routes[lamp_id].last_state = value;
    s_lamp_ui_pending[lamp_id] = true;
    taskEXIT_CRITICAL(&s_lamp_ui_mux);

    if (s_lamp_ui_task_handle) {
        xTaskNotifyGive(s_lamp_ui_task_handle);
    }
}
