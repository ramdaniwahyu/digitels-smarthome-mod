#pragma once

#include "proto_defs.h"

#ifdef __cplusplus
extern "C" {
#endif

void gw_registry_init(void);
void gw_registry_load_from_store(void);
void gw_registry_save_to_store(void);
void gw_registry_reset_all(void);

void gw_registry_lock(void);
void gw_registry_unlock(void);

int  gw_find_node_by_mac(const uint8_t *mac);
int  gw_find_node_by_role_id(const char *role, int node_id);
void gw_register_or_update_node(const uint8_t *mac, const char *role, int node_id);
int  gw_node_count(void);
node_entry_t *gw_node_at(int index);
void gw_print_registry(void);

#ifdef __cplusplus
}
#endif
