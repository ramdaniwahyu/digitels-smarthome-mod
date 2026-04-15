#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_now.h>
#include <EasyEspNow.h>
#include <AsyncMqttClient.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <SerialCommands.h>
#include <Preferences.h>
#include <time.h>
#include <TaskScheduler.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include "../include/config.h"
#include "EasyNextionLibrary.h"

// =====================================================
// KONFIG GLOBAL
// =====================================================
#define INBOX_SIZE 20
#define MQTT_INBOX_SIZE 10
#define MAX_PENDING 20
#define MQTT_QUEUE_SIZE 50
#define PAIRING_DURATION 60000
#define MONITOR_DURATION 300000
#define MAX_LAMPS 23
#define MAX_PINS 6
#define MAX_GROUPS 7

int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;
uint8_t broadcastMac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

EasyNex myNex(Serial2);
AsyncMqttClient mqttClient;

static char decrypted_buffer[256];
uint16_t msgCounter = 1;

bool isPairingMode = false;
uint32_t pairingEndTime = 0;

bool isMonitoring = false;
uint32_t monitorTimeout = 0;

const char* ntpServer = "pool.ntp.org";
const long gmtOffset_sec = 28800;
const int daylightOffset_sec = 0;
int currentWifiChannel = ch;

String logLayar[4] = {"", "", "", "Sistem Siap..."};

// =====================================================
// SHADOW STATE
// =====================================================
int uiLampuState[MAX_LAMPS] = {
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1
};
int uiGrupState[MAX_GROUPS] = {-1, -1, -1, -1, -1, -1, -1};
int uiSliderState = -1;

// =====================================================
// OPTIMISTIC UI & ANTI-BOUNCE
// =====================================================
uint32_t lastUiInteraction[MAX_LAMPS] = {0};
uint32_t lastUiPress[MAX_LAMPS] = {0};
uint32_t lastGroupInteraction = 0;

// =====================================================
// OUTGOING QUEUE
// =====================================================
struct QueueItem {
    uint8_t mac[6];
    char payload[256];
};
QueueHandle_t sendQueue;

// =====================================================
// INBOX ESP-NOW
// =====================================================
struct RawMsg {
    uint8_t mac[6];
    uint8_t data[256];
    int len;
};
RawMsg inbox[INBOX_SIZE];
volatile int inboxHead = 0, inboxTail = 0;

String mqttInbox[MQTT_INBOX_SIZE];
volatile int mqttInboxHead = 0, mqttInboxTail = 0;

// =====================================================
// NODE REGISTRY & PENDING ACK
// =====================================================
struct NodeEntry {
    uint8_t mac[6];
    char role[10];
    int nodeId;
    bool active;
    uint32_t lastSeen;
};
NodeEntry nodes[MAX_NODE];
int nodeCount = 0;

struct PendingCmd {
    uint16_t id;
    uint8_t mac[6];
    char msg[256];
    uint32_t lastSend;
    uint8_t retry;
};
PendingCmd pending[MAX_PENDING];
int pendingCount = 0;

// =====================================================
// MQTT QUEUE
// =====================================================
struct MqttItem {
    String topic;
    String payload;
};
MqttItem mqttQueue[MQTT_QUEUE_SIZE];
volatile int mqttHead = 0, mqttTail = 0;

