idf_component_register(
    SRCS "digitels_config.c" "digitels_power.c"
    INCLUDE_DIRS "include"
    REQUIRES nvs_flash esp_system freertos esp_driver_gpio
)
