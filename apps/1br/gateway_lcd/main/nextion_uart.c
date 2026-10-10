#include "nextion_uart.h"
#include "driver/uart.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

#define NEXTION_BAUD_RATE 921600
#define RX_BUF_SIZE 1024

static const char *TAG = "NEXTION";
static nextion_touch_cb_t s_touch_cb = NULL;
static nextion_str_cb_t s_str_cb = NULL;
static SemaphoreHandle_t s_uart_mutex = NULL;
static volatile bool s_exclusive = false;

static bool is_printable_ascii_string(const uint8_t *data, int len) {
    if (!data || len <= 0) return false;
    for (int i = 0; i < len; i++) {
        if (data[i] == '\0') break;
        if (data[i] == '\r' || data[i] == '\n' || data[i] == '\t') continue;
        if (data[i] < 0x20 || data[i] > 0x7e) return false;
    }
    return true;
}

static bool should_dispatch_ascii(const char *msg) {
    if (!msg) return false;
    while (*msg == ' ' || *msg == '\t' || *msg == '\r' || *msg == '\n' || *msg == '"') msg++;
    return strncmp(msg, "CMD:", 4) == 0 ||
           strncmp(msg, "cmd:", 4) == 0 ||
           strncmp(msg, "Cmd:", 4) == 0 ||
           strncmp(msg, "prh ", 4) == 0 ||
           strncmp(msg, "PRH ", 4) == 0;
}

static void dispatch_ascii(uint8_t *data, int *buffer_index) {
    if (*buffer_index <= 0) return;
    data[*buffer_index] = '\0';
    if (s_str_cb && is_printable_ascii_string(data, *buffer_index) && should_dispatch_ascii((char *)data)) {
        ESP_LOGD(TAG, "String received: %s", (char *)data);
        s_str_cb((char *)data);
    }
    *buffer_index = 0;
}

static void nextion_rx_task(void *arg) {
    uint8_t *data = (uint8_t *) malloc(RX_BUF_SIZE);
    int buffer_index = 0;

    while (1) {
        if (s_exclusive) {
            vTaskDelay(pdMS_TO_TICKS(25));
            continue;
        }
        int len = uart_read_bytes(NEXTION_UART_NUM, data + buffer_index, 1, pdMS_TO_TICKS(100));
        if (len > 0) {
            if ((data[buffer_index] == '\n' || data[buffer_index] == '\r') && buffer_index > 0) {
                dispatch_ascii(data, &buffer_index);
                continue;
            }

            buffer_index++;

            // Cek jika 3 byte terakhir adalah 0xFF 0xFF 0xFF
            if (buffer_index >= 3 && 
                data[buffer_index - 1] == 0xFF && 
                data[buffer_index - 2] == 0xFF && 
                data[buffer_index - 3] == 0xFF) {
                
                // Parse the command
                if (buffer_index >= 7 && data[0] == 0x65) {
                    // Touch event: 0x65 <page> <id> <state> 0xFF 0xFF 0xFF
                    uint8_t page = data[1];
                    uint8_t comp = data[2];
                    bool pressed = (data[3] == 0x01);
                    
                    ESP_LOGD(TAG, "Touch event: Page %d, Component %d, State %d", page, comp, pressed);
                    if (s_touch_cb) {
                        s_touch_cb(page, comp, pressed);
                    }
                } else if (buffer_index >= 5 && data[0] == 0x66) {
                    // Page ID event from Nextion "sendme": 0x66 <page> 0xFF 0xFF 0xFF
                    uint8_t page = data[1];
                    ESP_LOGD(TAG, "Page event: Page %d", page);
                    if (s_touch_cb) {
                        s_touch_cb(page, 0xFF, true);
                    }
                } else if (data[0] >= 0x20 && data[0] <= 0x7E) {
                    // Cek apakah ini string ASCII biasa (dikirim dari printh atau prints)
                    data[buffer_index - 3] = '\0'; // Null terminator menggantikan 0xFF pertama
                    if (s_str_cb && is_printable_ascii_string(data, buffer_index - 3) && should_dispatch_ascii((char *)data)) {
                        ESP_LOGD(TAG, "String received: %s", (char *)data);
                        s_str_cb((char *)data);
                    }
                }
                
                // Reset buffer untuk pesan berikutnya
                buffer_index = 0;
            }

            if (buffer_index >= RX_BUF_SIZE) {
                // Buffer penuh tanpa terminator, reset
                buffer_index = 0;
            }
        }
    }
    free(data);
}

