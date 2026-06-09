cmake_minimum_required(VERSION 3.16)

set(EXTRA_COMPONENT_DIRS
    "../../components/common_protocol"
    "../../components/crypto_port"
    "../../components/radio_link"
    "../../components/rf_receiver"
    "../../components/ota_manager"
    "../../components/idf-esp32-rf433"
    "../../components/storage_port"
)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

project(smarthome_dimmer)
