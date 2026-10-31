#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "web_server.h"
#include "relay_logic.h"
#include "relay_gpio.h"
#include "wifi_manager.h"
#include "digitels_config.h"
#include "node_storage.h"

#include <string.h>
#include <stdio.h>
#include <stdlib.h>

static const char *TAG = "web_server";

// Versi firmware yang ditampilkan di web UI
#define RELAY_FW_VERSION "1.0.0"

// Halaman web di-embed ke binary
extern const uint8_t web_ui_html_start[] asm("_binary_web_ui_html_start");
extern const uint8_t web_ui_html_end[]   asm("_binary_web_ui_html_end");

#define REQ_BODY_MAX 1024
#define JSON_BUF_MAX 4096
#define ROUTES_JSON_MAX 768
#define LOG_JSON_MAX 1024
#define LOG_LINES_MAX 8

// ---------------------------------------------------------------------------
// Helper: response
// ---------------------------------------------------------------------------
static void delayed_reboot_task(void *arg);

static esp_err_t send_json(httpd_req_t *req, const char *json) {
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, json, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t send_ok(httpd_req_t *req, const char *msg) {
    char buf[256];
    snprintf(buf, sizeof(buf), "{\"ok\":true,\"msg\":\"%s\"}", msg ? msg : "ok");
    return send_json(req, buf);
}

static esp_err_t send_err(httpd_req_t *req, const char *msg) {
    char buf[256];
    snprintf(buf, sizeof(buf), "{\"ok\":false,\"msg\":\"%s\"}", msg ? msg : "error");
    return send_json(req, buf);
}

// ---------------------------------------------------------------------------
// Helper: baca body POST
// ---------------------------------------------------------------------------
static int read_body(httpd_req_t *req, char *out, size_t out_size) {
    size_t total = 0;
    size_t len = req->content_len;

    if (len >= out_size) len = out_size - 1;

    while (total < len) {
        int recv = httpd_req_recv(req, out + total, len - total);
        if (recv <= 0) {
            if (recv == HTTPD_SOCK_ERR_TIMEOUT) continue;
            break;
        }
        total += recv;
    }
    out[total] = '\0';
    return (int)total;
}

// ---------------------------------------------------------------------------
// Helper: parser JSON minimal (cJSON tidak dipakai agar firmware ringan)
// ---------------------------------------------------------------------------
// Mencari key lalu mengembalikan pointer ke nilai (string tanpa kutip atau angka)
static const char *json_find_value(const char *body, const char *key) {
    char pattern[64];
    snprintf(pattern, sizeof(pattern), "\"%s\"", key);

    const char *p = strstr(body, pattern);
    if (!p) return NULL;

    p += strlen(pattern);
    while (*p == ' ' || *p == ':' || *p == '\t' || *p == '\n' || *p == '\r') p++;
    if (*p == '\0') return NULL;
    return p;
}

static bool json_get_int(const char *body, const char *key, int *out) {
    const char *p = json_find_value(body, key);
    if (!p) return false;
    if (*p == '"') p++;
    char *end = NULL;
    long v = strtol(p, &end, 10);
    if (end == p) return false;
    if (out) *out = (int)v;
    return true;
}

static bool json_get_str(const char *body, const char *key, char *out, size_t out_size) {
    const char *p = json_find_value(body, key);
    if (!p || out_size == 0) return false;

    if (*p != '"') {
        // Nilai tanpa kutip (mis. SSID tanpa karakter khusus)
        size_t i = 0;
        while (p[i] && p[i] != ',' && p[i] != '}' && p[i] != ' ' && i < out_size - 1) {
            out[i] = p[i];
            i++;
        }
        out[i] = '\0';
        return i > 0;
    }

    p++; // lewati kutip pembuka
    size_t i = 0;
    while (*p && *p != '"' && i < out_size - 1) {
        if (*p == '\\' && *(p + 1)) {
            p++;
        }
        out[i++] = *p++;
    }
    out[i] = '\0';
    return true;
}

// ---------------------------------------------------------------------------
// API: status
// ---------------------------------------------------------------------------
static esp_err_t status_get_handler(httpd_req_t *req) {
    char json[JSON_BUF_MAX];
    char ip[16];
    char ssid[33];
    char ap_ssid[NODE_AP_SSID_MAX];
    uint8_t ap_ch = 0;

    wifi_manager_get_ip(ip, sizeof(ip));
    wifi_manager_get_ssid(ssid, sizeof(ssid));
    wifi_manager_get_ap_config(ap_ssid, sizeof(ap_ssid), NULL, 0, &ap_ch);

    const char *mode_name = "ap";
    if (wifi_manager_get_mode() == WIFI_MODE_STA_ONLY) mode_name = "sta";
    else if (wifi_manager_get_mode() == WIFI_MODE_AP_STA) mode_name = "apsta";

    char relay_json[128];
    int off = 0;
    for (int i = 0; i < RELAY_CHANNELS; i++) {
        off += snprintf(relay_json + off, sizeof(relay_json) - off, "%s%d",
                        i > 0 ? "," : "", relay_logic_get_channel(i));
    }

    node_rf_route_t routes[MAX_LOCAL_RF_ROUTES];
    int route_count = relay_logic_get_rf_routes(routes, MAX_LOCAL_RF_ROUTES);

    static char routes_json[ROUTES_JSON_MAX];
    int rlen = 0;
    routes_json[0] = '\0';
    for (int i = 0; i < route_count; i++) {
        int written = snprintf(routes_json + rlen, sizeof(routes_json) - rlen,
                               "%s{\"code\":%lu,\"ch\":%u}",
                               i > 0 ? "," : "",
                               (unsigned long)routes[i].code,
                               routes[i].channel);
        // Hentikan bila buffer penuh, jangan sampai JSON terpotong
        if (written < 0 || written >= (int)(sizeof(routes_json) - rlen)) break;
        rlen += written;
    }

    int pairing_ch = relay_logic_rf_pairing_channel();
    uint64_t uptime = (uint64_t)(esp_timer_get_time() / 1000000ULL);
    const digitels_runtime_config_t *cfg = digitels_config_current();

    // Log kejadian (dari yang terbaru ke terlama)
    static char log_lines[RELAY_LOG_MAX][RELAY_LOG_LINE_LEN];
    int log_count = relay_logic_get_log(log_lines, RELAY_LOG_MAX);
    if (log_count > LOG_LINES_MAX) log_count = LOG_LINES_MAX;
    static char log_json[LOG_JSON_MAX];
    int llen = 0;
    log_json[0] = '\0';
    for (int i = log_count - 1; i >= 0; i--) {
        int written = snprintf(log_json + llen, sizeof(log_json) - llen, "%s\"%s\"",
                               (llen > 0) ? "," : "", log_lines[i]);
        // Hentikan bila buffer penuh, jangan sampai JSON terpotong
        if (written < 0 || written >= (int)(sizeof(log_json) - llen)) break;
        llen += written;
    }

    snprintf(json, sizeof(json),
             "{"
             "\"relay\":[%s],"
             "\"wifi\":{\"connected\":%s,\"ssid\":\"%s\",\"ip\":\"%s\",\"rssi\":%d,\"ap\":%s,"
             "\"mode\":\"%s\",\"ap_ssid\":\"%s\",\"ap_ch\":%d,\"mode_label\":\"%s\"},"
             "\"rf\":{\"pairing\":%s,\"channel\":%d,\"count\":%d,\"routes\":[%s]},"
             "\"sys\":{\"uptime\":%llu,\"heap\":%u,\"node_id\":%d,\"fw\":\"%s\",\"ssid_saved\":\"%s\"},"
             "\"log\":[%s]"
             "}",
             relay_json,
             wifi_manager_is_connected() ? "true" : "false",
             ssid,
             ip,
             wifi_manager_get_rssi(),
             wifi_manager_is_ap_active() ? "true" : "false",
             mode_name,
             ap_ssid,
             ap_ch,
             wifi_manager_mode_name(),
             relay_logic_rf_pairing_active() ? "true" : "false",
             pairing_ch,
             route_count,
             routes_json,
             (unsigned long long)uptime,
             (unsigned)esp_get_free_heap_size(),
             digitels_config_get_node_id(1),
             RELAY_FW_VERSION,
             cfg->wifi_ssid,
             log_json);

    return send_json(req, json);
}

// ---------------------------------------------------------------------------
// API: kontrol relay
// ---------------------------------------------------------------------------
static esp_err_t relay_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    int ch = -1;
    int v = 1;
    if (!json_get_int(body, "ch", &ch) || ch < 0 || ch >= RELAY_CHANNELS) {
        return send_err(req, "channel tidak valid");
    }
    json_get_int(body, "v", &v);

    relay_logic_set_channel(ch, v > 0);
    return send_ok(req, "relay diperbarui");
}

