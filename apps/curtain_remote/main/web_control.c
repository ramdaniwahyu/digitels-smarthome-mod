#include "web_control.h"

#include <stdint.h>
#include <string.h>

#include "curtain_rf.h"
#include "esp_check.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "sdkconfig.h"

static const char *TAG = "curtain_web";
static httpd_handle_t s_server;

static const char INDEX_HTML[] =
    "<!doctype html>"
    "<html lang='id'><head>"
    "<meta charset='utf-8'>"
    "<meta name='viewport' content='width=device-width,initial-scale=1'>"
    "<title>Digitels Curtain</title>"
    "<style>"
    ":root{color-scheme:dark;font-family:system-ui,-apple-system,sans-serif}"
    "*{box-sizing:border-box}"
    "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1220;color:#e5edf8}"
    ".card{width:min(92vw,430px);padding:30px;border:1px solid #26354c;border-radius:24px;background:#111c2e;box-shadow:0 24px 70px #0008}"
    "h1{margin:0 0 6px;font-size:27px}"
    ".sub{margin:0 0 26px;color:#9fb0c7}"
    ".controls{display:grid;gap:14px}"
    "button{min-height:68px;border:0;border-radius:16px;color:white;font-size:18px;font-weight:750;cursor:pointer;transition:.12s transform,.12s filter}"
    "button:active{transform:scale(.97)}button:disabled{filter:grayscale(.6);opacity:.6}"
    ".open{background:#16885d}.stop{background:#d18a14}.close{background:#c8434d}"
    "#status{min-height:24px;margin:22px 0 0;text-align:center;color:#a9bad0}"
    ".ok{color:#5de2a6!important}.bad{color:#ff7b83!important}"
    "</style></head><body>"
    "<main class='card'>"
    "<h1>Digitels Curtain</h1><p class='sub'>Remote RF 433 MHz</p>"
    "<div class='controls'>"
    "<button class='open' onclick=send('open','Membuka')>BUKA</button>"
    "<button class='stop' onclick=send('stop','Pause')>PAUSE</button>"
    "<button class='close' onclick=send('close','Menutup')>TUTUP</button>"
    "</div><p id='status'>Siap menerima perintah</p>"
    "</main><script>"
    "async function send(cmd,label){"
    "const s=document.getElementById('status'),b=document.querySelectorAll('button');"
    "b.forEach(x=>x.disabled=true);s.className='';s.textContent='Mengirim '+label+'...';"
    "try{const r=await fetch('/api/'+cmd,{method:'POST'});const j=await r.json();"
    "if(!r.ok||!j.ok)throw new Error(j.error||'gagal');"
    "s.className='ok';s.textContent='Perintah '+label+' terkirim';}"
    "catch(e){s.className='bad';s.textContent='Gagal mengirim perintah';}"
    "finally{b.forEach(x=>x.disabled=false)}}"
    "</script></body></html>";

static esp_err_t index_handler(httpd_req_t *req)
{
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, INDEX_HTML, HTTPD_RESP_USE_STRLEN);
}

static esp_err_t command_handler(httpd_req_t *req)
{
    const curtain_command_t command = (curtain_command_t)(intptr_t)req->user_ctx;
    const esp_err_t err = curtain_rf_send(command);

    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");

    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Perintah %s gagal: %s",
                 curtain_rf_command_name(command), esp_err_to_name(err));
        httpd_resp_set_status(req, "500 Internal Server Error");
        return httpd_resp_sendstr(req, "{\"ok\":false,\"error\":\"RF transmit failed\"}");
    }

    ESP_LOGI(TAG, "Perintah web diterima: %s", curtain_rf_command_name(command));
    return httpd_resp_sendstr(req, "{\"ok\":true}");
}

static esp_err_t start_access_point(void)
{
    ESP_RETURN_ON_ERROR(esp_netif_init(), TAG, "esp_netif_init gagal");
    ESP_RETURN_ON_ERROR(esp_event_loop_create_default(), TAG, "event loop gagal dibuat");

    esp_netif_t *ap = esp_netif_create_default_wifi_ap();
    ESP_RETURN_ON_FALSE(ap != NULL, ESP_FAIL, TAG, "Wi-Fi AP netif gagal dibuat");

    wifi_init_config_t init_config = WIFI_INIT_CONFIG_DEFAULT();
    ESP_RETURN_ON_ERROR(esp_wifi_init(&init_config), TAG, "esp_wifi_init gagal");
    ESP_RETURN_ON_ERROR(esp_wifi_set_storage(WIFI_STORAGE_RAM), TAG, "Wi-Fi storage gagal");

    wifi_config_t wifi_config = {
        .ap = {
            .channel = CONFIG_CURTAIN_WIFI_CHANNEL,
            .authmode = WIFI_AUTH_WPA2_PSK,
            .max_connection = 4,
            .pmf_cfg = {
                .required = false,
            },
        },
    };
    strlcpy((char *)wifi_config.ap.ssid, CONFIG_CURTAIN_WIFI_SSID,
            sizeof(wifi_config.ap.ssid));
    strlcpy((char *)wifi_config.ap.password, CONFIG_CURTAIN_WIFI_PASSWORD,
            sizeof(wifi_config.ap.password));
    wifi_config.ap.ssid_len = strlen(CONFIG_CURTAIN_WIFI_SSID);

    if (strlen(CONFIG_CURTAIN_WIFI_PASSWORD) == 0) {
        wifi_config.ap.authmode = WIFI_AUTH_OPEN;
    }

    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_AP), TAG, "Mode AP gagal");
    ESP_RETURN_ON_ERROR(esp_wifi_set_config(WIFI_IF_AP, &wifi_config), TAG, "Konfigurasi AP gagal");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "Wi-Fi AP gagal dimulai");

    ESP_LOGI(TAG, "Wi-Fi AP aktif: SSID='%s', channel=%d",
             CONFIG_CURTAIN_WIFI_SSID, CONFIG_CURTAIN_WIFI_CHANNEL);
    return ESP_OK;
}

esp_err_t web_control_start(void)
{
    ESP_RETURN_ON_ERROR(start_access_point(), TAG, "Access Point gagal dimulai");

    httpd_config_t server_config = HTTPD_DEFAULT_CONFIG();
    server_config.max_uri_handlers = 4;
    ESP_RETURN_ON_ERROR(httpd_start(&s_server, &server_config), TAG, "HTTP server gagal dimulai");

    const httpd_uri_t routes[] = {
        { .uri = "/",          .method = HTTP_GET,  .handler = index_handler },
        { .uri = "/api/open",  .method = HTTP_POST, .handler = command_handler,
          .user_ctx = (void *)(intptr_t)CURTAIN_COMMAND_OPEN },
        { .uri = "/api/stop",  .method = HTTP_POST, .handler = command_handler,
          .user_ctx = (void *)(intptr_t)CURTAIN_COMMAND_STOP },
        { .uri = "/api/close", .method = HTTP_POST, .handler = command_handler,
          .user_ctx = (void *)(intptr_t)CURTAIN_COMMAND_CLOSE },
    };

    for (size_t i = 0; i < sizeof(routes) / sizeof(routes[0]); ++i) {
        esp_err_t err = httpd_register_uri_handler(s_server, &routes[i]);
        if (err != ESP_OK) {
            httpd_stop(s_server);
            s_server = NULL;
            return err;
        }
    }

    ESP_LOGI(TAG, "Web controller aktif di http://192.168.4.1");
    return ESP_OK;
}
