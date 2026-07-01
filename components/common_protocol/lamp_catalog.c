#include "lamp_catalog.h"

#include <ctype.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

static const lamp_catalog_entry_t s_lamp_catalog[MAX_LAMPS] = {
    {0,  "Living Track",             "LivTrack",                0},
    {1,  "Living Ceiling",           "LivCeil",                 0},
    {2,  "Living Wall",              "LivWall",                 0},
    {3,  "Living Dining",            "LivDine",                 1},
    {4,  "Kitchen Pendant",          "KitPend",                 1},
    {5,  "Kitchen Ceiling",          "KitCeil",                 1},
    {6,  "Kitchen Wall",             "KitWall",                 1},
    {7,  "Balkon Ceiling",           "BalCeil",                 2},
    {8,  "Balkon Storage",           "BalStor",                 2},
    {9,  "Master Bath Ceiling",      "MBathCeil",               3},
    {10, "Master Bath Wall",         "MBathWall",               3},
    {11, "Master Bath Blur",         "MBathBlur",               3},
    {12, "Master Bedroom Ceiling",   "MBedCeil",                4},
    {13, "Master Bedroom Track",     "MBedTrack",               4},
    {14, "Master Bedroom Wall",      "MBedWall",                4},
    {15, "Master Bedroom Head",      "MBedHead",                4},
    {16, "Guest Bath Ceiling",       "GBathCeil",               5},
    {17, "Guest Bath Wall",          "GBathWall",               5},
    {18, "Guest Bath Blur",          "GBathBlur",               5},
    {19, "Guest Bedroom Ceiling",    "GBedCeil",                6},
    {20, "Guest Bedroom Track",      "GBedTrack",               6},
    {21, "Guest Bedroom Wall",       "GBedWall",                6},
    {22, "Guest Bedroom Head",       "GBedHead",                6},
    {23, "Living Track Dining",      "LivTrackDining",          1},
    {24, "Entrance",                 "Entrance",                0},
    {25, "Symphony Living",          "SymphonyLiving",          0},
    {26, "Symphony Master Bedroom",  "SymphonyMasterBedroom",   4},
    {27, "Symphony Guest Bedroom",   "SymphonyGuestBedroom",    6},
};

#if CONFIG_DIGITELS_ROOM_PROFILE_1BR
static const int s_active_lamp_order[] = {
    0, 1, 2,                 // Living
    3, 4, 5, 6,              // Dining/Kitchen
    7, 8,                    // Balkon
    9, 10, 11,               // Master Bath
    12, 13, 14, 15,          // Master Bed
};
#else
static const int s_active_lamp_order[] = {
    24, 0, 1, 2, 25,         // Living/Entrance
    3, 23, 4, 5, 6,          // Dining/Kitchen
    7, 8,                    // Balkon
    9, 10, 11,               // Master Bath
    12, 13, 14, 15, 26,      // Master Bed
    16, 17, 18,              // Guest Bath
    19, 20, 21, 22, 27,      // Guest Bed
};
#endif

static void normalize_token(const char *src, char *dst, size_t dst_len) {
    if (!dst || dst_len == 0) return;
    dst[0] = '\0';
    if (!src) return;

    size_t out = 0;
    for (size_t i = 0; src[i] != '\0' && out + 1 < dst_len; i++) {
        unsigned char c = (unsigned char)src[i];
        if (isalnum(c)) {
            dst[out++] = (char)tolower(c);
        }
    }
    dst[out] = '\0';
}

const lamp_catalog_entry_t *lamp_catalog_all(void) {
    return s_lamp_catalog;
}

int lamp_catalog_capacity(void) {
    return MAX_LAMPS;
}

int lamp_catalog_count(void) {
    return (int)(sizeof(s_active_lamp_order) / sizeof(s_active_lamp_order[0]));
}

bool lamp_catalog_is_active(int lamp_id) {
    for (int i = 0; i < lamp_catalog_count(); i++) {
        if (s_active_lamp_order[i] == lamp_id) return true;
    }
    return false;
}

const lamp_catalog_entry_t *lamp_catalog_get(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= MAX_LAMPS) return NULL;
    return &s_lamp_catalog[lamp_id];
}

int lamp_catalog_ordered_id(int order_index) {
    if (order_index < 0 || order_index >= lamp_catalog_count()) return -1;
    return s_active_lamp_order[order_index];
}

int lamp_catalog_order_index(int lamp_id) {
    for (int i = 0; i < lamp_catalog_count(); i++) {
        if (s_active_lamp_order[i] == lamp_id) return i;
    }
    return -1;
}

int lamp_catalog_find_id(const char *value) {
    if (!value) return -1;

    char *end = NULL;
    long parsed = strtol(value, &end, 10);
    if (end && *end == '\0') return (int)parsed;

    char needle[80];
    normalize_token(value, needle, sizeof(needle));
    if (needle[0] == '\0') return -1;

    for (int order = 0; order < lamp_catalog_count(); order++) {
        int i = s_active_lamp_order[order];
        char name[80];
        char alias[80];
        normalize_token(s_lamp_catalog[i].name, name, sizeof(name));
        normalize_token(s_lamp_catalog[i].alias, alias, sizeof(alias));
        if (strcmp(needle, name) == 0 || strcmp(needle, alias) == 0) {
            return s_lamp_catalog[i].id;
        }
    }

    return -1;
}

const char *lamp_catalog_name(int lamp_id) {
    const lamp_catalog_entry_t *entry = lamp_catalog_get(lamp_id);
    return entry ? entry->name : "";
}

const char *lamp_catalog_alias(int lamp_id) {
    const lamp_catalog_entry_t *entry = lamp_catalog_get(lamp_id);
    return entry ? entry->alias : "";
}

int lamp_catalog_group(int lamp_id) {
    const lamp_catalog_entry_t *entry = lamp_catalog_get(lamp_id);
    return entry ? entry->group_id : 0;
}
