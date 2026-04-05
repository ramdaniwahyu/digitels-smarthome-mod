#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <PubSubClient.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <SerialCommands.h>
#include <Preferences.h>
#include "../include/config.h"

// ==============================
// GLOBAL
// ==============================
int CURRENT_LOG_LEVEL = 2;
AES128 aes128;
Preferences prefs;

WiFiClient espClient;
PubSubClient mqtt(espClient);

static char decrypted_buffer[256]; // Buffer diperbesar
uint16_t msgCounter = 0;

struct NodeEntry { uint8_t mac[6]; };
struct NodeState { int value[10]; }; 

NodeEntry nodes[MAX_NODE];
NodeState nodeState[MAX_NODE];
int nodeCount = 0;

#define MAX_PENDING 20 
struct PendingCmd {
    uint16_t id;
    uint8_t mac[6];
    String msg;
    uint32_t lastSend;
    uint8_t retry;
};

PendingCmd pending[MAX_PENDING];
int pendingCount = 0;

struct MqttItem {
    String topic;
    String payload;
};

#define MQTT_QUEUE_SIZE 50
MqttItem mqttQueue[MQTT_QUEUE_SIZE];
volatile int mqttHead = 0, mqttTail = 0;
char serial_buffer[256];
SerialCommands serial_commands(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");

// ==============================
// FUNGSI DASAR
// ==============================
void connectWiFi() {
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    while (WiFi.status() != WL_CONNECTED) { delay(300); }
    esp_wifi_set_ps(WIFI_PS_NONE);
}

void connectMQTT() {
    static uint32_t lastMqttRetry = 0;
    if (mqtt.connected()) return;
    if (millis() - lastMqttRetry < 5000) return;
    
    lastMqttRetry = millis();
    String clientId = "GW_SmartHome_" + String(random(0xffff), HEX);
    
    if (mqtt.connect(clientId.c_str())) {
        String topic = String(MQTT_BASE_TOPIC) + "/" + MQTT_CMD_TOPIC + "/#";
        mqtt.subscribe(topic.c_str());
        Serial.print("[MQTT] Terhubung sebagai: ");
        Serial.println(clientId);
    }
}

void saveNode(uint8_t *mac) {
    for (int i = 0; i < nodeCount; i++) {
        if (memcmp(nodes[i].mac, mac, 6) == 0) return; 
    }
    if (nodeCount >= MAX_NODE) return;
    
    memcpy(nodes[nodeCount].mac, mac, 6);
    prefs.begin("nodes", false);
    char key[10];
    sprintf(key, "n%d", nodeCount);
    prefs.putBytes(key, mac, 6);
    nodeCount++;
    prefs.putUInt("count", nodeCount);
    prefs.end();
    easyEspNow.addPeer(mac);
}

void loadNodes() {
    prefs.begin("nodes", true);
    nodeCount = prefs.getUInt("count", 0);
    if (nodeCount > MAX_NODE) nodeCount = MAX_NODE;
    for (int i = 0; i < nodeCount; i++) {
        char key[10];
        sprintf(key, "n%d", i);
        prefs.getBytes(key, nodes[i].mac, 6);
        easyEspNow.addPeer(nodes[i].mac);
    }
    prefs.end();
}

void kirimJson(uint8_t *mac, String msg) {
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

void kirimDenganAck(uint8_t *mac, String msg) {
    JsonDocument doc;
    deserializeJson(doc, msg);
    uint16_t id = msgCounter++;
    doc["id"] = id;
    String newMsg;
    serializeJson(doc, newMsg);
    kirimJson(mac, newMsg);
    
    if (pendingCount < MAX_PENDING) {
        pending[pendingCount].id = id;
        memcpy(pending[pendingCount].mac, mac, 6);
        pending[pendingCount].msg = newMsg;
        pending[pendingCount].lastSend = millis();
        pending[pendingCount].retry = 0;
        pendingCount++;
    }
}

void kirimSemuaDenganAck(String msg) {
    for (int i = 0; i < nodeCount; i++) kirimDenganAck(nodes[i].mac, msg);
}

void processAck() {
    for (int i = 0; i < pendingCount; i++) {
        if (millis() - pending[i].lastSend > 500) { 
            if (pending[i].retry >= 3) {
                for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
                pendingCount--;
                i--;
                continue;
            }
            kirimJson(pending[i].mac, pending[i].msg);
            pending[i].lastSend = millis();
            pending[i].retry++;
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

void processMQTTQueue() {
    if (!mqtt.connected()) return;
    int maxSend = 3; 
    while (mqttTail != mqttHead && maxSend--) {
        // Menggunakan mode Retain (true)
        mqtt.publish(mqttQueue[mqttTail].topic.c_str(), mqttQueue[mqttTail].payload.c_str(), true);
        mqttTail = (mqttTail + 1) % MQTT_QUEUE_SIZE;
    }
}

// ==============================
// SERIAL COMMAND HANDLERS
// ==============================
void cmd_set(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next(); char *pin = s->Next(); char *val = s->Next();
    if (!role || !id || !pin || !val) return;
    JsonDocument d; d["cmd"] = "set"; d["role"] = role; d["node"] = atoi(id); d["p"] = atoi(pin); d["v"] = atoi(val);
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_multi(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next();
    if (!role || !id) return;
    JsonDocument d; d["cmd"] = "multi"; d["role"] = role; d["node"] = atoi(id);
    int count = 0; char *arg; JsonArray arr = d["ch"].to<JsonArray>();
    while ((arg = s->Next()) != NULL && count < 10) { arr.add(atoi(arg)); count++; }
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_all(SerialCommands *s) {
    char *role = s->Next(); char *val = s->Next();
    if (!role || !val) return;
    JsonDocument d; d["cmd"] = "all"; d["role"] = role; d["v"] = atoi(val);
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_pair(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next(); char *ch = s->Next();
    if (!role || !id || !ch) return;
    JsonDocument d; d["cmd"] = "pair_start"; d["role"] = role; d["node"] = atoi(id); d["ch"] = atoi(ch);
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_unpair(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next(); char *ch = s->Next();
    if (!role || !id || !ch) return;
    JsonDocument d; d["cmd"] = "unpair"; d["role"] = role; d["node"] = atoi(id); d["ch"] = atoi(ch);
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_unpair_all(SerialCommands *s) {
    char *role = s->Next(); if (!role) return;
    JsonDocument d; d["cmd"] = "unpair_all"; d["role"] = role;
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_unpair_master(SerialCommands *s) {
    char *role = s->Next(); if (!role) return;
    JsonDocument d; d["cmd"] = "unpair_master"; d["role"] = role;
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_reset(SerialCommands *s) {
    char *role = s->Next();
    JsonDocument d; d["cmd"] = "reset"; d["role"] = role ? role : "all";
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_req(SerialCommands *s) {
    char *role = s->Next();
    JsonDocument d; d["cmd"] = "req"; d["role"] = role ? role : "all";
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

// ==============================
// RECEIVE & CALLBACK
// ==============================
void onReceive(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *) {
    uint8_t dec[256]; 
    memset(dec, 0, sizeof(dec));

    if (len <= 0 || len > 256 || len % 16 != 0) return;

    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    int safeLen = min(len, 255);
    memcpy(decrypted_buffer, dec, safeLen);
    decrypted_buffer[safeLen] = '\0';

    JsonDocument doc;
    if (deserializeJson(doc, decrypted_buffer) != DeserializationError::Ok) {
        Serial.println("[DEBUG] Gagal baca JSON.");
        return;
    }

    saveNode((uint8_t*)mac);

    if (doc["hello"] == true) {
        kirimJson((uint8_t*)mac, "{\"cmd\":\"req\"}");
        return;
    }

    if (doc["ack"]) {
        uint16_t id = doc["ack"];
        for (int i = 0; i < pendingCount; i++) {
            if (pending[i].id == id) {
                for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
                pendingCount--;
                break;
            }
        }
        return;
    }

    // TERUSKAN LANGSUNG KE MQTT
    if (doc["ch"]) {
        int nodeId = doc["node"] | -1;
        if (nodeId != -1) {
            String out;
            serializeJson(doc, out); 
            String topic = String(MQTT_BASE_TOPIC) + "/" + MQTT_NODE_TOPIC + "/" + String(nodeId);
            enqueueMQTT(topic, out);
            
            Serial.print("[MQTT] Diteruskan ke broker: ");
            Serial.println(out);
        }
    }
}

void mqttCallback(char* topic, byte* payload, unsigned int length) {
    payload[length] = '\0';
    kirimSemuaDenganAck(String((char*)payload));
}

void setup() {
    Serial.begin(115200);
    Serial.print("MAC GATEWAY ASLI: ");
    Serial.println(WiFi.macAddress());
    
    connectWiFi();
    aes128.setKey(aesKey, 16);
    easyEspNow.begin(ch, WIFI_IF_STA, 1, true);
    easyEspNow.onDataReceived(onReceive);
    loadNodes();
    
    mqtt.setServer(MQTT_BROKER, MQTT_PORT);
    mqtt.setCallback(mqttCallback);
    mqtt.setBufferSize(512);

    serial_commands.AddCommand(new SerialCommand("SET", cmd_set));
    serial_commands.AddCommand(new SerialCommand("MULTI", cmd_multi));
    serial_commands.AddCommand(new SerialCommand("ALL", cmd_all));
    serial_commands.AddCommand(new SerialCommand("PAIR", cmd_pair));
    serial_commands.AddCommand(new SerialCommand("UNPAIR", cmd_unpair));
    serial_commands.AddCommand(new SerialCommand("UNPAIR_ALL", cmd_unpair_all));
    serial_commands.AddCommand(new SerialCommand("UNPAIR_MASTER", cmd_unpair_master));
    serial_commands.AddCommand(new SerialCommand("RESET", cmd_reset));
    serial_commands.AddCommand(new SerialCommand("REQ", cmd_req));

    Serial.println("Gateway Ready");
}

void loop() {
    mqtt.loop();
    processMQTTQueue();
    connectMQTT();
    processAck();
    static uint32_t tBeacon = 0;
    if (millis() - tBeacon > 5000) {
        tBeacon = millis();
        for(int i=0; i<nodeCount; i++) kirimJson(nodes[i].mac, "{\"gw\":true}");
    }
    serial_commands.ReadSerial();
}