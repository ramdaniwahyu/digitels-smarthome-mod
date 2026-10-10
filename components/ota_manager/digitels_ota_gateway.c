/**
 * @file digitels_ota_gateway.c
 * @brief Gateway OTA implementation
 *
 * Gateway berbeda dengan LCD Pure:
 * - Menggunakan MQTT untuk status reporting
 * - Sudah punya TCP/IP stack aktif (WiFi connected)
 * - esp_http_client untuk download (HTTP)
 * - esp_ota_ops untuk flash firmware
 * - ESP-NOW channel preservation via radio_link
 */

#include "digitels_ota.h"

#include <string.h>
#include <stdlib.h>

#include "cJSON.h"
#include "esp_err.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include "radio_link.h"

static const char *TAG = "OTA_GW";

#define OTA_TASK_STACK    16384
#define OTA_DOWNLOAD_BUFFER 4096

// =============================================================================
// Internal State
// =============================================================================

static bool s_ota_running = false;
static bool s_ota_download_complete = false;
static bool s_ctx_ready = false;

static digitels_ota_context_t s_ctx = {0};
static uint8_t s_saved_espnow_channel = 0;

// =============================================================================
// Forward Declarations
// =============================================================================

static void ota_task(void *arg);
static void notify_status(const char *status, const char *message);

// =============================================================================
// Status Callback (via MQTT)
// =============================================================================

static void notify_status(const char *status, const char *message) {
    if (s_ctx.status_cb) {
        s_ctx.status_cb(status, message);
    }
}

// =============================================================================
// Gateway-specific JSON Start
// =============================================================================

static bool start_gateway_ota(const char *target, const char *url,
                              const char *version, int reboot_ms) {
    ESP_LOGW(TAG, "OTA: start_gateway_ota called");
    ESP_LOGW(TAG, "OTA:   target=%s url=%s version=%s reboot_ms=%d",
             target ? target : "NULL", url ? url : "NULL",
             version ? version : "NULL", reboot_ms);

    // Check if this targets a specific role
    if (target && strcmp(target, "gateway") != 0 && strcmp(target, "all") != 0) {
        ESP_LOGW(TAG, "OTA: Not for gateway (target=%s)", target);
        return false;
    }

    if (!url || url[0] == '\0') {
        ESP_LOGW(TAG, "OTA: No URL provided");
        return false;
    }

    ESP_LOGW(TAG, "OTA: Gateway self-update");
    ESP_LOGW(TAG, "OTA:   URL: %s", url);
    if (version && version[0]) {
        ESP_LOGW(TAG, "OTA:   Version: %s", version);
    }
    ESP_LOGW(TAG, "OTA:   Reboot in: %d ms", reboot_ms);

    // Save ESP-NOW channel
    s_saved_espnow_channel = radio_link_current_channel();
    ESP_LOGW(TAG, "OTA: Preserving ESP-NOW channel=%d", s_saved_espnow_channel);

    // Create job args
    typedef struct {
        char url[384];
        char version[32];
        int reboot_ms;
    } gw_ota_job_t;

    gw_ota_job_t *job = calloc(1, sizeof(*job));
    if (!job) {
        ESP_LOGE(TAG, "OTA: job alloc failed");
        return false;
    }

    strncpy(job->url, url, sizeof(job->url) - 1);
    if (version) strncpy(job->version, version, sizeof(job->version) - 1);
    job->reboot_ms = reboot_ms > 500 ? reboot_ms : 2000;

    s_ota_running = true;
    xTaskCreate(ota_task, "ota_gw", OTA_TASK_STACK, job, 5, NULL);

    return true;
}

// =============================================================================
// HTTP Event Handler
// =============================================================================

