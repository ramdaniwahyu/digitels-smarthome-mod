#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <vector>
#include "../include/config.h"


// ==============================
// GLOBAL
// ==============================
#define NODE_ID 2 // Pastikan ID ini berbeda dengan Node lainnya
#define DEVICE_ROLE ROLE_RELAY 
int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;

uint8_t gatewayMac[6] = {0, 0, 0, 0, 0, 0}; 

uint32_t savedIDs[10]; 
uint32_t masterID = 0;

uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;

enum PairState { PAIR_IDLE, PAIR_WAIT_RF };
PairState pairState = PAIR_IDLE;
int pairingTarget = -1;
uint32_t pairStartTime = 0;

bool channelLocked = false;
uint8_t currentChannel = 1;
uint32_t lastReceiveTime = 0;
bool statusChanged = false;

// --- LOGIKA PAIRING NODE ---
bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;
#define NODE_PAIR_DURATION 60000 

// ==============================
// HELPER: ENKRIPSI & KIRIM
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
// FUNGSI STATUS & CONTROL RELAY
// ==============================
void kirimStatus() {
    JsonDocument doc;
    doc["type"] = "status";       
    doc["from"] = DEVICE_ROLE;    
    doc["id"] = NODE_ID;          

    JsonArray arr = doc["ch"].to<JsonArray>();
    for (int i = 0; i < jumlahPinRelay; i++) {
        JsonObject obj = arr.add<JsonObject>();
        obj["p"] = i;
        
        // Membaca status Relay (Jika HIGH = 255, Jika LOW = 0)
        // Catatan: Jika relay Anda tipe ACTIVE LOW, balik logikanya (LOW = 255, HIGH = 0)
        int statusRelay = digitalRead(pinRelay[i]);
        obj["v"] = (statusRelay == HIGH) ? 255 : 0; 
    }
    
    Serial.println("[DEBUG] Mengirim laporan status Relay ke Gateway...");
    sendEncrypted(gatewayMac, doc);
}

void updateRelay(int channel, int value) {
    if (channel < 0 || channel >= jumlahPinRelay) return;
    
    // Jika nilai lebih besar dari 0, anggap sebagai perintah ON (HIGH)
    // Jika nilai 0, anggap sebagai perintah OFF (LOW)
    // Catatan: Jika modul relay Anda tipe ACTIVE LOW, ganti HIGH dan LOW di bawah ini
    digitalWrite(pinRelay[channel], value > 0 ? HIGH : LOW);
    statusChanged = true; 
}

void toggleRelay(int channel) {
    if (channel < 0 || channel >= jumlahPinRelay) return;
    int currentState = digitalRead(pinRelay[channel]);
    
    // Jika sedang menyala (HIGH), matikan (0). Jika mati, nyalakan (255)
    updateRelay(channel, currentState == HIGH ? 0 : 255);
}

// ==============================
// RF HANDLER
// ==============================
void handleRF(uint32_t val) {
    if (val == 0) return;
    
    // JEDA 1.5 DETIK (Mencegah Relay cetak-cetik karena mendengar sinyal ganda)
    if (val == lastRFValue && millis() - lastRFTime < 1500) return;

    lastRFValue = val;
    lastRFTime = millis();

    if (pairState == PAIR_WAIT_RF) {
        if (millis() - pairStartTime > 20000) {
            pairState = PAIR_IDLE;
            digitalWrite(STATUS_LED_PIN, LOW);
            return;
        }

        if (val < 1000) return; 

        prefs.begin("rf_ids", false);
        if (pairingTarget == 99) { 
            prefs.putUInt("idM", val);
            masterID = val;
        } else {
            char k[10];
            sprintf(k, "id%d", pairingTarget);
            prefs.putUInt(k, val);
            savedIDs[pairingTarget] = val;
        }
        prefs.end();

        JsonDocument res;
        res["type"] = "status"; 
        res["from"] = DEVICE_ROLE;
        res["id"] = NODE_ID;
        res["event"] = "pair_ok";
        res["ch"] = pairingTarget;
        sendEncrypted(gatewayMac, res);

        pairState = PAIR_IDLE;
        digitalWrite(STATUS_LED_PIN, LOW);
        return;
    }

    if (val == masterID && masterID != 0) {
        for (int i = 0; i < jumlahPinRelay; i++) toggleRelay(i);
    } else {
        for (int i = 0; i < jumlahPinRelay; i++) {
            if (val == savedIDs[i] && savedIDs[i] != 0) {
                toggleRelay(i);
                break;
            }
        }
    }
}

