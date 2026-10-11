#include "esp_log.h"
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
#include "esp_err.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_http_client.h"
#include "esp_crt_bundle.h"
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
#define LCD_SLIDER_THROTTLE_MS 0
#define LCD_GATEWAY_LINK_TIMEOUT_MS 6000UL
#define LCD_STORE_SAVE_DEFER_MS 1500UL
#define LCD_NODE_LIST_REQUEST_MIN_MS 10000UL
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
#define HMI_CMD_REQUEST_GATEWAY_MAPS 902
#define NEXTION_OTA_TASK_STACK 12288
#define NEXTION_OTA_CHUNK_SIZE 4096
#define NEXTION_OTA_BAUD 115200
#define NEXTION_OTA_HTTP_RETRY_MAX 5
#define NEXTION_OTA_TASK_PRIORITY 20  // High priority - higher than most tasks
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
static bool s_gw_connected = false;  // Gateway actually reachable (not just paired)
static uint32_t s_gw_pairing_timeout = 0;
static uint8_t s_current_channel = 1;
static digitels_lcd_zone_t s_lcd_zone = DIGITELS_LCD_ZONE_MASTER;
static node_entry_t s_nodes[MAX_NODE];
static int s_node_count = 0;
static lamp_route_t s_routes[MAX_LAMPS];
static int8_t s_lamp_display_state[MAX_LAMPS];
static int8_t s_group_display_state[MAX_GROUPS];
static bool s_room_context_master = true;
static bool s_node_pairing_mode = false;
static uint32_t s_node_pairing_timeout = 0;
static uint16_t s_lcd_msg_counter = 1;
static bool s_nextion_ota_running = false;
static bool s_nextion_ready = false;
static bool s_integrated_gateway = false;
static uint32_t s_last_hello_ms = 0;
static uint32_t s_last_gateway_rx_ms = 0;
static uint32_t s_last_node_list_request_ms = 0;
static bool s_nodes_dirty = false;
static uint32_t s_nodes_dirty_since_ms = 0;
static bool s_routes_dirty = false;
static uint32_t s_routes_dirty_since_ms = 0;

// Phase 1-3: Channel change tracking
static uint32_t s_last_ch_change_seq = 0;

// LCD Recovery - Auto scan when gateway beacon lost
#define LCD_GW_BEACON_TIMEOUT_MS   20000UL  // 20 detik tanpa beacon = timeout
#define LCD_RECOVERY_SCAN_INTERVAL 500UL    // Scan setiap 500ms per channel
#define LCD_RECOVERY_BROADCAST_INTERVAL 300UL  // Hello broadcast interval saat scan

// Nextion command debounce - prevent duplicate commands
#define NEXTION_CMD_DEBOUNCE_MS 150
static uint32_t s_last_nextion_cmd_ms = 0;
static char s_last_nextion_cmd[64] = "";

typedef enum {
    LCD_RECOVERY_IDLE = 0,
    LCD_RECOVERY_SCAN,      // Scanning semua channel mencari gateway
    LCD_RECOVERY_FOUND      // Gateway ditemukan, perlu re-pair
} lcd_recovery_state_t;

static lcd_recovery_state_t s_lcd_recovery_state = LCD_RECOVERY_IDLE;
static uint32_t s_last_gw_beacon_ms = 0;
static uint32_t s_recovery_scan_start_ms = 0;
static uint8_t s_recovery_scan_channel = 1;

typedef struct {
    char url[256];
    char type[16];
    int node_id;
} nextion_ota_job_t;

typedef struct {
    esp_http_client_handle_t client;
    int content_length;
} nextion_http_stream_t;

// Task handles for OTA suspension
static TaskHandle_t s_lcd_tick_handle = NULL;
static TaskHandle_t s_lcd_pairing_handle = NULL;

static int s_pending_load_map_lamp = -1;
static int s_selected_map_lamp = 0;
static uint32_t s_slider_last_send_ms[MAX_GROUPS];
static int s_slider_last_value[MAX_GROUPS];
static bool s_slider_last_sent_valid[MAX_GROUPS];
static bool s_nextion_room_context_pending = true;  // True = belum kirim context ke Nextion
static uint32_t s_nextion_context_pending_since_ms = 0;  // Tracking timeout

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
static void update_map_fields_display(const char *role, int node, int pin, int group);
static void start_gateway_pairing_from_lcd(void);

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
    return str_eq_any3(value, "RoomBathWall", "BathWall", "btRoomBathWall");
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
    // Use aliases which are definitive - handles "GBath", "GBed", etc.
    return parse_alias_id(s_group_aliases, sizeof(s_group_aliases) / sizeof(s_group_aliases[0]), value);
}

static int parse_lamp_id(const char *value) {
    // First check aliases which are definitive
    int lamp_id = parse_alias_id(s_lamp_aliases, sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]), value);
    if (lamp_id >= 0) return lamp_id;

    // Fallback to catalog name search
    return lamp_catalog_find_id(value);
}

// Konversi order_index (untuk navigasi LCD) <-> lamp_id
static int order_index_to_lamp_id(int order_index) {
    if (order_index < 0 || order_index >= lamp_catalog_count()) return -1;
    return lamp_catalog_ordered_id(order_index);
}

static int lamp_id_to_order_index(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return -1;
    return lamp_catalog_order_index(lamp_id);
}

static const char *lamp_display_name_from_order(int order_index) {
    int lamp_id = order_index_to_lamp_id(order_index);
    if (lamp_id < 0) return "";
    return lamp_catalog_name(lamp_id);
}

// Forward declarations
static void lcd_zone_groups(int *bath_group, int *bed_group);

// Mapping untuk Nextion unified button names -> actual lamp_id berdasarkan LCD zone
// Nextion mengirim nama tombol seperti "btRoomBathCeil", "btRoomBedTrack", dll
// LCD harus menerjemahkan ke lamp_id yang benar berdasarkan zone
static int nextion_room_lamp_id(const char *button_name) {
    if (!button_name) return -1;

    bool is_guest_zone = (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST);

    // Room Bath buttons
    if (strcmp(button_name, "btRoomBathCeil") == 0) return is_guest_zone ? 20 : 12;
    if (strcmp(button_name, "btRoombathWall") == 0) return is_guest_zone ? 21 : 13;  // typo di Nextion
    if (strcmp(button_name, "btRoomBathWall") == 0) return is_guest_zone ? 21 : 13;
    if (strcmp(button_name, "btRoomBathBlur") == 0) return is_guest_zone ? 22 : 14;

    // Room Bed buttons
    if (strcmp(button_name, "btRoomBedCeil") == 0) return is_guest_zone ? 23 : 15;
    if (strcmp(button_name, "btRoomBedTrack") == 0) return is_guest_zone ? 24 : 16;
    if (strcmp(button_name, "btRoomBedWall") == 0) return is_guest_zone ? 25 : 17;
    if (strcmp(button_name, "btRoomBedHead") == 0) return is_guest_zone ? 26 : 18;
    if (strcmp(button_name, "btRoomSymphony") == 0) return is_guest_zone ? 27 : 19;

    return -1;
}

// Mapping untuk Nextion unified group buttons -> actual group_id berdasarkan LCD zone
static int nextion_room_group_id(const char *button_name) {
    if (!button_name) return -1;

    bool is_guest_zone = (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST);

    if (strcmp(button_name, "btRoomBath") == 0) return is_guest_zone ? 5 : 3;
    if (strcmp(button_name, "btRoomBed") == 0) return is_guest_zone ? 6 : 4;

    return -1;
}

static int room_group_id_from_hmi(int id) {
    // Mapping berdasarkan s_lcd_zone (konfigurasi TETAP LCD)
    int bath_group, bed_group;
    lcd_zone_groups(&bath_group, &bed_group);
    if (id == HMI_CMD_ROOM_GROUP_BATH) return bath_group;
    if (id == HMI_CMD_ROOM_GROUP_BED) return bed_group;
    return -1;
}

static int room_lamp_id_from_hmi(int id) {
    // Mapping berdasarkan s_lcd_zone (konfigurasi TETAP LCD, bukan s_room_context_master)
    // LCD Master (s_lcd_zone=MASTER) -> lampu 12-19 (Master zone)
    // LCD Guest (s_lcd_zone=GUEST) -> lampu 20-27 (Guest zone)
    bool is_guest_zone = (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST);

    // Bath (Master: 12-14, Guest: 20-22)
    if (id == HMI_CMD_ROOM_BATH_CEIL) return is_guest_zone ? 20 : 12;
    if (id == HMI_CMD_ROOM_BATH_WALL) return is_guest_zone ? 21 : 13;
    if (id == HMI_CMD_ROOM_BATH_BLUR) return is_guest_zone ? 22 : 14;
    // Bed (Master: 15-19, Guest: 23-27)
    if (id == HMI_CMD_ROOM_BED_CEIL) return is_guest_zone ? 23 : 15;
    if (id == HMI_CMD_ROOM_BED_TRACK) return is_guest_zone ? 24 : 16;
    if (id == HMI_CMD_ROOM_BED_WALL) return is_guest_zone ? 25 : 17;
    if (id == HMI_CMD_ROOM_BED_HEAD) return is_guest_zone ? 26 : 18;
    if (id == HMI_CMD_ROOM_BED_SYMPHONY) return is_guest_zone ? 27 : 19;
    return -1;
}

// Helper: Get zone-based group IDs (bath and bed groups for this LCD zone)
static void lcd_zone_groups(int *bath_group, int *bed_group) {
    if (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST) {
        if (bath_group) *bath_group = 5;
        if (bed_group) *bed_group = 6;
    } else {
        if (bath_group) *bath_group = 3;
        if (bed_group) *bed_group = 4;
    }
}

// Helper: Check if lamp_id is in the LCD's zone room lamps
// Master zone room lamps: bath(12-14), bed(15-19)
// Guest zone room lamps: bath(20-22), bed(23-27)
static bool lcd_is_zone_room_lamp(int lamp_id) {
    if (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST) {
        return (lamp_id >= 20 && lamp_id <= 27);
    } else {
        return (lamp_id >= 12 && lamp_id <= 19);
    }
}

static bool lcd_group_allowed(int group_id) {
    if (s_integrated_gateway) return true;
    int bath_group, bed_group;
    lcd_zone_groups(&bath_group, &bed_group);
    return (group_id == bath_group || group_id == bed_group);
}

