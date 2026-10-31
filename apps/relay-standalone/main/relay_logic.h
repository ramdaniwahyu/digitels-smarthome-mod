#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "node_storage.h"

#ifdef __cplusplus
extern "C" {
#endif

#define RELAY_LOG_MAX 12
#define RELAY_LOG_LINE_LEN 96

void relay_logic_init(void);

// --- Kontrol relay ---
bool relay_logic_set_channel(int channel, bool on);
int  relay_logic_get_channel(int channel);
void relay_logic_set_all(bool on);

// --- Pairing remote RF 433 ---
bool relay_logic_start_rf_pairing(int channel);
void relay_logic_stop_rf_pairing(void);
bool relay_logic_rf_pairing_active(void);
int  relay_logic_rf_pairing_channel(void);
int  relay_logic_get_rf_routes(node_rf_route_t *out, int max);
int  relay_logic_unpair_rf_channel(int channel);
int  relay_logic_unpair_rf_all(void);
int  relay_logic_rf_route_count(void);

// --- Log kejadian (ditampilkan di web UI) ---
void relay_logic_log(const char *fmt, ...);
int  relay_logic_get_log(char lines[][RELAY_LOG_LINE_LEN], int max);

#ifdef __cplusplus
}
#endif
