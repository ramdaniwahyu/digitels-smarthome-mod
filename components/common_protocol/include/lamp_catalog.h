#pragma once

#include <stdbool.h>

#include "proto_defs.h"

typedef struct {
    int id;
    const char *name;
    const char *alias;
    int group_id;
} lamp_catalog_entry_t;

const lamp_catalog_entry_t *lamp_catalog_all(void);
int lamp_catalog_capacity(void);
int lamp_catalog_count(void);
int lamp_catalog_group_count(void);
const char *lamp_catalog_group_name(int group_id);
const char *lamp_catalog_profile_name(void);
bool lamp_catalog_is_active(int lamp_id);
const lamp_catalog_entry_t *lamp_catalog_get(int lamp_id);
int lamp_catalog_ordered_id(int order_index);
int lamp_catalog_order_index(int lamp_id);
int lamp_catalog_find_id(const char *value);
const char *lamp_catalog_name(int lamp_id);
const char *lamp_catalog_alias(int lamp_id);
int lamp_catalog_group(int lamp_id);
