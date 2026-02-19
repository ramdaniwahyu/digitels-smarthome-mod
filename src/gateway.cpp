#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>

// Konfigurasi Linker & Log
int CURRENT_LOG_LEVEL = 2;
const char* MAIN_TAG = "GATEWAY_SENDER";

// Konfigurasi Komunikasi
uint8_t channel = 6; 
uint8_t dimmerMac[] = {0xB0, 0xA7, 0x32, 0x34, 0x29, 0xFC}; // Ganti dengan MAC Dimmer Anda

// AES Konfigurasi (Harus sama dengan Dimmer)
AES128 aes128;
byte key[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};

/**
 * Fungsi Modular untuk Enkripsi dan Kirim JSON
 */
void kirimJsonTerdekripsi(String jsonString) {
    size_t plain_size = jsonString.length() + 1; // +1 untuk null terminator
    size_t blockSize = 16;
    size_t padding = blockSize - (plain_size % blockSize);
    size_t total_size = plain_size + padding;

    // Buffer statis untuk keamanan memori
    static byte padded_buff[128];
    static byte cipher[128];
    
    memset(padded_buff, 0, 128);
    memcpy(padded_buff, jsonString.c_str(), plain_size);

    // Tambahkan PKCS#7 Padding
    for (size_t i = plain_size; i < total_size; i++) {
        padded_buff[i] = (byte)padding;
    }

    // Proses Enkripsi AES
    for (size_t i = 0; i < total_size; i += blockSize) {
        aes128.encryptBlock(cipher + i, padded_buff + i);
    }

    // Kirim via ESP-NOW
    easyEspNow.send(dimmerMac, cipher, total_size);
    Serial.println("Terkirim (JSON): " + jsonString);
}

void setup() {
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);
    aes128.setKey(key, 16);
    
    // Inisialisasi EasyEspNow
    if (easyEspNow.begin(channel, WIFI_IF_STA, 1, true)) {
        Serial.println("Gateway Siap.");
        Serial.println("Format perintah Serial -> PIN:NILAI");
        Serial.println("Contoh: 27:255 (Terang), 27:0 (Mati)");
    }
    
    // Kunci Channel WiFi agar tidak berpindah
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(channel, WIFI_SECOND_CHAN_NONE);
    esp_wifi_set_promiscuous(false);
    
    easyEspNow.addPeer(dimmerMac);
}

void loop() {
    // Baca input dari Serial Monitor
    if (Serial.available() > 0) {
        String input = Serial.readStringUntil('\n');
        input.trim();
        
        int sep = input.indexOf(':');
        if (sep != -1) {
            int targetPin = input.substring(0, sep).toInt();
            int brightness = input.substring(sep + 1).toInt();

            // Buat Format JSON
            StaticJsonDocument<128> doc;
            doc["p"] = targetPin;
            doc["v"] = brightness;

            String outputJson;
            serializeJson(doc, outputJson);
            
            // Kirim
            kirimJsonTerdekripsi(outputJson);
        }
    }
}