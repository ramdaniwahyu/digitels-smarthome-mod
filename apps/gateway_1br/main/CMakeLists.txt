set(GATEWAY_MAIN_DIR "${CMAKE_CURRENT_LIST_DIR}/../../gateway/main")

idf_component_register(
    SRCS
        "${GATEWAY_MAIN_DIR}/app_main.c"
        "${GATEWAY_MAIN_DIR}/gateway_nextion.c"
    INCLUDE_DIRS
        "."
        "${GATEWAY_MAIN_DIR}"
    REQUIRES gateway_core nvs_flash esp_wifi esp_netif radio_link crypto_port common_protocol ota_manager app_update cjson esp_driver_gpio esp_driver_uart
)
