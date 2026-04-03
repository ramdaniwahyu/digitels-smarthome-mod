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

// buffer decrypt
static char decrypted_buffer[128];

//MQTT

WiFiClient espClient;
PubSubClient mqtt(espClient);
const char* mqtt_server = "broker.hivemq.com";

// ==============================
// NODE STORAGE (PERSISTENT)
// ==============================
struct NodeEntry {
    uint8_t mac[6];
};

struct NodeState { 
    int value[6];
};

NodeState nodeState[MAX_NODE];
NodeEntry nodes[MAX_NODE];
int nodeCount = 0;

// ==============================
// SEND QUEUE (NON BLOCKING)
// ==============================
struct SendItem {
    uint8_t mac[6];
    uint8_t data[128];
    size_t len;
};

#define QUEUE_SIZE 10
SendItem queue[QUEUE_SIZE];

int qHead = 0;
int qTail = 0;

// ==============================
// SERIAL COMMAND
// ==============================
char serial_buffer[128];
SerialCommands serial_commands(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");

// ==============================
// HELPER: ADD NODE (RAM + FLASH)
// ==============================

void connectMQTT() {
    while (!mqtt.connected()) {
        if (mqtt.connect("gateway")) {
            Serial.println("[MQTT] Connected");

            mqtt.subscribe("smarthome/cmd/#");
        } else {
            delay(2000);
        }
    }
}

void connectWiFi()
{
    Serial.print("[WIFI] Connecting...");

    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASS);

    int retry = 0;

    while (WiFi.status() != WL_CONNECTED) {
        delay(500);
        Serial.print(".");

        if (retry++ > 20) {
            Serial.println("\n[WIFI] Gagal connect, restart...");
            ESP.restart();
        }
    }

    Serial.println("\n[WIFI] Connected!");
    Serial.print("[WIFI] IP: ");
    Serial.println(WiFi.localIP());
}

void saveNode(uint8_t *mac)
{
    // cek sudah ada
    for (int i = 0; i < nodeCount; i++) {
        if (memcmp(nodes[i].mac, mac, 6) == 0)
            return;
    }

    if (nodeCount >= MAX_NODE) return;

    memcpy(nodes[nodeCount].mac, mac, 6);

    prefs.begin("nodes", false);

    char key[10];
    sprintf(key, "n%d", nodeCount);

    prefs.putBytes(key, mac, 6);
    prefs.putUInt("count", nodeCount + 1);

    prefs.end();

    easyEspNow.addPeer(mac);

    Serial.print("[GATEWAY] Node disimpan: ");
    for (int i = 0; i < 6; i++) {
        Serial.printf("%02X", mac[i]);
        if (i < 5) Serial.print(":");
    }
    Serial.println();

    nodeCount++;
}

// ==============================
// LOAD NODE DARI FLASH
// ==============================
void loadNodes()
{
    prefs.begin("nodes", true);

    nodeCount = prefs.getUInt("count", 0);

    for (int i = 0; i < nodeCount; i++) {
        char key[10];
        sprintf(key, "n%d", i);

        prefs.getBytes(key, nodes[i].mac, 6);
        easyEspNow.addPeer(nodes[i].mac);
    }

    prefs.end();

    Serial.printf("[GATEWAY] Loaded %d node(s)\n", nodeCount);
}

// ==============================
// ENQUEUE SEND
// ==============================
bool enqueue(uint8_t *mac, uint8_t *data, size_t len)
{
    int next = (qHead + 1) % QUEUE_SIZE;
    if (next == qTail) return false;

    memcpy(queue[qHead].mac, mac, 6);
    memcpy(queue[qHead].data, data, len);
    queue[qHead].len = len;

    qHead = next;
    return true;
}

// ==============================
// PROCESS QUEUE (NON BLOCKING)
// ==============================
void processQueue()
{
    static uint32_t lastSend = 0;

    if (qTail == qHead) return;

    if (millis() - lastSend < 5) return;

    lastSend = millis();

    easyEspNow.send(
        queue[qTail].mac,
        queue[qTail].data,
        queue[qTail].len
    );

    qTail = (qTail + 1) % QUEUE_SIZE;
}
 
// ==============================
// ENCRYPT + SEND
// ==============================
void kirim(uint8_t *mac, String msg)
{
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

    enqueue(mac, cipher, total);
}

// ==============================
// BROADCAST KE SEMUA NODE
// ==============================
void kirimKeSemua(String msg)
{
    for (int i = 0; i < nodeCount; i++) {
        kirim(nodes[i].mac, msg);
    }
}

