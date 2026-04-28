#include "proto.h"
#include <stdlib.h>

cJSON *proto_make_ack(uint16_t ack_id) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddNumberToObject(root, "ack", ack_id);
    return root;
}

cJSON *proto_make_hello(const char *role, int node_id) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "hello", 1);
    cJSON_AddStringToObject(root, "role", role ? role : "");
    cJSON_AddNumberToObject(root, "node", node_id);
    return root;
}

cJSON *proto_make_req(const char *from, const char *to, int node_id) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "cmd");
    cJSON_AddStringToObject(root, "from", from ? from : "");
    cJSON_AddStringToObject(root, "to", to ? to : "");
    cJSON_AddNumberToObject(root, "id", node_id);
    cJSON_AddStringToObject(root, "cmd", "req");
    return root;
}

cJSON *proto_make_cfg_resp(const char *resp_name, bool ok) {
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "cfg_resp");
    cJSON_AddStringToObject(root, "resp", resp_name ? resp_name : "");
    cJSON_AddBoolToObject(root, "ok", ok ? 1 : 0);
    return root;
}

char *proto_print_unformatted(cJSON *root) {
    if (!root) return NULL;
    return cJSON_PrintUnformatted(root);
}