bool nextion_init(int tx_pin, int rx_pin, nextion_touch_cb_t touch_cb, nextion_str_cb_t str_cb) {
    s_touch_cb = touch_cb;
    s_str_cb = str_cb;

    uart_config_t uart_config = {
        .baud_rate = NEXTION_BAUD_RATE,
        .data_bits = UART_DATA_8_BITS,
        .parity    = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    if (uart_param_config(NEXTION_UART_NUM, &uart_config) != ESP_OK) return false;
    if (uart_set_pin(NEXTION_UART_NUM, tx_pin, rx_pin, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) != ESP_OK) return false;
    if (uart_driver_install(NEXTION_UART_NUM, RX_BUF_SIZE * 2, 0, 0, NULL, 0) != ESP_OK) return false;
    s_uart_mutex = xSemaphoreCreateMutex();
    if (!s_uart_mutex) return false;

    xTaskCreate(nextion_rx_task, "nextion_rx", 4096, NULL, 5, NULL);
    
    ESP_LOGD(TAG, "Nextion UART initialized on TX=%d, RX=%d", tx_pin, rx_pin);
    return true;
}

void nextion_send_cmd(const char *cmd) {
    if (!cmd) return;
    if (s_uart_mutex && xSemaphoreTake(s_uart_mutex, pdMS_TO_TICKS(1000)) != pdTRUE) return;
    
    int len = strlen(cmd);
    uint8_t *payload = malloc(len + 3);
    if (!payload) {
        if (s_uart_mutex) xSemaphoreGive(s_uart_mutex);
        return;
    }
    
    memcpy(payload, cmd, len);
    payload[len] = 0xFF;
    payload[len+1] = 0xFF;
    payload[len+2] = 0xFF;
    
    uart_write_bytes(NEXTION_UART_NUM, (const char *)payload, len + 3);
    free(payload);
    if (s_uart_mutex) xSemaphoreGive(s_uart_mutex);
}

// Internal: send command bytes WITHOUT taking mutex (caller must hold it)
static void nextion_send_raw_nolock(const char *cmd) {
    if (!cmd) return;
    int len = strlen(cmd);
    ESP_LOGW(TAG, "NextionRaw: Sending cmd='%s' (len=%d, terminators=3x0xFF)", cmd, len);
    uint8_t ff[3] = {0xFF, 0xFF, 0xFF};
    int w1 = uart_write_bytes(NEXTION_UART_NUM, cmd, len);
    int w2 = uart_write_bytes(NEXTION_UART_NUM, (const char *)ff, sizeof(ff));
    ESP_LOGW(TAG, "NextionRaw: Written %d+%d=%d bytes, waiting TX done...", w1, w2, w1+w2);
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(500));
    ESP_LOGW(TAG, "NextionRaw: TX done");
}

// Public wrapper for use by other modules (caller must hold mutex or not need it)
void nextion_send_nolock(const char *cmd) {
    nextion_send_raw_nolock(cmd);
}

