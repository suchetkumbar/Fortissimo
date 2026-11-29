# Host-side tests for the engine's platform-independent C++ (no Android, no Oboe).
#   cmake -S android/engine/src/test/cpp -B build/native-tests && cmake --build build/native-tests
#   ctest --test-dir build/native-tests --output-on-failure
cmake_minimum_required(VERSION 3.22)
project(fortissimo_engine_tests LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
enable_testing()

add_executable(tone_generator_test tone_generator_test.cpp)
target_include_directories(tone_generator_test PRIVATE ../../main/cpp/include)
if(MSVC)
  target_compile_options(tone_generator_test PRIVATE /W4 /WX)
else()
  target_compile_options(tone_generator_test PRIVATE -Wall -Wextra -Wpedantic -Werror)
endif()
add_test(NAME tone_generator COMMAND tone_generator_test)

add_executable(track_player_test track_player_test.cpp)
target_include_directories(track_player_test PRIVATE ../../main/cpp/include)
if(MSVC)
  target_compile_options(track_player_test PRIVATE /W4 /WX)
else()
  target_compile_options(track_player_test PRIVATE -Wall -Wextra -Wpedantic -Werror)
endif()
add_test(NAME track_player COMMAND track_player_test)
