idf_component_register(
    SRCS "radio_link.c"
    INCLUDE_DIRS "include"
    REQUIRES esp_wifi esp_netif crypto_port
)