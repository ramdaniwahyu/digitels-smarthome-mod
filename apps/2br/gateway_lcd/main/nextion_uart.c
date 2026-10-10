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

// Progress tracking for OTA upload
static size_t s_total_sent = 0;
static size_t s_last_progress_log = 0;

static void dispatch_ascii(uint8_t *data, int *buffer_index) {
    if (*buffer_index <= 0) return;
    data[*buffer_index] = '\0';
    ESP_LOGD(TAG, "String received: %s", (char *)data);
    if (s_str_cb) {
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
                    ESP_LOGD(TAG, "String received: %s", (char *)data);
                    if (s_str_cb) {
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

// Declare for use in lcd_logic.c
void nextion_reset_for_upload(void);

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

// ============================================================================
// Nextion OTA Upload - ESPNexUpload Compatible Sequence
// Based on: https://github.com/Nredor/ESPNexUpload
// Using baudrate 115200 (same as successful Arduino code)
// ============================================================================

// Use ESPNexUpload style with 0x00 prefix (works with TJC!)
#define USE_ESPNEXUPLOAD_SEQUENCE 1

// Original simple command sender (NO 0x00 prefix) - Most commands use this
static bool send_nextion_cmd(const char *cmd) {
    char str[128];
    snprintf(str, sizeof(str), "%s\xFF\xFF\xFF", cmd);
    int len = strlen(str);
    int written = uart_write_bytes(NEXTION_UART_NUM, str, len);
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(100));
    return written == len;
}

// ESPNexUpload-style: Send empty command with 0x00 prefix
// This is ONLY used for the empty "" command in init sequence
static void send_empty_with_null_head(void) {
    uint8_t null_head = 0x00;
    uint8_t ff[3] = {0xFF, 0xFF, 0xFF};
    uart_write_bytes(NEXTION_UART_NUM, (const char *)&null_head, 1);
    uart_write_bytes(NEXTION_UART_NUM, (const char *)ff, 3);
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(100));
}

// Send special 0xFF 0xFF 0x00 (no tail, no 0x00 prefix)
static void send_ff_ff_00(void) {
    uint8_t data[3] = {0xFF, 0xFF, 0x00};
    uart_write_bytes(NEXTION_UART_NUM, (const char *)data, 3);
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(100));
}

