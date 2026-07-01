#include "gateway_rf.h"
#include "gateway_routes.h"
#include "gateway_mqtt.h"
#include "rf_receiver.h"
#include "app_config.h"

#include <string.h>
#include <stdio.h>

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"

#include "esp_log.h"

#define RF_QUEUE_LEN        24

// Tambahkan deklarasi ini agar compiler mengenali fungsi dari komponen rf_receiver
extern uint16_t rf_receiver_protocol(void);

typedef struct {
    uint32_t code;
    uint16_t protocol;
} rf_event_t_local;

static QueueHandle_t s_rf_queue = NULL;

static uint32_t s_last_rf_code = 0;
static uint32_t s_last_rf_time_ms = 0;

static void rf_rx_task(void *arg) {
    while (1) {
        if (rf_receiver_available()) {
            uint32_t code = rf_receiver_read();
            // Ambil informasi protokol dari wrapper
            uint16_t protocol = rf_receiver_protocol();

            if (code != 0) {
                if (s_rf_queue) {
                    rf_event_t_local ev = { .code = code, .protocol = protocol };
                    xQueueSend(s_rf_queue, &ev, 0);
                }
            }
            rf_receiver_reset();
        } else {
            vTaskDelay(pdMS_TO_TICKS(1));
        }
    }
}

static void rf_process_task(void *arg) {
    rf_event_t_local ev;

    while (1) {
        if (xQueueReceive(s_rf_queue, &ev, portMAX_DELAY) == pdPASS) {
            gw_rf_process_code(ev.code, ev.protocol);
        }
    }
}

void gw_rf_init(void) {
    if (!s_rf_queue) {
        s_rf_queue = xQueueCreate(RF_QUEUE_LEN, sizeof(rf_event_t_local));
    }
    rf_receiver_init();
}

void gw_rf_start(void) {
    xTaskCreate(rf_rx_task, "gw_rf_rx", 4096, NULL, 10, NULL);
    xTaskCreate(rf_process_task, "gw_rf_proc", 4096, NULL, 6, NULL);
}

void gw_rf_process_code(uint32_t code, uint16_t protocol) {
    if (code == 0) return;

    uint32_t now = xTaskGetTickCount() * portTICK_PERIOD_MS;
    if (code == s_last_rf_code && (now - s_last_rf_time_ms) < 500) {
        s_last_rf_time_ms = now;
        return;
    }
    s_last_rf_code = code;
    s_last_rf_time_ms = now;

    printf("[RF433] Kode diterima: %lu | Protokol: %d\n", (unsigned long)code, protocol);

    gw_mqtt_publish_rf_event(code);
    int idx = gw_find_rf_route_by_code(code);
    if (idx >= 0) {
        rf_route_t *rf = gw_rf_routes();
        rf_route_t route;
        gw_routes_lock();
        route = rf[idx];
        gw_routes_unlock();
        gw_execute_rf_route(&route);
    }
}
