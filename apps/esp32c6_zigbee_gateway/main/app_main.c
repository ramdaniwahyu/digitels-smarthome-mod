#include <ctype.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "esp_check.h"
#include "esp_err.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "aps/esp_zigbee_aps.h"
#include "bdb/esp_zigbee_bdb_commissioning.h"
#include "esp_zigbee_core.h"
#include "ezbee/zha.h"
#include "nwk/esp_zigbee_nwk.h"
#include "nvs_flash.h"
#include "platform/esp_zigbee_platform.h"
#include "zcl/esp_zigbee_zcl_command.h"
#include "zcl/esp_zigbee_zcl_core.h"
#include "zcl/esp_zigbee_zcl_on_off.h"
#include "zdo/esp_zigbee_zdo_common.h"
#include "zdo/esp_zigbee_zdo_command.h"

#define ZB_GATEWAY_ENDPOINT 1
#define ZB_PRIMARY_CHANNEL_MASK ESP_ZB_TRANSCEIVER_ALL_CHANNELS_MASK
#define ZB_PERMIT_JOIN_SECONDS 180
#define ZB_CONSOLE_TASK_STACK 4096
#define ZB_MAIN_TASK_STACK 8192
#define ZB_MAX_LIGHTS 32
#define ZB_STORAGE_PARTITION_NAME "zb_storage"

static const char *TAG = "c6_zb_gateway";

void mbedtls_entropy_compat_link_anchor(void);

typedef struct {
    bool used;
    uint16_t short_addr;
    uint8_t endpoint;
    esp_zb_ieee_addr_t ieee_addr;
} zb_light_t;

static zb_light_t s_lights[ZB_MAX_LIGHTS];

static void find_on_off_light_cb(esp_zb_zdp_status_t zdo_status, uint16_t addr, uint8_t endpoint, void *user_ctx);
static void active_ep_cb(esp_zb_zdp_status_t zdo_status, uint8_t ep_count, uint8_t *ep_id_list, void *user_ctx);
static void simple_desc_cb(esp_zb_zdp_status_t zdo_status, esp_zb_af_simple_desc_1_1_t *simple_desc, void *user_ctx);

static bool parse_u32_token(char **cursor, uint32_t *value) {
    char *p = *cursor;
    while (*p != '\0' && isspace((unsigned char)*p)) {
        p++;
    }
    if (*p == '\0') {
        return false;
    }

    char *end = NULL;
    unsigned long parsed = strtoul(p, &end, 0);
    if (end == p) {
        return false;
    }

    *value = (uint32_t)parsed;
    *cursor = end;
    return true;
}

static void fill_basic_cmd(esp_zb_zcl_basic_cmd_t *basic_cmd, uint16_t short_addr, uint8_t endpoint) {
    basic_cmd->src_endpoint = ZB_GATEWAY_ENDPOINT;
    basic_cmd->dst_endpoint = endpoint;
    basic_cmd->dst_addr_u.addr_short = short_addr;
}

static void init_nvs_partition(const char *partition_name) {
    esp_err_t ret = partition_name ? nvs_flash_init_partition(partition_name) : nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "Erasing %s NVS partition: %s",
                 partition_name ? partition_name : "default", esp_err_to_name(ret));
        ESP_ERROR_CHECK(partition_name ? nvs_flash_erase_partition(partition_name) : nvs_flash_erase());
        ret = partition_name ? nvs_flash_init_partition(partition_name) : nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);
}

static void bdb_start_top_level_commissioning_cb(uint8_t mode_mask) {
    ESP_RETURN_ON_FALSE(esp_zb_bdb_start_top_level_commissioning(mode_mask) == ESP_OK,
                        , TAG, "Failed to start Zigbee BDB commissioning");
}

static int find_light_by_addr_ep(uint16_t short_addr, uint8_t endpoint) {
    for (int i = 0; i < ZB_MAX_LIGHTS; i++) {
        if (s_lights[i].used &&
            s_lights[i].short_addr == short_addr &&
            s_lights[i].endpoint == endpoint) {
            return i;
        }
    }
    return -1;
}

static int add_or_update_light(uint16_t short_addr, uint8_t endpoint) {
    int index = find_light_by_addr_ep(short_addr, endpoint);
    if (index >= 0) {
        return index;
    }

    for (int i = 0; i < ZB_MAX_LIGHTS; i++) {
        if (!s_lights[i].used) {
            s_lights[i].used = true;
            s_lights[i].short_addr = short_addr;
            s_lights[i].endpoint = endpoint;
            esp_zb_ieee_address_by_short(short_addr, s_lights[i].ieee_addr);
            return i;
        }
    }

    ESP_LOGW(TAG, "light registry full");
    return -1;
}

