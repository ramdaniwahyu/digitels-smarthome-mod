#include "esp_log.h"
#include "rf_receiver.h"
#include "relay_gpio.h"
#include "relay_logic.h"
#include "node_storage.h"
#include "digitels_config.h"
#include "digitels_power.h"
#include "driver/gpio.h"
#include "esp_system.h"
#include "esp_timer.h"

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

static const char *TAG = "relay_logic";

#define PAIRING_BUTTON_GPIO     GPIO_NUM_0
#define PAIRING_BUTTON_HOLD_MS  5000
#define BUTTON_TASK_STACK_SIZE  4096
#define BUTTON_TASK_PRIORITY    10      // Prioritas tinggi agar tidak miss click
#define BUTTON_POLL_MS          5       // Polling cepat 5ms
#define BUTTON_DEBOUNCE_MS      50      // Debounce hardware sudah ada di PCB
#define RF_CAPTURE_TASK_PRIORITY 8
#define RF_PROCESS_TASK_PRIORITY 6
#define RF_EVENT_QUEUE_LEN 16

// Jumlah percobaan capture kode RF saat pairing (sama seperti unit lama)
#define RF_PAIRING_RETRY_COUNT 3

// Batas jumlah klik untuk memilih channel pairing RF (channel 1..6)
#define MAX_PAIRING_CLICKS 6

// Deduplikasi kode RF
#define RF_DEDUP_MS 300
#define RF_PAIRING_DUP_MS 1000

// Penundaan penyimpanan route RF ke NVS
#define RF_SAVE_DEFER_MS 500UL

typedef struct {
    uint32_t code;
    uint16_t protocol;
    uint8_t bits;
} relay_rf_event_t;

static QueueHandle_t s_relay_rf_queue = NULL;

// --- State pairing RF ---
static node_rf_route_t s_rf_routes[MAX_LOCAL_RF_ROUTES];
static bool s_rf_pairing_mode = false;
static int s_rf_pairing_channel = -1;
static TickType_t s_rf_pairing_timeout = 0;
static int s_rf_pairing_retry_count = 0;

static uint32_t s_last_rf_code = 0;
static uint32_t s_last_rf_ms = 0;
static bool s_rf_routes_dirty = false;
static uint32_t s_rf_dirty_since_ms = 0;

// --- Log kejadian ---
static char s_log_lines[RELAY_LOG_MAX][RELAY_LOG_LINE_LEN];
static int s_log_count = 0;
static int s_log_head = 0;
static SemaphoreHandle_t s_log_mutex = NULL;

static uint32_t now_ms(void) {
    return (uint32_t)(esp_timer_get_time() / 1000);
}

void relay_logic_log(const char *fmt, ...) {
    if (!fmt) return;

    char buf[RELAY_LOG_LINE_LEN];
    va_list args;
    va_start(args, fmt);
    vsnprintf(buf, sizeof(buf), fmt, args);
    va_end(args);

    if (s_log_mutex) xSemaphoreTake(s_log_mutex, portMAX_DELAY);
    snprintf(s_log_lines[s_log_head], RELAY_LOG_LINE_LEN, "%s", buf);
    s_log_head = (s_log_head + 1) % RELAY_LOG_MAX;
    if (s_log_count < RELAY_LOG_MAX) s_log_count++;
    if (s_log_mutex) xSemaphoreGive(s_log_mutex);
}

int relay_logic_get_log(char lines[][RELAY_LOG_LINE_LEN], int max) {
    if (!lines || max <= 0) return 0;

    if (s_log_mutex) xSemaphoreTake(s_log_mutex, portMAX_DELAY);

    int total = s_log_count;
    int n = (total < max) ? total : max;
    int start = (s_log_head - total + RELAY_LOG_MAX * 2) % RELAY_LOG_MAX;

    for (int i = 0; i < n; i++) {
        int idx = (start + i) % RELAY_LOG_MAX;
        snprintf(lines[i], RELAY_LOG_LINE_LEN, "%s", s_log_lines[idx]);
    }

    if (s_log_mutex) xSemaphoreGive(s_log_mutex);
    return n;
}

// --- Penyimpanan route RF ---
static void mark_rf_routes_dirty(void) {
    s_rf_routes_dirty = true;
    s_rf_dirty_since_ms = now_ms();
}