static esp_err_t http_event_handler(esp_http_client_event_t *evt) {
    switch (evt->event_id) {
        case HTTP_EVENT_ERROR:
            ESP_LOGW(TAG, "HTTP_EVENT_ERROR");
            break;
        case HTTP_EVENT_ON_CONNECTED:
            ESP_LOGW(TAG, "HTTP_EVENT_ON_CONNECTED");
            break;
        case HTTP_EVENT_HEADER_SENT:
            ESP_LOGW(TAG, "HTTP_EVENT_HEADER_SENT");
            break;
        case HTTP_EVENT_ON_HEADER:
            ESP_LOGD(TAG, "HTTP_EVENT_ON_HEADER, key=%s, value=%s", evt->header_key, evt->header_value);
            break;
        case HTTP_EVENT_ON_DATA:
            ESP_LOGD(TAG, "HTTP_EVENT_ON_DATA, len=%d", evt->data_len);
            break;
        case HTTP_EVENT_ON_FINISH:
            ESP_LOGW(TAG, "HTTP_EVENT_ON_FINISH");
            break;
        case HTTP_EVENT_DISCONNECTED:
            ESP_LOGW(TAG, "HTTP_EVENT_DISCONNECTED");
            break;
        default:
            break;
    }
    return ESP_OK;
}

// =============================================================================
// Gateway OTA Task - Using esp_http_client + esp_ota_ops
// =============================================================================

static void ota_task(void *arg) {
    typedef struct {
        char url[384];
        char version[32];
        int reboot_ms;
    } gw_ota_job_t;

    gw_ota_job_t *job = (gw_ota_job_t *)arg;
    s_ota_download_complete = false;

    ESP_LOGW(TAG, "OTA: Starting Gateway self-update...");
    ESP_LOGW(TAG, "OTA: URL: %s", job->url);

    notify_status("downloading", "Download dimulai...");

    // Configure HTTP client for firmware download
    // Using HTTP only (not HTTPS) to avoid TLS issues
    esp_http_client_config_t http_config = {
        .url = job->url,
        .timeout_ms = 180000,
        .event_handler = http_event_handler,
        .keep_alive_enable = false,
    };

    esp_http_client_handle_t client = esp_http_client_init(&http_config);
    if (!client) {
        ESP_LOGE(TAG, "OTA: Failed to init HTTP client");
        notify_status("failed", "OTA init gagal");
        goto ota_end;
    }

    esp_err_t err = esp_http_client_open(client, 0);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "OTA: Failed to open HTTP connection: %s", esp_err_to_name(err));
        notify_status("failed", "Koneksi HTTP gagal");
        esp_http_client_cleanup(client);
        goto ota_end;
    }

    // Get content length
    int content_length = esp_http_client_fetch_headers(client);
    if (content_length <= 0) {
        content_length = 10 * 1024 * 1024; // Default 10MB if no content-length
    }
    ESP_LOGW(TAG, "OTA: Content-Length: %d bytes", content_length);

    // Get OTA partition
    const esp_partition_t *update_partition = esp_ota_get_next_update_partition(NULL);
    if (!update_partition) {
        ESP_LOGE(TAG, "OTA: Failed to get OTA partition");
        notify_status("failed", "Partisi OTA tidak ditemukan");
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        goto ota_end;
    }

    ESP_LOGW(TAG, "OTA: Writing to partition subtype %d at offset 0x%x",
             update_partition->subtype, update_partition->address);

    // Begin OTA - get handle
    esp_ota_handle_t update_handle;
    err = esp_ota_begin(update_partition, OTA_SIZE_UNKNOWN, &update_handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "OTA: esp_ota_begin failed: %s", esp_err_to_name(err));
        notify_status("failed", "OTA begin gagal");
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        goto ota_end;
    }

    notify_status("downloading", "Download firmware...");

    // Download firmware in chunks
    uint8_t *buffer = malloc(OTA_DOWNLOAD_BUFFER);
    if (!buffer) {
        ESP_LOGE(TAG, "OTA: Failed to allocate buffer");
        notify_status("failed", "Memori tidak cukup");
        esp_ota_abort(update_handle);
        esp_http_client_close(client);
        esp_http_client_cleanup(client);
        goto ota_end;
    }

    int total_read = 0;
    int last_percent = 0;

    while (1) {
        int data_read = esp_http_client_read(client, (char *)buffer, OTA_DOWNLOAD_BUFFER);
        if (data_read < 0) {
            ESP_LOGE(TAG, "OTA: HTTP read error: %d", data_read);
            notify_status("failed", "Download firmware gagal");
            free(buffer);
            esp_ota_abort(update_handle);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            goto ota_end;
        } else if (data_read == 0) {
            ESP_LOGW(TAG, "OTA: Download complete, total=%d bytes", total_read);
            break;
        }

        err = esp_ota_write(update_handle, buffer, data_read);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "OTA: esp_ota_write failed: %s", esp_err_to_name(err));
            notify_status("failed", "Flash firmware gagal");
            free(buffer);
            esp_ota_abort(update_handle);
            esp_http_client_close(client);
            esp_http_client_cleanup(client);
            goto ota_end;
        }

        total_read += data_read;

        // Report progress every 10%
        if (content_length > 0) {
            int percent = (total_read * 100) / content_length;
            if (percent >= last_percent + 10) {
                last_percent = percent;
                ESP_LOGW(TAG, "OTA: Progress %d%% (%d/%d bytes)", percent, total_read, content_length);
                char msg[64];
                snprintf(msg, sizeof(msg), "Download %d%%", percent);
                notify_status("downloading", msg);
            }
        }
    }

    free(buffer);
    esp_http_client_close(client);
    esp_http_client_cleanup(client);

    // Complete OTA
    ESP_LOGW(TAG, "OTA: Flashing firmware...");
    notify_status("downloading", "Flash firmware...");

    err = esp_ota_end(update_handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "OTA: esp_ota_end failed: %s", esp_err_to_name(err));
        notify_status("failed", "Flash firmware gagal");
        goto ota_end;
    }

    err = esp_ota_set_boot_partition(update_partition);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "OTA: esp_ota_set_boot_partition failed: %s", esp_err_to_name(err));
        notify_status("failed", "Set boot partition gagal");
        goto ota_end;
    }

    ESP_LOGW(TAG, "OTA: SUCCESS! Reboot in %d ms...", job->reboot_ms);
    notify_status("downloaded", "Firmware berhasil di-flash 100%");

    s_ota_download_complete = true;

    vTaskDelay(pdMS_TO_TICKS(job->reboot_ms));
    esp_restart();