static void print_devices(void) {
    ESP_LOGI(TAG, "Known On/Off lights:");
    for (int i = 0; i < ZB_MAX_LIGHTS; i++) {
        if (!s_lights[i].used) {
            continue;
        }
        ESP_LOGI(TAG,
                 "  [%d] short=0x%04X endpoint=%u ieee=%02x:%02x:%02x:%02x:%02x:%02x:%02x:%02x",
                 i, s_lights[i].short_addr, s_lights[i].endpoint,
                 s_lights[i].ieee_addr[7], s_lights[i].ieee_addr[6],
                 s_lights[i].ieee_addr[5], s_lights[i].ieee_addr[4],
                 s_lights[i].ieee_addr[3], s_lights[i].ieee_addr[2],
                 s_lights[i].ieee_addr[1], s_lights[i].ieee_addr[0]);
    }
}

static void print_network_info(void) {
    esp_zb_ieee_addr_t extended_pan_id;
    esp_zb_get_extended_pan_id(extended_pan_id);
    ESP_LOGI(TAG,
             "Network: ext_pan=%02x:%02x:%02x:%02x:%02x:%02x:%02x:%02x pan=0x%04X channel=%u short=0x%04X",
             extended_pan_id[7], extended_pan_id[6], extended_pan_id[5], extended_pan_id[4],
             extended_pan_id[3], extended_pan_id[2], extended_pan_id[1], extended_pan_id[0],
             esp_zb_get_pan_id(), esp_zb_get_current_channel(), esp_zb_get_short_address());
}

static void send_on_off_command_index(int index, uint8_t command_id) {
    if (index < 0 || index >= ZB_MAX_LIGHTS || !s_lights[index].used) {
        ESP_LOGW(TAG, "unknown light index: %d", index);
        return;
    }

    esp_zb_zcl_on_off_cmd_t cmd_req = {0};
    cmd_req.zcl_basic_cmd.src_endpoint = ZB_GATEWAY_ENDPOINT;
    cmd_req.zcl_basic_cmd.dst_endpoint = s_lights[index].endpoint;
    cmd_req.zcl_basic_cmd.dst_addr_u.addr_short = s_lights[index].short_addr;
    cmd_req.address_mode = ESP_ZB_APS_ADDR_MODE_16_ENDP_PRESENT;
    cmd_req.on_off_cmd_id = command_id;

    esp_zb_lock_acquire(portMAX_DELAY);
    esp_zb_zcl_on_off_cmd_req(&cmd_req);
    esp_zb_lock_release();

    ESP_LOGI(TAG, "sent On/Off command 0x%02X to [%d] short=0x%04X endpoint=%u",
             command_id, index, s_lights[index].short_addr, s_lights[index].endpoint);
}

static void send_on_off_command_addr(uint16_t short_addr, uint8_t endpoint, uint8_t command_id) {
    esp_zb_zcl_on_off_cmd_t cmd_req = {0};
    fill_basic_cmd(&cmd_req.zcl_basic_cmd, short_addr, endpoint);
    cmd_req.address_mode = ESP_ZB_APS_ADDR_MODE_16_ENDP_PRESENT;
    cmd_req.on_off_cmd_id = command_id;

    esp_zb_lock_acquire(portMAX_DELAY);
    uint8_t tsn = esp_zb_zcl_on_off_cmd_req(&cmd_req);
    esp_zb_lock_release();

    ESP_LOGI(TAG, "sent On/Off command 0x%02X to short=0x%04X endpoint=%u tsn=%u",
             command_id, short_addr, endpoint, tsn);
}

static void send_on_off_command_all(uint8_t command_id) {
    bool sent = false;
    for (int i = 0; i < ZB_MAX_LIGHTS; i++) {
        if (s_lights[i].used) {
            send_on_off_command_index(i, command_id);
            sent = true;
            vTaskDelay(pdMS_TO_TICKS(100));
        }
    }
    if (!sent) {
        ESP_LOGW(TAG, "no known On/Off lights yet");
    }
}

static void send_read_attr_command(uint16_t short_addr, uint8_t endpoint, uint16_t cluster_id, uint16_t attr_id) {
    uint16_t attr_field = attr_id;
    esp_zb_zcl_read_attr_cmd_t cmd_req = {0};
    fill_basic_cmd(&cmd_req.zcl_basic_cmd, short_addr, endpoint);
    cmd_req.address_mode = ESP_ZB_APS_ADDR_MODE_16_ENDP_PRESENT;
    cmd_req.clusterID = cluster_id;
    cmd_req.direction = ESP_ZB_ZCL_CMD_DIRECTION_TO_SRV;
    cmd_req.dis_default_resp = 0;
    cmd_req.attr_number = 1;
    cmd_req.attr_field = &attr_field;

    esp_zb_lock_acquire(portMAX_DELAY);
    uint8_t tsn = esp_zb_zcl_read_attr_cmd_req(&cmd_req);
    esp_zb_lock_release();

    ESP_LOGI(TAG, "read attr short=0x%04X ep=%u cluster=0x%04X attr=0x%04X tsn=%u",
             short_addr, endpoint, cluster_id, attr_id, tsn);
}

