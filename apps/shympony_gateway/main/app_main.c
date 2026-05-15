#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "driver/gpio.h"
#include "driver/uart.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#define SHYMPONY_UART_PORT UART_NUM_2
#define SHYMPONY_UART_TX_GPIO GPIO_NUM_17
#define SHYMPONY_UART_RX_GPIO GPIO_NUM_16
#define SHYMPONY_UART_BAUD 115200
#define SHYMPONY_UART_RX_BUF 2048
#define SHYMPONY_UART_TX_BUF 1024
#define SHYMPONY_RX_TASK_STACK 4096
#define SHYMPONY_CONSOLE_TASK_STACK 4096
#define SHYMPONY_READ_CHUNK 128
#define SHYMPONY_WATCHDOG_GPIO GPIO_NUM_14
#define SHYMPONY_WATCHDOG_PULSE_HIGH_MS 5
#define SHYMPONY_WATCHDOG_PULSE_PERIOD_MS 1000
#define SHYMPONY_POWER_LATCH_GPIO GPIO_NUM_0
#define SHYMPONY_POWER_LATCH_ACTIVE_LEVEL 1
#define ASH_CAN 0x1A
#define ASH_XON 0x11
#define ASH_WAKE 0xFF
#define ASH_FLAG 0x7E
#define ASH_RSTACK_CONTROL 0xC1

static const char *TAG = "shympony_gateway";
static gpio_num_t s_uart_tx_gpio = SHYMPONY_UART_TX_GPIO;
static gpio_num_t s_uart_rx_gpio = SHYMPONY_UART_RX_GPIO;
static uint32_t s_sm011_frame_count = 0;
static uint8_t s_sm011_last_frame[256];
static int s_sm011_last_frame_len = 0;
static bool s_ash_parse_enabled = false;

static bool parse_hex_bytes(const char *text, uint8_t *out, size_t out_max, size_t *out_len);
static bool shympony_send_frame_with_checksum(const char *text);

static void shympony_watchdog_task(void *arg) {
    while (1) {
        gpio_set_level(SHYMPONY_WATCHDOG_GPIO, 1);
        vTaskDelay(pdMS_TO_TICKS(SHYMPONY_WATCHDOG_PULSE_HIGH_MS));
        gpio_set_level(SHYMPONY_WATCHDOG_GPIO, 0);
        vTaskDelay(pdMS_TO_TICKS(SHYMPONY_WATCHDOG_PULSE_PERIOD_MS -
                                 SHYMPONY_WATCHDOG_PULSE_HIGH_MS));
    }
}

static void shympony_power_hold_init(void) {
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << SHYMPONY_WATCHDOG_GPIO) |
                        (1ULL << SHYMPONY_POWER_LATCH_GPIO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&io_conf));
    ESP_ERROR_CHECK(gpio_set_level(SHYMPONY_POWER_LATCH_GPIO, SHYMPONY_POWER_LATCH_ACTIVE_LEVEL));
    ESP_ERROR_CHECK(gpio_set_level(SHYMPONY_WATCHDOG_GPIO, 0));
    xTaskCreate(shympony_watchdog_task, "shympony_wdt", 2048, NULL, 12, NULL);
    ESP_LOGI(TAG, "power hold GPIO%d=%d, watchdog GPIO%d pulse %d ms every %d ms",
             SHYMPONY_POWER_LATCH_GPIO, SHYMPONY_POWER_LATCH_ACTIVE_LEVEL,
             SHYMPONY_WATCHDOG_GPIO, SHYMPONY_WATCHDOG_PULSE_HIGH_MS,
             SHYMPONY_WATCHDOG_PULSE_PERIOD_MS);
}

static void print_bytes(const char *prefix, const uint8_t *data, int len) {
    char hex[(SHYMPONY_READ_CHUNK * 3) + 1];
    char ascii[SHYMPONY_READ_CHUNK + 1];
    int hex_pos = 0;

    for (int i = 0; i < len; i++) {
        hex_pos += snprintf(hex + hex_pos, sizeof(hex) - hex_pos, "%02X ", data[i]);
        ascii[i] = isprint(data[i]) ? (char)data[i] : '.';
    }
    ascii[len] = '\0';

    ESP_LOGI(TAG, "%s len=%d hex=[%s] ascii=[%s]", prefix, len, hex, ascii);
}

