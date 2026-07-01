set(room_controller_srcs
    "app_main.c"
)

if(CONFIG_DIGITELS_ROLE_LCD_GATEWAY OR CONFIG_DIGITELS_ROLE_LCD_NODE)
    list(APPEND room_controller_srcs
        "../../lcd/main/lcd_logic.c"
        "../../lcd/main/lcd_store.c"
        "../../lcd/main/nextion_uart.c"
    )
endif()

idf_component_register(
    SRCS ${room_controller_srcs}
    INCLUDE_DIRS
        "."
        "../../lcd/main"
    REQUIRES
        common_protocol
        gateway_core
        radio_link
        storage_port
        crypto_port
        ota_manager
        app_update
        esp_wifi
        esp_event
        esp_netif
        nvs_flash
        cjson
        esp_driver_uart
        esp_driver_gpio
        esp_http_client
        esp-tls
)