// =====================================================
// SERIAL COMMANDS
// =====================================================
char serial_buffer[256];
SerialCommands serial_commands_pc(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");

// =====================================================
// MASTER BOOK / ROUTING TABLE
// =====================================================
const char* namaTombolNextion[MAX_LAMPS] = {
    "LIVING.btLivTrack", "LIVING.btLivCeil", "LIVING.btLivWall", "LIVING.btLivDine",
    "KITCHEN.btKitPend", "KITCHEN.btKitCeil", "KITCHEN.btKitWall",
    "BALCONY.btBalCeil", "BALCONY.btBalStor",
    "MBATH.btMBathCeil", "MBATH.btMBathWall", "MBATH.btMBathBlur",
    "MBED.btMBedCeil", "MBED.btMBedTrack", "MBED.btMBedWall", "MBED.btMBedHead",
    "GBATH.btGBathCeil", "GBATH.btGBathWall", "GBATH.btGBathBlur",
    "GBED.btGBedCeil", "GBED.btGBedTrack", "GBED.btGBedWall", "GBED.btGBedHead"
};

const char* namaTombolGrup[MAX_GROUPS] = {
    "GROUP.btGrpLiving", "GROUP.btGrpKitchen", "GROUP.btGrpBalkon",
    "GROUP.btGrpMBath", "GROUP.btGrpMBed", "GROUP.btGrpGBath", "GROUP.btGrpGBed"
};

const char* namaLampuDefault[MAX_LAMPS] = {
    "Living Track", "Living Ceiling", "Living Wall", "Living Dining",
    "Kitchen Pendant", "Kitchen Ceiling", "Kitchen Wall",
    "Balcony Ceiling", "Balcony Storage",
    "Master Bath Ceiling", "Master Bath Wall", "Master Bath Mirror",
    "Master Bed Ceiling", "Master Bed Track", "Master Bed Wall", "Master Bed Head",
    "Guest Bath Ceiling", "Guest Bath Wall", "Guest Bath Mirror",
    "Guest Bed Ceiling", "Guest Bed Track", "Guest Bed Wall", "Guest Bed Head"
};

struct LampRoute {
    bool assigned;
    char role[10];
    int nodeId;
    int pin;
    int groupId;
    int lastState;
};
LampRoute routingTable[MAX_LAMPS];

// =====================================================
// TASK SCHEDULER
// =====================================================
Scheduler runner;
void tCb_wifiCheck();
void tCb_timeSync();
void tCb_beacon();
void tCb_heartbeat();
void tCb_processAck();
void tCb_mqttQueue();
void tCb_processInbox();
void tCb_processMqttInbox();
void tCb_mqttReconnect();
void tCb_updateLayarNextion();

Task tWifiCheck(5000, TASK_FOREVER, &tCb_wifiCheck, &runner, true);
Task tTimeSync(10000, TASK_FOREVER, &tCb_timeSync, &runner, true);
Task tBeacon(3000, TASK_FOREVER, &tCb_beacon, &runner, true);
Task tHeartbeat(30000, TASK_FOREVER, &tCb_heartbeat, &runner, true);
Task tProcessAck(20, TASK_FOREVER, &tCb_processAck, &runner, true);
Task tMqttQueue(50, TASK_FOREVER, &tCb_mqttQueue, &runner, true);
Task tProcessInbox(10, TASK_FOREVER, &tCb_processInbox, &runner, true);
Task tProcessMqttInbox(30, TASK_FOREVER, &tCb_processMqttInbox, &runner, true);
Task tMqttReconnect(5000, TASK_FOREVER, &tCb_mqttReconnect, &runner, false);
Task tUpdateLayar(50, TASK_FOREVER, &tCb_updateLayarNextion, &runner, true);

// =====================================================
// HELPER DASAR
// =====================================================
bool roleEquals(const char* a, const char* b) {
    if (!a || !b) return false;
    return strcmp(a, b) == 0;
}
bool isActuatorRole(const char* role) { return roleEquals(role, "relay") || roleEquals(role, "dimmer"); }
bool isDisplayRole(const char* role) { return roleEquals(role, "lcd"); }

void tambahPeerESPNow(const uint8_t *mac) {
    if (esp_now_is_peer_exist(mac)) esp_now_del_peer(mac);
    esp_now_peer_info_t peerInfo = {};
    memcpy(peerInfo.peer_addr, mac, 6);
    peerInfo.channel = currentWifiChannel;
    peerInfo.encrypt = false;
    peerInfo.ifidx = WIFI_IF_STA;
    esp_now_add_peer(&peerInfo);
}

void tulisLog(String pesan) {
    Serial.println(pesan);
    logLayar[0] = logLayar[1];
    logLayar[1] = logLayar[2];
    logLayar[2] = logLayar[3];
    logLayar[3] = pesan;
    myNex.writeStr("tLog.txt", logLayar[0] + "\r\n" + logLayar[1] + "\r\n" + logLayar[2] + "\r\n" + logLayar[3]);
}

void startPairingMode() {
    isPairingMode = true;
    pairingEndTime = millis() + PAIRING_DURATION;
    tulisLog("[SYS] PAIRING AKTIF");
}

void connectWiFi() {
    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
}

void onMqttConnect(bool sessionPresent) {
    Serial.println("[MQTT] Terhubung!");
    tMqttReconnect.disable();
    String subTopic = String(MQTT_BASE_TOPIC) + "/" + MQTT_CMD_TOPIC + "/#";
    mqttClient.subscribe(subTopic.c_str(), 0);
}

void onMqttDisconnect(AsyncMqttClientDisconnectReason reason) {
    Serial.println("[MQTT] Terputus.");
    if (WiFi.status() == WL_CONNECTED) tMqttReconnect.enableIfNot();
}

// =====================================================
// NODE REGISTRY & MAPS
// =====================================================
void saveNodeRegistry() {
    prefs.begin("nodes", false);
    prefs.putUInt("count", nodeCount);
    prefs.putBytes("list", nodes, sizeof(NodeEntry) * nodeCount);
    prefs.end();
}

void loadNodes() {
    memset(nodes, 0, sizeof(nodes));
    prefs.begin("nodes", true);
    nodeCount = prefs.getUInt("count", 0);
    if (nodeCount > MAX_NODE) nodeCount = MAX_NODE;

    size_t expected = sizeof(NodeEntry) * nodeCount;
    size_t actual = prefs.getBytesLength("list");
    if (expected > 0 && actual >= expected) prefs.getBytes("list", nodes, expected);
    else nodeCount = 0;

    prefs.end();

    for (int i = 0; i < nodeCount; i++) {
        nodes[i].active = true;
        nodes[i].lastSeen = millis();
        tambahPeerESPNow(nodes[i].mac);
    }
}

int findNodeByMac(const uint8_t *mac) {
    for (int i = 0; i < nodeCount; i++) {
        if (memcmp(nodes[i].mac, mac, 6) == 0) return i;
    }
    return -1;
}

int findNodeByRoleAndId(const char* role, int nodeId) {
    for (int i = 0; i < nodeCount; i++) {
        if (nodes[i].active && nodes[i].nodeId == nodeId && strcmp(nodes[i].role, role) == 0) return i;
    }
    return -1;
}

int findLampByRoleNodePin(const char* role, int nodeId, int pin) {
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!routingTable[i].assigned) continue;
        if (strcmp(routingTable[i].role, role) == 0 &&
            routingTable[i].nodeId == nodeId &&
            routingTable[i].pin == pin) return i;
    }
    return -1;
}