static esp_err_t shympony_uart_send(const uint8_t *data, size_t len) {
    int written = uart_write_bytes(SHYMPONY_UART_PORT, data, len);
    if (written < 0 || (size_t)written != len) {
        ESP_LOGE(TAG, "uart_write_bytes failed, written=%d expected=%u", written, (unsigned)len);
        return ESP_FAIL;
    }
    print_bytes("TX", data, (int)len);
    return ESP_OK;
}

static uint8_t shympony_xor_checksum(const uint8_t *data, size_t len) {
    uint8_t checksum = 0;
    for (size_t i = 0; i < len; i++) {
        checksum ^= data[i];
    }
    return checksum;
}

static void shympony_parse_ash_frame(const uint8_t *data, int len) {
    static uint8_t frame[160];
    static int frame_len = 0;
    static bool escaped = false;

    for (int i = 0; i < len; i++) {
        uint8_t b = data[i];

        if (b == ASH_CAN) {
            frame_len = 0;
            escaped = false;
            ESP_LOGI(TAG, "ASH CAN received, discarding partial frame");
            continue;
        }

        if (b == 0x7D) {
            escaped = true;
            continue;
        }

        if (escaped) {
            b ^= 0x20;
            escaped = false;
        }

        if (b == ASH_FLAG) {
            if (frame_len > 0) {
                print_bytes("ASH frame", frame, frame_len);
                if (frame[0] == ASH_RSTACK_CONTROL && frame_len >= 5) {
                    ESP_LOGI(TAG, "ASH RSTACK detected: version=0x%02X reset_code=0x%02X",
                             frame[1], frame[2]);
                } else if ((frame[0] & 0xE0) == 0x80) {
                    ESP_LOGI(TAG, "ASH ACK/NAK-style control=0x%02X", frame[0]);
                } else {
                    ESP_LOGI(TAG, "ASH frame control=0x%02X", frame[0]);
                }
            }
            frame_len = 0;
            escaped = false;
            continue;
        }

        if (b == ASH_XON || b == 0x13) {
            continue;
        }

        if (frame_len < (int)sizeof(frame)) {
            frame[frame_len++] = b;
        } else {
            ESP_LOGW(TAG, "ASH frame too long, discarding");
            frame_len = 0;
            escaped = false;
        }
    }
}

static void shympony_parse_sm011_candidate_frame(const uint8_t *data, int len) {
    static uint8_t frame[256];
    static int frame_len = 0;
    static int expected_len = 0;

    for (int i = 0; i < len; i++) {
        uint8_t b = data[i];

        if (frame_len == 0) {
            if (b != 0xFE) {
                continue;
            }
            frame[frame_len++] = b;
            expected_len = 0;
            continue;
        }

        if (b == 0xFE) {
            ESP_LOGW(TAG, "SM-011 candidate restarted before complete frame");
            frame[0] = b;
            frame_len = 1;
            expected_len = 0;
            continue;
        }

        frame[frame_len++] = b;
        if (frame_len == 2) {
            expected_len = frame[1];
            if (expected_len < 4 || expected_len > (int)sizeof(frame)) {
                ESP_LOGW(TAG, "SM-011 invalid length byte: %d", expected_len);
                frame_len = 0;
                expected_len = 0;
            }
        }

        if (expected_len > 0 && frame_len == expected_len) {
            uint8_t fcs = shympony_xor_checksum(frame, frame_len - 1);
            int payload_len = frame_len - 5;
            uint8_t result = payload_len > 0 ? frame[frame_len - 2] : 0;
            s_sm011_frame_count++;
            memcpy(s_sm011_last_frame, frame, frame_len);
            s_sm011_last_frame_len = frame_len;
            print_bytes("SM-011 candidate", frame, frame_len);
            ESP_LOGI(TAG,
                     "SM-011 decode: count=%lu len=%u cmd=0x%02X sub=0x%02X payload_len=%d "
                     "p0=0x%02X p1=0x%02X p2=0x%02X result=0x%02X "
                     "fcs_calc=0x%02X fcs_rx=0x%02X %s",
                     (unsigned long)s_sm011_frame_count, frame[1], frame[2], frame[3], payload_len,
                     payload_len > 0 ? frame[4] : 0,
                     payload_len > 1 ? frame[5] : 0,
                     payload_len > 2 ? frame[6] : 0,
                     result,
                     fcs, frame[frame_len - 1],
                     fcs == frame[frame_len - 1] ? "OK" : "BAD");
            frame_len = 0;
            expected_len = 0;
        } else if (frame_len >= (int)sizeof(frame)) {
            ESP_LOGW(TAG, "SM-011 frame buffer overflow, discarding");
            frame_len = 0;
            expected_len = 0;
        }
    }
}