static void send_discover_attrs_command(uint16_t short_addr, uint8_t endpoint, uint16_t cluster_id,
                                        uint16_t start_attr_id) {
    esp_zb_zcl_disc_attr_cmd_t cmd_req = {0};
    fill_basic_cmd(&cmd_req.zcl_basic_cmd, short_addr, endpoint);
    cmd_req.address_mode = ESP_ZB_APS_ADDR_MODE_16_ENDP_PRESENT;
    cmd_req.cluster_id = cluster_id;
    cmd_req.direction = ESP_ZB_ZCL_CMD_DIRECTION_TO_SRV;
    cmd_req.dis_default_resp = 0;
    cmd_req.start_attr_id = start_attr_id;
    cmd_req.max_attr_number = 16;

    esp_zb_lock_acquire(portMAX_DELAY);
    uint8_t tsn = esp_zb_zcl_disc_attr_cmd_req(&cmd_req);
    esp_zb_lock_release();

    ESP_LOGI(TAG, "discover attrs short=0x%04X ep=%u cluster=0x%04X start=0x%04X tsn=%u",
             short_addr, endpoint, cluster_id, start_attr_id, tsn);
}

static void send_zcl_no_payload_command(uint16_t short_addr, uint8_t endpoint, uint16_t cluster_id,
                                        uint16_t command_id, uint16_t manuf_code) {
    esp_zb_zcl_custom_cluster_cmd_req_t cmd_req = {0};
    fill_basic_cmd(&cmd_req.zcl_basic_cmd, short_addr, endpoint);
    cmd_req.address_mode = ESP_ZB_APS_ADDR_MODE_16_ENDP_PRESENT;
    cmd_req.profile_id = ESP_ZB_AF_HA_PROFILE_ID;
    cmd_req.cluster_id = cluster_id;
    cmd_req.direction = ESP_ZB_ZCL_CMD_DIRECTION_TO_SRV;
    cmd_req.dis_default_resp = 0;
    cmd_req.manuf_specific = manuf_code ? 1 : 0;
    cmd_req.manuf_code = manuf_code;
    cmd_req.custom_cmd_id = command_id;
    cmd_req.data.type = ESP_ZB_ZCL_ATTR_TYPE_NULL;
    cmd_req.data.size = 0;
    cmd_req.data.value = NULL;

    esp_zb_lock_acquire(portMAX_DELAY);
    uint8_t tsn = esp_zb_zcl_custom_cluster_cmd_req(&cmd_req);
    esp_zb_lock_release();

    ESP_LOGI(TAG, "zcl cmd short=0x%04X ep=%u cluster=0x%04X cmd=0x%04X mfg=0x%04X tsn=%u",
             short_addr, endpoint, cluster_id, command_id, manuf_code, tsn);
}

static void discover_on_off_light(uint16_t short_addr) {
    esp_zb_zdo_match_desc_req_param_t req = {0};
    req.dst_nwk_addr = short_addr;
    req.addr_of_interest = short_addr;
    esp_zb_zdo_find_on_off_light(&req, find_on_off_light_cb, NULL);

    esp_zb_zdo_active_ep_req_param_t active_ep_req = {0};
    active_ep_req.addr_of_interest = short_addr;
    esp_zb_zdo_active_ep_req(&active_ep_req, active_ep_cb, (void *)(uintptr_t)short_addr);
}

static void find_on_off_light_cb(esp_zb_zdp_status_t zdo_status, uint16_t addr, uint8_t endpoint, void *user_ctx) {
    if (zdo_status != ESP_ZB_ZDP_STATUS_SUCCESS) {
        ESP_LOGW(TAG, "On/Off light discovery failed for short=0x%04X status=0x%02X", addr, zdo_status);
        return;
    }
    if (addr == 0xFFFF || endpoint == 0xFF) {
        ESP_LOGW(TAG, "On/Off light discovery returned no matching endpoint yet");
        return;
    }

    int index = add_or_update_light(addr, endpoint);
    ESP_LOGI(TAG, "Found On/Off light [%d] short=0x%04X endpoint=%u", index, addr, endpoint);
}

static void active_ep_cb(esp_zb_zdp_status_t zdo_status, uint8_t ep_count, uint8_t *ep_id_list, void *user_ctx) {
    uint16_t short_addr = (uint16_t)(uintptr_t)user_ctx;
    if (zdo_status != ESP_ZB_ZDP_STATUS_SUCCESS) {
        ESP_LOGW(TAG, "Active endpoint request failed for short=0x%04X status=0x%02X", short_addr, zdo_status);
        return;
    }
    if (ep_count == 0 || ep_id_list == NULL) {
        ESP_LOGW(TAG, "No active endpoints reported by short=0x%04X", short_addr);
        return;
    }

    ESP_LOGI(TAG, "Active endpoints short=0x%04X count=%u", short_addr, ep_count);
    for (uint8_t i = 0; i < ep_count; i++) {
        uint8_t endpoint = ep_id_list[i];
        ESP_LOGI(TAG, "  endpoint=%u", endpoint);

        esp_zb_zdo_simple_desc_req_param_t simple_req = {0};
        simple_req.addr_of_interest = short_addr;
        simple_req.endpoint = endpoint;
        uintptr_t ctx = ((uintptr_t)short_addr << 8) | endpoint;
        esp_zb_zdo_simple_desc_req(&simple_req, simple_desc_cb, (void *)ctx);
    }
}

