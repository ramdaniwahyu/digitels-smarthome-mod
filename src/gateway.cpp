
#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_now.h>
#include <EasyEspNow.h>
#include <AsyncMqttClient.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <time.h>
#include <TaskScheduler.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include "../include/config.h"

// =====================================================
// SMART HOME GATEWAY V2 (HEADLESS)
// - Gateway TANPA Nextion
// - LCD menjadi panel kontrol + konfigurasi
// - Gateway menangkap RF433 langsung
// - Relay/Dimmer local RF aktif hanya saat gateway down
// =====================================================

#define INBOX_SIZE 24
#define MQTT_INBOX_SIZE 12
#define MAX_PENDING 32
#define MQTT_QUEUE_SIZE 60
#define PAIRING_DURATION 60000UL
#define MAX_LAMPS 23
#define MAX_GROUPS 7
#define MAX_RF_ROUTES 32
#define MAX_SCENE_STEPS 64
#define MAX_CFG_NODE_LIST 16
#define GW_BEACON_MS 2000UL
#define RF_DEDUP_MS 800UL

#define RF_LAMP  1
#define RF_GROUP 2
#define RF_SCENE 3

#define RF_GW_ONLY         1
#define RF_FAILOVER_LOCAL  2

#define GW_DEBUG_VERBOSE 0
#define GW_DEBUG_REGISTRY 0
#define GW_DEBUG_HELLO 0
#define GW_DEBUG_STATUS 0

int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;
AsyncMqttClient mqttClient;

uint8_t broadcastMac[6] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};
static char decrypted_buffer[256];
uint16_t msgCounter = 1;

bool isPairingMode = false;
uint32_t pairingEndTime = 0;

const char* ntpServer = "pool.ntp.org";
const long gmtOffset_sec = 28800;
const int daylightOffset_sec = 0;
int currentWifiChannel = ch;

// =====================================================
// QUEUES
// =====================================================
struct QueueItem {
    uint8_t mac[6];
    char payload[256];
};
// HIGH: cmd ke aktuator (set lamp/grup/pair)
// NORMAL: sync LCD, beacon, cfg_resp, ack
QueueHandle_t sendQueueHigh;
QueueHandle_t sendQueue;

struct RfEvent {
    uint32_t code;
};
QueueHandle_t rfQueue;

struct RxItem {
    uint8_t mac[6];
    uint8_t data[256];
    int len;
};
QueueHandle_t recvQueue;

struct AppMsg {
    uint8_t mac[6];
    char jsonStr[256];
};
QueueHandle_t appRecvQueue;

struct MqttInItem {
    String topic;
    String payload;
};
MqttInItem mqttInbox[MQTT_INBOX_SIZE];
volatile int mqttInboxHead = 0, mqttInboxTail = 0;


// Tambahan: Flag untuk sinkronisasi hardware (Flow Control)
volatile bool gwReadyToSend = true;
void onGwSendCb(const uint8_t *mac_addr, esp_now_send_status_t status) {
    gwReadyToSend = true;
}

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
    bool highPriority; // untuk retry ke antrian yang benar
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
// VIRTUAL LAMP / GROUP MAPS
// =====================================================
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

int cachedLampSync[MAX_LAMPS];
int cachedGroupSync[MAX_GROUPS];
int cachedRoomSlider[2];

// =====================================================
// RF ROUTING TABLE (diproses gateway)
// =====================================================
struct RfRoute {
    bool used;
    uint32_t code;
    uint8_t targetType;   // RF_LAMP / RF_GROUP / RF_SCENE
    uint8_t targetId;     // lampId / groupId / sceneId
    uint8_t value;        // nilai target
    uint8_t mode;         // RF_GW_ONLY / RF_FAILOVER_LOCAL
    char mirrorRole[10];  // actuator yg simpan fallback lokal
    uint8_t mirrorNode;
    uint8_t mirrorPin;
};

RfRoute rfRoutes[MAX_RF_ROUTES];
uint32_t lastRfCode = 0;
uint32_t lastRfTime = 0;

// =====================================================
// SCENE TABLE
// =====================================================
struct SceneStep {
    bool used;
    uint8_t sceneId;
    uint8_t lampId;
    uint8_t value;
    uint16_t delayMs;
};
SceneStep sceneSteps[MAX_SCENE_STEPS];

struct SceneRuntime {
    bool active;
    uint8_t sceneId;
    int stepCursor;
    uint32_t nextStepAt;
};
SceneRuntime runningScene = {false, 0, 0, 0};

// =====================================================
// TASK SCHEDULER
// =====================================================
Scheduler runner;
void tCb_wifiCheck();
void tCb_timeSync();
void tCb_beacon();
void tCb_processAck();
void tCb_mqttQueue();
void tCb_processInbox();
void tCb_processMqttInbox();
void tCb_mqttReconnect();
void tCb_processRfQueue();
void tCb_sceneEngine();
void tCb_syncLcd();

Task tWifiCheck(5000, TASK_FOREVER, &tCb_wifiCheck, &runner, true);
Task tTimeSync(10000, TASK_FOREVER, &tCb_timeSync, &runner, true);
Task tBeacon(GW_BEACON_MS, TASK_FOREVER, &tCb_beacon, &runner, true);
Task tProcessAck(20, TASK_FOREVER, &tCb_processAck, &runner, true);
Task tMqttQueue(50, TASK_FOREVER, &tCb_mqttQueue, &runner, true);
Task tProcessInbox(10, TASK_FOREVER, &tCb_processInbox, &runner, true);
Task tProcessMqttInbox(30, TASK_FOREVER, &tCb_processMqttInbox, &runner, true);
Task tMqttReconnect(5000, TASK_FOREVER, &tCb_mqttReconnect, &runner, false);
Task tProcessRfQueue(10, TASK_FOREVER, &tCb_processRfQueue, &runner, true);
Task tSceneEngine(20, TASK_FOREVER, &tCb_sceneEngine, &runner, true);
Task tSyncLcd(80, TASK_FOREVER, &tCb_syncLcd, &runner, true);

// =====================================================
// BASIC HELPERS
// =====================================================
bool roleEquals(const char* a, const char* b) {
    if (!a || !b) return false;
    return strcmp(a, b) == 0;
}
bool isActuatorRole(const char* role) { return roleEquals(role, "relay") || roleEquals(role, "dimmer"); }
bool isDisplayRole(const char* role) { return roleEquals(role, "lcd"); }

void logGw(const String &msg) {
    Serial.println(msg);
}

void tambahPeerESPNow(const uint8_t *mac) {
    if (!esp_now_is_peer_exist(mac)) {
        esp_now_peer_info_t peerInfo = {};
        memcpy(peerInfo.peer_addr, mac, 6);
        peerInfo.channel = currentWifiChannel;
        peerInfo.encrypt = false;
        peerInfo.ifidx = WIFI_IF_STA;
        esp_now_add_peer(&peerInfo);
    }
}

void connectWiFi() {
    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
}

void onMqttConnect(bool sessionPresent) {
    Serial.println("[MQTT] Terhubung");
    tMqttReconnect.disable();

    String subTopic = String(MQTT_BASE_TOPIC) + "/" + MQTT_CMD_TOPIC + "/#";
    mqttClient.subscribe(subTopic.c_str(), 0);

    mqttClient.subscribe("home/cmd/gateway/pair/start", 0);
    mqttClient.subscribe("home/cmd/gateway/pair/stop", 0);

    Serial.println("[MQTT] Subscribe command OK");
}

void onMqttDisconnect(AsyncMqttClientDisconnectReason reason) {
    Serial.println("[MQTT] Terputus");
    if (WiFi.status() == WL_CONNECTED) tMqttReconnect.enableIfNot();
}

void logVerbose(const String &msg) {
#if GW_DEBUG_VERBOSE
    Serial.println(msg);
#endif
}

void logRegistry(const String &msg) {
#if GW_DEBUG_REGISTRY
    Serial.println(msg);
#endif
}

void logHello(const String &msg) {
#if GW_DEBUG_HELLO
    Serial.println(msg);
#endif
}

void logStatus(const String &msg) {
#if GW_DEBUG_STATUS
    Serial.println(msg);
#endif
}

