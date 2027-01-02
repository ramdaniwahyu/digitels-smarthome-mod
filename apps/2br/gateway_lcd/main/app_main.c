#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "crypto_port.h"
#include "digitels_config.h"
#include "digitels_ota.h"
#include "digitels_power.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_sntp.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "gateway_mqtt.h"
#include "gateway_protocol.h"
#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_sync.h"
#include "lamp_catalog.h"
#include "radio_link.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void lcd_logic_init(bool integrated_gateway);
void lcd_logic_post_log(const char *msg);
void lcd_logic_on_gateway_lamp_state(int lamp_id, int value);

static const char *TAG = "2br_gateway_lcd";

static uint8_t s_broadcast_mac[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
static uint8_t s_espnow_channel = DIGITELS_GW_WIFI_CHANNEL;
static TaskHandle_t s_wifi_event_task;

#define WIFI_WORK_CONNECTED BIT0
#define WIFI_WORK_GOT_IP    BIT1

static void notify_wifi_event_task(uint32_t events)
{
    if (s_wifi_event_task) {
        xTaskNotify(s_wifi_event_task, events, eSetBits);
    }
}

// Channel ESP-NOW tetap dan tidak pernah mengikuti router. Selama STA terhubung,
// radio dipaksa memakai channel router, jadi beda channel hanya bisa dilaporkan.
static void check_wifi_channel(void)
{
    uint8_t wifi_channel;
    wifi_second_chan_t second;
    if (esp_wifi_get_channel(&wifi_channel, &second) != ESP_OK) return;
    if (wifi_channel == s_espnow_channel) return;

    ESP_LOGW(TAG, "Channel WiFi=%u beda dengan channel ESP-NOW=%u; node tidak terjangkau. "
                  "Set router 2.4GHz ke channel %u",
             wifi_channel, s_espnow_channel, s_espnow_channel);
    char msg[32];
    snprintf(msg, sizeof(msg), "Set router ke CH %u", s_espnow_channel);
    lcd_logic_post_log(msg);
}

static void wifi_event_task(void *arg)
{
    (void)arg;

    while (1) {
        uint32_t events = 0;
        xTaskNotifyWait(0, UINT32_MAX, &events, portMAX_DELAY);

        if (events & (WIFI_WORK_CONNECTED | WIFI_WORK_GOT_IP)) {
            check_wifi_channel();
        }

        if (events & WIFI_WORK_GOT_IP) {
            gw_sync_send_time_to_lcds();
            vTaskDelay(pdMS_TO_TICKS(500));
            if (gw_sync_is_wifi_connected()) {
                gw_mqtt_start();
            }
        }
    }
}

static const char *reset_reason_name(esp_reset_reason_t reason)
{
    switch (reason) {
        case ESP_RST_POWERON: return "POWERON";
        case ESP_RST_EXT: return "EXT";
        case ESP_RST_SW: return "SW";
        case ESP_RST_PANIC: return "PANIC";
        case ESP_RST_INT_WDT: return "INT_WDT";
        case ESP_RST_TASK_WDT: return "TASK_WDT";
        case ESP_RST_WDT: return "WDT";
        case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
        case ESP_RST_BROWNOUT: return "BROWNOUT";
        case ESP_RST_SDIO: return "SDIO";
        default: return "UNKNOWN";
    }
}

static void hmi_log_bridge(const char *msg)
{
    if (msg && msg[0] != '\0') {
        ESP_LOGD("hmi", "%s", msg);
        lcd_logic_post_log(msg);
    }
}

static void gateway_radio_rx_handler(const uint8_t *mac, const char *json_str)
{
    gw_protocol_process_json(mac, json_str);
}

static void wifi_event_handler(void *arg, esp_event_base_t event_base,
                               int32_t event_id, void *event_data)
{
    (void)arg;

    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_CONNECTED) {
        notify_wifi_event_task(WIFI_WORK_CONNECTED);
    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        // During active OTA download, do NOT interfere with WiFi state
        // The OTA manager handles WiFi connection for the download
        if (digitels_ota_is_running() && !digitels_ota_is_download_complete()) {
            ESP_LOGW(TAG, "WiFi disconnected during OTA download - letting OTA handle it");
            // Don't mark WiFi as disconnected or schedule reconnect
            // The OTA process will handle this
        } else {
            // Normal behavior when not during OTA download
            gw_sync_set_wifi_connected(false);
            radio_link_set_wifi_connected(false);
            // Scan/connect WiFi bisa meninggalkan radio di channel lain
            radio_link_set_channel(s_espnow_channel);
            gw_protocol_on_wifi_disconnect();  // Clear pending commands immediately

            // Update LCD immediately about wifi status
            gw_sync_send_time_to_lcds();

            ESP_LOGW(TAG, "WiFi disconnected, scheduling reconnect...");
            // ESP-IDF WiFi stack handles auto-reconnect internally
            // No manual reconnect needed
        }

    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        // During active OTA download, let OTA handle WiFi state
        if (!digitels_ota_is_running() || digitels_ota_is_download_complete()) {
            gw_sync_set_wifi_connected(true);
            radio_link_set_wifi_connected(true);
            ip_event_got_ip_t *event = (ip_event_got_ip_t *)event_data;
            ESP_LOGI(TAG, "WiFi connected, IP " IPSTR, IP2STR(&event->ip_info.ip));
            notify_wifi_event_task(WIFI_WORK_GOT_IP);
        } else {
            ESP_LOGW(TAG, "WiFi got IP during OTA - letting OTA handle it");
        }
    }
}

