idf_component_register(
    SRC_DIRS "src"
    INCLUDE_DIRS "." "include" "private_include"
    REQUIRES driver esp_timer
)