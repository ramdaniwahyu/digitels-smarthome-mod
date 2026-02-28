#include <Arduino.h>
#include <WiFi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "RcSwitchReceiver.hpp"
#include "secrets.h" // MEMANGGIL CONFIG PUSAT

int CURRENT_LOG_LEVEL = 2; // 0: Muted, 1: Error, 2: Info, 3: Debug
const char* MAIN_TAG = "DIMMER_NODE";

// --- PIN KHUSUS MODUL INI ---
const int pinLampu[] = {4, 5, 12, 27, 32, 33};
const int jumlahPin = 6;
#define RX433_DATA_PIN 25
#define PAIR_BUTTON_PIN 0
#define STATUS_LED_PIN 14

// --- VARIABEL GLOBAL ---
uint32_t savedIDs[6], masterID = 0;
bool isPairingMode = false;
int pairingTarget = -1;
uint32_t pairingTimeout = 0;
AES128 aes128;
Preferences prefs;

// --- FUNGSI KIRIM STATUS KE LCD ---
void kirimStatusKeGateway(int pin, int nilai) {
    JsonDocument doc;
    doc["p"] = pin; doc["v"] = nilai;
    String json; serializeJson(doc, json);

    size_t plain_size = json.length() + 1;
    size_t total_size = plain_size + (16 - (plain_size % 16));
    byte padded[128], cipher[128];
    memset(padded, 0, 128);
    memcpy(padded, json.c_str(), plain_size);

    for (size_t i = plain_size; i < total_size; i++) padded[i] = (byte)(total_size - plain_size);
    for (size_t i = 0; i < total_size; i += 16) aes128.encryptBlock(cipher + i, padded + i);

    easyEspNow.send((uint8_t*)MAC_LCD_GATEWAY, cipher, total_size);
}

void updateLampu(int targetPin, int value, bool feedback = true) {
    for (int i = 0; i < jumlahPin; i++) {
        if (pinLampu[i] == targetPin) {
            int v = constrain(value, 0, 255);
            ledcWrite(i, v);
            if (feedback) kirimStatusKeGateway(targetPin, v);
            break;
        }
    }
}

// --- TERIMA PESAN ESP-NOW ---
void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame) {
    byte dec[128];
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);
    
    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) == DeserializationError::Ok) {
        // Kontrol Pin
        if (doc.containsKey("p") && doc.containsKey("v")) {
            updateLampu(doc["p"], doc["v"]);
        } 
        // Mode Pairing Jarak Jauh
        else if (doc["pair_cmd"] == "start") {
            int target = doc["target_pin"];
            for(int i=0; i<jumlahPin; i++) {
                if(pinLampu[i] == target) {
                    pairingTarget = i; isPairingMode = true;
                    pairingTimeout = millis() + 20000;
                    updateLampu(target, 255, false); delay(200); updateLampu(target, 0, false);
                    break;
                }
            }
        }
        // Simpan RF dari Bridge
        else if (doc.containsKey("rf_save")) {
            prefs.begin("rf_ids", false);
            int p = doc["p"];
            for(int i=0; i<jumlahPin; i++) {
                if(pinLampu[i] == p) {
                    char k[10]; sprintf(k, "id%d", i);
                    prefs.putUInt(k, doc["rf_save"]);
                    savedIDs[i] = doc["rf_save"];
                    break;
                }
            }
            prefs.end();
        }
        // Perintah Hapus
        else if (doc.containsKey("cmd")) {
            String cmd = doc["cmd"].as<String>();
            prefs.begin("rf_ids", false);
            if (cmd == "clear") {
                for(int i=0; i<jumlahPin; i++) if(pinLampu[i] == (int)doc["p"]) {
                    char k[10]; sprintf(k, "id%d", i); prefs.remove(k); savedIDs[i] = 0;
                }
            } else if (cmd == "clear_all") {
                prefs.clear(); for(int i=0; i<jumlahPin; i++) savedIDs[i] = 0; masterID = 0;
            }
            prefs.end();
        }
    }
}

void setup() {
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);
    aes128.setKey(AES_KEY, 16); // PAKAI DARI CONFIG
    
    pinMode(STATUS_LED_PIN, OUTPUT);
    for (int i = 0; i < jumlahPin; i++) {
        ledcSetup(i, 5000, 8);
        ledcAttachPin(pinLampu[i], i);
    }

    easyEspNow.begin(WIFI_CHANNEL, WIFI_IF_STA, 1, true);
    easyEspNow.onDataReceived(onEspNowRecv);
    easyEspNow.addPeer((uint8_t*)MAC_LCD_GATEWAY);

    // Load RF IDs
    prefs.begin("rf_ids", true);
    for(int i=0; i<jumlahPin; i++) { char k[10]; sprintf(k, "id%d", i); savedIDs[i] = prefs.getUInt(k, 0); }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();
}

void loop() { vTaskDelay(pdMS_TO_TICKS(1000)); }