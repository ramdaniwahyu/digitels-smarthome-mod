#include "nvs_flash.h"
#include "esp_log.h"
#include "crypto_port.h"
#include "digitels_config.h"

void lcd_logic_init(void);

void app_main(void) {
    digitels_runtime_config_t cfg;
    nvs_flash_init();
    digitels_config_load(&cfg, DIGITELS_DEVICE_LCD);
    crypto_port_init(cfg.aes_key);
    lcd_logic_init();
    digitels_config_console_start(DIGITELS_DEVICE_LCD);
    ESP_LOGI("lcd", "lcd app_main started");
}