void registerOrUpdateNode(const uint8_t *mac, const char* role, int nodeId) {
    int idx = findNodeByMac(mac);
    if (idx >= 0) {
        memcpy(nodes[idx].mac, mac, 6);
        if (role && strlen(role) > 0) {
            strlcpy(nodes[idx].role, role, sizeof(nodes[idx].role));
        }
        nodes[idx].nodeId = nodeId;
        nodes[idx].active = true;
        nodes[idx].lastSeen = millis();
        tambahPeerESPNow(mac);
        saveNodeRegistry();
        return;
    }

    if (nodeCount >= MAX_NODE) return;

    memcpy(nodes[nodeCount].mac, mac, 6);
    strlcpy(nodes[nodeCount].role, (role && strlen(role) > 0) ? role : "unknown", sizeof(nodes[nodeCount].role));
    nodes[nodeCount].nodeId = nodeId;
    nodes[nodeCount].active = true;
    nodes[nodeCount].lastSeen = millis();
    tambahPeerESPNow(mac);
    nodeCount++;
    saveNodeRegistry();
}

bool isKnownNode(const uint8_t *mac) { return findNodeByMac(mac) >= 0; }

void loadRoutes() {
    prefs.begin("routes", true);
    prefs.getBytes("map", routingTable, sizeof(routingTable));
    prefs.end();
}

void saveRoutes() {
    prefs.begin("routes", false);
    prefs.putBytes("map", routingTable, sizeof(routingTable));
    prefs.end();
}

// =====================================================
// ASYNC ENCRYPTION & QUEUE
// =====================================================
void enqueueEspNow(const uint8_t *mac, const String &msg) {
    QueueItem item;
    memcpy(item.mac, mac, 6);
    strlcpy(item.payload, msg.c_str(), sizeof(item.payload));

    if (xQueueSend(sendQueue, &item, pdMS_TO_TICKS(10)) != pdPASS) {
        Serial.println("[ERR] Antrean Radio Penuh!");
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
                    Serial.printf("[GW] esp_now_send gagal, err=%d\n", res);
                }

                vTaskDelay(pdMS_TO_TICKS(25));
            }
        }
    }
}

void simpanPending(uint16_t id, const uint8_t *mac, const String &msg) {
    if (pendingCount >= MAX_PENDING) return;
    pending[pendingCount].id = id;
    memcpy(pending[pendingCount].mac, mac, 6);
    strlcpy(pending[pendingCount].msg, msg.c_str(), sizeof(pending[pendingCount].msg));
    pending[pendingCount].lastSend = millis();
    pending[pendingCount].retry = 0;
    pendingCount++;
}

void kirimDenganAck(const uint8_t *mac, const String &msg) {
    JsonDocument doc;
    if (deserializeJson(doc, msg) != DeserializationError::Ok) return;

    uint16_t id = msgCounter++;
    if (msgCounter == 0) msgCounter = 1;

    doc["id_ack"] = id;

    String newMsg;
    serializeJson(doc, newMsg);

    enqueueEspNow(mac, newMsg);
    simpanPending(id, mac, newMsg);
}

void kirimKeRoleIdDenganAck(const char* role, int nodeId, const String &msg) {
    int idx = findNodeByRoleAndId(role, nodeId);
    if (idx >= 0) kirimDenganAck(nodes[idx].mac, msg);
}

void kirimKeSemuaActuatorDenganAck(const String &msg) {
    for (int i = 0; i < nodeCount; i++) {
        if (nodes[i].active && isActuatorRole(nodes[i].role)) {
            kirimDenganAck(nodes[i].mac, msg);
        }
    }
}