// =====================================================
// STORAGE
// =====================================================
void factoryResetGatewayLocal() {
    prefs.begin("nodes", false);
    prefs.clear();
    prefs.end();

    prefs.begin("routes", false);
    prefs.clear();
    prefs.end();

    prefs.begin("rfroute", false);
    prefs.clear();
    prefs.end();

    prefs.begin("scenes", false);
    prefs.clear();
    prefs.end();

    memset(nodes, 0, sizeof(nodes));
    nodeCount = 0;
    memset(routingTable, 0, sizeof(routingTable));
    memset(rfRoutes, 0, sizeof(rfRoutes));
    memset(sceneSteps, 0, sizeof(sceneSteps));

    Serial.println("[FACTORY] Memori gateway dibersihkan");
}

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

void loadRfRoutes() {
    prefs.begin("rfroute", true);
    prefs.getBytes("list", rfRoutes, sizeof(rfRoutes));
    prefs.end();
}

void saveRfRoutes() {
    prefs.begin("rfroute", false);
    prefs.putBytes("list", rfRoutes, sizeof(rfRoutes));
    prefs.end();
}

void loadScenes() {
    prefs.begin("scenes", true);
    prefs.getBytes("steps", sceneSteps, sizeof(sceneSteps));
    prefs.end();
}

void saveScenes() {
    prefs.begin("scenes", false);
    prefs.putBytes("steps", sceneSteps, sizeof(sceneSteps));
    prefs.end();
}

void seedDefaultRfRoutesIfEmpty() {
    bool any = false;
    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (rfRoutes[i].used) { any = true; break; }
    }
    if (any) return;
    // isi manual untuk testing bila dibutuhkan
    // saveRfRoutes();
}

void seedDefaultScenesIfEmpty() {
    bool any = false;
    for (int i = 0; i < MAX_SCENE_STEPS; i++) {
        if (sceneSteps[i].used) { any = true; break; }
    }
    if (any) return;
    // isi manual bila dibutuhkan
    // saveScenes();
}

// =====================================================
// LOOKUP
// =====================================================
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

bool isKnownNode(const uint8_t *mac) { return findNodeByMac(mac) >= 0; }

void registerOrUpdateNode(const uint8_t *mac, const char* role, int nodeId) {
    int idx = findNodeByMac(mac);

    if (idx >= 0) {
        bool changed = false;

        if (role && strlen(role) > 0 && strcmp(nodes[idx].role, role) != 0) {
            strlcpy(nodes[idx].role, role, sizeof(nodes[idx].role));
            changed = true;
        }

        if (nodes[idx].nodeId != nodeId) {
            nodes[idx].nodeId = nodeId;
            changed = true;
        }

        if (!nodes[idx].active) {
            nodes[idx].active = true;
            changed = true;
        }

        memcpy(nodes[idx].mac, mac, 6);
        nodes[idx].lastSeen = millis();
        tambahPeerESPNow(mac);

        if (changed) {
            saveNodeRegistry();
            Serial.printf("[GW] Node update: role=%s id=%d\n",
                          nodes[idx].role, nodes[idx].nodeId);
        }

        return;
    }

    if (nodeCount >= MAX_NODE) {
        Serial.printf("[GW] Registry penuh, gagal tambah node role=%s id=%d\n",
                      role ? role : "", nodeId);
        return;
    }

    memcpy(nodes[nodeCount].mac, mac, 6);
    strlcpy(nodes[nodeCount].role,
            (role && strlen(role) > 0) ? role : "unknown",
            sizeof(nodes[nodeCount].role));
    nodes[nodeCount].nodeId = nodeId;
    nodes[nodeCount].active = true;
    nodes[nodeCount].lastSeen = millis();
    tambahPeerESPNow(mac);

    Serial.printf("[GW] Node added: role=%s id=%d\n",
                  nodes[nodeCount].role, nodes[nodeCount].nodeId);

    nodeCount++;
    saveNodeRegistry();
}

// =====================================================
// RADIO SEND
// =====================================================

void enqueueEspNow(const uint8_t *mac, const String &msg) {
    QueueItem item;
    memcpy(item.mac, mac, 6);
    strlcpy(item.payload, msg.c_str(), sizeof(item.payload));
    if (xQueueSend(sendQueue, &item, pdMS_TO_TICKS(10)) != pdPASS)
        Serial.println("[ERR] Antrian NORMAL GW penuh");
}

void enqueueEspNowHigh(const uint8_t *mac, const String &msg) {
    QueueItem item;
    memcpy(item.mac, mac, 6);
    strlcpy(item.payload, msg.c_str(), sizeof(item.payload));
    if (xQueueSend(sendQueueHigh, &item, pdMS_TO_TICKS(10)) != pdPASS)
        Serial.println("[ERR] Antrian HIGH GW penuh");
}

void broadcastFactoryResetAll() {
    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = "gw";
    d["to"] = "all";
    d["id"] = 0;
    d["cmd"] = "factory_reset";
    String msg;
    serializeJson(d, msg);
    for (int i = 0; i < nodeCount; i++) {
        if (!nodes[i].active) continue;
        enqueueEspNow(nodes[i].mac, msg);
        Serial.printf("[FACTORY] Kirim reset ke %s %d\n", nodes[i].role, nodes[i].nodeId);
        delay(50);
    }
}

void processSendQueue(void *pvParameters) {
    QueueItem item;
    for (;;) {
        // HIGH queue didahulukan (non-blocking)
        if (xQueueReceive(sendQueueHigh, &item, 0) != pdPASS) {
            if (xQueueReceive(sendQueue, &item, pdMS_TO_TICKS(10)) != pdPASS)
                continue;
        }

        size_t len = strlen(item.payload) + 1;
        size_t pad = (16 - (len % 16)) % 16;
        size_t total = len + pad;
        if (total <= 256) {
            uint8_t buff[256];
            uint8_t cipher[256];
            memset(buff, 0, sizeof(buff));
            memcpy(buff, item.payload, len);
            for (size_t i = len; i < total; i++) buff[i] = pad;
            for (size_t i = 0; i < total; i += 16) aes128.encryptBlock(cipher + i, buff + i);

            uint32_t waitStart = millis();
            while (!gwReadyToSend && millis() - waitStart < 50)
                vTaskDelay(pdMS_TO_TICKS(1));
            gwReadyToSend = false;

            esp_err_t res = esp_now_send(item.mac, cipher, total);
            if (res != ESP_OK) {
                gwReadyToSend = true;
                Serial.printf("[GW] esp_now_send gagal, err=%d\n", res);
            }
        }
    }
}

void simpanPending(uint16_t id, const uint8_t *mac, const String &msg, bool highPriority = false) {
    if (pendingCount >= MAX_PENDING) return;
    pending[pendingCount].id = id;
    memcpy(pending[pendingCount].mac, mac, 6);
    strlcpy(pending[pendingCount].msg, msg.c_str(), sizeof(pending[pendingCount].msg));
    pending[pendingCount].lastSend = millis();
    pending[pendingCount].retry = 0;
    pending[pendingCount].highPriority = highPriority;
    pendingCount++;
}

// highPriority=true → gunakan antrian HIGH saat kirim + retry
void kirimDenganAck(const uint8_t *mac, const String &msg, bool highPriority = false) {
    JsonDocument doc;
    if (deserializeJson(doc, msg) != DeserializationError::Ok) return;
    uint16_t id = msgCounter++;
    if (msgCounter == 0) msgCounter = 1;
    doc["id_ack"] = id;
    String newMsg;
    serializeJson(doc, newMsg);
    if (highPriority) enqueueEspNowHigh(mac, newMsg);
    else              enqueueEspNow(mac, newMsg);
    simpanPending(id, mac, newMsg, highPriority);
}

void kirimJsonKeMac(const uint8_t *mac, JsonDocument &doc, bool reliable = false, bool highPriority = false) {
    String msg;
    serializeJson(doc, msg);
    if (reliable) kirimDenganAck(mac, msg, highPriority);
    else          enqueueEspNow(mac, msg);
}

// Perintah ke aktuator → HIGH priority
bool kirimKeRoleIdDenganAck(const char* role, int nodeId, const String &msg) {
    int idx = findNodeByRoleAndId(role, nodeId);
    if (idx < 0) {
        Serial.printf("[GW] Node target tidak ditemukan: %s %d\n", role, nodeId);
        return false;
    }
    kirimDenganAck(nodes[idx].mac, msg, true); // HIGH
    return true;
}

