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

#define NODE_ID 1

int CURRENT_LOG_LEVEL = 2;
uint8_t gatewayMac[6] = GATEWAY_MAC;

AES128 aes128;
uint32_t helloTimer = 0;
Preferences prefs;

uint32_t savedIDs[6];
uint32_t masterID = 0;

uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;

bool isPairingMode = false;
int pairingTarget = -1;
uint32_t pairingTimeout = 0;

// LED non-blocking
uint32_t ledTimer = 0;
bool ledState = false;

//rf pairing mode
enum PairState {
    PAIR_IDLE,
    PAIR_WAIT_RF
};

PairState pairState = PAIR_IDLE;
uint32_t pairStartTime = 0;

bool channelLocked = false;
uint8_t currentChannel = 1;
uint32_t lastReceiveTime = 0;

// ==============================
// ESP-NOW PEER
// ==============================
struct PeerNode {
    uint8_t mac[6];
};
std::vector<PeerNode> lcdList;

uint8_t loadChannel()
{
    prefs.begin("net", true);
    uint8_t ch = prefs.getUInt("ch", 0);
    prefs.end();
    return ch;
}

void saveChannel(uint8_t ch)
{
    prefs.begin("net", false);
    prefs.putUInt("ch", ch);
    prefs.end();
}


void kirimStatus()
{
    JsonDocument doc;
    JsonArray arr = doc.to<JsonArray>();

    for (int i = 0; i < jumlahPin; i++) {

        JsonObject obj = arr.add<JsonObject>();

        obj["p"] = i;

        int val = ledcRead(i);
        if (val > 255) val = 255;

        obj["v"] = val;
    }

    String msg;
    serializeJson(doc, msg);

    size_t len = msg.length() + 1;
    size_t pad = 16 - (len % 16);
    size_t total = len + pad;

    uint8_t buff[128];
    uint8_t cipher[128];

    memcpy(buff, msg.c_str(), len);

    for (size_t i = len; i < total; i++)
        buff[i] = pad;

    for (int i = 0; i < total; i += 16)
        aes128.encryptBlock(cipher + i, buff + i);

    esp_now_send(gatewayMac, cipher, total);
}

// ==============================
// LAMPU CONTROL
// ==============================
void updateLampu(int channel, int value)
{
    if (channel < 0 || channel >= jumlahPin) {
        Serial.println("[LAMP] Channel invalid");
        return;
        kirimStatus();
    }

    
    Serial.print("[LAMP] Write channel: ");
    Serial.println(channel);
    
    ledcWrite(channel, value);
    kirimStatus();
}

void toggleLampu(int channel) {
    if (channel < 0 || channel >= jumlahPin) return;

    int val = ledcRead(channel) > 0 ? 0 : 255;

    Serial.print("[LAMP] Toggle channel ");
    Serial.print(channel);
    Serial.print(" -> ");
    Serial.println(val);

    updateLampu(channel, val);
}

// ==============================
// RF HANDLER
// ==============================
void handleRF(uint32_t val) {

    if (val == lastRFValue && millis() - lastRFTime < RF_DEBOUNCE)
        return;

    lastRFValue = val;
    lastRFTime = millis();

    // Serial.print("[RF] ");
    // Serial.println(val);

    // ==============================
    // PAIRING STATE MACHINE
    // ==============================
    if (pairState == PAIR_WAIT_RF) {

        // timeout
        if (millis() - pairStartTime > 20000) {
            Serial.println("[PAIR] TIMEOUT");

            pairState = PAIR_IDLE;
            digitalWrite(STATUS_LED_PIN, LOW);
            return;
        }

        // filter noise
        if (val < 1000) return;

        Serial.print("[PAIR RF] ");
        Serial.println(val);

        prefs.begin("rf_ids", false);

        char k[10];
        sprintf(k, "id%d", pairingTarget);

        prefs.putUInt(k, val);
        savedIDs[pairingTarget] = val;

        prefs.end();

        // ==============================
        // KIRIM FEEDBACK KE GATEWAY
        // ==============================
        JsonDocument res;
        res["pair"] = "ok";
        res["node"] = NODE_ID;
        res["ch"]   = pairingTarget;
        res["rf"]   = val;

        String msg;
        serializeJson(res, msg);

        easyEspNow.send(gatewayMac, (uint8_t*)msg.c_str(), msg.length()+1);

        Serial.println("[PAIR] SUCCESS");

        pairState = PAIR_IDLE;
        digitalWrite(STATUS_LED_PIN, LOW);

        return;
    }

    if (val == masterID) {
        for (int i = 0; i < jumlahPin; i++)
            toggleLampu(i);
        return;
    }

    for (int i = 0; i < jumlahPin; i++) {
        if (val == savedIDs[i]) {
            toggleLampu(i);
            return;
        }
    }
}

