#ifndef CONFIG_H
#define CONFIG_H

#include <Arduino.h>
#include "RcSwitchReceiver.hpp"

// ==============================
// WIFI & ESP-NOW
// ==============================

#define MAX_CHANNEL 13
uint8_t ch = WiFi.channel();

uint8_t fallbackChannels[] = {1, 6, 11};
#define FALLBACK_COUNT 3



const char* WIFI_SSID = "wrart";
const char* WIFI_PASS = "ramdaniwahyu";

byte aesKey[16] = {
  0x00, 0x01, 0x02, 0x03,
  0x04, 0x05, 0x06, 0x07,
  0x08, 0x09, 0x0A, 0x0B,
  0x0C, 0x0D, 0x0E, 0x0F
};

// ==============================
// GATEWAY MAC (WAJIB)
// ==============================
#define GATEWAY_MAC {0xB0,0xA7,0x32,0x34,0x2E,0x78} //B0:A7:32:34:2E:78

// ==============================
// PIN CONFIG
// ==============================
const int pinDimmer[] = {5, 4, 12, 27, 33, 32}; // 5, 4, 12, 27, 33, 32
const int jumlahPin = 6;

#define RX433_DATA_PIN 25
#define PAIR_BUTTON_PIN 0
#define STATUS_LED_PIN 14
#define MAX_NODE 20

// ==============================
// RF CONFIG
// ==============================
const int RF_DEBOUNCE = 200;

// ==============================
// RF RECEIVER INSTANCE
// ==============================
static RcSwitchReceiver<RX433_DATA_PIN> rcSwitchReceiver;

// ==============================
// RF PROTOCOL (RAPI & STABIL)
// ==============================
static const RxProtocolTable<
  makeTimingSpec<1, 33, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec<2, 350, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec<3, 33, 20, 1, 10, 1, 3, 3, 1, false>,
    makeTimingSpec<4, 33, 20, 30, 71, 4, 11, 9, 6, false>
> rxProtocolTable;


#endif