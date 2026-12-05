#include "digitels_config.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_err.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *CFG_NS = "digitels";

static digitels_runtime_config_t s_cfg;
static digitels_device_role_t s_role = DIGITELS_DEVICE_GATEWAY;
static bool s_loaded = false;
static bool s_nvs_ready = false;

static bool is_valid_ipv4(const char *address) {
    if (!address || !*address) return false;

    unsigned int octet = 0;
    int digits = 0;
    int octets = 0;
    for (const char *p = address; ; p++) {
        if (*p >= '0' && *p <= '9') {
            octet = octet * 10 + (unsigned int)(*p - '0');
            if (octet > 255 || ++digits > 3) return false;
        } else if (*p == '.' || *p == '\0') {
            if (digits == 0) return false;
            octets++;
            if (*p == '\0') return octets == 4;
            if (octets >= 4) return false;
            octet = 0;
            digits = 0;
        } else {
            return false;
        }
    }
}

static bool ensure_nvs_ready(void) {
    if (s_nvs_ready) return true;

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    s_nvs_ready = (err == ESP_OK);
    return s_nvs_ready;
}

static int default_node_id_for_role(digitels_device_role_t role) {
    switch (role) {
        case DIGITELS_DEVICE_LCD: return DIGITELS_DEFAULT_LCD_NODE_ID;
        case DIGITELS_DEVICE_RELAY: return DIGITELS_DEFAULT_RELAY_NODE_ID;
        case DIGITELS_DEVICE_DIMMER: return DIGITELS_DEFAULT_DIMMER_NODE_ID;
        case DIGITELS_DEVICE_GATEWAY:
        default:
            return 0;
    }
}

static void load_defaults(digitels_runtime_config_t *cfg, digitels_device_role_t role) {
    memset(cfg, 0, sizeof(*cfg));
    digitels_default_aes_key(cfg->aes_key);
    strncpy(cfg->wifi_ssid, DIGITELS_WIFI_SSID, sizeof(cfg->wifi_ssid) - 1);
    strncpy(cfg->wifi_password, DIGITELS_WIFI_PASSWORD, sizeof(cfg->wifi_password) - 1);
    strncpy(cfg->room_name, DIGITELS_DEFAULT_ROOM_NAME, sizeof(cfg->room_name) - 1);
    strncpy(cfg->timezone, DIGITELS_TIMEZONE, sizeof(cfg->timezone) - 1);
    strncpy(cfg->server_ip, DIGITELS_DEFAULT_SERVER_IP, sizeof(cfg->server_ip) - 1);
    cfg->node_id = default_node_id_for_role(role);
    cfg->gw_channel = DIGITELS_GW_WIFI_CHANNEL;
    cfg->lcd_zone = DIGITELS_LCD_ZONE_MASTER;
}

static void nvs_get_str_or_keep(nvs_handle_t h, const char *key, char *out, size_t out_sz) {
    if (!out || out_sz == 0) return;
    size_t req = out_sz;
    if (nvs_get_str(h, key, out, &req) != ESP_OK) {
        out[out_sz - 1] = '\0';
    }
}

