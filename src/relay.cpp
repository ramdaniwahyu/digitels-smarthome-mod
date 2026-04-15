#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "../include/config.h"

// =====================================================
// NODE RELAY
// =====================================================
#define NODE_ID 2                  // GANTI SESUAI NODE RELAY INI
static const char* DEVICE_ROLE = "relay";

int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;

uint8_t gatewayMac[6] = {0, 0, 0, 0, 0, 0};

uint32_t savedIDs[10];
uint32_t masterID = 0;
uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;
uint16_t lastProcessedMsgId = 0; // Pengingat ID pesan terakhir

// MEMORI VIRTUAL (Solusi Anti-Flicker & Sinkronasi)
int relayState[10] = {0}; 

enum PairState { PAIR_IDLE, PAIR_WAIT_RF };
PairState pairState = PAIR_IDLE;
int pairingTarget = -1;
uint32_t pairStartTime = 0;

bool channelLocked = false;
uint32_t lastReceiveTime = 0;
bool statusChanged = false;

bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;
#define NODE_PAIR_DURATION 60000

// =====================================================
// HELPER ENKRIPSI
// =====================================================
void sendEncrypted(const uint8_t *mac, JsonDocument &doc) {
    String msg;
    serializeJson(doc, msg);
    size_t len = msg.length() + 1;
    size_t pad = (16 - (len % 16)) % 16;
    size_t total = len + pad;
    if (total > 256) return;

    uint8_t buff[256];
    uint8_t cipher[256];
    memset(buff, 0, sizeof(buff));
    memcpy(buff, msg.c_str(), len);
    for (size_t i = len; i < total; i++) buff[i] = pad;
    for (size_t i = 0; i < total; i += 16) aes128.encryptBlock(cipher + i, buff + i);

    esp_now_send(mac, cipher, total);
}

void sendHello() {
    if (!channelLocked) return;
    JsonDocument hello;
    hello["hello"] = true; hello["role"] = DEVICE_ROLE; hello["node"] = NODE_ID;
    sendEncrypted(gatewayMac, hello);
}

void sendAck(uint16_t ackId) {
    JsonDocument ackDoc; ackDoc["ack"] = ackId;
    sendEncrypted(gatewayMac, ackDoc);
}

void saveGatewayInfo(uint8_t channel, const uint8_t *mac) {
    prefs.begin("net", false); prefs.putUInt("ch", channel); prefs.putBytes("macGW", mac, 6); prefs.end();
}

void loadGatewayInfo(uint8_t &savedCh, bool &hasMac) {
    hasMac = false; savedCh = 0;
    prefs.begin("net", true);
    savedCh = prefs.getUInt("ch", 0);
    if (prefs.getBytesLength("macGW") == 6) { prefs.getBytes("macGW", gatewayMac, 6); hasMac = true; }
    prefs.end();
}

// =====================================================
// RELAY CONTROL (VIRTUAL MEMORY)
// =====================================================
void applyRelayState(int channel, int value) {
    if (channel < 0 || channel >= jumlahPinRelay) return;
    
    // Simpan ke memori internal
    relayState[channel] = value;
    
    // EKSEKUSI FISIK
    // Jika Relay Anda Active Low, ubah menjadi: (value > 0) ? LOW : HIGH
    digitalWrite(pinRelay[channel], (value > 0) ? HIGH : LOW);
    
    statusChanged = true;
}

void toggleRelay(int channel) {
    if (channel < 0 || channel >= jumlahPinRelay) return;
    // Baca dari memori internal, BUKAN dari digitalRead
    applyRelayState(channel, relayState[channel] > 0 ? 0 : 255);
}

void kirimStatus() {
    if (!channelLocked) return;
    JsonDocument doc;
    doc["type"] = "status"; doc["from"] = DEVICE_ROLE; doc["id"] = NODE_ID;
    
    JsonArray arr = doc["ch"].to<JsonArray>();
    for (int i = 0; i < jumlahPinRelay; i++) {
        JsonObject obj = arr.add<JsonObject>();
        obj["p"] = i;
        // Kirim status yang 100% akurat dari memori
        obj["v"] = relayState[i];
    }
    sendEncrypted(gatewayMac, doc);
}

