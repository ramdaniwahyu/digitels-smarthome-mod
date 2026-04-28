#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void gw_rf_init(void);
void gw_rf_start(void);
void gw_rf_process_code(uint32_t code, uint16_t protocol);

#ifdef __cplusplus
}
#endif