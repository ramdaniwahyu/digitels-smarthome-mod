#include "nvs_flash.h"
#include "esp_log.h"

void dimmer_logic_init(void);

void app_main(void) {
    nvs_flash_init();
    dimmer_logic_init();
    ESP_LOGI("dimmer", "dimmer app_main started");
}
