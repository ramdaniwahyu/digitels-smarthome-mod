#pragma once

#include <stdint.h>

#include "esp_err.h"

typedef enum {
    CURTAIN_COMMAND_OPEN = 0,
    CURTAIN_COMMAND_STOP,
    CURTAIN_COMMAND_CLOSE,
} curtain_command_t;

esp_err_t curtain_rf_init(void);
esp_err_t curtain_rf_send(curtain_command_t command);
uint64_t curtain_rf_code(curtain_command_t command);
const char *curtain_rf_command_name(curtain_command_t command);