static bool lcd_lamp_allowed(int lamp_id) {
    if (s_integrated_gateway) return true;
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return false;

    // Cek apakah lampu ini zona-nya sesuai dengan LCD zone
    // Group 0,1,2 (Living/Kitchen/Balkon) = area bersama, boleh dari semua zona
    // Group 3,4 = Master zone saja
    // Group 5,6 = Guest zone saja

    int lamp_group = s_routes[lamp_id].assigned ?
                     s_routes[lamp_id].group_id :
                     lamp_catalog_group(lamp_id);

    // Area bersama: boleh dari semua zona
    if (lamp_group >= 0 && lamp_group <= 2) return true;

    // Cek berdasarkan zona LCD
    if (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST) {
        // Guest zone: hanya group 5, 6
        return (lamp_group == 5 || lamp_group == 6);
    } else {
        // Master zone: hanya group 3, 4
        return (lamp_group == 3 || lamp_group == 4);
    }
}

static const char *group_display_name(int group_id) {
    if (group_id < 0 || group_id >= MAX_GROUPS) return "Kosong";
    return s_group_display_names[group_id];
}

static void sync_all_hmi_state(void);
static void clear_map_fields_display(void);
static void clear_all_local_maps(void);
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
    // Debug log untuk melacak button update
    ESP_LOGI(TAG, "LCD: Update button '%s' = %d", name, value);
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

static void set_room_context(bool master) {
    (void)master;
    s_room_context_master = s_lcd_zone != DIGITELS_LCD_ZONE_GUEST;
    update_room_context_display();
    sync_all_hmi_state();
    ESP_LOGI(TAG, "Room context updated: %s (zone=%d)",
             s_room_context_master ? "Master" : "Guest", s_lcd_zone);
}

// Kirim room context ke Nextion - dipanggil saat Nextion sudah siap
static void send_room_context_to_nextion(void) {
    if (!s_nextion_ready) return;

    s_room_context_master = s_lcd_zone != DIGITELS_LCD_ZONE_GUEST;
    update_room_context_display();
    sync_all_hmi_state();
    s_nextion_room_context_pending = false;
    ESP_LOGI(TAG, "Room context sent to Nextion: %s (zone=%d)",
             s_room_context_master ? "Master" : "Guest", s_lcd_zone);
}

// Request room context - bisa dipanggil untuk force refresh
static void request_nextion_room_context(void) {
    s_nextion_room_context_pending = true;
    s_nextion_context_pending_since_ms = radio_link_now_ms();
    // Jika Nextion sudah ready, kirim langsung
    if (s_nextion_ready) {
        send_room_context_to_nextion();
    }
}

static void apply_room_context_from_config(void) {
    s_room_context_master = s_lcd_zone != DIGITELS_LCD_ZONE_GUEST;
    update_room_context_display();
    sync_all_hmi_state();
    ESP_LOGI(TAG, "Room context from config: %s (zone=%d)",
             s_room_context_master ? "Master" : "Guest", s_lcd_zone);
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
    s_nodes_dirty = true;
    s_nodes_dirty_since_ms = radio_link_now_ms();
}

static void mark_routes_dirty(void) {
    s_routes_dirty = true;
    s_routes_dirty_since_ms = radio_link_now_ms();
}

static void flush_persistent_cache_if_due(bool force) {
    uint32_t now = radio_link_now_ms();

    // Eager caching: save immediately when data changes (force=true)
    // This ensures LCD has full data cached even if gateway goes down
    if (s_nodes_dirty) {
        lcd_store_save_nodes(s_nodes, s_node_count);
        s_nodes_dirty = false;
        // ESP_LOGD(TAG, "Registry node disimpan permanen: %d node", s_node_count);
    }

    if (s_routes_dirty) {
        lcd_store_save_routes(s_routes, MAX_LAMPS);
        s_routes_dirty = false;
        // ESP_LOGD(TAG, "Mapping lampu disimpan permanen");
    }
}

static void restore_known_local_peers(void) {
    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active) {
            radio_link_add_peer(s_nodes[i].mac);
        }
    }
}

static bool ensure_node_peer(int idx) {
    if (idx < 0 || idx >= s_node_count || !s_nodes[idx].active) return false;
    return radio_link_add_peer(s_nodes[idx].mac);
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
    if (ok) {
        // ESP_LOGD(TAG, "%s", msg);
    } else {
        // ESP_LOGW(TAG, "%s", msg);
    }
    nextion_log(msg);
}

static void remove_pending_by_coalesce_key(const uint8_t *mac, const char *coalesce_key) {
    if (!mac || !coalesce_key || coalesce_key[0] == '\0') return;

    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used &&
            s_pending[i].coalesce_key[0] != '\0' &&
            mac_equal(s_pending[i].mac, mac) &&
            strcmp(s_pending[i].coalesce_key, coalesce_key) == 0) {
            // ESP_LOGD(TAG, "Pending LCD id=%u diganti key=%s", s_pending[i].id, coalesce_key);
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
            // Optimized: reduced jitter dengan reduced timeout
            s_pending[i].next_retry_ms = s_pending[i].last_send_ms + LCD_ACK_TIMEOUT_MS + (esp_random() % 50);
            s_pending[i].retry = 0;
            s_pending[i].urgent = urgent;
            return;
        }
    }

    // ESP_LOGW(TAG, "Pending ACK LCD penuh, id=%u tidak dilacak", id);
}

static void remove_pending_by_ack(uint16_t id, const uint8_t *mac) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used &&
            s_pending[i].id == id &&
            mac_equal(s_pending[i].mac, mac)) {
            lcd_packet_log("acked", id, true, s_pending[i].retry, s_pending[i].coalesce_key);
            s_pending[i].used = false;
            // ESP_LOGD(TAG, "ACK node diterima id=%u", id);
            return;
        }
    }
}

static void clear_pending_to_mac(const uint8_t *mac) {
    if (!mac) return;
    int cleared = 0;
    for (int i = 0; i < MAX_PENDING; i++) {
        if (s_pending[i].used && mac_equal(s_pending[i].mac, mac)) {
            s_pending[i].used = false;
            cleared++;
        }
    }
    if (cleared > 0) {
        ESP_LOGI(TAG, "Cleared %d pending commands to gateway", cleared);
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
    // ESP_LOGW(TAG, "AES baru tersimpan. Reboot otomatis dalam %d ms dan masuk pairing gateway.", reboot_ms);
    xTaskCreate(delayed_reboot_task, "aes_reboot", 2048, (void *)(uintptr_t)reboot_ms, 8, NULL);
}

// OTA HTTP Status - Kirim status via HTTP ke backend
// Ini lebih reliable dibanding via ESP-NOW/MQTT relay
static void ota_http_status(const char *status, const char *message, int progress, int total_bytes) {
    // Check if TCP/IP is ready, if not, skip HTTP status
    if (!digitels_ota_is_wifi_ready()) {
        ESP_LOGW(TAG, "OTA HTTP: TCP/IP not ready, skipping HTTP status");
        return;
    }

    const digitels_runtime_config_t *cfg = digitels_config_current();
    const char *backend_url = cfg->backend_url[0] ? cfg->backend_url : DIGITELS_OTA_BACKEND_URL;

    char url[256];
    snprintf(url, sizeof(url), "%s/api/ota/status", backend_url);

    // Build JSON payload
    char post_data[512];
    int len = snprintf(post_data, sizeof(post_data),
        "{\"role\":\"lcd\",\"node\":%d,\"status\":\"%s\",\"message\":\"%s\"",
        lcd_node_id(), status ? status : "", message ? message : "");

    // Add progress if available
    if (progress >= 0) {
        len += snprintf(post_data + len, sizeof(post_data) - len, ",\"progress\":%d", progress);
    }
    if (total_bytes > 0) {
        len += snprintf(post_data + len, sizeof(post_data) - len, ",\"total_bytes\":%d", total_bytes);
    }
    snprintf(post_data + len, sizeof(post_data) - len, "}");

    // HTTP POST request
    esp_http_client_config_t http_config = {
        .url = url,
        .method = HTTP_METHOD_POST,
        .timeout_ms = 5000,
        .skip_cert_common_name_check = true,
    };

    esp_http_client_handle_t client = esp_http_client_init(&http_config);
    if (!client) {
        ESP_LOGW(TAG, "OTA HTTP: Failed to init HTTP client");
        return;
    }

    esp_http_client_set_header(client, "Content-Type", "application/json");
    esp_http_client_set_post_field(client, post_data, strlen(post_data));

    esp_err_t err = esp_http_client_perform(client);
    if (err == ESP_OK) {
        int status_code = esp_http_client_get_status_code(client);
        ESP_LOGI(TAG, "OTA HTTP: Status sent, code=%d", status_code);
    } else {
        ESP_LOGW(TAG, "OTA HTTP: Failed to send status: %s", esp_err_to_name(err));
    }

    esp_http_client_cleanup(client);
}

static void update_nextion_progress_display(int percent) {
    // Update Nextion progress bar (vaProgress.val) - range 0-100
    char cmd[64];
    snprintf(cmd, sizeof(cmd), "vaProgress.val=%d", percent);
    nextion_send_cmd(cmd);
    snprintf(cmd, sizeof(cmd), "ref vaProgress");
    nextion_send_cmd(cmd);

    // Also update tOtaProgress text if it exists
    snprintf(cmd, sizeof(cmd), "tOtaProgress.txt=\"%d%%\"", percent);
    nextion_send_cmd(cmd);
}

static void publish_ota_status_ex(const char *status, const char *message, int progress) {
    if (!s_nextion_ota_running) {
        char log_buf[96];
        snprintf(log_buf, sizeof(log_buf), "OTA %s", status ? status : "-");
        nextion_log(log_buf);
    }

    ESP_LOGI(TAG, "NextionOTA: publish_ota_status [%s] progress=%d%% - %s",
             status, progress, message ? message : "");

    // Update Nextion progress bar on LCD screen
    if (progress >= 0) {
        update_nextion_progress_display(progress);
    }

    // Kirim status via HTTP ke backend
    ota_http_status(status, message, progress, 0);

    // Kirim juga via MQTT untuk website display real-time
    digitels_ota_mqtt_publish(status, progress, 0, 0, 0, 0, message);

    // Opsional: juga kirim via ESP-NOW ke gateway untuk backward compatibility
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "ota_status");
    cJSON_AddStringToObject(root, "from", "lcd");
    cJSON_AddNumberToObject(root, "id", lcd_node_id());
    cJSON_AddStringToObject(root, "status", status ? status : "");
    cJSON_AddStringToObject(root, "message", message ? message : "");
    if (progress >= 0) {
        cJSON_AddNumberToObject(root, "progress", progress);
    }

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!msg) return;

    if (s_gw_paired) radio_link_send_queued(s_gw_mac, msg, false);
    free(msg);
}

