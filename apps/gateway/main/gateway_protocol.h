#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

void gw_protocol_init(void);
void gw_protocol_start(void);
void gw_protocol_process_json(const uint8_t *mac, const char *json_str);
void gw_protocol_set_pairing(bool enable);
void gw_protocol_request_pairing(bool enable);
bool gw_protocol_send_json_with_ack(const uint8_t *mac, cJSON *root);

#ifdef __cplusplus
}
#endif