static void gateway_capability_start(const digitels_runtime_config_t *cfg)
{
    gw_store_init();
    crypto_port_init(cfg->aes_key);

    gw_registry_init();
    gw_registry_load_from_store();
    gw_routes_init();
    gw_routes_load_from_store();
    gw_protocol_init();
    gw_protocol_set_hmi_log_callback(hmi_log_bridge);
    gw_protocol_set_lamp_state_callback(lcd_logic_on_gateway_lamp_state);
    gw_sync_init();
    gw_mqtt_init();

    s_espnow_channel = cfg->gw_channel;
    if (!radio_link_init(cfg->gw_channel, gateway_radio_rx_handler)) {
        ESP_LOGE(TAG, "radio init failed");
        return;
    }

    radio_link_add_peer(s_broadcast_mac);
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (n && n->active) radio_link_add_peer(n->mac);
    }

    if (xTaskCreate(wifi_event_task, "gw_wifi_event", 4096, NULL, 5,
                    &s_wifi_event_task) != pdPASS) {
        s_wifi_event_task = NULL;
        ESP_LOGE(TAG, "Failed to create WiFi event worker; MQTT/channel sync unavailable");
    }
    esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID,
                                        &wifi_event_handler, NULL, NULL);
    esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                        &wifi_event_handler, NULL, NULL);

    wifi_config_t wifi_config = {
        .sta = {
            .ssid = "",
            .password = "",
        },
    };
    strncpy((char *)wifi_config.sta.ssid, cfg->wifi_ssid, sizeof(wifi_config.sta.ssid) - 1);
    strncpy((char *)wifi_config.sta.password, cfg->wifi_password, sizeof(wifi_config.sta.password) - 1);
    esp_wifi_set_config(WIFI_IF_STA, &wifi_config);

    esp_sntp_setoperatingmode(SNTP_OPMODE_POLL);
    esp_sntp_setservername(0, DIGITELS_SNTP_SERVER);
    esp_sntp_init();
    setenv("TZ", cfg->timezone, 1);
    tzset();

    gw_protocol_start();
    if (gw_store_take_pair_on_boot()) {
        gw_protocol_set_pairing(true);
    }
    gw_sync_start();
    esp_wifi_connect();
}

void app_main(void)
{
    digitels_runtime_config_t cfg;

    digitels_power_watchdog_start();
    ESP_LOGD(TAG, "boot reset_reason=%s(%d)",
             reset_reason_name(esp_reset_reason()), esp_reset_reason());
    esp_ota_mark_app_valid_cancel_rollback();

#if CONFIG_DIGITELS_ROLE_LCD_GATEWAY
    digitels_config_load(&cfg, DIGITELS_DEVICE_GATEWAY);
    ESP_LOGD(TAG, "role=LCD_GATEWAY lamps=%d/%d",
             lamp_catalog_count(), lamp_catalog_capacity());
    gateway_capability_start(&cfg);
    lcd_logic_init(true);
    digitels_config_console_start(DIGITELS_DEVICE_GATEWAY);
#elif CONFIG_DIGITELS_ROLE_LCD_NODE
    digitels_config_load(&cfg, DIGITELS_DEVICE_LCD);
    ESP_LOGD(TAG, "role=LCD_NODE lamps=%d/%d",
             lamp_catalog_count(), lamp_catalog_capacity());
    crypto_port_init(cfg.aes_key);
    lcd_logic_init(false);
    digitels_config_console_start(DIGITELS_DEVICE_LCD);
#else
#error "Select a Digitels controller role"
#endif
}
