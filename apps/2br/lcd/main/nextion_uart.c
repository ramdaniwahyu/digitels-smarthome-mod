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
static size_t s_sent_packets = 0;  // Track packets sent since last ACK
static size_t s_expected_size = 0;   // Expected total size for upload
static bool s_upload_prepared = false;

// Detected baudrate from init sequence
static int s_detected_baudrate = 0;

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
            // Check for Nextion standard terminator: 0xFF 0xFF 0xFF
            // We need at least 3 bytes BEFORE current position
            if (buffer_index >= 3 &&
                data[buffer_index] == 0xFF &&
                data[buffer_index - 1] == 0xFF &&
                data[buffer_index - 2] == 0xFF) {

                int str_len = buffer_index - 2; // Length before terminator
                uint8_t first_byte = data[0];

                if (str_len >= 3 && first_byte == 0x65) {
                    // Touch event: 0x65 <page> <id> <state> 0xFF 0xFF 0xFF
                    uint8_t page = data[1];
                    uint8_t comp = data[2];
                    bool pressed = (data[3] == 0x01);
                    if (s_touch_cb) s_touch_cb(page, comp, pressed);
                } else if (str_len >= 1 && first_byte == 0x66) {
                    // Page ID event: 0x66 <page> 0xFF 0xFF 0xFF
                    uint8_t page = data[1];
                    if (s_touch_cb) s_touch_cb(page, 0xFF, true);
                } else if (str_len > 0 && first_byte >= 0x20 && first_byte <= 0x7E) {
                    // String data - null terminate before 0xFF
                    data[buffer_index - 2] = '\0';
                    if (s_str_cb) s_str_cb((char*)data);
                }
                buffer_index = 0;
                continue;
            }

            // Check for newline terminator (\r or \n)
            if (buffer_index > 0 && (data[buffer_index] == '\n' || data[buffer_index] == '\r')) {
                data[buffer_index] = '\0';
                if (s_str_cb) s_str_cb((char*)data);
                buffer_index = 0;
                continue;
            }

            buffer_index++;

            if (buffer_index >= RX_BUF_SIZE) {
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
    return true;
}

void nextion_send_cmd(const char *cmd) {
    if (!cmd) return;
    // Use longer timeout (100ms) to handle OTA ACK waiting periods
    if (s_uart_mutex && xSemaphoreTake(s_uart_mutex, pdMS_TO_TICKS(100)) != pdTRUE) {
        ESP_LOGW(TAG, "NextionCmd: mutex timeout, cmd='%s' dropped", cmd);
        return;
    }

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

// ============================================================================
// Nextion OTA Upload - ESPNexUpload Compatible Sequence
// Based on: https://github.com/Nredor/ESPNexUpload
// Using baudrate 115200 (same as successful Arduino code)
// ============================================================================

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
// Used in init sequence only
static void send_empty_with_null_head(void) {
    uint8_t null_head = 0x00;
    uint8_t ff[3] = {0xFF, 0xFF, 0xFF};
    uart_write_bytes(NEXTION_UART_NUM, (const char *)&null_head, 1);
    uart_write_bytes(NEXTION_UART_NUM, (const char *)ff, 3);
    uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(100));
}

