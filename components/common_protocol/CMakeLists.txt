idf_component_register(
    SRCS "proto.c" "digitels_config.c" "lamp_catalog.c" "digitels_power.c"
    INCLUDE_DIRS "include"
    REQUIRES cjson nvs_flash esp_system freertos esp_driver_gpio
)