// Perintah cfg ke aktuator → HIGH priority
bool kirimCmdActuator(const char* role, int nodeId, JsonDocument &d) {
    int idx = findNodeByRoleAndId(role, nodeId);
    if (idx < 0) {
        Serial.printf("[GW] Node actuator tidak ditemukan: %s %d\n", role, nodeId);
        return false;
    }
    String msg;
    serializeJson(d, msg);
    kirimDenganAck(nodes[idx].mac, msg, true); // HIGH
    return true;
}

// Sync ke LCD → NORMAL (periodik, tidak time-critical)
void kirimKeSemuaLCD(const String &msg) {
    for (int i = 0; i < nodeCount; i++) {
        if (nodes[i].active && isDisplayRole(nodes[i].role))
            enqueueEspNow(nodes[i].mac, msg);
    }
}

// cfg_resp ke LCD → NORMAL
void kirimCfgRespKeLCD(const uint8_t *mac, JsonDocument &doc) {
    String msg;
    serializeJson(doc, msg);
    enqueueEspNow(mac, msg);
}

// =====================================================
// MQTT HELPERS
// =====================================================
bool enqueueMQTT(String topic, String payload) {
    int next = (mqttHead + 1) % MQTT_QUEUE_SIZE;
    if (next == mqttTail) return false;
    mqttQueue[mqttHead] = {topic, payload};
    mqttHead = next;
    return true;
}

void publishLampState(int lampId) {
    if (lampId < 0 || lampId >= MAX_LAMPS || !routingTable[lampId].assigned) return;
    JsonDocument d;
    d["lamp"] = lampId;
    d["name"] = namaLampuDefault[lampId];
    d["value"] = routingTable[lampId].lastState;
    d["on"] = routingTable[lampId].lastState > 0;
    String payload;
    serializeJson(d, payload);
    enqueueMQTT(String(MQTT_BASE_TOPIC) + "/state/lamp/" + String(lampId), payload);
}

void publishGroupState(int groupId, int value) {
    JsonDocument d;
    d["group"] = groupId;
    d["value"] = value;
    d["on"] = value > 0;
    String payload;
    serializeJson(d, payload);
    enqueueMQTT(String(MQTT_BASE_TOPIC) + "/state/group/" + String(groupId), payload);
}

void publishRfEvent(uint32_t code) {
    JsonDocument d;
    d["code"] = code;
    String payload;
    serializeJson(d, payload);
    enqueueMQTT(String(MQTT_BASE_TOPIC) + "/event/rf", payload);
}

bool parseValueFromPayload(const String &payload, int &out) {
    JsonDocument d;
    if (deserializeJson(d, payload) == DeserializationError::Ok) {
        JsonVariant root = d.as<JsonVariant>();

        // payload angka mentah, contoh: 255
        if (root.is<int>()) {
            out = root.as<int>();
            return true;
        }

        // payload object, contoh: {"value":255}
        if (!d["value"].isNull()) {
            out = d["value"].as<int>();
            return true;
        }
        if (!d["v"].isNull()) {
            out = d["v"].as<int>();
            return true;
        }
        if (!d["x"].isNull()) {
            out = d["x"].as<int>();
            return true;
        }
    }

    if (payload == "ON" || payload == "on" || payload == "1") {
        out = 255;
        return true;
    }
    if (payload == "OFF" || payload == "off" || payload == "0") {
        out = 0;
        return true;
    }

    out = payload.toInt();
    return true;
}

void publishLampMapMqtt(int lampId) {
    JsonDocument resp;
    resp["lamp"] = lampId;

    if (lampId >= 0 && lampId < MAX_LAMPS) {
        resp["assigned"] = routingTable[lampId].assigned;
        resp["role"] = routingTable[lampId].role;
        resp["node"] = routingTable[lampId].nodeId;
        resp["pin"] = routingTable[lampId].pin;
        resp["group"] = routingTable[lampId].groupId;
        resp["state"] = routingTable[lampId].lastState;
    } else {
        resp["assigned"] = false;
    }

    String payload;
    serializeJson(resp, payload);
    enqueueMQTT(String(MQTT_BASE_TOPIC) + "/state/map/lamp/" + String(lampId), payload);
}

void publishRfRouteMqtt(int index) {
    JsonDocument resp;
    resp["index"] = index;

    if (index >= 0 && index < MAX_RF_ROUTES && rfRoutes[index].used) {
        resp["used"] = true;
        resp["code"] = rfRoutes[index].code;
        resp["targetType"] = rfRoutes[index].targetType;
        resp["targetId"] = rfRoutes[index].targetId;
        resp["value"] = rfRoutes[index].value;
        resp["mode"] = rfRoutes[index].mode;
        resp["mirrorRole"] = rfRoutes[index].mirrorRole;
        resp["mirrorNode"] = rfRoutes[index].mirrorNode;
        resp["mirrorPin"] = rfRoutes[index].mirrorPin;
    } else {
        resp["used"] = false;
    }

    String payload;
    serializeJson(resp, payload);
    enqueueMQTT(String(MQTT_BASE_TOPIC) + "/state/map/rf/" + String(index), payload);
}

void publishPairingState() {
    JsonDocument d;
    d["active"] = isPairingMode;
    d["timeout_ms"] = (isPairingMode && pairingEndTime > millis()) ? (pairingEndTime - millis()) : 0;

    String payload;
    serializeJson(d, payload);
    enqueueMQTT("home/state/gateway/pair", payload);
}
// =====================================================
// CONTROL LOGIC
// =====================================================
void kontrolLampuVirtual(int lampId, int value, bool fromUI = false) {
    if (lampId < 0 || lampId >= MAX_LAMPS || !routingTable[lampId].assigned) {
        Serial.printf("[CMD-FAIL] Lamp %d belum di-map\n", lampId);
        return;
    }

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

    bool ok = kirimKeRoleIdDenganAck(
        routingTable[lampId].role,
        routingTable[lampId].nodeId,
        msg
    );

    if (ok) {
        Serial.printf("[CMD] L%d -> %s %d pin %d = %d\n",
                      lampId,
                      routingTable[lampId].role,
                      routingTable[lampId].nodeId,
                      routingTable[lampId].pin,
                      value);
    } else {
        Serial.printf("[CMD-FAIL] L%d target %s %d tidak ditemukan\n",
                      lampId,
                      routingTable[lampId].role,
                      routingTable[lampId].nodeId);
    }
}

void kontrolGrupLampu(int targetGroupId, int value) {
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (routingTable[i].assigned && routingTable[i].groupId == targetGroupId) {
            routingTable[i].lastState = value;
            kontrolLampuVirtual(i, value, true);
        }
    }
    publishGroupState(targetGroupId, value);
}

void kontrolSliderKamar(int sliderId, int value) {
    int gA = -1, gB = -1;
    if (sliderId == 34) { gA = 3; gB = 4; } // master
    else if (sliderId == 56) { gA = 5; gB = 6; } // guest
    else return;

    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!routingTable[i].assigned) continue;
        if (routingTable[i].groupId == gA || routingTable[i].groupId == gB) {
            routingTable[i].lastState = value;
            kontrolLampuVirtual(i, value, true);
        }
    }
}

void startScene(uint8_t sceneId) {
    runningScene.active = true;
    runningScene.sceneId = sceneId;
    runningScene.stepCursor = 0;
    runningScene.nextStepAt = millis();
    Serial.printf("[SCENE] start %u\n", sceneId);
}

void startPairingMode() {
    isPairingMode = true;
    pairingEndTime = millis() + PAIRING_DURATION;
    Serial.println("[GW] Pairing mode AKTIF");
    publishPairingState();
}

void stopPairingMode() {
    isPairingMode = false;
    Serial.println("[GW] Pairing mode NONAKTIF");
    publishPairingState();
}

// =====================================================
// RF
// =====================================================
int findRfRouteByCode(uint32_t code) {
    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (rfRoutes[i].used && rfRoutes[i].code == code) return i;
    }
    return -1;
}

int clearRfRoutesByMirror(const char* role, int nodeId, int pin, bool matchPinOnly) {
    int removed = 0;

    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (!rfRoutes[i].used) continue;
        if (strcmp(rfRoutes[i].mirrorRole, role) != 0) continue;
        if (rfRoutes[i].mirrorNode != nodeId) continue;
        if (matchPinOnly && rfRoutes[i].mirrorPin != pin) continue;

        memset(&rfRoutes[i], 0, sizeof(RfRoute));
        removed++;
    }

    if (removed > 0) {
        saveRfRoutes();
    }

    return removed;
}

