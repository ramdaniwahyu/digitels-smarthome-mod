#include "curtain_rf.h"
#include "web_control.h"
#include "digitels_power.h"

#include "esp_err.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_wifi.h"
#include "nvs_flash.h"

static const char *TAG = "curtain_remote";

static const char *reset_reason_name(esp_reset_reason_t reason)
{
    switch (reason) {
        case ESP_RST_POWERON:   return "POWERON";
        case ESP_RST_EXT:       return "EXT";
        case ESP_RST_SW:        return "SW";
        case ESP_RST_PANIC:     return "PANIC";
        case ESP_RST_INT_WDT:   return "INT_WDT";
        case ESP_RST_TASK_WDT:  return "TASK_WDT";
        case ESP_RST_WDT:       return "WDT";
        case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
        case ESP_RST_BROWNOUT:  return "BROWNOUT";
        case ESP_RST_SDIO:      return "SDIO";
        default:                return "UNKNOWN";
    }
}

static void nvs_init(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
}

void app_main(void)
{
    /* Harus dimulai paling awal agar rangkaian watchdog/power eksternal terus
     * menerima pulsa keep-alive di GPIO14 selama inisialisasi Wi-Fi. */
    digitels_power_watchdog_start();

    const esp_reset_reason_t reset_reason = esp_reset_reason();
    ESP_LOGI(TAG, "Boot reset_reason=%s (%d)",
             reset_reason_name(reset_reason), reset_reason);

    nvs_init();
    ESP_ERROR_CHECK(curtain_rf_init());
    ESP_ERROR_CHECK(web_control_start());

    ESP_LOGI(TAG, "Remote curtain siap: hubungkan HP ke Wi-Fi '%s'", CONFIG_CURTAIN_WIFI_SSID);
    ESP_LOGI(TAG, "Buka http://192.168.4.1 untuk mengontrol curtain");
}
