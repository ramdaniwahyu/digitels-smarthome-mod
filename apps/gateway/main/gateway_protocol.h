#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void gw_protocol_init(void);
void gw_protocol_start(void);
void gw_protocol_process_json(const uint8_t *mac, const char *json_str);

#ifdef __cplusplus
}
#endif