// Receive response from Nextion with timeout
// Returns number of bytes received
// Special handling for ACK byte (0x05) which comes WITHOUT 0xFF terminator
static int recv_nextion_response(uint8_t *buf, int buf_size, int timeout_ms) {
    int64_t start = esp_timer_get_time() / 1000;
    int64_t deadline = start + timeout_ms;
    int total = 0;
    int ff_count = 0;

    while (esp_timer_get_time() / 1000 < deadline) {
        int len = uart_read_bytes(NEXTION_UART_NUM, buf + total, buf_size - total, pdMS_TO_TICKS(10));
        if (len > 0) {
            ESP_LOGW(TAG, "NextionRX: +%d bytes (total=%d)", len, total + len);

            // Check each byte
            for (int i = 0; i < len; i++) {
                uint8_t byte = buf[total + i];

                // ACK 0x05 comes WITHOUT 0xFF terminator - detect it first!
                if (byte == 0x05) {
                    ESP_LOGW(TAG, "NextionRX: Got ACK 0x05!");
                    return total + i + 1;
                }

                // Count consecutive 0xFF for terminator detection
                if (byte == 0xFF) {
                    ff_count++;
                    if (ff_count >= 3) {
                        ESP_LOGW(TAG, "NextionRX: Got 3x0xFF terminator");
                        return total + i + 1;
                    }
                } else {
                    ff_count = 0;
                }
            }
            total += len;
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }

    ESP_LOGW(TAG, "NextionRX: timeout after %d ms, total=%d", timeout_ms, total);
    return total;
}

// Check if response contains specific byte
static bool response_contains(uint8_t *buf, int len, uint8_t byte) {
    for (int i = 0; i < len; i++) {
        if (buf[i] == byte) {
            return true;
        }
    }
    return false;
}

// Check if response contains string
static bool response_contains_string(uint8_t *buf, int len, const char *str) {
    if (len < (int)strlen(str)) return false;
    for (int i = 0; i <= len - (int)strlen(str); i++) {
        bool match = true;
        for (int j = 0; j < (int)strlen(str); j++) {
            if (buf[i + j] != (uint8_t)str[j]) {
                match = false;
                break;
            }
        }
        if (match) return true;
    }
    return false;
}

// ESPNexUpload-style initialization sequence
// EXACT match to ESPNexUpload library from Arduino
// KEY: Most commands use NO 0x00 prefix, only empty "" uses 0x00 prefix
static bool nextion_esnexupload_init_sequence(void) {
    uint8_t buf[128];
    int len;

    ESP_LOGW(TAG, "=== ESPNexUpload Init Sequence ===");

    // ESPNexUpload starts at 115200 baud, not 921600
    // Step 1: Flush and wait
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(1500)); // Wait 1.5s for display to be ready

    // Step 2: Send DRAKJHSUYDGBNCJHGJKSHBDN - NO null head!
    ESP_LOGW(TAG, "Step1: Sending DRAKJHSUYDGBNCJHGJKSHBDN (no 0x00)...");
    send_nextion_cmd("DRAKJHSUYDGBNCJHGJKSHBDN");
    vTaskDelay(pdMS_TO_TICKS(100));

    // Step 3: Send empty with 0x00 prefix - THIS IS THE ONLY ONE THAT USES 0x00!
    ESP_LOGW(TAG, "Step2: Sending empty with 0x00 prefix...");
    send_empty_with_null_head();
    vTaskDelay(pdMS_TO_TICKS(100));

    // Step 4: First connect - NO null head!
    ESP_LOGW(TAG, "Step3: Sending first 'connect' (no 0x00)...");
    uart_flush_input(NEXTION_UART_NUM);
    send_nextion_cmd("connect");
    len = recv_nextion_response(buf, sizeof(buf), 500);
    if (len > 0) {
        ESP_LOGW(TAG, "  First connect response: %d bytes", len);
        for (int i = 0; i < len && i < 20; i++) {
            ESP_LOGW(TAG, "    [%d]=0x%02X '%c'", i, buf[i],
                     (buf[i] >= 32 && buf[i] < 127) ? buf[i] : '.');
        }
        if (response_contains_string(buf, len, "comok")) {
            ESP_LOGW(TAG, "  Got 'comok'!");
        }
    }

    // Step 5: Send 0xFF 0xFF 0x00 (no tail)
    ESP_LOGW(TAG, "Step4: Sending 0xFF 0xFF 0x00...");
    vTaskDelay(pdMS_TO_TICKS(110)); // delay(110) from ESPNexUpload
    send_ff_ff_00();

    // Step 6: Second connect - NO null head!
    ESP_LOGW(TAG, "Step5: Sending second 'connect' (no 0x00)...");
    uart_flush_input(NEXTION_UART_NUM);
    send_nextion_cmd("connect");
    len = recv_nextion_response(buf, sizeof(buf), 500);
    if (len > 0) {
        ESP_LOGW(TAG, "  Second connect response: %d bytes", len);
        for (int i = 0; i < len && i < 20; i++) {
            ESP_LOGW(TAG, "    [%d]=0x%02X '%c'", i, buf[i],
                     (buf[i] >= 32 && buf[i] < 127) ? buf[i] : '.');
        }
        if (response_contains_string(buf, len, "comok")) {
            ESP_LOGW(TAG, "  Got 'comok'!");
        }
    }

    // Step 7: Set runmod=2 - NO null head!
    ESP_LOGW(TAG, "Step6: Setting runmod=2 (no 0x00)...");
    send_nextion_cmd("runmod=2");
    vTaskDelay(pdMS_TO_TICKS(60));
    uart_flush_input(NEXTION_UART_NUM);

    ESP_LOGW(TAG, "=== ESPNexUpload Init Complete ===");
    return true;
}

