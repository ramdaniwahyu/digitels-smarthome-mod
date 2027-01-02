#include "esp_log.h"
#include "radio_link.h"
#include "rf_receiver.h"
#include "relay_gpio.h"
#include "node_storage.h"
#include "node_protocol.h"
#include "digitels_power.h"
#include "digitels_config.h"
#include "driver/gpio.h"
#include "esp_system.h"

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

static const char *TAG = "relay_logic";

#define PAIRING_BUTTON_GPIO     GPIO_NUM_0
#define PAIRING_BUTTON_HOLD_MS  5000
#define BUTTON_TASK_STACK_SIZE  4096
#define BUTTON_TASK_PRIORITY   10      // Prioritas tinggi agar tidak miss click
#define BUTTON_POLL_MS         5       // Polling cepat 5ms
#define BUTTON_DEBOUNCE_MS     50      // Debounce hardware sudah ada di PCB
#define RF_CAPTURE_TASK_PRIORITY 8
#define RF_PROCESS_TASK_PRIORITY 6
#define RF_EVENT_QUEUE_LEN 16

// Button mode indicators
typedef enum {
    BUTTON_MODE_NONE = 0,
    BUTTON_MODE_GW_PAIRING,    // 1 click - gateway pairing (FAST blink)
    BUTTON_MODE_RF_PAIRING,    // 2-7 clicks - RF pairing (SLOW blink)
} button_mode_t;

// RF pairing retry count for robust pairing
#define RF_PAIRING_RETRY_COUNT 3

typedef struct {
    uint32_t code;
    uint16_t protocol;
    uint8_t bits;
} relay_rf_event_t;

static QueueHandle_t s_relay_rf_queue = NULL;

static void relay_on_rf(uint32_t code) {
    node_protocol_process_rf(code);
}

static void relay_on_recv(const uint8_t *mac, const char *json_str) {
    node_protocol_process_json(mac, json_str);
}

static void relay_rf_task(void *arg) {
    (void)arg;

    // Drain semua stale events yang masuk saat startup
    // Ini mencegah race condition dan queue overflow
    rf_receiver_drain_startup();

    ESP_LOGI(TAG, "RF Receiver Task Started. Menunggu sinyal...");

    while (1) {
        if (rf_receiver_available()) {
            relay_rf_event_t event = {
                .code = rf_receiver_read(),
                .protocol = rf_receiver_protocol(),
                .bits = rf_receiver_bits(),
            };

            if (event.code != 0 && s_relay_rf_queue) {
                if (xQueueSend(s_relay_rf_queue, &event, 0) != pdPASS) {
                    relay_rf_event_t dropped;
                    (void)xQueueReceive(s_relay_rf_queue, &dropped, 0);
                    (void)xQueueSend(s_relay_rf_queue, &event, 0);
                    ESP_LOGW(TAG, "RF queue penuh, event lama dibuang");
                }
            }
            rf_receiver_reset();
        }
    }
}

static void relay_rf_process_task(void *arg) {
    (void)arg;

    relay_rf_event_t event;
    while (1) {
        if (xQueueReceive(s_relay_rf_queue, &event, portMAX_DELAY) == pdPASS) {
            ESP_LOGI(TAG, "Sinyal RF Diterima -> CODE: %lu | PROTOCOL: %X | BITS: %d",
                     event.code, event.protocol, event.bits);
            relay_on_rf(event.code);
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
    uint32_t last_release_tick = 0;
    int click_count = 0;
    bool is_pressed = false;
    bool long_press_handled = false;
    uint32_t stable_press_start = 0;
    bool last_stable_state = true;

    ESP_LOGI(TAG, "Button task started (GPIO%d)", PAIRING_BUTTON_GPIO);

    while (1) {
        bool current_state = (gpio_get_level(PAIRING_BUTTON_GPIO) == 0);
        uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;

        // Debounce
        if (current_state != last_stable_state) {
            stable_press_start = now;
            last_stable_state = current_state;
        } else if ((now - stable_press_start) >= BUTTON_DEBOUNCE_MS) {
            if (current_state && !is_pressed) {
                is_pressed = true;
                press_start_tick = now;
                long_press_handled = false;
            } else if (!current_state && is_pressed) {
                is_pressed = false;
                last_release_tick = now;
                uint32_t hold_duration = now - press_start_tick;
                if (hold_duration < 1000 && !long_press_handled) {
                    click_count++;
                }
            }
        }

        // Long press 5 detik - Reset gateway pairing
        if (is_pressed && !long_press_handled) {
            uint32_t hold_duration = now - press_start_tick;
            if (hold_duration >= PAIRING_BUTTON_HOLD_MS) {
                ESP_LOGI(TAG, "Long press 5s: Reset gateway pairing");
                node_protocol_reset_pairing();
                long_press_handled = true;
                click_count = 0;
                while (gpio_get_level(PAIRING_BUTTON_GPIO) == 0) {
                    vTaskDelay(pdMS_TO_TICKS(50));
                }
            }
        }

        // Evaluasi multi-click setelah 1500ms idle
        if (!is_pressed && click_count > 0) {
            if ((now - last_release_tick) > 1500) {
                if (click_count == 1) {
                    node_protocol_start_gw_pairing(60000);
                } else if (click_count >= 2 && click_count <= 7) {
                    int rf_channel = click_count - 2;
                    node_protocol_start_rf_pairing_with_retry(rf_channel, RF_PAIRING_RETRY_COUNT);
                }
                click_count = 0;
            }
        }

        vTaskDelay(pdMS_TO_TICKS(BUTTON_POLL_MS));
    }
}

void relay_logic_init(void) {
    relay_gpio_init();
    node_storage_init();
    node_protocol_init();
    digitels_power_watchdog_start();

    // Channel ESP-NOW tetap, sama untuk semua modul (console: set gw_channel)
    radio_link_init(digitels_config_current()->gw_channel, relay_on_recv);

    if (rf_receiver_init()) {
        s_relay_rf_queue = xQueueCreate(RF_EVENT_QUEUE_LEN, sizeof(relay_rf_event_t));
        if (s_relay_rf_queue) {
            xTaskCreate(relay_rf_task, "relay_rf", 4096, NULL, RF_CAPTURE_TASK_PRIORITY, NULL);
            xTaskCreate(relay_rf_process_task, "relay_rf_proc", 4096, NULL, RF_PROCESS_TASK_PRIORITY, NULL);
        }
    }

    node_protocol_start();
    xTaskCreate(button_task, "button_task", BUTTON_TASK_STACK_SIZE, NULL, BUTTON_TASK_PRIORITY, NULL);
    ESP_LOGI(TAG, "relay initialized");
}
