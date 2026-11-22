#include "gateway_registry.h"
#include "gateway_store.h"
#include "app_config.h"

#include <string.h>
#include <stdio.h>
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "GW_REG";

static node_entry_t s_nodes[MAX_NODE];
static int s_node_count = 0;
static SemaphoreHandle_t s_registry_mutex = NULL;

static void ensure_registry_mutex(void) {
    if (!s_registry_mutex) {
        s_registry_mutex = xSemaphoreCreateRecursiveMutex();
        if (!s_registry_mutex) {
            ESP_LOGE(TAG, "registry mutex gagal dibuat");
        }
    }
}

void gw_registry_lock(void) {
    ensure_registry_mutex();
    if (s_registry_mutex) {
        xSemaphoreTakeRecursive(s_registry_mutex, portMAX_DELAY);
    }
}

void gw_registry_unlock(void) {
    if (s_registry_mutex) {
        xSemaphoreGiveRecursive(s_registry_mutex);
    }
}

static bool mac_equal(const uint8_t *a, const uint8_t *b) {
    return memcmp(a, b, 6) == 0;
}

static bool role_id_equal(const node_entry_t *n, const char *role, int node_id) {
    if (!n || !role) return false;
    return n->node_id == node_id && strcmp(n->role, role) == 0;
}

static void remove_node_at(int index) {
    if (index < 0 || index >= s_node_count) return;

    for (int i = index; i < s_node_count - 1; i++) {
        s_nodes[i] = s_nodes[i + 1];
    }
    memset(&s_nodes[s_node_count - 1], 0, sizeof(node_entry_t));
    s_node_count--;
}

static void remove_duplicate_role_id_entries(int keep_index) {
    if (keep_index < 0 || keep_index >= s_node_count) return;

    char role[sizeof(s_nodes[keep_index].role)];
    int node_id = s_nodes[keep_index].node_id;
    strncpy(role, s_nodes[keep_index].role, sizeof(role) - 1);
    role[sizeof(role) - 1] = '\0';

    for (int i = s_node_count - 1; i >= 0; i--) {
        if (i == keep_index) continue;
        if (role_id_equal(&s_nodes[i], role, node_id)) {
            ESP_LOGW(TAG, "Menghapus duplikat registry role=%s node=%d index=%d", role, node_id, i);
            remove_node_at(i);
            if (i < keep_index) keep_index--;
        }
    }
}

static int find_node_by_role_id_any(const char *role, int node_id) {
    for (int i = 0; i < s_node_count; i++) {
        if (role_id_equal(&s_nodes[i], role, node_id)) return i;
    }
    return -1;
}

void gw_registry_init(void) {
    ensure_registry_mutex();
    gw_registry_lock();
    memset(s_nodes, 0, sizeof(s_nodes));
    s_node_count = 0;
    gw_registry_unlock();
}

void gw_registry_reset_all(void) {
    gw_registry_lock();
    memset(s_nodes, 0, sizeof(s_nodes));
    s_node_count = 0;
    gw_registry_save_to_store();
    gw_registry_unlock();
    ESP_LOGW(TAG, "GW Registry: all nodes reset");
}

void gw_registry_load_from_store(void) {
    gw_registry_lock();
    gw_store_load_nodes(s_nodes, &s_node_count, MAX_NODE);
    for (int i = 0; i < s_node_count; i++) {
        s_nodes[i].active = true;
    }

    for (int i = s_node_count - 1; i >= 0; i--) {
#if !DIGITELS_HAS_STANDALONE_LCD
        if (strcmp(s_nodes[i].role, "lcd") == 0) {
            ESP_LOGI(TAG, "Menghapus registry LCD terpisah pada profil 1BR, node=%d",
                     s_nodes[i].node_id);
            remove_node_at(i);
            continue;
        }
#endif
        remove_duplicate_role_id_entries(i);
    }

    gw_registry_save_to_store();
    gw_registry_unlock();
}

void gw_registry_save_to_store(void) {
    gw_registry_lock();
    gw_store_save_nodes(s_nodes, s_node_count);
    gw_registry_unlock();
}

int gw_find_node_by_mac(const uint8_t *mac) {
    int found = -1;
    gw_registry_lock();
    for (int i = 0; i < s_node_count; i++) {
        if (mac_equal(s_nodes[i].mac, mac)) {
            found = i;
            break;
        }
    }
    gw_registry_unlock();
    return found;
}

