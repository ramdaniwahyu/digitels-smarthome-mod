#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "RcSwitchReceiver.hpp"
#include "driver/pcnt.h"

// --- KONFIGURASI ---
int CURRENT_LOG_LEVEL = 2;
const char* MAIN_TAG = "MODULAR_DIMMER";

// Pin Hardware
const int pinLampu[] = {4, 12, 17, 27, 32, 33};
const int jumlahPin = 6;
#define RX433_DATA_PIN 25
#define PAIR_BUTTON_PIN 0
#define STATUS_LED_PIN 14

// Variabel RF & Pairing
uint32_t savedIDs[jumlahPin];
uint32_t masterID = 0;
bool isPairingMode = false;
int pairingTarget = -1;
uint32_t pairingTimeout = 0;

Preferences prefs;
static RcSwitchReceiver<RX433_DATA_PIN> rcSwitchReceiver;
AES128 aes128;
byte key[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};

// Protokol RF
DATA_ISR_ATTR static const RxProtocolTable <
    makeTimingSpec< 1, 33, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec< 2, 350, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec< 3, 33, 20, 1, 10, 1, 3, 3, 1, false>,
    makeTimingSpec< 4, 33, 20, 30, 71, 4, 11, 9, 6, false>
> rxProtocolTable;

uint32_t lastRFTime = 0;       // Mencatat waktu terakhir sinyal masuk
uint32_t lastRFValue = 0;      // Mencatat ID terakhir yang diterima
const int RF_DEBOUNCE = 500;   // Jeda minimal antar tekanan (500ms)

// --- FUNGSI HARDWARE (MODULAR) ---

void updateLampu(int targetPin, int value) {
    for (int i = 0; i < jumlahPin; i++) {
        if (pinLampu[i] == targetPin) {
            ledcWrite(i, constrain(value, 0, 255));
            Serial.printf("[Dimmer] Pin %d diatur ke %d\n", targetPin, value);
            return;
        }
    }
}

void toggleLampu(int targetPin) {
    // Fungsi untuk Saklar (On/Off)
    for (int i = 0; i < jumlahPin; i++) {
        if (pinLampu[i] == targetPin) {
            int currentVal = ledcRead(i);
            int nextVal = (currentVal > 0) ? 0 : 255;
            ledcWrite(i, nextVal);
            Serial.printf("[RF] Toggle Pin %d -> %s\n", targetPin, nextVal > 0 ? "ON" : "OFF");
        }
    }
}

// --- FUNGSI RF & PAIRING ---

void handleRFData(uint32_t val) {
    // --- SISTEM PENGAMAN (DEBOUNCE) ---
    // Jika ID sama dan ditekan dalam waktu kurang dari 500ms, abaikan.
    if (val == lastRFValue && (millis() - lastRFTime < RF_DEBOUNCE)) {
        return; 
    }

    if (isPairingMode) {
        // ... (logika simpan ID tetap sama seperti sebelumnya) ...
        prefs.begin("rf_ids", false);
        if (pairingTarget < jumlahPin) {
            char k[10]; sprintf(k, "id%d", pairingTarget);
            prefs.putUInt(k, val);
            savedIDs[pairingTarget] = val;
        } else {
            prefs.putUInt("idM", val);
            masterID = val;
        }
        prefs.end();
        Serial.println("[Pairing] ID Berhasil Disimpan!");
        isPairingMode = false;
        digitalWrite(STATUS_LED_PIN, LOW);
    } 
    else {
        // --- PROSES SINYAL YANG VALID ---
        if (val != 0) {
            bool matched = false;
            
            // Cek Master ID
            if (val == masterID) {
                for(int i=0; i<jumlahPin; i++) toggleLampu(pinLampu[i]);
                matched = true;
            } 
            // Cek ID Satuan
            else {
                for (int i = 0; i < jumlahPin; i++) {
                    if (val == savedIDs[i]) {
                        toggleLampu(pinLampu[i]);
                        matched = true;
                        break;
                    }
                }
            }

            // Jika ada kecocokan, catat waktunya untuk mencegah "kedip"
            if (matched) {
                lastRFTime = millis();
                lastRFValue = val;
            }
        }
    }
}

// --- TASK CORE 0 (KHUSUS RF & TOMBOL) ---
void RF_Core0_Task(void * pvParameters) {
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    for(;;) {
        // Logika Tombol Pairing (Sesuai kode asli Anda)
        static uint32_t pressStart = 0;
        static int clicks = 0;
        static uint32_t lastClick = 0;
        
        if (digitalRead(PAIR_BUTTON_PIN) == LOW) {
            if (pressStart == 0) pressStart = millis();
        } else if (pressStart != 0) {
            uint32_t dur = millis() - pressStart;
            pressStart = 0;
            if (dur > 5000) { // Hold 5s untuk Pair Master
                pairingTarget = 6; isPairingMode = true;
                pairingTimeout = millis() + 15000;
            } else if (dur > 50) { clicks++; lastClick = millis(); }
        }

        if (clicks > 0 && millis() - lastClick > 500) {
            if (clicks <= jumlahPin) {
                pairingTarget = clicks - 1;
                isPairingMode = true;
                pairingTimeout = millis() + 15000;
            }
            clicks = 0;
        }

        // Baca RF
        if (rcSwitchReceiver.available()) {
            handleRFData(rcSwitchReceiver.receivedValue());
            rcSwitchReceiver.resetAvailable();
        }

        // LED Pairing
        if (isPairingMode) {
            digitalWrite(STATUS_LED_PIN, (millis() / 150) % 2);
            if (millis() > pairingTimeout) isPairingMode = false;
        }

        vTaskDelay(pdMS_TO_TICKS(1));
    }
}

// --- CALLBACK ESP-NOW (JSON + AES) ---
void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame) {
    static byte dec_padded[128];
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec_padded + i, data + i);
    
    byte pad = dec_padded[len - 1];
    if (pad >= 1 && pad <= 16) {
        StaticJsonDocument<128> doc;
        deserializeJson(doc, (char*)dec_padded);
        if (doc.containsKey("p")) {
            updateLampu(doc["p"], doc["v"]);
        }
    }
}

void setup() {
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);
    aes128.setKey(key, 16);

    // Setup LEDC & GPIO
    pinMode(PAIR_BUTTON_PIN, INPUT_PULLUP);
    pinMode(STATUS_LED_PIN, OUTPUT);
    for (int i = 0; i < jumlahPin; i++) {
        ledcSetup(i, 5000, 8);
        ledcAttachPin(pinLampu[i], i);
    }

    // Load ID RF dari Flash
    prefs.begin("rf_ids", true);
    for(int i=0; i<jumlahPin; i++) {
        char k[10]; sprintf(k, "id%d", i);
        savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();

    // Start ESP-NOW
    easyEspNow.begin(6, WIFI_IF_STA, 1, true);
    easyEspNow.onDataReceived(onEspNowRecv);

    // Start RF Task di Core 0
    xTaskCreatePinnedToCore(RF_Core0_Task, "RF_Task", 4096, NULL, 5, NULL, 0);
}

void loop() { vTaskDelay(pdMS_TO_TICKS(1000)); }