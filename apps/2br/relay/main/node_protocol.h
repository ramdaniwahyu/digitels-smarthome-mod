#pragma once
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void node_protocol_init(void);
void node_protocol_start(void);

void node_protocol_process_json(const uint8_t *mac, const char *json_str);
void node_protocol_process_rf(uint32_t code);
void node_protocol_send_status(void);
void node_protocol_reset_pairing(void);
void node_protocol_reset_all_rf(void);
void node_protocol_start_rf_pairing(int channel);
void node_protocol_start_rf_pairing_with_retry(int channel, int retry_count);
void node_protocol_start_gw_pairing(uint32_t timeout_ms);
void node_protocol_start_lcd_pairing(uint32_t timeout_ms);
void node_protocol_stop_lcd_pairing(void);

#ifdef __cplusplus
}
#endif