// =====================================================
// RF LOGIC
// =====================================================
void handleRF(uint32_t val) {
    if (val == 0) return;
    
    // PENTING: Jeda 1 detik agar tidak kedap-kedip saat ditekan
    if (val == lastRFValue && millis() - lastRFTime < 1000) return;

    lastRFValue = val; lastRFTime = millis();

    if (pairState == PAIR_WAIT_RF) {
        if (millis() - pairStartTime > 20000) {
            pairState = PAIR_IDLE; digitalWrite(STATUS_LED_PIN, LOW); return;
        }
        if (val < 1000) return;

        prefs.begin("rf_ids", false);
        if (pairingTarget == 99) { prefs.putUInt("idM", val); masterID = val; } 
        else {
            char k[10]; sprintf(k, "id%d", pairingTarget);
            prefs.putUInt(k, val); savedIDs[pairingTarget] = val;
        }
        prefs.end();

        JsonDocument res;
        res["type"] = "status"; res["from"] = DEVICE_ROLE; res["id"] = NODE_ID;
        res["event"] = "pair_ok"; res["ch"] = pairingTarget;
        sendEncrypted(gatewayMac, res);

        pairState = PAIR_IDLE; digitalWrite(STATUS_LED_PIN, LOW); return;
    }

    if (val == masterID && masterID != 0) {
        for (int i = 0; i < jumlahPinRelay; i++) toggleRelay(i);
    } else {
        for (int i = 0; i < jumlahPinRelay; i++) {
            if (savedIDs[i] != 0 && val == savedIDs[i]) {
                toggleRelay(i); break;
            }
        }
    }
}

// =====================================================
// COMMAND HANDLER
// =====================================================
void processCommand(JsonDocument &doc) {
    String targetRole = doc["to"] | ""; int targetId = doc["id"] | -1;
    if (targetRole != DEVICE_ROLE && targetRole != "all") return;
    if (targetId != 0 && targetId != NODE_ID) return;

    String cmd = doc["cmd"] | "";

    if (cmd == "req") { kirimStatus(); }
    else if (cmd == "set") { applyRelayState(doc["p"] | -1, doc["v"] | 0); }
    else if (cmd == "multi") {
        int val = doc["v"] | 0;
        for (JsonVariant v : doc["ch"].as<JsonArray>()) applyRelayState(v.as<int>(), val);
    }
    else if (cmd == "all") {
        int val = doc["v"] | 0;
        for (int i = 0; i < jumlahPinRelay; i++) applyRelayState(i, val);
    }
    else if (cmd == "pair") {
        pairingTarget = doc["p"] | -1;
        if (pairingTarget >= 0 && pairingTarget < jumlahPinRelay) {
            pairState = PAIR_WAIT_RF; pairStartTime = millis();
            digitalWrite(STATUS_LED_PIN, HIGH);
        }
    }
    else if (cmd == "rf") { handleRF(doc["val"] | 0); }
    else if (cmd == "unpair") {
        int targetCh = doc["ch"] | -1;
        if (targetCh >= 0 && targetCh < jumlahPinRelay) {
            prefs.begin("rf_ids", false);
            char k[10]; sprintf(k, "id%d", targetCh); prefs.putUInt(k, 0);
            prefs.end(); savedIDs[targetCh] = 0;
        }
    }
    else if (cmd == "unpair_all") {
        prefs.begin("rf_ids", false);
        for (int i = 0; i < jumlahPinRelay; i++) {
            char k[10]; sprintf(k, "id%d", i); prefs.putUInt(k, 0); savedIDs[i] = 0;
        }
        prefs.end();
    }
    else if (cmd == "unpair_master") {
        prefs.begin("rf_ids", false); prefs.putUInt("idM", 0); prefs.end(); masterID = 0;
    }
    else if (cmd == "factory_reset") {
        prefs.begin("net", false); prefs.clear(); prefs.end();
        prefs.begin("rf_ids", false); prefs.clear(); prefs.end();
        delay(1000); ESP.restart();
    }
    else if (cmd == "reset") { delay(500); ESP.restart(); }
}