void digitels_config_load(digitels_runtime_config_t *cfg, digitels_device_role_t role) {
    digitels_runtime_config_t tmp;
    load_defaults(&tmp, role);

    nvs_handle_t h;
    if (ensure_nvs_ready() && nvs_open(CFG_NS, NVS_READONLY, &h) == ESP_OK) {
        nvs_get_str_or_keep(h, "ssid", tmp.wifi_ssid, sizeof(tmp.wifi_ssid));
        nvs_get_str_or_keep(h, "pass", tmp.wifi_password, sizeof(tmp.wifi_password));
        nvs_get_str_or_keep(h, "room", tmp.room_name, sizeof(tmp.room_name));
        nvs_get_str_or_keep(h, "tz", tmp.timezone, sizeof(tmp.timezone));
        nvs_get_str_or_keep(h, "server_ip", tmp.server_ip, sizeof(tmp.server_ip));

        int32_t node_id = tmp.node_id;
        if (nvs_get_i32(h, "node_id", &node_id) == ESP_OK) tmp.node_id = node_id;

        uint8_t gw_ch = tmp.gw_channel;
        if (nvs_get_u8(h, "gw_ch", &gw_ch) == ESP_OK) tmp.gw_channel = gw_ch;

        uint8_t lcd_zone = (uint8_t)tmp.lcd_zone;
        if (nvs_get_u8(h, "lcd_zone", &lcd_zone) == ESP_OK && lcd_zone <= DIGITELS_LCD_ZONE_GUEST) {
            tmp.lcd_zone = (digitels_lcd_zone_t)lcd_zone;
        }

        size_t aes_len = sizeof(tmp.aes_key);
        nvs_get_blob(h, "aes", tmp.aes_key, &aes_len);
        nvs_close(h);
    }

    if (!is_valid_ipv4(tmp.server_ip)) {
        strncpy(tmp.server_ip, DIGITELS_DEFAULT_SERVER_IP, sizeof(tmp.server_ip) - 1);
        tmp.server_ip[sizeof(tmp.server_ip) - 1] = '\0';
    }

    s_cfg = tmp;
    s_role = role;
    s_loaded = true;

    if (cfg) *cfg = s_cfg;
}

const digitels_runtime_config_t *digitels_config_current(void) {
    if (!s_loaded) {
        digitels_config_load(NULL, s_role);
    }
    return &s_cfg;
}

int digitels_config_get_node_id(int fallback) {
    const digitels_runtime_config_t *cfg = digitels_config_current();
    return cfg->node_id > 0 ? cfg->node_id : fallback;
}

void digitels_config_load_room_name(char *name_out, int max_len) {
    if (!name_out || max_len <= 0) return;
    name_out[0] = '\0';

    nvs_handle_t h;
    if (!ensure_nvs_ready() || nvs_open(CFG_NS, NVS_READONLY, &h) != ESP_OK) return;

    size_t req = (size_t)max_len;
    if (nvs_get_str(h, "room", name_out, &req) != ESP_OK) {
        name_out[0] = '\0';
    }
    nvs_close(h);
}

static bool open_rw(nvs_handle_t *h) {
    if (!ensure_nvs_ready()) return false;
    return nvs_open(CFG_NS, NVS_READWRITE, h) == ESP_OK;
}

static void save_string_key(const char *key, const char *value, char *runtime, size_t runtime_sz) {
    nvs_handle_t h;
    if (!open_rw(&h)) {
        printf("ERR: NVS open failed\n");
        return;
    }
    nvs_set_str(h, key, value);
    nvs_commit(h);
    nvs_close(h);

    if (runtime && runtime_sz > 0) {
        strncpy(runtime, value, runtime_sz - 1);
        runtime[runtime_sz - 1] = '\0';
    }
    printf("OK: saved\n");
}