// Backward compatible wrapper
static void publish_ota_status(const char *status, const char *message) {
    publish_ota_status_ex(status, message, -1);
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

static bool nextion_upload_begin_default(size_t file_size) {
    char msg[64];
    snprintf(msg, sizeof(msg), "Nextion baud %d", NEXTION_OTA_BAUD);
    publish_ota_status("nextion_progress", msg);

    // Reset Nextion to ensure it's ready for upload mode
    ESP_LOGW(TAG, "NextionOTA: Resetting Nextion before upload...");
    nextion_reset_for_upload();

    // Wait for Nextion to be ready after reset
    ESP_LOGW(TAG, "NextionOTA: Verifying Nextion is responsive...");
    nextion_reset_baud();
    vTaskDelay(pdMS_TO_TICKS(500));

    return nextion_upload_begin(file_size, NEXTION_OTA_BAUD, pdMS_TO_TICKS(30000));
}

// =============================================================================
// Task Suspension for OTA Priority
// =============================================================================

static void suspend_other_tasks(void) {
    if (s_lcd_tick_handle) {
        vTaskSuspend(s_lcd_tick_handle);
        ESP_LOGI(TAG, "OTA: lcd_tick suspended");
    }
    if (s_lcd_pairing_handle) {
        vTaskSuspend(s_lcd_pairing_handle);
        ESP_LOGI(TAG, "OTA: pairing button suspended");
    }
}

static void resume_other_tasks(void) {
    if (s_lcd_tick_handle) {
        vTaskResume(s_lcd_tick_handle);
        ESP_LOGI(TAG, "OTA: lcd_tick resumed");
    }
    if (s_lcd_pairing_handle) {
        vTaskResume(s_lcd_pairing_handle);
        ESP_LOGI(TAG, "OTA: pairing button resumed");
    }
}

static void nextion_ota_task(void *arg) {
    nextion_ota_job_t *job = (nextion_ota_job_t *)arg;
    if (!job) {
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    // Raise our priority to ensure smooth OTA
    vTaskPrioritySet(NULL, NEXTION_OTA_TASK_PRIORITY);
    ESP_LOGI(TAG, "OTA: Task priority raised to %d", NEXTION_OTA_TASK_PRIORITY);

    // Suspend other tasks to prioritize OTA
    suspend_other_tasks();

    // Initialize progress bar to 0%
    update_nextion_progress_display(0);

    // LCD Pure: Konek WiFi SEBELUM kirim status HTTP
    // ESPNow channel akan dipulihkan setelah OTA selesai
    if (!digitels_ota_ensure_wifi()) {
        publish_ota_status("nextion_failed", "WiFi tidak siap");
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    // Sekarang TCP/IP sudah aktif, baru kirim status
    publish_ota_status("nextion_started", job->url);

    nextion_http_stream_t stream = {0};
    if (!nextion_http_open(job->url, 0, &stream)) {
        publish_ota_status("nextion_failed", "HTTP open gagal");
        digitels_ota_restore_espnow_channel();
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    int content_length = stream.content_length;
    if (content_length <= 0) {
        publish_ota_status("nextion_failed", "Content-Length .tft kosong");
        nextion_http_close(&stream);
        digitels_ota_restore_espnow_channel();
        free(job);
        s_nextion_ota_running = false;
        vTaskDelete(NULL);
        return;
    }

    uint8_t *chunk = malloc(NEXTION_OTA_CHUNK_SIZE);
    if (!chunk) {
        publish_ota_status("nextion_failed", "Memori chunk tidak cukup");
        nextion_http_close(&stream);
        digitels_ota_restore_espnow_channel();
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

    // Reset Nextion BEFORE taking exclusive mode (reset doesn't need mutex)
    ESP_LOGW(TAG, "NextionOTA: Resetting Nextion...");
    nextion_reset_for_upload();
    vTaskDelay(pdMS_TO_TICKS(500));

    if (!nextion_begin_exclusive(pdMS_TO_TICKS(2000))) {
        publish_ota_status("nextion_failed", "UART Nextion sibuk");
        goto done;
    }

    // Test UART communication before upload
    ESP_LOGW(TAG, "NextionOTA: Testing UART communication...");
    uart_flush_input(NEXTION_UART_NUM);
    nextion_send_nolock("connect");
    vTaskDelay(pdMS_TO_TICKS(500));
    uint8_t buf[64];
    int rlen = uart_read_bytes(NEXTION_UART_NUM, buf, sizeof(buf)-1, pdMS_TO_TICKS(200));
    if (rlen > 0) {
        buf[rlen] = 0;
        ESP_LOGW(TAG, "NextionOTA: UART test received: %d bytes", rlen);
        for (int i = 0; i < rlen && i < 20; i++) {
            ESP_LOGW(TAG, "  byte[%d] = 0x%02X '%c'", i, buf[i], (buf[i] >= 32 && buf[i] < 127) ? buf[i] : '.');
        }
    } else {
        ESP_LOGW(TAG, "NextionOTA: No response to 'connect' command");
    }
    uart_flush_input(NEXTION_UART_NUM);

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
            ESP_LOGI(TAG, "NextionOTA: Writing chunk %d bytes to Nextion (total=%d/%d)...",
                     fill, total + fill, content_length);
            if (!nextion_upload_write_chunk(chunk, (size_t)fill, pdMS_TO_TICKS(30000))) {
                ESP_LOGE(TAG, "NextionOTA: Chunk write failed! total=%d/%d", total, content_length);
                publish_ota_status("nextion_failed", "Nextion chunk tidak ACK");
                break;
            }
            total += fill;
            fill = 0;

            int percent = (total * 100) / content_length;
            ESP_LOGI(TAG, "NextionOTA: Chunk written! progress=%d%% (%d/%d bytes)",
                     percent, total, content_length);
            if (percent >= last_percent + 5 || percent == 100) {
                // Update Nextion progress bar on LCD screen
                update_nextion_progress_display(percent);

                char msg[64];
                snprintf(msg, sizeof(msg), "Nextion %d%%", percent);
                publish_ota_status("nextion_progress", msg);
                last_percent = percent;
            }
        }
    }

    ok = total == content_length;
    nextion_end_exclusive();

done:
    free(chunk);
    nextion_http_close(&stream);

    // IMPORTANT: Restore ESPNow channel setelah Nextion OTA selesai
    digitels_ota_restore_espnow_channel();

    if (ok) {
        // Update Nextion to show 100% completion
        update_nextion_progress_display(100);
        publish_ota_status("nextion_done", job->type[0] ? job->type : "tft");
        nextion_log("Nextion OTA selesai");
    }
    free(job);
    s_nextion_ota_running = false;

    // Restore priority and resume other tasks
    vTaskPrioritySet(NULL, 5);  // Restore to normal priority
    resume_other_tasks();

    ESP_LOGI(TAG, "OTA: Completed, tasks resumed");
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
        // ESP_LOGD(TAG, "Nextion OTA ignored target=%d local=%d", jid->valueint, lcd_node_id());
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
    if (xTaskCreate(nextion_ota_task, "nextion_ota", NEXTION_OTA_TASK_STACK, job, NEXTION_OTA_TASK_PRIORITY, NULL) != pdPASS) {
        s_nextion_ota_running = false;
        free(job);
        ESP_LOGE(TAG, "NextionOTA: Task creation failed");
        publish_ota_status("nextion_failed", "Task Nextion OTA gagal");
        return false;
    }
    ESP_LOGW(TAG, "NextionOTA: Task started successfully");
    return true;
}

// Forward declaration
static bool gateway_link_is_connected(void);

static void retry_pending_tick(void) {
    uint32_t now = radio_link_now_ms();

    // Check gateway connection status first
    bool was_connected = s_gw_connected;
    gateway_link_is_connected();

    // If gateway just disconnected, clear all pending commands to gateway
    if (was_connected && !s_gw_connected) {
        int cleared = 0;
        for (int i = 0; i < MAX_PENDING; i++) {
            if (s_pending[i].used && mac_equal(s_pending[i].mac, s_gw_mac)) {
                s_pending[i].used = false;
                cleared++;
            }
        }
        if (cleared > 0) {
            ESP_LOGI(TAG, "Gateway disconnected, cleared %d pending commands", cleared);
        }
        return;
    }

    // If gateway is still disconnected, don't retry any gateway commands
    if (!s_gw_connected) {
        return;
    }

    // Gateway connected - process pending commands with retry
    for (int i = 0; i < MAX_PENDING; i++) {
        if (!s_pending[i].used) continue;
        if (!mac_equal(s_pending[i].mac, s_gw_mac)) continue;  // Only retry gateway commands

        if ((int32_t)(now - s_pending[i].next_retry_ms) >= 0) {
            if (s_pending[i].retry >= LCD_ACK_RETRY_MAX) {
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
                s_pending[i].next_retry_ms = now + LCD_ACK_TIMEOUT_MS + 10 + (esp_random() % 50);
                s_pending[i].retry++;
            }
        }
    }
}

static void register_or_update_node(const uint8_t *mac, const char *role, int node_id) {
    if (!mac || !role || role[0] == '\0') return;

    int idx = find_node_by_role_id(role, node_id);
    if (idx < 0) idx = find_node_by_mac(mac);

    if (idx < 0) {
        if (s_node_count >= MAX_NODE) {
            // ESP_LOGW(TAG, "Registry node lokal penuh");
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
    mark_routes_dirty();
    flush_persistent_cache_if_due(true);
    clear_map_fields_display();

    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        update_lamp_button_display(lamp, 0);
    }
    for (int group = 0; group < MAX_GROUPS; group++) {
        update_group_button_display(group, 0);
    }
}

static bool has_cached_routes(void) {
    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (lamp_catalog_is_active(lamp) && s_routes[lamp].assigned) {
            return true;
        }
    }
    return false;
}

static void load_routes_from_integrated_gateway(void) {
    lamp_route_t *gw_routes = gw_lamp_routes();
    if (!gw_routes) return;

    memcpy(s_routes, gw_routes, sizeof(s_routes));
    mark_routes_dirty();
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

    save_node_registry();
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

    // Only request if gateway is paired AND connected
    if (!s_gw_paired || !s_gw_connected) return;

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

    // Only request if gateway is paired AND connected
    if (!s_gw_paired || !s_gw_connected) return;

    uint32_t now = radio_link_now_ms();
    if (s_last_node_list_request_ms != 0 &&
        (now - s_last_node_list_request_ms) < LCD_NODE_LIST_REQUEST_MIN_MS) {
        return;
    }
    s_last_node_list_request_ms = now;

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
    // Only request if gateway is paired AND connected
    if (!s_gw_paired || !s_gw_connected) return;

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
        mark_routes_dirty();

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

    // Only request if gateway is paired AND connected
    if (!s_gw_paired || !s_gw_connected || lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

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

    // Only request if gateway is paired AND connected
    if (!s_gw_paired || !s_gw_connected) return;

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

    // Only request if gateway is connected
    if (!s_gw_connected) {
        nextion_log("Gateway disconnected");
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

    // Only request if gateway is connected
    if (!s_gw_connected) {
        nextion_log("Gateway disconnected");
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
        return;
    }

    // Only sync when gateway is actually connected
    if (!s_gw_paired || !s_gw_connected || lamp_id < 0 || lamp_id >= MAX_LAMPS) return;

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

    // Skip if gateway not connected - local control already sent directly
    if (!s_gw_paired || !s_gw_connected || !target) return false;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "control");
    cJSON_AddStringToObject(root, "target", target);
    cJSON_AddNumberToObject(root, "id", id);
    cJSON_AddNumberToObject(root, "value", value);

    bool ok = send_json_with_ack(s_gw_mac, root);
    cJSON_Delete(root);
    return ok;
}

static bool send_control_to_gateway_stream(const char *target, int id, int value) {
    if (s_integrated_gateway) {
        return send_control_to_gateway(target, id, value);
    }
    // Skip if gateway not connected - local control already sent directly
    if (!s_gw_paired || !s_gw_connected || !target) return false;

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "control");
    cJSON_AddStringToObject(root, "target", target);
    cJSON_AddNumberToObject(root, "id", id);
    cJSON_AddNumberToObject(root, "value", value);

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (!msg) return false;

    char coalesce_key[48];
    snprintf(coalesce_key, sizeof(coalesce_key), "slider-gw:%s:%d", target, id);
    bool ok = radio_link_send_coalesced(s_gw_mac, msg, false, coalesce_key);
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
        int idx = find_node_by_role_id(role, node_id);
        if (idx < 0 || !ensure_node_peer(idx)) return false;

        cJSON *cmd = cJSON_CreateObject();
        cJSON_AddStringToObject(cmd, "type", "cmd");
        cJSON_AddStringToObject(cmd, "from", "gw");
        cJSON_AddStringToObject(cmd, "to", role);
        cJSON_AddNumberToObject(cmd, "id", node_id);
        cJSON_AddStringToObject(cmd, "cmd", cmd_name);
        if (pin >= 0) cJSON_AddNumberToObject(cmd, "p", pin);

        bool ok = send_json_with_ack(s_nodes[idx].mac, cmd);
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

    int idx = find_node_by_role_id(role, node_id);
    if (idx < 0) {
        // ESP_LOGW(TAG, "Node lokal tidak ditemukan role=%s node=%d", role, node_id);
        return false;
    }
    if (!ensure_node_peer(idx)) {
        // ESP_LOGW(TAG, "Peer node gagal dipulihkan role=%s node=%d", role, node_id);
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

    bool ok = send_json_with_ack(s_nodes[idx].mac, cmd);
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

    uint32_t now = radio_link_now_ms();

    // Skip jika nilai sama dan bukan force (kecuali untuk slider END)
    if (!force && s_slider_last_sent_valid[group_id] && s_slider_last_value[group_id] == value) return false;

    s_slider_last_value[group_id] = value;
    s_slider_last_send_ms[group_id] = now;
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

        int idx = find_node_by_role_id(s_routes[i].role, s_routes[i].node_id);
        if (idx < 0) {
            // Node tidak ditemukan - mungkin belum di-cache atau pairing belum lengkap
            // Jangan request dari gateway, cukup skip
            continue;
        }
        if (!ensure_node_peer(idx)) {
            // Peer tidak terdaftar - coba daftarkan
            radio_link_add_peer(s_nodes[idx].mac);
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

        // Kirim langsung ke node tanpa ACK (fire-and-forget untuk responsivitas)
        bool ok = radio_link_send_queued(s_nodes[idx].mac, NULL, false);
        if (!ok) {
            // Build message and send
            char *msg = cJSON_PrintUnformatted(cmd);
            if (msg) {
                ok = radio_link_send_queued(s_nodes[idx].mac, msg, false);
                free(msg);
            }
        }
        cJSON_Delete(cmd);
        any = any || ok;

    }

    if (any) set_group_state_local(group_id, value);

    if (any) return true;

    // Kontrol langsung gagal - node mungkin tidak reachable
    return false;
}

static bool send_route_value(const lamp_route_t *route, int value) {
    if (!route || !route->assigned) return false;

    int idx = find_node_by_role_id(route->role, route->node_id);
    if (idx < 0) {
        // Node tidak ditemukan di cache - skip
        return false;
    }
    // Pastikan peer terdaftar
    radio_link_add_peer(s_nodes[idx].mac);

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "t", "c");
    cJSON_AddNumberToObject(cmd, "f", compact_from_code());
    cJSON_AddNumberToObject(cmd, "r", compact_role_code(route->role));
    cJSON_AddNumberToObject(cmd, "n", route->node_id);
    cJSON_AddStringToObject(cmd, "c", "s");
    cJSON_AddNumberToObject(cmd, "p", route->pin);
    cJSON_AddNumberToObject(cmd, "v", value);

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);
    if (!msg) return false;

    bool ok = radio_link_send_queued(s_nodes[idx].mac, msg, false);
    free(msg);
    return ok;
}

static bool send_lamp_value(int lamp_id, int value) {
    if (!lcd_lamp_allowed(lamp_id)) {
        // ESP_LOGW(TAG, "send_lamp_value: lamp=%d not allowed (zone)", lamp_id);
        nextion_log("Di luar zona LCD");
        return false;
    }

    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) {
        // ESP_LOGW(TAG, "send_lamp_value: lamp=%d invalid range", lamp_id);
        return false;
    }
    if (!lamp_catalog_is_active(lamp_id)) {
        // ESP_LOGW(TAG, "send_lamp_value: lamp=%d not active in catalog", lamp_id);
        return false;
    }
    if (!s_routes[lamp_id].assigned) {
        // ESP_LOGW(TAG, "send_lamp_value: lamp=%d route not assigned", lamp_id);
        return false;
    }

    // LCD Pure: Kirim langsung ke node, tidak ada gateway fallback
    bool ok = send_route_value(&s_routes[lamp_id], value);
    if (ok) {
        set_route_state_local(lamp_id, value);
        return true;
    }

    // ESP_LOGW(TAG, "send_lamp_value: lamp=%d send_route_value failed", lamp_id);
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

        int idx = find_node_by_role_id(s_routes[i].role, s_routes[i].node_id);
        if (idx < 0) continue;
        if (!ensure_node_peer(idx)) continue;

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
        bool ok = radio_link_send_coalesced(s_nodes[idx].mac, msg, false, coalesce_key);
        free(msg);
        any = any || ok;
    }

    if (any) set_group_state_local(group_id, value);
    if (any) return true;

    // LCD Pure: No gateway fallback - kontrol langsung ke node
    return false;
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

    // Check if this is a room lamp (bath or bed) - use room-specific button only
    // Room lamps: Master(12-19), Guest(20-27)
    // These use room buttons like btRoomBathCeil, btRoomBedCeil, etc.
    bool is_room_lamp = (lamp_id >= 12 && lamp_id <= 27);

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

    // Update room-specific buttons - button names match Nextion design exactly
    // Button names from Nextion design:
    // - btRoomBedCeil (prh 320) - ceiling light bedroom
    // - btRoomBedTrack (prh 321) - track light bedroom
    // - btRoomBedWall (prh 322) - wall light bedroom
    // - btRoomBedHead (prh 323) - bedhead
    // - btRoomSymphony (prh 324) - symphony light bedroom
    // - btRoomBathCeil (prh 310) - ceiling light bathroom
    // - btRoomBathWall (prh 311) - wall light bathroom
    // - btRoomBathBlur (prh 312) - blurry glass bathroom
    //
    // Lamp_id mapping based on s_lcd_zone (konfigurasi TETAP LCD):
    // LCD Master (zone!=GUEST): bath(12,13,14), bed(15,16,17,18,19)
    // LCD Guest (zone=GUEST):   bath(20,21,22), bed(23,24,25,26,27)
    bool is_guest_zone = (s_lcd_zone == DIGITELS_LCD_ZONE_GUEST);

    if (is_guest_zone) {
        // LCD Guest - Bath
        if (lamp_id == 20) send_hmi_button_value("btRoomBathCeil", val);     // prh 310
        if (lamp_id == 21) send_hmi_button_value("btRoomBathWall", val);    // prh 311
        if (lamp_id == 22) send_hmi_button_value("btRoomBathBlur", val);     // prh 312
        // LCD Guest - Bed
        if (lamp_id == 23) send_hmi_button_value("btRoomBedCeil", val);     // prh 320
        if (lamp_id == 24) send_hmi_button_value("btRoomBedTrack", val);    // prh 321
        if (lamp_id == 25) send_hmi_button_value("btRoomBedWall", val);     // prh 322
        if (lamp_id == 26) send_hmi_button_value("btRoomBedHead", val);     // prh 323
        if (lamp_id == 27) send_hmi_button_value("btRoomSymphony", val);    // prh 324
    } else {
        // LCD Master - Bath
        if (lamp_id == 12) send_hmi_button_value("btRoomBathCeil", val);     // prh 310
        if (lamp_id == 13) send_hmi_button_value("btRoomBathWall", val);    // prh 311
        if (lamp_id == 14) send_hmi_button_value("btRoomBathBlur", val);     // prh 312
        // LCD Master - Bed
        if (lamp_id == 15) send_hmi_button_value("btRoomBedCeil", val);     // prh 320
        if (lamp_id == 16) send_hmi_button_value("btRoomBedTrack", val);    // prh 321
        if (lamp_id == 17) send_hmi_button_value("btRoomBedWall", val);     // prh 322
        if (lamp_id == 18) send_hmi_button_value("btRoomBedHead", val);     // prh 323
        if (lamp_id == 19) send_hmi_button_value("btRoomSymphony", val);    // prh 324
    }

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

    // Group mapping based on LCD zone
    int bath_group, bed_group;
    lcd_zone_groups(&bath_group, &bed_group);

    if (group_id == bath_group) send_hmi_button_value("btRoomBath", val);
    if (group_id == bed_group) send_hmi_button_value("btRoomBed", val);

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
    if (!s_integrated_gateway) return;
    if (group_id >= 0 && group_id < MAX_GROUPS) {
        set_group_state_local(group_id, value);
    }
}

