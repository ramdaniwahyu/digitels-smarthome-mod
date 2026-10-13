#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*gw_protocol_hmi_log_cb_t)(const char *msg);
typedef void (*gw_protocol_lamp_state_cb_t)(int lamp_id, int value);

void gw_protocol_init(void);
void gw_protocol_start(void);
void gw_protocol_process_json(const uint8_t *mac, const char *json_str);
void gw_protocol_set_pairing(bool enable);
void gw_protocol_request_pairing(bool enable);
void gw_protocol_reset_all_nodes(void);
bool gw_protocol_send_json_with_ack(const uint8_t *mac, cJSON *root);
void gw_protocol_broadcast_lamp_map(int lamp_id);
void gw_protocol_broadcast_all_lamp_maps(void);
void gw_protocol_broadcast_channel_change(uint8_t new_channel);
void gw_protocol_send_channel_announce_beacon(uint8_t new_channel);  // Beacon extra setelah switch channel
void gw_protocol_set_hmi_log_callback(gw_protocol_hmi_log_cb_t cb);
void gw_protocol_set_lamp_state_callback(gw_protocol_lamp_state_cb_t cb);
void gw_protocol_hmi_logf(const char *fmt, ...);
void gw_protocol_on_wifi_disconnect(void);  // Clear pending commands when WiFi disconnects

#ifdef __cplusplus
}
#endif