static bool simple_desc_has_server_cluster(const esp_zb_af_simple_desc_1_1_t *simple_desc, uint16_t cluster_id) {
    if (simple_desc == NULL || simple_desc->app_cluster_list == NULL) {
        return false;
    }

    for (uint8_t i = 0; i < simple_desc->app_input_cluster_count; i++) {
        if (simple_desc->app_cluster_list[i] == cluster_id) {
            return true;
        }
    }
    return false;
}

static void log_simple_desc_clusters(const esp_zb_af_simple_desc_1_1_t *simple_desc, uint16_t short_addr) {
    ESP_LOGI(TAG,
             "Simple desc short=0x%04X endpoint=%u profile=0x%04X device=0x%04X in=%u out=%u",
             short_addr, simple_desc->endpoint, simple_desc->app_profile_id, simple_desc->app_device_id,
             simple_desc->app_input_cluster_count, simple_desc->app_output_cluster_count);

    if (simple_desc->app_cluster_list == NULL) {
        return;
    }

    for (uint8_t i = 0; i < simple_desc->app_input_cluster_count; i++) {
        ESP_LOGI(TAG, "  server cluster=0x%04X", simple_desc->app_cluster_list[i]);
    }
    for (uint8_t i = 0; i < simple_desc->app_output_cluster_count; i++) {
        uint8_t offset = simple_desc->app_input_cluster_count + i;
        ESP_LOGI(TAG, "  client cluster=0x%04X", simple_desc->app_cluster_list[offset]);
    }
}

static void simple_desc_cb(esp_zb_zdp_status_t zdo_status, esp_zb_af_simple_desc_1_1_t *simple_desc, void *user_ctx) {
    uintptr_t ctx = (uintptr_t)user_ctx;
    uint16_t short_addr = (uint16_t)(ctx >> 8);
    uint8_t requested_endpoint = (uint8_t)(ctx & 0xFF);

    if (zdo_status != ESP_ZB_ZDP_STATUS_SUCCESS || simple_desc == NULL) {
        ESP_LOGW(TAG, "Simple desc request failed for short=0x%04X endpoint=%u status=0x%02X",
                 short_addr, requested_endpoint, zdo_status);
        return;
    }

    log_simple_desc_clusters(simple_desc, short_addr);

    if (simple_desc_has_server_cluster(simple_desc, ESP_ZB_ZCL_CLUSTER_ID_ON_OFF)) {
        int index = add_or_update_light(short_addr, simple_desc->endpoint);
        ESP_LOGI(TAG, "Found On/Off server [%d] short=0x%04X endpoint=%u",
                 index, short_addr, simple_desc->endpoint);
    }
}

