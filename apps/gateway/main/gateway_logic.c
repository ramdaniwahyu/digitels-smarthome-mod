#include "esp_log.h"
#include "radio_link.h"
#include "rf_receiver.h"

static const char *TAG = "gateway_logic";
static uint8_t s_broadcast_mac[6] = {0xff,0xff,0xff,0xff,0xff,0xff};

static void gateway_on_recv(const uint8_t *mac, const char *json_str) {
    ESP_LOGD(TAG, "recv packet: %s", json_str);
}

void gateway_logic_init(void) {
    radio_link_init(1, gateway_on_recv);
    radio_link_add_peer(s_broadcast_mac);
    rf_receiver_init();
    ESP_LOGI(TAG, "gateway logic initialized");
}
