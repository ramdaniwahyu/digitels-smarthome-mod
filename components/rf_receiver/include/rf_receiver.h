#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

bool rf_receiver_init(void);
bool rf_receiver_available(void);
uint32_t rf_receiver_read(void);
uint16_t rf_receiver_protocol(void);
uint8_t rf_receiver_bits(void);
void rf_receiver_reset(void);

#ifdef __cplusplus
}
#endif