void kirimKeSemuaLCD(const String &msg) {
    for (int i = 0; i < nodeCount; i++) {
        if (nodes[i].active && isDisplayRole(nodes[i].role)) {
            enqueueEspNow(nodes[i].mac, msg);
        }
    }
}

bool enqueueMQTT(String topic, String payload) {
    int next = (mqttHead + 1) % MQTT_QUEUE_SIZE;
    if (next == mqttTail) return false;
    mqttQueue[mqttHead] = {topic, payload};
    mqttHead = next;
    return true;
}

void publishMonitorState(const char* state) {
    JsonDocument d;
    d["monitor"] = state;
    d["timeout_ms"] = (isMonitoring && monitorTimeout > millis()) ? (monitorTimeout - millis()) : 0;
    String payload;
    serializeJson(d, payload);
    enqueueMQTT(String(MQTT_BASE_TOPIC) + "/gw/monitor/state", payload);
}

void publishMonitorNodeStatus(const uint8_t *mac, const char* role, int nodeId, JsonDocument &srcDoc) {
    if (!isMonitoring) return;

    JsonDocument out;
    const char* safeRole = role ? role : "unknown";
    out["role"] = safeRole;
    out["id"] = nodeId;

    char macStr[18];
    sprintf(macStr, "%02X:%02X:%02X:%02X:%02X:%02X",
            mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    out["mac"] = macStr;

    JsonArray arr = out["channels"].to<JsonArray>();

    auto appendChannel = [&](int pin, int val) {
        JsonObject item = arr.add<JsonObject>();
        item["pin"] = pin;
        item["status"] = val;
        item["state"] = (val > 0) ? "ON" : "OFF";
        int lampId = findLampByRoleNodePin(role, nodeId, pin);
        item["lamp_id"] = lampId;
        item["lamp_name"] = (lampId >= 0 && lampId < MAX_LAMPS) ? namaLampuDefault[lampId] : "Unmapped";
    };

    if (srcDoc.containsKey("ch")) {
        for (JsonObject obj : srcDoc["ch"].as<JsonArray>()) appendChannel(obj["p"] | -1, obj["v"] | 0);
    } else if (srcDoc.containsKey("p") && srcDoc.containsKey("v")) {
        appendChannel(srcDoc["p"] | -1, srcDoc["v"] | 0);
    }

    if (arr.size() == 0) return;

    String payload;
    serializeJson(out, payload);
    String topic = String(MQTT_BASE_TOPIC) + "/gw/monitor/" + String(safeRole);
    enqueueMQTT(topic, payload);
}

// =====================================================
// CORE ROUTING
// =====================================================
void kontrolLampuVirtual(int lampId, int value, bool fromUI = false) {
    if (lampId < 0 || lampId >= MAX_LAMPS || !routingTable[lampId].assigned) return;

    if (fromUI) lastUiInteraction[lampId] = millis();

    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = "gw";
    d["to"] = routingTable[lampId].role;
    d["id"] = routingTable[lampId].nodeId;
    d["cmd"] = "set";
    d["p"] = routingTable[lampId].pin;
    d["v"] = value;

    String msg;
    serializeJson(d, msg);
    kirimKeRoleIdDenganAck(routingTable[lampId].role, routingTable[lampId].nodeId, msg);

    Serial.printf("[CMD] L%d -> %s %d Pin %d = %d\n",
                  lampId,
                  routingTable[lampId].role,
                  routingTable[lampId].nodeId,
                  routingTable[lampId].pin,
                  value);
}

void kontrolGrupLampu(int targetGroupId, int value) {
    tulisLog("[SYS] Eksekusi Grup " + String(targetGroupId));
    lastGroupInteraction = millis();

    for (int i = 0; i < MAX_LAMPS; i++) {
        if (routingTable[i].assigned && routingTable[i].groupId == targetGroupId) {
            routingTable[i].lastState = value;
            kontrolLampuVirtual(i, value, true);
        }
    }
}

// =====================================================
// RECEIVE CALLBACKS
// =====================================================
void onReceive(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *) {
    if (len <= 0 || len > 256) return;
    int next = (inboxHead + 1) % INBOX_SIZE;
    if (next == inboxTail) return;
    memcpy(inbox[inboxHead].mac, mac, 6);
    memcpy(inbox[inboxHead].data, data, len);
    inbox[inboxHead].len = len;
    inboxHead = next;
}

void onMqttMessage(char* topic, char* payload, AsyncMqttClientMessageProperties p, size_t len, size_t idx, size_t tot) {
    if (idx != 0 || len != tot) return;

    char tempMsg[len + 1];
    memcpy(tempMsg, payload, len);
    tempMsg[len] = '\0';

    int next = (mqttInboxHead + 1) % MQTT_INBOX_SIZE;
    if (next == mqttInboxTail) return;
    mqttInbox[mqttInboxHead] = String(tempMsg);
    mqttInboxHead = next;
}

void hapusPendingByAck(uint16_t id, const uint8_t *fromMac) {
    for (int i = 0; i < pendingCount; i++) {
        if (pending[i].id == id && memcmp(pending[i].mac, fromMac, 6) == 0) {
            Serial.printf("[GW] ACK diterima id=%u\n", id);
            for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
            pendingCount--;
            return;
        }
    }
}

void prosesStatusNode(const uint8_t *mac, JsonDocument &doc) {
    String fromRole = doc["from"] | "unknown";
    int nodeId = doc["id"] | -1;
    if (nodeId < 0) return;

    registerOrUpdateNode(mac, fromRole.c_str(), nodeId);
    publishMonitorNodeStatus(mac, fromRole.c_str(), nodeId, doc);

    auto updateUI = [&](int p, int v) {
        for (int i = 0; i < MAX_LAMPS; i++) {
            if (routingTable[i].assigned &&
                strcmp(routingTable[i].role, fromRole.c_str()) == 0 &&
                routingTable[i].nodeId == nodeId &&
                routingTable[i].pin == p) {

                routingTable[i].lastState = v;
                break;
            }
        }
    };

    if (doc.containsKey("ch")) {
        for (JsonObject obj : doc["ch"].as<JsonArray>()) updateUI(obj["p"] | -1, obj["v"] | 0);
    } else if (doc.containsKey("p") && doc.containsKey("v")) {
        updateUI(doc["p"] | -1, doc["v"] | 0);
    }
}

void prosesPesanMasuk(const uint8_t *mac, const uint8_t *data, int len) {
    if (len % 16 != 0) return;

    uint8_t dec[256];
    memset(dec, 0, sizeof(dec));
    for (int i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    int safeLen = min(len, 255);
    memcpy(decrypted_buffer, dec, safeLen);
    decrypted_buffer[safeLen] = '\0';

    JsonDocument doc;
    if (deserializeJson(doc, decrypted_buffer) != DeserializationError::Ok) return;

    Serial.println("[GW-RX] " + String(decrypted_buffer));

    if (doc["hello"] == true) {
        const char* role = doc["role"] | nullptr;
        int nodeId = doc["node"] | 0;

        if (isPairingMode || isKnownNode(mac)) {
            if (role != nullptr && strlen(role) > 0) {
                registerOrUpdateNode(mac, role, nodeId);
            } else {
                int oldIdx = findNodeByMac(mac);
                if (oldIdx < 0) return;
                nodes[oldIdx].nodeId = nodeId;
                nodes[oldIdx].active = true;
                nodes[oldIdx].lastSeen = millis();
                tambahPeerESPNow(mac);
                saveNodeRegistry();
            }

            int finalIdx = findNodeByMac(mac);
            if (finalIdx < 0) return;

            JsonDocument reqDoc;
            reqDoc["type"] = "cmd";
            reqDoc["from"] = "gw";
            reqDoc["to"] = nodes[finalIdx].role;
            reqDoc["id"] = nodes[finalIdx].nodeId;
            reqDoc["cmd"] = "req";

            String reqStr;
            serializeJson(reqDoc, reqStr);
            enqueueEspNow(mac, reqStr);
        }
        return;
    }

    if (doc.containsKey("ack")) {
        hapusPendingByAck(doc["ack"] | 0, mac);
        return;
    }

    if (doc.containsKey("id_ack")) {
        JsonDocument ackDoc;
        ackDoc["ack"] = doc["id_ack"];
        String ackStr;
        serializeJson(ackDoc, ackStr);
        enqueueEspNow(mac, ackStr);
    }

    String tipe = doc["type"] | "";

    if (doc["cmd"] == "lamp") {
        int lampId = doc["id"] | -1;
        int val = doc["v"] | 0;
        if (lampId >= 0 && lampId < MAX_LAMPS && routingTable[lampId].assigned) {
            routingTable[lampId].lastState = val;
            kontrolLampuVirtual(lampId, val, true);
        }
        return;
    }

    if (doc["cmd"] == "grup") {
        int gId = doc["id"] | -1;
        int val = doc["v"] | 0;
        if (gId >= 0 && gId < MAX_GROUPS) {
            kontrolGrupLampu(gId, val);
        }
        return;
    }

    if (doc["cmd"] == "slider_kamar") {
        // isi jika memang dipakai
        return;
    }

    if (tipe == "status") {
        prosesStatusNode(mac, doc);
        return;
    }
}

// =====================================================
// TASK CALLBACKS
// =====================================================
void tCb_wifiCheck() {
    if (WiFi.status() == WL_CONNECTED) {
        myNex.writeNum("p0.pic", 22);

        if (WiFi.channel() != currentWifiChannel && WiFi.channel() != 0) {
            currentWifiChannel = WiFi.channel();
            tambahPeerESPNow(broadcastMac);
            for (int i = 0; i < nodeCount; i++) tambahPeerESPNow(nodes[i].mac);
        }

        if (!mqttClient.connected()) mqttClient.connect();
    } else {
        myNex.writeNum("p0.pic", 21);
        WiFi.reconnect();
    }

    if (isPairingMode && millis() > pairingEndTime) {
        isPairingMode = false;
        tulisLog("[SYS] PAIRING SELESAI");
    }

    if (isMonitoring && millis() > monitorTimeout) {
        isMonitoring = false;
        publishMonitorState("off");
    }
}

void tCb_mqttReconnect() { mqttClient.connect(); }

void tCb_timeSync() {
    struct tm timeinfo;
    if (getLocalTime(&timeinfo)) {
        char timeStr[10];
        char dateStr[20];
        strftime(timeStr, sizeof(timeStr), "%H:%M", &timeinfo);
        strftime(dateStr, sizeof(dateStr), "%d %b %Y", &timeinfo);
        myNex.writeStr("tJam.txt", timeStr);
        myNex.writeStr("tTanggal.txt", dateStr);
    }
}

void tCb_beacon() {
    enqueueEspNow(broadcastMac, "{\"gw\":true}");
}

void tCb_heartbeat() {
    if (mqttClient.connected()) {
        mqttClient.publish((String(MQTT_BASE_TOPIC) + "/gw/heartbeat").c_str(), 0, false, "{\"status\":\"online\"}");
    }
}

void tCb_processAck() {
    for (int i = 0; i < pendingCount; i++) {
        if (millis() - pending[i].lastSend > 250) {
            if (pending[i].retry >= 3) {
                Serial.printf("[GW] Pending timeout id=%u\n", pending[i].id);
                for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
                pendingCount--;
                i--;
                continue;
            }

            enqueueEspNow(pending[i].mac, String(pending[i].msg));
            pending[i].lastSend = millis();
            pending[i].retry++;
            Serial.printf("[GW] Retry id=%u (%u)\n", pending[i].id, pending[i].retry);
            break;
        }
    }
}

void tCb_processInbox() {
    int maxProcess = 3;
    while (inboxTail != inboxHead && maxProcess--) {
        prosesPesanMasuk(inbox[inboxTail].mac, inbox[inboxTail].data, inbox[inboxTail].len);
        inboxTail = (inboxTail + 1) % INBOX_SIZE;
    }
}

void tCb_mqttQueue() {
    if (!mqttClient.connected()) return;

    int maxSend = 3;
    while (maxSend--) {
        if (mqttTail == mqttHead) break;
        mqttClient.publish(mqttQueue[mqttTail].topic.c_str(), 0, false, mqttQueue[mqttTail].payload.c_str());
        mqttTail = (mqttTail + 1) % MQTT_QUEUE_SIZE;
    }
}

void tCb_processMqttInbox() {
    // isi jika perlu
}

void tCb_updateLayarNextion() {
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!routingTable[i].assigned) continue;

        if (routingTable[i].lastState != uiLampuState[i]) {
            int statusNyala = (routingTable[i].lastState > 0) ? 1 : 0;
            if (String(namaTombolNextion[i]) != "") {
                myNex.writeNum(String(namaTombolNextion[i]) + ".val", statusNyala);
            }
            uiLampuState[i] = routingTable[i].lastState;

            JsonDocument sync;
            sync["type"] = "sync_lamp";
            sync["id"] = i;
            sync["v"] = statusNyala;
            String msg;
            serializeJson(sync, msg);
            kirimKeSemuaLCD(msg);
        }
    }

    for (int g = 0; g < MAX_GROUPS; g++) {
        if (String(namaTombolGrup[g]) == "") continue;

        bool isGroupOn = true;
        bool hasLamps = false;

        for (int i = 0; i < MAX_LAMPS; i++) {
            if (routingTable[i].assigned && routingTable[i].groupId == g) {
                hasLamps = true;
                if (routingTable[i].lastState == 0) {
                    isGroupOn = false;
                    break;
                }
            }
        }

        if (!hasLamps) isGroupOn = false;
        int targetUiVal = isGroupOn ? 1 : 0;

        if (uiGrupState[g] != targetUiVal) {
            myNex.writeNum(String(namaTombolGrup[g]) + ".val", targetUiVal);
            uiGrupState[g] = targetUiVal;

            JsonDocument sync;
            sync["type"] = "sync_grup";
            sync["id"] = g;
            sync["v"] = targetUiVal;
            String msg;
            serializeJson(sync, msg);
            kirimKeSemuaLCD(msg);
        }
    }

    bool hasLivingOrKitchen = false;
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (routingTable[i].assigned && (routingTable[i].groupId == 0 || routingTable[i].groupId == 1)) {
            hasLivingOrKitchen = true;
            break;
        }
    }

    int targetSliderVal = 0;
    if (hasLivingOrKitchen && uiGrupState[0] == 1 && uiGrupState[1] == 1) {
        for (int i = 0; i < MAX_LAMPS; i++) {
            if (routingTable[i].assigned && (routingTable[i].groupId == 0 || routingTable[i].groupId == 1)) {
                if (routingTable[i].lastState > targetSliderVal) targetSliderVal = routingTable[i].lastState;
            }
        }
    }

    if (uiSliderState != targetSliderVal) {
        myNex.writeNum("MAIN.hSlider.val", targetSliderVal);
        uiSliderState = targetSliderVal;

        JsonDocument sync;
        sync["type"] = "sync_slider";
        sync["v"] = targetSliderVal;
        String msg;
        serializeJson(sync, msg);
        kirimKeSemuaLCD(msg);
    }
}

