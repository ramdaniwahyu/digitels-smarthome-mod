#include "gateway_sync.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "lamp_catalog.h"
#include "radio_link.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "cJSON.h"

#include <string.h>
#include <stdlib.h>
#include <time.h>

static int s_cached_lamp[MAX_LAMPS];
static int s_cached_group[MAX_GROUPS];
static int s_cached_slider_master = -1;
static int s_cached_slider_guest = -1;
static bool s_wifi_connected = false;

static void send_to_all_lcd(const char *msg, bool high_priority) {
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (!n || !n->active) continue;
        if (strcmp(n->role, "lcd") == 0) {
            radio_link_send_queued(n->mac, msg, high_priority);
        }
    }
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

        gw_routes_lock();
        for (int order = 0; order < lamp_catalog_count(); order++) {
            int i = lamp_catalog_ordered_id(order);
            if (i < 0) continue;
            if (!routes[i].assigned) continue;

            int v = (routes[i].last_state > 0) ? 1 : 0;
            if (s_cached_lamp[i] != v) {
                s_cached_lamp[i] = v;

                cJSON *root = cJSON_CreateObject();
                cJSON_AddStringToObject(root, "type", "sync_lamp");
                cJSON_AddNumberToObject(root, "id", i);
                cJSON_AddNumberToObject(root, "v", v);

                char *msg = cJSON_PrintUnformatted(root);
                cJSON_Delete(root);

                if (msg) {
                    send_to_all_lcd(msg, false);
                    cJSON_free(msg);
                }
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

                cJSON *root = cJSON_CreateObject();
                cJSON_AddStringToObject(root, "type", "sync_grup");
                cJSON_AddNumberToObject(root, "id", g);
                cJSON_AddNumberToObject(root, "v", val);

                char *msg = cJSON_PrintUnformatted(root);
                cJSON_Delete(root);

                if (msg) {
                    send_to_all_lcd(msg, false);
                    cJSON_free(msg);
                }
            }
        }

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

            cJSON *root = cJSON_CreateObject();
            cJSON_AddStringToObject(root, "type", "sync_slider");
            cJSON_AddNumberToObject(root, "zone", 1);
            cJSON_AddNumberToObject(root, "v", master_slider);

            char *msg = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);

            if (msg) {
                send_to_all_lcd(msg, false);
                cJSON_free(msg);
            }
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

            cJSON *root = cJSON_CreateObject();
            cJSON_AddStringToObject(root, "type", "sync_slider");
            cJSON_AddNumberToObject(root, "zone", 2);
            cJSON_AddNumberToObject(root, "v", guest_slider);

            char *msg = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);

            if (msg) {
                send_to_all_lcd(msg, false);
                cJSON_free(msg);
            }
        }
        gw_routes_unlock();

        vTaskDelay(pdMS_TO_TICKS(100));
    }
}

static void beacon_task(void *arg) {
    static const char *beacon = "{\"gw\":true}";
    uint8_t bmac[6] = {0xff,0xff,0xff,0xff,0xff,0xff};

    while (1) {
        radio_link_send_queued(bmac, beacon, false);
        vTaskDelay(pdMS_TO_TICKS(2000));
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
    s_cached_slider_guest = -1;
}

void gw_sync_start(void) {
    xTaskCreate(sync_task, "gw_sync", 4096, NULL, 4, NULL);
    xTaskCreate(beacon_task, "gw_beacon", 3072, NULL, 3, NULL);
    xTaskCreate(time_task, "gw_time", 4096, NULL, 3, NULL);
}
