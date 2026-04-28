#include "esp_log.h"
#include "radio_link.h"

static const char *TAG = "lcd_logic";

static void lcd_on_send(const uint8_t *mac, esp_now_send_status_t status) {
    (void)mac;
    (void)status;
}

static void lcd_on_recv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
    (void)info;
    (void)data;
    (void)len;
    ESP_LOGD(TAG, "recv packet");
}

void lcd_logic_init(void) {
    radio_link_init(1, lcd_on_recv, lcd_on_send);
    ESP_LOGI(TAG, "lcd logic initialized");
}