static void shympony_print_sm011_status(void) {
    ESP_LOGI(TAG, "SM-011 frames seen: %lu", (unsigned long)s_sm011_frame_count);
    if (s_sm011_last_frame_len > 0) {
        print_bytes("SM-011 last frame", s_sm011_last_frame, s_sm011_last_frame_len);
    } else {
        ESP_LOGI(TAG, "SM-011 last frame: none");
    }
}

static void shympony_send_sm011_echo_last(void) {
    if (s_sm011_last_frame_len <= 0) {
        ESP_LOGW(TAG, "no SM-011 frame captured yet");
        return;
    }
    ESP_LOGI(TAG, "echoing last SM-011 frame exactly");
    shympony_uart_send(s_sm011_last_frame, s_sm011_last_frame_len);
}

static void shympony_send_sm011_status_query(void) {
    ESP_LOGI(TAG, "sending SM-011 candidate status/query frame");
    shympony_send_frame_with_checksum("FE 0D 01 00 02 00 00 00 00 01 01 11");
}

static void shympony_send_sm011_query_variant(int variant) {
    static const char *queries[] = {
        "FE 0B 01 00 02 00 00 00 00 80",
        "FE 0D 01 00 02 00 00 00 00 01 01 11",
        "FE 0D 01 00 02 00 00 00 00 00 00 00",
        "FE 0D 02 00 02 00 00 00 00 01 01 11",
        "FE 0D 03 00 02 00 00 00 00 01 01 11",
        "FE 0D 01 00 00 00 00 00 00 01 01 11",
        "FE 0D 01 00 01 00 00 00 00 01 01 11",
    };
    int count = (int)(sizeof(queries) / sizeof(queries[0]));

    if (variant < 0 || variant >= count) {
        ESP_LOGW(TAG, "query variant must be 0..%d", count - 1);
        return;
    }

    ESP_LOGI(TAG, "sending SM-011 query variant %d", variant);
    shympony_send_frame_with_checksum(queries[variant]);
}

static void shympony_send_sm011_request(uint8_t cmd, uint8_t p0, uint8_t p1, uint8_t p2) {
    uint8_t frame[] = {
        0xFE, 0x0D, cmd, 0x00,
        p0, p1, p2, 0x00,
        0x00, 0x01, 0x01, 0x11,
        0x00,
    };

    frame[sizeof(frame) - 1] = shympony_xor_checksum(frame, sizeof(frame) - 1);
    ESP_LOGI(TAG, "sending SM-011 request cmd=0x%02X p0=0x%02X p1=0x%02X p2=0x%02X",
             cmd, p0, p1, p2);
    shympony_uart_send(frame, sizeof(frame));
}

static void shympony_send_sm011_built_frame(uint8_t cmd, uint8_t sub, const uint8_t *payload, int payload_len) {
    uint8_t frame[128];
    int frame_len = payload_len + 5;

    if (payload_len < 0 || frame_len > (int)sizeof(frame)) {
        ESP_LOGW(TAG, "SM-011 payload too long");
        return;
    }

    frame[0] = 0xFE;
    frame[1] = (uint8_t)frame_len;
    frame[2] = cmd;
    frame[3] = sub;
    if (payload_len > 0) {
        memcpy(&frame[4], payload, payload_len);
    }
    frame[frame_len - 1] = shympony_xor_checksum(frame, frame_len - 1);

    ESP_LOGI(TAG, "sending SM-011 built frame cmd=0x%02X sub=0x%02X payload_len=%d",
             cmd, sub, payload_len);
    shympony_uart_send(frame, frame_len);
}