// =====================================================
// SETUP & LOOP
// =====================================================
void setup() {
    Serial.begin(115200);

    sendQueue = xQueueCreate(40, sizeof(QueueItem));
    xTaskCreatePinnedToCore(processSendQueue, "SendQueueTask", 4096, NULL, 1, NULL, 1);

    Serial2.begin(115200, SERIAL_8N1, 16, 17);
    myNex.begin(115200);

    pinMode(0, INPUT_PULLUP);
    connectWiFi();
    configTime(gmtOffset_sec, daylightOffset_sec, ntpServer);

    aes128.setKey(aesKey, 16);

    easyEspNow.begin(ch, WIFI_IF_STA, 1, true);
    easyEspNow.onDataReceived(onReceive);
    tambahPeerESPNow(broadcastMac);

    loadNodes();
    loadRoutes();

    mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
    mqttClient.onConnect(onMqttConnect);
    mqttClient.onDisconnect(onMqttDisconnect);
    mqttClient.onMessage(onMqttMessage);

    tulisLog("Gateway Fixed Siap");
}

void loop() {
    runner.execute();
    myNex.NextionListen();
    serial_commands_pc.ReadSerial();
}

// =====================================================
// FUNGSI SINKRONISASI INSTAN
// =====================================================
void toggleLampuUI(int lampId) {
    if (lampId < 0 || lampId >= MAX_LAMPS || !routingTable[lampId].assigned) return;

    if (millis() - lastUiPress[lampId] < 400) return;
    lastUiPress[lampId] = millis();

    int statusBaru = (routingTable[lampId].lastState > 0) ? 0 : 255;
    routingTable[lampId].lastState = statusBaru;
    kontrolLampuVirtual(lampId, statusBaru, true);
}

