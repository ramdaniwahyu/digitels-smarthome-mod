#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <time.h>

#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_protocol.h"
#include "gateway_mqtt.h"
#include "gateway_nextion.h"
#include "gateway_sync.h"
#include "digitels_config.h"
#include "digitels_power.h"
#include "radio_link.h"
#include "crypto_port.h"
#include "esp_wifi.h"
#include "esp_sntp.h"
#include "esp_event.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define PAIRING_BUTTON_GPIO     GPIO_NUM_0
#define PAIRING_BUTTON_HOLD_MS  2000
#define PAIRING_BUTTON_STACK    6144

static uint8_t s_broadcast_mac[6] = {0xff,0xff,0xff,0xff,0xff,0xff};
static uint8_t s_current_gw_channel = DIGITELS_GW_WIFI_CHANNEL;
static digitels_runtime_config_t s_runtime_cfg;

static const char *reset_reason_name(esp_reset_reason_t reason) {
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

static void button_task(void *arg) {
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << PAIRING_BUTTON_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);

    uint32_t press_start_time = 0;
    bool action_triggered = false;

    printf("[GW] Button task started, monitoring GPIO%d for pairing\n", PAIRING_BUTTON_GPIO);

    while (1) {
        if (gpio_get_level(PAIRING_BUTTON_GPIO) == 0) { // Tombol ditekan (active low)
            if (press_start_time == 0) {
                press_start_time = xTaskGetTickCount() * portTICK_PERIOD_MS;
                action_triggered = false;
            } else {
                uint32_t hold_duration = (xTaskGetTickCount() * portTICK_PERIOD_MS) - press_start_time;
                if (hold_duration >= PAIRING_BUTTON_HOLD_MS && !action_triggered) {
                    printf("[GW] Tombol pairing ditekan lama, mengaktifkan mode pairing...\n");
                    gateway_nextion_log("GPIO0: pairing dibuka");
                    action_triggered = true;
                    gw_protocol_request_pairing(true);
                }
            }
        } else {
            press_start_time = 0;
        }
        vTaskDelay(pdMS_TO_TICKS(50));
    }
}

static void gateway_radio_rx_handler(const uint8_t *mac, const char *json_str) {
    printf("[RADIO RX] Data dari %02X:%02X:%02X:%02X:%02X:%02X -> %s\n",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], json_str);
    gw_protocol_process_json(mac, json_str);
}

static void wifi_event_handler(void* arg, esp_event_base_t event_base, int32_t event_id, void* event_data) {
    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_CONNECTED) {
        uint8_t primary;
        wifi_second_chan_t second;
        if (esp_wifi_get_channel(&primary, &second) == ESP_OK) {
            printf("[GW] WiFi Terhubung. Channel router: %d\n", primary);
            
            if (primary != s_current_gw_channel) {
                printf("[GW] Menyesuaikan channel ESP-NOW ke %d\n", primary);
                gateway_nextion_log("WiFi ch berubah, radio restart");
                s_current_gw_channel = primary;
                if (radio_link_restart(primary)) {
                    // Pendaftaran ulang peer karena esp_now_deinit menghapus list peer
                    radio_link_add_peer(s_broadcast_mac);
                    gw_registry_lock();
                    for (int i = 0; i < gw_node_count(); i++) {
                        node_entry_t *n = gw_node_at(i);
                        if (n && n->active) radio_link_add_peer(n->mac);
                    }
                    gw_registry_unlock();
                }
            }
            char msg[48];
            snprintf(msg, sizeof(msg), "WiFi connected ch %d", primary);
            gateway_nextion_log(msg);
        }
    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        gw_sync_set_wifi_connected(false);
        gw_sync_send_time_to_lcds();
        printf("[GW] WiFi Terputus dari router. Mencoba Reconnecting...\n");
        gateway_nextion_log("WiFi putus, reconnect");
        esp_wifi_connect();
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        gw_sync_set_wifi_connected(true);
        ip_event_got_ip_t* event = (ip_event_got_ip_t*) event_data;
        printf("[GW] Mendapatkan IP Address: " IPSTR "\n", IP2STR(&event->ip_info.ip));
        char msg[64];
        snprintf(msg, sizeof(msg), "IP " IPSTR, IP2STR(&event->ip_info.ip));
        gateway_nextion_log(msg);
        gw_sync_send_time_to_lcds();
        // Mulai MQTT setelah dapat IP untuk menghindari error DNS
        gw_mqtt_start();
    }
}

void app_main(void) {
    digitels_power_watchdog_start();

    esp_reset_reason_t reason = esp_reset_reason();
    printf("[GW] boot reset_reason=%s(%d)\n", reset_reason_name(reason), reason);
    esp_ota_mark_app_valid_cancel_rollback();

    gw_store_init();
    digitels_config_load(&s_runtime_cfg, DIGITELS_DEVICE_GATEWAY);
    s_current_gw_channel = s_runtime_cfg.gw_channel;
    crypto_port_init(s_runtime_cfg.aes_key);

    gw_registry_init();
    gw_registry_load_from_store();
    gw_routes_init();
    gw_routes_load_from_store();
    gw_protocol_init();
    gw_sync_init();

    if (!radio_link_init(s_runtime_cfg.gw_channel, gateway_radio_rx_handler)) {
        printf("[GW] radio init gagal\n");
        return;
    }

    radio_link_add_peer(s_broadcast_mac);
    
    gw_registry_lock();
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (n && n->active) radio_link_add_peer(n->mac);
    }
    gw_registry_unlock();

    // Hubungkan ke router WiFi untuk akses MQTT dan SNTP
    wifi_config_t wifi_config = {
        .sta = {
            .ssid = "",
            .password = "",
        },
    };
    strncpy((char *)wifi_config.sta.ssid, s_runtime_cfg.wifi_ssid, sizeof(wifi_config.sta.ssid));
    strncpy((char *)wifi_config.sta.password, s_runtime_cfg.wifi_password, sizeof(wifi_config.sta.password));
    wifi_config.sta.ssid[sizeof(wifi_config.sta.ssid) - 1] = '\0';
    wifi_config.sta.password[sizeof(wifi_config.sta.password) - 1] = '\0';

    // Daftarkan event handler sebelum connect
    esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, &wifi_event_handler, NULL, NULL);
    esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &wifi_event_handler, NULL, NULL);

    esp_wifi_set_config(WIFI_IF_STA, &wifi_config);
    esp_wifi_connect();

    // Konfigurasi SNTP agar waktu untuk pengiriman ke LCD selalu akurat
    esp_sntp_setoperatingmode(SNTP_OPMODE_POLL);
    esp_sntp_setservername(0, DIGITELS_SNTP_SERVER);
    esp_sntp_init();
    setenv("TZ", s_runtime_cfg.timezone, 1);
    tzset();

    gw_protocol_start();
    if (gw_store_take_pair_on_boot()) {
        printf("[GW] Auto pairing aktif setelah rotasi AES\n");
        gw_protocol_set_pairing(true);
    }
    gw_mqtt_init();
    gw_sync_start();
    gateway_nextion_start();
    digitels_config_console_start(DIGITELS_DEVICE_GATEWAY);

    xTaskCreate(button_task, "gw_button_task", PAIRING_BUTTON_STACK, NULL, 5, NULL);

    gw_print_registry();

    printf("[GW] gateway siap\n");
}
