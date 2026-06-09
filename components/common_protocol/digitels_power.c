#include "digitels_power.h"

#include "driver/gpio.h"
#include "esp_err.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <stdbool.h>

#define DIGITELS_POWER_WATCHDOG_GPIO GPIO_NUM_14
#define DIGITELS_POWER_WATCHDOG_PULSE_HIGH_MS 5
#define DIGITELS_POWER_WATCHDOG_PULSE_PERIOD_MS 1000
#define DIGITELS_POWER_PAIRING_HIGH_MS 300
#define DIGITELS_POWER_PAIRING_LOW_MS 300
#define DIGITELS_POWER_WATCHDOG_TASK_STACK 2048
#define DIGITELS_POWER_WATCHDOG_TASK_PRIO 12

static const char *TAG = "digitels_power";
static bool s_power_watchdog_started = false;
static volatile bool s_pairing_indicator_active = false;

static void power_watchdog_task(void *arg) {
    (void)arg;

    while (1) {
        if (s_pairing_indicator_active) {
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 1);
            vTaskDelay(pdMS_TO_TICKS(DIGITELS_POWER_PAIRING_HIGH_MS));
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 0);
            vTaskDelay(pdMS_TO_TICKS(DIGITELS_POWER_PAIRING_LOW_MS));
        } else {
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 1);
            vTaskDelay(pdMS_TO_TICKS(DIGITELS_POWER_WATCHDOG_PULSE_HIGH_MS));
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 0);
            vTaskDelay(pdMS_TO_TICKS(DIGITELS_POWER_WATCHDOG_PULSE_PERIOD_MS -
                                     DIGITELS_POWER_WATCHDOG_PULSE_HIGH_MS));
        }
    }
}

void digitels_power_watchdog_start(void) {
    if (s_power_watchdog_started) {
        return;
    }

    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << DIGITELS_POWER_WATCHDOG_GPIO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&io_conf));
    ESP_ERROR_CHECK(gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 0));

    BaseType_t task_ok = xTaskCreate(power_watchdog_task,
                                     "power_wdt",
                                     DIGITELS_POWER_WATCHDOG_TASK_STACK,
                                     NULL,
                                     DIGITELS_POWER_WATCHDOG_TASK_PRIO,
                                     NULL);
    ESP_ERROR_CHECK(task_ok == pdPASS ? ESP_OK : ESP_FAIL);
    s_power_watchdog_started = true;

    ESP_LOGI(TAG, "watchdog GPIO%d pulse %d ms every %d ms",
             DIGITELS_POWER_WATCHDOG_GPIO,
             DIGITELS_POWER_WATCHDOG_PULSE_HIGH_MS,
             DIGITELS_POWER_WATCHDOG_PULSE_PERIOD_MS);
}

void digitels_power_watchdog_set_pairing_indicator(bool active) {
    if (s_pairing_indicator_active == active) {
        return;
    }

    s_pairing_indicator_active = active;
    ESP_LOGI(TAG, "watchdog GPIO%d pairing indicator %s",
             DIGITELS_POWER_WATCHDOG_GPIO,
             active ? "on" : "off");
}
