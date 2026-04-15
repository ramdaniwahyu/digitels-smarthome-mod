#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_now.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include "EasyNextionLibrary.h"
#include "../include/config.h"

// =====================================================
// KONFIGURASI IDENTITAS LCD
// =====================================================
#define LOKASI_LCD 1
#define NODE_ID 2
#define DEVICE_ROLE "lcd"
#define NODE_PAIR_DURATION 60000

int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;
EasyNex myNex(Serial2);

uint8_t gatewayMac[6] = {0, 0, 0, 0, 0, 0};
bool channelLocked = false;
uint32_t lastReceiveTime = 0;

bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;

// =====================================================
// KAMUS PENERJEMAH (LOKAL -> GLOBAL)
// =====================================================
int getGlobalLampId(String namaLokal) {
    if (LOKASI_LCD == 1) {
        if (namaLokal == "BathCeil") return 9;
        if (namaLokal == "BathWall") return 10;
        if (namaLokal == "BathBlur") return 11;
        if (namaLokal == "BedCeil")  return 12;
        if (namaLokal == "BedTrack") return 13;
        if (namaLokal == "BedWall")  return 14;
        if (namaLokal == "BedHead")  return 15;
    } else if (LOKASI_LCD == 2) {
        if (namaLokal == "BathCeil") return 16;
        if (namaLokal == "BathWall") return 17;
        if (namaLokal == "BathBlur") return 18;
        if (namaLokal == "BedCeil")  return 19;
        if (namaLokal == "BedTrack") return 20;
        if (namaLokal == "BedWall")  return 21;
        if (namaLokal == "BedHead")  return 22;
    }
    return -1;
}

int getGlobalGroupId(String namaLokal) {
    if (LOKASI_LCD == 1) {
        if (namaLokal == "GrpBath") return 3;
        if (namaLokal == "GrpBed")  return 4;
    } else if (LOKASI_LCD == 2) {
        if (namaLokal == "GrpBath") return 5;
        if (namaLokal == "GrpBed")  return 6;
    }
    return -1;
}

// =====================================================
// KAMUS PENERJEMAH (GLOBAL -> LOKAL)
// =====================================================
String getLocalLampName(int idGlobal) {
    if (LOKASI_LCD == 1) {
        if (idGlobal == 9)  return "btBathCeil";
        if (idGlobal == 10) return "btBathWall";
        if (idGlobal == 11) return "btBathBlur";
        if (idGlobal == 12) return "btBedCeil";
        if (idGlobal == 13) return "btBedTrack";
        if (idGlobal == 14) return "btBedWall";
        if (idGlobal == 15) return "btBedHead";
    } else if (LOKASI_LCD == 2) {
        if (idGlobal == 16) return "btBathCeil";
        if (idGlobal == 17) return "btBathWall";
        if (idGlobal == 18) return "btBathBlur";
        if (idGlobal == 19) return "btBedCeil";
        if (idGlobal == 20) return "btBedTrack";
        if (idGlobal == 21) return "btBedWall";
        if (idGlobal == 22) return "btBedHead";
    }
    return "";
}

String getLocalGroupName(int idGlobal) {
    if (LOKASI_LCD == 1) {
        if (idGlobal == 3) return "btGrpBath";
        if (idGlobal == 4) return "btGrpBed";
    } else if (LOKASI_LCD == 2) {
        if (idGlobal == 5) return "btGrpBath";
        if (idGlobal == 6) return "btGrpBed";
    }
    return "";
}

// =====================================================
// FILTER ANTI DUPLIKAT
// =====================================================
#define MSG_HISTORY_SIZE 8
uint16_t msgHistory[MSG_HISTORY_SIZE] = {0};
uint8_t msgHistIndex = 0;

bool isDuplicateMessage(uint16_t id) {
    if (id == 0) return false;
    for (int i = 0; i < MSG_HISTORY_SIZE; i++) {
        if (msgHistory[i] == id) return true;
    }
    msgHistory[msgHistIndex] = id;
    msgHistIndex = (msgHistIndex + 1) % MSG_HISTORY_SIZE;
    return false;
}

// =====================================================
// OUTGOING QUEUE
// =====================================================
struct QueueItem {
    uint8_t mac[6];
    char payload[256];
};
QueueHandle_t sendQueue;

void enqueueEspNow(const uint8_t *mac, const String &msg) {
    QueueItem item;
    memcpy(item.mac, mac, 6);
    strlcpy(item.payload, msg.c_str(), sizeof(item.payload));

    if (xQueueSend(sendQueue, &item, pdMS_TO_TICKS(10)) != pdPASS) {
        Serial.println("[ERR] Antrean LCD penuh!");
    }
}

