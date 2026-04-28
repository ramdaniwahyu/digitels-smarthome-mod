#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <time.h>

#include "gateway_registry.h"
#include "gateway_routes.h"
#include "gateway_store.h"
#include "gateway_protocol.h"
#include "gateway_mqtt.h"
#include "gateway_rf.h"
#include "gateway_sync.h"
#include "radio_link.h"
#include "crypto_port.h"
#include "esp_wifi.h"
#include "esp_sntp.h"
#include "esp_event.h"

#define GW_WIFI_CHANNEL 1

static uint8_t s_broadcast_mac[6] = {0xff,0xff,0xff,0xff,0xff,0xff};
static uint8_t s_current_gw_channel = GW_WIFI_CHANNEL;

static const uint8_t s_aes_key[16] = {
    0x10, 0x22, 0x33, 0x44,
    0x55, 0x66, 0x77, 0x88,
    0x90, 0xAB, 0xBC, 0xCD,
    0xDE, 0xEF, 0x12, 0x34
};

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
                s_current_gw_channel = primary;
                if (radio_link_restart(primary)) {
                    // Pendaftaran ulang peer karena esp_now_deinit menghapus list peer
                    radio_link_add_peer(s_broadcast_mac);
                    for (int i = 0; i < gw_node_count(); i++) {
                        node_entry_t *n = gw_node_at(i);
                        if (n && n->active) radio_link_add_peer(n->mac);
                    }
                }
            }
        }
    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        printf("[GW] WiFi Terputus dari router. Mencoba Reconnecting...\n");
        esp_wifi_connect();
    }
}

void app_main(void) {
    printf("[GW] boot\n");

    crypto_port_init(s_aes_key);

    gw_store_init();
    gw_registry_init();
    gw_registry_load_from_store();
    gw_routes_init();
    gw_routes_load_from_store();
    gw_protocol_init();
    gw_sync_init();

    if (!radio_link_init(GW_WIFI_CHANNEL, gateway_radio_rx_handler)) {
        printf("[GW] radio init gagal\n");
        return;
    }

    radio_link_add_peer(s_broadcast_mac);
    
    for (int i = 0; i < gw_node_count(); i++) {
        node_entry_t *n = gw_node_at(i);
        if (n && n->active) radio_link_add_peer(n->mac);
    }

    // Hubungkan ke router WiFi untuk akses MQTT dan SNTP
    wifi_config_t wifi_config = {
        .sta = {
            .ssid = "Mi TV",
            .password = "803612016",
        },
    };

    // Daftarkan event handler sebelum connect
    esp_event_handler_instance_register(WIFI_EVENT, WIFI_EVENT_STA_CONNECTED, &wifi_event_handler, NULL, NULL);

    esp_wifi_set_config(WIFI_IF_STA, &wifi_config);
    esp_wifi_connect();

    // Konfigurasi SNTP agar waktu untuk pengiriman ke LCD selalu akurat
    esp_sntp_setoperatingmode(SNTP_OPMODE_POLL);
    esp_sntp_setservername(0, "pool.ntp.org");
    esp_sntp_init();
    setenv("TZ", "WIB-7", 1);
    tzset();

    gw_protocol_start();
    gw_mqtt_init();
    gw_mqtt_start();
    gw_rf_init();
    gw_rf_start();
    gw_sync_start();

    gw_print_registry();

    printf("[GW] gateway siap\n");
}