
#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_now.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "../include/config.h"

// =====================================================
// NODE DIMMER V1 FAILOVER
// - RF lokal hanya aktif saat gateway dianggap mati
// - Pair / Unpair RF lama tetap dipertahankan
// =====================================================
#define NODE_ID 1
static const char* DEVICE_ROLE = "dimmer";

int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;

uint8_t gatewayMac[6] = {0,0,0,0,0,0};

uint32_t savedIDs[10];
uint32_t masterID = 0;
uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;
uint16_t lastProcessedMsgId = 0;

int dimmerState[10] = {0};

enum PairState { PAIR_IDLE, PAIR_WAIT_RF };
PairState pairState = PAIR_IDLE;
int pairingTarget = -1;
uint32_t pairStartTime = 0;

bool channelLocked = false;
bool statusChanged = false;
bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;

#define NODE_PAIR_DURATION 60000UL
#define GW_HEARTBEAT_MS 2000UL
#define GW_SUSPECT_MS   4500UL
#define GW_DEAD_MS      8000UL

enum GwLinkState : uint8_t { GW_UP = 1, GW_SUSPECT = 2, GW_DOWN = 3 };
GwLinkState gwState = GW_DOWN;
uint32_t lastGwSeenMs = 0;
uint8_t gwRecoverHits = 0;
bool dirtySinceGwDown = false;
bool needsResyncAfterGwRecovery = false;

uint8_t recoveryRetryCount = 0;
uint32_t lastRecoverySendMs = 0;
static const uint8_t RECOVERY_MAX_RETRY = 3;
static const uint32_t RECOVERY_RETRY_MS = 400;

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

    esp_err_t res = esp_now_send(mac, cipher, total);
    if (res != ESP_OK) {
        Serial.printf("[DIMMER] esp_now_send gagal, err=%d\n", res);
    }
}

void sendHello() {
    if (!channelLocked) return;
    JsonDocument hello;
    hello["hello"] = true;
    hello["role"] = DEVICE_ROLE;
    hello["node"] = NODE_ID;
    sendEncrypted(gatewayMac, hello);
}

void sendAck(uint16_t ackId) {
    JsonDocument ackDoc;
    ackDoc["ack"] = ackId;
    sendEncrypted(gatewayMac, ackDoc);
}

void saveGatewayInfo(uint8_t channel, const uint8_t *mac) {
    prefs.begin("net", false);
    prefs.putUInt("ch", channel);
    prefs.putBytes("macGW", mac, 6);
    prefs.end();
}

void loadGatewayInfo(uint8_t &savedCh, bool &hasMac) {
    hasMac = false;
    savedCh = 0;
    prefs.begin("net", true);
    savedCh = prefs.getUInt("ch", 0);
    if (prefs.getBytesLength("macGW") == 6) {
        prefs.getBytes("macGW", gatewayMac, 6);
        hasMac = true;
    }
    prefs.end();
}

bool isGatewayMacKnown() {
    for (int i = 0; i < 6; i++) {
        if (gatewayMac[i] != 0) return true;
    }
    return false;
}

bool isPacketFromGateway(const uint8_t *mac) {
    if (!isGatewayMacKnown()) return false;
    return memcmp(mac, gatewayMac, 6) == 0;
}

// =====================================================
// GATEWAY LINK STATE
// =====================================================
void noteGwSeen() {
    lastGwSeenMs = millis();

    switch (gwState) {
        case GW_DOWN:
            gwState = GW_SUSPECT;
            gwRecoverHits = 1;
            break;

        case GW_SUSPECT:
            gwRecoverHits++;
            if (gwRecoverHits >= 2) {
                gwState = GW_UP;
                gwRecoverHits = 0;

                if (dirtySinceGwDown) {
                    needsResyncAfterGwRecovery = true;
                    recoveryRetryCount = 0;
                    lastRecoverySendMs = 0;
                }
            }
            break;

        case GW_UP:
        default:
            gwRecoverHits = 0;
            gwState = GW_UP;
            break;
    }
}

