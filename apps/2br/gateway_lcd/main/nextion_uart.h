#pragma once

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "freertos/FreeRTOS.h"
#include "driver/uart.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NEXTION_UART_NUM UART_NUM_2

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
bool nextion_begin_exclusive(TickType_t timeout);
void nextion_end_exclusive(void);
void nextion_reset_baud(void);
void nextion_reset_for_upload(void);
void nextion_send_nolock(const char *cmd);
bool nextion_upload_begin(size_t file_size, int baud_rate, TickType_t timeout);
bool nextion_upload_write_chunk(const uint8_t *data, size_t len, TickType_t timeout);
bool nextion_upload_write_chunk_simple(const uint8_t *data, size_t len, TickType_t timeout);

#ifdef __cplusplus
}
#endif