// Wait for ACK byte (0x05) from Nextion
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

// Main upload command sender (ESPNexUpload style)
// EXACT match to: https://github.com/Nredor/ESPNexUpload
// KEY: "00" and "whmi-wri" use NO 0x00 prefix!
// IMPORTANT: whmi-wri is sent at DETECTED baudrate (921600), ACK comes at upload baudrate (115200)
static bool nextion_send_upload_command_esnexupload(size_t file_size, int baud_rate) {
    char cmd[64];
    uint8_t buf[128];
    int len;

    snprintf(cmd, sizeof(cmd), "whmi-wri %u,%d,0", (unsigned)file_size, baud_rate);

    ESP_LOGW(TAG, "=== ESPNexUpload whmi-wri Sequence ===");
    ESP_LOGW(TAG, "Command: '%s' (sent at detected baud %d)", cmd, NEXTION_BAUD_RATE);
    ESP_LOGW(TAG, "ACK 0x05 will be received at upload baud %d", baud_rate);

    // Flush input buffer before sending '00'
    ESP_LOGW(TAG, "Step0: Flushing input buffer before '00'...");
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(50));

    // ESPNexUpload sends "00" - NO null head!
    ESP_LOGW(TAG, "Step1: Sending '00' (no 0x00 prefix)...");
    send_nextion_cmd("00");
    vTaskDelay(pdMS_TO_TICKS(100));  // delay(0.1) from ESPNexUpload
    len = recv_nextion_response(buf, sizeof(buf), 1000);
    if (len > 0) {
        ESP_LOGW(TAG, "  Response to '00': %d bytes", len);
        for (int i = 0; i < len && i < 8; i++) {
            ESP_LOGW(TAG, "    [%d]=0x%02X '%c'", i, buf[i],
                     (buf[i] >= 32 && buf[i] < 127) ? buf[i] : '.');
        }
        if (buf[0] == 0x05) {
            ESP_LOGW(TAG, "  Got ACK 0x05 from '00'!");
        }
    }

    // Wait before sending whmi-wri (ESPNexUpload delay)
    ESP_LOGW(TAG, "Step1b: Waiting 100ms before whmi-wri...");
    vTaskDelay(pdMS_TO_TICKS(100));

    // Flush input buffer before whmi-wri
    ESP_LOGW(TAG, "Step2: Flushing input buffer before whmi-wri...");
    uart_flush_input(NEXTION_UART_NUM);

    // Send whmi-wri at DETECTED baudrate (921600) - NO null head!
    ESP_LOGW(TAG, "Step3: Sending whmi-wri at detected baudrate %d...", NEXTION_BAUD_RATE);
    send_nextion_cmd(cmd);

    // CRITICAL: Flush TX buffer BEFORE changing baudrate!
    // ESPNexUpload comment: "Without flush, the whmi command will NOT be transmitted
    // because switching to another baudrate has higher priority"
    ESP_LOGW(TAG, "Step4: Flushing TX buffer before baudrate switch...");
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(1000));

    // Switch to upload baudrate AFTER whmi-wri is sent
    ESP_LOGW(TAG, "Step5: Switching to upload baudrate %d...", baud_rate);
    uart_set_baudrate(NEXTION_UART_NUM, baud_rate);
    uart_flush_input(NEXTION_UART_NUM);

    // Wait 200ms after baudrate change (ESPNexUpload timing)
    ESP_LOGW(TAG, "Step5b: Waiting 200ms after baudrate change...");
    vTaskDelay(pdMS_TO_TICKS(200));

    // Wait for ACK at NEW baudrate - give it more time
    ESP_LOGW(TAG, "Step6: Waiting for ACK 0x05 at upload baudrate %d...", baud_rate);
    len = recv_nextion_response(buf, sizeof(buf), 2000);
    if (len > 0) {
        ESP_LOGW(TAG, "  Response: %d bytes", len);
        for (int i = 0; i < len && i < 16; i++) {
            ESP_LOGW(TAG, "    [%d]=0x%02X '%c'", i, buf[i],
                     (buf[i] >= 32 && buf[i] < 127) ? buf[i] : '.');
        }
        if (buf[0] == 0x05) {
            ESP_LOGW(TAG, "  Got ACK 0x05!");
            return true;
        }
    }

    ESP_LOGW(TAG, "  No ACK 0x05 received");
    return false;
}

