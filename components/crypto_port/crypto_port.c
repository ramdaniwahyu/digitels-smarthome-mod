#include "crypto_port.h"

#include <string.h>
#include <psa/crypto.h>

static psa_key_id_t s_key_id = PSA_KEY_ID_NULL;
static bool s_inited = false;

void crypto_port_init(const uint8_t *key16) {
    if (!key16) return;

    s_inited = false;
    if (s_key_id != PSA_KEY_ID_NULL) {
        psa_destroy_key(s_key_id);
        s_key_id = PSA_KEY_ID_NULL;
    }

    if (psa_crypto_init() != PSA_SUCCESS) {
        return;
    }

    psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_ENCRYPT | PSA_KEY_USAGE_DECRYPT);
    psa_set_key_algorithm(&attributes, PSA_ALG_ECB_NO_PADDING);
    psa_set_key_type(&attributes, PSA_KEY_TYPE_AES);
    psa_set_key_bits(&attributes, 128);

    if (psa_import_key(&attributes, key16, 16, &s_key_id) == PSA_SUCCESS) {
        s_inited = true;
    }

    psa_reset_key_attributes(&attributes);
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

    size_t out_len = 0;
    psa_status_t status = psa_cipher_encrypt(
        s_key_id,
        PSA_ALG_ECB_NO_PADDING,
        buf,
        (size_t)total,
        out,
        (size_t)out_sz,
        &out_len
    );
    if (status != PSA_SUCCESS || out_len != (size_t)total) {
        return -1;
    }

    return total;
}

int crypto_port_decrypt_padded(const uint8_t *in, int in_len, char *out, int out_sz) {
    if (!s_inited || !in || !out) return -1;
    if (in_len <= 0 || in_len > 256 || (in_len % 16) != 0) return -1;
    if (out_sz < in_len + 1) return -1;

    uint8_t buf[256];
    memset(buf, 0, sizeof(buf));

    size_t out_len = 0;
    psa_status_t status = psa_cipher_decrypt(
        s_key_id,
        PSA_ALG_ECB_NO_PADDING,
        in,
        (size_t)in_len,
        buf,
        sizeof(buf),
        &out_len
    );
    if (status != PSA_SUCCESS || out_len != (size_t)in_len) {
        return -1;
    }

    memcpy(out, buf, in_len);
    out[in_len] = 0;
    return in_len;
}