void handleButton() {

    static uint32_t pressStartTime = 0;
    static int clickCount = 0;
    static uint32_t lastClickTime = 0;

    bool isPressed = (digitalRead(PAIR_BUTTON_PIN) == LOW);

    if (isPressed) {

        if (pressStartTime == 0)
            pressStartTime = millis();

        uint32_t duration = millis() - pressStartTime;

        // ===== LED FEEDBACK =====
        if (duration > 10000)
            digitalWrite(STATUS_LED_PIN, (millis()/50)%2);     // cepat
        else if (duration > 7000)
            digitalWrite(STATUS_LED_PIN, (millis()/200)%2);    // sedang
        else if (duration > 5000)
            digitalWrite(STATUS_LED_PIN, HIGH);                // solid
    }
    else if (pressStartTime != 0) {

        uint32_t duration = millis() - pressStartTime;
        pressStartTime = 0;
        digitalWrite(STATUS_LED_PIN, LOW);

        // ===== FACTORY RESET =====
        if (duration >= 10000) {

            Serial.println("!!! FACTORY RESET !!!");

            prefs.begin("rf_ids", false);
            prefs.clear();
            prefs.end();

            delay(1000);
            ESP.restart();
        }

        // ===== CLEAR ALL =====
        else if (duration >= 7000) {

            Serial.println("[RF] CLEAR ALL ID");

            prefs.begin("rf_ids", false);

            for (int i = 0; i < jumlahPin; i++) {
                char key[10];
                sprintf(key, "id%d", i);
                prefs.putUInt(key, 0);
                savedIDs[i] = 0;
            }

            prefs.putUInt("idM", 0);
            masterID = 0;

            prefs.end();
        }

        // ===== PAIR MASTER =====
        else if (duration >= 5000) {

            pairingTarget = jumlahPin; // MASTER
            isPairingMode = true;
            pairingTimeout = millis() + 15000;

            Serial.println("[PAIR] MASTER MODE");
        }

        // ===== CLICK MODE =====
        else if (duration > 50) {

            clickCount++;
            lastClickTime = millis();
        }
    }

    // ===== MULTI CLICK DETECTION =====
    if (clickCount > 0 && millis() - lastClickTime > 500) {

        if (clickCount <= jumlahPin) {

            pairingTarget = clickCount - 1;
            isPairingMode = true;
            pairingTimeout = millis() + 15000;

            Serial.print("[PAIR] CHANNEL MODE: ");
            Serial.println(pairingTarget);
        }

        clickCount = 0;
    }
}


// ==============================
// RF TASK (CORE 0)
// ==============================
void RF_Task(void *pv) {

    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());

    for (;;) {

        if (rcSwitchReceiver.available()) {

            uint32_t val = rcSwitchReceiver.receivedValue();

            Serial.print("[RF] ");
            Serial.println(val);

            handleRF(val);

            rcSwitchReceiver.resetAvailable();
        }

        vTaskDelay(1);
    }
}

void Button_Task(void *pv) {
    for (;;) {
        handleButton();

        if (pairState == PAIR_WAIT_RF) {
            digitalWrite(STATUS_LED_PIN, (millis()/200)%2);
        }

        vTaskDelay(10);
    }
}