static void set_lamp_state_local_if_valid(int lamp_id, int value) {
    if (!s_integrated_gateway) return;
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
        // ESP_LOGD(TAG, "LCD send hello: %s", msg);
        radio_link_send_urgent(bcast, msg);
        if (s_gw_paired) {
            radio_link_send_urgent(s_gw_mac, msg);
        }
        free(msg);
    }
    s_last_hello_ms = radio_link_now_ms();
}

// Phase 1-3: Handle broadcast channel change from gateway
static void handle_channel_change_broadcast(cJSON *root) {
    uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

    cJSON *jch = cJSON_GetObjectItem(root, "ch");
    cJSON *jseq = cJSON_GetObjectItem(root, "seq");

    if (!cJSON_IsNumber(jch) || jch->valueint < 1 || jch->valueint > 13) {
        return;
    }

    uint8_t new_channel = (uint8_t)jch->valueint;
    uint32_t seq = cJSON_IsNumber(jseq) ? jseq->valueint : 0;

    // Ignore if seq is older than last processed
    if (seq > 0 && seq <= s_last_ch_change_seq) {
        // ESP_LOGD(TAG, "LCD: Ignore stale ch_change seq=%u (last=%u)", seq, s_last_ch_change_seq);
        return;
    }

    // Ignore if same channel
    if (new_channel == s_current_channel) {
        // ESP_LOGD(TAG, "LCD: Ignore ch_change to same channel %d", new_channel);
        return;
    }

    // Update tracking
    s_last_ch_change_seq = seq;

    ESP_LOGI(TAG, "LCD: Channel change broadcast: %u -> %u (seq=%u)", s_current_channel, new_channel, seq);

    // Switch channel
    s_current_channel = new_channel;
    radio_link_restart(s_current_channel);
    radio_link_add_peer(bcast);
    if (s_gw_paired) {
        radio_link_add_peer(s_gw_mac);
    }
    lcd_store_save_gw_channel(s_current_channel);

    // Re-register peers
    restore_known_local_peers();

    // Send hello to announce new channel
    vTaskDelay(pdMS_TO_TICKS(100));
    send_hello_packet();
}

