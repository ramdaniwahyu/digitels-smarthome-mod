#include "lamp_catalog.h"

#include <ctype.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

// lamp_id is the index into this array (0-27)
// lamp_id order matches navigation display order
#if CONFIG_DIGITELS_ROOM_PROFILE_1BR

// === PROFIL 1 BEDROOM (1BR) ===
// Hanya 1 LCD (gateway_lcd) dan 5 grup.
// Group: 0=Living, 1=Kitchen, 2=Balcony, 3=Bathroom, 4=Bedroom
static const lamp_catalog_entry_t s_lamp_catalog[16] = {
    // === KITCHEN (Group 1) ===
    {0,  "Kitchen Wall",            "KitWall",          1},
    {1,  "Symphony Kitchen",        "KitSymphony",      1},
    {2,  "Kitchen Pendant",         "KitPend",          1},

    // === LIVING (Group 0) ===
    {3,  "Living Track",            "LivTrack",         0},
    {4,  "Living Ceiling",          "LivCeil",          0},
    {5,  "Living Wall",             "LivWall",          0},

    // === BEDROOM (Group 4) ===
    {6,  "Bedroom Track",           "BedTrack",         4},
    {7,  "Bedroom Wall",            "BedWall",          4},
    {8,  "Bedroom Head",            "BedHead",          4},
    {9,  "Symphony Bedroom",        "SymphonyBedroom",  4},

    // === BATHROOM (Group 3) ===
    {10, "Bathroom Ceiling",        "BathCeil",         3},
    {11, "Bathroom Wall",           "BathWall",         3},
    {12, "Bathroom Blurry Glass",   "BathBlur",         3},

    // === BALCONY (Group 2) ===
    {13, "Balcony Ceiling",         "BalCeil",          2},
    {14, "Balcony Storage",         "BalStor",          2},

    // Keep existing lamp IDs stable; append the missing kitchen ceiling light.
    {15, "Kitchen Ceiling",         "KitCeil",          1},
};

#define LAMP_CATALOG_SLOT_COUNT 16
#define LAMP_CATALOG_GROUP_COUNT 5

static const int s_active_lamp_order[] = {
    // 1BR: seluruh lampu 1BR
    0, 15, 1, 2,          // Kitchen (wall, ceiling, symphony, pendant)
    3, 4, 5,              // Living (3-5)
    6, 8, 7, 9,           // Bedroom (track, head, wall, symphony)
    10, 12, 11,           // Bathroom (ceiling, blurry glass, wall)
    13, 14,               // Balcony (13-14)
};

static const char *s_group_names[LAMP_CATALOG_GROUP_COUNT] = {
    "Living Room",
    "Kitchen",
    "Balcony",
    "Bathroom",
    "Bedroom",
};

#else

static const lamp_catalog_entry_t s_lamp_catalog[MAX_LAMPS] = {
    // === LIVING (Group 0) ===
    {0,  "Entrance",               "Entrance",                 0},
    {1,  "Living Track",           "LivTrack",                 0},
    {2,  "Living Ceiling",         "LivCeil",                  0},
    {3,  "Living Wall",             "LivWall",                  0},
    {4,  "Symphony Living",        "SymphonyLiving",           0},

    // === KITCHEN / DINING (Group 1) ===
    {5,  "Living Dining",           "LivDine",                  1},
    {6,  "Kitchen Track Dining",    "KitTrackDining",           1},
    {7,  "Kitchen Pendant",         "KitPend",                   1},
    {8,  "Kitchen Ceiling",         "KitCeil",                   1},
    {9,  "Kitchen Wall",            "KitWall",                   1},

    // === BALKON (Group 2) ===
    {10, "Balkon Ceiling",          "BalCeil",                   2},
    {11, "Balkon Storage",          "BalStor",                   2},

    // === MASTER BATH (Group 3) ===
    {12, "Master Bath Ceiling",     "MBathCeil",                 3},
    {13, "Master Bath Wall",        "MBathWall",                 3},
    {14, "Master Bath Blur",       "MBathBlur",                 3},

    // === MASTER BEDROOM (Group 4) ===
    {15, "Master Bedroom Ceiling",  "MBedCeil",                 4},
    {16, "Master Bedroom Track",    "MBedTrack",                 4},
    {17, "Master Bedroom Wall",     "MBedWall",                  4},
    {18, "Master Bedroom Head",    "MBedHead",                  4},
    {19, "Symphony Master Bedroom", "SymphonyMasterBedroom",     4},

    // === GUEST BATH (Group 5) ===
    {20, "Guest Bath Ceiling",     "GBathCeil",                 5},
    {21, "Guest Bath Wall",        "GBathWall",                 5},
    {22, "Guest Bath Blur",        "GBathBlur",                 5},

    // === GUEST BEDROOM (Group 6) ===
    {23, "Guest Bedroom Ceiling",  "GBedCeil",                 6},
    {24, "Guest Bedroom Track",    "GBedTrack",                 6},
    {25, "Guest Bedroom Wall",     "GBedWall",                  6},
    {26, "Guest Bedroom Head",    "GBedHead",                  6},
    {27, "Symphony Guest Bedroom", "SymphonyGuestBedroom",      6},
};

static const int s_active_lamp_order[] = {
    // 2BR: All lamps in order
    0, 1, 2, 3, 4,             // Living (0-4)
    5, 6, 7, 8, 9,             // Kitchen (5-9)
    10, 11,                      // Balkon (10-11)
    12, 13, 14,                 // Master Bath (12-14)
    15, 16, 17, 18, 19,        // Master Bed (15-19)
    20, 21, 22,                 // Guest Bath (20-22)
    23, 24, 25, 26, 27,        // Guest Bed (23-27)
};

#define LAMP_CATALOG_SLOT_COUNT MAX_LAMPS
#define LAMP_CATALOG_GROUP_COUNT 7

static const char *s_group_names[LAMP_CATALOG_GROUP_COUNT] = {
    "Living",
    "Kitchen",
    "Balkon",
    "M.Bath",
    "M.Bed",
    "G.Bath",
    "G.Bed",
};

#endif // CONFIG_DIGITELS_ROOM_PROFILE_1BR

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
    return LAMP_CATALOG_SLOT_COUNT;
}

int lamp_catalog_count(void) {
    return (int)(sizeof(s_active_lamp_order) / sizeof(s_active_lamp_order[0]));
}

int lamp_catalog_group_count(void) {
    return LAMP_CATALOG_GROUP_COUNT;
}

const char *lamp_catalog_group_name(int group_id) {
    if (group_id < 0 || group_id >= LAMP_CATALOG_GROUP_COUNT) return "";
    return s_group_names[group_id];
}

const char *lamp_catalog_profile_name(void) {
#if CONFIG_DIGITELS_ROOM_PROFILE_1BR
    return "1BR";
#else
    return "2BR";
#endif
}

bool lamp_catalog_is_active(int lamp_id) {
    for (int i = 0; i < lamp_catalog_count(); i++) {
        if (s_active_lamp_order[i] == lamp_id) return true;
    }
    return false;
}

const lamp_catalog_entry_t *lamp_catalog_get(int lamp_id) {
    if (lamp_id < 0 || lamp_id >= LAMP_CATALOG_SLOT_COUNT) return NULL;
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