// ==============================
// ESP-NOW CALLBACK
// ==============================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *) {

    // REGISTER PEER
    bool found = false;
    for (auto &p : lcdList) {
        if (memcmp(p.mac, mac, 6) == 0) {
            found = true;
            break;
        }
    }

    if (!found) {
        PeerNode node;
        memcpy(node.mac, mac, 6);
        lcdList.push_back(node);

        esp_now_peer_info_t peer = {};
        memcpy(peer.peer_addr, mac, 6);
        peer.channel = ch;
        esp_now_add_peer(&peer);

        Serial.println("[ESP-NOW] Peer added");
    }

    // DECRYPT
    static byte dec[128];
    memset(dec, 0, sizeof(dec));

    for (int i = 0; i < len; i += 16)
        aes128.decryptBlock(dec + i, data + i);

    StaticJsonDocument<256> doc;

    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok)
        return;

    Serial.print("[NODE] RAW JSON: ");
    Serial.println((char*)dec);

    
    if (!doc["target"].isNull()) {
        int target = doc["target"];

        Serial.print("[NODE] Target: ");
        Serial.println(target);

        if (target != NODE_ID) {
            Serial.println("[NODE] Bukan untuk saya");
            return;
        }

        Serial.println("[NODE] Perintah untuk saya");
    }

    if (doc["req"] == 1) {
        kirimStatus();
    }

    if (doc["gw"] == true) {
        channelLocked = true;
        lastReceiveTime = millis();
    }

    // ==============================
    // RESET COMMAND (PRIORITY)
    // ==============================
    if (doc["cmd"] == "reset") {

        // jika ada target, cek dulu
        if (!doc["target"].isNull()) {
            int target = doc["target"];

            if (target != NODE_ID) {
                return;
            }
        }

        Serial.println("[NODE] RESET DITERIMA");

        // ==============================
        // FEEDBACK VISUAL
        // ==============================
        for (int i = 0; i < jumlahPin; i++) {
            ledcWrite(i, 255);
        }

        delay(200);

        for (int i = 0; i < jumlahPin; i++) {
            ledcWrite(i, 0);
        }

        delay(200);

        Serial.println("[NODE] RESTARTING...");

        delay(100);

        ESP.restart();
    }

    // ==============================
    // PAIRING COMMAND (ROBUST)
    // ==============================
    if (doc["cmd"] == "pair_start") {

        int target = doc["target"];
        int ch     = doc["ch"];

        if (target != NODE_ID) return;

        if (pairState != PAIR_IDLE) {
            Serial.println("[PAIR] BUSY");
            return;
        }

        if (ch < 0 || ch >= jumlahPin) {
            Serial.println("[PAIR] INVALID CHANNEL");
            return;
        }

        pairingTarget = ch;
        pairState = PAIR_WAIT_RF;
        pairStartTime = millis();

        Serial.print("[PAIR START] CH: ");
        Serial.println(ch);

        // LED feedback
        digitalWrite(STATUS_LED_PIN, HIGH);
    }

    // ==============================
    // UNPAIR COMMAND
    // ==============================
    if (doc["cmd"] == "unpair") {

        int target = doc["target"];
        int ch     = doc["ch"];

        if (target != NODE_ID) return;

        if (ch < 0 || ch >= jumlahPin) {
            Serial.println("[UNPAIR] INVALID CHANNEL");
            return;
        }

        prefs.begin("rf_ids", false);

        char k[10];
        sprintf(k, "id%d", ch);

        prefs.putUInt(k, 0);
        savedIDs[ch] = 0;

        prefs.end();

        Serial.print("[UNPAIR] CH ");
        Serial.print(ch);
        Serial.println(" CLEARED");

        // FEEDBACK
        JsonDocument res;
        res["unpair"] = "ok";
        res["node"] = NODE_ID;
        res["ch"] = ch;

        String msg;
        serializeJson(res, msg);

        easyEspNow.send(gatewayMac, (uint8_t*)msg.c_str(), msg.length()+1);
    }

    // ==============================
    // UNPAIR ALL CHANNEL
    // ==============================
    if (doc["cmd"] == "unpair_all") {

        int target = doc["target"];
        if (target != NODE_ID) return;

        prefs.begin("rf_ids", false);

        for (int i = 0; i < jumlahPin; i++) {
            char k[10];
            sprintf(k, "id%d", i);

            prefs.putUInt(k, 0);
            savedIDs[i] = 0;
        }

        prefs.end();

        Serial.println("[UNPAIR] ALL CHANNEL CLEARED");

        JsonDocument res;
        res["unpair"] = "all";
        res["node"] = NODE_ID;

        String msg;
        serializeJson(res, msg);

        easyEspNow.send(gatewayMac, (uint8_t*)msg.c_str(), msg.length()+1);
    }

    // ==============================
    // UNPAIR MASTER
    // ==============================
    if (doc["cmd"] == "unpair_master") {

        int target = doc["target"];
        if (target != NODE_ID) return;

        prefs.begin("rf_ids", false);

        prefs.putUInt("idM", 0);
        masterID = 0;

        prefs.end();

        Serial.println("[UNPAIR] MASTER CLEARED");

        JsonDocument res;
        res["unpair"] = "master";
        res["node"] = NODE_ID;

        String msg;
        serializeJson(res, msg);

        easyEspNow.send(gatewayMac, (uint8_t*)msg.c_str(), msg.length()+1);
    }

    

    // COMMAND

    if (doc["cmd"] == "reset") {
        ESP.restart();
    }

    // MULTI CHANEL CONTROL

    if (!doc["ch"].isNull() && !doc["v"].isNull()) {

        JsonArray arr = doc["ch"];
        int value = doc["v"];

        Serial.println("[NODE] MULTI CHANNEL");

        for (int ch : arr) {

            Serial.print("[NODE] Channel: ");
            Serial.println(ch);

            updateLampu(ch, value);
        }
    }

    // SET PIN
    if (!doc["p"].isNull() && !doc["v"].isNull()) {
        int channel = doc["p"];
        int value   = doc["v"];

        Serial.print("[NODE] SET channel: ");
        Serial.print(channel);
        Serial.print(" value: ");
        Serial.println(value);

        updateLampu(channel, value);
    }

    // ALL CONTROL
    if (!doc["all"].isNull()) {

        int val = doc["all"];

        Serial.print("[NODE] ALL value: ");
        Serial.println(val);

        // 🔥 update semua dulu
        for (int i = 0; i < jumlahPin; i++) {
            ledcWrite(i, val);
        }

        // 🔥 kirim sekali
        kirimStatus();
    }
}

