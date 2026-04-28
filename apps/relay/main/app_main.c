#include "nvs_flash.h"
#include "esp_log.h"

void relay_logic_init(void);

void app_main(void) {
    nvs_flash_init();
    relay_logic_init();
    ESP_LOGI("relay", "relay app_main started");
}
