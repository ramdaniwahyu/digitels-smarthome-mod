#ifndef SECRETS_H
#define SECRETS_H

#include <Arduino.h>

// Kunci AES-128 (Harus 16 karakter)
static const byte AES_KEY[16] = {'1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '1', '2', '3', '4', '5', '6'};

// MAC Address Gateway/LCD
static const uint8_t MAC_LCD_GATEWAY[] = {0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0xFF};

// MAC Address Radio Bridge (433MHz)
static const uint8_t MAC_RADIO_BRIDGE[] = {0x11, 0x22, 0x33, 0x44, 0x55, 0x66};

#define WIFI_CHANNEL 1

struct ModulDimmer
{
    int id;
    uint8_t mac[6];
};

// Daftar modul yang terdaftar di sistem
static const ModulDimmer DAFTAR_MODUL[] = {
    {1, {0x24, 0x6F, 0x28, 0xAE, 0xD1, 0x10}},
    {2, {0x24, 0x6F, 0x28, 0xAE, 0xD1, 0x20}}};

static const int TOTAL_MODUL = sizeof(DAFTAR_MODUL) / sizeof(DAFTAR_MODUL[0]);

#endif