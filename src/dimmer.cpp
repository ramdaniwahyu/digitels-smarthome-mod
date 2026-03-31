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

#define NODE_ID 2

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

// ==============================
// ESP-NOW PEER
// ==============================
struct PeerNode {
    uint8_t mac[6];
};
std::vector<PeerNode> lcdList;

// ==============================
// LAMPU CONTROL
// ==============================
void updateLampu(int channel, int value)
{
    if (channel < 0 || channel >= jumlahPin) {
        Serial.println("[LAMP] Channel invalid");
        return;
    }

    Serial.print("[LAMP] Write channel: ");
    Serial.println(channel);

    ledcWrite(channel, value);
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
        peer.channel = wifiChannel;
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

        for (int i = 0; i < jumlahPin; i++) {
            updateLampu(i, val);
        }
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

// ==============================
// SETUP
// ==============================
void setup() {

    Serial.begin(115200);

    WiFi.mode(WIFI_STA);
    Serial.println(WiFi.macAddress());

    Serial.begin(115200);

    // ==============================
    // INIT ESP-NOW (WAJIB DULU)
    // ==============================
    if (easyEspNow.begin(wifiChannel, WIFI_IF_STA, 1, true)) {
        Serial.println("[NODE] ESP-NOW OK");
    } else {
        Serial.println("[NODE] ESP-NOW GAGAL");
        return;
    }

    // ==============================
    // TAMBAHKAN PEER SETELAH INIT
    // ==============================
    esp_now_peer_info_t peer = {};
    memcpy(peer.peer_addr, gatewayMac, 6);
    peer.channel = wifiChannel;
    peer.encrypt = false;

    if (esp_now_add_peer(&peer) == ESP_OK)
        Serial.println("[NODE] Peer gateway OK");
    else
        Serial.println("[NODE] GAGAL tambah peer");

    // ==============================
    // TEST KIRIM
    // ==============================
    
    aes128.setKey(aesKey, 16);
    kirimHello();

    pinMode(PAIR_BUTTON_PIN, INPUT_PULLUP);
    pinMode(STATUS_LED_PIN, OUTPUT);

    // PWM
    for (int i = 0; i < jumlahPin; i++) {
        ledcSetup(i, 5000, 8);
        ledcAttachPin(pinDimmer[i], i);
    }

    // LOAD RF ID
    prefs.begin("rf_ids", true);
    for (int i = 0; i < jumlahPin; i++) {
        char k[10];
        sprintf(k, "id%d", i);
        savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();

    easyEspNow.onDataReceived(onRecv);
    

    // TASK
    xTaskCreatePinnedToCore(RF_Task, "RF", 4096, NULL, 10, NULL, 0);
    xTaskCreatePinnedToCore(Button_Task, "BTN", 2048, NULL, 1, NULL, 1);
}

// ==============================
// LOOP
// ==============================
void loop() {
    if (millis() - helloTimer > 5000) {
    helloTimer = millis();
    kirimHello();
    }
    vTaskDelay(pdMS_TO_TICKS(1000));

}