void executeRfRoute(const RfRoute &route) {
    if (route.targetType == RF_LAMP) {
        int lampId = route.targetId;
        if (lampId >= 0 && lampId < MAX_LAMPS && routingTable[lampId].assigned) {
            int targetValue = route.value;

            // 254 = toggle
            if (route.value == 254) {
                targetValue = (routingTable[lampId].lastState > 0) ? 0 : 255;
            }

            routingTable[lampId].lastState = targetValue;
            kontrolLampuVirtual(lampId, targetValue, true);
        }
    }
    else if (route.targetType == RF_GROUP) {
        int groupId = route.targetId;
        if (groupId >= 0 && groupId < MAX_GROUPS) {
            int targetValue = route.value;

            // 254 = toggle group
            if (route.value == 254) {
                bool anyOn = false;
                for (int i = 0; i < MAX_LAMPS; i++) {
                    if (routingTable[i].assigned &&
                        routingTable[i].groupId == groupId &&
                        routingTable[i].lastState > 0) {
                        anyOn = true;
                        break;
                    }
                }
                targetValue = anyOn ? 0 : 255;
            }

            kontrolGrupLampu(groupId, targetValue);
        }
    }
    else if (route.targetType == RF_SCENE) {
        startScene(route.targetId);
    }
}

void processRfCode(uint32_t code) {
    if (code == 0) return;
    if (code == lastRfCode && millis() - lastRfTime < RF_DEDUP_MS) return;

    lastRfCode = code;
    lastRfTime = millis();

    publishRfEvent(code);
    int idx = findRfRouteByCode(code);
    if (idx < 0) {
        Serial.printf("[RF] Kode %lu belum dipetakan\n", (unsigned long)code);
        return;
    }

    Serial.printf("[RF] Kode %lu dieksekusi oleh gateway\n", (unsigned long)code);
    executeRfRoute(rfRoutes[idx]);
}