// ==============================
// RECEIVE CALLBACK
// ==============================
void onReceive(const uint8_t *senderMac, const uint8_t *data, int len, espnow_frame_recv_info_t *)
{
    // simpan node otomatis
    saveNode((uint8_t*)senderMac);

    uint8_t dec[128];
    memset(dec, 0, sizeof(dec));

    for (int i = 0; i < len; i += 16)
        aes128.decryptBlock(dec + i, data + i);

    memcpy(decrypted_buffer, dec, len);
    decrypted_buffer[len] = '\0';

    JsonDocument doc;

    if (deserializeJson(doc, decrypted_buffer) != DeserializationError::Ok)
        return;

    // HELLO
    if (doc["hello"] == true) {

        Serial.println("[GATEWAY] Hello diterima");

        JsonDocument req;
        req["req"] = 1;

        String msg;
        serializeJson(req, msg);

        kirim((uint8_t*)senderMac, msg);

        return;
    }

    // STATUS ARRAY
    if (doc.is<JsonArray>()) {

        JsonArray arr = doc.as<JsonArray>();

        // cari node index
        int idx = -1;

        for (int i = 0; i < nodeCount; i++) {
            if (memcmp(nodes[i].mac, senderMac, 6) == 0) {
                idx = i;
                break;
            }
        }

        if (idx == -1) return;

        for (JsonObject obj : arr) {
            int p = obj["p"];
            int v = obj["v"];

            nodeState[idx].value[p] = v;

            Serial.printf("[SYNC] Node %d CH %d = %d\n", idx, p, v);
        }

        // ==============================
        // FORMAT ULANG DATA MQTT
        // ==============================
        JsonDocument outDoc;

        outDoc["node"] = idx;

        JsonArray arrOut = outDoc["ch"].to<JsonArray>();

        for (int i = 0; i < jumlahPin; i++) {

            JsonObject o = arrOut.add<JsonObject>();

            o["p"] = i;
            o["v"] = nodeState[idx].value[i];
        }

        // ==============================
        // SERIALIZE + PUBLISH
        // ==============================
        String out;
        serializeJson(outDoc, out);

        String topic = "smarthome/node/" + String(idx); 

        if (mqtt.connected()) {
            mqtt.publish(topic.c_str(), out.c_str());
            Serial.print("[MQTT SEND] ");
            Serial.println(out);
        } else {
            Serial.println("[MQTT] Tidak terkoneksi, skip publish");
        }
    }
}

// ==============================
// COMMAND: SET PIN
// ==============================
void cmd_set(SerialCommands *sender)
{
    char *id  = sender->Next();
    char *pin = sender->Next();
    char *val = sender->Next();

    if (!id || !pin || !val) {
        Serial.println("Format: SET [ID] [PIN] [VALUE]");
        return;
    }

    JsonDocument doc;
    doc["target"] = atoi(id);
    doc["p"] = atoi(pin);
    doc["v"] = atoi(val);

    String msg;
    serializeJson(doc, msg);

    Serial.print("[GATEWAY SEND] ");
    Serial.println(msg);   // DEBUG

    kirimKeSemua(msg);
}

// ==============================
// COMMAND: ALL
// ==============================
void cmd_all(SerialCommands *sender)
{
    char *val = sender->Next();

    if (!val) return;

    JsonDocument doc;
    doc["all"] = atoi(val);

    String msg;
    serializeJson(doc, msg);

    kirimKeSemua(msg);
}

// ==============================
// COMMAND: REQUEST STATUS
// ==============================
void cmd_req(SerialCommands *)
{
    kirimKeSemua("{\"req\":1}");
}

// ==============================
// COMMAND: RESET NODE
// ==============================
void cmd_reset(SerialCommands *)
{
    kirimKeSemua("{\"cmd\":\"reset\"}");
}

// ==============================
// COMMAND: RESET NODE
// ==============================

void cmd_multi(SerialCommands *sender)
{
    char *arg = sender->Next();

    if (!arg) {
        Serial.println("Format: MULTI [ID] [CH...] [VALUE]");
        return;
    }

    int target = atoi(arg);

    int channels[10];   // max 10 channel
    int count = 0;

    while ((arg = sender->Next()) != NULL && count < 10) {
        channels[count++] = atoi(arg);
    }

    if (count < 2) {
        Serial.println("Minimal 1 channel + value");
        return;
    }

    int value = channels[count - 1];
    count--; // terakhir adalah value

    // ==============================
    // JSON
    // ==============================
    JsonDocument doc;
    doc["target"] = target;
    doc["v"] = value;

    JsonArray arr = doc["ch"].to<JsonArray>();

    for (int i = 0; i < count; i++) {
        arr.add(channels[i]);
    }

    String msg;
    serializeJson(doc, msg);

    Serial.print("[MULTI SEND] ");
    Serial.println(msg);

    kirimKeSemua(msg);
}

