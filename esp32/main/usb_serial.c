/*
 * USB host side: open the 788T's CP2102 and set it up with CP210x vendor requests
 * (Silicon Labs AN571), the same settings pyserial uses on the Pi:
 * 8 data bits, no parity, 1 stop bit, no flow control, DTR and RTS on.
 */
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "esp_log.h"
#include "usb/usb_host.h"
#include "usb/cdc_acm_host.h"
#include "usb_serial.h"

static const char *TAG = "usb_serial";

#define CP210X_VID 0x10C4
#define CP210X_PID 0xEA60

/* CP210x vendor requests (bmRequestType 0x41 = host-to-device, vendor, interface). */
#define CP210X_REQTYPE      0x41
#define CP210X_IFC_ENABLE   0x00
#define CP210X_SET_LINE_CTL 0x03
#define CP210X_SET_BREAK    0x05
#define CP210X_SET_MHS      0x07
#define CP210X_SET_BAUDRATE 0x1E

static cdc_acm_dev_hdl_t s_dev;
static SemaphoreHandle_t s_lock;
static usb_serial_rx_cb_t s_rx;
static usb_serial_lost_cb_t s_lost;

static void usb_lib_task(void *arg)
{
    while (1) {
        uint32_t flags = 0;
        usb_host_lib_handle_events(portMAX_DELAY, &flags);
        if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) {
            usb_host_device_free_all();
        }
    }
}

static esp_err_t vendor_req(cdc_acm_dev_hdl_t h, uint8_t req, uint16_t value, uint8_t *data, uint16_t len)
{
    return cdc_acm_host_send_custom_request(h, CP210X_REQTYPE, req, value, 0 /* interface 0 */, len, data);
}

static bool data_cb(const uint8_t *data, size_t len, void *arg)
{
    if (s_rx && len) s_rx(data, len);
    return true;
}

static void event_cb(const cdc_acm_host_dev_event_data_t *event, void *ctx)
{
    switch (event->type) {
    case CDC_ACM_HOST_DEVICE_DISCONNECTED: {
        ESP_LOGW(TAG, "788T unplugged");
        bool was_current = false;
        xSemaphoreTake(s_lock, portMAX_DELAY);
        if (s_dev == event->data.cdc_hdl) {
            s_dev = NULL;
            was_current = true;
        }
        xSemaphoreGive(s_lock);
        cdc_acm_host_close(event->data.cdc_hdl);
        if (was_current && s_lost) s_lost("USB device disconnected");
        break;
    }
    case CDC_ACM_HOST_ERROR:
        ESP_LOGE(TAG, "USB error %d", event->data.error);
        break;
    default:
        break;
    }
}

/* Log every USB device that appears, so a wrong cable or a missing 5 V shows up in the log. */
static void new_dev_cb(usb_device_handle_t dev)
{
    const usb_device_desc_t *d;
    if (usb_host_get_device_descriptor(dev, &d) == ESP_OK)
        ESP_LOGI(TAG, "USB device attached: VID %04X PID %04X%s", d->idVendor, d->idProduct,
                 (d->idVendor == CP210X_VID && d->idProduct == CP210X_PID) ? " (788T CP2102)" : "");
}

esp_err_t usb_serial_init(usb_serial_rx_cb_t rx, usb_serial_lost_cb_t lost)
{
    s_rx = rx;
    s_lost = lost;
    s_lock = xSemaphoreCreateMutex();
    const usb_host_config_t host_cfg = {
        .skip_phy_setup = false,
        .intr_flags = ESP_INTR_FLAG_LEVEL1,
    };
    ESP_ERROR_CHECK(usb_host_install(&host_cfg));
    xTaskCreate(usb_lib_task, "usb_lib", 4096, NULL, 10, NULL);
    const cdc_acm_host_driver_config_t drv_cfg = {
        .driver_task_stack_size = 4096,
        .driver_task_priority = 10,
        .xCoreID = 0,
        .new_dev_cb = new_dev_cb,
    };
    ESP_ERROR_CHECK(cdc_acm_host_install(&drv_cfg));
    ESP_LOGI(TAG, "USB host ready");
    return ESP_OK;
}

esp_err_t usb_serial_open(uint32_t baud, const char **err_msg)
{
    usb_serial_close();
    const cdc_acm_host_device_config_t cfg = {
        .connection_timeout_ms = 1500,
        .out_buffer_size = 1024,
        .in_buffer_size = 1024,
        .event_cb = event_cb,
        .data_cb = data_cb,
        .user_arg = NULL,
    };
    cdc_acm_dev_hdl_t h = NULL;
    esp_err_t r = cdc_acm_host_open(CP210X_VID, CP210X_PID, 0, &cfg, &h);
    if (r != ESP_OK) {
        *err_msg = "No 788T found on USB. Check the cable, and set Connection Mode to USB/WaveAgent.";
        return r;
    }
    uint8_t b[4] = { baud & 0xFF, (baud >> 8) & 0xFF, (baud >> 16) & 0xFF, (baud >> 24) & 0xFF };
    if ((r = vendor_req(h, CP210X_IFC_ENABLE, 1, NULL, 0)) != ESP_OK ||
        (r = vendor_req(h, CP210X_SET_BAUDRATE, 0, b, sizeof b)) != ESP_OK ||
        (r = vendor_req(h, CP210X_SET_LINE_CTL, 0x0800, NULL, 0)) != ESP_OK ||  /* 8N1 */
        (r = vendor_req(h, CP210X_SET_MHS, 0x0303, NULL, 0)) != ESP_OK) {      /* DTR + RTS on */
        cdc_acm_host_close(h);
        *err_msg = "Found the 788T but could not set up its USB serial chip.";
        return r;
    }
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_dev = h;
    xSemaphoreGive(s_lock);
    ESP_LOGI(TAG, "opened CP210x @ %lu", (unsigned long)baud);
    return ESP_OK;
}

esp_err_t usb_serial_write(const uint8_t *data, size_t len)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    esp_err_t r = s_dev ? cdc_acm_host_data_tx_blocking(s_dev, data, len, 1000) : ESP_ERR_INVALID_STATE;
    xSemaphoreGive(s_lock);
    return r;
}

esp_err_t usb_serial_set_break(bool on)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    esp_err_t r = s_dev ? vendor_req(s_dev, CP210X_SET_BREAK, on ? 1 : 0, NULL, 0) : ESP_ERR_INVALID_STATE;
    xSemaphoreGive(s_lock);
    return r;
}

void usb_serial_close(void)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    cdc_acm_dev_hdl_t h = s_dev;
    s_dev = NULL;
    xSemaphoreGive(s_lock);
    if (h) {
        vendor_req(h, CP210X_IFC_ENABLE, 0, NULL, 0);
        cdc_acm_host_close(h);
        ESP_LOGI(TAG, "closed serial");
    }
}

bool usb_serial_is_open(void)
{
    return s_dev != NULL;
}
