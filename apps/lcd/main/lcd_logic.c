#include "esp_log.h"
#include "radio_link.h"
#include "nextion_uart.h"
#include "cJSON.h"
#include "lcd_store.h"
#include "digitels_config.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <string.h>
#include <stdlib.h>

#ifndef CONFIG_DIGITELS_NODE_ID
#define CONFIG_DIGITELS_NODE_ID DIGITELS_DEFAULT_LCD_NODE_ID
#endif

#define SLIDER_MIDDLE_VALUE 128

static const char *TAG = "lcd_logic";
static uint8_t s_gw_mac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF}; 
static bool s_gw_paired = false;
static bool s_gw_pairing_mode = false;
static uint32_t s_gw_pairing_timeout = 0;
static uint8_t s_current_channel = 1;

static int lcd_node_id(void) {
    return digitels_config_get_node_id(CONFIG_DIGITELS_NODE_ID);
}

typedef struct {
    const char *alias;
    const char *button;
    int id;
} button_alias_t;

static const button_alias_t s_lamp_aliases[] = {
    {"LivTrack", "btLivTrack", 0},
    {"LivCeil", "btLivCeil", 1},
    {"LivWall", "btLivWall", 2},
    {"LivDine", "btLivDine", 3},
    {"KitPend", "btKitPend", 4},
    {"KitCeil", "btKitCeil", 5},
    {"KitWall", "btKitWall", 6},
    {"BalCeil", "btBalCeil", 7},
    {"BalStor", "btBalStor", 8},
    {"MBathCeil", "btMBathCeil", 9},
    {"MBathWall", "btMBathWall", 10},
    {"MBathBlur", "btMBathBlur", 11},
    {"MBedCeil", "btMBedCeil", 12},
    {"MBedTrack", "btMBedTrack", 13},
    {"MBedWall", "btMBedWall", 14},
    {"MBedHead", "btMBedHead", 15},
    {"GBathCeil", "btGBathCeil", 16},
    {"GBathWall", "btGBathWall", 17},
    {"GBathBlur", "btGBathBlur", 18},
    {"GBedCeil", "btGBedCeil", 19},
    {"GBedTrack", "btGBedTrack", 20},
    {"GBedWall", "btGBedWall", 21},
    {"GBedHead", "btGBedHead", 22},
};

static const button_alias_t s_group_aliases[] = {
    {"GrpLiving", "btGrpLiving", 0},
    {"GrpKitchen", "btGrpKitchen", 1},
    {"GrpBalkon", "btGrpBalkon", 2},
    {"GrpMBath", "btGrpMBath", 3},
    {"GrpMBed", "btGrpMBed", 4},
    {"GrpGBath", "btGrpGBath", 5},
    {"GrpGBed", "btGrpGBed", 6},
};

static const char *find_button_name(const button_alias_t *aliases, int count, int id) {
    for (int i = 0; i < count; i++) {
        if (aliases[i].id == id) return aliases[i].button;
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

    return atoi(value);
}

static void update_room_name_display(const char *name) {
    if (!name) return;

    char cmd_buf[96];
    snprintf(cmd_buf, sizeof(cmd_buf), "t2.txt=\"%s\"", name);
    nextion_send_cmd(cmd_buf);
}

static void request_room_name_from_gateway(void) {
    if (!s_gw_paired) return;

    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "cfg");
    cJSON_AddStringToObject(cmd, "cmd", "get_room_name");

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (msg) {
        radio_link_send_queued(s_gw_mac, msg, true);
        free(msg);
    }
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

static bool send_group_value(int group_id, int value) {
    cJSON *cmd = cJSON_CreateObject();
    cJSON_AddStringToObject(cmd, "type", "control");
    cJSON_AddStringToObject(cmd, "target", "group");
    cJSON_AddNumberToObject(cmd, "id", group_id);
    cJSON_AddNumberToObject(cmd, "value", value);

    char *msg = cJSON_PrintUnformatted(cmd);
    cJSON_Delete(cmd);

    if (!msg) return false;

    ESP_LOGI(TAG, "Sending group %d value %d to Gateway", group_id, value);
    bool ok = radio_link_send_queued(s_gw_mac, msg, true);
    free(msg);
    return ok;
}

static void update_lamp_button_display(int lamp_id, int on) {
    char cmd_buf[64];
    int val = on ? 1 : 0;
    const char *button = find_button_name(
        s_lamp_aliases,
        sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]),
        lamp_id
    );

    if (button) {
        snprintf(cmd_buf, sizeof(cmd_buf), "%s.val=%d", button, val);
    } else {
        snprintf(cmd_buf, sizeof(cmd_buf), "btLamp%d.val=%d", lamp_id, val);
    }
    nextion_send_cmd(cmd_buf);
}

