# Build the web files (page with the bridge flag, manifest, service worker, icons) from ../pi/app first.
execute_process(
  COMMAND ${PYTHON} ${CMAKE_CURRENT_LIST_DIR}/../tools/prepare_app.py
  RESULT_VARIABLE prep_result)
# execute_process only runs when CMake configures, so reconfigure whenever the app or the script changes.
file(GLOB app_files ${CMAKE_CURRENT_LIST_DIR}/../../pi/app/*)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${app_files} ${CMAKE_CURRENT_LIST_DIR}/../tools/prepare_app.py)
if(NOT prep_result EQUAL 0)
  message(FATAL_ERROR "tools/prepare_app.py failed (is ../pi/app built? run build.py)")
endif()

idf_component_register(
  SRCS "main.c" "usb_serial.c"
  INCLUDE_DIRS "."
  REQUIRES esp_wifi esp_netif esp_event nvs_flash esp_http_server usb driver
  EMBED_FILES "www/index.html.gz" "www/sw.js" "www/manifest.webmanifest" "www/icon-192.png" "www/icon-512.png")
