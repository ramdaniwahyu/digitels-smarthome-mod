#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "esp_now.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*radio_rx_handler_t)(const uint8_t *mac, const char *json_str);

bool radio_link_init(uint8_t channel, radio_rx_handler_t handler);
bool radio_link_init_pure(uint8_t channel, radio_rx_handler_t handler);
bool radio_link_restart(uint8_t channel);
bool radio_link_set_channel(uint8_t channel);
uint8_t radio_link_current_channel(void);
bool radio_link_add_peer(const uint8_t *mac);
bool radio_link_remove_peer(const uint8_t *mac);
void radio_link_remove_all_peers(void);
void radio_link_refresh_all_peers(void);

bool radio_link_send_direct(const uint8_t *mac, const char *payload);
bool radio_link_send_queued(const uint8_t *mac, const char *payload, bool high_priority);
bool radio_link_send_urgent(const uint8_t *mac, const char *payload);
bool radio_link_send_coalesced(const uint8_t *mac, const char *payload, bool high_priority, const char *coalesce_key);

uint32_t radio_link_now_ms(void);
void radio_link_set_wifi_connected(bool connected);

#ifdef __cplusplus
}
#endif