// =====================================================
// RECEIVE CALLBACK (Anti-Error Decoder)
// =====================================================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    lastReceiveTime = millis();
    if (len <= 0 || len > 256 || len % 16 != 0) return;

    uint8_t dec[256]; memset(dec, 0, sizeof(dec));
    for (int i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    int safeLen = min(len, 255);
    dec[safeLen] = '\0'; // Terminasi string aman

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok) return;

    // --- FILTER PESAN KEMBAR (DEDUPLIKASI) ---
    if (doc.containsKey("id_ack")) {
        uint16_t incomingId = doc["id_ack"] | 0;
        
        // Kirim ACK ke Gateway agar Gateway berhenti mengirim ulang
        sendAck(incomingId); 
        
        // Jika ID ini sama dengan yang barusan kita kerjakan, HENTIKAN PROSES!
        if (incomingId == lastProcessedMsgId && incomingId != 0) {
            Serial.println("[NET] Paket duplikat diabaikan.");
            return; 
        }
        
        // Jika ID baru, catat di ingatan
        lastProcessedMsgId = incomingId;
    }
    // ----------------------------------------

    if (doc["gw"] == true) {
        if (isNodePairing || !channelLocked) {
            channelLocked = true; isNodePairing = false;
            memcpy(gatewayMac, mac, 6); easyEspNow.addPeer(gatewayMac);
            saveGatewayInfo(WiFi.channel(), gatewayMac);
            sendHello();
        }
        return;
    }

    String tipe = doc["type"] | "";
    if (tipe == "cmd") processCommand(doc);
}

// =====================================================
// TASK & SETUP
// =====================================================
void fastScan() {
    prefs.begin("net", true); uint8_t savedCh = prefs.getUInt("ch", 1); prefs.end();
    uint8_t channels[] = {savedCh, 1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13};

    for (uint8_t c : channels) {
        if (c == 0) continue;
        WiFi.disconnect(); esp_wifi_set_channel(c, WIFI_SECOND_CHAN_NONE); vTaskDelay(10);
        if (easyEspNow.begin(c, WIFI_IF_STA, 1, true)) {
            easyEspNow.onDataReceived(onRecv); channelLocked = false;
            uint32_t start = millis();
            while (millis() - start < 5500) {
                if (channelLocked) {
                    prefs.begin("net", false); prefs.putUInt("ch", c); prefs.end(); return;
                }
                vTaskDelay(10);
            }
        }
    }
}

void startNodePairing() {
    isNodePairing = true; nodePairingTimeout = millis() + NODE_PAIR_DURATION; fastScan();
}

void RF_Task(void *pv) {
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    for (;;) {
        if (rcSwitchReceiver.available()) {
            handleRF(rcSwitchReceiver.receivedValue()); rcSwitchReceiver.resetAvailable();
        }
        vTaskDelay(1);
    }
}

void setup() {
    Serial.begin(115200);
    pinMode(0, INPUT_PULLUP); pinMode(STATUS_LED_PIN, OUTPUT);
    WiFi.mode(WIFI_STA); aes128.setKey(aesKey, 16);

    for (int i = 0; i < jumlahPinRelay; i++) {
        pinMode(pinRelay[i], OUTPUT);
        digitalWrite(pinRelay[i], LOW);
        relayState[i] = 0; // Pastikan memori awal 0
    }

    prefs.begin("rf_ids", true);
    for (int i = 0; i < jumlahPinRelay; i++) {
        char k[10]; sprintf(k, "id%d", i); savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0); prefs.end();

    xTaskCreatePinnedToCore(RF_Task, "RF", 4096, NULL, 10, NULL, 0);

    bool hasMac = false; uint8_t savedCh = 0; loadGatewayInfo(savedCh, hasMac);
    if (savedCh > 0 && hasMac) {
        esp_wifi_set_channel(savedCh, WIFI_SECOND_CHAN_NONE);
        easyEspNow.begin(savedCh, WIFI_IF_STA, 1, true);
        easyEspNow.onDataReceived(onRecv); easyEspNow.addPeer(gatewayMac);
        channelLocked = true; sendHello();
    }
}

void loop() {
    if (digitalRead(0) == LOW) {
        uint32_t pressTime = millis();
        while (digitalRead(0) == LOW) {
            if (millis() - pressTime > 5000) {
                prefs.begin("net", false); prefs.clear(); prefs.end();
                prefs.begin("rf_ids", false); prefs.clear(); prefs.end();
                delay(1000); ESP.restart();
            }
            vTaskDelay(10);
        }
        if (millis() - pressTime < 5000) startNodePairing();
    }

    if (isNodePairing && millis() > nodePairingTimeout) isNodePairing = false;

    static uint32_t lastReport = 0;
    if (statusChanged && channelLocked && millis() - lastReport > 50) {
        statusChanged = false; lastReport = millis(); kirimStatus();
    }

    static uint32_t lastHello = 0;
    if (channelLocked && millis() - lastHello > 10000) {
        lastHello = millis(); sendHello();
    }
    vTaskDelay(10);
}