void esp_zb_app_signal_handler(esp_zb_app_signal_t *signal_struct) {
    uint32_t *signal = signal_struct->p_app_signal;
    esp_err_t err_status = signal_struct->esp_err_status;
    esp_zb_app_signal_type_t sig_type = *signal;

    switch (sig_type) {
    case ESP_ZB_ZDO_SIGNAL_SKIP_STARTUP:
        ESP_LOGI(TAG, "Initialize Zigbee stack");
        esp_zb_bdb_start_top_level_commissioning(ESP_ZB_BDB_MODE_INITIALIZATION);
        break;

    case ESP_ZB_BDB_SIGNAL_DEVICE_FIRST_START:
    case ESP_ZB_BDB_SIGNAL_DEVICE_REBOOT:
        if (err_status == ESP_OK) {
            ESP_LOGI(TAG, "Coordinator started in%s factory-reset mode",
                     esp_zb_bdb_is_factory_new() ? "" : " non");
            if (esp_zb_bdb_is_factory_new()) {
                ESP_LOGI(TAG, "Start network formation");
                esp_zb_bdb_start_top_level_commissioning(ESP_ZB_BDB_MODE_NETWORK_FORMATION);
            } else {
                print_network_info();
                esp_zb_bdb_open_network(ZB_PERMIT_JOIN_SECONDS);
                ESP_LOGI(TAG, "Coordinator rebooted, permit join opened");
            }
        } else {
            ESP_LOGW(TAG, "%s failed: %s, retrying",
                     esp_zb_zdo_signal_to_string(sig_type), esp_err_to_name(err_status));
            esp_zb_scheduler_alarm((esp_zb_callback_t)bdb_start_top_level_commissioning_cb,
                                   ESP_ZB_BDB_MODE_INITIALIZATION, 1000);
        }
        break;

    case ESP_ZB_BDB_SIGNAL_FORMATION:
        if (err_status == ESP_OK) {
            ESP_LOGI(TAG, "Formed Zigbee coordinator network");
            print_network_info();
            esp_zb_bdb_start_top_level_commissioning(ESP_ZB_BDB_MODE_NETWORK_STEERING);
        } else {
            ESP_LOGW(TAG, "Network formation failed: %s, retrying", esp_err_to_name(err_status));
            esp_zb_scheduler_alarm((esp_zb_callback_t)bdb_start_top_level_commissioning_cb,
                                   ESP_ZB_BDB_MODE_NETWORK_FORMATION, 1000);
        }
        break;

    case ESP_ZB_BDB_SIGNAL_STEERING:
        if (err_status == ESP_OK) {
            ESP_LOGI(TAG, "Network steering started");
            esp_zb_bdb_open_network(ZB_PERMIT_JOIN_SECONDS);
        } else {
            ESP_LOGW(TAG, "Network steering failed: %s", esp_err_to_name(err_status));
        }
        break;

    case ESP_ZB_ZDO_SIGNAL_DEVICE_ANNCE: {
        esp_zb_zdo_signal_device_annce_params_t *params =
            (esp_zb_zdo_signal_device_annce_params_t *)esp_zb_app_signal_get_params(signal);
        ESP_LOGI(TAG, "New device commissioned/rejoined short=0x%04X", params->device_short_addr);

        discover_on_off_light(params->device_short_addr);
        break;
    }

    case ESP_ZB_ZDO_SIGNAL_DEVICE_AUTHORIZED: {
        esp_zb_zdo_signal_device_authorized_params_t *params =
            (esp_zb_zdo_signal_device_authorized_params_t *)esp_zb_app_signal_get_params(signal);
        ESP_LOGI(TAG, "Device authorized short=0x%04X status=0x%02X",
                 params->short_addr, params->authorization_status);
        discover_on_off_light(params->short_addr);
        break;
    }

    case ESP_ZB_NWK_SIGNAL_PERMIT_JOIN_STATUS:
        if (err_status == ESP_OK) {
            uint8_t seconds = *(uint8_t *)esp_zb_app_signal_get_params(signal);
            ESP_LOGI(TAG, "Permit join %s for network 0x%04X (%u seconds)",
                     seconds ? "open" : "closed", esp_zb_get_pan_id(), seconds);
        }
        break;

    default:
        ESP_LOGI(TAG, "ZDO signal: %s (0x%X), status: %s",
                 esp_zb_zdo_signal_to_string(sig_type), sig_type, esp_err_to_name(err_status));
        break;
    }
}

static void log_attr_value(const esp_zb_zcl_attribute_t *attribute) {
    const uint8_t *data = (const uint8_t *)attribute->data.value;
    uint16_t len = attribute->data.size;
    if (data == NULL || len == 0) {
        ESP_LOGI(TAG, "    attr=0x%04X type=0x%02X size=%u", attribute->id, attribute->data.type, len);
        return;
    }

    char hex[49] = {0};
    uint16_t shown = len > 16 ? 16 : len;
    for (uint16_t i = 0; i < shown; i++) {
        snprintf(hex + (i * 3), sizeof(hex) - (i * 3), "%02X ", data[i]);
    }
    ESP_LOGI(TAG, "    attr=0x%04X type=0x%02X size=%u value=%s%s",
             attribute->id, attribute->data.type, len, hex, len > shown ? "..." : "");
}

static esp_err_t zcl_action_handler(esp_zb_core_action_callback_id_t callback_id, const void *message) {
    switch (callback_id) {
    case ESP_ZB_CORE_CMD_READ_ATTR_RESP_CB_ID: {
        const esp_zb_zcl_cmd_read_attr_resp_message_t *msg = message;
        ESP_LOGI(TAG, "Read attr response src=0x%04X ep=%u cluster=0x%04X status=0x%02X",
                 msg->info.src_address.u.short_addr, msg->info.src_endpoint, msg->info.cluster, msg->info.status);
        for (esp_zb_zcl_read_attr_resp_variable_t *var = msg->variables; var != NULL; var = var->next) {
            ESP_LOGI(TAG, "  status=0x%02X", var->status);
            log_attr_value(&var->attribute);
        }
        break;
    }
    case ESP_ZB_CORE_CMD_DISC_ATTR_RESP_CB_ID: {
        const esp_zb_zcl_cmd_discover_attributes_resp_message_t *msg = message;
        ESP_LOGI(TAG, "Discover attr response src=0x%04X ep=%u cluster=0x%04X complete=%u status=0x%02X",
                 msg->info.src_address.u.short_addr, msg->info.src_endpoint, msg->info.cluster,
                 msg->is_completed, msg->info.status);
        for (esp_zb_zcl_disc_attr_variable_t *var = msg->variables; var != NULL; var = var->next) {
            ESP_LOGI(TAG, "  attr=0x%04X type=0x%02X", var->attr_id, var->data_type);
        }
        break;
    }
    case ESP_ZB_CORE_CMD_DEFAULT_RESP_CB_ID: {
        const esp_zb_zcl_cmd_default_resp_message_t *msg = message;
        ESP_LOGI(TAG,
                 "Default response src=0x%04X ep=%u cluster=0x%04X resp_to_cmd=0x%02X status=0x%02X",
                 msg->info.src_address.u.short_addr, msg->info.src_endpoint, msg->info.cluster,
                 msg->resp_to_cmd, msg->status_code);
        break;
    }
    default:
        break;
    }
    return ESP_OK;
}

