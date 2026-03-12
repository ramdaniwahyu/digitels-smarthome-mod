#ifndef CONFIG_H
#define CONFIG_H

#include <Arduino.h>
#include "RcSwitchReceiver.hpp"

// --- KONFIGURASI WIFI & ESP-NOW ---
const uint8_t wifiChannel = 6;
byte aesKey[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};

// --- KONFIGURASI PIN HARDWARE ---
// Sesuaikan dengan modul Dimmer atau Relay Anda
const int pinDimmer[] = {4, 5, 12, 27, 32, 33};
const int pinRelay[] = {4, 12, 17, 27, 32, 33};
const int jumlahPin = 6;

#define RX433_DATA_PIN 25
#define PAIR_BUTTON_PIN 0
#define STATUS_LED_PIN 14

// --- KONFIGURASI LAIN ---
const int RF_DEBOUNCE = 500;

// --- DATABASE MODUL ---
struct DimmerModule
{
    int id;
    uint8_t mac[6];
    const char *nama;
};

DimmerModule daftarModul[] = {
    {1, {0xB0, 0xA7, 0x32, 0x34, 0x3F, 0xBC}, "Dimmer_Tamu"},  // B0:A7:32:34:3F:BC
    {2, {0xB0, 0xA7, 0x32, 0x34, 0x2F, 0x50}, "Dimmer_Kamar"}, // B0:A7:32:34:2F:50
    {3, {0x30, 0xC6, 0xF7, 0x45, 0x0A, 0x74}, "Relay_Living"}, // 30:C6:F7:45:0A:74
    {4, {0x30, 0xC6, 0xF7, 0x45, 0x0A, 0x75}, "Relay_Kamar"}   // 30:C6:F7:45:0A:75
};
const int totalModul = sizeof(daftarModul) / sizeof(daftarModul[0]);

static RcSwitchReceiver<RX433_DATA_PIN> rcSwitchReceiver;

// Protokol RF (Sesuai kode asli Anda)
DATA_ISR_ATTR static const RxProtocolTable<
    makeTimingSpec<1, 33, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec<2, 350, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec<3, 33, 20, 1, 10, 1, 3, 3, 1, false>,
    makeTimingSpec<4, 33, 20, 30, 71, 4, 11, 9, 6, false>>
    rxProtocolTable;

#endif