static void flush_rf_routes_if_due(void) {
    if (!s_rf_routes_dirty || (now_ms() - s_rf_dirty_since_ms) < RF_SAVE_DEFER_MS) return;

    node_storage_save_rf(s_rf_routes);
    s_rf_routes_dirty = false;
    ESP_LOGI(TAG, "RF routes disimpan ke NVS");
}

static void update_pairing_led(void) {
    if (s_rf_pairing_mode) {
        digitels_power_watchdog_set_pairing_indicator_mode(PAIRING_MODE_RF);
    } else {
        digitels_power_watchdog_set_pairing_indicator(false);
    }
}

// --- Kontrol relay ---
bool relay_logic_set_channel(int channel, bool on) {
    if (channel < 0 || channel >= RELAY_CHANNELS) return false;
    relay_gpio_set(channel, on ? 255 : 0);
    relay_logic_log("Relay %d -> %s", channel + 1, on ? "ON" : "OFF");
    return true;
}

int relay_logic_get_channel(int channel) {
    return relay_gpio_get(channel) > 0 ? 1 : 0;
}

void relay_logic_set_all(bool on) {
    for (int i = 0; i < RELAY_CHANNELS; i++) {
        relay_gpio_set(i, on ? 255 : 0);
    }
    relay_logic_log("Semua relay -> %s", on ? "ON" : "OFF");
}

// --- Pairing RF ---
bool relay_logic_start_rf_pairing(int channel) {
    if (channel < 0 || channel >= RELAY_CHANNELS) return false;

    s_rf_pairing_mode = true;
    s_rf_pairing_channel = channel;
    s_rf_pairing_retry_count = RF_PAIRING_RETRY_COUNT;
    s_last_rf_code = 0;
    s_last_rf_ms = 0;
    s_rf_pairing_timeout = xTaskGetTickCount() + pdMS_TO_TICKS(60000);

    ESP_LOGI(TAG, "Mode Pairing RF Aktif untuk Channel %d", channel + 1);
    relay_logic_log("Pairing RF dibuka untuk Relay %d (tekan remote)", channel + 1);
    update_pairing_led();
    return true;
}

void relay_logic_stop_rf_pairing(void) {
    s_rf_pairing_mode = false;
    s_rf_pairing_channel = -1;
    update_pairing_led();
    relay_logic_log("Pairing RF ditutup");
}

bool relay_logic_rf_pairing_active(void) {
    return s_rf_pairing_mode;
}

int relay_logic_rf_pairing_channel(void) {
    return s_rf_pairing_mode ? s_rf_pairing_channel : -1;
}

int relay_logic_get_rf_routes(node_rf_route_t *out, int max) {
    if (!out || max <= 0) return 0;
    int n = 0;
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES && n < max; i++) {
        if (s_rf_routes[i].used) {
            out[n++] = s_rf_routes[i];
        }
    }
    return n;
}

int relay_logic_rf_route_count(void) {
    int n = 0;
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
        if (s_rf_routes[i].used) n++;
    }
    return n;
}

int relay_logic_unpair_rf_channel(int channel) {
    if (channel < 0 || channel >= RELAY_CHANNELS) return 0;
    int removed = 0;
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
        if (s_rf_routes[i].used && s_rf_routes[i].channel == channel) {
            s_rf_routes[i].used = false;
            removed++;
        }
    }
    if (removed) {
        mark_rf_routes_dirty();
        relay_logic_log("Pairing RF Relay %d dihapus (%d remote)", channel + 1, removed);
    }
    return removed;
}

int relay_logic_unpair_rf_all(void) {
    int removed = 0;
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
        if (s_rf_routes[i].used) {
            s_rf_routes[i].used = false;
            removed++;
        }
    }
    if (removed) mark_rf_routes_dirty();
    relay_logic_log("Semua pairing RF dihapus (%d remote)", removed);
    return removed;
}