static void start_gateway_pairing_from_lcd(void) {
    s_node_pairing_mode = true;
    s_node_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
    gw_protocol_request_pairing(true);
    nextion_log("Pairing dibuka");
    // ESP_LOGD(TAG, "GPIO0: mode gateway membuka pairing node/LCD selama 2 menit");
}

static void start_lcd_gateway_search_from_button(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};

    lcd_store_erase_gw_mac();
    memset(s_gw_mac, 0xFF, sizeof(s_gw_mac));
    s_gw_paired = false;
    s_gw_pairing_mode = true;
    s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
    s_current_channel = 1;

    ESP_LOGI(TAG, "LCD: Mode pairing dimulai, scanning channel...");
    radio_link_restart(s_current_channel);
    radio_link_add_peer(bcast);
    vTaskDelay(pdMS_TO_TICKS(300));
    send_hello_packet();

    nextion_log("Mencari GW...");
    // ESP_LOGD(TAG, "GPIO0: mode LCD node mencari gateway selama 2 menit");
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

static void mark_gateway_link_seen(void) {
    s_last_gateway_rx_ms = radio_link_now_ms();
}

// Update beacon timestamp dari gateway - untuk recovery mechanism
static void mark_gateway_beacon_seen(void) {
    s_last_gateway_rx_ms = radio_link_now_ms();
    s_last_gw_beacon_ms = radio_link_now_ms();

    // Jika sedang dalam recovery scan, berarti gateway sudah ditemukan
    if (s_lcd_recovery_state == LCD_RECOVERY_SCAN) {
        ESP_LOGI(TAG, "Gateway ditemukan kembali saat recovery scan!");
        s_lcd_recovery_state = LCD_RECOVERY_IDLE;
    }
}

static bool gateway_link_is_connected(void) {
    uint32_t now = radio_link_now_ms();
    bool connected = s_gw_paired && s_last_gateway_rx_ms > 0 &&
                     (now - s_last_gateway_rx_ms) < LCD_GATEWAY_LINK_TIMEOUT_MS;
    if (s_gw_connected != connected) {
        s_gw_connected = connected;
        if (!connected) {
            ESP_LOGI(TAG, "Gateway disconnected (beacon timeout), local control tetap aktif");
            // Clear pending commands to gateway when it disconnects
            clear_pending_to_mac(s_gw_mac);
        }
    }
    return connected;
}

static void update_gateway_link_display(bool connected) {
    static const char *wifi_fields[] = {"p0", "pWifi", "pWiFi"};
    int wifi_pic = connected ? WIFI_ICON_PIC_ON : WIFI_ICON_PIC_OFF;

    for (size_t i = 0; i < sizeof(wifi_fields) / sizeof(wifi_fields[0]); i++) {
        send_hmi_picture_value(wifi_fields[i], wifi_pic);
    }
}

static void show_radio_channel_in_log(void) {
    uint8_t current_channel = radio_link_current_channel();
    char log_msg[64];
    snprintf(log_msg, sizeof(log_msg), "Radio Ch: %d", current_channel);
    nextion_log(log_msg);
    ESP_LOGI(TAG, "Radio Channel: %d", current_channel);
}

void lcd_logic_show_time(bool gateway_connected) {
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
    update_gateway_link_display(gateway_connected);

    if (strcmp(last_logged_jam, jam) != 0) {
        strncpy(last_logged_jam, jam, sizeof(last_logged_jam) - 1);
        last_logged_jam[sizeof(last_logged_jam) - 1] = '\0';
        // ESP_LOGD(TAG, "Update jam Nextion: tJam.txt=\"%s\" gateway_link=%d", jam, gateway_connected ? 1 : 0);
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
            mark_routes_dirty();
            sync_all_hmi_state();

            if (show) {
                update_map_fields_display(s_routes[lamp].role, s_routes[lamp].node_id, s_routes[lamp].pin, s_routes[lamp].group_id);
                nextion_log("Memori gateway dimuat");
                s_pending_load_map_lamp = -1;
            }
        }
    } else {
        memset(&s_routes[lamp], 0, sizeof(lamp_route_t));
        mark_routes_dirty();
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

    cJSON *jchunk = cJSON_GetObjectItem(root, "chunk");
    cJSON *jreset = cJSON_GetObjectItem(root, "reset");
    bool chunked = cJSON_IsBool(jchunk) && cJSON_IsTrue(jchunk);

    if (!chunked || (cJSON_IsBool(jreset) && cJSON_IsTrue(jreset))) {
        memset(s_nodes, 0, sizeof(s_nodes));
        s_node_count = 0;
    }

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

        int existing = find_node_by_role_id(jrole->valuestring, jnode->valueint);
        if (existing < 0) existing = find_node_by_mac(mac);
        node_entry_t *entry = NULL;
        if (existing >= 0) {
            entry = &s_nodes[existing];
        } else if (s_node_count < MAX_NODE) {
            entry = &s_nodes[s_node_count++];
        } else {
            continue;
        }
        memcpy(entry->mac, mac, sizeof(entry->mac));
        strncpy(entry->role, jrole->valuestring, sizeof(entry->role) - 1);
        entry->role[sizeof(entry->role) - 1] = '\0';
        entry->node_id = jnode->valueint;
        entry->active = !cJSON_IsBool(jactive) || cJSON_IsTrue(jactive);
        if (entry->active) radio_link_add_peer(entry->mac);
    }

    save_node_registry();
    if (chunked) {
        flush_persistent_cache_if_due(true);
    }

    cJSON *jcomplete = cJSON_GetObjectItem(root, "complete");
    if (!chunked && cJSON_IsBool(jcomplete) && !cJSON_IsTrue(jcomplete)) {
        cJSON *jmissing = cJSON_GetObjectItem(root, "missing_text");
        if (cJSON_IsString(jmissing) && jmissing->valuestring[0] != '\0') {
            char msg[96];
            snprintf(msg, sizeof(msg), "Belum paired: %s", jmissing->valuestring);
            nextion_log(msg);
        } else {
            nextion_log("Pairing belum lengkap");
        }
    } else if (!chunked && cJSON_IsBool(jcomplete) && cJSON_IsTrue(jcomplete)) {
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
        // room_lamp_id_from_hmi already maps based on LCD zone, but verify anyway
        if (!lcd_lamp_allowed(room_lamp_id)) {
            nextion_log("Di luar zona LCD");
            return true;
        }
        int value = (s_routes[room_lamp_id].last_state > 0) ? 0 : 255;
        // Optimistic update after zone check passed
        if (s_routes[room_lamp_id].assigned) {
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
        // room_group_id_from_hmi already maps based on LCD zone, but verify anyway
        if (!lcd_group_allowed(room_group_id)) {
            nextion_log("Di luar zona LCD");
            return true;
        }
        int value = group_toggle_value(room_group_id);
        // Optimistic update after zone check passed
        set_group_state_local(room_group_id, value);
        if (!send_group_value(room_group_id, value)) {
            nextion_log("Group gagal");
        }
        return true;
    }

    if (id >= HMI_CMD_LAMP_BASE && id < (HMI_CMD_LAMP_BASE + MAX_LAMPS)) {
        int lamp_id = id - HMI_CMD_LAMP_BASE;
        if (!lamp_catalog_is_active(lamp_id)) return true;
        if (!lcd_lamp_allowed(lamp_id)) {
            nextion_log("Di luar zona LCD");
            return true;
        }
        int value = (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].last_state > 0) ? 0 : 255;
        // Optimistic update after zone check passed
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
        if (!lcd_group_allowed(group_id)) {
            nextion_log("Di luar zona LCD");
            return true;
        }
        int value = group_toggle_value(group_id);
        // Optimistic update after zone check passed
        set_group_state_local(group_id, value);
        if (!send_group_value(group_id, value)) {
            nextion_log("Group gagal");
        }
        return true;
    }

    return false;
}

