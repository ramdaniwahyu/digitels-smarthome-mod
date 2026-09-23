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
#define DIGITELS_POWER_WATCHDOG_TASK_STACK 2048
#define DIGITELS_POWER_WATCHDOG_TASK_PRIO 12

// Pairing indicator blink timings
#define PAIRING_BLINK_FAST_HIGH_MS  100  // GW pairing: 100ms on (200ms cycle - cepat)
#define PAIRING_BLINK_FAST_LOW_MS   100  // GW pairing: 100ms off
#define PAIRING_BLINK_SLOW_HIGH_MS 800  // RF pairing: 800ms on (2000ms cycle - sangat lambat)
#define PAIRING_BLINK_SLOW_LOW_MS   1200 // RF pairing: 1200ms off

static const char *TAG = "digitels_power";
static bool s_power_watchdog_started = false;
static volatile pairing_indicator_mode_t s_pairing_mode = PAIRING_MODE_NONE;

static void power_watchdog_task(void *arg) {
    (void)arg;

    while (1) {
        if (s_pairing_mode == PAIRING_MODE_GW) {
            // Gateway pairing: FAST blink (300ms cycle)
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 1);
            vTaskDelay(pdMS_TO_TICKS(PAIRING_BLINK_FAST_HIGH_MS));
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 0);
            vTaskDelay(pdMS_TO_TICKS(PAIRING_BLINK_FAST_LOW_MS));
        } else if (s_pairing_mode == PAIRING_MODE_RF) {
            // RF pairing: SLOW blink (1000ms cycle)
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 1);
            vTaskDelay(pdMS_TO_TICKS(PAIRING_BLINK_SLOW_HIGH_MS));
            gpio_set_level(DIGITELS_POWER_WATCHDOG_GPIO, 0);
            vTaskDelay(pdMS_TO_TICKS(PAIRING_BLINK_SLOW_LOW_MS));
        } else {
            // Normal watchdog pulse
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
    if (active) {
        digitels_power_watchdog_set_pairing_indicator_mode(PAIRING_MODE_GW);
    } else {
        digitels_power_watchdog_set_pairing_indicator_mode(PAIRING_MODE_NONE);
    }
}

void digitels_power_watchdog_set_pairing_indicator_mode(pairing_indicator_mode_t mode) {
    if (s_pairing_mode == mode) {
        return;
    }

    s_pairing_mode = mode;

    if (mode == PAIRING_MODE_NONE) {
        ESP_LOGI(TAG, "watchdog GPIO%d pairing indicator OFF",
                 DIGITELS_POWER_WATCHDOG_GPIO);
    } else if (mode == PAIRING_MODE_GW) {
        ESP_LOGI(TAG, "watchdog GPIO%d GW pairing: FAST blink (300ms cycle)",
                 DIGITELS_POWER_WATCHDOG_GPIO);
    } else if (mode == PAIRING_MODE_RF) {
        ESP_LOGI(TAG, "watchdog GPIO%d RF pairing: SLOW blink (1000ms cycle)",
                 DIGITELS_POWER_WATCHDOG_GPIO);
    }
}
