#include "rf_receiver.h"

#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#include "esp_err.h"
#include "esp_log.h"
#include "driver/gpio.h"

// Menggunakan API bawaan idf-esp32-rf433
#include "driver/rf_receiver.h"
#include "rf433_types.h"

// Deklarasi manual untuk mengakses pulse parser internal dari library idf-esp32-rf433
typedef struct {
    uint16_t id;
    int sync_clk;
    int bit_clk;
    int code_bits_len;
    bool inverted;
} pulse_parser_config_t;

extern parser_t *pulse_parser_new(const pulse_parser_config_t *config);

#define TAG "RF_WRAP"
#define RF_GPIO GPIO_NUM_25

static QueueHandle_t s_events = NULL;
static rf_event_t s_last_event;
static bool s_has_event = false;

bool rf_receiver_init(void) {
    rf_config_t cfg = {
        .gpio_num = RF_GPIO,
        .pulses_queue_size = 1024,
        .events_queue_size = 64,
        .parser_task_priority = 10,
        .events = RF_EVENT_START | RF_EVENT_CONTINUE | RF_EVENT_STOP
    };

    esp_err_t err = rf_config(&cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "rf_config gagal: %d", err);
        return false;
    }

    // --- INJEKSI PROTOKOL CUSTOM ---
    // Protokol 1 & 2 (Sync {1,31}=32, Bit {1,3}/{3,1}=4)
    static const pulse_parser_config_t cfg_proto1 = {
        .id = 1,
        .sync_clk = 32,
        .bit_clk = 4,
        .code_bits_len = 24,
        .inverted = false
    };

    // Protokol 3 (Sync {1,10}=11, Bit {1,3}/{3,1}=4)
    static const pulse_parser_config_t cfg_proto3 = {
        .id = 3,
        .sync_clk = 11,
        .bit_clk = 4,
        .code_bits_len = 24,
        .inverted = false
    };

    // Protokol 4 Super Custom (Sync {30,71}=101, Bit {4,11}/{9,6}=15)
    static const pulse_parser_config_t cfg_proto4 = {
        .id = 4,
        .sync_clk = 101,
        .bit_clk = 15,
        .code_bits_len = 24,
        .inverted = false
    };

    parser_t *parsers[] = {
        pulse_parser_new(&cfg_proto1),
        pulse_parser_new(&cfg_proto3),
        pulse_parser_new(&cfg_proto4)
    };

    err = rf_driver_install(3, parsers);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "rf_driver_install gagal: %d", err);
        return false;
    }

    err = rf_get_events_handle(&s_events);
    if (err != ESP_OK || s_events == NULL) {
        ESP_LOGE(TAG, "rf_get_events_handle gagal: %d", err);
        return false;
    }

    s_has_event = false;
    memset(&s_last_event, 0, sizeof(s_last_event));

    ESP_LOGI(TAG, "RF receiver siap di GPIO %d", RF_GPIO);
    return true;
}

bool rf_receiver_available(void) {
    if (!s_events) {
        vTaskDelay(pdMS_TO_TICKS(100));
        return false;
    }
    if (s_has_event) return true;

    if (xQueueReceive(s_events, &s_last_event, portMAX_DELAY) == pdPASS) {
        s_has_event = true;
        return true;
    }

    return false;
}

uint32_t rf_receiver_read(void) {
    if (!s_has_event) return 0;
    return (uint32_t)s_last_event.raw_code;
}

uint16_t rf_receiver_protocol(void) {
    if (!s_has_event) return 0;
    return s_last_event.protocol;
}

void rf_receiver_reset(void) {
    s_has_event = false;
    memset(&s_last_event, 0, sizeof(s_last_event));
}