// =====================================================
// TRIGGER LAMPU
// =====================================================
void trigger10() { toggleLampuUI(0); }
void trigger11() { toggleLampuUI(1); }
void trigger12() { toggleLampuUI(2); }
void trigger13() { toggleLampuUI(3); }
void trigger14() { toggleLampuUI(4); }
void trigger15() { toggleLampuUI(5); }
void trigger16() { toggleLampuUI(6); }
void trigger17() { toggleLampuUI(7); }
void trigger18() { toggleLampuUI(8); }
void trigger19() { toggleLampuUI(9); }
void trigger20() { toggleLampuUI(10); }
void trigger21() { toggleLampuUI(11); }
void trigger22() { toggleLampuUI(12); }
void trigger23() { toggleLampuUI(13); }
void trigger24() { toggleLampuUI(14); }
void trigger25() { toggleLampuUI(15); }
void trigger26() { toggleLampuUI(16); }
void trigger27() { toggleLampuUI(17); }
void trigger28() { toggleLampuUI(18); }
void trigger29() { toggleLampuUI(19); }
void trigger30() { toggleLampuUI(20); }
void trigger31() { toggleLampuUI(21); }
void trigger32() { toggleLampuUI(22); }

void trigger8() {
    int g = myNex.readNumber("vaGrup.val");
    int v = myNex.readNumber("vaGrupV.val");
    if (g != 777777 && v != 777777) kontrolGrupLampu(g, v);
}