ota_end:
    // Restore ESP-NOW
    if (s_saved_espnow_channel > 0) {
        radio_link_restart(s_saved_espnow_channel);
        s_saved_espnow_channel = 0;
    }

    s_ota_running = false;
    free(job);
    vTaskDelete(NULL);
}

// =============================================================================
// Public API
// =============================================================================

void digitels_ota_gateway_init(const digitels_ota_context_t *ctx) {
    if (!ctx) {
        ESP_LOGE(TAG, "OTA: NULL context!");
        return;
    }

    // Guard against double init - only allow first initialization
    if (s_ctx_ready) {
        ESP_LOGW(TAG, "OTA: Already initialized (role=%s node=%d), ignoring re-init (role=%s node=%d)",
                 s_ctx.role_name ? s_ctx.role_name : "?",
                 s_ctx.node_id,
                 ctx->role_name ? ctx->role_name : "?",
                 ctx->node_id);
        return;
    }

    s_ctx = *ctx;
    s_ctx_ready = true;
    s_ota_running = false;

    ESP_LOGW(TAG, "OTA: Gateway OTA initialized - role=%s node=%d",
             ctx->role_name ? ctx->role_name : "?",
             ctx->node_id);
}

bool digitels_ota_start_from_json(cJSON *root) {
    ESP_LOGW(TAG, "OTA: digitels_ota_start_from_json called");
    ESP_LOGW(TAG, "OTA: s_ctx_ready=%d s_ota_running=%d", s_ctx_ready, s_ota_running);
    ESP_LOGW(TAG, "OTA: s_ctx.role=%d role_name=%s", s_ctx.role, s_ctx.role_name ? s_ctx.role_name : "NULL");

    if (!s_ctx_ready || !root) {
        ESP_LOGW(TAG, "OTA: start failed - not ready or NULL root (ready=%d root=%p)", s_ctx_ready, root);
        return false;
    }

    if (s_ota_running) {
        ESP_LOGW(TAG, "OTA: rejected - another OTA in progress");
        return false;
    }

    // Check target
    const char *target = NULL;
    cJSON *jtarget = cJSON_GetObjectItem(root, "target");
    if (cJSON_IsString(jtarget)) {
        target = jtarget->valuestring;
    }
    ESP_LOGW(TAG, "OTA: target=%s", target ? target : "NULL");

    // Get URL
    const char *url = NULL;
    cJSON *jurl = cJSON_GetObjectItem(root, "url");
    if (cJSON_IsString(jurl) && jurl->valuestring[0] != '\0') {
        url = jurl->valuestring;
    }
    ESP_LOGW(TAG, "OTA: url=%s", url ? url : "NULL");

    // Get version
    const char *version = NULL;
    cJSON *jversion = cJSON_GetObjectItem(root, "version");
    if (cJSON_IsString(jversion)) {
        version = jversion->valuestring;
    }
    ESP_LOGW(TAG, "OTA: version=%s", version ? version : "NULL");

    // Get reboot_ms
    int reboot_ms = 2000;
    cJSON *jreboot = cJSON_GetObjectItem(root, "reboot_ms");
    if (cJSON_IsNumber(jreboot) && jreboot->valueint >= 500) {
        reboot_ms = jreboot->valueint;
    }
    ESP_LOGW(TAG, "OTA: reboot_ms=%d", reboot_ms);

    // Check if this is a gateway update
    bool is_gateway_target = (!target || strcmp(target, "all") == 0 ||
                               strcmp(target, "gateway") == 0 ||
                               (s_ctx.role_name && strcmp(target, s_ctx.role_name) == 0));
    ESP_LOGW(TAG, "OTA: is_gateway_target=%d url_present=%d", is_gateway_target, url != NULL);

    if (is_gateway_target && url) {
        ESP_LOGW(TAG, "OTA: Starting gateway self-update...");
        return start_gateway_ota(target, url, version, reboot_ms);
    }

    // Check for downstream device updates (LCD, relay, dimmer)
    // These are forwarded via ESP-NOW
    const char *role_name = digitels_ota_role_name(s_ctx.role);

    if (role_name && target && strcmp(target, role_name) == 0 && url) {
        ESP_LOGI(TAG, "OTA: Forwarding to %s via ESP-NOW", target);

        // TODO: Implement ESP-NOW forwarding for downstream devices
        // For now, just log
        notify_status("forwarding", "Forwarding OTA ke device...");

        return true;
    }

    ESP_LOGW(TAG, "OTA: No matching target - target=%s role=%s",
             target ? target : "NULL", s_ctx.role_name);
    return false;
}

bool digitels_ota_is_running(void) {
    return s_ota_running;
}

bool digitels_ota_is_download_complete(void) {
    return s_ota_download_complete;
}

bool digitels_ota_is_wifi_configured(void) {
    const digitels_runtime_config_t *cfg = digitels_config_current();
    return cfg && cfg->wifi_ssid[0] != '\0';
}

void digitels_ota_restore_espnow_channel(void) {
    if (s_saved_espnow_channel > 0) {
        radio_link_restart(s_saved_espnow_channel);
        s_saved_espnow_channel = 0;
    }
}

// For gateway, WiFi/TCP-IP is always ready
bool digitels_ota_is_wifi_ready(void) {
    return true;
}
