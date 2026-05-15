#include <stddef.h>

#include "esp_random.h"

typedef struct mbedtls_entropy_context mbedtls_entropy_context;
typedef int (*mbedtls_entropy_f_source_ptr)(void *data, unsigned char *output, size_t len, size_t *olen);

void mbedtls_entropy_compat_link_anchor(void) {
}

void mbedtls_entropy_init(mbedtls_entropy_context *ctx) {
    (void)ctx;
}

int mbedtls_entropy_add_source(mbedtls_entropy_context *ctx,
                               mbedtls_entropy_f_source_ptr f_source,
                               void *p_source,
                               size_t threshold,
                               int strong) {
    (void)ctx;
    (void)f_source;
    (void)p_source;
    (void)threshold;
    (void)strong;
    return 0;
}

int mbedtls_entropy_func(void *data, unsigned char *output, size_t len) {
    (void)data;
    esp_fill_random(output, len);
    return 0;
}
