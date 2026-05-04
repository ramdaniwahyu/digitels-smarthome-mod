#pragma once

#ifdef __cplusplus
extern "C" {
#endif

void gw_mqtt_init(void);
void gw_mqtt_start(void);
void gw_mqtt_publish_lamp_state(int lamp_id, int value);
void gw_mqtt_publish_group_state(int group_id, int value);
void gw_mqtt_publish_pairing_state(int active);
void gw_mqtt_publish_rf_event(unsigned long code);
void gw_mqtt_publish_lamp_map_state(int lamp_id);
void gw_mqtt_publish_rf_map_state(int index);

#ifdef __cplusplus
}
#endif