void RF_Task(void *pv) {
    Serial.println("[RF] RF_Task start");
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    Serial.println("[RF] Receiver begin OK");
    for (;;) {
        if (rcSwitchReceiver.available()) {
            uint32_t code = rcSwitchReceiver.receivedValue();
            Serial.printf("[RF-RAW] code=%lu\n", (unsigned long)code);
            RfEvent ev{code};
            if (xQueueSend(rfQueue, &ev, 0) != pdPASS) {
                Serial.println("[RF] rfQueue penuh");
            }
            rcSwitchReceiver.resetAvailable();
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}

// =====================================================
// STATUS PROCESSING
// =====================================================
void prosesStatusNode(const uint8_t *mac, JsonDocument &doc) {
    String fromRole = doc["from"] | "unknown";
    int nodeId = doc["id"] | -1;
    if (nodeId < 0) return;

    registerOrUpdateNode(mac, fromRole.c_str(), nodeId);

    auto updateLamp = [&](int p, int v) {
        int lampId = findLampByRoleNodePin(fromRole.c_str(), nodeId, p);
        if (lampId >= 0) {
            if (routingTable[lampId].lastState != v) {
                routingTable[lampId].lastState = v;
                publishLampState(lampId);
                logStatus("[GW] Status lamp " + String(lampId) + " = " + String(v));
            }
        }
    };

    if (doc["kind"] == "full" && !doc["rejoin"].isNull()) {
        for (int i = 0; i < MAX_LAMPS; i++) cachedLampSync[i] = -1;
    }

    if (!doc["ch"].isNull()) {
        for (JsonObject obj : doc["ch"].as<JsonArray>()) {
            updateLamp(obj["p"] | -1, (obj["v"] | (obj["x"] | 0)));
        }
    } else if (!doc["p"].isNull() && (!doc["v"].isNull() || !doc["x"].isNull())) {
        updateLamp(doc["p"] | -1, (doc["v"] | (doc["x"] | 0)));
    }
}

void printNodeRegistry() {
    Serial.println("=== NODE REGISTRY ===");
    for (int i = 0; i < nodeCount; i++) {
        Serial.printf("[%d] role=%s node=%d active=%d mac=%02X:%02X:%02X:%02X:%02X:%02X\n",
                      i,
                      nodes[i].role,
                      nodes[i].nodeId,
                      nodes[i].active,
                      nodes[i].mac[0], nodes[i].mac[1], nodes[i].mac[2],
                      nodes[i].mac[3], nodes[i].mac[4], nodes[i].mac[5]);
    }
}

// =====================================================
// RX CALLBACKS
// =====================================================
void onReceive(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *) {
    if (len <= 0 || len > 256 || len % 16 != 0) return;
    RxItem item;
    memcpy(item.mac, mac, 6);
    memcpy(item.data, data, len);
    item.len = len;
    xQueueSendFromISR(recvQueue, &item, NULL);
}

void onMqttMessage(char* topic, char* payload, AsyncMqttClientMessageProperties p, size_t len, size_t idx, size_t tot) {
    if (idx != 0 || len != tot) return;
    int next = (mqttInboxHead + 1) % MQTT_INBOX_SIZE;
    if (next == mqttInboxTail) return;
    char tempMsg[len + 1];
    memcpy(tempMsg, payload, len);
    tempMsg[len] = '\0';
    mqttInbox[mqttInboxHead].topic = String(topic);
    mqttInbox[mqttInboxHead].payload = String(tempMsg);
    mqttInboxHead = next;
}

// =====================================================
// MESSAGE PROCESSOR
// =====================================================
void hapusPendingByAck(uint16_t id, const uint8_t *fromMac) {
    for (int i = 0; i < pendingCount; i++) {
        if (pending[i].id == id && memcmp(pending[i].mac, fromMac, 6) == 0) {
            for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
            pendingCount--;
            Serial.printf("[GW] ACK diterima id=%u\n", id);
            return;
        }
    }
}

void sendLampMapResp(const uint8_t *mac, int lampId) {
    JsonDocument resp;
    resp["type"] = "cfg_resp";
    resp["resp"] = "lamp_map";
    resp["lamp"] = lampId;
    if (lampId >= 0 && lampId < MAX_LAMPS) {
        resp["assigned"] = routingTable[lampId].assigned;
        resp["role"] = routingTable[lampId].role;
        resp["node"] = routingTable[lampId].nodeId;
        resp["pin"] = routingTable[lampId].pin;
        resp["group"] = routingTable[lampId].groupId;
        resp["state"] = routingTable[lampId].lastState;
    } else {
        resp["assigned"] = false;
    }
    kirimCfgRespKeLCD(mac, resp);
}

void sendNodeListResp(const uint8_t *mac) {
    JsonDocument resp;
    resp["type"] = "cfg_resp";
    resp["resp"] = "node_list";
    JsonArray arr = resp["nodes"].to<JsonArray>();
    for (int i = 0; i < nodeCount; i++) {
        JsonObject o = arr.add<JsonObject>();
        o["role"] = nodes[i].role;
        o["node"] = nodes[i].nodeId;
        char macStr[18];
        sprintf(macStr, "%02X:%02X:%02X:%02X:%02X:%02X",
                nodes[i].mac[0], nodes[i].mac[1], nodes[i].mac[2],
                nodes[i].mac[3], nodes[i].mac[4], nodes[i].mac[5]);
        o["mac"] = macStr;
        o["active"] = nodes[i].active;
    }
    kirimCfgRespKeLCD(mac, resp);
}

void sendRfRouteResp(const uint8_t *mac, int index) {
    JsonDocument resp;
    resp["type"] = "cfg_resp";
    resp["resp"] = "rf_route";
    resp["index"] = index;
    if (index >= 0 && index < MAX_RF_ROUTES && rfRoutes[index].used) {
        resp["used"] = true;
        resp["code"] = rfRoutes[index].code;
        resp["targetType"] = rfRoutes[index].targetType;
        resp["targetId"] = rfRoutes[index].targetId;
        resp["value"] = rfRoutes[index].value;
        resp["mode"] = rfRoutes[index].mode;
        resp["mirrorRole"] = rfRoutes[index].mirrorRole;
        resp["mirrorNode"] = rfRoutes[index].mirrorNode;
        resp["mirrorPin"] = rfRoutes[index].mirrorPin;
    } else {
        resp["used"] = false;
    }
    kirimCfgRespKeLCD(mac, resp);
}

void prosesConfigDariLCD(const uint8_t *mac, JsonDocument &doc) {
    String cmd = doc["cmd"] | "";

        if (cmd == "factory_reset_all") {
        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "factory_reset_all";
        resp["ok"] = true;
        kirimCfgRespKeLCD(mac, resp);

        Serial.println("[FACTORY] Factory reset all dimulai");

        broadcastFactoryResetAll();
        vTaskDelay(pdMS_TO_TICKS(1000));

        factoryResetGatewayLocal();
        vTaskDelay(pdMS_TO_TICKS(500));
        ESP.restart();
        return;
    }

    if (cmd == "map_lamp") {
        int lamp = doc["lamp"] | -1;
        if (lamp < 0 || lamp >= MAX_LAMPS) return;

        // 1. Bersihkan memori struct sebelum ditimpa agar tidak ada data hantu
        memset(&routingTable[lamp], 0, sizeof(LampRoute));

        // 2. Terapkan konfigurasi baru
        routingTable[lamp].assigned = true;
        strlcpy(routingTable[lamp].role, doc["role"] | "", sizeof(routingTable[lamp].role));
        routingTable[lamp].nodeId = doc["node"] | 0;
        routingTable[lamp].pin = doc["pin"] | 0;
        routingTable[lamp].groupId = doc["group"] | 0;
        saveRoutes();
        sendLampMapResp(mac, lamp);

        // 3. Minta node aktuator terkait untuk lapor status riil terbarunya
        JsonDocument reqDoc;
        reqDoc["type"] = "cmd";
        reqDoc["from"] = "gw";
        reqDoc["to"] = routingTable[lamp].role;
        reqDoc["id"] = routingTable[lamp].nodeId;
        reqDoc["cmd"] = "req";
        String reqStr;
        serializeJson(reqDoc, reqStr);
        int idx = findNodeByRoleAndId(routingTable[lamp].role, routingTable[lamp].nodeId);
        if (idx >= 0) enqueueEspNow(nodes[idx].mac, reqStr);

        Serial.printf("[CFG] map lamp %d => %s node %d pin %d group %d\n",
                      lamp, routingTable[lamp].role, routingTable[lamp].nodeId,
                      routingTable[lamp].pin, routingTable[lamp].groupId);
        return;
    }

    if (cmd == "clear_lamp_map") {
        int lamp = doc["lamp"] | -1;
        if (lamp >= 0 && lamp < MAX_LAMPS) {
            memset(&routingTable[lamp], 0, sizeof(LampRoute));
            saveRoutes();
            sendLampMapResp(mac, lamp);
            Serial.printf("[CFG] clear map lamp %d\n", lamp);
        }
        return;
    }

    if (cmd == "get_lamp_map") {
        sendLampMapResp(mac, doc["lamp"] | -1);
        return;
    }

    if (cmd == "list_nodes") {
        sendNodeListResp(mac);
        return;
    }

    if (cmd == "pair_rf_channel") {
        String role = doc["role"] | "";
        int nodeId = doc["node"] | -1;
        int ch = doc["ch"] | -1;
        int lamp = doc["lamp"] | -1;

        if (role == "" && lamp >= 0 && lamp < MAX_LAMPS && routingTable[lamp].assigned) {
            role = routingTable[lamp].role;
            nodeId = routingTable[lamp].nodeId;
            ch = routingTable[lamp].pin;
        }

        if (role == "" || nodeId < 0 || ch < 0) return;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = role;
        d["id"] = nodeId;
        d["cmd"] = "pair";
        d["p"] = ch;

        bool ok = kirimCmdActuator(role.c_str(), nodeId, d);

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "pair_rf_channel";
        resp["ok"] = ok;
        resp["role"] = role;
        resp["node"] = nodeId;
        resp["ch"] = ch;
        kirimCfgRespKeLCD(mac, resp);

        Serial.printf("[CFG] pair_rf_channel %s %d ch %d\n", role.c_str(), nodeId, ch);
        return;
    }

    if (cmd == "unpair_rf_channel") {
        String role = doc["role"] | "";
        int nodeId = doc["node"] | -1;
        int ch = doc["ch"] | -1;
        int lamp = doc["lamp"] | -1;

        if (role == "" && lamp >= 0 && lamp < MAX_LAMPS && routingTable[lamp].assigned) {
            role = routingTable[lamp].role;
            nodeId = routingTable[lamp].nodeId;
            ch = routingTable[lamp].pin;
        }

        if (role == "" || nodeId < 0 || ch < 0) return;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = role;
        d["id"] = nodeId;
        d["cmd"] = "unpair";
        d["ch"] = ch;

        bool ok = kirimCmdActuator(role.c_str(), nodeId, d);

        int removed = clearRfRoutesByMirror(role.c_str(), nodeId, ch, true);

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "unpair_rf_channel";
        resp["ok"] = ok;
        resp["role"] = role;
        resp["node"] = nodeId;
        resp["ch"] = ch;
        resp["removedRoutes"] = removed;
        kirimCfgRespKeLCD(mac, resp);

        Serial.printf("[CFG] unpair_rf_channel %s %d ch %d, rfRoutes removed=%d\n",
                    role.c_str(), nodeId, ch, removed);
        return;
    }

    if (cmd == "unpair_rf_all") {
        String role = doc["role"] | "";
        int nodeId = doc["node"] | -1;
        int lamp = doc["lamp"] | -1;

        if (role == "" && lamp >= 0 && lamp < MAX_LAMPS && routingTable[lamp].assigned) {
            role = routingTable[lamp].role;
            nodeId = routingTable[lamp].nodeId;
        }

        if (role == "" || nodeId < 0) return;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = role;
        d["id"] = nodeId;
        d["cmd"] = "unpair_all";

        bool ok = kirimCmdActuator(role.c_str(), nodeId, d);

        int removed = clearRfRoutesByMirror(role.c_str(), nodeId, -1, false);

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "unpair_rf_all";
        resp["ok"] = ok;
        resp["role"] = role;
        resp["node"] = nodeId;
        resp["removedRoutes"] = removed;
        kirimCfgRespKeLCD(mac, resp);

        Serial.printf("[CFG] unpair_rf_all %s %d, rfRoutes removed=%d\n",
                    role.c_str(), nodeId, removed);
        return;
    }

    if (cmd == "unpair_rf_global") {
        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = "all";
        d["id"] = 0;
        d["cmd"] = "unpair_all";

        String msg;
        serializeJson(d, msg);

        for (int i = 0; i < nodeCount; i++) {
            if (!nodes[i].active || isDisplayRole(nodes[i].role)) continue;
            enqueueEspNow(nodes[i].mac, msg);
            vTaskDelay(pdMS_TO_TICKS(50));
        }

        memset(rfRoutes, 0, sizeof(rfRoutes));
        saveRfRoutes();

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "unpair_rf_global";
        resp["ok"] = true;
        kirimCfgRespKeLCD(mac, resp);

        Serial.println("[CFG] unpair_rf_global: Seluruh memori RF sistem dihapus");
        return;
    }

    if (cmd == "unpair_rf_master") {
        String role = doc["role"] | "";
        int nodeId = doc["node"] | -1;

        if (role == "" || nodeId < 0) return;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = role;
        d["id"] = nodeId;
        d["cmd"] = "unpair_master";

        bool ok = kirimCmdActuator(role.c_str(), nodeId, d);

        int removed = clearRfRoutesByMirror(role.c_str(), nodeId, -1, false);

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "unpair_rf_master";
        resp["ok"] = ok;
        resp["role"] = role;
        resp["node"] = nodeId;
        resp["removedRoutes"] = removed;
        kirimCfgRespKeLCD(mac, resp);

        Serial.printf("[CFG] unpair_rf_master %s %d, rfRoutes removed=%d\n",
                    role.c_str(), nodeId, removed);
        return;
    }

    if (cmd == "reset_node") {
        String role = doc["role"] | "";
        int nodeId = doc["node"] | -1;
        int lamp = doc["lamp"] | -1;

        if (role == "" && lamp >= 0 && lamp < MAX_LAMPS && routingTable[lamp].assigned) {
            role = routingTable[lamp].role;
            nodeId = routingTable[lamp].nodeId;
        }

        if (role == "" || nodeId < 0) return;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = role;
        d["id"] = nodeId;
        d["cmd"] = "reset";

        bool ok = kirimCmdActuator(role.c_str(), nodeId, d);

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "reset_node";
        resp["ok"] = ok;
        resp["role"] = role;
        resp["node"] = nodeId;
        kirimCfgRespKeLCD(mac, resp);

        Serial.printf("[CFG] reset_node %s %d\n", role.c_str(), nodeId);
        return;
    }

    if (cmd == "factory_reset_node") {
        String role = doc["role"] | "";
        int nodeId = doc["node"] | -1;
        int lamp = doc["lamp"] | -1;

        if (role == "" && lamp >= 0 && lamp < MAX_LAMPS && routingTable[lamp].assigned) {
            role = routingTable[lamp].role;
            nodeId = routingTable[lamp].nodeId;
        }

        if (role == "" || nodeId < 0) return;

        JsonDocument d;
        d["type"] = "cmd";
        d["from"] = "gw";
        d["to"] = role;
        d["id"] = nodeId;
        d["cmd"] = "factory_reset";

        bool ok = kirimCmdActuator(role.c_str(), nodeId, d);

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "factory_reset_node";
        resp["ok"] = ok;
        resp["role"] = role;
        resp["node"] = nodeId;
        kirimCfgRespKeLCD(mac, resp);

        Serial.printf("[CFG] factory_reset_node %s %d\n", role.c_str(), nodeId);
        return;
    }

    if (cmd == "start_pairing") {
        startPairingMode();

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "pairing";
        resp["active"] = true;
        resp["timeout"] = PAIRING_DURATION;

        kirimCfgRespKeLCD(mac, resp);
        Serial.println("[CFG] Pairing mode AKTIF dari LCD");
        return;
    }

    if (cmd == "stop_pairing") {
        stopPairingMode();

        JsonDocument resp;
        resp["type"] = "cfg_resp";
        resp["resp"] = "pairing";
        resp["active"] = false;
        resp["timeout"] = 0;

        kirimCfgRespKeLCD(mac, resp);
        Serial.println("[CFG] Pairing mode NONAKTIF dari LCD");
        return;
    }

    if (cmd == "get_rf_route") {
        sendRfRouteResp(mac, doc["index"] | -1);
        return;
    }

    if (cmd == "clear_rf_route") {
        int index = doc["index"] | -1;
        if (index >= 0 && index < MAX_RF_ROUTES) {
            memset(&rfRoutes[index], 0, sizeof(RfRoute));
            saveRfRoutes();
            sendRfRouteResp(mac, index);
        }
        return;
    }

    if (cmd == "map_rf") {
        int index = doc["index"] | -1;
        if (index < 0 || index >= MAX_RF_ROUTES) return;

        rfRoutes[index].used = doc["used"] | true;
        rfRoutes[index].code = doc["code"] | 0;
        rfRoutes[index].targetType = doc["targetType"] | 0;
        rfRoutes[index].targetId = doc["targetId"] | 0;
        rfRoutes[index].value = doc["value"] | 0;
        rfRoutes[index].mode = doc["mode"] | RF_GW_ONLY;
        strlcpy(rfRoutes[index].mirrorRole, doc["mirrorRole"] | "", sizeof(rfRoutes[index].mirrorRole));
        rfRoutes[index].mirrorNode = doc["mirrorNode"] | 0;
        rfRoutes[index].mirrorPin = doc["mirrorPin"] | 0;

        saveRfRoutes();
        sendRfRouteResp(mac, index);

        Serial.printf("[CFG] RF route %d saved, code=%lu\n",
                    index, (unsigned long)rfRoutes[index].code);
        return;
    }
}

void handlePairOkFromNode(JsonDocument &doc) {
    String fromRole = doc["from"] | "";
    int nodeId = doc["id"] | -1;
    int ch = doc["ch"] | -1;
    uint32_t code = doc["code"] | 0;

    if (fromRole.length() == 0 || nodeId < 0 || ch < 0 || code == 0) {
        Serial.println("[GW-RF] pair_ok tidak lengkap");
        return;
    }

    int matchedLamp = -1;
    int matchedGroup = -1;

    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!routingTable[i].assigned) continue;
        if (String(routingTable[i].role) == fromRole &&
            routingTable[i].nodeId == nodeId &&
            routingTable[i].pin == ch) {
            matchedLamp = i;
            matchedGroup = routingTable[i].groupId;
            break;
        }
    }

    if (matchedLamp < 0) {
        Serial.printf("[GW-RF] pair_ok diterima tapi lamp tidak ditemukan: %s %d ch %d\n",
                      fromRole.c_str(), nodeId, ch);
        return;
    }

    int slot = -1;
    for (int i = 0; i < MAX_RF_ROUTES; i++) {
        if (!rfRoutes[i].used) {
            slot = i;
            break;
        }
    }

    if (slot < 0) {
        Serial.println("[GW-RF] rfRoutes penuh");
        return;
    }

    rfRoutes[slot].used = true;
    rfRoutes[slot].code = code;
    rfRoutes[slot].targetType = 1;       // RF_LAMP
    rfRoutes[slot].targetId = matchedLamp;
    rfRoutes[slot].value = 254;          // default toggle/on, sesuaikan desainmu
    rfRoutes[slot].mode = 1;             // RF_GW_ONLY atau sesuai kebutuhan
    strlcpy(rfRoutes[slot].mirrorRole, fromRole.c_str(), sizeof(rfRoutes[slot].mirrorRole));
    rfRoutes[slot].mirrorNode = nodeId;
    rfRoutes[slot].mirrorPin = ch;

    saveRfRoutes();

    Serial.printf("[GW-RF] Auto-map RF code=%lu -> lamp=%d (%s %d ch %d)\n",
                  (unsigned long)code,
                  matchedLamp,
                  fromRole.c_str(),
                  nodeId,
                  ch);
}

