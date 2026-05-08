#pragma once

#include <stdint.h>
#include <stdbool.h>

#define MAX_NODE                20
#define MAX_LAMPS               28
#define MAX_GROUPS              7
#define MAX_RF_ROUTES           32
#define MAX_SCENE_STEPS         64
#define MAX_PENDING             32
#define RECENT_MSG_HISTORY      32

#define RF_LAMP                 1
#define RF_GROUP                2
#define RF_SCENE                3

#define RF_GW_ONLY              1
#define RF_FAILOVER_LOCAL       2

typedef struct {
    uint8_t mac[6];
    char role[10];
    int node_id;
    bool active;
    uint32_t last_seen_ms;
} node_entry_t;

typedef struct {
    bool assigned;
    char role[10];
    int node_id;
    int pin;
    int group_id;
    int last_state;
} lamp_route_t;

typedef struct {
    bool used;
    uint32_t code;
    uint8_t target_type;
    uint8_t target_id;
    uint8_t value;       // 0=off,255=on,254=toggle
    uint8_t mode;
    char mirror_role[10];
    uint8_t mirror_node;
    uint8_t mirror_pin;
} rf_route_t;

typedef struct {
    bool used;
    uint8_t scene_id;
    uint8_t lamp_id;
    uint8_t value;
    uint16_t delay_ms;
} scene_step_t;

typedef struct {
    uint16_t id;
    uint8_t mac[6];
    char msg[256];
    uint32_t last_send_ms;
    uint8_t retry;
} pending_cmd_t;

typedef struct {
    uint8_t mac[6];
    uint16_t id;
    uint32_t ts_ms;
} recent_msg_t;