void processSendQueue(void *pvParameters) {
    QueueItem item;
    for (;;) {
        if (xQueueReceive(sendQueue, &item, portMAX_DELAY)) {
            size_t len = strlen(item.payload) + 1;
            size_t pad = (16 - (len % 16)) % 16;
            size_t total = len + pad;

            if (total <= 256) {
                uint8_t buff[256];
                uint8_t cipher[256];

                memset(buff, 0, sizeof(buff));
                memcpy(buff, item.payload, len);

                for (size_t i = len; i < total; i++) buff[i] = pad;
                for (size_t i = 0; i < total; i += 16) {
                    aes128.encryptBlock(cipher + i, buff + i);
                }

                esp_err_t res = esp_now_send(item.mac, cipher, total);
                if (res != ESP_OK) {
                    Serial.printf("[LCD] esp_now_send gagal, err=%d\n", res);
                }

                vTaskDelay(pdMS_TO_TICKS(25));
            }
        }
    }
}

// =====================================================
// ACK + RETRY LCD -> GATEWAY
// =====================================================
#define MAX_PENDING 12
uint16_t msgCounter = 1;

struct PendingCmd {
    bool used;
    uint16_t id;
    char msg[256];
    uint32_t lastSend;
    uint8_t retry;
};

PendingCmd pending[MAX_PENDING];

void savePending(uint16_t id, const String &msg) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (!pending[i].used) {
            pending[i].used = true;
            pending[i].id = id;
            strlcpy(pending[i].msg, msg.c_str(), sizeof(pending[i].msg));
            pending[i].lastSend = millis();
            pending[i].retry = 0;
            return;
        }
    }
    Serial.println("[LCD] Pending penuh!");
}

void removePending(uint16_t ackId) {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (pending[i].used && pending[i].id == ackId) {
            pending[i].used = false;
            Serial.printf("[LCD] ACK diterima id=%u\n", ackId);
            return;
        }
    }
}

void sendWithAck(JsonDocument &d) {
    uint16_t id = msgCounter++;
    if (msgCounter == 0) msgCounter = 1;

    d["id_ack"] = id;

    String msg;
    serializeJson(d, msg);

    enqueueEspNow(gatewayMac, msg);
    savePending(id, msg);

    Serial.printf("[LCD] Kirim reliable id=%u : %s\n", id, msg.c_str());
}

void processPending() {
    for (int i = 0; i < MAX_PENDING; i++) {
        if (!pending[i].used) continue;

        if (millis() - pending[i].lastSend > 250) {
            if (pending[i].retry >= 3) {
                Serial.printf("[LCD] Gagal ACK id=%u\n", pending[i].id);
                pending[i].used = false;
                continue;
            }

            enqueueEspNow(gatewayMac, String(pending[i].msg));
            pending[i].lastSend = millis();
            pending[i].retry++;
            Serial.printf("[LCD] Retry id=%u (%u)\n", pending[i].id, pending[i].retry);
        }
    }
}

void sendAck(uint16_t ackId) {
    JsonDocument ackDoc;
    ackDoc["ack"] = ackId;

    String ackStr;
    serializeJson(ackDoc, ackStr);

    enqueueEspNow(gatewayMac, ackStr);
}

// =====================================================
// TRIGGER NEXTION -> GATEWAY
// =====================================================
void trigger1() {
    String namaLampu = myNex.readStr("vaName.txt");
    int val = myNex.readNumber("vaVal.val");

    if (namaLampu != "ERROR" && val != 777777) {
        int lampId = getGlobalLampId(namaLampu);

        if (lampId != -1) {
            JsonDocument d;
            d["type"] = "cmd";
            d["from"] = DEVICE_ROLE;
            d["cmd"] = "lamp";
            d["id"] = lampId;
            d["v"] = (val > 0) ? 255 : 0;

            sendWithAck(d);
            Serial.printf("[LCD] Lamp L%d (%s) -> %d\n", lampId, namaLampu.c_str(), d["v"].as<int>());
        }
    }
}

void trigger2() {
    String namaGrup = myNex.readStr("vaName.txt");
    int val = myNex.readNumber("vaVal.val");

    if (namaGrup != "ERROR" && val != 777777) {
        int grupId = getGlobalGroupId(namaGrup);

        if (grupId != -1) {
            JsonDocument d;
            d["type"] = "cmd";
            d["from"] = DEVICE_ROLE;
            d["cmd"] = "grup";
            d["id"] = grupId;
            d["v"] = (val > 0) ? 255 : 0;

            sendWithAck(d);
            Serial.printf("[LCD] Grup G%d (%s) -> %d\n", grupId, namaGrup.c_str(), d["v"].as<int>());
        }
    }
}

