#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

void gw_sync_init(void);
void gw_sync_start(void);
void gw_sync_send_time_to_lcds(void);
void gw_sync_set_wifi_connected(bool connected);
bool gw_sync_is_wifi_connected(void);

#ifdef __cplusplus
}
#endif
