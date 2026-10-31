cmake_minimum_required(VERSION 3.16)

# Komponen lokal (rf_receiver, idf-esp32-rf433, common_protocol)
set(EXTRA_COMPONENT_DIRS "components")

set(PROJECT_VER "1")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(relay_standalone)
