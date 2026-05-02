#pragma once

#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

void lcd_store_init(void);

bool lcd_store_load_gw_mac(uint8_t *mac_out);
void lcd_store_save_gw_mac(const uint8_t *mac);
void lcd_store_erase_gw_mac(void);

bool lcd_store_load_gw_channel(uint8_t *ch_out);
void lcd_store_save_gw_channel(uint8_t ch);

void lcd_store_factory_reset(void);

#ifdef __cplusplus
}
#endif