// Original simple send_nextion_cmd for backward compatibility
static bool nextion_send_upload_command_old(size_t file_size, int baud_rate) {
    char cmd[64];
    snprintf(cmd, sizeof(cmd), "whmi-wri %u,%d,0", (unsigned)file_size, baud_rate);

    ESP_LOGW(TAG, "=== Old-style whmi-wri Sequence ===");
    ESP_LOGW(TAG, "Command: '%s'", cmd);

    ESP_LOGW(TAG, "Flushing UART buffer...");
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(50));

    ESP_LOGW(TAG, "Sending empty command...");
    send_nextion_cmd("");

    vTaskDelay(pdMS_TO_TICKS(100));

    ESP_LOGW(TAG, "Sending whmi-wri...");
    send_nextion_cmd(cmd);

    ESP_LOGW(TAG, "Waiting 200ms...");
    vTaskDelay(pdMS_TO_TICKS(200));

    return wait_for_ack_byte(0x05, 1000);
}

// ============================================================================
// TJC-COMPATIBLE FUNCTIONS (NO 0x00 prefix!)
// Based on testing: TJC4848X does NOT respond to commands with 0x00 prefix
// ============================================================================

// TJC-compatible empty command (just 0xFF 0xFF 0xFF)
static void send_empty_command_tjc(void) {
    uint8_t ff[3] = {0xFF, 0xFF, 0xFF};
    uart_write_bytes(NEXTION_UART_NUM, (const char *)ff, 3);
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(100));
}

