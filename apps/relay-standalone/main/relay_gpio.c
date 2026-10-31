#include "relay_gpio.h"
#include "driver/gpio.h"
#include "esp_log.h"

static const char *TAG = "relay_gpio";

// Definisi pin channel relay sesuai konfigurasi (sama dengan unit 2br/relay)
static const gpio_num_t s_relay_pins[RELAY_CHANNELS] = {
    GPIO_NUM_4,
    GPIO_NUM_12,
    GPIO_NUM_17,
    GPIO_NUM_27,
    GPIO_NUM_32,
    GPIO_NUM_33
};

static int s_relay_states[RELAY_CHANNELS] = {0};

void relay_gpio_init(void) {
    for (int i = 0; i < RELAY_CHANNELS; i++) {
        gpio_config_t io_conf = {
            .pin_bit_mask = (1ULL << s_relay_pins[i]),
            .mode = GPIO_MODE_OUTPUT,
            .pull_up_en = GPIO_PULLUP_DISABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        gpio_config(&io_conf);

        // Inisialisasi dengan nilai OFF (0) - sama seperti unit lama
        gpio_set_level(s_relay_pins[i], 0);
        s_relay_states[i] = 0;
    }
    ESP_LOGI(TAG, "Relay GPIOs initialized");
}

void relay_gpio_set(int channel, int value) {
    if (channel >= 0 && channel < RELAY_CHANNELS) {
        int state = (value > 0) ? 1 : 0;
        gpio_set_level(s_relay_pins[channel], state);
        s_relay_states[channel] = state ? 255 : 0; // Simulate dimmer API for protocol compatibility
        ESP_LOGD(TAG, "Set Relay CH %d (GPIO %d) to %s", channel, s_relay_pins[channel], state ? "ON" : "OFF");
    }
}

int relay_gpio_get(int channel) {
    if (channel >= 0 && channel < RELAY_CHANNELS) {
        return s_relay_states[channel];
    }
    return 0;
}