// ==============================
// ESP-NOW RECEIVE 
// ==============================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    lastReceiveTime = millis();
    
    uint8_t dec[256];
    memset(dec, 0, sizeof(dec));
    if (len % 16 != 0) return;
    for (int i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok) return;

    if (doc["gw"] == true) {
        if (isNodePairing || !channelLocked) {
            channelLocked = true; isNodePairing = false; 
            memcpy(gatewayMac, mac, 6); easyEspNow.addPeer(gatewayMac);
            prefs.begin("net", false); prefs.putBytes("macGW", gatewayMac, 6); prefs.end();
            Serial.println("[RELAY] Gateway Ditemukan! MAC & Channel Disimpan.");
        }
        return;
    }

    // BALAS TIKET ACK 
    if (doc.containsKey("id_ack")) {
        JsonDocument ackDoc; 
        ackDoc["ack"] = doc["id_ack"];
        sendEncrypted(gatewayMac, ackDoc);
    }

    // FILTER PROTOKOL
    String tipe = doc["type"] | "";
    
    if (tipe == "cmd") {
        String targetRole = doc["to"] | "";
        int targetId = doc["id"] | -1;

        if (targetRole != DEVICE_ROLE && targetRole != "all") return;
        if (targetId != 0 && targetId != NODE_ID) return;

        String cmd = doc["cmd"] | "";

        if (cmd == "req") {
            kirimStatus();
        } 
        else if (cmd == "set") {
            updateRelay(doc["p"], doc["v"]);
        } 
        else if (cmd == "multi") {
            int val = doc["v"];
            for (JsonVariant v : doc["ch"].as<JsonArray>()) {
                updateRelay(v.as<int>(), val);
            }
        } 
        else if (cmd == "all") {
            int val = doc["v"];
            for (int i = 0; i < jumlahPinRelay; i++) updateRelay(i, val);
        } 
        else if (cmd == "pair") {
            pairingTarget = doc["p"]; // Diubah dari "ch" menjadi "p"
            pairState = PAIR_WAIT_RF;
            pairStartTime = millis();
            digitalWrite(STATUS_LED_PIN, HIGH);
            Serial.printf("[RF] Siap menerima sinyal remot baru untuk Pin %d...\n", pairingTarget);
        }
        else if (cmd == "rf") {
            uint32_t nilaiRF = doc["val"];
            Serial.printf("[NETWORK RF] Menerima ketukan remot %u dari WiFi!\n", nilaiRF);
            handleRF(nilaiRF); 
        }
        else if (cmd == "unpair") {
            int targetCh = doc["ch"];
            if (targetCh >= 0 && targetCh < jumlahPinRelay) {
                prefs.begin("rf_ids", false);
                char k[10]; sprintf(k, "id%d", targetCh);
                prefs.putUInt(k, 0); 
                prefs.end();
                savedIDs[targetCh] = 0; 
            }
        } 
        else if (cmd == "unpair_all") {
            prefs.begin("rf_ids", false);
            for (int i = 0; i < jumlahPinRelay; i++) {
                char k[10]; sprintf(k, "id%d", i);
                prefs.putUInt(k, 0);
                savedIDs[i] = 0;
            }
            prefs.end();
        } 
        else if (cmd == "unpair_master") {
            prefs.begin("rf_ids", false);
            prefs.putUInt("idM", 0);
            prefs.end();
            masterID = 0;
        }
        else if (cmd == "reset") {
            delay(500);
            ESP.restart();
        }
    }
}

// ==============================
// CHANNEL SCANNING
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

void setup() {
    Serial.begin(115200);
    pinMode(0, INPUT_PULLUP);
    WiFi.mode(WIFI_STA);
    aes128.setKey(aesKey, 16);

    pinMode(STATUS_LED_PIN, OUTPUT);
    
    // SETUP PIN RELAY
    for (int i = 0; i < jumlahPinRelay; i++) {
        pinMode(pinRelay[i], OUTPUT);
        digitalWrite(pinRelay[i], LOW); // Matikan semua relay saat baru menyala
    }

    prefs.begin("rf_ids", true);
    for (int i = 0; i < jumlahPinRelay; i++) {
        char k[10]; sprintf(k, "id%d", i);
        savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();

    xTaskCreatePinnedToCore(RF_Task, "RF", 4096, NULL, 10, NULL, 0);
    Serial.println("[SYSTEM] Penerima Remot Siap Bekerja.");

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

        JsonDocument hello;
        hello["hello"] = true;
        hello["role"] = DEVICE_ROLE;
        hello["node"] = NODE_ID;
        sendEncrypted(gatewayMac, hello);
    } else {
        Serial.println("[SYSTEM] Belum Pairing. Tekan Tombol BOOT (GPIO 0) untuk mencari Gateway.");
    }
}

void loop() {
    if (digitalRead(0) == LOW) {
        uint32_t pressTime = millis();
        while (digitalRead(0) == LOW) {
            if (millis() - pressTime > 5000) {
                Serial.println("[SYSTEM] MENGHAPUS SEMUA MEMORI...");
                prefs.begin("net", false); prefs.clear(); prefs.end();
                prefs.begin("rf_ids", false); prefs.clear(); prefs.end();
                Serial.println("[SYSTEM] Memori Bersih! Merestart...");
                delay(1000);
                ESP.restart();
            }
        }
        if (millis() - pressTime < 5000) {
            startNodePairing(); 
        }
    }

    if (isNodePairing && (millis() > nodePairingTimeout)) {
        isNodePairing = false;
        Serial.println("[SYSTEM] Pairing Timeout. Kembali Mode Offline.");
    }

    static uint32_t lastReport = 0;
    if (statusChanged && channelLocked && (millis() - lastReport > 500)) {
        statusChanged = false;
        lastReport = millis();
        kirimStatus();
    }

    static uint32_t lastHello = 0;
    if (channelLocked && (millis() - lastHello > 10000)) {
        lastHello = millis();
        JsonDocument h;
        h["hello"] = true;
        h["node"] = NODE_ID;
        sendEncrypted(gatewayMac, h);
    }
    vTaskDelay(10);
}