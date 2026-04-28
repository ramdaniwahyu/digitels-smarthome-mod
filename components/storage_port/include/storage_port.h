#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

bool storage_save_blob(const char *ns, const char *key, const void *data, size_t len);
bool storage_load_blob(const char *ns, const char *key, void *data, size_t *len);
bool storage_clear_namespace(const char *ns);