static void save_compat_room_name(const char *value) {
    save_string_key("room", value, s_cfg.room_name, sizeof(s_cfg.room_name));

    nvs_handle_t h;
    if (nvs_open("gw_cfg", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "room_name", value);
        // Clear base_topic so gateway regenerates it from new room_name
        nvs_erase_key(h, "base_topic");
        nvs_commit(h);
        nvs_close(h);
    }
    if (nvs_open("node", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_str(h, "room_name", value);
        nvs_commit(h);
        nvs_close(h);
    }
}

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool digitels_config_parse_aes_hex(const char *hex, uint8_t out[16]) {
    char clean[33];
    int n = 0;

    if (!hex || !out) return false;

    for (const char *p = hex; *p; p++) {
        if (*p == ':' || *p == '-' || isspace((unsigned char)*p)) continue;
        if (!isxdigit((unsigned char)*p) || n >= 32) return false;
        clean[n++] = *p;
    }

    if (n != 32) return false;
    clean[32] = '\0';

    for (int i = 0; i < 16; i++) {
        int hi = hex_nibble(clean[i * 2]);
        int lo = hex_nibble(clean[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    return true;
}

bool digitels_config_save_aes_hex(const char *hex) {
    uint8_t key16[16];
    if (!digitels_config_parse_aes_hex(hex, key16)) return false;

    nvs_handle_t h;
    if (!open_rw(&h)) return false;

    esp_err_t err = nvs_set_blob(h, "aes", key16, sizeof(key16));
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);

    if (err == ESP_OK) {
        memcpy(s_cfg.aes_key, key16, sizeof(key16));
        return true;
    }
    return false;
}

static void print_hex_key(const uint8_t key[16]) {
    for (int i = 0; i < 16; i++) {
        printf("%02X", key[i]);
    }
}

static void print_config(void) {
    const digitels_runtime_config_t *cfg = digitels_config_current();
    printf("\nDigitels runtime config:\n");
    printf("  ssid      : %s\n", cfg->wifi_ssid);
    printf("  password  : %s\n", cfg->wifi_password[0] ? "********" : "");
    printf("  room_name : %s\n", cfg->room_name);
    printf("  timezone  : %s\n", cfg->timezone);
    if (s_role == DIGITELS_DEVICE_GATEWAY) {
        printf("  server_ip : %s\n", cfg->server_ip);
    }
    printf("  node_id   : %d\n", cfg->node_id);
    printf("  gw_channel: %d\n", cfg->gw_channel);
    if (s_role == DIGITELS_DEVICE_LCD) {
        printf("  lcd_zone  : %s\n", cfg->lcd_zone == DIGITELS_LCD_ZONE_GUEST ? "guest" : "master");
    }
    printf("  aes       : ");
    print_hex_key(cfg->aes_key);
    printf("\n\n");
}

static void print_help(void) {
    printf("\nDigitels serial config commands:\n");
    printf("  help\n");
    printf("  show\n");
    printf("  set room_name <text>\n");
    printf("  set ssid <text>\n");
    printf("  set password <text>\n");
    printf("  set server_ip <IPv4>       alamat IP broker MQTT\n");
    printf("  set aes <32 hex chars>\n");
    printf("  set node_id <number>\n");
    printf("  set lcd_zone <master|guest>  khusus firmware LCD\n");
    printf("  set timezone <TZ string>    contoh: WITA-8\n");
    printf("  set gw_channel <1-13>\n");
    printf("  reset_config\n");
    printf("  reboot\n");
    printf("\nCatatan: AES, WiFi, server_ip, node_id, dan gw_channel perlu reboot.\n\n");
}

static void trim_newline(char *line) {
    size_t len = strlen(line);
    while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) {
        line[--len] = '\0';
    }
}

static char *skip_spaces(char *s) {
    while (*s && isspace((unsigned char)*s)) s++;
    return s;
}

static void strip_wrapping_quotes(char *s) {
    if (!s) return;
    size_t len = strlen(s);
    if (len >= 2 && ((s[0] == '"' && s[len - 1] == '"') ||
                     (s[0] == '\'' && s[len - 1] == '\''))) {
        memmove(s, s + 1, len - 2);
        s[len - 2] = '\0';
    }
}

static bool looks_like_aes_hex(const char *value) {
    uint8_t tmp[16];
    return digitels_config_parse_aes_hex(value, tmp);
}

static void reboot_after_config_task(void *arg) {
    int delay_ms = (int)(uintptr_t)arg;
    vTaskDelay(pdMS_TO_TICKS(delay_ms));
    esp_restart();
}

static void schedule_reboot_after_config(int delay_ms) {
    if (delay_ms < 100) delay_ms = 100;
    xTaskCreate(reboot_after_config_task, "cfg_reboot", 2048, (void *)(uintptr_t)delay_ms, 3, NULL);
}

static void save_aes_from_console(const char *value) {
    uint8_t key16[16];
    if (!digitels_config_parse_aes_hex(value, key16)) {
        printf("ERR: AES must be 32 hex chars, example 102233445566778890ABBCCDDEEF1234\n");
        return;
    }

    if (!digitels_config_save_aes_hex(value)) {
        printf("ERR: NVS open failed\n");
        return;
    }

    printf("OK: AES saved. Rebooting in 1 second so the new key is active.\n");
    printf("INFO: update/reboot paired devices with the same AES key.\n");
    fflush(stdout);
    schedule_reboot_after_config(1000);
}

static void handle_set_command(char *args) {
    char *key = strtok(args, " ");
    char *value = strtok(NULL, "");

    if (key && !value) {
        char *eq = strchr(key, '=');
        if (eq) {
            *eq = '\0';
            value = eq + 1;
        }
    }

    if (!key || !value) {
        printf("ERR: use set <key> <value>\n");
        return;
    }

    value = skip_spaces(value);
    if (*value == '=') value = skip_spaces(value + 1);
    strip_wrapping_quotes(value);

    if (strcmp(key, "room_name") == 0 || strcmp(key, "room") == 0) {
        save_compat_room_name(value);
    } else if (strcmp(key, "ssid") == 0 || strcmp(key, "wifi_ssid") == 0) {
        save_string_key("ssid", value, s_cfg.wifi_ssid, sizeof(s_cfg.wifi_ssid));
        printf("INFO: reboot required for WiFi change\n");
    } else if (strcmp(key, "password") == 0 || strcmp(key, "wifi_password") == 0) {
        save_string_key("pass", value, s_cfg.wifi_password, sizeof(s_cfg.wifi_password));
        printf("INFO: reboot required for WiFi change\n");
    } else if (strcmp(key, "server_ip") == 0) {
        if (s_role != DIGITELS_DEVICE_GATEWAY) {
            printf("ERR: server_ip can only be changed on gateway firmware\n");
            return;
        }
        if (!is_valid_ipv4(value)) {
            printf("ERR: server_ip must be a valid IPv4 address\n");
            return;
        }

        nvs_handle_t h;
        if (!open_rw(&h)) {
            printf("ERR: NVS open failed\n");
            return;
        }
        esp_err_t err = nvs_set_str(h, "server_ip", value);
        if (err == ESP_OK) err = nvs_commit(h);
        nvs_close(h);
        if (err != ESP_OK) {
            printf("ERR: failed to save server_ip (%s)\n", esp_err_to_name(err));
            return;
        }
        strncpy(s_cfg.server_ip, value, sizeof(s_cfg.server_ip) - 1);
        s_cfg.server_ip[sizeof(s_cfg.server_ip) - 1] = '\0';
        printf("OK: server_ip saved: %s\n", s_cfg.server_ip);
        printf("INFO: type 'reboot' to connect to the new server\n");
    } else if (strcmp(key, "timezone") == 0 || strcmp(key, "tz") == 0) {
        save_string_key("tz", value, s_cfg.timezone, sizeof(s_cfg.timezone));
        printf("INFO: reboot required for timezone change\n");
    } else if (strcmp(key, "node_id") == 0) {
        int id = atoi(value);
        if (id < 0 || id > 255) {
            printf("ERR: node_id must be 0..255\n");
            return;
        }

        nvs_handle_t h;
        if (!open_rw(&h)) {
            printf("ERR: NVS open failed\n");
            return;
        }
        nvs_set_i32(h, "node_id", id);
        nvs_commit(h);
        nvs_close(h);
        s_cfg.node_id = id;
        printf("OK: saved. Reboot required for node_id change\n");
    } else if (strcmp(key, "gw_channel") == 0) {
        int ch = atoi(value);
        if (ch < 1 || ch > 13) {
            printf("ERR: gw_channel must be 1..13\n");
            return;
        }

        nvs_handle_t h;
        if (!open_rw(&h)) {
            printf("ERR: NVS open failed\n");
            return;
        }
        nvs_set_u8(h, "gw_ch", (uint8_t)ch);
        nvs_commit(h);
        nvs_close(h);
        s_cfg.gw_channel = (uint8_t)ch;
        printf("OK: saved. Reboot required for channel change\n");
    } else if (strcmp(key, "lcd_zone") == 0 || strcmp(key, "zone") == 0 || strcmp(key, "room_zone") == 0) {
        digitels_lcd_zone_t zone;
        if (strcmp(value, "master") == 0 || strcmp(value, "MASTER") == 0 ||
            strcmp(value, "m") == 0 || strcmp(value, "M") == 0 ||
            strcmp(value, "0") == 0) {
            zone = DIGITELS_LCD_ZONE_MASTER;
        } else if (strcmp(value, "guest") == 0 || strcmp(value, "GUEST") == 0 ||
                   strcmp(value, "g") == 0 || strcmp(value, "G") == 0 ||
                   strcmp(value, "1") == 0) {
            zone = DIGITELS_LCD_ZONE_GUEST;
        } else {
            printf("ERR: lcd_zone must be master or guest\n");
            return;
        }

        nvs_handle_t h;
        if (!open_rw(&h)) {
            printf("ERR: NVS open failed\n");
            return;
        }
        nvs_set_u8(h, "lcd_zone", (uint8_t)zone);
        nvs_commit(h);
        nvs_close(h);
        s_cfg.lcd_zone = zone;
        printf("OK: saved. Reboot required for lcd_zone change\n");
    } else if (strcmp(key, "aes") == 0 || strcmp(key, "aes_key") == 0) {
        save_aes_from_console(value);
    } else {
        printf("ERR: unknown key: %s\n", key);
    }
}

static void reset_config(void) {
    nvs_handle_t h;
    if (!open_rw(&h)) {
        printf("ERR: NVS open failed\n");
        return;
    }
    nvs_erase_all(h);
    nvs_commit(h);
    nvs_close(h);
    digitels_config_load(NULL, s_role);
    printf("OK: config reset to firmware defaults. Reboot recommended\n");
}

static void console_task(void *arg) {
    (void)arg;
    char line[160];

    printf("\nDigitels serial config ready. Type 'help'.\n> ");
    fflush(stdout);

    while (1) {
        if (!fgets(line, sizeof(line), stdin)) {
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }

        trim_newline(line);
        char *cmd = skip_spaces(line);
        if (*cmd == '\0') {
            printf("> ");
            fflush(stdout);
            continue;
        }

        if (strcmp(cmd, "help") == 0) {
            print_help();
        } else if (strcmp(cmd, "show") == 0) {
            print_config();
        } else if (strncmp(cmd, "set ", 4) == 0) {
            handle_set_command(cmd + 4);
        } else if (strncmp(cmd, "aes ", 4) == 0 || strncmp(cmd, "aes_key ", 8) == 0) {
            char *value = strchr(cmd, ' ');
            value = value ? skip_spaces(value) : NULL;
            strip_wrapping_quotes(value);
            save_aes_from_console(value);
        } else if (looks_like_aes_hex(cmd)) {
            save_aes_from_console(cmd);
        } else if (strcmp(cmd, "reset_config") == 0) {
            reset_config();
        } else if (strcmp(cmd, "reboot") == 0) {
            printf("Rebooting...\n");
            fflush(stdout);
            vTaskDelay(pdMS_TO_TICKS(200));
            esp_restart();
        } else {
            printf("ERR: unknown command. Type 'help'.\n");
        }

        printf("> ");
        fflush(stdout);
    }
}

void digitels_config_console_start(digitels_device_role_t role) {
    s_role = role;
    if (!s_loaded) digitels_config_load(NULL, role);
    xTaskCreate(console_task, "digitels_console", 4096, NULL, 2, NULL);
}