static void shympony_scan_sm011_commands(uint8_t first_cmd, uint8_t last_cmd, uint8_t p0) {
    if (last_cmd < first_cmd) {
        ESP_LOGW(TAG, "invalid command range");
        return;
    }

    for (uint8_t cmd = first_cmd; cmd <= last_cmd; cmd++) {
        shympony_send_sm011_request(cmd, p0, 0x00, 0x00);
        vTaskDelay(pdMS_TO_TICKS(700));
        if (cmd == 0xFF) {
            break;
        }
    }
}

static void shympony_scan_sm011_subs(uint8_t cmd, uint8_t first_sub, uint8_t last_sub) {
    const uint8_t payload[] = {0x02, 0x00, 0x00, 0x00, 0x00, 0x01, 0x01, 0x11};

    if (last_sub < first_sub) {
        ESP_LOGW(TAG, "invalid sub range");
        return;
    }

    for (uint8_t sub = first_sub; sub <= last_sub; sub++) {
        shympony_send_sm011_built_frame(cmd, sub, payload, sizeof(payload));
        vTaskDelay(pdMS_TO_TICKS(700));
        if (sub == 0xFF) {
            break;
        }
    }
}

static void shympony_scan_sm011_p0(uint8_t cmd, uint8_t first_p0, uint8_t last_p0) {
    if (last_p0 < first_p0) {
        ESP_LOGW(TAG, "invalid p0 range");
        return;
    }

    for (uint8_t p0 = first_p0; p0 <= last_p0; p0++) {
        shympony_send_sm011_request(cmd, p0, 0x00, 0x00);
        vTaskDelay(pdMS_TO_TICKS(700));
        if (p0 == 0xFF) {
            break;
        }
    }
}

static void shympony_scan_sm011_p1(uint8_t cmd, uint8_t p0, uint8_t first_p1, uint8_t last_p1) {
    if (last_p1 < first_p1) {
        ESP_LOGW(TAG, "invalid p1 range");
        return;
    }

    for (uint8_t p1 = first_p1; p1 <= last_p1; p1++) {
        shympony_send_sm011_request(cmd, p0, p1, 0x00);
        vTaskDelay(pdMS_TO_TICKS(700));
        if (p1 == 0xFF) {
            break;
        }
    }
}

static void shympony_scan_sm011_p2(uint8_t cmd, uint8_t p0, uint8_t p1, uint8_t first_p2, uint8_t last_p2) {
    if (last_p2 < first_p2) {
        ESP_LOGW(TAG, "invalid p2 range");
        return;
    }

    for (uint8_t p2 = first_p2; p2 <= last_p2; p2++) {
        shympony_send_sm011_request(cmd, p0, p1, p2);
        vTaskDelay(pdMS_TO_TICKS(700));
        if (p2 == 0xFF) {
            break;
        }
    }
}