static void update_group_button_display(int group_id, int on) {
    char cmd_buf[64];
    int val = on ? 1 : 0;
    const char *button = find_button_name(
        s_group_aliases,
        sizeof(s_group_aliases) / sizeof(s_group_aliases[0]),
        group_id
    );

    if (button) {
        snprintf(cmd_buf, sizeof(cmd_buf), "%s.val=%d", button, val);
    } else {
        snprintf(cmd_buf, sizeof(cmd_buf), "btGroup%d.val=%d", group_id, val);
    }
    nextion_send_cmd(cmd_buf);
}

static int slider_value_to_nextion(int value) {
    if (value <= 0) return 0;
    if (value >= 255) return 100;
    return 50;
}

static void send_hello_packet(void) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "hello", true);
    cJSON_AddStringToObject(root, "role", "lcd");
    cJSON_AddNumberToObject(root, "node", lcd_node_id());
    char *msg = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (msg) { radio_link_send_queued(bcast, msg, false); free(msg); }
}

static void nextion_log(const char *msg) {
    char buf[128];
    snprintf(buf, sizeof(buf), "tLog.txt=\"%s\"", msg);
    nextion_send_cmd(buf);
}

static void lcd_on_recv(const uint8_t *mac, const char *json_str) {
    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *jtype = cJSON_GetObjectItem(root, "type");
    cJSON *jcmd = cJSON_GetObjectItem(root, "cmd");
    cJSON *jfrom = cJSON_GetObjectItem(root, "from");

    // Pairing konfirmasi dari gateway
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cmd") == 0 &&
        cJSON_IsString(jcmd) && strcmp(jcmd->valuestring, "req") == 0 &&
        cJSON_IsString(jfrom) && strcmp(jfrom->valuestring, "gw") == 0 &&
        !s_gw_paired) {

        memcpy(s_gw_mac, mac, 6);
        s_gw_paired = true;
        s_gw_pairing_mode = false; 
        
        lcd_store_save_gw_mac(s_gw_mac);
        lcd_store_save_gw_channel(s_current_channel);
        radio_link_add_peer(s_gw_mac);
        
        ESP_LOGI(TAG, "Berhasil Pairing ke Gateway di Channel %d!", s_current_channel);
        nextion_log("Terkoneksi ke GW!");
        request_room_name_from_gateway();
    }
    
    // Tangkap data waktu dari Gateway
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "time") == 0) {
        cJSON *jtime = cJSON_GetObjectItem(root, "time");
        cJSON *jdate = cJSON_GetObjectItem(root, "date");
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
            snprintf(cmd_buf, sizeof(cmd_buf), "p0.pic=%d", cJSON_IsTrue(jwifi) ? 22 : 21);
            nextion_send_cmd(cmd_buf);
        }
    }
    
    // Tangkap balasan dari Gateway untuk Nextion
    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "cfg_resp") == 0) {
        cJSON *jresp = cJSON_GetObjectItem(root, "resp");
        if (cJSON_IsString(jresp)) {
            if (strcmp(jresp->valuestring, "lamp_map") == 0) {
                cJSON *jassigned = cJSON_GetObjectItem(root, "assigned");
                if (cJSON_IsBool(jassigned) && cJSON_IsTrue(jassigned)) {
                    cJSON *jrole = cJSON_GetObjectItem(root, "role");
                    cJSON *jnode = cJSON_GetObjectItem(root, "node");
                    cJSON *jpin  = cJSON_GetObjectItem(root, "pin");
                    cJSON *jgrp  = cJSON_GetObjectItem(root, "group");
                    
                    char cmd_buf[64];
                    if (cJSON_IsString(jrole)) {
                        snprintf(cmd_buf, sizeof(cmd_buf), "tRole.txt=\"%s\"", jrole->valuestring);
                        nextion_send_cmd(cmd_buf);
                    }
                    if (cJSON_IsNumber(jnode)) {
                        snprintf(cmd_buf, sizeof(cmd_buf), "nNode.val=%d", jnode->valueint);
                        nextion_send_cmd(cmd_buf);
                    }
                    if (cJSON_IsNumber(jpin)) {
                        snprintf(cmd_buf, sizeof(cmd_buf), "nPin.val=%d", jpin->valueint);
                        nextion_send_cmd(cmd_buf);
                    }
                    if (cJSON_IsNumber(jgrp)) {
                        snprintf(cmd_buf, sizeof(cmd_buf), "vaGrp.val=%d", jgrp->valueint);
                        nextion_send_cmd(cmd_buf);
                    }
                    nextion_log("Memori dimuat!");
                } else {
                    nextion_log("Lampu KOSONG");
                }
            } else if (strcmp(jresp->valuestring, "pairing") == 0) {
                cJSON *jact = cJSON_GetObjectItem(root, "active");
                if (cJSON_IsBool(jact) && cJSON_IsTrue(jact)) nextion_log("GW Pairing Dibuka");
                else nextion_log("GW Pairing Ditutup");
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
            } else if (strcmp(jresp->valuestring, "reset_node") == 0) {
                nextion_log("Node Di-restart");
            } else if (strcmp(jresp->valuestring, "factory_reset_node") == 0) {
                nextion_log("Node Di-reset");
            }
        }
    }

    if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "sync_lamp") == 0) {
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jv = cJSON_GetObjectItem(root, "v");
        if (cJSON_IsNumber(jid) && cJSON_IsNumber(jv)) {
            update_lamp_button_display(jid->valueint, jv->valueint > 0);
        }
    } else if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "sync_grup") == 0) {
        cJSON *jid = cJSON_GetObjectItem(root, "id");
        cJSON *jv = cJSON_GetObjectItem(root, "v");
        if (cJSON_IsNumber(jid) && cJSON_IsNumber(jv)) {
            update_group_button_display(jid->valueint, jv->valueint > 0);
        }
    } else if (cJSON_IsString(jtype) && strcmp(jtype->valuestring, "sync_slider") == 0) {
        cJSON *jv = cJSON_GetObjectItem(root, "v");
        if (cJSON_IsNumber(jv)) {
            char cmd_buf[32];
            snprintf(cmd_buf, sizeof(cmd_buf), "hSlider.val=%d", slider_value_to_nextion(jv->valueint));
            nextion_send_cmd(cmd_buf);
        }
    }
    
    cJSON_Delete(root);
}