void prosesPesanMasuk(const uint8_t *mac, const char *jsonStr) {

    JsonDocument doc;
    if (deserializeJson(doc, jsonStr) != DeserializationError::Ok) return;

    Serial.println("[GW-RX] " + String(jsonStr));

    tambahPeerESPNow(mac);

    if (doc["hello"] == true) {
        const char* role = doc["role"].is<const char*>() ? doc["role"].as<const char*>() : "";
        int nodeId = doc["node"] | 0;

        bool allowRegister = false;

        if (strcmp(role, "lcd") == 0) {
            allowRegister = true;
        } else if (isPairingMode || isKnownNode(mac)) {
            allowRegister = true;
        }

        if (allowRegister) {
            registerOrUpdateNode(mac, role, nodeId);

            int finalIdx = findNodeByMac(mac);
            if (finalIdx < 0) {
                logVerbose("[GW-RX] " + String(decrypted_buffer));
                return;
            }

            JsonDocument reqDoc;
            reqDoc["type"] = "cmd";
            reqDoc["from"] = "gw";
            reqDoc["to"] = nodes[finalIdx].role;
            reqDoc["id"] = nodes[finalIdx].nodeId;
            reqDoc["cmd"] = "req";

            String reqStr;
            serializeJson(reqDoc, reqStr);
            enqueueEspNow(mac, reqStr);

            logHello("[GW] Hello accepted: " + String(role) + " " + String(nodeId));
        } else {
            logHello("[GW] Hello ignored: " + String(role) + " " + String(nodeId));
        }

        return;
    }

    if (doc.containsKey("ack")) {
        hapusPendingByAck(doc["ack"] | 0, mac);
        return;
    }

    if (doc.containsKey("id_ack")) {
        uint16_t incomingId = doc["id_ack"] | 0;

        JsonDocument ackDoc;
        ackDoc["ack"] = incomingId;
        String ackStr;
        serializeJson(ackDoc, ackStr);

        Serial.printf("[GW] Kirim ACK id=%u\n", incomingId);
        enqueueEspNow(mac, ackStr);
    }

    String tipe = doc["type"] | "";

    if (tipe == "cfg") {
        Serial.println("[GW] Terima CFG dari LCD");
        prosesConfigDariLCD(mac, doc);
        return;
    }

    if (doc["cmd"] == "lamp") {
        int lampId = doc["id"] | doc["lamp"] | -1;
        int val = (doc["v"] | (doc["x"] | 0));
        if (lampId >= 0 && lampId < MAX_LAMPS && routingTable[lampId].assigned) {
            routingTable[lampId].lastState = val;
            kontrolLampuVirtual(lampId, val, true);
        }
        return;
    }

    if (doc["cmd"] == "grup" || doc["cmd"] == "group") {
        int gId = doc["id"] | doc["group"] | -1;
        int val = (doc["v"] | (doc["x"] | 0));
        if (gId >= 0 && gId < MAX_GROUPS) kontrolGrupLampu(gId, val);
        return;
    }

    if (doc["cmd"] == "slider_kamar") {
        int sliderId = doc["id"] | -1;
        int val = doc["v"] | 0;
        kontrolSliderKamar(sliderId, val);
        return;
    }

    if (doc["event"] == "pair_ok") {
        handlePairOkFromNode(doc);
        return;
    }

    if (tipe == "status") {
        prosesStatusNode(mac, doc);
        return;
    }

    
}