void trigger40() {
    int id = myNex.readNumber("vaIndex.val");
    if (id == 777777 || id < 0 || id >= MAX_LAMPS) return;

    myNex.writeNum("nNode.val", routingTable[id].nodeId);
    myNex.writeNum("nPin.val", routingTable[id].pin);
    myNex.writeNum("vaGrp.val", routingTable[id].groupId);
    myNex.writeStr("tRole.txt", String(routingTable[id].role));

    int gId = routingTable[id].groupId;
    if (gId == 0) myNex.writeStr("tGrpName.txt", "Living");
    else if (gId == 1) myNex.writeStr("tGrpName.txt", "Kitchen");
    else if (gId == 2) myNex.writeStr("tGrpName.txt", "Balkon");
    else if (gId == 3) myNex.writeStr("tGrpName.txt", "Master Bath");
    else if (gId == 4) myNex.writeStr("tGrpName.txt", "Master Bed");
    else if (gId == 5) myNex.writeStr("tGrpName.txt", "Guest Bath");
    else if (gId == 6) myNex.writeStr("tGrpName.txt", "Guest Bed");
    else myNex.writeStr("tGrpName.txt", "Belum Diatur");

    tulisLog("[SYS] Data L" + String(id) + " Dimuat");
}

void trigger41() {
    int id = myNex.readNumber("vaIndex.val");
    if (id == 777777 || id < 0 || id >= MAX_LAMPS) return;

    routingTable[id].assigned = true;
    routingTable[id].nodeId = myNex.readNumber("nNode.val");
    routingTable[id].pin = myNex.readNumber("nPin.val");
    routingTable[id].groupId = myNex.readNumber("vaGrp.val");

    String role = myNex.readStr("tRole.txt");
    strlcpy(routingTable[id].role, role.c_str(), sizeof(routingTable[id].role));

    saveRoutes();
    tulisLog("[SYS] Map L" + String(id) + " Disimpan");
}