// --- Penerimaan kode RF ---
static void handle_rf_code(uint32_t code) {
    if (code == 0) return;

    uint32_t ts = now_ms();

    if (s_rf_pairing_mode) {
        if (code == s_last_rf_code && (ts - s_last_rf_ms) < RF_PAIRING_DUP_MS) {
            ESP_LOGD(TAG, "RF pairing duplicate diabaikan code=%lu", code);
            return;
        }
        s_last_rf_code = code;
        s_last_rf_ms = ts;

        bool updated = false;
        // Kode yang sudah pernah dipairing -> update channel-nya
        for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
            if (s_rf_routes[i].used && s_rf_routes[i].code == code) {
                s_rf_routes[i].channel = (uint8_t)s_rf_pairing_channel;
                ESP_LOGI(TAG, "RF Code %lu diupdate ke channel %d", code, s_rf_pairing_channel);
                relay_logic_log("Remote %lu -> Relay %d (update)", code, s_rf_pairing_channel + 1);
                mark_rf_routes_dirty();
                updated = true;
                break;
            }
        }

        // Kode baru -> cari slot kosong
        if (!updated) {
            for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
                if (!s_rf_routes[i].used) {
                    s_rf_routes[i].used = true;
                    s_rf_routes[i].channel = (uint8_t)s_rf_pairing_channel;
                    s_rf_routes[i].code = code;
                    ESP_LOGI(TAG, "RF Code %lu dipasangkan ke channel %d", code, s_rf_pairing_channel);
                    relay_logic_log("Remote %lu -> Relay %d (tersimpan)", code, s_rf_pairing_channel + 1);
                    mark_rf_routes_dirty();
                    break;
                }
            }
        }

        // Retry: tetap di mode pairing untuk menangkap remote tambahan
        if (s_rf_pairing_retry_count > 1) {
            s_rf_pairing_retry_count--;
            ESP_LOGI(TAG, "RF pairing retry remaining: %d", s_rf_pairing_retry_count);
            s_last_rf_code = 0;
            s_last_rf_ms = 0;
        } else {
            s_rf_pairing_mode = false;
            ESP_LOGI(TAG, "RF pairing channel %d selesai", s_rf_pairing_channel);
            relay_logic_log("Pairing RF Relay %d selesai", s_rf_pairing_channel + 1);
            update_pairing_led();
        }
        return;
    }

    // Mode normal: toggle relay
    if (code == s_last_rf_code && (ts - s_last_rf_ms) < RF_DEDUP_MS) {
        ESP_LOGD(TAG, "RF duplicate diabaikan code=%lu", code);
        return;
    }
    s_last_rf_code = code;
    s_last_rf_ms = ts;

    bool matched = false;
    for (int i = 0; i < MAX_LOCAL_RF_ROUTES; i++) {
        if (s_rf_routes[i].used && s_rf_routes[i].code == code) {
            if (s_rf_routes[i].channel >= RELAY_CHANNELS) {
                ESP_LOGW(TAG, "RF route invalid code=%lu channel=%u", code, s_rf_routes[i].channel);
                continue;
            }
            matched = true;
            int target = relay_gpio_get(s_rf_routes[i].channel) > 0 ? 0 : 255;
            relay_gpio_set(s_rf_routes[i].channel, target);
            relay_logic_log("Remote %lu -> Relay %d %s", code,
                            s_rf_routes[i].channel + 1, target ? "ON" : "OFF");
            break;
        }
    }

    if (!matched) {
        ESP_LOGW(TAG, "RF code=%lu diterima tapi belum dipairing", code);
        relay_logic_log("Remote %lu belum dipairing", code);
    }
}

