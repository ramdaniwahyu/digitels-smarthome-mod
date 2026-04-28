#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void crypto_port_init(const uint8_t *key16);
int  crypto_port_encrypt_padded(const char *plain, uint8_t *out, int out_sz);
int  crypto_port_decrypt_padded(const uint8_t *in, int in_len, char *out, int out_sz);

#ifdef __cplusplus
}
#endif