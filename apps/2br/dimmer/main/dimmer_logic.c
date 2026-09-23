#include "esp_log.h"
#include "radio_link.h"
#include "rf_receiver.h"
#include "dimmer_pwm.h"
#include "node_storage.h"
#include "node_protocol.h"
#include "driver/gpio.h"
#include "esp_system.h"

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

static const char *TAG = "dimmer_logic";

#define PAIRING_BUTTON_GPIO     GPIO_NUM_0
#define PAIRING_BUTTON_HOLD_MS  5000
#define BUTTON_TASK_STACK_SIZE  4096
#define BUTTON_TASK_PRIORITY   10      // Prioritas tinggi agar tidak miss click
#define BUTTON_POLL_MS         5       // Polling cepat 5ms
#define BUTTON_DEBOUNCE_MS    50      // Debounce hardware sudah ada di PCB
#define RF_CAPTURE_TASK_PRIORITY 8
#define RF_PROCESS_TASK_PRIORITY 6
#define RF_EVENT_QUEUE_LEN 16

typedef struct {
    uint32_t code;
    uint16_t protocol;
    uint8_t bits;
} dimmer_rf_event_t;

static QueueHandle_t s_dimmer_rf_queue = NULL;

static void dimmer_on_rf(uint32_t code) {
    // Teruskan kode RF ke protokol agar diolah (Toggle Saklar / Pairing Saklar)
    node_protocol_process_rf(code);
}

static void dimmer_on_recv(const uint8_t *mac, const char *json_str) {
    node_protocol_process_json(mac, json_str);
}

static void dimmer_rf_task(void *arg) {
    (void)arg;

    ESP_LOGI(TAG, "RF Receiver Task Started. Menunggu sinyal...");

    while (1) {
        if (rf_receiver_available()) {
            dimmer_rf_event_t event = {
                .code = rf_receiver_read(),
                .protocol = rf_receiver_protocol(),
                .bits = rf_receiver_bits(),
            };

            if (event.code != 0 && s_dimmer_rf_queue) {
                if (xQueueSend(s_dimmer_rf_queue, &event, 0) != pdPASS) {
                    dimmer_rf_event_t dropped;
                    (void)xQueueReceive(s_dimmer_rf_queue, &dropped, 0);
                    (void)xQueueSend(s_dimmer_rf_queue, &event, 0);
                    ESP_LOGW(TAG, "RF queue penuh, event lama dibuang");
                }
            }
            rf_receiver_reset();
        }
    }
}

static void dimmer_rf_process_task(void *arg) {
    (void)arg;

    dimmer_rf_event_t event;
    while (1) {
        if (xQueueReceive(s_dimmer_rf_queue, &event, portMAX_DELAY) == pdPASS) {
            ESP_LOGI(TAG, "Sinyal RF Diterima -> CODE: %lu | PROTOCOL: %X | BITS: %d",
                     event.code, event.protocol, event.bits);
            dimmer_on_rf(event.code);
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
    uint32_t stable_press_start = 0;  // Untuk debounce
    bool last_stable_state = true;    // Assume released (pull-up = high)

    ESP_LOGI(TAG, "Button task started (priority %d), monitoring GPIO%d", BUTTON_TASK_PRIORITY, PAIRING_BUTTON_GPIO);

    while (1) {
        bool current_state = (gpio_get_level(PAIRING_BUTTON_GPIO) == 0); // Active low

        // Simple debounce: state harus stabil selama BUTTON_DEBOUNCE_MS
        if (current_state != last_stable_state) {
            stable_press_start = xTaskGetTickCount() * portTICK_PERIOD_MS;
            last_stable_state = current_state;
        } else {
            uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;
            if ((now - stable_press_start) >= BUTTON_DEBOUNCE_MS) {
                // State stabil, proses perubahan
                if (current_state && !is_pressed) {
                    // Tombol baru saja ditekan
                    is_pressed = true;
                    press_start_tick = now;
                    long_press_handled = false;
                    click_count = 0;
                } else if (!current_state && is_pressed) {
                    // Tombol baru saja dilepas
                    is_pressed = false;
                    last_release_tick = now;

                    uint32_t hold_duration = now - press_start_tick;
                    if (hold_duration < 1000 && !long_press_handled) {
                        // Termasuk ke dalam kriteria click (kurang dari 1 detik)
                        click_count++;
                    }
                }
            }
        }

        // Penanganan tahan tombol (Long press 5 detik)
        if (is_pressed && !long_press_handled) {
            uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;
            uint32_t hold_duration = now - press_start_tick;
            if (hold_duration >= PAIRING_BUTTON_HOLD_MS) {
                ESP_LOGI(TAG, "Tombol ditahan 5s: Mulai reset pairing gateway!");
                node_protocol_reset_pairing();
                long_press_handled = true;
                click_count = 0; // Batalkan multi-click
                // Tunggu tombol dilepas sebelum proses click lagi
                while (gpio_get_level(PAIRING_BUTTON_GPIO) == 0) {
                    vTaskDelay(pdMS_TO_TICKS(50));
                }
                ESP_LOGI(TAG, "Tombol dilepas, kembali ke mode normal");
            }
        }

        // Penanganan Multi-Click (Tekan Cepat)
        if (!is_pressed && click_count > 0) {
            uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;
            if ((now - last_release_tick) > 500) {
                // 4 klik = LCD pairing mode
                if (click_count >= 4) {
                    ESP_LOGI(TAG, "Klik %d kali: LCD Pairing mode aktif (60 detik)", click_count);
                    node_protocol_start_lcd_pairing(60000);
                    click_count = 0;
                } else {
                    // Evaluasi jumlah klik
                    int channel = click_count - 1; // 1 klik = channel 0, 2 klik = channel 1, dst
                    if (channel >= 0 && channel < DIMMER_CHANNELS) {
                        ESP_LOGI(TAG, "Klik %d kali: RF Pairing channel %d", click_count, channel);
                        node_protocol_start_rf_pairing(channel);
                    } else {
                        ESP_LOGW(TAG, "Klik %d kali di luar range (max %d)", click_count, DIMMER_CHANNELS);
                    }
                    click_count = 0;
                }
                press_start_tick = 0;
            }
        }

        vTaskDelay(pdMS_TO_TICKS(BUTTON_POLL_MS));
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
        s_dimmer_rf_queue = xQueueCreate(RF_EVENT_QUEUE_LEN, sizeof(dimmer_rf_event_t));
        if (s_dimmer_rf_queue) {
            xTaskCreate(dimmer_rf_task, "dimmer_rf", 4096, NULL, RF_CAPTURE_TASK_PRIORITY, NULL);
            xTaskCreate(dimmer_rf_process_task, "dimmer_rf_proc", 4096, NULL, RF_PROCESS_TASK_PRIORITY, NULL);
        } else {
            ESP_LOGE(TAG, "RF queue gagal dibuat, task RF dimmer tidak dibuat");
        }
    } else {
        ESP_LOGE(TAG, "RF receiver init gagal, task RF dimmer tidak dibuat");
    }

    node_protocol_start(); // Mulai Task Heartbeat, Sync, dan Listener Queue
    // Buat task untuk memonitor tombol pairing (prioritas tinggi)
    xTaskCreate(button_task, "button_task", BUTTON_TASK_STACK_SIZE, NULL, BUTTON_TASK_PRIORITY, NULL);

    ESP_LOGI(TAG, "dimmer logic initialized");
}
