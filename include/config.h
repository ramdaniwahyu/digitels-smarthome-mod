#ifndef CONFIG_H
#define CONFIG_H

#include <Arduino.h>
#include "RcSwitchReceiver.hpp"

#define ROLE_DIMMER  "dimmer"
#define ROLE_LCD     "lcd"
#define ROLE_RADIO   "radio"
#define ROLE_RELAY   "relay"

// ==============================
// WIFI & ESP-NOW
// ==============================
#define MAX_CHANNEL 13
uint8_t ch = WiFi.channel();

uint8_t fallbackChannels[] = {1, 6, 11};
#define FALLBACK_COUNT 3

const char* WIFI_SSID = "Mi TV";
const char* WIFI_PASS = "803612016";

byte aesKey[16] = {
  0x00, 0x01, 0x02, 0x03,
  0x04, 0x05, 0x06, 0x07,
  0x08, 0x09, 0x0A, 0x0B,
  0x0C, 0x0D, 0x0E, 0x0F
};

// ==============================
// PIN CONFIG
// ==============================
const int pinDimmer[] = {5, 4, 12, 27, 33, 32};
const int jumlahPin = 6;
// Tentukan pin mana saja yang terhubung ke modul Relay
const int pinRelay[] = {32, 17, 4, 33, 27, 12}; 
const int jumlahPinRelay = sizeof(pinRelay) / sizeof(pinRelay[0]);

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

// ==============================
// MQTT CONFIG
// ==============================
const char* MQTT_BROKER = "test.mosquitto.org";
const int   MQTT_PORT   = 1883;

// base topic
const char* MQTT_BASE_TOPIC = "smarthome";

// format topic
const char* MQTT_NODE_TOPIC = "node";     // smarthome/node/0
const char* MQTT_CH_TOPIC   = "ch";       // smarthome/node/0/ch/1
const char* MQTT_CMD_TOPIC  = "cmd";      // smarthome/cmd/#

// retain flag
#define MQTT_RETAIN true

#endif