#pragma once

#include "sdkconfig.h"

#define ACK_TIMEOUT_MS      500
#define ACK_RETRY_MAX       6
#define RECENT_MSG_TTL_MS   10000
#define RF_DEDUP_MS         300

#define DIGITELS_EXPECTED_DIMMER_NODES 3
#define DIGITELS_EXPECTED_RELAY_NODES  2

#if defined(CONFIG_DIGITELS_ROOM_PROFILE_1BR)
// 1BR: hanya ada satu LCD, yaitu gateway_lcd (gateway + LCD terintegrasi).
// Tidak ada LCD master/guest terpisah yang perlu discovering atau dikirimi update.
#define DIGITELS_MAX_LCD_CONTROLLERS   1
#define DIGITELS_HAS_STANDALONE_LCD     0
#else
#define DIGITELS_MAX_LCD_CONTROLLERS   4
#define DIGITELS_HAS_STANDALONE_LCD     1
#endif
