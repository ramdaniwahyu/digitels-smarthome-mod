idf_component_register(
    SRCS "app_main.c" "gateway_logic.c" "gateway_mqtt.c" "gateway_protocol.c" 
         "gateway_registry.c" "gateway_rf.c" "gateway_routes.c" "gateway_store.c" "gateway_sync.c"
    INCLUDE_DIRS "."
    REQUIRES nvs_flash mqtt esp_wifi esp_netif radio_link crypto_port common_protocol rf_receiver mbedtls ota_manager app_update
)
