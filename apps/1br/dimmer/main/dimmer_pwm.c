#include "dimmer_pwm.h"
#include "driver/ledc.h"

static const int DIMMER_PINS[DIMMER_CHANNELS] = {5, 4, 12, 27, 32, 33};
static int s_dimmer_values[DIMMER_CHANNELS] = {0};

void dimmer_pwm_init(void) {
    ledc_timer_config_t ledc_timer = {
        .speed_mode       = LEDC_LOW_SPEED_MODE,
        .timer_num        = LEDC_TIMER_0,
        .duty_resolution  = LEDC_TIMER_8_BIT, // 0-255
        .freq_hz          = 1000, 
        .clk_cfg          = LEDC_AUTO_CLK
    };
    ledc_timer_config(&ledc_timer);

    for (int i = 0; i < DIMMER_CHANNELS; i++) {
        ledc_channel_config_t ledc_channel = {
            .speed_mode     = LEDC_LOW_SPEED_MODE,
            .channel        = LEDC_CHANNEL_0 + i,
            .timer_sel      = LEDC_TIMER_0,
            .intr_type      = LEDC_INTR_DISABLE,
            .gpio_num       = DIMMER_PINS[i],
            .duty           = 0,
            .hpoint         = 0
        };
        ledc_channel_config(&ledc_channel);
        s_dimmer_values[i] = 0;
    }
}

void dimmer_pwm_set(int channel, int value) {
    if (channel < 0 || channel >= DIMMER_CHANNELS) return;
    if (value < 0) value = 0;
    if (value > 255) value = 255;
    ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0 + channel, value);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0 + channel);
    s_dimmer_values[channel] = value;
}

int dimmer_pwm_get(int channel) {
    if (channel < 0 || channel >= DIMMER_CHANNELS) return 0;
    return s_dimmer_values[channel];
}
