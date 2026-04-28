#include "driver/rf_receiver.h"
#include "rf433_types.h"
#include "rf433_pulse_parser.h"
#include "rf433_nec_parser.h"

#include <string.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <driver/gpio.h>
#include <esp_timer.h>
#include <esp_log.h>
#include <esp_rom_sys.h>

static const char *TAG = "rf433";

#define RF_CHECK(a, str, ret_val)                                 \
    if (!(a)) {                                                   \
        ESP_LOGE(TAG, "%s(%d): %s", __FUNCTION__, __LINE__, str); \
        return (ret_val);                                         \
    }

static gpio_num_t s_gpio_num = GPIO_NUM_NC;
static size_t s_pulses_queue_size = 256;
static size_t s_events_queue_size = 5;
static QueueHandle_t s_pulses_queue = NULL;
static QueueHandle_t s_events_queue = NULL;
static UBaseType_t s_parser_task_priority = 10;
static uint8_t s_events_mask = RF_EVENT_START | RF_EVENT_CONTINUE | RF_EVENT_STOP;

#define RF_MAX_PARSERS 16

static parser_t *parsers[RF_MAX_PARSERS];
static int parsers_num = 0;

/*****************************************************************************
 * Task for parsing pulses from RF module
 *****************************************************************************/

static void IRAM_ATTR rf_parser_task(void *arg) {
    ESP_LOGI(TAG, "start parsers task");

    pulse_t pulse;
    rf_event_t event;
    bool queue_full = false;
    for (;;) {
        if (xQueueReceive(s_pulses_queue, &pulse, portMAX_DELAY)) {
            // feed pulses to protocol parsers
            for (int n = 0; n < parsers_num; n++) {
                if (parsers[n]->input(parsers[n], &pulse, &event)) {
                    if (!(s_events_mask & BIT(event.action))) {
                        continue;
                    }
                    UBaseType_t res = xQueueSend(s_events_queue, &event, 500 / portTICK_PERIOD_MS);
                    if (res == pdFALSE) {
                        if (!queue_full) {
                            ESP_LOGE(TAG, "events queue is full");
                        }
                        queue_full = true;
                    } else {
                        queue_full = false;
                    }
                }
            }
        }
    }
    vTaskDelete(NULL);
}

/*****************************************************************************
 * Interrupt for getting pulses from RF module
 *****************************************************************************/

static void IRAM_ATTR rf_isr_handler(void *arg) {
    static uint32_t last_edge_time = 0;
    static int last_level = -1;
    static uint32_t valid_pulse_start = 0;
    static int valid_level = -1;
    static bool queue_full = false;

    uint32_t now_us = esp_timer_get_time();
    int level = gpio_get_level(s_gpio_num);

    if (last_level == -1) {
        last_level = level;
        valid_level = level;
        last_edge_time = now_us;
        valid_pulse_start = now_us;
        return;
    }

    if (level == last_level) {
        return;
    }

    uint32_t duration = now_us - last_edge_time;
    last_edge_time = now_us;
    last_level = level;

    // --- TRUE HARDWARE-LIKE DEBOUNCE FILTER ---
    // Mengabaikan noise < 80us secara utuh. Algoritma ini "menjahit" glitch
    // sehingga urutan High/Low sinyal saklar kinetik asli dijamin tidak rusak.
    if (duration < 80) {
        return;
    }

    if (valid_level == level) {
        // Glitch (noise SYN480R) berhasil diredam dan level tegangan kembali ke state valid.
        return;
    }

    pulse_t pulse;
    pulse.level = valid_level;
    pulse.time_us = now_us - valid_pulse_start;

    valid_level = level;
    valid_pulse_start = now_us;

    BaseType_t hp_task_awoken = pdFALSE;

    if (queue_full) {
        pulse_t reset_pulse = { .time_us = 0, .level = 0 };
        xQueueSendFromISR(s_pulses_queue, &reset_pulse, &hp_task_awoken);
    }

    BaseType_t res = xQueueSendFromISR(s_pulses_queue, &pulse, &hp_task_awoken);
    if (res == pdFALSE) {
        if (!queue_full) { // report only once
            esp_rom_printf("%s: pulses queue is full\n", TAG);
        }
        queue_full = true;
    } else {
        queue_full = false;
    }

    if (hp_task_awoken) {
        portYIELD_FROM_ISR();
    }
}

/*****************************************************************************
 * External interface
 *****************************************************************************/

esp_err_t rf_get_events_handle(QueueHandle_t *events) {
    RF_CHECK(events != NULL, "queue address error", ESP_ERR_INVALID_ARG);
    *events = s_events_queue;
    return ESP_OK;
}

esp_err_t rf_set_pin(gpio_num_t gpio_num) {
    RF_CHECK(GPIO_IS_VALID_GPIO(gpio_num), "GPIO number is not valid", ESP_ERR_INVALID_ARG);

    s_gpio_num = gpio_num;

    gpio_config_t io_conf = {
            .pin_bit_mask = (uint64_t) 0x1 << gpio_num,
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_PULLUP_DISABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE, // Matikan pull-down, biarkan IC SYN480R mengendalikan pin sepenuhnya
            .intr_type = GPIO_INTR_ANYEDGE,
    };
    return gpio_config(&io_conf);
}

