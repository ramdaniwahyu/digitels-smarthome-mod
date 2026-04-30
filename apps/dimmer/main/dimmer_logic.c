#include "esp_log.h"
#include "rf_receiver.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "dimmer_logic";

static void dimmer_rf_task(void *arg) {
    (void)arg;

    ESP_LOGI(TAG, "RF Receiver Task Started. Menunggu sinyal...");

    while (1) {
        if (rf_receiver_available()) {
            uint32_t code = rf_receiver_read();
            
            if (code != 0) {
                // Cetak dengan sangat jelas ke serial monitor
                ESP_LOGI(TAG, "===============================================");
                ESP_LOGI(TAG, " BINGO! Sinyal Tertangkap!");
                ESP_LOGI(TAG, " CODE     : %lu (0x%lX)", code, code);
                ESP_LOGI(TAG, " PROTOCOL : %d", rf_receiver_protocol());
                ESP_LOGI(TAG, " BITS     : %d", rf_receiver_bits());
                ESP_LOGI(TAG, "===============================================");
            }
            rf_receiver_reset();
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}

void dimmer_logic_init(void) {
    ESP_LOGI(TAG, "Memulai inisialisasi mode Sederhana (Hanya Baca RF)...");
    
    if (rf_receiver_init()) {
        xTaskCreate(dimmer_rf_task, "dimmer_rf", 4096, NULL, 5, NULL);
        ESP_LOGI(TAG, "RF Receiver berhasil diinisialisasi.");
    } else {
        ESP_LOGE(TAG, "GAGAL menginisialisasi RF Receiver!");
    }
}