void kirimHello()
{
    StaticJsonDocument<64> doc;
    doc["hello"] = true;

    String msg;
    serializeJson(doc, msg);

    size_t len = msg.length() + 1;
    size_t pad = 16 - (len % 16);
    size_t total = len + pad;

    uint8_t buff[128];
    uint8_t cipher[128];

    memset(buff, 0, sizeof(buff));
    memcpy(buff, msg.c_str(), len);

    for (size_t i = len; i < total; i++)
        buff[i] = pad;

    for (int i = 0; i < total; i += 16)
        aes128.encryptBlock(cipher + i, buff + i);

    // esp_now_send(gatewayMac, cipher, total);

    esp_err_t result = esp_now_send(gatewayMac, cipher, total);

    if (result == ESP_OK)
        Serial.println("[NODE] Hello terkirim");
    else
        Serial.println("[NODE] GAGAL kirim");
}

void scanChannel()
{
    Serial.println("[SCAN] Start channel scan");

    for (int ch = 1; ch <= 13; ch++) {

        Serial.print("[SCAN] Try channel ");
        Serial.println(ch);

        WiFi.disconnect();
        esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);

        delay(200);

        if (easyEspNow.begin(ch, WIFI_IF_STA, 1, true)) {

            easyEspNow.onDataReceived(onRecv);

            uint32_t start = millis();

            while (millis() - start < 500) {
                // tunggu beacon
                if (channelLocked) {
                    Serial.print("[SCAN] LOCKED CHANNEL: ");
                    Serial.println(ch);
                    return;
                }
                delay(10);
            }
        }
    }

    Serial.println("[SCAN] FAILED");
}

