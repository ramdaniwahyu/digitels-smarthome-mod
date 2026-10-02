#pragma once

#include "proto_defs.h"

#ifdef __cplusplus
extern "C" {
#endif

void gw_store_init(void);

void gw_store_load_routes(lamp_route_t *routes, int route_count);
void gw_store_save_routes(const lamp_route_t *routes, int route_count);

void gw_store_load_rf_routes(rf_route_t *routes, int route_count);
void gw_store_save_rf_routes(const rf_route_t *routes, int route_count);

void gw_store_load_nodes(node_entry_t *nodes, int *node_count, int max_nodes);
void gw_store_save_nodes(const node_entry_t *nodes, int node_count);

void gw_store_load_room_name(char *name_out, int max_len);
void gw_store_save_room_name(const char *name);
void gw_store_load_base_topic(char *topic_out, int max_len);
void gw_store_save_base_topic(const char *topic);
void gw_store_clear_base_topic(void);
void gw_store_save_pair_on_boot(bool enable);
bool gw_store_take_pair_on_boot(void);

void gw_store_factory_reset_local(void);

#ifdef __cplusplus
}
#endif