static void on_nextion_touch(uint8_t page, uint8_t component, bool pressed) {
    if (!pressed) return; 
    ESP_LOGD(TAG, "Touch event: Page %d, Comp %d", page, component);
}

static void on_nextion_str(const char *str) {
    if (!s_gw_paired) {
        ESP_LOGW(TAG, "Belum pairing dengan Gateway, perintah string diabaikan.");
        return;
    }

    ESP_LOGI(TAG, "Parsing Nextion String: %s", str);

    // Format: CMD:LAMP:<id>
    // Format: CMD:LAMP_SET:<id>:<0|1>
    // Format: CMD:GROUP:<id>
    // Format: CMD:GROUP_SET:<id>:<0|1>
    // Format: CMD:GWPAIR
    // Format: CMD:PAIR:<role>:<node>:<ch>
    // Format: CMD:UNPAIR:<role>:<node>:<ch>
    // Format: CMD:SLIDER:<mode>:<group_id>[:<group_id>...]
    // Format: CMD:SLIDER_RAW:<0-100>:<group_id>[:<group_id>...]
    // Format: CMD:RESET:<role>:<node>
    // Format: CMD:MAP:<lamp_id>:<role>:<node>:<pin>:<group_id>
    // Format: CMD:UNMAP:<lamp_id>

    if (strncmp(str, "CMD:", 4) != 0) return;

    cJSON *cmd = cJSON_CreateObject();
    bool send = false;
    
    // Copy str because strtok modifies the string
    char buf[128];
    strncpy(buf, str + 4, sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';

    char *token = strtok(buf, ":");
    if (!token) {
        cJSON_Delete(cmd);
        return;
    }

    bool handled = false;

    if (strcmp(token, "LAMP") == 0) {
        char *id_str = strtok(NULL, ":");
        if (id_str) {
            int lamp_id = parse_alias_id(s_lamp_aliases, sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]), id_str);
            cJSON_AddStringToObject(cmd, "type", "control");
            cJSON_AddStringToObject(cmd, "target", "lamp");
            cJSON_AddNumberToObject(cmd, "id", lamp_id);
            cJSON_AddNumberToObject(cmd, "value", 254);
            send = true;
        }
    } else if (strcmp(token, "LAMP_SET") == 0) {
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (id_str && val_str) {
            int lamp_id = parse_alias_id(s_lamp_aliases, sizeof(s_lamp_aliases) / sizeof(s_lamp_aliases[0]), id_str);
            cJSON_AddStringToObject(cmd, "type", "control");
            cJSON_AddStringToObject(cmd, "target", "lamp");
            cJSON_AddNumberToObject(cmd, "id", lamp_id);
            cJSON_AddNumberToObject(cmd, "value", atoi(val_str) > 0 ? 255 : 0);
            send = true;
        }
    } else if (strcmp(token, "GROUP") == 0) {
        char *id_str = strtok(NULL, ":");
        if (id_str) {
            int group_id = parse_alias_id(s_group_aliases, sizeof(s_group_aliases) / sizeof(s_group_aliases[0]), id_str);
            cJSON_AddStringToObject(cmd, "type", "control");
            cJSON_AddStringToObject(cmd, "target", "group");
            cJSON_AddNumberToObject(cmd, "id", group_id);
            cJSON_AddNumberToObject(cmd, "value", 254);
            send = true;
        }
    } else if (strcmp(token, "GROUP_SET") == 0) {
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (id_str && val_str) {
            int group_id = parse_alias_id(s_group_aliases, sizeof(s_group_aliases) / sizeof(s_group_aliases[0]), id_str);
            cJSON_AddStringToObject(cmd, "type", "control");
            cJSON_AddStringToObject(cmd, "target", "group");
            cJSON_AddNumberToObject(cmd, "id", group_id);
            cJSON_AddNumberToObject(cmd, "value", atoi(val_str) > 0 ? 255 : 0);
            send = true;
        }
    } else if (strcmp(token, "DIM") == 0) {
        char *target = strtok(NULL, ":");
        char *id_str = strtok(NULL, ":");
        char *val_str = strtok(NULL, ":");
        if (target && id_str && val_str) {
            cJSON_AddStringToObject(cmd, "type", "control");
            
            if (strcmp(target, "GROUP") == 0) {
                cJSON_AddStringToObject(cmd, "target", "group");
            } else {
                cJSON_AddStringToObject(cmd, "target", "lamp");
            }
            
            cJSON_AddNumberToObject(cmd, "id", atoi(id_str));
            cJSON_AddNumberToObject(cmd, "value", atoi(val_str));
            send = true;
        }
    } else if (strcmp(token, "SLIDER") == 0 || strcmp(token, "SLIDER_RAW") == 0) {
        char *mode_str = strtok(NULL, ":");
        char *group_str = strtok(NULL, ":");
        handled = true;
        if (mode_str && group_str) {
            int mode = atoi(mode_str);
            if (strcmp(token, "SLIDER_RAW") == 0) {
                mode = slider_raw_to_mode(mode);
            }
            int value = slider_mode_to_value(mode);
            int sent_count = 0;

            while (group_str) {
                int group_id = atoi(group_str);
                if (group_id >= 0) {
                    if (send_group_value(group_id, value)) sent_count++;
                }
                group_str = strtok(NULL, ":");
            }

            if (sent_count > 0) {
                nextion_log("Slider dikirim");
            } else {
                nextion_log("Slider gagal");
            }
        } else {
            ESP_LOGE(TAG, "Format CMD:SLIDER kurang argumen");
        }
    } else if (strcmp(token, "GWPAIR") == 0) {
        cJSON_AddStringToObject(cmd, "type", "cfg");
        cJSON_AddStringToObject(cmd, "cmd", "start_pairing");
        send = true;
        nextion_log("Membuka GW Pair...");
    } else if (strcmp(token, "LCDPAIR") == 0) {
        s_gw_paired = false;
        s_gw_pairing_mode = true;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        nextion_log("Mencari GW...");
    } else if (strcmp(token, "PAIR") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *ch   = strtok(NULL, ":");
        if (role && node && ch) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "pair_rf_channel");
            cJSON_AddStringToObject(cmd, "role", role);
            cJSON_AddNumberToObject(cmd, "node", atoi(node));
            cJSON_AddNumberToObject(cmd, "ch", atoi(ch));
            send = true;
            nextion_log("Mengirim Pair RF...");
        }
    } else if (strcmp(token, "UNPAIR") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        char *ch   = strtok(NULL, ":");
        if (role && node && ch) {
            int ch_val = atoi(ch);
            cJSON_AddStringToObject(cmd, "type", "cfg");
            if (ch_val < 0) {
                cJSON_AddStringToObject(cmd, "cmd", "unpair_rf_all");
            } else {
                cJSON_AddStringToObject(cmd, "cmd", "unpair_rf_channel");
                cJSON_AddNumberToObject(cmd, "ch", ch_val);
            }
            cJSON_AddStringToObject(cmd, "role", role);
            cJSON_AddNumberToObject(cmd, "node", atoi(node));
            send = true;
            nextion_log("Mengirim Unpair RF...");
        }
    } else if (strcmp(token, "RESET") == 0) {
        char *role = strtok(NULL, ":");
        char *node = strtok(NULL, ":");
        if (role && node) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "reset_node");
            cJSON_AddStringToObject(cmd, "role", role);
            cJSON_AddNumberToObject(cmd, "node", atoi(node));
            send = true;
            nextion_log("Mereset Node...");
        }
    } else if (strcmp(token, "MAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        char *role    = strtok(NULL, ":");
        char *node    = strtok(NULL, ":");
        char *pin     = strtok(NULL, ":");
        char *group   = strtok(NULL, ":");
        if (lamp_id && role && node && pin && group) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "map_lamp");
            cJSON_AddNumberToObject(cmd, "lamp", atoi(lamp_id));
            cJSON_AddStringToObject(cmd, "role", role);
            cJSON_AddNumberToObject(cmd, "node", atoi(node));
            cJSON_AddNumberToObject(cmd, "pin", atoi(pin));
            cJSON_AddNumberToObject(cmd, "group", atoi(group));
            send = true;
            nextion_log("Menyimpan Map...");
        }
    } else if (strcmp(token, "UNMAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        if (lamp_id) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "clear_lamp_map");
            cJSON_AddNumberToObject(cmd, "lamp", atoi(lamp_id));
            send = true;
            nextion_log("Menghapus Map...");
        }
    } else if (strcmp(token, "GETMAP") == 0) {
        char *lamp_id = strtok(NULL, ":");
        if (lamp_id) {
            cJSON_AddStringToObject(cmd, "type", "cfg");
            cJSON_AddStringToObject(cmd, "cmd", "get_lamp_map");
            cJSON_AddNumberToObject(cmd, "lamp", atoi(lamp_id));
            send = true;
            nextion_log("Memuat...");
        }
    }

    if (send) {
        char *msg = cJSON_PrintUnformatted(cmd);
        if (msg) {
            ESP_LOGI(TAG, "Sending JSON to Gateway: %s", msg);
            radio_link_send_queued(s_gw_mac, msg, true);
            free(msg);
        }
    } else if (!handled) {
        ESP_LOGE(TAG, "Format CMD tidak valid atau argumen kurang!");
    }
    
    cJSON_Delete(cmd);
}

