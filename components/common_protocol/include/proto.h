#pragma once

#include <stdint.h>
#include <stdbool.h>
#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

cJSON *proto_make_ack(uint16_t ack_id);
cJSON *proto_make_hello(const char *role, int node_id);
cJSON *proto_make_req(const char *from, const char *to, int node_id);
cJSON *proto_make_cfg_resp(const char *resp_name, bool ok);

char *proto_print_unformatted(cJSON *root);

#ifdef __cplusplus
}
#endif