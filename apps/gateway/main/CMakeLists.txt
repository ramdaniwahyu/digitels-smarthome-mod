idf_component_register(
    SRCS
        "app_main.c"
        "gateway_nextion.c"
    INCLUDE_DIRS "."
    REQUIRES gateway_core nvs_flash esp_wifi esp_netif radio_link crypto_port common_protocol ota_manager app_update cjson esp_driver_gpio esp_driver_uart
)
