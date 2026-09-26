#include "crypto_port.h"
#include "digitels_config.h"
#include "digitels_power.h"
#include "esp_ota_ops.h"
#include "esp_log.h"
#include "nvs_flash.h"

void lcd_logic_init(bool integrated_gateway);
void lcd_logic_refresh_zone_context(void);

void app_main(void) {
    digitels_runtime_config_t cfg;

    digitels_power_watchdog_start();
    nvs_flash_init();
    esp_ota_mark_app_valid_cancel_rollback();

    digitels_config_load(&cfg, DIGITELS_DEVICE_LCD);
    crypto_port_init(cfg.aes_key);

    lcd_logic_init(false);
    digitels_config_console_start(DIGITELS_DEVICE_LCD);

    ESP_LOGD("lcd", "lcd pure node mode started");
}