static void zigbee_task(void *pvParameters) {
    esp_zb_cfg_t zb_nwk_cfg = {
        .esp_zb_role = ESP_ZB_DEVICE_TYPE_COORDINATOR,
        .install_code_policy = false,
        .nwk_cfg = {
            .zczr_cfg = {
                .max_children = ZB_MAX_LIGHTS,
            },
        },
    };
    esp_zb_init(&zb_nwk_cfg);

    esp_zb_ep_list_t *ep_list = esp_zb_ep_list_create();
    esp_zb_cluster_list_t *cluster_list = esp_zb_zcl_cluster_list_create();
    esp_zb_endpoint_config_t ep_config = {
        .endpoint = ZB_GATEWAY_ENDPOINT,
        .app_profile_id = ESP_ZB_AF_HA_PROFILE_ID,
        .app_device_id = ESP_ZB_HA_REMOTE_CONTROL_DEVICE_ID,
        .app_device_version = 0,
    };

    esp_zb_attribute_list_t *basic_cluster = esp_zb_basic_cluster_create(NULL);
    char manufacturer[] = "Digitels";
    char model[] = "ESP32C6.Gateway";
    esp_zb_basic_cluster_add_attr(basic_cluster, ESP_ZB_ZCL_ATTR_BASIC_MANUFACTURER_NAME_ID, manufacturer);
    esp_zb_basic_cluster_add_attr(basic_cluster, ESP_ZB_ZCL_ATTR_BASIC_MODEL_IDENTIFIER_ID, model);
    esp_zb_cluster_list_add_basic_cluster(cluster_list, basic_cluster, ESP_ZB_ZCL_CLUSTER_SERVER_ROLE);
    esp_zb_cluster_list_add_identify_cluster(cluster_list, esp_zb_identify_cluster_create(NULL),
                                             ESP_ZB_ZCL_CLUSTER_SERVER_ROLE);
    esp_zb_cluster_list_add_basic_cluster(cluster_list, esp_zb_basic_cluster_create(NULL),
                                          ESP_ZB_ZCL_CLUSTER_CLIENT_ROLE);
    esp_zb_cluster_list_add_identify_cluster(cluster_list, esp_zb_identify_cluster_create(NULL),
                                             ESP_ZB_ZCL_CLUSTER_CLIENT_ROLE);
    esp_zb_cluster_list_add_on_off_cluster(cluster_list, esp_zb_on_off_cluster_create(NULL),
                                           ESP_ZB_ZCL_CLUSTER_CLIENT_ROLE);
    esp_zb_ep_list_add_gateway_ep(ep_list, cluster_list, ep_config);
    esp_zb_device_register(ep_list);
    esp_zb_core_action_handler_register(zcl_action_handler);

    esp_zb_set_primary_network_channel_set(ZB_PRIMARY_CHANNEL_MASK);
    ESP_ERROR_CHECK(esp_zb_start(false));
    esp_zb_stack_main_loop();
}

static void trim_line(char *line) {
    size_t len = strlen(line);
    while (len > 0 && isspace((unsigned char)line[len - 1])) {
        line[--len] = '\0';
    }
}

static int parse_index(const char *text) {
    char *end = NULL;
    long value = strtol(text, &end, 10);
    while (end && isspace((unsigned char)*end)) {
        end++;
    }
    if (!end || *end != '\0' || value < 0 || value >= ZB_MAX_LIGHTS) {
        return -1;
    }
    return (int)value;
}

static bool parse_addr_ep(char *args, uint16_t *short_addr, uint8_t *endpoint) {
    uint32_t parsed_short = 0;
    uint32_t parsed_ep = 0;
    if (!parse_u32_token(&args, &parsed_short) || !parse_u32_token(&args, &parsed_ep) ||
        parsed_short > 0xFFFF || parsed_ep > 0xFF) {
        return false;
    }

    *short_addr = (uint16_t)parsed_short;
    *endpoint = (uint8_t)parsed_ep;
    return true;
}

static void handle_manual_on_off(char *args, uint8_t command_id) {
    uint16_t short_addr = 0;
    uint8_t endpoint = 0;
    if (!parse_addr_ep(args, &short_addr, &endpoint)) {
        ESP_LOGW(TAG, "usage: onaddr|offaddr|toggleaddr <short> <endpoint>");
        return;
    }
    send_on_off_command_addr(short_addr, endpoint, command_id);
}