void cmd_pair(SerialCommands *sender)
{
    char *id = sender->Next();
    char *ch = sender->Next();

    if (!id || !ch) {
        Serial.println("PAIR [NODE] [CH]");
        return;
    }

    JsonDocument doc;
    doc["cmd"] = "pair_start";
    doc["target"] = atoi(id);
    doc["ch"] = atoi(ch);

    String msg;
    serializeJson(doc, msg);

    Serial.print("[PAIR SEND] ");
    Serial.println(msg);

    kirimKeSemua(msg);
}

void cmd_unpair(SerialCommands *sender)
{
    char *id = sender->Next();
    char *ch = sender->Next();

    if (!id || !ch) {
        Serial.println("UNPAIR [NODE] [CH]");
        return;
    }

    JsonDocument doc;
    doc["cmd"] = "unpair";
    doc["target"] = atoi(id);
    doc["ch"] = atoi(ch);

    String msg;
    serializeJson(doc, msg);

    Serial.println(msg);
    kirimKeSemua(msg);
}

void cmd_unpair_all(SerialCommands *sender)
{
    char *id = sender->Next();

    if (!id) return;

    JsonDocument doc;
    doc["cmd"] = "unpair_all";
    doc["target"] = atoi(id);

    String msg;
    serializeJson(doc, msg);

    kirimKeSemua(msg);
}

void cmd_unpair_master(SerialCommands *sender)
{
    char *id = sender->Next();

    if (!id) return;

    JsonDocument doc;
    doc["cmd"] = "unpair_master";
    doc["target"] = atoi(id);

    String msg;
    serializeJson(doc, msg);

    kirimKeSemua(msg);
}

void mqttCallback(char* topic, byte* payload, unsigned int length)
{
    payload[length] = '\0';

    String msg = (char*)payload;

    Serial.print("[MQTT RX] ");
    Serial.println(msg);

    kirimKeSemua(msg); // langsung forward ke node
}

void kirimBeacon()
{
    JsonDocument doc;
    doc["gw"] = true;

    String msg;
    serializeJson(doc, msg);

    kirimKeSemua(msg);
}

// ==============================
// COMMAND REGISTER
// ==============================
SerialCommand c1("SET", cmd_set);
SerialCommand c2("ALL", cmd_all);
SerialCommand c3("REQ", cmd_req);
SerialCommand c4("RESET", cmd_reset);
SerialCommand c5("MULTI", cmd_multi);
SerialCommand c6("PAIR", cmd_pair);
SerialCommand c7("UNPAIR", cmd_unpair);
SerialCommand c8("UNPAIR_ALL", cmd_unpair_all); 
SerialCommand c9("UNPAIR_MASTER", cmd_unpair_master);


// ==============================
// SETUP
// ==============================
void setup()
{
    Serial.begin(115200);

    connectWiFi();
    Serial.print("Gateway MAC: ");
    Serial.println(WiFi.macAddress());

    aes128.setKey(aesKey, 16);

    if (easyEspNow.begin(ch, WIFI_IF_STA, 1, true)) {
        easyEspNow.onDataReceived(onReceive);
        Serial.println("ESP-NOW Ready");
    }

    // load node dari flash
    loadNodes();

    //MQTT
    mqtt.setServer(mqtt_server, 1883);
    mqtt.setCallback(mqttCallback);

    // register command
    serial_commands.AddCommand(&c1);
    serial_commands.AddCommand(&c2);
    serial_commands.AddCommand(&c3);
    serial_commands.AddCommand(&c4);
    serial_commands.AddCommand(&c5);
    serial_commands.AddCommand(&c6);
    serial_commands.AddCommand(&c7);
    serial_commands.AddCommand(&c8);
    serial_commands.AddCommand(&c9);

    Serial.println("Gateway Ready");
}

// ==============================
// LOOP
// ==============================
void loop()
{
    static uint32_t t = 0;

    if (millis() - t > 2000) {
        t = millis();
        kirimBeacon();
    }
    
    serial_commands.ReadSerial();
    processQueue();
    if (!mqtt.connected())
    connectMQTT();

    mqtt.loop();
}