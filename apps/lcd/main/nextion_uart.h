#pragma once

#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*nextion_touch_cb_t)(uint8_t page, uint8_t component, bool pressed);
typedef void (*nextion_str_cb_t)(const char *str);

/**
 * Initialize Nextion UART interface
 * @param tx_pin UART TX GPIO
 * @param rx_pin UART RX GPIO
 * @param touch_cb Callback function for touch events (0x65)
 * @param str_cb Callback function for string events (ASCII)
 * @return true if initialized successfully
 */
bool nextion_init(int tx_pin, int rx_pin, nextion_touch_cb_t touch_cb, nextion_str_cb_t str_cb);

/**
 * Send a raw text command to Nextion (e.g., "t0.txt=\"Hello\"")
 * The function automatically appends the 3 0xFF bytes.
 * @param cmd Text command
 */
void nextion_send_cmd(const char *cmd);

#ifdef __cplusplus
}
#endif
