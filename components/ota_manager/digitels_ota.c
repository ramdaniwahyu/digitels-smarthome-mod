#include "digitels_ota.h"

#include <string.h>
#include <stdlib.h>

#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_err.h"
#include "esp_event.h"
#include "esp_https_ota.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"

#define OTA_WIFI_CONNECTED_BIT BIT0
#define OTA_WIFI_FAIL_BIT      BIT1
#define OTA_WIFI_WAIT_MS       20000
#define OTA_TASK_STACK         8192

static const char *TAG = "DIGITELS_OTA";

typedef struct {
    digitels_ota_context_t ctx;
    char url[256];
    char sha256[80];
    char version[32];
    char module[16];
    int reboot_ms;
} ota_job_t;

static digitels_ota_context_t s_ctx;
static bool s_ctx_ready = false;
static bool s_ota_running = false;
static EventGroupHandle_t s_wifi_event_group = NULL;
static int s_wifi_retry = 0;

const char *digitels_ota_role_name(digitels_device_role_t role) {
    switch (role) {
        case DIGITELS_DEVICE_GATEWAY: return "gateway";
        case DIGITELS_DEVICE_LCD: return "lcd";
        case DIGITELS_DEVICE_RELAY: return "relay";
        case DIGITELS_DEVICE_DIMMER: return "dimmer";
        default: return "unknown";
    }
}

void digitels_ota_init(const digitels_ota_context_t *ctx) {
    if (!ctx) return;
    s_ctx = *ctx;
    if (!s_ctx.role_name) s_ctx.role_name = digitels_ota_role_name(s_ctx.role);
    s_ctx_ready = true;
}

static void notify_status(const char *status, const char *message) {
    ESP_LOGI(TAG, "%s: %s", status ? status : "-", message ? message : "");
    if (s_ctx.status_cb) s_ctx.status_cb(status, message);
}

static const char *json_string(cJSON *root, const char *key) {
    cJSON *item = cJSON_GetObjectItem(root, key);
    return cJSON_IsString(item) ? item->valuestring : NULL;
}

static bool target_matches(cJSON *root) {
    const char *target = json_string(root, "target");
    const char *module = json_string(root, "module");

    if (module && strcmp(module, "all") != 0 && strcmp(module, s_ctx.role_name) != 0) {
        return false;
    }

    if (!target || strcmp(target, "all") == 0 || strcmp(target, s_ctx.role_name) == 0) {
        return true;
    }

    char exact[32];
    snprintf(exact, sizeof(exact), "%s:%d", s_ctx.role_name, s_ctx.node_id);
    return strcmp(target, exact) == 0;
}

static bool extract_firmware(cJSON *root, ota_job_t *job) {
    const char *direct_url = json_string(root, "url");
    if (direct_url && direct_url[0] != '\0') {
        const char *direct_sha = json_string(root, "sha256");
        const char *version = json_string(root, "version");
        strncpy(job->url, direct_url, sizeof(job->url) - 1);
        if (direct_sha) strncpy(job->sha256, direct_sha, sizeof(job->sha256) - 1);
        if (version) strncpy(job->version, version, sizeof(job->version) - 1);
        strncpy(job->module, s_ctx.role_name, sizeof(job->module) - 1);
        cJSON *jreboot = cJSON_GetObjectItem(root, "reboot_ms");
        job->reboot_ms = cJSON_IsNumber(jreboot) && jreboot->valueint >= 500 ? jreboot->valueint : 1200;
        return true;
    }

    cJSON *firmware = cJSON_GetObjectItem(root, "firmware");
    if (!cJSON_IsObject(firmware)) return false;

    cJSON *role_fw = cJSON_GetObjectItem(firmware, s_ctx.role_name);
    if (!cJSON_IsObject(role_fw)) return false;

    const char *url = json_string(role_fw, "url");
    if (!url || url[0] == '\0') return false;

    const char *sha = json_string(role_fw, "sha256");
    const char *version = json_string(root, "version");

    strncpy(job->url, url, sizeof(job->url) - 1);
    if (sha) strncpy(job->sha256, sha, sizeof(job->sha256) - 1);
    if (version) strncpy(job->version, version, sizeof(job->version) - 1);
    strncpy(job->module, s_ctx.role_name, sizeof(job->module) - 1);

    cJSON *jreboot = cJSON_GetObjectItem(root, "reboot_ms");
    job->reboot_ms = cJSON_IsNumber(jreboot) && jreboot->valueint >= 500 ? jreboot->valueint : 1200;
    return true;
}

static void wifi_event_handler(void *arg, esp_event_base_t event_base, int32_t event_id, void *event_data) {
    (void)arg;
    (void)event_data;

    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        if (s_wifi_retry < 5) {
            s_wifi_retry++;
            esp_wifi_connect();
        } else if (s_wifi_event_group) {
            xEventGroupSetBits(s_wifi_event_group, OTA_WIFI_FAIL_BIT);
        }
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        if (s_wifi_event_group) xEventGroupSetBits(s_wifi_event_group, OTA_WIFI_CONNECTED_BIT);
    }
}

