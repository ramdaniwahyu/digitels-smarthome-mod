#include <Arduino.h>
#include <WiFi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include "RcSwitchReceiver.hpp"

// --- KONFIGURASI ---
int CURRENT_LOG_LEVEL = 2;
const char* MAIN_TAG = "RADIO_BRIDGE";

// Pin data receiver RF 433MHz
#define RX433_DATA_PIN 25 
#define INDICATOR_LED_PIN 14

// Variabel Pairing
bool isPairingMode = false;
int targetID = -1;
int targetPinFisik = -1;
uint32_t pairingTimeout = 0;

// AES (Harus sama dengan Gateway LCD dan Modul)
AES128 aes128;
byte key[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};
uint8_t wifiChannel = 6;

// Database MAC Address (Daftar semua modul Anda)
struct Modul {
    int id;
    uint8_t mac[6];
};

Modul daftarModul[] = {
    {1, {0xB0, 0xA7, 0x32, 0x34, 0x29, 0xFC}}, // Dimmer Tamu
    {2, {0xB0, 0xA7, 0x32, 0x34, 0x3A, 0x70}}, // Dimmer Kamar
    {3, {0x30, 0xC6, 0xF7, 0x45, 0x0A, 0x74}}, // Relay Living
    {4, {0x30, 0xC6, 0xF7, 0x45, 0x0A, 0x75}}  // Relay Kamar
};
const int totalModul = sizeof(daftarModul) / sizeof(daftarModul[0]);

static RcSwitchReceiver<RX433_DATA_PIN> rcSwitchReceiver;

DATA_ISR_ATTR static const RxProtocolTable <
    makeTimingSpec< 1, 33, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec< 2, 350, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec< 3, 33, 20, 1, 10, 1, 3, 3, 1, false>,
    makeTimingSpec< 4, 33, 20, 30, 71, 4, 11, 9, 6, false>
> rxProtocolTable;

// --- FUNGSI KIRIM ENKRIPSI ---
void kirimKeModul(uint8_t* targetMac, String jsonString) {
    size_t plain_size = jsonString.length() + 1;
    size_t total_size = plain_size + (16 - (plain_size % 16));
    static byte padded[128];
    static byte cipher[128];
    
    memset(padded, 0, 128);
    memcpy(padded, jsonString.c_str(), plain_size);
    
    // PKCS7 Padding
    byte padVal = 16 - (plain_size % 16);
    for (size_t i = plain_size; i < total_size; i++) padded[i] = padVal;
    
    for (size_t i = 0; i < total_size; i += 16) aes128.encryptBlock(cipher + i, padded + i);
    easyEspNow.send(targetMac, cipher, total_size);
}

// --- TERIMA PESAN DARI GATEWAY LCD ---
void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame) {
    static byte dec_padded[128];
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec_padded + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec_padded) == DeserializationError::Ok) {
        if (doc["pair_cmd"].is<const char*>() && doc["pair_cmd"] == "start") {
            targetID = doc["target_id"];
            targetPinFisik = doc["target_pin"];
            isPairingMode = true;
            pairingTimeout = millis() + 20000;
            
            Serial.printf("[Bridge] Mode Pairing AKTIF untuk ID:%d Pin:%d\n", targetID, targetPinFisik);
            
            // Indikator visual: Nyalakan LED sebentar sebagai tanda perintah diterima
            digitalWrite(INDICATOR_LED_PIN, HIGH);
            delay(100);
            digitalWrite(INDICATOR_LED_PIN, LOW);
        }
    }
}

void setup() {
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);
    Serial.println(WiFi.macAddress());
    aes128.setKey(key, 16);
    pinMode(INDICATOR_LED_PIN, OUTPUT); // Set LED sebagai Output
    
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());

    if (easyEspNow.begin(wifiChannel, WIFI_IF_STA, 1, true)) {
        easyEspNow.onDataReceived(onEspNowRecv);
        // Daftarkan semua modul sebagai peer
        for (int i = 0; i < totalModul; i++) easyEspNow.addPeer(daftarModul[i].mac);
        Serial.println("Gateway Radio Bridge Ready.");
    }
}

// --- Tambahkan di bagian atas (Konfigurasi Pin) ---
#define INDICATOR_LED_PIN 2 // Gunakan LED internal ESP32 atau ganti ke pin lain

// --- Perbaikan pada fungsi onEspNowRecv ---
void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame) {
    static byte dec_padded[128];
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec_padded + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec_padded) == DeserializationError::Ok) {
        if (doc["pair_cmd"].is<const char*>() && doc["pair_cmd"] == "start") {
            targetID = doc["target_id"];
            targetPinFisik = doc["target_pin"];
            isPairingMode = true;
            pairingTimeout = millis() + 20000;
            
            Serial.printf("[Bridge] Mode Pairing AKTIF untuk ID:%d Pin:%d\n", targetID, targetPinFisik);
            
            // Indikator visual: Nyalakan LED sebentar sebagai tanda perintah diterima
            digitalWrite(INDICATOR_LED_PIN, HIGH);
            delay(100);
            digitalWrite(INDICATOR_LED_PIN, LOW);
        }
    }
}

// --- Tambahkan di dalam fungsi setup() ---
void setup() {
    Serial.begin(115200);
    pinMode(INDICATOR_LED_PIN, OUTPUT); // Set LED sebagai Output
    
    // ... kode setup lainnya (WiFi, AES, RcSwitch) ...
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    // ...
}

// --- Perbaikan pada fungsi loop() ---
void loop() {
    // 1. Cek Sinyal RF
    if (rcSwitchReceiver.available()) {
        uint32_t rfCode = rcSwitchReceiver.receivedValue();
        
        if (isPairingMode && rfCode != 0) {
            // ... (Kode kirim ke modul seperti sebelumnya) ...
            
            // Indikator Berhasil: LED menyala diam selama 1 detik
            digitalWrite(INDICATOR_LED_PIN, HIGH);
            delay(1000);
            digitalWrite(INDICATOR_LED_PIN, LOW);
            
            isPairingMode = false;
        }
        rcSwitchReceiver.resetAvailable();
    }

    // 2. Animasi LED saat Mode Pairing Aktif (Berkedip)
    if (isPairingMode) {
        // Berkedip setiap 200ms
        digitalWrite(INDICATOR_LED_PIN, (millis() / 200) % 2);
        
        // Timeout
        if (millis() > pairingTimeout) {
            isPairingMode = false;
            digitalWrite(INDICATOR_LED_PIN, LOW); // Pastikan LED mati setelah timeout
            Serial.println("[Bridge] Pairing Timeout.");
        }
    }

    vTaskDelay(pdMS_TO_TICKS(10));
}