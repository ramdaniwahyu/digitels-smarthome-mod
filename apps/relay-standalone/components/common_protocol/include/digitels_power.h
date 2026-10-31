#pragma once

#include <stdbool.h>

// Pairing indicator modes for LED blink speed
typedef enum {
    PAIRING_MODE_NONE = 0,
    PAIRING_MODE_GW,    // Gateway pairing - FAST blink
    PAIRING_MODE_RF,    // RF pairing - SLOW blink
} pairing_indicator_mode_t;

void digitels_power_watchdog_start(void);
void digitels_power_watchdog_set_pairing_indicator(bool active);
void digitels_power_watchdog_set_pairing_indicator_mode(pairing_indicator_mode_t mode);
