#include "gateway_sync.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "app_config.h"
#include "lamp_catalog.h"
#include "radio_link.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "cJSON.h"

#include <string.h>
#include <stdlib.h>
#include <time.h>

static int s_cached_lamp[MAX_LAMPS];
static int s_cached_group[MAX_GROUPS];
static int s_cached_slider_master = -1;
#if DIGITELS_HAS_STANDALONE_LCD
static int s_cached_slider_guest = -1;
#endif
static bool s_wifi_connected = false;

typedef struct {
    int id;
    int value;
} sync_value_t;

static void send_to_all_lcd(const char *msg, bool high_priority) {
#if !DIGITELS_HAS_STANDALONE_LCD
    // 1BR: tidak ada LCD terpisah (master/guest). LCD.update dilakukan
    // langsung oleh gateway_lcd melalui callback lcd_logic_on_gateway_lamp_state.
    (void)msg;
    (void)high_priority;
    return;
#else
    uint8_t lcd_macs[DIGITELS_MAX_LCD_CONTROLLERS][6];
    int lcd_count = 0;

    gw_registry_lock();
    for (int i = 0; i < gw_node_count() && lcd_count < DIGITELS_MAX_LCD_CONTROLLERS; i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        if (strcmp(n->role, "lcd") == 0) {
            memcpy(lcd_macs[lcd_count], n->mac, 6);
            lcd_count++;
        }
    }
    gw_registry_unlock();

    for (int i = 0; i < lcd_count; i++) {
        radio_link_send_queued(lcd_macs[i], msg, high_priority);
    }
#endif
}

void gw_sync_set_wifi_connected(bool connected) {
    s_wifi_connected = connected;
}

bool gw_sync_is_wifi_connected(void) {
    return s_wifi_connected;
}

void gw_sync_send_time_to_lcds(void) {
    time_t now;
    struct tm timeinfo;
    char jam[16];
    char tgl_short[32];
    char tgl_long[48];

    time(&now);
    localtime_r(&now, &timeinfo);

    strftime(jam, sizeof(jam), "%H:%M", &timeinfo);
    strftime(tgl_short, sizeof(tgl_short), "%d %b %Y", &timeinfo);
    strftime(tgl_long, sizeof(tgl_long), "%A, %d %B %Y", &timeinfo);

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "time");
    cJSON_AddStringToObject(root, "time", jam);
    cJSON_AddStringToObject(root, "jam", jam);
    cJSON_AddStringToObject(root, "date", tgl_long);
    cJSON_AddStringToObject(root, "tgl", tgl_short);
    cJSON_AddBoolToObject(root, "wifi", s_wifi_connected);

    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);

    if (msg) {
        send_to_all_lcd(msg, false);
        cJSON_free(msg);
    }
}