// =====================================================
// MQTT INPUT
// =====================================================
void handleMqttMapLamp(int lampId, const String &action, const String &payload) {
    if (lampId < 0 || lampId >= MAX_LAMPS) return;
    if (action == "set") {
        JsonDocument d;
        if (deserializeJson(d, payload) != DeserializationError::Ok) return;
        routingTable[lampId].assigned = d["assigned"] | true;
        strlcpy(routingTable[lampId].role, d["role"] | "", sizeof(routingTable[lampId].role));
        routingTable[lampId].nodeId = d["node"] | 0;
        routingTable[lampId].pin = d["pin"] | 0;
        routingTable[lampId].groupId = d["group"] | 0;
        saveRoutes(); publishLampMapMqtt(lampId);
        Serial.printf("[MQTT-MAP] lamp %d => %s %d pin %d\n", lampId, routingTable[lampId].role, routingTable[lampId].nodeId, routingTable[lampId].pin);
    } else if (action == "get") publishLampMapMqtt(lampId);
    else if (action == "clear") {
        memset(&routingTable[lampId], 0, sizeof(LampRoute));
        saveRoutes(); publishLampMapMqtt(lampId);
    }
}

void handleMqttMapRf(int index, const String &action, const String &payload) {
    if (index < 0 || index >= MAX_RF_ROUTES) return;
    if (action == "set") {
        JsonDocument d;
        if (deserializeJson(d, payload) != DeserializationError::Ok) return;
        rfRoutes[index].used = d["used"] | true;
        rfRoutes[index].code = d["code"] | 0;
        rfRoutes[index].targetType = d["targetType"] | 0;
        rfRoutes[index].targetId = d["targetId"] | 0;
        rfRoutes[index].value = d["value"] | 0;
        rfRoutes[index].mode = d["mode"] | RF_GW_ONLY;
        strlcpy(rfRoutes[index].mirrorRole, d["mirrorRole"] | "", sizeof(rfRoutes[index].mirrorRole));
        rfRoutes[index].mirrorNode = d["mirrorNode"] | 0;
        rfRoutes[index].mirrorPin = d["mirrorPin"] | 0;
        saveRfRoutes(); publishRfRouteMqtt(index);
    } else if (action == "get") publishRfRouteMqtt(index);
    else if (action == "clear") {
        memset(&rfRoutes[index], 0, sizeof(RfRoute));
        saveRfRoutes(); publishRfRouteMqtt(index);
    }
}

void prosesMqttMasuk(const String &topic, const String &payload) {
    String prefix = String(MQTT_BASE_TOPIC) + "/" + MQTT_CMD_TOPIC + "/";
    if (!topic.startsWith(prefix)) {
        if (topic == "home/cmd/gateway/factory_reset_all") { // This is a special case outside the normal prefix
            broadcastFactoryResetAll(); vTaskDelay(pdMS_TO_TICKS(1000)); factoryResetGatewayLocal(); vTaskDelay(pdMS_TO_TICKS(500)); ESP.restart();
        }
        return;
    }
    
    String suffix = topic.substring(prefix.length());
    int value = 0;

    if (suffix.startsWith("map/lamp/")) handleMqttMapLamp(suffix.substring(9, suffix.indexOf('/', 9)).toInt(), suffix.substring(suffix.indexOf('/', 9) + 1), payload);
    else if (suffix.startsWith("map/rf/")) handleMqttMapRf(suffix.substring(7, suffix.indexOf('/', 7)).toInt(), suffix.substring(suffix.indexOf('/', 7) + 1), payload);
    if (suffix.startsWith("lamp/") && suffix.endsWith("/set")) {
        int lampId = suffix.substring(5, suffix.length() - 4).toInt();
        if (parseValueFromPayload(payload, value) && lampId >= 0 && lampId < MAX_LAMPS && routingTable[lampId].assigned) {
            routingTable[lampId].lastState = value; kontrolLampuVirtual(lampId, value, false);
        }
    }
    else if (suffix.startsWith("group/") && suffix.endsWith("/set")) {
        int groupId = suffix.substring(6, suffix.length() - 4).toInt();
        if (parseValueFromPayload(payload, value) && groupId >= 0 && groupId < MAX_GROUPS) kontrolGrupLampu(groupId, value);
    }
    else if (suffix.startsWith("scene/") && suffix.endsWith("/run")) {
        int sceneId = suffix.substring(6, suffix.length() - 4).toInt();
        startScene(sceneId);
    }
}

void handleButtonGPIO0() {
    static bool lastBtn = HIGH;
    static uint32_t pressMs = 0;

    bool nowBtn = digitalRead(0);

    if (lastBtn == HIGH && nowBtn == LOW) {
        pressMs = millis();
    }

    if (lastBtn == LOW && nowBtn == HIGH) {
        uint32_t dur = millis() - pressMs;

        // short press = start pairing
        if (dur > 50 && dur < 2000) {
            startPairingMode();
            Serial.println("[GW] Pairing mode AKTIF dari GPIO0");
        }

        // long press = stop pairing, atau bisa factory reset kalau mau
        if (dur >= 2000 && dur < 6000) {
            stopPairingMode();
            Serial.println("[GW] Pairing mode NONAKTIF dari GPIO0");
        }
    }

    lastBtn = nowBtn;
}

// =====================================================
// TASK CALLBACKS
// =====================================================
void tCb_wifiCheck() {
    if (WiFi.status() == WL_CONNECTED) {
        if (WiFi.channel() != currentWifiChannel && WiFi.channel() != 0) {
            currentWifiChannel = WiFi.channel();
            // Hapus paksa dan re-add semua peer hanya saat channel Router berubah
            if (esp_now_is_peer_exist(broadcastMac)) esp_now_del_peer(broadcastMac);
            tambahPeerESPNow(broadcastMac);
            for (int i = 0; i < nodeCount; i++) {
                if (esp_now_is_peer_exist(nodes[i].mac)) esp_now_del_peer(nodes[i].mac);
                tambahPeerESPNow(nodes[i].mac);
            }
        }
        if (!mqttClient.connected()) mqttClient.connect();
    } else {
        WiFi.reconnect();
    }

    if (isPairingMode && millis() > pairingEndTime) {
        stopPairingMode();
        logGw("[SYS] PAIRING SELESAI");
    }
}

void tCb_timeSync() {
    struct tm timeinfo;
    if (getLocalTime(&timeinfo)) {
        char timeStr[10];
        char dateStr[20];
        strftime(timeStr, sizeof(timeStr), "%H:%M", &timeinfo);
        strftime(dateStr, sizeof(dateStr), "%d %b %Y", &timeinfo);
        JsonDocument d;
        d["type"] = "time";
        d["jam"] = timeStr;
        d["tgl"] = dateStr;
        String msg;
        serializeJson(d, msg);
        kirimKeSemuaLCD(msg);
    }
}

void tCb_beacon() {
    enqueueEspNow(broadcastMac, "{\"gw\":true}");
}

