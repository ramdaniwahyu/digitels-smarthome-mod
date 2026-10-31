#include "nvs_flash.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "digitels_config.h"
#include "digitels_power.h"

#include "relay_logic.h"
#include "wifi_manager.h"
#include "web_server.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "app_main";

void app_main(void) {
    digitels_runtime_config_t cfg;

    digitels_power_watchdog_start();

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    esp_ota_mark_app_valid_cancel_rollback();

    digitels_config_load(&cfg, DIGITELS_DEVICE_RELAY);

    // Relay + remote RF 433 + tombol pairing
    relay_logic_init();

    // WiFi (AP/STA + mDNS) lalu web UI
    wifi_manager_start();
    web_server_start();

    // Konsol serial untuk konfigurasi cepat (set ssid / password / reboot)
    digitels_config_console_start(DIGITELS_DEVICE_RELAY);

    ESP_LOGI(TAG, "Relay standalone siap. Buka http://wrart.local/ "
                  "(alternatif mode AP: http://192.168.4.1/)");
}
