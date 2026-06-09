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

    ESP_LOGI(TAG, "RF Receiver Task Started. Menunggu sinyal...");

    while (1) {
        if (rf_receiver_available()) {
            uint32_t code = rf_receiver_read();
            
            if (code != 0) {
                ESP_LOGI(TAG, "Sinyal RF Diterima -> CODE: %lu | PROTOCOL: %X | BITS: %d", 
                         code, rf_receiver_protocol(), rf_receiver_bits());
                dimmer_on_rf(code);
            }
            rf_receiver_reset();
        }
        vTaskDelay(pdMS_TO_TICKS(10));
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

    ESP_LOGI(TAG, "Button task started, monitoring GPIO%d for multi-click & long-press", PAIRING_BUTTON_GPIO);

    while (1) {
        bool current_state = (gpio_get_level(PAIRING_BUTTON_GPIO) == 0); // Tombol ditekan (active low)
        uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;

        if (current_state && !is_pressed) {
            // Baru saja ditekan
            is_pressed = true;
            press_start_tick = now;
            long_press_handled = false;
        } else if (!current_state && is_pressed) {
            // Baru saja dilepas
            is_pressed = false;
            last_release_tick = now;
            
            uint32_t hold_duration = now - press_start_tick;
            if (hold_duration < 1000 && !long_press_handled) {
                // Termasuk ke dalam kriteria click (kurang dari 1 detik)
                click_count++;
            }
        }

        // Penanganan tahan tombol (Long press)
        if (is_pressed && !long_press_handled) {
            uint32_t hold_duration = now - press_start_tick;
            if (hold_duration >= 5000) {
                // Tahan 5 detik -> Hapus Gateway & Semua RF
                ESP_LOGI(TAG, "Tombol ditahan 5s: Reset Gateway dan Hapus Semua RF Kinetik!");
                node_protocol_reset_pairing();
                node_protocol_reset_all_rf();
                long_press_handled = true;
                click_count = 0; // Batalkan multi-click
            } else if (hold_duration >= 2000 && hold_duration < 2100) {
                // Tahan 2 detik (dicetak hanya sekali saat tepat 2 detik)
                // Kita tidak memanggil aksi di sini untuk memberi kesempatan user menahan sampai 5 detik.
                // Atau jika user ingin gateway pairing langsung, kita bisa panggil di sini, tapi jika diteruskan ke 5s,
                // akan kepanggil dua kali. Lebih baik dieksekusi saat tombol *dilepas*, atau langsung di sini dan 
                // batalkan jika lanjut ke 5s. Kita ikuti aturan rilis untuk 2s.
            }
        }

        // Tangani Long Press 2 detik saat tombol *dilepas* (berarti user tidak menahan sampai 5 detik)
        if (!is_pressed && !long_press_handled && press_start_tick > 0) {
            uint32_t hold_duration = last_release_tick - press_start_tick;
            if (hold_duration >= 2000 && hold_duration < 5000) {
                ESP_LOGI(TAG, "Tombol dilepas setelah 2s: Reset/Mulai Pairing Gateway secara halus.");
                node_protocol_reset_pairing(); // Mereset gateway pairing mode
                press_start_tick = 0; // Reset state
            }
        }

        // Penanganan Multi-Click (Tekan Cepat)
        if (!is_pressed && click_count > 0 && (now - last_release_tick > 500)) {
            // Jeda 500ms setelah pelepasan terakhir -> Evaluasi jumlah klik
            int channel = click_count - 1; // 1 klik = channel 0, 2 klik = channel 1
            if (channel < DIMMER_CHANNELS) {
                ESP_LOGI(TAG, "Tombol ditekan cepat %d kali: Mulai RF Pairing untuk channel %d", click_count, channel);
                node_protocol_start_rf_pairing(channel);
            }
            
            click_count = 0; // Reset counter
            press_start_tick = 0;
        }

        vTaskDelay(pdMS_TO_TICKS(20)); // Polling tiap 20ms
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
