#pragma once

#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

void gw_protocol_init(void);
void gw_protocol_start(void);
void gw_protocol_process_json(const uint8_t *mac, const char *json_str);
void gw_protocol_set_pairing(bool enable);

#ifdef __cplusplus
}
#endif