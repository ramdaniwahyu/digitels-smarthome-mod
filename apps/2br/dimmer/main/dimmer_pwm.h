#pragma once

#ifdef __cplusplus
extern "C" {
#endif

#define DIMMER_CHANNELS 6

// Inisialisasi LEDC Hardware ESP32 untuk PWM Dimmer
void dimmer_pwm_init(void);

// Mengatur nilai kecerahan 0-255 pada channel (0-5)
void dimmer_pwm_set(int channel, int value);
int dimmer_pwm_get(int channel);

#ifdef __cplusplus
}
#endif