esp_err_t rf_config(const rf_config_t *config) {
    RF_CHECK(rf_set_pin(config->gpio_num) == ESP_OK, "set GPIO for RF driver failed", ESP_ERR_INVALID_ARG);
    if (config->events_queue_size != 0) {
        s_events_queue_size = config->events_queue_size;
    }
    if (config->pulses_queue_size != 0) {
        s_pulses_queue_size = config->pulses_queue_size;
    }
    if (config->parser_task_priority != 0) {
        s_parser_task_priority = config->parser_task_priority;
    }
    s_events_mask = config->events;

    ESP_LOGI(TAG, "Pulses queue: %d | Events queue: %d | Events Mask: 0x%01x",
             config->pulses_queue_size, config->events_queue_size, s_events_mask);
    return ESP_OK;
}

static void add_parser(parser_t *parser, const char *name) {
    if (parser == NULL) {
        ESP_LOGE(TAG, "%s parser memory allocation error", name);
    } else if (parsers_num >= RF_MAX_PARSERS) {
        ESP_LOGE(TAG, "too many protocol parsers");
    } else {
        ESP_LOGI(TAG, "%s parser created", name);
        parsers[parsers_num++] = parser;
    }
}

static void add_pulse_parser(const pulse_parser_config_t *config, const char *name) {
    parser_t *parser = pulse_parser_new(config);
    add_parser(parser, name);
}

#ifdef CONFIG_RF_MODULE_PROTOCOL_KINGSERRY
static void add_nec_parser() {
    parser_t *parser = nec_parser_new();
    add_parser(parser, "NEC");
}
#endif

static esp_err_t rf_driver_install_internal(int intr_alloc_flags, int custom_parsers_num, parser_t *custom_parsers[]) {
    RF_CHECK(s_events_queue == NULL, "driver already installed", ESP_ERR_INVALID_ARG);

    // create protocol parsers
#ifdef CONFIG_RF_MODULE_PROTOCOL_EV1527
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x1527, .sync_clk = 32, .bit_clk = 4, .code_bits_len = 24, .inverted = false,
    }, "EV1527");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_KINGSERRY
    add_nec_parser();
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_2
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x0002, .sync_clk = 11, .bit_clk = 3, .code_bits_len = 24, .inverted = false,
    }, "PROTOCOL 2");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_3
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x0003, .sync_clk = 101, .bit_clk = 15, .code_bits_len = 24, .inverted = false,
    }, "PROTOCOL 3");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_4
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x0004, .sync_clk = 7, .bit_clk = 4, .code_bits_len = 24, .inverted = false,
    }, "PROTOCOL 4");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_5
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x0005, .sync_clk = 20, .bit_clk = 3, .code_bits_len = 24, .inverted = false,
    }, "PROTOCOL 5");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_HT6P20B
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x6B20, .sync_clk = 24, .bit_clk = 3, .code_bits_len = 24, .inverted = true,
    }, "HT6P20B");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_HS2303_PT
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x2303, .sync_clk = 64, .bit_clk = 7, .code_bits_len = 24, .inverted = false,
    }, "HS2303-PT");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_1BYONE
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x01B1, .sync_clk = 17, .bit_clk = 4, .code_bits_len = 24, .inverted = true,
    }, "1ByONE");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_HT12E
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x012e, .sync_clk = 17, .bit_clk = 4, .code_bits_len = 24, .inverted = true,
    }, "HT12E");
#endif
#ifdef CONFIG_RF_MODULE_PROTOCOL_SM5212
    add_pulse_parser(&(pulse_parser_config_t) {
            .id = 0x5212, .sync_clk = 37, .bit_clk = 3, .code_bits_len = 24, .inverted = true,
    }, "SM5212");
#endif
    for (int n = 0; n < custom_parsers_num; n++) {
        add_parser(custom_parsers[n], "CUSTOM");
    }

    if (parsers_num == 0) {
        ESP_LOGW(TAG, "no protocols parsers created");
    }

    // create events queue
    s_events_queue = xQueueCreate(s_events_queue_size, sizeof(rf_event_t));
    s_pulses_queue = xQueueCreate(s_pulses_queue_size, sizeof(pulse_t));

    // start parsers task
#ifdef CONFIG_RF_MODULE_TASK_PINNED_TO_CORE
    xTaskCreatePinnedToCore(rf_parser_task, "rf_parser",
            2048, NULL, s_parser_task_priority, NULL, CONFIG_RF_MODULE_TASK_PINNED_TO_CORE);
#else
    xTaskCreate(rf_parser_task, "rf_parser",
                2048, NULL, s_parser_task_priority, NULL);
#endif // CONFIG_RF_MODULE_TASK_PINNED_TO_CORE

    // setup GPIO interrupt
    ESP_ERROR_CHECK(gpio_install_isr_service(intr_alloc_flags));
    ESP_ERROR_CHECK(gpio_isr_handler_add(s_gpio_num, rf_isr_handler, NULL));
    return ESP_OK;
}

esp_err_t rf_driver_install(int intr_alloc_flags) {
    return rf_driver_install_internal(intr_alloc_flags, 0, NULL);
}

esp_err_t rf_driver_install_with_parsers(int intr_alloc_flags, int custom_parsers_num, parser_t *custom_parsers[]) {
    RF_CHECK(custom_parsers_num >= 0, "invalid parsers count", ESP_ERR_INVALID_ARG);
    RF_CHECK(custom_parsers_num == 0 || custom_parsers != NULL, "invalid parsers", ESP_ERR_INVALID_ARG);
    return rf_driver_install_internal(intr_alloc_flags, custom_parsers_num, custom_parsers);
}