// TJC-compatible initialization sequence (NO 0x00 prefix!)
static bool nextion_tjc_init_sequence(void) {
    uint8_t buf[128];
    int len;

    ESP_LOGW(TAG, "=== TJC Init Sequence (NO 0x00 prefix!) ===");

    // Step 1: Flush and wait for device to be ready
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(1500));

    // Step 2: Send connect to verify communication
    ESP_LOGW(TAG, "Step1: Sending 'connect'...");
    send_nextion_cmd("connect");
    len = recv_nextion_response(buf, sizeof(buf), 1000);
    if (len > 0) {
        ESP_LOGW(TAG, "  Connect response: %d bytes", len);
        char *p = (char*)buf;
        ESP_LOGW(TAG, "  Response: %.*s", len > 30 ? 30 : len, p);
    } else {
        ESP_LOGW(TAG, "  No connect response");
    }

    // Step 3: Send empty command (just 0xFF 0xFF 0xFF)
    ESP_LOGW(TAG, "Step2: Sending empty command (0xFF 0xFF 0xFF)...");
    send_empty_command_tjc();
    vTaskDelay(pdMS_TO_TICKS(100));

    // Step 4: Send another connect
    ESP_LOGW(TAG, "Step3: Sending 'connect' again...");
    uart_flush_input(NEXTION_UART_NUM);
    send_nextion_cmd("connect");
    len = recv_nextion_response(buf, sizeof(buf), 500);
    if (len > 0) {
        ESP_LOGW(TAG, "  Second connect response: %d bytes", len);
    }

    // Step 5: Try to set running mode
    ESP_LOGW(TAG, "Step4: Trying 'runmod=2'...");
    send_nextion_cmd("runmod=2");
    vTaskDelay(pdMS_TO_TICKS(50));

    ESP_LOGW(TAG, "=== TJC Init Complete ===");
    return true;
}
// TJC-compatible upload command sequence
// Note: Using same baudrate (921600) as normal operation - no switch needed
// Some devices don't send ACK for whmi-wri, so we proceed without waiting
static bool nextion_send_upload_command_tjc(size_t file_size, int baud_rate) {
    char cmd[64];
    uint8_t buf[128];

    snprintf(cmd, sizeof(cmd), "whmi-wri %u,%d,0", (unsigned)file_size, baud_rate);

    ESP_LOGW(TAG, "=== TJC whmi-wri Sequence ===");
    ESP_LOGW(TAG, "Command: '%s'", cmd);

    // Step 1: Send connect first to ensure communication
    ESP_LOGW(TAG, "Step1: Sending 'connect'...");
    send_nextion_cmd("connect");
    vTaskDelay(pdMS_TO_TICKS(100));
    recv_nextion_response(buf, sizeof(buf), 500);

    // Step 2: Send empty command (just 0xFF 0xFF 0xFF)
    ESP_LOGW(TAG, "Step2: Sending empty (0xFF 0xFF 0xFF)...");
    send_empty_command_tjc();
    vTaskDelay(pdMS_TO_TICKS(50));

    // Step 3: IMPORTANT - Send "00" as initialization
    ESP_LOGW(TAG, "Step3: Sending '00'...");
    send_nextion_cmd("00");
    vTaskDelay(pdMS_TO_TICKS(100));

    // Step 4: Send the whmi-wri command
    ESP_LOGW(TAG, "Step4: Sending whmi-wri...");
    send_nextion_cmd(cmd);

    // Step 5: Flush TX buffer
    ESP_LOGW(TAG, "Step5: Flushing TX...");
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(500));

    // Step 6: Wait a bit for device to process
    ESP_LOGW(TAG, "Step6: Waiting for device to enter upload mode...");
    vTaskDelay(pdMS_TO_TICKS(200));

    // Step 7: Try to read any response
    int len = recv_nextion_response(buf, sizeof(buf), 500);
    if (len > 0) {
        ESP_LOGW(TAG, "  Response after whmi-wri: %d bytes", len);
        for (int i = 0; i < len && i < 16; i++) {
            ESP_LOGW(TAG, "    [%d]=0x%02X '%c'", i, buf[i],
                     (buf[i] >= 32 && buf[i] < 127) ? buf[i] : '.');
        }
        if (buf[0] == 0x05) {
            ESP_LOGW(TAG, "  Got ACK 0x05 - device ready!");
            return true;
        }
    }

    // Some devices don't send ACK - proceed anyway
    ESP_LOGW(TAG, "  No ACK received, but proceeding with upload...");
    return true;
}

bool nextion_upload_begin(size_t file_size, int baud_rate, TickType_t timeout) {
    ESP_LOGW(TAG, "====================================================");
    ESP_LOGW(TAG, "Nextion OTA: ESPNexUpload-compatible sequence");
    ESP_LOGW(TAG, "Nextion OTA: file_size=%u (%.2f MB)", (unsigned)file_size, (float)file_size/1024/1024);
    ESP_LOGW(TAG, "Nextion OTA: upload_baud=%d", baud_rate);
    ESP_LOGW(TAG, "====================================================");

    // ESPNexUpload: Use DETECTED baudrate (921600) for init & whmi-wri
    // Only switch to upload baudrate (115200) AFTER whmi-wri is sent!
    ESP_LOGW(TAG, "Step0: Using detected baudrate %d for init...", NEXTION_BAUD_RATE);
    uart_set_baudrate(NEXTION_UART_NUM, NEXTION_BAUD_RATE);
    uart_flush_input(NEXTION_UART_NUM);
    vTaskDelay(pdMS_TO_TICKS(100));

    // Step 1: Run full ESPNexUpload init sequence at detected baudrate (921600)
    nextion_esnexupload_init_sequence();

    // Step 2: Wait a moment after init before whmi-wri
    ESP_LOGW(TAG, "Step2: Waiting 500ms after init before whmi-wri...");
    vTaskDelay(pdMS_TO_TICKS(500));

    // Step 3: Send whmi-wri at DETECTED baudrate (921600)
    ESP_LOGW(TAG, "Step3: Sending whmi-wri at detected baudrate %d...", NEXTION_BAUD_RATE);
    bool ack = nextion_send_upload_command_esnexupload(file_size, baud_rate);

    if (ack) {
        ESP_LOGW(TAG, "Nextion OTA: ACK 0x05 received - device ready!");
    } else {
        ESP_LOGW(TAG, "Nextion OTA: No ACK, but proceeding with upload...");
    }

    // Reset progress tracking
    s_total_sent = 0;
    s_last_progress_log = 0;

    ESP_LOGW(TAG, "Nextion OTA: Ready to send firmware data...");
    return true;
}