void updateGwLinkState() {
    uint32_t age = millis() - lastGwSeenMs;

    if (age > GW_DEAD_MS) {
        if (gwState != GW_DOWN) {
            Serial.println("[DIMMER] Gateway dianggap DOWN");
        }
        gwState = GW_DOWN;
        gwRecoverHits = 0;
        return;
    }

    if (age > GW_SUSPECT_MS) {
        if (gwState == GW_UP) {
            Serial.println("[DIMMER] Gateway masuk SUSPECT");
        }
        if (gwState != GW_DOWN) {
            gwState = GW_SUSPECT;
        }
        return;
    }

    // Jika umur packet masih segar, jangan paksa state di sini.
    // Kenaikan state ditangani oleh noteGwSeen().
}

// =====================================================
// DIMMER CONTROL
// =====================================================
void updateLampu(int channel, int value) {
    if (channel < 0 || channel >= jumlahPin) return;
    if (value < 0) value = 0;
    if (value > 255) value = 255;

    dimmerState[channel] = value;
    ledcWrite(channel, value);
    statusChanged = true;
}

void toggleLampu(int channel) {
    if (channel < 0 || channel >= jumlahPin) return;
    updateLampu(channel, dimmerState[channel] > 10 ? 0 : 255);
}

void kirimStatus() {
    if (!channelLocked) return;
    JsonDocument doc;
    doc["type"] = "status";
    doc["from"] = DEVICE_ROLE;
    doc["id"] = NODE_ID;

    JsonArray arr = doc["ch"].to<JsonArray>();
    for (int i = 0; i < jumlahPin; i++) {
        JsonObject obj = arr.add<JsonObject>();
        obj["p"] = i;
        obj["v"] = dimmerState[i];
    }
    sendEncrypted(gatewayMac, doc);
}

void kirimStatusRecovery() {
    if (!channelLocked) return;
    JsonDocument doc;
    doc["type"] = "status";
    doc["from"] = DEVICE_ROLE;
    doc["id"] = NODE_ID;
    doc["kind"] = "full";
    doc["rejoin"] = 1;

    JsonArray arr = doc["ch"].to<JsonArray>();
    for (int i = 0; i < jumlahPin; i++) {
        JsonObject obj = arr.add<JsonObject>();
        obj["p"] = i;
        obj["v"] = dimmerState[i];
    }
    sendEncrypted(gatewayMac, doc);
}

// =====================================================
// RF LOGIC - failover lokal hanya saat GW_DOWN
// =====================================================
void handleRF(uint32_t val) {
    if (val == 0) return;

    if (val == lastRFValue && millis() - lastRFTime < 1000) return;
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
        res["code"] = val;   // kirim kode RF yang baru dipair
        sendEncrypted(gatewayMac, res);

        pairState = PAIR_IDLE;
        digitalWrite(STATUS_LED_PIN, LOW);
        return;
    }

    updateGwLinkState();
    if (gwState != GW_DOWN) {
        return;
    }

    if (val == masterID && masterID != 0) {
        for (int i = 0; i < jumlahPin; i++) toggleLampu(i);
        dirtySinceGwDown = true;
    } else {
        for (int i = 0; i < jumlahPin; i++) {
            if (savedIDs[i] != 0 && val == savedIDs[i]) {
                toggleLampu(i);
                dirtySinceGwDown = true;
                break;
            }
        }
    }
}