static esp_err_t relay_all_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    int v = 0;
    json_get_int(body, "v", &v);

    relay_logic_set_all(v > 0);
    return send_ok(req, "semua relay diperbarui");
}

// ---------------------------------------------------------------------------
// API: pairing remote RF
// ---------------------------------------------------------------------------
static esp_err_t rf_pair_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    int ch = -1;
    if (!json_get_int(body, "ch", &ch) || ch < 0 || ch >= RELAY_CHANNELS) {
        return send_err(req, "channel tidak valid");
    }

    relay_logic_start_rf_pairing(ch);
    return send_ok(req, "pairing RF dimulai");
}

static esp_err_t rf_unpair_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    int ch = -1;
    if (!json_get_int(body, "ch", &ch) || ch < 0 || ch >= RELAY_CHANNELS) {
        return send_err(req, "channel tidak valid");
    }

    int removed = relay_logic_unpair_rf_channel(ch);
    return send_ok(req, removed ? "pairing dihapus" : "tidak ada pairing");
}

static esp_err_t rf_unpair_all_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    relay_logic_unpair_rf_all();
    return send_ok(req, "semua pairing RF dihapus");
}

// ---------------------------------------------------------------------------
// API: WiFi
// ---------------------------------------------------------------------------
static esp_err_t wifi_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    char ssid[33];
    char pass[65];
    if (!json_get_str(body, "ssid", ssid, sizeof(ssid))) {
        return send_err(req, "ssid wajib diisi");
    }
    if (!json_get_str(body, "password", pass, sizeof(pass))) {
        pass[0] = '\0';
    }

    if (ssid[0] == '\0') {
        return send_err(req, "ssid tidak boleh kosong");
    }

    if (!wifi_manager_reconnect(ssid, pass)) {
        return send_err(req, "gagal menyimpan atau menghubungkan WiFi");
    }
    return send_ok(req, "kredensial wifi disimpan");
}

