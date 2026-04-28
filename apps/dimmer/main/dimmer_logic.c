#include "esp_log.h"
#include "radio_link.h"
#include "rf_receiver.h"
#include "dimmer_pwm.h"
#include "node_storage.h"
#include "node_protocol.h"
#include "driver/gpio.h"
#include "esp_system.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "dimmer_logic";

#define PAIRING_BUTTON_GPIO     GPIO_NUM_0
#define PAIRING_BUTTON_HOLD_MS  2000

static void dimmer_on_rf(uint32_t code) {
    // Teruskan kode RF ke protokol agar diolah (Toggle Saklar / Pairing Saklar)
    node_protocol_process_rf(code);
}

static void dimmer_on_recv(const uint8_t *mac, const char *json_str) {
    node_protocol_process_json(mac, json_str);
}

static void dimmer_rf_task(void *arg) {
    (void)arg;

    while (1) {
        if (rf_receiver_available()) {
            uint32_t code = rf_receiver_read();
            if (code != 0) {
                dimmer_on_rf(code);
            }
            rf_receiver_reset();
        }
    }
}

static void button_task(void *arg) {
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << PAIRING_BUTTON_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);

    uint32_t press_start_tick = 0;
    bool action_triggered = false;

    ESP_LOGI(TAG, "Button task started, monitoring GPIO%d for pairing", PAIRING_BUTTON_GPIO);

    while (1) {
        if (gpio_get_level(PAIRING_BUTTON_GPIO) == 0) { // Tombol ditekan (active low)
            if (press_start_tick == 0) {
                press_start_tick = xTaskGetTickCount();
                if (press_start_tick == 0) press_start_tick = 1; // Cegah nilai 0 pada boot awal
                action_triggered = false;
            } else {
                uint32_t hold_duration_ms = (xTaskGetTickCount() - press_start_tick) * portTICK_PERIOD_MS;
                if (hold_duration_ms >= PAIRING_BUTTON_HOLD_MS && !action_triggered) {
                    ESP_LOGI(TAG, "Long press terdeteksi! Masuk ke mode pairing secara halus.");
                    action_triggered = true;
                    
                    // Memanggil fungsi reset memori dan mulai mengirim paket hello tanpa restart perangkat
                    node_protocol_reset_pairing();
                }
            }
        } else {
            press_start_tick = 0; // Reset timer saat tombol dilepas
        }
        vTaskDelay(pdMS_TO_TICKS(50)); // Cek status tombol setiap 50ms
    }
}

void dimmer_logic_init(void) {
    dimmer_pwm_init();
    node_storage_init();
    node_protocol_init();

    uint8_t start_channel = 1;
    node_storage_load_gw_channel(&start_channel);

    radio_link_init(start_channel, dimmer_on_recv);
    if (rf_receiver_init()) {
        xTaskCreate(dimmer_rf_task, "dimmer_rf", 4096, NULL, 5, NULL);
    }

    node_protocol_start(); // Mulai Task Heartbeat, Sync, dan Listener Queue
    // Buat task untuk memonitor tombol pairing
    xTaskCreate(button_task, "button_task", 2048, NULL, 5, NULL);

    ESP_LOGI(TAG, "dimmer logic initialized");
}