int gw_find_node_by_role_id(const char *role, int node_id) {
    int found = -1;
    gw_registry_lock();
    for (int i = 0; i < s_node_count; i++) {
        if (s_nodes[i].active &&
            s_nodes[i].node_id == node_id &&
            strcmp(s_nodes[i].role, role) == 0) {
            found = i;
            break;
        }
    }
    gw_registry_unlock();
    return found;
}

void gw_register_or_update_node(const uint8_t *mac, const char *role, int node_id) {
    gw_registry_lock();
    int idx = gw_find_node_by_mac(mac);
    const char *safe_role = role ? role : "";

    if (idx >= 0) {
        memcpy(s_nodes[idx].mac, mac, 6);
        strncpy(s_nodes[idx].role, safe_role, sizeof(s_nodes[idx].role) - 1);
        s_nodes[idx].role[sizeof(s_nodes[idx].role) - 1] = 0;
        s_nodes[idx].node_id = node_id;
        s_nodes[idx].active = true;
        remove_duplicate_role_id_entries(idx);
        gw_registry_save_to_store();
        ESP_LOGD(TAG, "Node diperbarui mac=%02X:%02X:%02X:%02X:%02X:%02X role=%s node=%d",
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], safe_role, node_id);
        gw_registry_unlock();
        return;
    }

    idx = find_node_by_role_id_any(safe_role, node_id);
    if (idx >= 0) {
        ESP_LOGW(TAG, "Node role=%s id=%d berganti MAC dari %02X:%02X:%02X:%02X:%02X:%02X ke %02X:%02X:%02X:%02X:%02X:%02X",
                 safe_role, node_id,
                 s_nodes[idx].mac[0], s_nodes[idx].mac[1], s_nodes[idx].mac[2],
                 s_nodes[idx].mac[3], s_nodes[idx].mac[4], s_nodes[idx].mac[5],
                 mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
        memcpy(s_nodes[idx].mac, mac, 6);
        strncpy(s_nodes[idx].role, safe_role, sizeof(s_nodes[idx].role) - 1);
        s_nodes[idx].role[sizeof(s_nodes[idx].role) - 1] = 0;
        s_nodes[idx].node_id = node_id;
        s_nodes[idx].active = true;
        remove_duplicate_role_id_entries(idx);
        gw_registry_save_to_store();
        gw_registry_unlock();
        return;
    }

    if (s_node_count >= MAX_NODE) {
        ESP_LOGW(TAG, "registry penuh");
        gw_registry_unlock();
        return;
    }

    memcpy(s_nodes[s_node_count].mac, mac, 6);
    strncpy(s_nodes[s_node_count].role, safe_role, sizeof(s_nodes[s_node_count].role) - 1);
    s_nodes[s_node_count].role[sizeof(s_nodes[s_node_count].role) - 1] = 0;
    s_nodes[s_node_count].node_id = node_id;
    s_nodes[s_node_count].active = true;
    s_node_count++;

    gw_registry_save_to_store();
    ESP_LOGD(TAG, "Node baru mac=%02X:%02X:%02X:%02X:%02X:%02X role=%s node=%d",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], safe_role, node_id);
    gw_registry_unlock();
}

int gw_node_count(void) {
    int count;
    gw_registry_lock();
    count = s_node_count;
    gw_registry_unlock();
    return count;
}

node_entry_t *gw_node_at(int index) {
    gw_registry_lock();
    if (index < 0 || index >= s_node_count) {
        gw_registry_unlock();
        return NULL;
    }
    node_entry_t *node = &s_nodes[index];
    gw_registry_unlock();
    return node;
}

void gw_print_registry(void) {
    printf("=== NODE REGISTRY ===\n");
    gw_registry_lock();
    for (int i = 0; i < s_node_count; i++) {
        printf("[%d] role=%s node=%d active=%d mac=%02X:%02X:%02X:%02X:%02X:%02X\n",
               i,
               s_nodes[i].role,
               s_nodes[i].node_id,
               s_nodes[i].active,
               s_nodes[i].mac[0], s_nodes[i].mac[1], s_nodes[i].mac[2],
               s_nodes[i].mac[3], s_nodes[i].mac[4], s_nodes[i].mac[5]);
    }
    gw_registry_unlock();
}
