#include <Arduino.h>
#include "RcSwitchReceiver.hpp"

// ==============================
// DEFINE PIN RECEIVER
// ==============================
#define RF_PIN 4

// ==============================
// DEFINE CUSTOM PROTOCOL
// ==============================
// format:
// makeTimingSpec<
//  protocolNumber,
//  clock(us),
//  tolerance(%),
//  syncA, syncB,
//  data0A, data0B,
//  data1A, data1B,
//  inverseLevel
// >

static const RxProtocolTable<
  makeTimingSpec<
    100,   // ID protokol (bebas, penting unik)
    33,   // clock (us)
    20,    // tolerance %
    1, 30, // sync
    1, 3,  // bit 0
    3, 1,  // bit 1
    false  // normal level
  >
  > MyRxProtocolTable;


// ==============================
// INIT RECEIVER
// ==============================
RcSwitchReceiver<RF_PIN> rfReceiver;


// ==============================
// SETUP
// ==============================
void setup() {
  Serial.begin(115200);

  rfReceiver.begin(MyRxProtocolTable.toTimingSpecTable());

  Serial.println("RF Receiver Ready...");
}


// ==============================
// LOOP
// ==============================
void loop() {

  if (rfReceiver.available()) {

    uint32_t value = rfReceiver.receivedValue();
    size_t bits = rfReceiver.receivedBitsCount();
    int protocol = rfReceiver.receivedProtocol();

    Serial.print("Value: ");
    Serial.println(value);

    Serial.print("Bits: ");
    Serial.println(bits);

    Serial.print("Protocol: ");
    Serial.println(protocol);

    Serial.println("-------------------");

    rfReceiver.resetAvailable();
  }
}