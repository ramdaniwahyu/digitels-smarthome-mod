#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "proto_defs.h"

#ifdef __cplusplus
extern "C" {
#endif

void lcd_store_init(void);

bool lcd_store_load_gw_mac(uint8_t *mac_out);
void lcd_store_save_gw_mac(const uint8_t *mac);
void lcd_store_erase_gw_mac(void);

bool lcd_store_load_gw_channel(uint8_t *ch_out);
void lcd_store_save_gw_channel(uint8_t ch);

bool lcd_store_load_room_name(char *name_out, int max_len);
void lcd_store_save_room_name(const char *name);

void lcd_store_load_routes(lamp_route_t *routes, int route_count);
void lcd_store_save_routes(const lamp_route_t *routes, int route_count);

void lcd_store_load_nodes(node_entry_t *nodes, int *node_count, int max_nodes);
void lcd_store_save_nodes(const node_entry_t *nodes, int node_count);

void lcd_store_factory_reset(void);

#ifdef __cplusplus
}
#endif
