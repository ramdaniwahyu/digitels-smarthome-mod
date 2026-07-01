cmake_minimum_required(VERSION 3.16)

# Gateway 1BR memakai source gateway utama, hanya beda sdkconfig.defaults.
set(EXTRA_COMPONENT_DIRS "../../components")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(smarthome-gateway-1br)