// ---------------------------------------------------------------------------
// API: konfigurasi Access Point (ESP32 memancarkan WiFi)
// ---------------------------------------------------------------------------
static esp_err_t wifi_ap_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    char ssid[NODE_AP_SSID_MAX];
    char pass[NODE_AP_PASS_MAX];
    int channel = NODE_AP_CHANNEL_DEFAULT;

    if (!json_get_str(body, "ssid", ssid, sizeof(ssid)) || ssid[0] == '\0') {
        return send_err(req, "SSID AP wajib diisi");
    }
    if (!json_get_str(body, "password", pass, sizeof(pass))) {
        pass[0] = '\0';
    }
    json_get_int(body, "channel", &channel);

    if (strlen(pass) < 8) {
        return send_err(req, "password AP minimal 8 karakter");
    }

    if (!wifi_manager_save_ap_config(ssid, pass, channel)) {
        return send_err(req, "gagal menyimpan konfigurasi AP");
    }

    relay_logic_log("Konfigurasi AP disimpan, perangkat restart");
    xTaskCreate(delayed_reboot_task, "web_reboot", 2048, (void *)(uintptr_t)1500, 6, NULL);
    return send_ok(req, "konfigurasi AP disimpan, perangkat restart");
}

// ---------------------------------------------------------------------------
// API: mode jaringan (AP / router / keduanya)
// ---------------------------------------------------------------------------
static esp_err_t wifi_mode_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    char mode[16];
    if (!json_get_str(body, "mode", mode, sizeof(mode))) {
        return send_err(req, "mode wajib diisi");
    }

    wifi_net_mode_t target;
    if (strcmp(mode, "ap") == 0)          target = WIFI_MODE_AP_ONLY;
    else if (strcmp(mode, "sta") == 0)    target = WIFI_MODE_STA_ONLY;
    else if (strcmp(mode, "apsta") == 0)  target = WIFI_MODE_AP_STA;
    else return send_err(req, "mode tidak dikenal");

    if (!wifi_manager_set_mode(target)) {
        return send_err(req, "gagal menyimpan mode");
    }

    relay_logic_log("Mode jaringan diubah, perangkat restart");
    xTaskCreate(delayed_reboot_task, "web_reboot", 2048, (void *)(uintptr_t)1500, 6, NULL);
    return send_ok(req, "mode disimpan, perangkat restart");
}