// Chunk counter for ESPNexUpload-style ACK handling
static uint16_t s_sent_packets = 0;

// Option: Set to 1 to use simple chunk write (no per-chunk ACK)
// Set to 0 to use ESPNexUpload-style with ACK per 4096 bytes
#define NEXTION_SIMPLE_CHUNK_WRITE 1

bool nextion_upload_write_chunk(const uint8_t *data, size_t len, TickType_t timeout) {
    if (!data || len == 0) return true;

#if NEXTION_SIMPLE_CHUNK_WRITE
    // Simple mode: just send data, no per-chunk ACK waiting
    int written = uart_write_bytes(NEXTION_UART_NUM, (const char *)data, len);
    if (written != (int)len) {
        ESP_LOGE(TAG, "Nextion OTA: Write error!");
        return false;
    }

    s_total_sent += len;

    // Log progress every 1MB
    if (s_total_sent - s_last_progress_log >= 1024 * 1024) {
        ESP_LOGW(TAG, "Nextion OTA: Sent %d KB...", s_total_sent / 1024);
        s_last_progress_log = s_total_sent;
    }

    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(10000));
    return true;
#else
    // ESPNexUpload-style: wait for ACK per 4096 bytes
    uint8_t buf[64];

    // Write all data byte by byte
    for (size_t i = 0; i < len; i++) {
        int written = uart_write_bytes(NEXTION_UART_NUM, (const char *)&data[i], 1);
        if (written != 1) {
            ESP_LOGE(TAG, "Nextion OTA: Write error at byte %d!", (int)i);
            return false;
        }

        s_sent_packets++;

        // Every 4096 bytes, wait for ACK 0x05
        if (s_sent_packets >= 4096) {
            int timeout_count = 0;
            int response_len;

            while (timeout_count < 8) {
                response_len = recv_nextion_response(buf, sizeof(buf), 500);

                if (response_len > 0 && buf[0] == 0x05) {
                    ESP_LOGW(TAG, "Nextion OTA: Chunk ACK received (0x05)");
                    s_sent_packets = 0;
                    break;
                }

                timeout_count++;

                if (timeout_count >= 8) {
                    ESP_LOGE(TAG, "Nextion OTA: Chunk ACK timeout!");
                    return false;
                }

                vTaskDelay(pdMS_TO_TICKS(100));
            }
        }
    }

    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(1000));
    return true;
#endif
}

// Alternative simpler chunk write (without per-chunk ACK)
bool nextion_upload_write_chunk_simple(const uint8_t *data, size_t len, TickType_t timeout) {
    if (!data || len == 0) return true;

    int written = uart_write_bytes(NEXTION_UART_NUM, (const char *)data, len);
    if (written != (int)len) {
        ESP_LOGE(TAG, "Nextion OTA: Write error!");
        return false;
    }

    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(10000));

    // Don't wait for per-chunk ACK - some devices don't send it
    return true;
}
