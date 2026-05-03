#include "nextion_uart.h"
#include "driver/uart.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <string.h>

#define NEXTION_UART_NUM UART_NUM_2
#define NEXTION_BAUD_RATE 115200
#define RX_BUF_SIZE 1024

static const char *TAG = "NEXTION";
static nextion_touch_cb_t s_touch_cb = NULL;
static nextion_str_cb_t s_str_cb = NULL;

static void dispatch_ascii(uint8_t *data, int *buffer_index) {
    if (*buffer_index <= 0) return;
    data[*buffer_index] = '\0';
    ESP_LOGI(TAG, "String received: %s", (char *)data);
    if (s_str_cb) {
        s_str_cb((char *)data);
    }
    *buffer_index = 0;
}

static void nextion_rx_task(void *arg) {
    uint8_t *data = (uint8_t *) malloc(RX_BUF_SIZE);
    int buffer_index = 0;

    while (1) {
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
                    
                    ESP_LOGI(TAG, "Touch event: Page %d, Component %d, State %d", page, comp, pressed);
                    if (s_touch_cb) {
                        s_touch_cb(page, comp, pressed);
                    }
                } else if (buffer_index >= 5 && data[0] == 0x66) {
                    // Page ID event from Nextion "sendme": 0x66 <page> 0xFF 0xFF 0xFF
                    uint8_t page = data[1];
                    ESP_LOGI(TAG, "Page event: Page %d", page);
                    if (s_touch_cb) {
                        s_touch_cb(page, 0xFF, true);
                    }
                } else if (data[0] >= 0x20 && data[0] <= 0x7E) {
                    // Cek apakah ini string ASCII biasa (dikirim dari printh atau prints)
                    data[buffer_index - 3] = '\0'; // Null terminator menggantikan 0xFF pertama
                    ESP_LOGI(TAG, "String received: %s", (char *)data);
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

    xTaskCreate(nextion_rx_task, "nextion_rx", 4096, NULL, 5, NULL);
    
    ESP_LOGI(TAG, "Nextion UART initialized on TX=%d, RX=%d", tx_pin, rx_pin);
    return true;
}

void nextion_send_cmd(const char *cmd) {
    if (!cmd) return;
    
    int len = strlen(cmd);
    uint8_t *payload = malloc(len + 3);
    if (!payload) return;
    
    memcpy(payload, cmd, len);
    payload[len] = 0xFF;
    payload[len+1] = 0xFF;
    payload[len+2] = 0xFF;
    
    uart_write_bytes(NEXTION_UART_NUM, (const char *)payload, len + 3);
    free(payload);
}