static void lcd_on_recv(const uint8_t *mac, const char *json_str) {
    uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

    // Debug: log received message
    // ESP_LOGD(TAG, "LCD recv: %.80s", json_str);

    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *jack = cJSON_GetObjectItem(root, "ack");
    if (cJSON_IsNumber(jack)) {
        remove_pending_by_ack((uint16_t)jack->valueint, mac);
        cJSON_Delete(root);
        return;
    }

    cJSON *jtype = cJSON_GetObjectItem(root, "type");

    // Phase 1-3: Handle broadcast channel change
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "ch_change") == 0) {
        handle_channel_change_broadcast(root);
        cJSON_Delete(root);
        return;
    }

    // Handle beacon dari gateway - untuk tracking dan recovery
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "beacon") == 0) {
        cJSON *jgw = cJSON_GetObjectItem(root, "gw");
        cJSON *jch = cJSON_GetObjectItem(root, "ch");
        cJSON *jannounce = cJSON_GetObjectItem(root, "announce");

        // Update beacon timestamp
        mark_gateway_beacon_seen();

        // Jika beacon dari gateway dan ada info channel, ikut channel gateway
        if (cJSON_IsTrue(jgw) && cJSON_IsNumber(jch)) {
            uint8_t beacon_ch = (uint8_t)jch->valueint;

            // Ikuti channel gateway jika berbeda
            if (beacon_ch != s_current_channel) {
                ESP_LOGI(TAG, "LCD: Following gateway to channel %u (beacon%s)",
                         beacon_ch, cJSON_IsTrue(jannounce) ? ", announce" : "");
                s_current_channel = beacon_ch;
                radio_link_restart(s_current_channel);

                // Re-add peers
                uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
                radio_link_add_peer(bcast);
                if (s_gw_paired) {
                    radio_link_add_peer(s_gw_mac);
                }
                restore_known_local_peers();

                // Simpan channel
                lcd_store_save_gw_channel(s_current_channel);

                // Reset recovery state karena gateway sudah ditemukan
                s_lcd_recovery_state = LCD_RECOVERY_IDLE;
            }
        }

        cJSON_Delete(root);
        return;
    }

    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    cJSON *jfrom = cJSON_GetObjectItem(root, "from");
    cJSON *jid_ack = cJSON_GetObjectItem(root, "id_ack");
    bool from_gateway = s_gw_paired && mac_equal(s_gw_mac, mac);
    bool pairing_req_from_gateway =
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "req") == 0 &&
        cJSON_IsString(jfrom) && strcmp(jfrom->valuestring, "gw") == 0;

    // Debug: log semua pesan yang diterima
    // Debug: log pairing detection
    if (pairing_req_from_gateway && !s_gw_paired) {
        ESP_LOGI(TAG, "LCD: PAIRING detected cmd=req from=gw!");
    }

    if (from_gateway || pairing_req_from_gateway) {
        mark_gateway_link_seen();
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
        // LCD Pure: Firmware OTA menggunakan WiFi sementara dengan preservasi channel ESP-NOW
        // digitels_ota.c sudah menangani:
        // 1. Menyimpan channel ESP-NOW sebelum WiFi connect
        // 2. Download firmware via HTTP
        // 3. Merestore channel ESP-NOW setelah download selesai
        ESP_LOGI(TAG, "LCD: Menerima perintah Firmware OTA dari gateway (role=lcd)");

        // Set gateway MAC untuk status reporting via ESP-NOW
        digitels_ota_set_gw_mac(s_gw_mac);

        if (digitels_ota_start_from_json(root)) {
            ESP_LOGI(TAG, "LCD: OTA task dimulai");
        } else {
            ESP_LOGW(TAG, "LCD: OTA ditolak");
            publish_ota_status("ota_rejected", "OTA gagal diproses");
        }
        cJSON_Delete(root);
        return;
    }

    if (from_gateway &&
        cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "nextion_ota") == 0) {
        ESP_LOGW(TAG, "LCD: Received nextion_ota command from gateway");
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
        // LCD Pure: Terima hello dari node DAPAT dilakukan di luar integrated gateway mode
        // Ini memungkinkan LCD standalone belajar node secara otomatis
        if (cJSON_IsString(jrole) && cJSON_IsNumber(jnode) &&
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
        // Ambil channel dari gateway (jika ada)
        cJSON *jgw_ch = cJSON_GetObjectItem(root, "ch");
        uint8_t gw_channel = 0;
        if (cJSON_IsNumber(jgw_ch) && jgw_ch->valueint >= 1 && jgw_ch->valueint <= 13) {
            gw_channel = (uint8_t)jgw_ch->valueint;
        }

        char mac_str[18];
        snprintf(mac_str, sizeof(mac_str), "%02x:%02x:%02x:%02x:%02x:%02x",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);

        // Gunakan channel dari gateway jika tersedia
        if (gw_channel > 0 && gw_channel != s_current_channel) {
            ESP_LOGI(TAG, "LCD: Pairing dengan gateway MAC=%s, switch dari ch=%d ke ch=%d",
                     mac_str, s_current_channel, gw_channel);
            radio_link_restart(gw_channel);
            radio_link_add_peer(bcast);
        } else {
            ESP_LOGI(TAG, "LCD: Pairing dengan gateway MAC=%s ch=%d", mac_str, s_current_channel);
        }

        memcpy(s_gw_mac, mac, 6);
        s_gw_paired = true;
        s_gw_pairing_mode = false;
        mark_gateway_beacon_seen();  // Initialize beacon timestamp

        // Simpan channel yang digunakan (dari gateway)
        uint8_t save_channel = gw_channel > 0 ? gw_channel : s_current_channel;
        lcd_store_save_gw_mac(s_gw_mac);
        lcd_store_save_gw_channel(save_channel);
        radio_link_add_peer(s_gw_mac);
        restore_known_local_peers();

        // ESP_LOGD(TAG, "Berhasil Pairing ke Gateway di Channel %d!", save_channel);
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
        char cmd_buf[64];
        if (cJSON_IsString(jtime)) {
            snprintf(cmd_buf, sizeof(cmd_buf), "tJam.txt=\"%s\"", jtime->valuestring);
            nextion_send_cmd(cmd_buf);
        }
        if (cJSON_IsString(jdate)) {
            snprintf(cmd_buf, sizeof(cmd_buf), "tTanggal.txt=\"%s\"", jdate->valuestring);
            nextion_send_cmd(cmd_buf);
        }
        update_gateway_link_display(gateway_link_is_connected());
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
    // Only handle page change events (component == 0xFF)
    // All button controls use string commands via printh -> on_nextion_str()
    if (component == 0xFF) {
        sync_all_hmi_state();
    }
}

static void on_nextion_str(const char *str) {
    if (!str || str[0] == '\0') return;

    // Debounce: ignore duplicate commands within debounce window
    uint32_t now_ms = esp_log_timestamp();
    if (now_ms - s_last_nextion_cmd_ms < NEXTION_CMD_DEBOUNCE_MS &&
        strncmp(str, s_last_nextion_cmd, sizeof(s_last_nextion_cmd) - 1) == 0) {
        // ESP_LOGD(TAG, "Debounce ignored: %s", str);
        return;
    }
    strncpy(s_last_nextion_cmd, str, sizeof(s_last_nextion_cmd) - 1);
    s_last_nextion_cmd[sizeof(s_last_nextion_cmd) - 1] = '\0';
    s_last_nextion_cmd_ms = now_ms;

    // Debug: log received command
    // ESP_LOGW(TAG, "Nextion str: %s", str);

    // Format: prh <id> - Component ID from Nextion (e.g., prh 310)
    // Format: CMD:LAMP:<id>
    // Format: CMD:LAMP_SET:<id>:<0|1>
    // Format: CMD:ROOM:<MASTER|GUEST>
    // Format: CMD:GROUP:<id>
    // Format: CMD:GROUP_SET:<id>:<0|1>
    // Format: CMD:ROOMLAMP:<button_name> - Unified room lamp (zone-aware)
    // Format: CMD:ROOMLAMP_SET:<button_name>:<value> - Unified room lamp with value
    // Format: CMD:ROOMGROUP:<button_name> - Unified room group (zone-aware)
    // Format: CMD:ROOMGROUP_SET:<button_name>:<value> - Unified room group with value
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
    // Format: CMD:MAPSEL:<lamp_id|order_index> - Select lamp by lamp_id or order_index
    // Format: CMD:LAMPORDER:<order_index> - Get lamp name by order_index
    // Format: CMD:LAMPNAME:<order_index> - Get lamp name by order_index
    // Format: CMD:MAP:<lamp_id>:<role>:<node>:<pin>:<group_id>
    // Format: CMD:UNMAP:<lamp_id>
    // Format: CMD:CLEAR_MAPS
    // Format: CMD:GETMAP[:<lamp_id>]

    // Handle prh format: prh <component_id>
    const char *cmd_str = str;
    while (*cmd_str == ' ' || *cmd_str == '\t' || *cmd_str == '\r' || *cmd_str == '\n' || *cmd_str == '"') cmd_str++;

    // Fix: handle missing first character (prh->rh, CMD->MD)
    // If string starts with "rh " it's likely "prh "
    // If string starts with "MD:" it's likely "CMD:"
    if (strncmp(cmd_str, "rh ", 3) == 0 || strncmp(cmd_str, "RH ", 3) == 0) {
        // ESP_LOGW(TAG, "Fixing missing 'p' in prh");
        // Prepend 'p' - but we can't modify, so handle in parsing
        // Just change the comparison to also accept "rh"
    }
    if (strncmp(cmd_str, "MD:", 3) == 0 || strncmp(cmd_str, "md:", 3) == 0) {
        // ESP_LOGW(TAG, "Fixing missing 'C' in CMD");
        // Prepend 'C' - but we can't modify, so handle in parsing
        // Just change the comparison to also accept "MD"
    }

    if (strncmp(cmd_str, "prh ", 4) == 0 || strncmp(cmd_str, "PRH ", 4) == 0 ||
        strncmp(cmd_str, "rh ", 3) == 0 || strncmp(cmd_str, "RH ", 3) == 0) {
        int id;
        if (strncmp(cmd_str, "rh ", 3) == 0 || strncmp(cmd_str, "RH ", 3) == 0) {
            id = atoi(cmd_str + 3);
        } else {
            id = atoi(cmd_str + 4);
        }
        // ESP_LOGW(TAG, "PRH command: id=%d", id);
        if (!handle_hmi_command_id(id)) {
            // ESP_LOGW(TAG, "ID HMI tidak dikenal: %d", id);
        }
        return;
    }

    if (!(strncmp(cmd_str, "CMD:", 4) == 0 || strncmp(cmd_str, "cmd:", 4) == 0 ||
          strncmp(cmd_str, "MD:", 3) == 0 || strncmp(cmd_str, "md:", 3) == 0)) return;

    cJSON *cmd = cJSON_CreateObject();
    bool send = false;

    // Copy str because strtok modifies the string
    // Handle both "CMD:" and "MD:" (missing 'C')
    char buf[128];
    if (strncmp(cmd_str, "MD:", 3) == 0 || strncmp(cmd_str, "md:", 3) == 0) {
        // MD: -> prepend 'C' to become "CMD:"
        strncpy(buf, "C", sizeof(buf) - 1);
        buf[1] = '\0';
        strncat(buf, cmd_str, sizeof(buf) - 2);
    } else {
        strncpy(buf, cmd_str + 4, sizeof(buf) - 1);
    }
    buf[sizeof(buf) - 1] = '\0';

    char *token = trim_cmd_field(strtok(buf, ":"));
    if (!token) {
        cJSON_Delete(cmd);
        return;
    }
    uppercase_ascii(token);

    // Debug: log parsed token
    // ESP_LOGW(TAG, "Parsed token: %s", token);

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
    } else if (strcmp(token, "PAGE_READY") == 0 ||
               strcmp(token, "NEXTION_READY") == 0 ||
               strcmp(token, "READY") == 0) {
        // Nextion sudah siap di main page - kirim room context
        handled = true;
        send_room_context_to_nextion();
        ESP_LOGI(TAG, "Nextion ready, sending room context");
    } else if (strcmp(token, "CH") == 0 ||
               strcmp(token, "CHANNEL") == 0 ||
               strcmp(token, "CH_RADIO") == 0) {
        handled = true;
        show_radio_channel_in_log();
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
            if (!lcd_lamp_allowed(lamp_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].last_state > 0) ? 0 : 255;
                handled = true;
                // Optimistic update after zone check passed
                if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                    s_routes[lamp_id].last_state = value;
                    update_lamp_button_display(lamp_id, value > 0);
                }
                if (!send_lamp_value(lamp_id, value)) nextion_log("Lampu gagal");
            }
        }
    } else if (strcmp(token, "LAMP_SET") == 0) {
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (id_str && val_str) {
            int lamp_id = parse_lamp_id(id_str);
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS) s_selected_map_lamp = lamp_id;
            if (!lcd_lamp_allowed(lamp_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = atoi(val_str) > 0 ? 255 : 0;
                handled = true;
                // Optimistic update after zone check passed
                if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                    s_routes[lamp_id].last_state = value;
                    update_lamp_button_display(lamp_id, value > 0);
                }
                if (!send_lamp_value(lamp_id, value)) nextion_log("Lampu gagal");
            }
        }
    } else if (strcmp(token, "MAPSEL") == 0 ||
               strcmp(token, "SELECTMAP") == 0 ||
               strcmp(token, "SELECT_LAMP") == 0) {
        char *id_str = strtok(NULL, ":");
        handled = true;
        if (id_str) {
            // Coba parse sebagai lamp_id terlebih dahulu
            int lamp_id = parse_lamp_id(id_str);
            if (lamp_id < 0) {
                // Jika gagal, coba sebagai order_index
                int order_index = atoi(id_str);
                lamp_id = order_index_to_lamp_id(order_index);
            }
            if (lamp_id >= 0 && lamp_id < MAX_LAMPS) {
                show_selected_lamp_map(lamp_id);
            } else {
                nextion_log("Lampu tidak valid");
            }
        }
    } else if (strcmp(token, "LAMPORDER") == 0 ||
               strcmp(token, "GETLAMPORDER") == 0 ||
               strcmp(token, "LAMPNAME") == 0 ||
               strcmp(token, "GETLAMPNAME") == 0) {
        // Format: CMD:LAMPORDER:<order_index> - Get lamp name by order_index
        // Format: CMD:LAMPNAME:<order_index> - Get lamp name by order_index
        char *id_str = strtok(NULL, ":");
        handled = true;
        if (id_str) {
            int order_index = atoi(id_str);
            if (order_index >= 0 && order_index < lamp_catalog_count()) {
                int lamp_id = order_index_to_lamp_id(order_index);
                const char *name = lamp_catalog_name(lamp_id);
                char cmd_buf[96];
                snprintf(cmd_buf, sizeof(cmd_buf), "tNamaLampu.txt=\"%s\"", name);
                nextion_send_cmd(cmd_buf);
                snprintf(cmd_buf, sizeof(cmd_buf), "nLamp.val=%d", lamp_id);
                nextion_send_cmd(cmd_buf);
                snprintf(cmd_buf, sizeof(cmd_buf), "vaLamp.val=%d", lamp_id);
                nextion_send_cmd(cmd_buf);
                snprintf(cmd_buf, sizeof(cmd_buf), "nMapLamp.val=%d", lamp_id);
                nextion_send_cmd(cmd_buf);
            } else {
                nextion_log("Order idx tidak valid");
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
    } else if (strcmp(token, "ROOMLAMP") == 0) {
        // Unified room lamp control - name based, zone-aware
        // Format: CMD:ROOMLAMP:<button_name>
        // Contoh: CMD:ROOMLAMP:btRoomBathCeil
        char *btn_str = strtok(NULL, ":");
        // ESP_LOGW(TAG, "ROOMLAMP handler, btn_str=%s", btn_str ? btn_str : "NULL");
        if (btn_str) {
            int lamp_id = nextion_room_lamp_id(btn_str);
            ESP_LOGI(TAG, "ROOMLAMP nextion_room_lamp_id=%d", lamp_id);
            if (lamp_id < 0) {
                nextion_log("Tombol tidak valid");
                handled = true;
            } else if (!lamp_catalog_is_active(lamp_id)) {
                nextion_log("Lampu tidak aktif");
                handled = true;
            } else if (!lcd_lamp_allowed(lamp_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = (s_routes[lamp_id].last_state > 0) ? 0 : 255;
                handled = true;
                ESP_LOGI(TAG, "ROOMLAMP: lamp=%d value=%d", lamp_id, value);
                // Optimistic update
                if (s_routes[lamp_id].assigned) {
                    s_routes[lamp_id].last_state = value;
                    update_lamp_button_display(lamp_id, value > 0);
                }
                if (!send_lamp_value(lamp_id, value)) nextion_log("Lampu gagal");
            }
        }
    } else if (strcmp(token, "ROOMLAMP_SET") == 0) {
        // Unified room lamp set - with explicit value
        // Format: CMD:ROOMLAMP_SET:<button_name>:<0|1|255>
        char *btn_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        ESP_LOGI(TAG, "ROOMLAMP_SET handler, btn=%s val=%s", btn_str ? btn_str : "NULL", val_str ? val_str : "NULL");
        if (btn_str && val_str) {
            int lamp_id = nextion_room_lamp_id(btn_str);
            if (lamp_id < 0) {
                nextion_log("Tombol tidak valid");
                handled = true;
            } else if (!lamp_catalog_is_active(lamp_id)) {
                nextion_log("Lampu tidak aktif");
                handled = true;
            } else if (!lcd_lamp_allowed(lamp_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = atoi(val_str);
                if (value > 0) value = 255;
                handled = true;
                ESP_LOGI(TAG, "ROOMLAMP_SET: lamp=%d value=%d", lamp_id, value);
                // Optimistic update
                if (s_routes[lamp_id].assigned) {
                    s_routes[lamp_id].last_state = value;
                    update_lamp_button_display(lamp_id, value > 0);
                }
                if (!send_lamp_value(lamp_id, value)) nextion_log("Lampu gagal");
            }
        }
    } else if (strcmp(token, "ROOMGROUP") == 0) {
        // Unified room group control - name based, zone-aware
        // Format: CMD:ROOMGROUP:<button_name>
        // Contoh: CMD:ROOMGROUP:btRoomBath
        char *btn_str = strtok(NULL, ":");
        ESP_LOGI(TAG, "ROOMGROUP handler, btn_str=%s", btn_str ? btn_str : "NULL");
        if (btn_str) {
            int group_id = nextion_room_group_id(btn_str);
            ESP_LOGI(TAG, "ROOMGROUP nextion_room_group_id=%d", group_id);
            if (group_id < 0) {
                nextion_log("Group tidak valid");
                handled = true;
            } else if (!lcd_group_allowed(group_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = group_toggle_value(group_id);
                handled = true;
                // Optimistic update
                set_group_state_local(group_id, value);
                if (!send_group_value(group_id, value)) nextion_log("Group gagal");
            }
        }
    } else if (strcmp(token, "ROOMGROUP_SET") == 0) {
        // Unified room group set - with explicit value
        // Format: CMD:ROOMGROUP_SET:<button_name>:<0|1|255>
        char *btn_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        ESP_LOGI(TAG, "ROOMGROUP_SET handler, btn=%s val=%s", btn_str ? btn_str : "NULL", val_str ? val_str : "NULL");
        if (btn_str && val_str) {
            int group_id = nextion_room_group_id(btn_str);
            ESP_LOGI(TAG, "ROOMGROUP_SET nextion_room_group_id=%d", group_id);
            if (group_id < 0) {
                nextion_log("Group tidak valid");
                handled = true;
            } else if (!lcd_group_allowed(group_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = atoi(val_str);
                if (value > 0) value = 255;
                handled = true;
                ESP_LOGI(TAG, "ROOMGROUP_SET: group=%d value=%d", group_id, value);
                // Optimistic update
                set_group_state_local(group_id, value);
                if (!send_group_value(group_id, value)) nextion_log("Group gagal");
            }
        }
    } else if (strcmp(token, "GROUP") == 0) {
        char *id_str = strtok(NULL, ":");
        if (id_str) {
            int group_id = parse_group_id(id_str);
            if (!lcd_group_allowed(group_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = group_toggle_value(group_id);
                handled = true;
                // Optimistic update after zone check passed
                set_group_state_local(group_id, value);
                if (!send_group_value(group_id, value)) nextion_log("Group gagal");
            }
        }
    } else if (strcmp(token, "GROUP_SET") == 0) {
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (id_str && val_str) {
            int group_id = parse_group_id(id_str);
            if (!lcd_group_allowed(group_id)) {
                nextion_log("Di luar zona LCD");
                handled = true;
            } else {
                int value = atoi(val_str) > 0 ? 255 : 0;
                handled = true;
                // Optimistic update after zone check passed
                set_group_state_local(group_id, value);
                if (!send_group_value(group_id, value)) nextion_log("Group gagal");
            }
        }
    } else if (strcmp(token, "DIM") == 0) {
        char *target = strtok(NULL, ":");
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (target && id_str && val_str) {
            handled = true;
            if (strcmp(target, "GROUP") == 0) {
                int group_id = parse_group_id(id_str);
                if (!lcd_group_allowed(group_id)) {
                    nextion_log("Di luar zona LCD");
                } else {
                    int value = atoi(val_str);
                    // Optimistic update after zone check passed
                    set_group_state_local(group_id, value);
                    if (!send_group_value(group_id, value)) nextion_log("Dim group gagal");
                }
            } else {
                int lamp_id = parse_lamp_id(id_str);
                if (!lcd_lamp_allowed(lamp_id)) {
                    nextion_log("Di luar zona LCD");
                } else {
                    int value = atoi(val_str);
                    // Optimistic update after zone check passed
                    if (lamp_id >= 0 && lamp_id < MAX_LAMPS && s_routes[lamp_id].assigned) {
                        s_routes[lamp_id].last_state = value;
                        update_lamp_button_display(lamp_id, value > 0);
                    }
                    if (!send_lamp_value(lamp_id, value)) nextion_log("Dim lampu gagal");
                }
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

            // Tentukan grup berdasarkan LCD zone
            int bath_group, bed_group;
            lcd_zone_groups(&bath_group, &bed_group);
            int groups_to_send[2] = {bath_group, bed_group};
            int group_count = 2;

            // Kirim ke semua grup yang relevan
            for (int i = 0; i < group_count; i++) {
                int group_id = groups_to_send[i];
                if (slider_group_tx_allowed(group_id, value, force)) {
                    // Always update local state first (optimistic update) - even for LCD Pure
                    set_group_state_local(group_id, value);
                    if (live) {
                        if (send_group_value_stream(group_id, value)) sent_count++;
                    } else {
                        if (send_group_value(group_id, value)) sent_count++;
                    }
                }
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
                mark_routes_dirty();
                flush_persistent_cache_if_due(true);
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
                mark_routes_dirty();
                flush_persistent_cache_if_due(true);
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
    } else if (strcmp(token, "GETMAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        int lamp = lamp_id ? parse_lamp_id(lamp_id) : s_selected_map_lamp;
        handled = true;
        show_selected_lamp_map(lamp);
    }

    if (send) {
        // Only send to gateway if it's actually connected
        if (!s_gw_paired) {
            nextion_log("Gateway belum paired");
        } else if (!s_gw_connected) {
            // Gateway paired but not connected - don't send, but don't block local control
            // ESP_LOGI(TAG, "Gateway paired but disconnected, skipping gateway sync");
        } else {
            char *msg = cJSON_PrintUnformatted(cmd);
            if (msg) {
                // ESP_LOGD(TAG, "Sending JSON to Gateway: %s", msg);
                if (is_urgent_control_json(cmd)) {
                    radio_link_send_urgent(s_gw_mac, msg);
                } else {
                    radio_link_send_queued(s_gw_mac, msg, true);
                }
                free(msg);
            }
        }
    } else if (!handled) {
        ESP_LOGE(TAG, "Format CMD tidak valid atau argumen kurang: %s", str);
    }
    
    cJSON_Delete(cmd);
}

static void lcd_tick_task(void *arg) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    uint32_t last_local_time_ms = 0;
    #define NEXTION_CONTEXT_TIMEOUT_MS 5000  // Fallback timeout jika PAGE_READY tidak pernah datang

    while (1) {
        retry_pending_tick();
        flush_persistent_cache_if_due(false);
        digitels_power_watchdog_set_pairing_indicator(s_gw_pairing_mode || s_node_pairing_mode);

        // Fallback: jika PAGE_READY tidak pernah datang, kirim context setelah timeout
        if (s_nextion_room_context_pending && s_nextion_ready) {
            uint32_t now_ms = radio_link_now_ms();
            if ((now_ms - s_nextion_context_pending_since_ms) >= NEXTION_CONTEXT_TIMEOUT_MS) {
                // ESP_LOGW(TAG, "PAGE_READY timeout, sending room context as fallback");
                send_room_context_to_nextion();
            }
        }

        if (s_integrated_gateway) {
            uint32_t now_ms = radio_link_now_ms();
            if (last_local_time_ms == 0 || (now_ms - last_local_time_ms) >= 1000UL) {
                lcd_logic_show_time(gateway_link_is_connected());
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
                ESP_LOGI(TAG, "Mencari gateway di channel %d...", s_current_channel);
                radio_link_restart(s_current_channel);
                radio_link_add_peer(bcast);
                vTaskDelay(pdMS_TO_TICKS(300)); // Tambah delay agar chip radio lock frekuensi
                send_hello_packet();

                if (xTaskGetTickCount() > s_gw_pairing_timeout) {
                    // ESP_LOGW(TAG, "Timeout mencari gateway, mode pairing dihentikan.");
                    s_gw_pairing_mode = false;
                } else {
                    vTaskDelay(pdMS_TO_TICKS(1400)); // Pindah channel setiap 1.5 detik
                }
            } else {
                vTaskDelay(pdMS_TO_TICKS(1000));
            }
        } else {
            // Gateway paired but not actively connected
            // LCD tetap jalan normal dengan cached data
            uint32_t now = radio_link_now_ms();

            // Periodic gateway check (every 30 seconds) - non-blocking
            // Only send hello if gateway was disconnected for a while
            static uint32_t last_gateway_check_ms = 0;
            if (s_last_hello_ms == 0 ||
                (now - s_last_hello_ms) > LCD_HELLO_REFRESH_MS * 3) {
                if (now - last_gateway_check_ms > 30000) {
                    last_gateway_check_ms = now;
                    if (s_gw_connected) {
                        send_hello_packet();
                    }
                }
            }

            // Handle node pairing timeout
            if (s_node_pairing_mode && xTaskGetTickCount() > s_node_pairing_timeout) {
                s_node_pairing_mode = false;
                nextion_log("Pair node ditutup");
            }

            // Normal task delay - LCD tetap responsif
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

    // ESP_LOGD(TAG, "GPIO%d pairing button ready", LCD_PAIRING_BUTTON_GPIO);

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

// Panggil fungsi ini saat zone LCD berubah (misalnya dari Master ke Guest)
// Ini akan memastikan Nextion langsung update tanpa perlu reboot
void lcd_logic_refresh_zone_context(void) {
    const digitels_runtime_config_t *cfg = digitels_config_current();
    s_lcd_zone = cfg->lcd_zone;
    // Request refresh context ke Nextion
    request_nextion_room_context();
    ESP_LOGI(TAG, "Zone context refresh requested: zone=%d (%s)",
             s_lcd_zone, s_lcd_zone == DIGITELS_LCD_ZONE_GUEST ? "Guest" : "Master");
}

void lcd_logic_init(bool integrated_gateway) {
    ESP_LOGI(TAG, "LCD LOGIC INIT - DEBUG ACTIVE");
    s_integrated_gateway = integrated_gateway;
    const digitels_runtime_config_t *cfg = digitels_config_current();
    s_lcd_zone = cfg->lcd_zone;
    ESP_LOGI(TAG, "LCD zone=%d (0=MASTER, 1=GUEST)", s_lcd_zone);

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
        s_gw_connected = true;  // Integrated gateway is always connected
        s_gw_pairing_mode = false;
        load_routes_from_integrated_gateway();
    } else {
        // Pure ESP-NOW mode: no WiFi TCP/IP stack to avoid channel interference
        radio_link_init_pure(s_current_channel, lcd_on_recv);
    }
    
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    radio_link_add_peer(bcast);

    if (s_integrated_gateway) {
        // ESP_LOGD(TAG, "Mode integrated: LCD memakai gateway lokal.");
    } else if (lcd_store_load_gw_mac(s_gw_mac)) {
        s_gw_paired = true;
        radio_link_add_peer(s_gw_mac);
        mark_gateway_beacon_seen();  // Initialize beacon timestamp
        // ESP_LOGD(TAG, "Gateway MAC loaded dari NVS. Sudah terhubung.");
        send_hello_packet();
    } else {
        s_gw_pairing_mode = true;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        // ESP_LOGD(TAG, "Gateway MAC tidak ditemukan. Masuk mode pairing 2 menit.");
    }

    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active) radio_link_add_peer(s_nodes[i].mac);
    }

    s_nextion_ready = nextion_init(DIGITELS_LCD_NEXTION_TX_PIN, DIGITELS_LCD_NEXTION_RX_PIN, on_nextion_touch, on_nextion_str);
    if (!s_nextion_ready) {
        // ESP_LOGW(TAG, "Nextion UART belum siap, log HMI hanya tampil di serial");
    }

    // Tunggu Nextion selesai boot (biasanya 1-2 detik)
    // Ini penting agar Nextion siap menerima PAGE_READY
    vTaskDelay(pdMS_TO_TICKS(2000));

    // Jangan kirim context langsung - tunggu PAGE_READY dari Nextion
    // Ini memastikan Nextion sudah di main page sebelum context dikirim
    s_nextion_room_context_pending = true;
    s_nextion_context_pending_since_ms = radio_link_now_ms();
    s_room_context_master = s_lcd_zone != DIGITELS_LCD_ZONE_GUEST;
    ESP_LOGI(TAG, "Room context pending, menunggu PAGE_READY dari Nextion...");

    // Tetap sync state HMI tapi belum kirim vaRoom.val
    sync_all_hmi_state();

    // Load and display room name from NVS
    char room_name[64];
    if (lcd_store_load_room_name(room_name, sizeof(room_name))) {
        update_room_name_display(room_name);
    } else {
        const digitels_runtime_config_t *cfg = digitels_config_current();
        if (cfg->room_name[0] != '\0') {
            update_room_name_display(cfg->room_name);
        }
    }

    // Try to request from gateway (will fail silently if gateway not connected)
    // LCD works with cached data - this is just for updates
    request_room_name_from_gateway();
    if (s_node_count == 0) {
        request_node_list_from_gateway();
    }
    if (!has_cached_routes()) {
        request_all_lamp_maps_from_gateway();
    }

    // Log startup status
    ESP_LOGI(TAG, "LCD started - %d nodes, %d routes cached",
             s_node_count, has_cached_routes() ? MAX_LAMPS : 0);
    if (s_gw_paired) {
        ESP_LOGI(TAG, "Gateway paired - sync when available");
    } else {
        ESP_LOGI(TAG, "No gateway paired - standalone mode");
    }

    // LCD Pure: OTA dengan temporary WiFi - channel ESPNow dipertahankan
    // WiFi channel TIDAK disimpan ke NVS, hanya untuk download firmware sementara
    digitels_ota_lcd_init();

    // Set MQTT room for Nextion OTA status publishing (reuses room_name from above)
    char mqtt_room[96];
    if (lcd_store_load_room_name(room_name, sizeof(room_name))) {
        snprintf(mqtt_room, sizeof(mqtt_room), "rooms/%s", room_name);
    } else {
        const digitels_runtime_config_t *cfg = digitels_config_current();
        if (cfg->room_name[0] != '\0') {
            snprintf(mqtt_room, sizeof(mqtt_room), "rooms/%s", cfg->room_name);
        } else {
            snprintf(mqtt_room, sizeof(mqtt_room), "rooms/default");
        }
    }
    digitels_ota_set_mqtt_room(mqtt_room);
    ESP_LOGI(TAG, "MQTT room set to: %s", mqtt_room);

    ESP_LOGI(TAG, "LCD OTA initialized - Pure mode (HTTP + MQTT)");

    xTaskCreate(lcd_tick_task, "lcd_tick", 4096, NULL, 5, &s_lcd_tick_handle);
    xTaskCreate(lcd_pairing_button_task, "lcd_pair_btn", LCD_PAIRING_BUTTON_STACK, NULL, 5, &s_lcd_pairing_handle);

    // ESP_LOGD(TAG, "lcd logic initialized");
}
