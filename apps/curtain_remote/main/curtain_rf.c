#include "curtain_rf.h"

#include <stdbool.h>
#include <stdlib.h>

#include "driver/rmt_encoder.h"
#include "driver/rmt_tx.h"
#include "esp_check.h"
#include "esp_log.h"
#include "sdkconfig.h"

#define RF_RESOLUTION_HZ       1000000U
#define RF_CODE_BITS           40U
#define RF_START_HIGH_US       200U
#define RF_START_LOW_US        600U
#define RF_BIT_HIGH_US         100U
#define RF_BIT_ZERO_LOW_US     100U
#define RF_BIT_ONE_LOW_US      300U
#define RF_STOP_HIGH_US        100U
#define RF_STOP_LOW_US         5000U
#define RF_TX_TIMEOUT_MS       1000
#define RF_MAX_REPEAT_COUNT    12U
#define RF_MAX_SYMBOLS         (1U + (RF_MAX_REPEAT_COUNT * (RF_CODE_BITS + 1U)) + 1U)
#define RF_40_BIT_MASK          UINT64_C(0xFFFFFFFFFF)

#ifdef CONFIG_CURTAIN_RF_INVERT_OUTPUT
#define RF_INVERT_OUTPUT true
#else
#define RF_INVERT_OUTPUT false
#endif

static const char *TAG = "curtain_rf";

static rmt_channel_handle_t s_tx_channel;
static rmt_encoder_handle_t s_copy_encoder;
static uint64_t s_codes[3];

static inline rmt_symbol_word_t rf_symbol(uint16_t high_us, uint16_t low_us)
{
    return (rmt_symbol_word_t) {
        .level0 = 1,
        .duration0 = high_us,
        .level1 = 0,
        .duration1 = low_us,
    };
}

static esp_err_t parse_code(const char *text, uint64_t *code)
{
    char *end = NULL;
    unsigned long long parsed = strtoull(text, &end, 16);

    if (text[0] == '\0' || end == text || *end != '\0' || parsed > RF_40_BIT_MASK) {
        ESP_LOGE(TAG, "Kode RF tidak valid: '%s' (harus 10 digit hex/40-bit)", text);
        return ESP_ERR_INVALID_ARG;
    }

    *code = (uint64_t)parsed;
    return ESP_OK;
}

esp_err_t curtain_rf_init(void)
{
    ESP_RETURN_ON_ERROR(parse_code(CONFIG_CURTAIN_RF_OPEN_CODE, &s_codes[CURTAIN_COMMAND_OPEN]),
                        TAG, "OPEN code gagal dibaca");
    ESP_RETURN_ON_ERROR(parse_code(CONFIG_CURTAIN_RF_STOP_CODE, &s_codes[CURTAIN_COMMAND_STOP]),
                        TAG, "STOP code gagal dibaca");
    ESP_RETURN_ON_ERROR(parse_code(CONFIG_CURTAIN_RF_CLOSE_CODE, &s_codes[CURTAIN_COMMAND_CLOSE]),
                        TAG, "CLOSE code gagal dibaca");

    const rmt_tx_channel_config_t tx_config = {
        .gpio_num = CONFIG_CURTAIN_RF_TX_GPIO,
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = RF_RESOLUTION_HZ,
        .mem_block_symbols = 64,
        .trans_queue_depth = 4,
        .intr_priority = 0,
        .flags = {
            .invert_out = RF_INVERT_OUTPUT,
            .with_dma = false,
            .allow_pd = false,
            .init_level = 0,
        },
    };
    ESP_RETURN_ON_ERROR(rmt_new_tx_channel(&tx_config, &s_tx_channel),
                        TAG, "RMT TX channel gagal dibuat");

    const rmt_copy_encoder_config_t encoder_config = {};
    ESP_RETURN_ON_ERROR(rmt_new_copy_encoder(&encoder_config, &s_copy_encoder),
                        TAG, "RMT copy encoder gagal dibuat");
    ESP_RETURN_ON_ERROR(rmt_enable(s_tx_channel), TAG, "RMT TX gagal diaktifkan");

    ESP_LOGI(TAG, "RF TX siap: DAT=GPIO%d, OPEN=%010llX STOP=%010llX CLOSE=%010llX",
             CONFIG_CURTAIN_RF_TX_GPIO,
             (unsigned long long)s_codes[CURTAIN_COMMAND_OPEN],
             (unsigned long long)s_codes[CURTAIN_COMMAND_STOP],
             (unsigned long long)s_codes[CURTAIN_COMMAND_CLOSE]);
    return ESP_OK;
}

esp_err_t curtain_rf_send(curtain_command_t command)
{
    if (command < CURTAIN_COMMAND_OPEN || command > CURTAIN_COMMAND_CLOSE) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_tx_channel == NULL || s_copy_encoder == NULL) {
        return ESP_ERR_INVALID_STATE;
    }

    rmt_symbol_word_t symbols[RF_MAX_SYMBOLS];
    size_t symbol_count = 0;
    const uint64_t code = s_codes[command] & RF_40_BIT_MASK;

    /* START pertama membuka frame. START setelah setiap payload sekaligus
     * menutup/register payload pada parser King-Serry milik receiver. */
    symbols[symbol_count++] = rf_symbol(RF_START_HIGH_US, RF_START_LOW_US);

    for (unsigned repeat = 0; repeat < CONFIG_CURTAIN_RF_REPEAT_COUNT; ++repeat) {
        for (int bit = RF_CODE_BITS - 1; bit >= 0; --bit) {
            const bool one = ((code >> bit) & 1U) != 0;
            symbols[symbol_count++] = rf_symbol(
                RF_BIT_HIGH_US,
                one ? RF_BIT_ONE_LOW_US : RF_BIT_ZERO_LOW_US
            );
        }
        symbols[symbol_count++] = rf_symbol(RF_START_HIGH_US, RF_START_LOW_US);
    }

    symbols[symbol_count++] = rf_symbol(RF_STOP_HIGH_US, RF_STOP_LOW_US);

    const rmt_transmit_config_t transmit_config = {
        .loop_count = 0,
        .flags = {
            .eot_level = 0,
            .queue_nonblocking = 0,
        },
    };

    ESP_RETURN_ON_ERROR(
        rmt_transmit(s_tx_channel, s_copy_encoder, symbols,
                     symbol_count * sizeof(symbols[0]), &transmit_config),
        TAG, "Transmisi RMT gagal"
    );
    ESP_RETURN_ON_ERROR(rmt_tx_wait_all_done(s_tx_channel, RF_TX_TIMEOUT_MS),
                        TAG, "Timeout menunggu transmisi RF");

    ESP_LOGI(TAG, "Terkirim: %s code=%010llX repeat=%d",
             curtain_rf_command_name(command), (unsigned long long)code,
             CONFIG_CURTAIN_RF_REPEAT_COUNT);
    return ESP_OK;
}

uint64_t curtain_rf_code(curtain_command_t command)
{
    if (command < CURTAIN_COMMAND_OPEN || command > CURTAIN_COMMAND_CLOSE) {
        return 0;
    }
    return s_codes[command];
}

const char *curtain_rf_command_name(curtain_command_t command)
{
    switch (command) {
        case CURTAIN_COMMAND_OPEN:  return "OPEN";
        case CURTAIN_COMMAND_STOP:  return "STOP";
        case CURTAIN_COMMAND_CLOSE: return "CLOSE";
        default:                    return "UNKNOWN";
    }
}
