#include "esp_log.h"
#include "radio_link.h"
#include "rf_receiver.h"

static const char *TAG = "dimmer_logic";

static void dimmer_on_rf(uint32_t code) {
    ESP_LOGI(TAG, "RF code=%lu", (unsigned long)code);
}

static void dimmer_on_send(const uint8_t *mac, esp_now_send_status_t status) {
    (void)mac;
    (void)status;
}

static void dimmer_on_recv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
    (void)info;
    (void)data;
    (void)len;
    ESP_LOGD(TAG, "recv packet");
}

void dimmer_logic_init(void) {
    radio_link_init(1, dimmer_on_recv, dimmer_on_send);
    rf_receiver_init(dimmer_on_rf);
    ESP_LOGI(TAG, "dimmer logic initialized");
}