static void lcd_tick_task(void *arg) {
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    while (1) {
        if (!s_gw_paired) {
            if (s_gw_pairing_mode) {
                s_current_channel++;
                if (s_current_channel > 13) s_current_channel = 1;
                ESP_LOGI(TAG, "Mencari gateway di channel %d...", s_current_channel);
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
            // Bisa mengirim status LCD / ping ke gateway jika perlu
            vTaskDelay(pdMS_TO_TICKS(30000));
        }
    }
}

void lcd_logic_init(void) {
    lcd_store_init();
    
    if (!lcd_store_load_gw_channel(&s_current_channel)) {
        s_current_channel = 1;
    }
    
    radio_link_init(s_current_channel, lcd_on_recv);
    
    uint8_t bcast[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
    radio_link_add_peer(bcast);

    if (lcd_store_load_gw_mac(s_gw_mac)) {
        s_gw_paired = true;
        radio_link_add_peer(s_gw_mac);
        ESP_LOGI(TAG, "Gateway MAC loaded dari NVS. Sudah terhubung.");
    } else {
        s_gw_pairing_mode = true;
        s_gw_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(120000);
        ESP_LOGI(TAG, "Gateway MAC tidak ditemukan. Masuk mode pairing 2 menit.");
    }

    nextion_init(DIGITELS_LCD_NEXTION_TX_PIN, DIGITELS_LCD_NEXTION_RX_PIN, on_nextion_touch, on_nextion_str);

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
    
    xTaskCreate(lcd_tick_task, "lcd_tick", 4096, NULL, 5, NULL);
    
    ESP_LOGI(TAG, "lcd logic initialized");
}
