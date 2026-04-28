#include "nvs_flash.h"
#include "esp_log.h"

void lcd_logic_init(void);

void app_main(void) {
    nvs_flash_init();
    lcd_logic_init();
    ESP_LOGI("lcd", "lcd app_main started");
}
