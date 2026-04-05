#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "../include/config.h"

// ==============================
// GLOBAL VARIABLES
// ==============================
#define NODE_ID 1            // ID Bebas
#define DEVICE_ROLE ROLE_RADIO // Pastikan role "radio" ada di config.h
int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;

uint8_t gatewayMac[6] = {0, 0, 0, 0, 0, 0};

bool channelLocked = false;
uint32_t lastReceiveTime = 0;

uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;

// --- LOGIKA PAIRING NODE ---
bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;
#define NODE_PAIR_DURATION 60000 

// ==============================
// FUNGSI ENKRIPSI & KIRIM
// ==============================
void sendEncrypted(uint8_t *mac, JsonDocument& doc) {
    String msg;
    serializeJson(doc, msg);

    size_t len = msg.length() + 1;
    size_t pad = (16 - (len % 16)) % 16;
    size_t total = len + pad;

    uint8_t buff[256];
    uint8_t cipher[256];
    memset(buff, 0, sizeof(buff));
    memcpy(buff, msg.c_str(), len);

    for (size_t i = len; i < total; i++) buff[i] = pad;
    for (int i = 0; i < total; i += 16) aes128.encryptBlock(cipher + i, buff + i);

    esp_now_send(mac, cipher, total);
}

// ==============================
// RF HANDLER (Mendengar & Langsung Teruskan)
// ==============================
void handleRF(uint32_t val) {
    if (val == 0) return;
    // Filter noise & debounce
    if (val == lastRFValue && millis() - lastRFTime < RF_DEBOUNCE) return;

    lastRFValue = val;
    lastRFTime = millis();
    
    if (val < 1000) return; // Filter sinyal hantu

    Serial.printf("[RF] Sinyal tertangkap: %u. Meneruskan ke Gateway...\n", val);

    // BUNGKUS KE FORMAT STANDAR LALU KIRIM KE SEMUA DIMMER (VIA GATEWAY)
    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = DEVICE_ROLE;
    d["to"] = "dimmer";  // Targetkan ke semua alat dengan role dimmer
    d["id"] = 0;         // 0 = Semua ID Dimmer
    d["cmd"] = "rf";     // Perintah baru: rf
    d["val"] = val;      // Nilai remotnya
    
    sendEncrypted(gatewayMac, d);
}

// ==============================
// TERIMA STATUS DARI GATEWAY
// ==============================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    lastReceiveTime = millis();
    
    uint8_t dec[256];
    memset(dec, 0, sizeof(dec));
    if (len <= 0 || len > 256 || len % 16 != 0) return;
    for (int i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok) return;

    if (doc["gw"] == true) {
        if (isNodePairing || !channelLocked) {
            channelLocked = true;
            isNodePairing = false; 
            
            memcpy(gatewayMac, mac, 6); 
            easyEspNow.addPeer(gatewayMac);

            prefs.begin("net", false);
            prefs.putBytes("macGW", gatewayMac, 6);
            prefs.end();
            
            Serial.println("[RADIO] Gateway Ditemukan! MAC & Channel Disimpan.");
        }
        return;
    }

    if (doc.containsKey("id_ack")) {
        JsonDocument ackDoc; 
        ackDoc["ack"] = doc["id_ack"];
        sendEncrypted(gatewayMac, ackDoc);
        // PENTING: Jangan gunakan 'return;' di sini agar perintah di bawahnya tetap dieksekusi
    }
}

// ==============================
// SCAN CHANNEL GATEWAY
// ==============================
void fastScan() {
    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 1);
    prefs.end();

    uint8_t channels[] = {savedCh, 1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13};
    
    for (uint8_t c : channels) {
        if (c == 0) continue;
        WiFi.disconnect();
        esp_wifi_set_channel(c, WIFI_SECOND_CHAN_NONE);
        delay(10);
        
        if (easyEspNow.begin(c, WIFI_IF_STA, 1, true)) {
            easyEspNow.onDataReceived(onRecv);
            channelLocked = false;
            uint32_t start = millis();
            while (millis() - start < 5500) { 
                if (channelLocked) {
                    prefs.begin("net", false); prefs.putUInt("ch", c); prefs.end();
                    return;
                }
                delay(10);
            }
        }
    }
    Serial.println("[SCAN] Gateway tidak ditemukan.");
}

void startNodePairing() {
    isNodePairing = true;
    nodePairingTimeout = millis() + NODE_PAIR_DURATION;
    Serial.println("====================================");
    Serial.println("[SYSTEM] Mode Pairing Aktif! (1 Menit)");
    Serial.println("[SYSTEM] Sedang mencari Gateway...");
    Serial.println("====================================");
    fastScan(); 
}

// ==============================
// TASKS
// ==============================
void RF_Task(void *pv) {
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    for (;;) {
        if (rcSwitchReceiver.available()) {
            handleRF(rcSwitchReceiver.receivedValue());
            rcSwitchReceiver.resetAvailable();
        }
        vTaskDelay(1);
    }
}

// ==============================
// SETUP 
// ==============================
void setup() {
    Serial.begin(115200); 
    pinMode(0, INPUT_PULLUP); 
    WiFi.mode(WIFI_STA);
    aes128.setKey(aesKey, 16);

    // LANGSUNG JALANKAN RF TASK
    xTaskCreatePinnedToCore(RF_Task, "RF", 4096, NULL, 10, NULL, 0);
    Serial.println("[SYSTEM] Node Radio (Repeater) Siap Mendengar.");

    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 0);
    if (prefs.getBytesLength("macGW") == 6) {
        prefs.getBytes("macGW", gatewayMac, 6);
    }
    prefs.end();

    if (savedCh > 0 && gatewayMac[0] != 0) {
        esp_wifi_set_channel(savedCh, WIFI_SECOND_CHAN_NONE);
        easyEspNow.begin(savedCh, WIFI_IF_STA, 1, true);
        easyEspNow.onDataReceived(onRecv);
        easyEspNow.addPeer(gatewayMac);
        channelLocked = true; 
        Serial.printf("[SYSTEM] Menggunakan Channel lama: %d\n", savedCh);
        
        JsonDocument hello; hello["hello"] = true; hello["role"] = DEVICE_ROLE; hello["node"] = NODE_ID;
        sendEncrypted(gatewayMac, hello);
    } else {
        Serial.println("[SYSTEM] Belum ada koneksi. Tekan tombol BOOT (GPIO 0) untuk Pairing.");
    }
}

// ==============================
// LOOP
// ==============================
void loop() {
    // CEK TOMBOL (GPIO 0)
    if (digitalRead(0) == LOW) {
        uint32_t pressTime = millis();
        while (digitalRead(0) == LOW) {
            if (millis() - pressTime > 5000) {
                Serial.println("[SYSTEM] MENGHAPUS SEMUA MEMORI...");
                prefs.begin("net", false); prefs.clear(); prefs.end();
                Serial.println("[SYSTEM] Memori Bersih! Merestart...");
                delay(1000);
                ESP.restart();
            }
        }
        if (millis() - pressTime < 5000) startNodePairing(); 
    }

    if (isNodePairing && (millis() > nodePairingTimeout)) {
        isNodePairing = false;
        Serial.println("[SYSTEM] Pairing Timeout. Berhenti mencari.");
    }

    // KEEP-ALIVE
    static uint32_t lastHello = 0;
    if (channelLocked && (millis() - lastHello > 15000)) {
        lastHello = millis();
        JsonDocument h; h["hello"] = true; h["node"] = NODE_ID;
        sendEncrypted(gatewayMac, h);
    }
    vTaskDelay(10);
}