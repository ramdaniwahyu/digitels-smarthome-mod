cmake_minimum_required(VERSION 3.16)

# Beri tahu ESP-IDF di mana folder components custom kita berada
set(EXTRA_COMPONENT_DIRS "../../components")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(smarthome-gateway)