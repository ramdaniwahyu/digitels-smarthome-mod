#include "nvs_flash.h"
#include "esp_log.h"
#include "crypto_port.h"

void dimmer_logic_init(void);

static const uint8_t s_aes_key[16] = {
    0x10, 0x22, 0x33, 0x44,
    0x55, 0x66, 0x77, 0x88,
    0x90, 0xAB, 0xBC, 0xCD,
    0xDE, 0xEF, 0x12, 0x34
};

void app_main(void) {
    nvs_flash_init();
    crypto_port_init(s_aes_key);
    dimmer_logic_init();
    ESP_LOGI("dimmer", "dimmer app_main started");
}