static bool ensure_wifi_connected(void) {
    wifi_ap_record_t ap_info;
    if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
        return true;
    }

    const digitels_runtime_config_t *cfg = digitels_config_current();
    if (!cfg || cfg->wifi_ssid[0] == '\0') {
        notify_status("failed", "WiFi SSID OTA kosong");
        return false;
    }

    if (!s_wifi_event_group) s_wifi_event_group = xEventGroupCreate();
    if (!s_wifi_event_group) return false;
    xEventGroupClearBits(s_wifi_event_group, OTA_WIFI_CONNECTED_BIT | OTA_WIFI_FAIL_BIT);
    s_wifi_retry = 0;

    esp_err_t err = esp_netif_init();
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) return false;
    err = esp_event_loop_create_default();
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) return false;

    wifi_mode_t mode;
    if (esp_wifi_get_mode(&mode) != ESP_OK) {
        esp_netif_create_default_wifi_sta();
        wifi_init_config_t wifi_cfg = WIFI_INIT_CONFIG_DEFAULT();
        ESP_ERROR_CHECK(esp_wifi_init(&wifi_cfg));
        ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
        ESP_ERROR_CHECK(esp_wifi_start());
    }

    esp_event_handler_instance_t wifi_any = NULL;
    esp_event_handler_instance_t got_ip = NULL;
    esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event_handler, NULL, &wifi_any);
    esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event_handler, NULL, &got_ip);

    wifi_config_t wifi_config = {0};
    strncpy((char *)wifi_config.sta.ssid, cfg->wifi_ssid, sizeof(wifi_config.sta.ssid) - 1);
    strncpy((char *)wifi_config.sta.password, cfg->wifi_password, sizeof(wifi_config.sta.password) - 1);
    esp_wifi_set_config(WIFI_IF_STA, &wifi_config);
    esp_wifi_connect();

    EventBits_t bits = xEventGroupWaitBits(
        s_wifi_event_group,
        OTA_WIFI_CONNECTED_BIT | OTA_WIFI_FAIL_BIT,
        pdFALSE,
        pdFALSE,
        pdMS_TO_TICKS(OTA_WIFI_WAIT_MS)
    );

    if (wifi_any) esp_event_handler_instance_unregister(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_any);
    if (got_ip) esp_event_handler_instance_unregister(IP_EVENT, IP_EVENT_STA_GOT_IP, got_ip);

    if (bits & OTA_WIFI_CONNECTED_BIT) return true;
    notify_status("failed", "WiFi OTA gagal connect");
    return false;
}

bool digitels_ota_ensure_wifi(void) {
    return ensure_wifi_connected();
}

bool digitels_ota_is_wifi_configured(void) {
    const digitels_runtime_config_t *cfg = digitels_config_current();
    return cfg && cfg->wifi_ssid[0] != '\0';
}

static void ota_task(void *arg) {
    ota_job_t *job = (ota_job_t *)arg;
    notify_status("started", job->url);

    if (!ensure_wifi_connected()) {
        s_ota_running = false;
        free(job);
        vTaskDelete(NULL);
        return;
    }

    esp_http_client_config_t http_config = {
        .url = job->url,
        .timeout_ms = 20000,
        .keep_alive_enable = true,
        .crt_bundle_attach = esp_crt_bundle_attach,
    };

    esp_https_ota_config_t ota_config = {
        .http_config = &http_config,
    };

    esp_err_t err = esp_https_ota(&ota_config);
    if (err != ESP_OK) {
        char msg[96];
        snprintf(msg, sizeof(msg), "OTA gagal err=%s", esp_err_to_name(err));
        notify_status("failed", msg);
        s_ota_running = false;
        free(job);
        vTaskDelete(NULL);
        return;
    }

    const esp_app_desc_t *app = esp_app_get_description();
    char msg[128];
    snprintf(msg, sizeof(msg), "OTA sukses %s -> %s", app ? app->version : "-", job->version[0] ? job->version : "new");
    notify_status("rebooting", msg);

    int reboot_ms = job->reboot_ms;
    free(job);
    vTaskDelay(pdMS_TO_TICKS(reboot_ms));
    esp_restart();
}

bool digitels_ota_start_from_json(cJSON *root) {
    if (!s_ctx_ready || !root) return false;
    if (s_ota_running) {
        notify_status("busy", "OTA masih berjalan");
        return false;
    }
    if (!target_matches(root)) return false;

    ota_job_t *job = calloc(1, sizeof(*job));
    if (!job) return false;
    if (!extract_firmware(root, job)) {
        free(job);
        notify_status("skipped", "URL firmware role kosong");
        return false;
    }

    job->ctx = s_ctx;
    s_ota_running = true;
    if (xTaskCreate(ota_task, "digitels_ota", OTA_TASK_STACK, job, 5, NULL) != pdPASS) {
        s_ota_running = false;
        free(job);
        notify_status("failed", "Task OTA gagal dibuat");
        return false;
    }
    return true;
}