// =====================================================
// COMMAND HANDLER
// =====================================================
void processCommand(JsonDocument &doc) {
    String targetRole = doc["to"] | "";
    int targetId = doc["id"] | -1;
    if (targetRole != DEVICE_ROLE && targetRole != "all") return;
    if (targetId != 0 && targetId != NODE_ID) return;

    String cmd = doc["cmd"] | "";

    if (cmd == "req") {
        kirimStatus();
    } else if (cmd == "set") {
        updateLampu(doc["p"] | -1, (doc["v"] | (doc["x"] | 0)));
    } else if (cmd == "multi") {
        int val = (doc["v"] | (doc["x"] | 0));
        for (JsonVariant v : doc["ch"].as<JsonArray>()) updateLampu(v.as<int>(), val);
    } else if (cmd == "all") {
        int val = (doc["v"] | (doc["x"] | 0));
        for (int i = 0; i < jumlahPin; i++) updateLampu(i, val);
    } else if (cmd == "pair") {
        pairingTarget = doc["p"] | -1;
        if (pairingTarget >= 0 && pairingTarget < jumlahPin) {
            pairState = PAIR_WAIT_RF;
            pairStartTime = millis();
            digitalWrite(STATUS_LED_PIN, HIGH);
        }
    } else if (cmd == "unpair") {
        int targetCh = doc["ch"] | -1;
        if (targetCh >= 0 && targetCh < jumlahPin) {
            prefs.begin("rf_ids", false);
            char k[10];
            sprintf(k, "id%d", targetCh);
            prefs.putUInt(k, 0);
            prefs.end();
            savedIDs[targetCh] = 0;
        }
    } else if (cmd == "unpair_all") {
        prefs.begin("rf_ids", false);
        for (int i = 0; i < jumlahPin; i++) {
            char k[10];
            sprintf(k, "id%d", i);
            prefs.putUInt(k, 0);
            savedIDs[i] = 0;
        }
        prefs.end();
    } else if (cmd == "unpair_master") {
        prefs.begin("rf_ids", false);
        prefs.putUInt("idM", 0);
        prefs.end();
        masterID = 0;
    } else if (cmd == "factory_reset") {
        prefs.begin("net", false); prefs.clear(); prefs.end();
        prefs.begin("rf_ids", false); prefs.clear(); prefs.end();
        vTaskDelay(pdMS_TO_TICKS(1000));
        ESP.restart();
    } else if (cmd == "reset") {
        vTaskDelay(pdMS_TO_TICKS(500));
        ESP.restart();
    }
}

// =====================================================
// RECEIVE CALLBACK
// =====================================================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    if (len <= 0 || len > 256 || len % 16 != 0) return;

    uint8_t dec[256];
    memset(dec, 0, sizeof(dec));
    for (int i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    int safeLen = min(len, 255);
    dec[safeLen] = '\0';

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok) return;

    if (doc["gw"] == true) {
        if (isNodePairing || !channelLocked) {
            channelLocked = true;
            isNodePairing = false;
            memcpy(gatewayMac, mac, 6);
            easyEspNow.addPeer(gatewayMac);
            saveGatewayInfo(WiFi.channel(), gatewayMac);
            sendHello();

            lastGwSeenMs = millis();
            gwState = GW_SUSPECT;
            gwRecoverHits = 1;
            Serial.println("[DIMMER] Beacon gateway diterima, link dikunci.");
        } else if (isPacketFromGateway(mac)) {
            noteGwSeen();
        }
        return;
    }

    if (channelLocked && !isPacketFromGateway(mac)) return;

    noteGwSeen();

    if (doc.containsKey("id_ack")) {
        uint16_t incomingId = doc["id_ack"] | 0;
        sendAck(incomingId);
        if (incomingId == lastProcessedMsgId && incomingId != 0) return;
        lastProcessedMsgId = incomingId;
    }

    String tipe = doc["type"] | "";
    if (tipe == "cmd") processCommand(doc);
}

// =====================================================
// TASK & SETUP
// =====================================================
void fastScan() {
    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 1);
    prefs.end();

    uint8_t channels[] = {savedCh, 1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13};

    for (uint8_t c : channels) {
        if (c == 0) continue;
        WiFi.disconnect();
        esp_wifi_set_channel(c, WIFI_SECOND_CHAN_NONE);
        vTaskDelay(pdMS_TO_TICKS(10));

        if (easyEspNow.begin(c, WIFI_IF_STA, 1, true)) {
            easyEspNow.onDataReceived(onRecv);
            channelLocked = false;

            uint32_t start = millis();
            while (millis() - start < 5500) {
                if (channelLocked) {
                    prefs.begin("net", false);
                    prefs.putUInt("ch", c);
                    prefs.end();
                    return;
                }
                vTaskDelay(pdMS_TO_TICKS(10));
            }
        }
    }
}