static void shympony_scan_sm011_queries(void) {
    for (int i = 0; i < 7; i++) {
        shympony_send_sm011_query_variant(i);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
}

static bool shympony_send_frame_with_checksum(const char *text) {
    uint8_t bytes[128];
    size_t len = 0;

    if (!parse_hex_bytes(text, bytes, sizeof(bytes) - 1, &len)) {
        return false;
    }
    if (len < 3 || bytes[0] != 0xFE) {
        ESP_LOGW(TAG, "frame must start with FE and include a length byte");
        return false;
    }
    if (bytes[1] != len + 1) {
        ESP_LOGW(TAG, "fixing frame length byte from %u to %u", bytes[1], (unsigned)(len + 1));
        bytes[1] = len + 1;
    }
    bytes[len] = shympony_xor_checksum(bytes, len);
    return shympony_uart_send(bytes, len + 1) == ESP_OK;
}

static void shympony_send_ash_cancel(void) {
    const uint8_t can[] = {ASH_CAN};
    ESP_LOGI(TAG, "sending ASH CAN/cancel byte");
    shympony_uart_send(can, sizeof(can));
}

static void shympony_send_ash_wake(void) {
    const uint8_t wake[] = {ASH_WAKE};
    ESP_LOGI(TAG, "sending ASH WAKE byte");
    shympony_uart_send(wake, sizeof(wake));
}

static void shympony_send_ash_reset(void) {
    const uint8_t rst[] = {0xC0, 0x38, 0xBC, ASH_FLAG};
    ESP_LOGI(TAG, "sending ASH RST frame, expecting RSTACK");
    shympony_uart_send(rst, sizeof(rst));
}

static void shympony_send_probe(void) {
    shympony_send_ash_wake();
    vTaskDelay(pdMS_TO_TICKS(100));
    shympony_send_ash_cancel();
    vTaskDelay(pdMS_TO_TICKS(100));
    shympony_send_ash_reset();
    vTaskDelay(pdMS_TO_TICKS(500));

    /*
     * XON is harmless for many UART protocols and can wake an ASH peer that is
     * flow-controlled. Real Zigbee commands should only be added after the
     * module's host protocol is identified from RX logs.
     */
    const uint8_t xon[] = {ASH_XON};
    ESP_LOGI(TAG, "sending XON probe");
    shympony_uart_send(xon, sizeof(xon));
}

static void shympony_scan_baudrates(void) {
    const int bauds[] = {115200, 57600, 38400, 19200, 9600};

    for (int i = 0; i < (int)(sizeof(bauds) / sizeof(bauds[0])); i++) {
        ESP_ERROR_CHECK(uart_set_baudrate(SHYMPONY_UART_PORT, bauds[i]));
        ESP_LOGI(TAG, "scan: baud=%d, sending ASH probe", bauds[i]);
        shympony_send_probe();
        vTaskDelay(pdMS_TO_TICKS(1500));
    }
    ESP_LOGI(TAG, "scan complete");
}

static int hex_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static bool parse_hex_bytes(const char *text, uint8_t *out, size_t out_max, size_t *out_len) {
    size_t len = 0;
    int high = -1;

    for (const char *p = text; *p; p++) {
        if (isspace((unsigned char)*p) || *p == ':' || *p == '-' || *p == ',') {
            continue;
        }
        if (*p == 'x' || *p == 'X') {
            continue;
        }

        int v = hex_value(*p);
        if (v < 0) {
            return false;
        }

        if (high < 0) {
            high = v;
        } else {
            if (len >= out_max) {
                return false;
            }
            out[len++] = (uint8_t)((high << 4) | v);
            high = -1;
        }
    }

    if (high >= 0) {
        return false;
    }

    *out_len = len;
    return len > 0;
}

static void trim_line(char *line) {
    size_t len = strlen(line);
    while (len > 0 && (line[len - 1] == '\r' || line[len - 1] == '\n' || isspace((unsigned char)line[len - 1]))) {
        line[--len] = '\0';
    }
}

static void print_help(void) {
    printf("\nShympony Gateway commands:\n");
    printf("  help          show commands\n");
    printf("  baud <rate>   set UART baud, example: baud 9600 or baud 115200\n");
    printf("  pins <tx> <rx> set UART pins, example: pins 17 16\n");
    printf("  level         print current GPIO levels\n");
    printf("  smstat        print SM-011 frame counters\n");
    printf("  smecho        echo the last valid SM-011 frame\n");
    printf("  smquery       send candidate SM-011 status/query frame\n");
    printf("  smq <n>       send SM-011 query variant 0..6\n");
    printf("  smscan        send SM-011 query variants 0..6\n");
    printf("  smreq <cmd> <p0> [p1] [p2] send generic SM-011 request bytes\n");
    printf("  smsend <cmd> <sub> [payload...] build SM-011 frame\n");
    printf("  smsubscan <cmd> <first> <last> scan sub values\n");
    printf("  smcmdscan <first> <last> <p0> scan SM-011 command ids\n");
    printf("  smp0scan <cmd> <first> <last> scan p0 values for one command\n");
    printf("  smp1scan <cmd> <p0> <first> <last> scan p1 values\n");
    printf("  smp2scan <cmd> <p0> <p1> <first> <last> scan p2 values\n");
    printf("  ashparse <0|1> enable or disable ASH parser logs\n");
    printf("  wake          send ASH wake byte: FF\n");
    printf("  can           send ASH cancel byte: 1A\n");
    printf("  rst           send ASH RST frame: C0 38 BC 7E\n");
    printf("  probe         send reset plus safe discovery bytes\n");
    printf("  scan          probe common baudrates\n");
    printf("  hex <bytes>   send raw hex, example: hex 1A or hex 11 22 33\n");
    printf("  frame <bytes> send FE frame and append XOR checksum automatically\n");
    printf("  str <text>    send raw ASCII text\n\n");
}

static bool parse_baud_rate(const char *text, int *baud_out) {
    char *end = NULL;
    long baud = strtol(text, &end, 10);
    while (end && isspace((unsigned char)*end)) {
        end++;
    }
    if (!end || *end != '\0' || baud < 1200 || baud > 921600) {
        return false;
    }
    *baud_out = (int)baud;
    return true;
}

static bool parse_two_ints(const char *text, int *a_out, int *b_out) {
    char *end = NULL;
    long a = strtol(text, &end, 10);
    if (end == text) {
        return false;
    }
    while (end && isspace((unsigned char)*end)) {
        end++;
    }
    char *second = end;
    long b = strtol(second, &end, 10);
    if (end == second) {
        return false;
    }
    while (end && isspace((unsigned char)*end)) {
        end++;
    }
    if (!end || *end != '\0' || a < 0 || a > 39 || b < 0 || b > 39) {
        return false;
    }
    *a_out = (int)a;
    *b_out = (int)b;
    return true;
}

static int parse_hexish_ints(const char *text, uint8_t *out, int max_count) {
    int count = 0;
    const char *p = text;

    while (*p && count < max_count) {
        while (*p && isspace((unsigned char)*p)) {
            p++;
        }
        if (!*p) {
            break;
        }

        char *end = NULL;
        long value = strtol(p, &end, 0);
        if (end == p || value < 0 || value > 255) {
            return -1;
        }

        out[count++] = (uint8_t)value;
        p = end;
    }

    while (*p && isspace((unsigned char)*p)) {
        p++;
    }
    return *p ? -1 : count;
}

static void shympony_print_levels(void) {
    ESP_LOGI(TAG, "levels: uart_tx_gpio%d=%d uart_rx_gpio%d=%d watchdog_gpio%d=%d power_gpio%d=%d",
             s_uart_tx_gpio, gpio_get_level(s_uart_tx_gpio),
             s_uart_rx_gpio, gpio_get_level(s_uart_rx_gpio),
             SHYMPONY_WATCHDOG_GPIO, gpio_get_level(SHYMPONY_WATCHDOG_GPIO),
             SHYMPONY_POWER_LATCH_GPIO, gpio_get_level(SHYMPONY_POWER_LATCH_GPIO));
}

static void shympony_set_uart_pins(gpio_num_t tx_gpio, gpio_num_t rx_gpio) {
    ESP_ERROR_CHECK(uart_set_pin(SHYMPONY_UART_PORT, tx_gpio, rx_gpio,
                                 UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE));
    s_uart_tx_gpio = tx_gpio;
    s_uart_rx_gpio = rx_gpio;
    ESP_LOGI(TAG, "UART pins changed: TX=%d RX=%d", s_uart_tx_gpio, s_uart_rx_gpio);
    shympony_print_levels();
}

static void console_task(void *arg) {
    char line[256];

    print_help();
    while (1) {
        if (!fgets(line, sizeof(line), stdin)) {
            vTaskDelay(pdMS_TO_TICKS(1000));
            clearerr(stdin);
            continue;
        }

        trim_line(line);
        if (line[0] == '\0') {
            continue;
        }

        if (strcmp(line, "help") == 0) {
            print_help();
        } else if (strncmp(line, "baud ", 5) == 0) {
            int baud = 0;
            if (!parse_baud_rate(line + 5, &baud)) {
                ESP_LOGW(TAG, "invalid baudrate");
                continue;
            }
            ESP_ERROR_CHECK(uart_set_baudrate(SHYMPONY_UART_PORT, baud));
            ESP_LOGI(TAG, "UART baudrate changed to %d", baud);
        } else if (strncmp(line, "pins ", 5) == 0) {
            int tx_gpio = 0;
            int rx_gpio = 0;
            if (!parse_two_ints(line + 5, &tx_gpio, &rx_gpio)) {
                ESP_LOGW(TAG, "invalid pins input, example: pins 17 16");
                continue;
            }
            shympony_set_uart_pins((gpio_num_t)tx_gpio, (gpio_num_t)rx_gpio);
        } else if (strcmp(line, "level") == 0) {
            shympony_print_levels();
        } else if (strcmp(line, "smstat") == 0) {
            shympony_print_sm011_status();
        } else if (strcmp(line, "smecho") == 0) {
            shympony_send_sm011_echo_last();
        } else if (strcmp(line, "smquery") == 0) {
            shympony_send_sm011_status_query();
        } else if (strncmp(line, "smq ", 4) == 0) {
            int variant = atoi(line + 4);
            shympony_send_sm011_query_variant(variant);
        } else if (strcmp(line, "smscan") == 0) {
            shympony_scan_sm011_queries();
        } else if (strncmp(line, "smreq ", 6) == 0) {
            uint8_t args[4] = {0};
            int count = parse_hexish_ints(line + 6, args, 4);
            if (count < 2) {
                ESP_LOGW(TAG, "usage: smreq <cmd> <p0> [p1] [p2]");
                continue;
            }
            shympony_send_sm011_request(args[0], args[1], args[2], args[3]);
        } else if (strncmp(line, "smsend ", 7) == 0) {
            uint8_t args[64] = {0};
            int count = parse_hexish_ints(line + 7, args, 64);
            if (count < 2) {
                ESP_LOGW(TAG, "usage: smsend <cmd> <sub> [payload...]");
                continue;
            }
            shympony_send_sm011_built_frame(args[0], args[1], &args[2], count - 2);
        } else if (strncmp(line, "smsubscan ", 10) == 0) {
            uint8_t args[3] = {0};
            int count = parse_hexish_ints(line + 10, args, 3);
            if (count != 3) {
                ESP_LOGW(TAG, "usage: smsubscan <cmd> <first> <last>");
                continue;
            }
            shympony_scan_sm011_subs(args[0], args[1], args[2]);
        } else if (strncmp(line, "smcmdscan ", 10) == 0) {
            uint8_t args[3] = {0};
            int count = parse_hexish_ints(line + 10, args, 3);
            if (count != 3) {
                ESP_LOGW(TAG, "usage: smcmdscan <first> <last> <p0>");
                continue;
            }
            shympony_scan_sm011_commands(args[0], args[1], args[2]);
        } else if (strncmp(line, "smp0scan ", 9) == 0) {
            uint8_t args[3] = {0};
            int count = parse_hexish_ints(line + 9, args, 3);
            if (count != 3) {
                ESP_LOGW(TAG, "usage: smp0scan <cmd> <first> <last>");
                continue;
            }
            shympony_scan_sm011_p0(args[0], args[1], args[2]);
        } else if (strncmp(line, "smp1scan ", 9) == 0) {
            uint8_t args[4] = {0};
            int count = parse_hexish_ints(line + 9, args, 4);
            if (count != 4) {
                ESP_LOGW(TAG, "usage: smp1scan <cmd> <p0> <first> <last>");
                continue;
            }
            shympony_scan_sm011_p1(args[0], args[1], args[2], args[3]);
        } else if (strncmp(line, "smp2scan ", 9) == 0) {
            uint8_t args[5] = {0};
            int count = parse_hexish_ints(line + 9, args, 5);
            if (count != 5) {
                ESP_LOGW(TAG, "usage: smp2scan <cmd> <p0> <p1> <first> <last>");
                continue;
            }
            shympony_scan_sm011_p2(args[0], args[1], args[2], args[3], args[4]);
        } else if (strncmp(line, "ashparse ", 9) == 0) {
            uint8_t args[1] = {0};
            int count = parse_hexish_ints(line + 9, args, 1);
            if (count != 1) {
                ESP_LOGW(TAG, "usage: ashparse <0|1>");
                continue;
            }
            s_ash_parse_enabled = args[0] != 0;
            ESP_LOGI(TAG, "ASH parser %s", s_ash_parse_enabled ? "enabled" : "disabled");
        } else if (strcmp(line, "wake") == 0) {
            shympony_send_ash_wake();
        } else if (strcmp(line, "can") == 0) {
            shympony_send_ash_cancel();
        } else if (strcmp(line, "rst") == 0) {
            shympony_send_ash_reset();
        } else if (strcmp(line, "probe") == 0) {
            shympony_send_probe();
        } else if (strcmp(line, "scan") == 0) {
            shympony_scan_baudrates();
        } else if (strncmp(line, "hex ", 4) == 0) {
            uint8_t bytes[96];
            size_t len = 0;
            if (!parse_hex_bytes(line + 4, bytes, sizeof(bytes), &len)) {
                ESP_LOGW(TAG, "invalid hex input");
                continue;
            }
            shympony_uart_send(bytes, len);
        } else if (strncmp(line, "frame ", 6) == 0) {
            if (!shympony_send_frame_with_checksum(line + 6)) {
                ESP_LOGW(TAG, "invalid frame input");
            }
        } else if (strncmp(line, "str ", 4) == 0) {
            shympony_uart_send((const uint8_t *)(line + 4), strlen(line + 4));
        } else {
            ESP_LOGW(TAG, "unknown command: %s", line);
        }

        printf("shympony> ");
        fflush(stdout);
    }
}

static void rx_task(void *arg) {
    uint8_t data[SHYMPONY_READ_CHUNK];

    while (1) {
        int len = uart_read_bytes(SHYMPONY_UART_PORT, data, sizeof(data), pdMS_TO_TICKS(250));
        if (len > 0) {
            print_bytes("RX", data, len);
            if (s_ash_parse_enabled) {
                shympony_parse_ash_frame(data, len);
            }
            shympony_parse_sm011_candidate_frame(data, len);
        }
    }
}

static esp_err_t shympony_uart_init(void) {
    const uart_config_t uart_config = {
        .baud_rate = SHYMPONY_UART_BAUD,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    ESP_RETURN_ON_ERROR(uart_driver_install(SHYMPONY_UART_PORT, SHYMPONY_UART_RX_BUF,
                                            SHYMPONY_UART_TX_BUF, 0, NULL, 0),
                        TAG, "uart_driver_install failed");
    ESP_RETURN_ON_ERROR(uart_param_config(SHYMPONY_UART_PORT, &uart_config),
                        TAG, "uart_param_config failed");
    ESP_RETURN_ON_ERROR(uart_set_pin(SHYMPONY_UART_PORT, SHYMPONY_UART_TX_GPIO,
                                     SHYMPONY_UART_RX_GPIO, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE),
                        TAG, "uart_set_pin failed");
    s_uart_tx_gpio = SHYMPONY_UART_TX_GPIO;
    s_uart_rx_gpio = SHYMPONY_UART_RX_GPIO;
    return ESP_OK;
}

void app_main(void) {
    shympony_power_hold_init();

    esp_err_t nvs_err = nvs_flash_init();
    if (nvs_err == ESP_ERR_NVS_NO_FREE_PAGES || nvs_err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "NVS init warning: %s", esp_err_to_name(nvs_err));
    }
    esp_ota_mark_app_valid_cancel_rollback();

    ESP_ERROR_CHECK(shympony_uart_init());
    ESP_LOGI(TAG, "SM-011 UART discovery ready: UART%d TX=%d RX=%d baud=%d",
             SHYMPONY_UART_PORT, SHYMPONY_UART_TX_GPIO, SHYMPONY_UART_RX_GPIO, SHYMPONY_UART_BAUD);

    xTaskCreate(rx_task, "shympony_rx", SHYMPONY_RX_TASK_STACK, NULL, 10, NULL);
    xTaskCreate(console_task, "shympony_console", SHYMPONY_CONSOLE_TASK_STACK, NULL, 5, NULL);

    printf("shympony> ");
    fflush(stdout);

    while (1) {
        vTaskDelay(pdMS_TO_TICKS(60000));
    }
}