static void handle_read_command(char *args) {
    uint32_t parsed_short = 0;
    uint32_t parsed_ep = 0;
    uint32_t parsed_cluster = 0;
    uint32_t parsed_attr = 0;
    if (!parse_u32_token(&args, &parsed_short) || !parse_u32_token(&args, &parsed_ep) ||
        !parse_u32_token(&args, &parsed_cluster) || !parse_u32_token(&args, &parsed_attr) ||
        parsed_short > 0xFFFF || parsed_ep > 0xFF || parsed_cluster > 0xFFFF || parsed_attr > 0xFFFF) {
        ESP_LOGW(TAG, "usage: read <short> <endpoint> <cluster> <attr>");
        return;
    }
    send_read_attr_command((uint16_t)parsed_short, (uint8_t)parsed_ep,
                           (uint16_t)parsed_cluster, (uint16_t)parsed_attr);
}

static void handle_discover_command(char *args) {
    uint32_t parsed_short = 0;
    uint32_t parsed_ep = 0;
    uint32_t parsed_cluster = 0;
    uint32_t parsed_start = 0;
    if (!parse_u32_token(&args, &parsed_short) || !parse_u32_token(&args, &parsed_ep) ||
        !parse_u32_token(&args, &parsed_cluster) ||
        parsed_short > 0xFFFF || parsed_ep > 0xFF || parsed_cluster > 0xFFFF) {
        ESP_LOGW(TAG, "usage: discover <short> <endpoint> <cluster> [start_attr]");
        return;
    }
    if (!parse_u32_token(&args, &parsed_start)) {
        parsed_start = 0;
    }
    if (parsed_start > 0xFFFF) {
        ESP_LOGW(TAG, "start_attr must be 0..0xFFFF");
        return;
    }
    send_discover_attrs_command((uint16_t)parsed_short, (uint8_t)parsed_ep,
                                (uint16_t)parsed_cluster, (uint16_t)parsed_start);
}

static void handle_zcl_command(char *args) {
    uint32_t parsed_short = 0;
    uint32_t parsed_ep = 0;
    uint32_t parsed_cluster = 0;
    uint32_t parsed_cmd = 0;
    uint32_t parsed_mfg = 0;
    if (!parse_u32_token(&args, &parsed_short) || !parse_u32_token(&args, &parsed_ep) ||
        !parse_u32_token(&args, &parsed_cluster) || !parse_u32_token(&args, &parsed_cmd) ||
        parsed_short > 0xFFFF || parsed_ep > 0xFF || parsed_cluster > 0xFFFF || parsed_cmd > 0xFFFF) {
        ESP_LOGW(TAG, "usage: zcl <short> <endpoint> <cluster> <cmd> [manufacturer_code]");
        return;
    }
    if (!parse_u32_token(&args, &parsed_mfg)) {
        parsed_mfg = 0;
    }
    if (parsed_mfg > 0xFFFF) {
        ESP_LOGW(TAG, "manufacturer_code must be 0..0xFFFF");
        return;
    }
    send_zcl_no_payload_command((uint16_t)parsed_short, (uint8_t)parsed_ep,
                                (uint16_t)parsed_cluster, (uint16_t)parsed_cmd, (uint16_t)parsed_mfg);
}

static void handle_probe_command(char *args) {
    uint32_t parsed_short = 0;
    if (!parse_u32_token(&args, &parsed_short) || parsed_short > 0xFFFF) {
        ESP_LOGW(TAG, "usage: probe <short> [endpoint cluster attr]");
        return;
    }

    uint16_t short_addr = (uint16_t)parsed_short;
    discover_on_off_light(short_addr);

    uint32_t parsed_ep = 0;
    uint32_t parsed_cluster = 0;
    uint32_t parsed_attr = 0;
    if (*args == '\0') {
        return;
    }
    if (!parse_u32_token(&args, &parsed_ep) || !parse_u32_token(&args, &parsed_cluster) ||
        !parse_u32_token(&args, &parsed_attr) ||
        parsed_ep > 0xFF || parsed_cluster > 0xFFFF || parsed_attr > 0xFFFF) {
        ESP_LOGW(TAG, "usage: probe <short> [endpoint cluster attr]");
        return;
    }
    send_read_attr_command(short_addr, (uint8_t)parsed_ep, (uint16_t)parsed_cluster, (uint16_t)parsed_attr);
}

static void print_help(void) {
    printf("\nESP32-C6 Zigbee Gateway commands:\n");
    printf("  help\n");
    printf("  info\n");
    printf("  permit [seconds]\n");
    printf("  devices\n");
    printf("  on|off|toggle\n");
    printf("  on <index>\n");
    printf("  off <index>\n");
    printf("  toggle <index>\n");
    printf("  all on|off|toggle\n\n");
    printf("Manual ZCL probe/control:\n");
    printf("  onaddr <short> <endpoint>\n");
    printf("  offaddr <short> <endpoint>\n");
    printf("  toggleaddr <short> <endpoint>\n");
    printf("  read <short> <endpoint> <cluster> <attr>\n");
    printf("  discover <short> <endpoint> <cluster> [start_attr]\n");
    printf("  zcl <short> <endpoint> <cluster> <cmd> [manufacturer_code]\n\n");
    printf("  probe <short> [endpoint cluster attr]\n\n");
}