// ESPNexUpload's char array ends at 0x00, so this sends only two 0xFF bytes.
// Used in baudrate detection sequence
static void send_two_ff(void) {
    uint8_t data[2] = {0xFF, 0xFF};
    uart_flush_input(NEXTION_UART_NUM);
    uart_write_bytes(NEXTION_UART_NUM, (const char *)data, sizeof(data));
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

// Match ESPNexUpload's baudrate probe, including its two-byte FF separator.
static bool nextion_search_baudrate(int baud_rate) {
    uint8_t first_response[128];
    uint8_t response[128];

    ESP_LOGW(TAG, "Nextion: probing baudrate %d", baud_rate);
    if (uart_set_baudrate(NEXTION_UART_NUM, baud_rate) != ESP_OK) {
        ESP_LOGE(TAG, "Nextion: failed to set baudrate %d", baud_rate);
        return false;
    }
    uart_flush_input(NEXTION_UART_NUM);

    if (!send_nextion_cmd("DRAKJHSUYDGBNCJHGJKSHBDN")) {
        return false;
    }
    send_empty_with_null_head();
    int first_len = recv_nextion_response(first_response, sizeof(first_response), 500);

    if (!send_nextion_cmd("connect")) {
        return false;
    }
    recv_nextion_response(response, sizeof(response), 500);

    vTaskDelay(pdMS_TO_TICKS(110));
    send_two_ff();
    if (!send_nextion_cmd("connect")) {
        return false;
    }
    int response_len = recv_nextion_response(response, sizeof(response), 500);

    bool found = response_contains_string(response, response_len, "comok") ||
                 (response_len > 0 && response[0] == 0x1A) ||
                 (first_len > 0 && first_response[0] == 0x1A);
    if (found) {
        ESP_LOGW(TAG, "Nextion: detected baudrate %d", baud_rate);
    }
    return found;
}

static bool nextion_echo_test(const char *text) {
    char command[64];
    uint8_t response[128];
    int length = snprintf(command, sizeof(command), "print \"%s\"", text);
    if (length < 0 || length >= (int)sizeof(command) || !send_nextion_cmd(command)) {
        return false;
    }

    int response_len = recv_nextion_response(response, sizeof(response), 500);
    if (!response_contains_string(response, response_len, text)) {
        ESP_LOGE(TAG, "Nextion: echo '%s' failed (response_len=%d)", text, response_len);
        for (int i = 0; i < response_len && i < 32; i++) {
            ESP_LOGE(TAG, "Nextion: echo response[%d]=0x%02X", i, response[i]);
        }
        return false;
    }
    return true;
}

// Full connection preparation - matches Gateway LCD exactly
static bool nextion_prepare_connection(int *detected_baudrate) {
    static const int baudrates[] = {921600, 115200, 57600, 38400, 19200, 9600, 4800, 2400};
    int detected = 0;

    ESP_LOGW(TAG, "Nextion: searching display baudrate");
    for (size_t i = 0; i < sizeof(baudrates) / sizeof(baudrates[0]); i++) {
        if (nextion_search_baudrate(baudrates[i])) {
            detected = baudrates[i];
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(1500));
    }
    if (detected == 0) {
        ESP_LOGE(TAG, "Nextion: could not detect display baudrate");
        return false;
    }

    vTaskDelay(pdMS_TO_TICKS(100));
    if (!send_nextion_cmd("runmod=2")) {
        ESP_LOGE(TAG, "Nextion: failed to set running mode");
        return false;
    }
    vTaskDelay(pdMS_TO_TICKS(60));

    // Echo test - make it optional for different Nextion models
    if (!nextion_echo_test("mystop_yesABC")) {
        ESP_LOGW(TAG, "Nextion: echo test failed (continuing anyway)");
        // Don't fail - some Nextion models don't support echo
    }

    uint8_t response[128];
    // Get sleep - optional command (don't fail if not supported)
    if (send_nextion_cmd("get sleep")) {
        int response_len = recv_nextion_response(response, sizeof(response), 500);
        if (response_len >= 2 && response[0] == 0x71 && response[1] != 0) {
            send_nextion_cmd("sleep=0");
            vTaskDelay(pdMS_TO_TICKS(1000));
        }
    }

    // Get dim - optional command (don't fail if not supported)
    if (send_nextion_cmd("get dim")) {
        int response_len = recv_nextion_response(response, sizeof(response), 500);
        if (response_len >= 2 && response[0] == 0x71 && response[1] == 0) {
            send_nextion_cmd("dim=100");
            vTaskDelay(pdMS_TO_TICKS(15));
        }
    }

    // Second echo test - optional
    if (!nextion_echo_test("ABC")) {
        ESP_LOGW(TAG, "Nextion: second echo test failed (continuing anyway)");
    }

    *detected_baudrate = detected;
    return true;
}

// Wait for ACK byte (0x05) from Nextion
static bool wait_for_ack_byte(uint8_t expected_ack, int timeout_ms) {
    uint8_t buf[64];
    int64_t start = esp_timer_get_time() / 1000;
    int64_t deadline = start + timeout_ms;

    while (esp_timer_get_time() / 1000 < deadline) {
        int len = uart_read_bytes(NEXTION_UART_NUM, buf, sizeof(buf), pdMS_TO_TICKS(10));
        for (int i = 0; i < len; i++) {
            if (buf[i] == expected_ack) {
                ESP_LOGW(TAG, "Nextion: ACK 0x%02X received!", expected_ack);
                return true;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    ESP_LOGW(TAG, "Nextion: ACK timeout (expected 0x%02X)", expected_ack);
    return false;
}

// ESPNexUpload-style initialization sequence
// EXACT match to ESPNexUpload library from Arduino
// KEY: Most commands use NO 0x00 prefix, only empty "" uses 0x00 prefix
// Main upload command sender (ESPNexUpload style)
// EXACT match to Gateway LCD
// KEY: "00" and "whmi-wri" use NO 0x00 prefix!
// IMPORTANT: whmi-wri is sent at DETECTED baudrate (921600), ACK comes at upload baudrate (115200)
static bool nextion_send_upload_command_esnexupload(
    size_t file_size,
    int baud_rate,
    TickType_t display_baud_timeout,
    TickType_t upload_baud_timeout
) {
    char cmd[64];
    snprintf(cmd, sizeof(cmd), "whmi-wri %u,%d,0", (unsigned)file_size, baud_rate);

    ESP_LOGW(TAG, "=== ESPNexUpload whmi-wri Sequence ===");
    ESP_LOGW(TAG, "Command: '%s' (sent at detected baud %d)", cmd, s_detected_baudrate);
    ESP_LOGW(TAG, "ACK 0x05 will be received at upload baud %d", baud_rate);

    ESP_LOGW(TAG, "Step0: Flushing input buffer before '00'...");
    uart_flush_input(NEXTION_UART_NUM);

    ESP_LOGW(TAG, "Step1: Sending '00' (no 0x00 prefix)...");
    if (!send_nextion_cmd("00")) {
        ESP_LOGE(TAG, "Nextion OTA: failed to send initialization command");
        return false;
    }
    // The library reads this response but does not require an ACK at this stage.
    uint8_t response[128];
    recv_nextion_response(response, sizeof(response), (int)(display_baud_timeout * portTICK_PERIOD_MS));

    ESP_LOGW(TAG, "Step2: Flushing input buffer before whmi-wri...");
    uart_flush_input(NEXTION_UART_NUM);

    ESP_LOGW(TAG, "Step3: Sending whmi-wri at detected baudrate %d...", s_detected_baudrate);
    if (!send_nextion_cmd(cmd)) {
        ESP_LOGE(TAG, "Nextion OTA: failed to send whmi-wri command");
        return false;
    }

    ESP_LOGW(TAG, "Step4: Flushing TX buffer before baudrate switch...");
    if (uart_wait_tx_done(NEXTION_UART_NUM, pdMS_TO_TICKS(1000)) != ESP_OK) {
        ESP_LOGE(TAG, "Nextion OTA: whmi-wri transmission timed out");
        return false;
    }

    // Switch to upload baudrate AFTER whmi-wri is sent
    ESP_LOGW(TAG, "Step5: Switching to upload baudrate %d...", baud_rate);
    if (uart_set_baudrate(NEXTION_UART_NUM, baud_rate) != ESP_OK) {
        ESP_LOGE(TAG, "Nextion OTA: failed to set upload baudrate %d", baud_rate);
        return false;
    }

    ESP_LOGW(TAG, "Step6: Waiting for ACK 0x05 at upload baudrate %d...", baud_rate);
    return wait_for_ack_byte(0x05, (int)(upload_baud_timeout * portTICK_PERIOD_MS));
}

bool nextion_upload_begin(size_t file_size, int baud_rate, TickType_t timeout) {
    // Reset tracking variables
    s_total_sent = 0;
    s_last_progress_log = 0;
    s_detected_baudrate = 0;

    if (file_size == 0 || baud_rate <= 0) {
        ESP_LOGE(TAG, "Nextion OTA: Invalid upload parameters");
        return false;
    }

    ESP_LOGW(TAG, "====================================================");
    ESP_LOGW(TAG, "Nextion OTA: ESPNexUpload-compatible sequence");
    ESP_LOGW(TAG, "Nextion OTA: file_size=%u (%.2f MB)", (unsigned)file_size, (float)file_size/1024/1024);
    ESP_LOGW(TAG, "Nextion OTA: upload_baud=%d", baud_rate);
    ESP_LOGW(TAG, "====================================================");

    // Use Gateway's full prepare_connection (does baudrate detection + verification)
    if (!nextion_prepare_connection(&s_detected_baudrate)) {
        ESP_LOGE(TAG, "Nextion OTA: prepare_connection failed");
        return false;
    }

    // Set upload baudrate for the whmi-wri command
    TickType_t protocol_timeout = pdMS_TO_TICKS(800);
    if (timeout < protocol_timeout) {
        protocol_timeout = timeout;
    }

    // Send the upload command (match Gateway's function signature)
    if (!nextion_send_upload_command_esnexupload(file_size, baud_rate, protocol_timeout, protocol_timeout)) {
        ESP_LOGE(TAG, "Nextion OTA: No ACK 0x05; refusing firmware transfer");
        nextion_end_exclusive();
        return false;
    }

    // Initialize upload tracking
    s_total_sent = 0;
    s_last_progress_log = 0;
    s_sent_packets = 0;
    s_expected_size = file_size;
    s_upload_prepared = true;

    ESP_LOGW(TAG, "Nextion OTA: Ready to send firmware data...");
    return true;
}

// Chunk write WITH per-chunk ACK (EXACTLY matching Gateway LCD)
bool nextion_upload_write_chunk(const uint8_t *data, size_t len, TickType_t timeout) {
    if (!s_upload_prepared || !data || len == 0 || s_total_sent > s_expected_size ||
        len > s_expected_size - s_total_sent) {
        ESP_LOGE(TAG, "Nextion OTA: Invalid chunk or upload state");
        return false;
    }

    size_t offset = 0;
    while (offset < len) {
        size_t packet_remaining = 4096 - s_sent_packets;
        size_t write_len = len - offset;
        if (write_len > packet_remaining) {
            write_len = packet_remaining;
        }

        int written = uart_write_bytes(NEXTION_UART_NUM, (const char *)data + offset, write_len);
        if (written != (int)write_len) {
            ESP_LOGE(TAG, "Nextion OTA: Write error (%d/%d bytes)", written, (int)write_len);
            return false;
        }
        if (uart_wait_tx_done(NEXTION_UART_NUM, timeout) != ESP_OK) {
            ESP_LOGE(TAG, "Nextion OTA: TX timed out");
            return false;
        }

        offset += write_len;
        s_total_sent += write_len;
        s_sent_packets += write_len;
        if (s_total_sent - s_last_progress_log >= 1024 * 1024) {
            ESP_LOGW(TAG, "Nextion OTA: Sent %d KB...", (int)(s_total_sent / 1024));
            s_last_progress_log = s_total_sent;
        }

        if (s_sent_packets == 4096) {  // EXACTLY 4096, not >= (matching Gateway LCD)
            bool ack_received = false;
            for (int attempt = 0; attempt < 8; attempt++) {
                if (wait_for_ack_byte(0x05, 500)) {
                    ack_received = true;
                    s_sent_packets = 0;
                    ESP_LOGW(TAG, "Nextion OTA: Chunk ACK OK (total=%d bytes)", (int)s_total_sent);
                    break;
                }
                ESP_LOGW(TAG, "Nextion OTA: ACK retry %d/8", attempt + 1);
            }
            if (!ack_received) {
                ESP_LOGE(TAG, "Nextion OTA: serial connection lost waiting for packet ACK");
                return false;
            }
        }
    }
    return true;
}

// Finish upload - verify all bytes were sent (matching Gateway LCD)
bool nextion_upload_finish(void) {
    if (!s_upload_prepared || s_total_sent != s_expected_size) {
        ESP_LOGE(TAG, "Nextion OTA: Incomplete transfer (%u/%u bytes)",
                 (unsigned)s_total_sent, (unsigned)s_expected_size);
        return false;
    }
    ESP_LOGW(TAG, "Nextion OTA: Upload complete (%u bytes)", (unsigned)s_total_sent);
    s_upload_prepared = false;
    return true;
}