void trigger42() {
    int id = myNex.readNumber("vaPair.val");
    if (id == 777777 || id < 0 || id >= MAX_LAMPS || !routingTable[id].assigned) return;

    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = "gw";
    d["to"] = routingTable[id].role;
    d["id"] = routingTable[id].nodeId;
    d["cmd"] = "pair";
    d["p"] = routingTable[id].pin;

    String msg;
    serializeJson(d, msg);
    kirimKeRoleIdDenganAck(routingTable[id].role, routingTable[id].nodeId, msg);
    tulisLog("[SYS] Pairing L" + String(id));
}

void trigger43() {
    int id = myNex.readNumber("vaPair.val");
    if (id == 777777 || id < 0 || id >= MAX_LAMPS || !routingTable[id].assigned) return;

    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = "gw";
    d["to"] = routingTable[id].role;
    d["id"] = routingTable[id].nodeId;
    d["cmd"] = "unpair";
    d["ch"] = routingTable[id].pin;

    String msg;
    serializeJson(d, msg);
    kirimKeRoleIdDenganAck(routingTable[id].role, routingTable[id].nodeId, msg);
    tulisLog("[SYS] Unpair L" + String(id));
}

void trigger44() {
    startPairingMode();
    tulisLog("[SYS] Cari Node (1 Mnt)");
}

void trigger45() {
    tulisLog("[SYS] MENGHAPUS SISTEM!");

    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = "gw";
    d["to"] = "all";
    d["id"] = 0;
    d["cmd"] = "factory_reset";

    String msg;
    serializeJson(d, msg);
    kirimKeSemuaActuatorDenganAck(msg);
    delay(2000);

    prefs.begin("net", false); prefs.clear(); prefs.end();
    prefs.begin("nodes", false); prefs.clear(); prefs.end();
    prefs.begin("routes", false); prefs.clear(); prefs.end();

    Serial2.print("rest\xFF\xFF\xFF");
    delay(1000);
    ESP.restart();
}

void trigger46() {
    if (nodeCount == 0) {
        tulisLog("Info: Belum ada Node terhubung!");
        return;
    }

    tulisLog("Total Hardware: " + String(nodeCount) + " Node");
    delay(50);

    for (int i = 0; i < nodeCount; i++) {
        char macTeks[80];
        sprintf(macTeks, "%s %d : %02X:%02X:%02X:%02X:%02X:%02X",
                nodes[i].role,
                nodes[i].nodeId,
                nodes[i].mac[0], nodes[i].mac[1], nodes[i].mac[2],
                nodes[i].mac[3], nodes[i].mac[4], nodes[i].mac[5]);

        tulisLog(String(macTeks));
        delay(50);
    }
    tulisLog("--- Selesai ---");
}

void trigger50() {
    int nilaiSlider = myNex.readNumber("MAIN.hSlider.val");
    if (nilaiSlider != 777777) {
        tulisLog("[SYS] Slider Liv & Kit: " + String(nilaiSlider));
        lastGroupInteraction = millis();

        for (int i = 0; i < MAX_LAMPS; i++) {
            if (routingTable[i].assigned) {
                int gId = routingTable[i].groupId;
                if (gId == 0 || gId == 1) {
                    routingTable[i].lastState = nilaiSlider;
                    kontrolLampuVirtual(i, nilaiSlider, true);
                }
            }
        }
        Serial.printf("[CMD] Slider Eksekusi! Nilai: %d\n", nilaiSlider);
    }
}