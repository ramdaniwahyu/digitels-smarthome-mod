#pragma once

#include <stdbool.h>

#include "cJSON.h"
#include "digitels_config.h"

typedef void (*digitels_ota_status_cb_t)(const char *status, const char *message);

typedef struct {
    digitels_device_role_t role;
    const char *role_name;
    int node_id;
    const char *room_name;
    digitels_ota_status_cb_t status_cb;
} digitels_ota_context_t;

void digitels_ota_init(const digitels_ota_context_t *ctx);
bool digitels_ota_start_from_json(cJSON *root);
bool digitels_ota_ensure_wifi(void);
bool digitels_ota_is_wifi_configured(void);
const char *digitels_ota_role_name(digitels_device_role_t role);
