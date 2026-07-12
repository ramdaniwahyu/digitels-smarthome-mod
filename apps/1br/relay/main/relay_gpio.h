#pragma once

#ifdef __cplusplus
extern "C" {
#endif

#define RELAY_CHANNELS 6

// Inisialisasi GPIO untuk 6 channel Relay
void relay_gpio_init(void);

// Mengatur state relay (0 = OFF, >0 = ON)
void relay_gpio_set(int channel, int value);

// Mengambil state relay (0 = OFF, 255 = ON)
int relay_gpio_get(int channel);

#ifdef __cplusplus
}
#endif