void trigger3() {
    int val = myNex.readNumber("vaVal.val");

    if (val != 777777) {
        int sliderId = (LOKASI_LCD == 1) ? 34 : 56;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = DEVICE_ROLE;
        d["cmd"] = "slider_kamar";
        d["id"] = sliderId;
        d["v"] = val;

        sendWithAck(d);
        Serial.printf("[LCD] Slider %d -> %d\n", sliderId, val);
    }
}

// =====================================================
// TERIMA DARI GATEWAY
// =====================================================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    if (len <= 0 || len > 256 || len % 16 != 0) return;

    uint8_t dec[256];
    memset(dec, 0, sizeof(dec));

    for (int i = 0; i < len; i += 16) {
        aes128.decryptBlock(dec + i, data + i);
    }

    int safeLen = min(len, 255);
    dec[safeLen] = '\0';
    lastReceiveTime = millis();

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok) return;

    Serial.println("[LCD-RX] " + String((char*)dec));

    // ACK untuk command yang LCD kirim ke gateway
    if (doc.containsKey("ack")) {
        uint16_t ackId = doc["ack"] | 0;
        removePending(ackId);
        return;
    }

    // Jika gateway kirim message reliable ke LCD, balas ACK
    if (doc.containsKey("id_ack")) {
        uint16_t incomingId = doc["id_ack"] | 0;
        sendAck(incomingId);
        if (isDuplicateMessage(incomingId)) return;
    }

    if (doc["gw"] == true) {
        if (isNodePairing || !channelLocked) {
            channelLocked = true;
            isNodePairing = false;
            memcpy(gatewayMac, mac, 6);

            easyEspNow.addPeer(gatewayMac);

            prefs.begin("net", false);
            prefs.putBytes("macGW", gatewayMac, 6);
            prefs.end();

            Serial.println("[LCD] Gateway ditemukan");
        }
        return;
    }

    String tipe = doc["type"] | "";

    if (tipe == "sync_lamp") {
        int id = doc["id"] | -1;
        int v = doc["v"] | 0;
        String namaLokal = getLocalLampName(id);
        if (namaLokal != "") myNex.writeNum(namaLokal + ".val", v);
    }
    else if (tipe == "sync_grup") {
        int id = doc["id"] | -1;
        int v = doc["v"] | 0;
        String namaLokal = getLocalGroupName(id);
        if (namaLokal != "") myNex.writeNum(namaLokal + ".val", v);
    }
    else if (tipe == "sync_slider") {
        int v = doc["v"] | 0;
        myNex.writeNum("hSlider.val", v);
    }
    else if (tipe == "time") {
        String jam = doc["jam"] | "";
        String tgl = doc["tgl"] | "";
        if (jam != "") myNex.writeStr("tJam.txt", jam);
        if (tgl != "") myNex.writeStr("tTanggal.txt", tgl);
    }
}

// =====================================================
// SCAN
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

// =====================================================
// SETUP & LOOP
// =====================================================
void setup() {
    Serial.begin(115200);
    Serial2.begin(115200, SERIAL_8N1, 16, 17);
    myNex.begin(115200);

    sendQueue = xQueueCreate(40, sizeof(QueueItem));
    xTaskCreatePinnedToCore(processSendQueue, "SendQueueTask", 4096, NULL, 1, NULL, 1);

    pinMode(0, INPUT_PULLUP);
    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    aes128.setKey(aesKey, 16);

    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 0);
    if (prefs.getBytesLength("macGW") == 6) prefs.getBytes("macGW", gatewayMac, 6);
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

        String msgH;
        serializeJson(hello, msgH);
        enqueueEspNow(gatewayMac, msgH);
    }
}

void loop() {
    myNex.NextionListen();

    if (digitalRead(0) == LOW) {
        uint32_t pressTime = millis();
        while (digitalRead(0) == LOW) {
            if (millis() - pressTime > 5000) {
                prefs.begin("net", false);
                prefs.clear();
                prefs.end();
                delay(1000);
                ESP.restart();
            }
        }
        if (millis() - pressTime < 5000) startNodePairing();
    }

    if (isNodePairing && (millis() > nodePairingTimeout)) {
        isNodePairing = false;
    }

    static uint32_t lastHello = 0;
    if (channelLocked && (millis() - lastHello > 15000)) {
        lastHello = millis();

        JsonDocument h;
        h["hello"] = true;
        h["role"] = DEVICE_ROLE;
        h["node"] = NODE_ID;

        String msg;
        serializeJson(h, msg);
        enqueueEspNow(gatewayMac, msg);
    }

    processPending();
    vTaskDelay(pdMS_TO_TICKS(10));
}