void startNodePairing() {
    isNodePairing = true;
    nodePairingTimeout = millis() + NODE_PAIR_DURATION;
    fastScan();
}

void RF_Task(void *pv) {
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    for (;;) {
        if (rcSwitchReceiver.available()) {
            handleRF(rcSwitchReceiver.receivedValue());
            rcSwitchReceiver.resetAvailable();
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}

void setup() {
    Serial.begin(115200);
    pinMode(0, INPUT_PULLUP);
    pinMode(STATUS_LED_PIN, OUTPUT);

    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    aes128.setKey(aesKey, 16);

    for (int i = 0; i < jumlahPin; i++) {
        ledcSetup(i, 5000, 8);
        ledcAttachPin(pinDimmer[i], i);
        ledcWrite(i, 0);
        dimmerState[i] = 0;
    }

    prefs.begin("rf_ids", true);
    for (int i = 0; i < jumlahPin; i++) {
        char k[10];
        sprintf(k, "id%d", i);
        savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();

    xTaskCreatePinnedToCore(RF_Task, "RF", 4096, NULL, 10, NULL, 0);

    bool hasMac = false;
    uint8_t savedCh = 0;
    loadGatewayInfo(savedCh, hasMac);
    if (savedCh > 0 && hasMac) {
        esp_wifi_set_channel(savedCh, WIFI_SECOND_CHAN_NONE);
        easyEspNow.begin(savedCh, WIFI_IF_STA, 1, true);
        easyEspNow.onDataReceived(onRecv);
        easyEspNow.addPeer(gatewayMac);
        channelLocked = true;
        sendHello();
        lastGwSeenMs = millis();
        gwState = GW_SUSPECT;
        gwRecoverHits = 1;

        Serial.println("[DIMMER] Gateway tersimpan ditemukan, masuk mode SUSPECT.");
    }
}

void loop() {
    if (digitalRead(0) == LOW) {
        uint32_t pressTime = millis();
        while (digitalRead(0) == LOW) {
            if (millis() - pressTime > 5000) {
                prefs.begin("net", false); prefs.clear(); prefs.end();
                prefs.begin("rf_ids", false); prefs.clear(); prefs.end();
                delay(1000);
                ESP.restart();
            }
            vTaskDelay(pdMS_TO_TICKS(10));
        }
        if (millis() - pressTime < 5000) startNodePairing();
    }

    if (isNodePairing && millis() > nodePairingTimeout) isNodePairing = false;

    updateGwLinkState();

    static uint32_t lastReport = 0;
    if (statusChanged && channelLocked && gwState == GW_UP && millis() - lastReport > 50) {
        statusChanged = false;
        lastReport = millis();
        kirimStatus();
    }

    if (needsResyncAfterGwRecovery && channelLocked && gwState == GW_UP) {
    if (recoveryRetryCount < RECOVERY_MAX_RETRY &&
        millis() - lastRecoverySendMs >= RECOVERY_RETRY_MS) {

        kirimStatusRecovery();
        lastRecoverySendMs = millis();
        recoveryRetryCount++;

        Serial.printf("[DIMMER] Recovery sync terkirim (%u/%u)\n",
                      recoveryRetryCount, RECOVERY_MAX_RETRY);
    }

    if (recoveryRetryCount >= RECOVERY_MAX_RETRY) {
            dirtySinceGwDown = false;
            needsResyncAfterGwRecovery = false;
            statusChanged = false;
            recoveryRetryCount = 0;
            lastRecoverySendMs = 0;

            Serial.println("[DIMMER] Recovery sync selesai.");
        }
    }

    static uint32_t lastHello = 0;
    if (channelLocked && millis() - lastHello > 15000) {
        lastHello = millis();
        sendHello();
    }

    vTaskDelay(pdMS_TO_TICKS(10));
}
