idf_component_register(
    SRCS "digitels_ota.c"
    INCLUDE_DIRS "include"
    REQUIRES
        common_protocol
        esp_https_ota
        esp_http_client
        esp_wifi
        esp_event
        esp_netif
        esp_app_format
        esp-tls
        app_update
        cjson
)
