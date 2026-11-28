cmake_minimum_required(VERSION 3.22)
project(fortissimo_engine LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Oboe comes from its Prefab AAR (com.google.oboe:oboe).
find_package(oboe REQUIRED CONFIG)

add_library(fortissimo_engine SHARED
    audio_engine.cpp
    jni_bridge.cpp
    mic_probe.cpp
)
target_include_directories(fortissimo_engine PRIVATE include)
target_compile_options(fortissimo_engine PRIVATE -Wall -Wextra -Wpedantic -Werror)
target_link_libraries(fortissimo_engine PRIVATE oboe::oboe log)