bool setChannel(uint8_t ch)
{
    WiFi.disconnect();

    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);

    delay(100);

    if (easyEspNow.begin(ch, WIFI_IF_STA, 1, true)) {
        easyEspNow.onDataReceived(onRecv);
        return true;
    }

    return false;
}

bool tryConnectChannel(uint8_t ch, int timeoutMs = 400)
{
    Serial.print("[FAST] Try CH ");
    Serial.println(ch);

    channelLocked = false;

    if (!setChannel(ch)) return false;

    uint32_t start = millis();

    while (millis() - start < timeoutMs) {
        if (channelLocked) {
            currentChannel = ch;
            saveChannel(ch);
            Serial.println("[FAST] LOCKED");
            return true;
        }
        delay(10);
    }

    return false;
}

void fastScan()
{
    Serial.println("[SCAN] FAST MODE");

    // 1. coba channel terakhir
    uint8_t saved = loadChannel();

    if (saved > 0 && tryConnectChannel(saved)) return;

    // 2. fallback list
    for (int i = 0; i < FALLBACK_COUNT; i++) {
        if (tryConnectChannel(fallbackChannels[i])) return;
    }

    // 3. full scan
    Serial.println("[SCAN] FULL SCAN");

    for (int ch = 1; ch <= MAX_CHANNEL; ch++) {
        if (tryConnectChannel(ch, 300)) return;
    }

    Serial.println("[SCAN] FAILED → RESTART");
}

// ==============================
// SETUP
// ==============================
void setup() {

    Serial.begin(115200);

    WiFi.mode(WIFI_STA);

    // ==============================
    // AES
    // ==============================
    aes128.setKey(aesKey, 16);

    // ==============================
    // PIN INIT
    // ==============================
    pinMode(PAIR_BUTTON_PIN, INPUT_PULLUP);
    pinMode(STATUS_LED_PIN, OUTPUT);

    // ==============================
    // PWM INIT
    // ==============================
    for (int i = 0; i < jumlahPin; i++) {
        ledcSetup(i, 5000, 8);
        ledcAttachPin(pinDimmer[i], i);
    }

    // ==============================
    // LOAD RF ID
    // ==============================
    prefs.begin("rf_ids", true);
    for (int i = 0; i < jumlahPin; i++) {
        char k[10];
        sprintf(k, "id%d", i);
        savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();

    // ==============================
    // ADD PEER
    // ==============================
    esp_now_peer_info_t peer = {};
    memcpy(peer.peer_addr, gatewayMac, 6);
    peer.channel = currentChannel;
    peer.encrypt = false;

    if (esp_now_add_peer(&peer) == ESP_OK)
        Serial.println("[NODE] Peer gateway OK");
    else
        Serial.println("[NODE] GAGAL tambah peer");

    // ==============================
    // 🔥 FAST SCAN CHANNEL (INI YANG BARU)
    // ==============================
    fastScan();

    if (!channelLocked) {
        Serial.println("[NODE] Gagal menemukan gateway");
        ESP.restart();
    }

    // ==============================
    // CALLBACK
    // ==============================
    easyEspNow.onDataReceived(onRecv);

    // ==============================
    // TASK
    // ==============================
    xTaskCreatePinnedToCore(RF_Task, "RF", 4096, NULL, 10, NULL, 0);
    xTaskCreatePinnedToCore(Button_Task, "BTN", 2048, NULL, 1, NULL, 1);

    // ==============================
    // HELLO
    // ==============================
    kirimHello();
}

// ==============================
// LOOP
// ==============================
void loop() {

    if (millis() - lastReceiveTime > 10000) {

        Serial.println("[NET] LOST → RECONNECT");

        fastScan();
    }
    
    if (millis() - helloTimer > 5000) {
    helloTimer = millis();
    kirimHello();
    }
    vTaskDelay(pdMS_TO_TICKS(1000));
    
}