// ---------------------------------------------------------------------------
// API: reboot / factory reset
// ---------------------------------------------------------------------------
static void delayed_reboot_task(void *arg) {
    uint32_t delay_ms = (uint32_t)(uintptr_t)arg;
    vTaskDelay(pdMS_TO_TICKS(delay_ms));
    esp_restart();
}

static esp_err_t reboot_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    xTaskCreate(delayed_reboot_task, "web_reboot", 2048, (void *)(uintptr_t)800, 6, NULL);
    return send_ok(req, "perangkat dinyalakan ulang");
}

static esp_err_t factory_reset_post_handler(httpd_req_t *req) {
    char body[REQ_BODY_MAX];
    read_body(req, body, sizeof(body));

    relay_logic_unpair_rf_all();
    node_storage_factory_reset();
    relay_logic_log("Factory reset dari web UI");

    xTaskCreate(delayed_reboot_task, "web_reset", 2048, (void *)(uintptr_t)1500, 6, NULL);
    return send_ok(req, "factory reset, perangkat dinyalakan ulang");
}

// ---------------------------------------------------------------------------
// Halaman web
// ---------------------------------------------------------------------------
static esp_err_t root_get_handler(httpd_req_t *req) {
    const size_t len = (size_t)(web_ui_html_end - web_ui_html_start);
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, (const char *)web_ui_html_start, len);
}

// ---------------------------------------------------------------------------
// Registrasi
// ---------------------------------------------------------------------------
void web_server_start(void) {
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.max_uri_handlers = 14;
    config.stack_size = 12288;
    config.lru_purge_enable = true;

    httpd_handle_t server = NULL;
    esp_err_t err = httpd_start(&server, &config);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "httpd_start gagal: %s", esp_err_to_name(err));
        return;
    }

    static const httpd_uri_t root = {
        .uri = "/",
        .method = HTTP_GET,
        .handler = root_get_handler,
    };
    httpd_register_uri_handler(server, &root);

    static const httpd_uri_t status = {
        .uri = "/api/status",
        .method = HTTP_GET,
        .handler = status_get_handler,
    };
    httpd_register_uri_handler(server, &status);

    static const httpd_uri_t relay = {
        .uri = "/api/relay",
        .method = HTTP_POST,
        .handler = relay_post_handler,
    };
    httpd_register_uri_handler(server, &relay);

    static const httpd_uri_t relay_all = {
        .uri = "/api/relay/all",
        .method = HTTP_POST,
        .handler = relay_all_post_handler,
    };
    httpd_register_uri_handler(server, &relay_all);

    static const httpd_uri_t rf_pair = {
        .uri = "/api/rf/pair",
        .method = HTTP_POST,
        .handler = rf_pair_post_handler,
    };
    httpd_register_uri_handler(server, &rf_pair);

    static const httpd_uri_t rf_unpair = {
        .uri = "/api/rf/unpair",
        .method = HTTP_POST,
        .handler = rf_unpair_post_handler,
    };
    httpd_register_uri_handler(server, &rf_unpair);

    static const httpd_uri_t rf_unpair_all = {
        .uri = "/api/rf/unpair/all",
        .method = HTTP_POST,
        .handler = rf_unpair_all_post_handler,
    };
    httpd_register_uri_handler(server, &rf_unpair_all);

    static const httpd_uri_t wifi = {
        .uri = "/api/wifi",
        .method = HTTP_POST,
        .handler = wifi_post_handler,
    };
    httpd_register_uri_handler(server, &wifi);

    static const httpd_uri_t wifi_ap = {
        .uri = "/api/wifi/ap",
        .method = HTTP_POST,
        .handler = wifi_ap_post_handler,
    };
    httpd_register_uri_handler(server, &wifi_ap);

    static const httpd_uri_t wifi_mode = {
        .uri = "/api/wifi/mode",
        .method = HTTP_POST,
        .handler = wifi_mode_post_handler,
    };
    httpd_register_uri_handler(server, &wifi_mode);

    static const httpd_uri_t reboot = {
        .uri = "/api/reboot",
        .method = HTTP_POST,
        .handler = reboot_post_handler,
    };
    httpd_register_uri_handler(server, &reboot);

    static const httpd_uri_t factory_reset = {
        .uri = "/api/factory/reset",
        .method = HTTP_POST,
        .handler = factory_reset_post_handler,
    };
    httpd_register_uri_handler(server, &factory_reset);

    ESP_LOGI(TAG, "Web server aktif di port 80");
}
