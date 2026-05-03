#pragma once
#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MAX_LOCAL_RF_ROUTES 20

typedef struct {
    bool used;
    uint32_t code;
    uint8_t channel; // 0-5
} dimmer_rf_route_t;

void node_storage_init(void);
bool node_storage_load_gw_mac(uint8_t *mac);
void node_storage_save_gw_mac(const uint8_t *mac);
void node_storage_erase_gw_mac(void);
bool node_storage_load_lcd_mac(uint8_t *mac);
void node_storage_save_lcd_mac(const uint8_t *mac);
void node_storage_erase_lcd_mac(void);

bool node_storage_load_gw_channel(uint8_t *channel);
void node_storage_save_gw_channel(uint8_t channel);

void node_storage_load_rf(dimmer_rf_route_t *routes);
void node_storage_save_rf(const dimmer_rf_route_t *routes);
void node_storage_factory_reset(void);

#ifdef __cplusplus
}
#endif
