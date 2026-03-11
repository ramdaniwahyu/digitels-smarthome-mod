#ifndef CONFIG_H
#define CONFIG_H

// --- IDENTITAS MODUL ---
#define ROOM_ID "BG12"

// --- KEAMANAN ---
#define PMK_KEY "MasterKeyRumah10"
#define LMK_KEY "LocalKeyRelay002"

// --- PIN & PERANGKAT ---
const int relayPins[] = {4, 12, 17, 27, 32, 33};
const int numRelays = sizeof(relayPins) / sizeof(relayPins[0]);
const int STATUS_LED_PIN = 14;

#endif