void tCb_processAck() {
    for (int i = 0; i < pendingCount; i++) {
        if (millis() - pending[i].lastSend > 500) { // 500ms: margin cukup untuk AES+scheduling
            if (pending[i].retry >= 5) {
                Serial.printf("[GW] Pending timeout id=%u\n", pending[i].id);
                for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
                pendingCount--;
                i--;
                continue;
            }
            // Retry ke antrian yang sesuai prioritas aslinya
            if (pending[i].highPriority) enqueueEspNowHigh(pending[i].mac, String(pending[i].msg));
            else                          enqueueEspNow(pending[i].mac, String(pending[i].msg));
            pending[i].lastSend = millis();
            pending[i].retry++;
            Serial.printf("[GW] Retry id=%u (%u) [%s]\n",
                pending[i].id, pending[i].retry,
                pending[i].highPriority ? "HIGH" : "NORMAL");
            break;
        }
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

void cryptoRxTask(void *pv) {
    RxItem item;
    AppMsg appMsg;
    for (;;) {
        if (xQueueReceive(recvQueue, &item, portMAX_DELAY) == pdPASS) {
            uint8_t dec[256];
            memset(dec, 0, sizeof(dec));
            for (int i = 0; i < item.len; i += 16) aes128.decryptBlock(dec + i, item.data + i);
            int safeLen = min(item.len, 255);
            dec[safeLen] = '\0';
            
            memcpy(appMsg.mac, item.mac, 6);
            strcpy(appMsg.jsonStr, (char*)dec);
            xQueueSend(appRecvQueue, &appMsg, 0);
        }
    }
}

void tCb_processInbox() {
    int maxProcess = 12;
    AppMsg msg;
    while (maxProcess-- && xQueueReceive(appRecvQueue, &msg, 0) == pdPASS) {
        prosesPesanMasuk(msg.mac, msg.jsonStr);
    }
}

void tCb_processMqttInbox() {
    while (mqttInboxTail != mqttInboxHead) {
        String topic = mqttInbox[mqttInboxTail].topic;
        String payload = mqttInbox[mqttInboxTail].payload;
        mqttInboxTail = (mqttInboxTail + 1) % MQTT_INBOX_SIZE;

        Serial.println("[MQTT-RX] " + topic + " => " + payload);

        if (topic == "home/cmd/gateway/pair/start") {
            startPairingMode();
            continue;
        }

        if (topic == "home/cmd/gateway/pair/stop") {
            stopPairingMode();
            continue;
        }

        prosesMqttMasuk(topic, payload);
    }
}

void tCb_mqttReconnect() { mqttClient.connect(); }

void tCb_processRfQueue() {
    RfEvent ev;
    int maxProcess = 4;
    while (maxProcess-- && xQueueReceive(rfQueue, &ev, 0) == pdPASS) {
        Serial.printf("[RF-QUEUE] code=%lu\n", (unsigned long)ev.code);
        processRfCode(ev.code);
    }
}

void tCb_sceneEngine() {
    if (!runningScene.active) return;
    if (millis() < runningScene.nextStepAt) return;

    int foundCount = 0;
    for (int i = 0; i < MAX_SCENE_STEPS; i++) {
        if (sceneSteps[i].used && sceneSteps[i].sceneId == runningScene.sceneId) {
            if (foundCount == runningScene.stepCursor) {
                int lampId = sceneSteps[i].lampId;
                if (lampId >= 0 && lampId < MAX_LAMPS && routingTable[lampId].assigned) {
                    routingTable[lampId].lastState = sceneSteps[i].value;
                    kontrolLampuVirtual(lampId, sceneSteps[i].value, true);
                }
                runningScene.stepCursor++;
                runningScene.nextStepAt = millis() + sceneSteps[i].delayMs;
                return;
            }
            foundCount++;
        }
    }
    runningScene.active = false;
    Serial.printf("[SCENE] finish %u\n", runningScene.sceneId);
}

void tCb_syncLcd() {
    // lamp sync
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (!routingTable[i].assigned) continue;
        if (cachedLampSync[i] != routingTable[i].lastState) {
            cachedLampSync[i] = routingTable[i].lastState;
            JsonDocument sync;
            sync["type"] = "sync_lamp";
            sync["id"] = i;
            sync["v"] = routingTable[i].lastState > 0 ? 1 : 0;
            String msg;
            serializeJson(sync, msg);
            kirimKeSemuaLCD(msg);
        }
    }

    // group sync
    for (int g = 0; g < MAX_GROUPS; g++) {
        bool hasLamps = false;
        bool allOn = true;
        for (int i = 0; i < MAX_LAMPS; i++) {
            if (routingTable[i].assigned && routingTable[i].groupId == g) {
                hasLamps = true;
                if (routingTable[i].lastState == 0) { allOn = false; break; }
            }
        }
        int targetVal = (hasLamps && allOn) ? 1 : 0;
        if (cachedGroupSync[g] != targetVal) {
            cachedGroupSync[g] = targetVal;
            JsonDocument sync;
            sync["type"] = "sync_grup";
            sync["id"] = g;
            sync["v"] = targetVal;
            String msg;
            serializeJson(sync, msg);
            kirimKeSemuaLCD(msg);
        }
    }

    // room slider - master zone (groups 3,4)
    int masterSlider = 0;
    bool hasMaster = false;
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (routingTable[i].assigned && (routingTable[i].groupId == 3 || routingTable[i].groupId == 4)) {
            hasMaster = true;
            if (routingTable[i].lastState > masterSlider) masterSlider = routingTable[i].lastState;
        }
    }
    if (!hasMaster || cachedGroupSync[3] == 0 || cachedGroupSync[4] == 0) masterSlider = 0;
    if (cachedRoomSlider[0] != masterSlider) {
        cachedRoomSlider[0] = masterSlider;
        JsonDocument sync;
        sync["type"] = "sync_slider";
        sync["zone"] = 1;
        sync["v"] = masterSlider;
        String msg;
        serializeJson(sync, msg);
        kirimKeSemuaLCD(msg);
    }

    // room slider - guest zone (groups 5,6)
    int guestSlider = 0;
    bool hasGuest = false;
    for (int i = 0; i < MAX_LAMPS; i++) {
        if (routingTable[i].assigned && (routingTable[i].groupId == 5 || routingTable[i].groupId == 6)) {
            hasGuest = true;
            if (routingTable[i].lastState > guestSlider) guestSlider = routingTable[i].lastState;
        }
    }
    if (!hasGuest || cachedGroupSync[5] == 0 || cachedGroupSync[6] == 0) guestSlider = 0;
    if (cachedRoomSlider[1] != guestSlider) {
        cachedRoomSlider[1] = guestSlider;
        JsonDocument sync;
        sync["type"] = "sync_slider";
        sync["zone"] = 2;
        sync["v"] = guestSlider;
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
    delay(1000);
    Serial.println("[SYS] Gateway headless boot");

    memset(cachedLampSync, -1, sizeof(cachedLampSync));
    memset(cachedGroupSync, -1, sizeof(cachedGroupSync));
    cachedRoomSlider[0] = -1;
    cachedRoomSlider[1] = -1;

    sendQueueHigh = xQueueCreate(24, sizeof(QueueItem)); // HIGH: cmd aktuator
    sendQueue     = xQueueCreate(40, sizeof(QueueItem)); // NORMAL: sync, beacon, cfg_resp
    recvQueue     = xQueueCreate(30, sizeof(RxItem));
    appRecvQueue  = xQueueCreate(30, sizeof(AppMsg));
    rfQueue       = xQueueCreate(24, sizeof(RfEvent));

    // Pindahkan urusan radio & enkripsi sepenuhnya ke CORE 0 (PRO_CPU)
    xTaskCreatePinnedToCore(processSendQueue, "TxTask", 4096, NULL, 2, NULL, 0);
    xTaskCreatePinnedToCore(cryptoRxTask, "CryptoRx", 4096, NULL, 2, NULL, 0);
    xTaskCreatePinnedToCore(RF_Task, "RFTask", 4096, NULL, 10, NULL, 0);

    pinMode(0, INPUT_PULLUP);

    connectWiFi();
    configTime(gmtOffset_sec, daylightOffset_sec, ntpServer);
    aes128.setKey(aesKey, 16);

    easyEspNow.begin(ch, WIFI_IF_STA, 1, true);
    easyEspNow.onDataReceived(onReceive);
    esp_now_register_send_cb(onGwSendCb); // Daftarkan hardware flow control

    tambahPeerESPNow(broadcastMac);

    loadNodes();
    printNodeRegistry();
    loadRoutes();
    loadRfRoutes();
    loadScenes();
    seedDefaultRfRoutesIfEmpty();
    seedDefaultScenesIfEmpty();

    mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
    mqttClient.onConnect(onMqttConnect);
    mqttClient.onDisconnect(onMqttDisconnect);
    mqttClient.onMessage(onMqttMessage);

    Serial.println("[SYS] Gateway headless siap");
}

void loop() {
    runner.execute();
    handleButtonGPIO0();
}