// --- Task penerima RF ---
static void relay_rf_task(void *arg) {
    (void)arg;

    // Drain semua stale events yang masuk saat startup
    rf_receiver_drain_startup();

    ESP_LOGI(TAG, "RF Receiver Task Started. Menunggu sinyal...");

    while (1) {
        if (rf_receiver_available()) {
            relay_rf_event_t event = {
                .code = rf_receiver_read(),
                .protocol = rf_receiver_protocol(),
                .bits = rf_receiver_bits(),
            };

            if (event.code != 0 && s_relay_rf_queue) {
                if (xQueueSend(s_relay_rf_queue, &event, 0) != pdPASS) {
                    relay_rf_event_t dropped;
                    (void)xQueueReceive(s_relay_rf_queue, &dropped, 0);
                    (void)xQueueSend(s_relay_rf_queue, &event, 0);
                    ESP_LOGW(TAG, "RF queue penuh, event lama dibuang");
                }
            }
            rf_receiver_reset();
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}

static void relay_rf_process_task(void *arg) {
    (void)arg;

    relay_rf_event_t event;
    while (1) {
        if (xQueueReceive(s_relay_rf_queue, &event, portMAX_DELAY) == pdPASS) {
            ESP_LOGI(TAG, "Sinyal RF Diterima -> CODE: %lu | PROTOCOL: %X | BITS: %d",
                     event.code, event.protocol, event.bits);
            handle_rf_code(event.code);
        }
    }
}

// --- Task tombol pairing ---
// 1-6 klik  -> pairing RF untuk channel 1..6
// tahan 5 detik -> factory reset (hapus pairing RF)
static void button_task(void *arg) {
    (void)arg;

    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << PAIRING_BUTTON_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);

    uint32_t press_start_tick = 0;
    uint32_t last_release_tick = 0;
    int click_count = 0;
    bool is_pressed = false;
    bool long_press_handled = false;
    uint32_t stable_press_start = 0;
    bool last_stable_state = true;

    ESP_LOGI(TAG, "Button task started (GPIO%d)", PAIRING_BUTTON_GPIO);

    while (1) {
        bool current_state = (gpio_get_level(PAIRING_BUTTON_GPIO) == 0);
        uint32_t now = now_ms();

        // Debounce
        if (current_state != last_stable_state) {
            stable_press_start = now;
            last_stable_state = current_state;
        } else if ((now - stable_press_start) >= BUTTON_DEBOUNCE_MS) {
            if (current_state && !is_pressed) {
                is_pressed = true;
                press_start_tick = now;
                long_press_handled = false;
            } else if (!current_state && is_pressed) {
                is_pressed = false;
                last_release_tick = now;
                uint32_t hold_duration = now - press_start_tick;
                if (hold_duration < 1000 && !long_press_handled) {
                    click_count++;
                }
            }
        }

        // Long press 5 detik - factory reset
        if (is_pressed && !long_press_handled) {
            uint32_t hold_duration = now - press_start_tick;
            if (hold_duration >= PAIRING_BUTTON_HOLD_MS) {
                ESP_LOGW(TAG, "Long press 5s: factory reset (pairing RF dihapus)");
                node_storage_factory_reset();
                memset(s_rf_routes, 0, sizeof(s_rf_routes));
                s_rf_pairing_mode = false;
                relay_logic_log("Factory reset: pairing RF dihapus");
                long_press_handled = true;
                click_count = 0;
                while (gpio_get_level(PAIRING_BUTTON_GPIO) == 0) {
                    vTaskDelay(pdMS_TO_TICKS(50));
                }
            }
        }

        // Evaluasi multi-klik setelah 1500ms idle
        if (!is_pressed && click_count > 0) {
            if ((now - last_release_tick) > 1500) {
                if (click_count >= 1 && click_count <= MAX_PAIRING_CLICKS) {
                    int rf_channel = click_count - 1;
                    relay_logic_start_rf_pairing(rf_channel);
                }
                click_count = 0;
            }
        }

        vTaskDelay(pdMS_TO_TICKS(BUTTON_POLL_MS));
    }
}

// --- Task housekeeping ---
static void relay_tick_task(void *arg) {
    (void)arg;

    while (1) {
        flush_rf_routes_if_due();
        update_pairing_led();

        if (s_rf_pairing_mode && xTaskGetTickCount() > s_rf_pairing_timeout) {
            s_rf_pairing_mode = false;
            ESP_LOGW(TAG, "Timeout Pairing RF");
            relay_logic_log("Pairing RF timeout");
            update_pairing_led();
        }

        vTaskDelay(pdMS_TO_TICKS(200));
    }
}

void relay_logic_init(void) {
    s_log_mutex = xSemaphoreCreateMutex();
    s_log_count = 0;
    s_log_head = 0;

    relay_gpio_init();
    node_storage_init();
    node_storage_load_rf(s_rf_routes);

    ESP_LOGI(TAG, "%d remote RF termuat dari NVS", relay_logic_rf_route_count());

    if (rf_receiver_init()) {
        s_relay_rf_queue = xQueueCreate(RF_EVENT_QUEUE_LEN, sizeof(relay_rf_event_t));
        if (s_relay_rf_queue) {
            xTaskCreate(relay_rf_task, "relay_rf", 4096, NULL, RF_CAPTURE_TASK_PRIORITY, NULL);
            xTaskCreate(relay_rf_process_task, "relay_rf_proc", 4096, NULL, RF_PROCESS_TASK_PRIORITY, NULL);
        }
    }

    xTaskCreate(relay_tick_task, "relay_tick", 3072, NULL, 4, NULL);
    xTaskCreate(button_task, "button_task", BUTTON_TASK_STACK_SIZE, NULL, BUTTON_TASK_PRIORITY, NULL);

    relay_logic_log("Relay standalone siap");
    ESP_LOGI(TAG, "relay initialized");
}
