#pragma once

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*gw_mqtt_room_update_cb_t)(const char *room_name);

void gw_mqtt_init(void);
void gw_mqtt_start(void);
void gw_mqtt_stop(void);
void gw_mqtt_restart(void);
void gw_mqtt_network_down(void);
void gw_mqtt_set_room_update_callback(gw_mqtt_room_update_cb_t cb);
void gw_mqtt_publish_lamp_state(int lamp_id, int value);
void gw_mqtt_publish_group_state(int group_id, int value);
void gw_mqtt_publish_pairing_state(int active);
void gw_mqtt_publish_rf_event(unsigned long code);
void gw_mqtt_publish_lamp_map_state(int lamp_id);
void gw_mqtt_publish_all_lamp_map_state(void);
void gw_mqtt_publish_rf_map_state(int index);
void gw_mqtt_publish_ota_status(const char *role, int node_id, const char *status, const char *message);
void gw_mqtt_publish_ota_status_ex(const char *role, int node_id, const char *status, const char *message,
                                     int progress, const char *from_version, const char *to_version);
void gw_mqtt_publish_ota_online_with_cmd_id(const char *cmd_id);
const char* gw_mqtt_get_current_cmd_id(void);

#ifdef __cplusplus
}
#endif
