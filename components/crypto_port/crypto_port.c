#include "crypto_port.h"

#include <string.h>
#include <mbedtls/aes.h>

static uint8_t s_key[16];
static bool s_inited = false;

void crypto_port_init(const uint8_t *key16) {
    if (!key16) return;
    memcpy(s_key, key16, 16);
    s_inited = true;
}

int crypto_port_encrypt_padded(const char *plain, uint8_t *out, int out_sz) {
    if (!s_inited || !plain || !out) return -1;

    int len = (int)strlen(plain) + 1;
    int pad = (16 - (len % 16)) % 16;
    int total = len + pad;

    if (total <= 0 || total > out_sz || total > 256) return -1;

    uint8_t buf[256];
    memset(buf, 0, sizeof(buf));
    memcpy(buf, plain, len);

    for (int i = len; i < total; i++) {
        buf[i] = (uint8_t)pad;
    }

    mbedtls_aes_context aes;
    mbedtls_aes_init(&aes);
    mbedtls_aes_setkey_enc(&aes, s_key, 128);

    for (int i = 0; i < total; i += 16) {
        mbedtls_aes_crypt_ecb(&aes, MBEDTLS_AES_ENCRYPT, buf + i, out + i);
    }

    mbedtls_aes_free(&aes);
    return total;
}

int crypto_port_decrypt_padded(const uint8_t *in, int in_len, char *out, int out_sz) {
    if (!s_inited || !in || !out) return -1;
    if (in_len <= 0 || in_len > 256 || (in_len % 16) != 0) return -1;
    if (out_sz < in_len + 1) return -1;

    uint8_t buf[256];
    memset(buf, 0, sizeof(buf));

    mbedtls_aes_context aes;
    mbedtls_aes_init(&aes);
    mbedtls_aes_setkey_dec(&aes, s_key, 128);

    for (int i = 0; i < in_len; i += 16) {
        mbedtls_aes_crypt_ecb(&aes, MBEDTLS_AES_DECRYPT, in + i, buf + i);
    }

    mbedtls_aes_free(&aes);

    memcpy(out, buf, in_len);
    out[in_len] = 0;
    return in_len;
}