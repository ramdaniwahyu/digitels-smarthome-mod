# Base sources - always compiled
set(OTA_SRCS "digitels_ota.c")

# Detect device type based on path
# LCD Pure (apps/2br/lcd) - no WiFi at boot, uses HTTP download + MQTT
# Gateway variants (gateway_lcd, relay, dimmer) - have WiFi/MQTT, uses esp_http_client + esp_ota_ops

string(TOUPPER "${CMAKE_SOURCE_DIR}" CMAKE_SOURCE_DIR_UPPER)

if(CMAKE_SOURCE_DIR_UPPER MATCHES "APPS[/\\\\]2BR[/\\\\]LCD$" OR CMAKE_SOURCE_DIR_UPPER MATCHES "APPS[/\\\\]1BR[/\\\\]LCD$")
    # Pure LCD - use LCD-specific OTA (no WiFi at boot, uses MQTT for status)
    list(APPEND OTA_SRCS "digitels_ota_lcd.c")
    message(STATUS "OTA: Building for Pure LCD")
else()
    # Gateway variants (gateway_lcd, relay, dimmer) - use Gateway OTA
    list(APPEND OTA_SRCS "digitels_ota_gateway.c")
    message(STATUS "OTA: Building for Gateway")
endif()

idf_component_register(
    SRCS ${OTA_SRCS}
    INCLUDE_DIRS "include"
    REQUIRES
        common_protocol
        esp_http_client
        esp_wifi
        esp_event
        esp_netif
        esp_app_format
        esp-tls
        app_update
        cjson
        radio_link
        mqtt
)
