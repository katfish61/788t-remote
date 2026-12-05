#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

/* The 788T's USB-B "box" port is a Silicon Labs CP2102 (VID 10C4, PID EA60). */

typedef void (*usb_serial_rx_cb_t)(const uint8_t *data, size_t len);  // called from the USB driver task
typedef void (*usb_serial_lost_cb_t)(const char *why);                 // device unplugged while open

esp_err_t usb_serial_init(usb_serial_rx_cb_t rx, usb_serial_lost_cb_t lost);
esp_err_t usb_serial_open(uint32_t baud, const char **err_msg);
esp_err_t usb_serial_write(const uint8_t *data, size_t len);
esp_err_t usb_serial_set_break(bool on);
void usb_serial_close(void);
bool usb_serial_is_open(void);
