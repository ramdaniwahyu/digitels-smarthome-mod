#include "rf_receiver.h"

#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#include "esp_err.h"
#include "esp_log.h"
#include "driver/gpio.h"

// Menggunakan API bawaan idf-esp32-rf433
#include "driver/rf_receiver.h"

#define TAG "RF_WRAP"
#define RF_GPIO GPIO_NUM_25
#define RF_PROTOCOL_EV1527 0x1527
#define RF_BITS_EV1527 24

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

    err = rf_driver_install(0); // Menggunakan protokol bawaan Kconfig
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
        // Hanya ambil event START (pertama kali ditekan) untuk mencegah eksekusi berulang (double toggle)
        if (s_last_event.action == RF_ACTION_START) {
            if (s_last_event.protocol == RF_PROTOCOL_EV1527 &&
                s_last_event.bits == RF_BITS_EV1527) {
                ESP_LOGI(TAG, "RF EV1527 diterima, code=%llu", s_last_event.raw_code);
                s_has_event = true;
                return true;
            }

            ESP_LOGW(TAG, "RF diabaikan, protocol=0x%X bits=%u code=%llu",
                     s_last_event.protocol, s_last_event.bits, s_last_event.raw_code);
            memset(&s_last_event, 0, sizeof(s_last_event));
            s_has_event = false;
            return false;
        } else {
            // Abaikan aksi CONTINUE / STOP
            return false;
        }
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

uint8_t rf_receiver_bits(void) {
    if (!s_has_event) return 0;
    return s_last_event.bits;
}

void rf_receiver_reset(void) {
    s_has_event = false;
    memset(&s_last_event, 0, sizeof(s_last_event));
}
