#include "rf_receiver.h"

#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"

#include "esp_err.h"
#include "esp_log.h"
#include "driver/gpio.h"
#include "sdkconfig.h"

// Menggunakan API bawaan idf-esp32-rf433
#include "driver/rf_receiver.h"

#define TAG "RF_WRAP"
#ifndef CONFIG_DIGITELS_RF_RX_GPIO
#define CONFIG_DIGITELS_RF_RX_GPIO 25
#endif

#define RF_GPIO ((gpio_num_t)CONFIG_DIGITELS_RF_RX_GPIO)
#define RF_PROTOCOL_EV1527 0x1527
#define RF_BITS_EV1527 24

static QueueHandle_t s_events = NULL;
static rf_event_t s_last_event;
static bool s_has_event = false;

// Startup warmup: Jangan terima event sampai RF selesai warmup
// Ini mencegah race condition dimana ISR aktif sebelum task siap consume
static volatile bool s_rf_warmed_up = false;
static uint32_t s_rf_warmup_start_ms = 0;
#define RF_WARMUP_DELAY_MS 100  // Tunda 100ms sebelum mulai terima events

bool rf_receiver_init(void) {
    rf_config_t cfg = {
        .gpio_num = RF_GPIO,
        .pulses_queue_size = 1024,
        .events_queue_size = 128,
        .parser_task_priority = 10,
        .events = RF_EVENT_START | RF_EVENT_CONTINUE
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

    // Set warmup state - RF belum siap terima events sampai warmup selesai
    s_rf_warmed_up = false;
    s_rf_warmup_start_ms = xTaskGetTickCount() * portTICK_PERIOD_MS;

    ESP_LOGI(TAG, "RF receiver siap di GPIO %d (warmup %ums)", RF_GPIO, RF_WARMUP_DELAY_MS);
    return true;
}

// Drain semua event di driver queue saat startup
// Ini mencegah stale events dari menumpuk saat inisialisasi
void rf_receiver_drain_startup(void) {
    if (!s_events) return;

    int drained = 0;
    rf_event_t tmp;
    // Drain semua event yang sudah ada di queue
    while (xQueueReceive(s_events, &tmp, 0) == pdPASS) {
        drained++;
    }
    if (drained > 0) {
        ESP_LOGI(TAG, "RF startup drain: %d stale events dibuang", drained);
    }

    // Tunda sedikit sebelum mulai terima events
    // Beri waktu RF module untuk stabil setelah power-on
    vTaskDelay(pdMS_TO_TICKS(RF_WARMUP_DELAY_MS));

    // Tandai RF sudah warmup dan siap terima events
    s_rf_warmed_up = true;
    s_has_event = false;
    memset(&s_last_event, 0, sizeof(s_last_event));

    ESP_LOGI(TAG, "RF warmup selesai, mulai terima events");
}

bool rf_receiver_available(void) {
    if (!s_events) {
        vTaskDelay(pdMS_TO_TICKS(100));
        return false;
    }
    if (s_has_event) return true;

    while (xQueueReceive(s_events, &s_last_event, portMAX_DELAY) == pdPASS) {
        if (s_last_event.protocol == RF_PROTOCOL_EV1527 &&
            s_last_event.bits == RF_BITS_EV1527 &&
            s_last_event.raw_code != 0) {
            ESP_LOGD(TAG, "RF EV1527 diterima, action=%u code=%llu",
                     s_last_event.action, s_last_event.raw_code);
            s_has_event = true;
            return true;
        }

        ESP_LOGD(TAG, "RF diabaikan, action=%u protocol=0x%X bits=%u code=%llu",
                 s_last_event.action, s_last_event.protocol,
                 s_last_event.bits, s_last_event.raw_code);
        memset(&s_last_event, 0, sizeof(s_last_event));
        s_has_event = false;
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