static void console_task(void *arg) {
    char line[192];

    print_help();
    printf("c6-zb> ");
    fflush(stdout);

    while (1) {
        if (!fgets(line, sizeof(line), stdin)) {
            vTaskDelay(pdMS_TO_TICKS(500));
            clearerr(stdin);
            continue;
        }

        trim_line(line);
        if (line[0] == '\0') {
            continue;
        }

        if (strcmp(line, "help") == 0) {
            print_help();
        } else if (strcmp(line, "info") == 0) {
            esp_zb_lock_acquire(portMAX_DELAY);
            print_network_info();
            esp_zb_lock_release();
        } else if (strcmp(line, "devices") == 0) {
            print_devices();
        } else if (strncmp(line, "permit", 6) == 0) {
            int seconds = ZB_PERMIT_JOIN_SECONDS;
            if (line[6] != '\0') {
                seconds = atoi(line + 6);
                if (seconds < 0 || seconds > 254) {
                    ESP_LOGW(TAG, "permit seconds must be 0..254");
                    goto prompt;
                }
            }
            esp_zb_lock_acquire(portMAX_DELAY);
            esp_zb_bdb_open_network((uint8_t)seconds);
            esp_zb_lock_release();
            ESP_LOGI(TAG, "permit join requested for %d seconds", seconds);
        } else if (strcmp(line, "on") == 0) {
            send_on_off_command_all(ESP_ZB_ZCL_CMD_ON_OFF_ON_ID);
        } else if (strcmp(line, "off") == 0) {
            send_on_off_command_all(ESP_ZB_ZCL_CMD_ON_OFF_OFF_ID);
        } else if (strcmp(line, "toggle") == 0) {
            send_on_off_command_all(ESP_ZB_ZCL_CMD_ON_OFF_TOGGLE_ID);
        } else if (strncmp(line, "on ", 3) == 0) {
            send_on_off_command_index(parse_index(line + 3), ESP_ZB_ZCL_CMD_ON_OFF_ON_ID);
        } else if (strncmp(line, "off ", 4) == 0) {
            send_on_off_command_index(parse_index(line + 4), ESP_ZB_ZCL_CMD_ON_OFF_OFF_ID);
        } else if (strncmp(line, "toggle ", 7) == 0) {
            send_on_off_command_index(parse_index(line + 7), ESP_ZB_ZCL_CMD_ON_OFF_TOGGLE_ID);
        } else if (strcmp(line, "all on") == 0) {
            send_on_off_command_all(ESP_ZB_ZCL_CMD_ON_OFF_ON_ID);
        } else if (strcmp(line, "all off") == 0) {
            send_on_off_command_all(ESP_ZB_ZCL_CMD_ON_OFF_OFF_ID);
        } else if (strcmp(line, "all toggle") == 0) {
            send_on_off_command_all(ESP_ZB_ZCL_CMD_ON_OFF_TOGGLE_ID);
        } else if (strncmp(line, "onaddr ", 7) == 0) {
            handle_manual_on_off(line + 7, ESP_ZB_ZCL_CMD_ON_OFF_ON_ID);
        } else if (strncmp(line, "offaddr ", 8) == 0) {
            handle_manual_on_off(line + 8, ESP_ZB_ZCL_CMD_ON_OFF_OFF_ID);
        } else if (strncmp(line, "toggleaddr ", 11) == 0) {
            handle_manual_on_off(line + 11, ESP_ZB_ZCL_CMD_ON_OFF_TOGGLE_ID);
        } else if (strncmp(line, "read ", 5) == 0) {
            handle_read_command(line + 5);
        } else if (strncmp(line, "discover ", 9) == 0) {
            handle_discover_command(line + 9);
        } else if (strncmp(line, "zcl ", 4) == 0) {
            handle_zcl_command(line + 4);
        } else if (strncmp(line, "probe ", 6) == 0) {
            handle_probe_command(line + 6);
        } else {
            ESP_LOGW(TAG, "unknown command: %s", line);
        }

prompt:
        printf("c6-zb> ");
        fflush(stdout);
    }
}

void app_main(void) {
    mbedtls_entropy_compat_link_anchor();

    init_nvs_partition(NULL);
    init_nvs_partition(ZB_STORAGE_PARTITION_NAME);

    esp_zb_platform_config_t config = {
        .radio_config = {
            .radio_mode = ZB_RADIO_MODE_NATIVE,
        },
        .host_config = {
            .host_connection_mode = ZB_HOST_CONNECTION_MODE_NONE,
        },
    };
    ESP_ERROR_CHECK(esp_zb_platform_config(&config));

    xTaskCreate(zigbee_task, "zigbee_main", ZB_MAIN_TASK_STACK, NULL, 5, NULL);
    xTaskCreate(console_task, "zb_console", ZB_CONSOLE_TASK_STACK, NULL, 4, NULL);
}
