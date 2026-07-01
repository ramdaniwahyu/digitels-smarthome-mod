#pragma once

#include "proto_defs.h"

#ifdef __cplusplus
extern "C" {
#endif

void gw_routes_init(void);
void gw_routes_load_from_store(void);
void gw_routes_save_to_store(void);

void gw_routes_lock(void);
void gw_routes_unlock(void);

lamp_route_t *gw_lamp_routes(void);
rf_route_t   *gw_rf_routes(void);

int  gw_find_lamp_by_role_node_pin(const char *role, int node_id, int pin);

bool gw_control_lamp_virtual(int lamp_id, int value);
bool gw_control_group(int group_id, int value);

int  gw_find_rf_route_by_code(uint32_t code);
void gw_execute_rf_route(const rf_route_t *route);

int  gw_clear_rf_routes_by_mirror(const char *role, int node_id, int pin, bool match_pin_only);

#ifdef __cplusplus
}
#endif
