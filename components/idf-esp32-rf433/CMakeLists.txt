idf_component_register(
    SRC_DIRS "src"
    INCLUDE_DIRS "." "include" "private_include"
    REQUIRES esp_timer esp_driver_gpio esp_driver_rmt
)