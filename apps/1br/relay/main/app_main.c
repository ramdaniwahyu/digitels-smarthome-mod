#include "nvs_flash.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "crypto_port.h"
#include "digitels_config.h"
#include "digitels_power.h"

void relay_logic_init(void);

void app_main(void) {
    digitels_runtime_config_t cfg;
    digitels_power_watchdog_start();
    nvs_flash_init();
    esp_ota_mark_app_valid_cancel_rollback();
    digitels_config_load(&cfg, DIGITELS_DEVICE_RELAY);
    crypto_port_init(cfg.aes_key);
    relay_logic_init();
    digitels_config_console_start(DIGITELS_DEVICE_RELAY);
    ESP_LOGI("relay", "relay app_main started");
}