static void sync_task(void *arg) {
    while (1) {
        lamp_route_t *routes = gw_lamp_routes();
        sync_value_t lamp_updates[MAX_LAMPS];
        sync_value_t group_updates[MAX_GROUPS];
        int lamp_update_count = 0;
        int group_update_count = 0;
        int slider_master_update = -1;
#if DIGITELS_HAS_STANDALONE_LCD
        int slider_guest_update = -1;
#endif

        gw_routes_lock();
        for (int order = 0; order < lamp_catalog_count(); order++) {
            int i = lamp_catalog_ordered_id(order);
            if (i < 0) continue;
            if (!routes[i].assigned) continue;

            int v = (routes[i].last_state > 0) ? 1 : 0;
            if (s_cached_lamp[i] != v) {
                s_cached_lamp[i] = v;
                lamp_updates[lamp_update_count++] = (sync_value_t){ .id = i, .value = v };
            }
        }

        for (int g = 0; g < MAX_GROUPS; g++) {
            bool has_lamps = false;
            bool all_on = true;

            for (int order = 0; order < lamp_catalog_count(); order++) {
                int i = lamp_catalog_ordered_id(order);
                if (i < 0) continue;
                if (routes[i].assigned && routes[i].group_id == g) {
                    has_lamps = true;
                    if (routes[i].last_state == 0) {
                        all_on = false;
                        break;
                    }
                }
            }

            int val = (has_lamps && all_on) ? 1 : 0;
            if (s_cached_group[g] != val) {
                s_cached_group[g] = val;
                group_updates[group_update_count++] = (sync_value_t){ .id = g, .value = val };
            }
        }

        // 1BR: hanya ada satu zona slider (tidak ada master/guest).
        // 2BR: zona 1 = master (grup M.Bath/M.Bed), zona 2 = guest (grup G.Bath/G.Bed).
#if DIGITELS_HAS_STANDALONE_LCD
        int master_slider = 0;
        bool has_master = false;
        for (int order = 0; order < lamp_catalog_count(); order++) {
            int i = lamp_catalog_ordered_id(order);
            if (i < 0) continue;
            if (routes[i].assigned && (routes[i].group_id == 3 || routes[i].group_id == 4)) {
                has_master = true;
                if (routes[i].last_state > master_slider) master_slider = routes[i].last_state;
            }
        }
        if (!has_master) master_slider = 0;
        if (s_cached_slider_master != master_slider) {
            s_cached_slider_master = master_slider;
            slider_master_update = master_slider;
        }

        int guest_slider = 0;
        bool has_guest = false;
        for (int order = 0; order < lamp_catalog_count(); order++) {
            int i = lamp_catalog_ordered_id(order);
            if (i < 0) continue;
            if (routes[i].assigned && (routes[i].group_id == 5 || routes[i].group_id == 6)) {
                has_guest = true;
                if (routes[i].last_state > guest_slider) guest_slider = routes[i].last_state;
            }
        }
        if (!has_guest) guest_slider = 0;
        if (s_cached_slider_guest != guest_slider) {
            s_cached_slider_guest = guest_slider;
            slider_guest_update = guest_slider;
        }
#else
        int single_slider = 0;
        for (int order = 0; order < lamp_catalog_count(); order++) {
            int i = lamp_catalog_ordered_id(order);
            if (i < 0) continue;
            if (routes[i].assigned && routes[i].last_state > single_slider) {
                single_slider = routes[i].last_state;
            }
        }
        if (s_cached_slider_master != single_slider) {
            s_cached_slider_master = single_slider;
            slider_master_update = single_slider;
        }
#endif
        gw_routes_unlock();

        for (int i = 0; i < lamp_update_count; i++) {
            cJSON *root = cJSON_CreateObject();
            cJSON_AddStringToObject(root, "type", "sync_lamp");
            cJSON_AddNumberToObject(root, "id", lamp_updates[i].id);
            cJSON_AddNumberToObject(root, "v", lamp_updates[i].value);

            char *msg = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);

            if (msg) {
                send_to_all_lcd(msg, false);
                cJSON_free(msg);
            }
        }

        for (int i = 0; i < group_update_count; i++) {
            cJSON *root = cJSON_CreateObject();
            cJSON_AddStringToObject(root, "type", "sync_grup");
            cJSON_AddNumberToObject(root, "id", group_updates[i].id);
            cJSON_AddNumberToObject(root, "v", group_updates[i].value);

            char *msg = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);

            if (msg) {
                send_to_all_lcd(msg, false);
                cJSON_free(msg);
            }
        }

        if (slider_master_update >= 0) {
            cJSON *root = cJSON_CreateObject();
            cJSON_AddStringToObject(root, "type", "sync_slider");
            cJSON_AddNumberToObject(root, "zone", 1);
            cJSON_AddNumberToObject(root, "v", slider_master_update);

            char *msg = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);

            if (msg) {
                send_to_all_lcd(msg, false);
                cJSON_free(msg);
            }
        }

#if DIGITELS_HAS_STANDALONE_LCD
        if (slider_guest_update >= 0) {
            cJSON *root = cJSON_CreateObject();
            cJSON_AddStringToObject(root, "type", "sync_slider");
            cJSON_AddNumberToObject(root, "zone", 2);
            cJSON_AddNumberToObject(root, "v", slider_guest_update);

            char *msg = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);

            if (msg) {
                send_to_all_lcd(msg, false);
                cJSON_free(msg);
            }
        }
#endif

        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

static void beacon_task(void *arg) {
    // Enhanced beacon dengan channel info untuk fast reconnection
    uint8_t bmac[6] = {0xff,0xff,0xff,0xff,0xff,0xff};
    uint32_t beacon_seq = 0;

    while (1) {
        cJSON *root = cJSON_CreateObject();
        cJSON_AddStringToObject(root, "type", "beacon");
        cJSON_AddBoolToObject(root, "gw", true);
        cJSON_AddNumberToObject(root, "ch", radio_link_current_channel());
        cJSON_AddNumberToObject(root, "seq", beacon_seq++);
        cJSON_AddNumberToObject(root, "ts", (int)(esp_log_timestamp() / 1000));

        char *msg = cJSON_PrintUnformatted(root);
        cJSON_Delete(root);

        if (msg) {
            radio_link_send_queued(bmac, msg, false);
            cJSON_free(msg);
        }
        vTaskDelay(pdMS_TO_TICKS(5000));  // Beacon setiap 5 detik (lebih sering dari sebelumnya 2 detik)
    }
}

static void time_task(void *arg) {
    while (1) {
        gw_sync_send_time_to_lcds();
        vTaskDelay(pdMS_TO_TICKS(30000));
    }
}

void gw_sync_init(void) {
    for (int i = 0; i < MAX_LAMPS; i++) s_cached_lamp[i] = -1;
    for (int i = 0; i < MAX_GROUPS; i++) s_cached_group[i] = -1;
    s_cached_slider_master = -1;
#if DIGITELS_HAS_STANDALONE_LCD
    s_cached_slider_guest = -1;
#endif
}

void gw_sync_start(void) {
    xTaskCreate(sync_task, "gw_sync", 4096, NULL, 4, NULL);
    xTaskCreate(beacon_task, "gw_beacon", 3072, NULL, 3, NULL);
    xTaskCreate(time_task, "gw_time", 4096, NULL, 3, NULL);
}