void nextion_reset_for_upload(void) {
    ESP_LOGW(TAG, "NextionReset: Flushing UART buffer...");
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(100));

    ESP_LOGW(TAG, "NextionReset: Sending 'reset' command...");
    nextion_send_raw_nolock("reset");

    ESP_LOGW(TAG, "NextionReset: Waiting 3s for Nextion to reboot...");
    vTaskDelay(pdMS_TO_TICKS(3000));

    ESP_LOGW(TAG, "NextionReset: Flushing buffer after reboot...");
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(100));

    ESP_LOGW(TAG, "NextionReset: Done, verifying UART...");
}

bool nextion_begin_exclusive(TickType_t timeout) {
    if (!s_uart_mutex) return false;
    if (xSemaphoreTake(s_uart_mutex, timeout) != pdTRUE) return false;
    s_exclusive = true;
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(80));
    return true;
}

void nextion_end_exclusive(void) {
    nextion_reset_baud();
    s_exclusive = false;
    if (s_uart_mutex) xSemaphoreGive(s_uart_mutex);
}

void nextion_reset_baud(void) {
    uart_set_baudrate(NEXTION_UART_NUM, NEXTION_BAUD_RATE);
    uart_flush_input(NEXTION_UART_NUM);
}

// Based on kluverp/ESP32-Nextion-OTA reference implementation
static bool send_nextion_cmd(const char *cmd) {
    char str[128];
    snprintf(str, sizeof(str), "%s\xFF\xFF\xFF", cmd);
    int len = strlen(str);
    int written = uart_write_bytes(NEXTION_UART_NUM, str, len);
    return written == len;
}

static bool wait_for_ack_byte(uint8_t expected_ack, int timeout_ms) {
    uint8_t buf[64];
    int64_t start = esp_timer_get_time() / 1000;
    int64_t deadline = start + timeout_ms;

    while (esp_timer_get_time() / 1000 < deadline) {
        int len = uart_read_bytes(NEXTION_UART_NUM, buf, sizeof(buf), pdMS_TO_TICKS(10));
        if (len > 0 && buf[0] == expected_ack) {
            ESP_LOGW(TAG, "Nextion: ACK 0x%02X received!", expected_ack);
            return true;
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    ESP_LOGW(TAG, "Nextion: ACK timeout (expected 0x%02X)", expected_ack);
    return false;
}

static bool nextion_send_upload_command(size_t file_size, int baud_rate) {
    char cmd[64];
    snprintf(cmd, sizeof(cmd), "whmi-wri %u,%d,0", (unsigned)file_size, baud_rate);

    ESP_LOGW(TAG, "Nextion upload: flushing UART...");
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(50));

    // KEY: Send empty command FIRST (based on kluverp reference)
    ESP_LOGW(TAG, "Nextion upload: sending empty command...");
    send_nextion_cmd("");

    // Then send the actual whmi-wri command
    ESP_LOGW(TAG, "Nextion upload: sending '%s'", cmd);
    send_nextion_cmd(cmd);

    ESP_LOGW(TAG, "Nextion upload: waiting 200ms...");
    vTaskDelay(pdMS_TO_TICKS(200));

    return wait_for_ack_byte(0x05, 1000);
}

bool nextion_upload_begin(size_t file_size, int baud_rate, TickType_t timeout) {
    ESP_LOGW(TAG, "Nextion upload: Starting... file_size=%u, baud=%d", (unsigned)file_size, baud_rate);

    uart_set_baudrate(NEXTION_UART_NUM, baud_rate);
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(100));

    if (!nextion_send_upload_command(file_size, baud_rate)) {
        ESP_LOGW(TAG, "Nextion upload: no ACK, proceeding anyway...");
    }

    return true;
}

bool nextion_upload_write_chunk(const uint8_t *data, size_t len, TickType_t timeout) {
    if (!data || len == 0) return true;

    int written = uart_write_bytes(NEXTION_UART_NUM, (const char *)data, len);
    if (written != (int)len) return false;

    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(10000));

    if (!wait_for_ack_byte(0x05, 5000)) {
        ESP_LOGW(TAG, "Nextion upload: chunk ACK timeout!");
    }

    return true;
}
