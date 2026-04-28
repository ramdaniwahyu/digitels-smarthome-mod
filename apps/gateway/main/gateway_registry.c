#include "gateway_registry.h"
#include "gateway_store.h"

#include <string.h>
#include <stdio.h>
#include "esp_log.h"

static const char *TAG = "GW_REG";

static node_entry_t s_nodes[MAX_NODE];
static int s_node_count = 0;

static bool mac_equal(const uint8_t *a, const uint8_t *b) {
    return memcmp(a, b, 6) == 0;
}

void gw_registry_init(void) {
    memset(s_nodes, 0, sizeof(s_nodes));
    s_node_count = 0;
}

void gw_registry_load_from_store(void) {
    gw_store_load_nodes(s_nodes, &s_node_count, MAX_NODE);
    for (int i = 0; i < s_node_count; i++) {
        s_nodes[i].active = true;
    }
}

void gw_registry_save_to_store(void) {
    gw_store_save_nodes(s_nodes, s_node_count);
}

int gw_find_node_by_mac(const uint8_t *mac) {
    for (int i = 0; i < s_node_count; i++) {
        if (mac_equal(s_nodes[i].mac, mac)) return i;
    }
    return -1;
}

int gw_find_node_by_role_id(const char *role, int node_id) {
    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active &&
            s_nodes[i].node_id == node_id &&
            strcmp(s_nodes[i].role, role) == 0) {
            return i;
        }
    }
    return -1;
}

void gw_register_or_update_node(const uint8_t *mac, const char *role, int node_id) {
    int idx = gw_find_node_by_mac(mac);

    if (idx >= 0) {
        memcpy(s_nodes[idx].mac, mac, 6);
        strncpy(s_nodes[idx].role, role ? role : "", sizeof(s_nodes[idx].role) - 1);
        s_nodes[idx].role[sizeof(s_nodes[idx].role) - 1] = 0;
        s_nodes[idx].node_id = node_id;
        s_nodes[idx].active = true;
        gw_registry_save_to_store();
        return;
    }

    if (s_node_count >= MAX_NODE) {
        ESP_LOGW(TAG, "registry penuh");
        return;
    }

    memcpy(s_nodes[s_node_count].mac, mac, 6);
    strncpy(s_nodes[s_node_count].role, role ? role : "", sizeof(s_nodes[s_node_count].role) - 1);
    s_nodes[s_node_count].role[sizeof(s_nodes[s_node_count].role) - 1] = 0;
    s_nodes[s_node_count].node_id = node_id;
    s_nodes[s_node_count].active = true;
    s_node_count++;

    gw_registry_save_to_store();
}

int gw_node_count(void) {
    return s_node_count;
}

node_entry_t *gw_node_at(int index) {
    if (index < 0 || index >= s_node_count) return NULL;
    return &s_nodes[index];
}

void gw_print_registry(void) {
    printf("=== NODE REGISTRY ===\n");
    for (int i = 0; i < s_node_count; i++) {
        printf("[%d] role=%s node=%d active=%d mac=%02X:%02X:%02X:%02X:%02X:%02X\n",
               i,
               s_nodes[i].role,
               s_nodes[i].node_id,
               s_nodes[i].active,
               s_nodes[i].mac[0], s_nodes[i].mac[1], s_nodes[i].mac[2],
               s_nodes[i].mac[3], s_nodes[i].mac[4], s_nodes[i].mac[5]);
    }
}