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
#include "../include/config.h"
#include "EasyNextionLibrary.h"

// ==============================
// KOTAK SURAT (MENCEGAH TABRAKAN THREAD)
// ==============================
#define INBOX_SIZE 20
struct RawMsg { uint8_t mac[6]; uint8_t data[256]; int len; };
RawMsg inbox[INBOX_SIZE];
volatile int inboxHead = 0, inboxTail = 0;

#define MQTT_INBOX_SIZE 10
String mqttInbox[MQTT_INBOX_SIZE];
volatile int mqttInboxHead = 0, mqttInboxTail = 0;

int CURRENT_LOG_LEVEL = 2;
AES128 aes128;
Preferences prefs;
uint8_t broadcastMac[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};

EasyNex myNex(Serial2);
AsyncMqttClient mqttClient;

static char decrypted_buffer[256]; 
uint16_t msgCounter = 0;

struct NodeEntry { uint8_t mac[6]; };
NodeEntry nodes[MAX_NODE];
int nodeCount = 0;

#define MAX_PENDING 20 
struct PendingCmd { uint16_t id; uint8_t mac[6]; char msg[150]; uint32_t lastSend; uint8_t retry; };
PendingCmd pending[MAX_PENDING];
int pendingCount = 0;

struct MqttItem { String topic; String payload; };
#define MQTT_QUEUE_SIZE 50
MqttItem mqttQueue[MQTT_QUEUE_SIZE];
volatile int mqttHead = 0, mqttTail = 0;

char serial_buffer[256];
SerialCommands serial_commands_pc(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");

// --- PERBAIKAN FATAL: BARIS DIPISAH AGAR COMPILER TIDAK NGAMBEK ---
bool isPairingMode = false; 
uint32_t pairingEndTime = 0; 
#define PAIRING_DURATION 60000 

bool isMonitoring = false; 
uint32_t monitorTimeout = 0; 
#define MONITOR_DURATION 300000 

uint32_t waktuPerintahTerakhir = 0;
// ------------------------------------------------------------------

const char* ntpServer = "pool.ntp.org"; 
const long gmtOffset_sec = 28800; 
const int daylightOffset_sec = 0;

int currentWifiChannel = ch; 
String logLayar[4] = {"", "", "", "Sistem Siap..."};

enum DaftarLampu {
    DAPUR_PENDANT = 0, DAPUR_CEILING = 1, DAPUR_WALL = 2,
    TAMU_WALL = 3, TAMU_CEILING = 4, TAMU_DINING = 5,
    TAMU_TRACK = 6, BALKON_CEILING = 7, STORAGE_LIGHT = 8
};

const char* namaTombolNextion[10] = {
    "btDapurPend", "btDapurCeil", "btDapurWall", "btTamuWall", 
    "btTamuCeil", "btTamuDine", "btTamuTrack", "btBalkon", "btStorage", "btKosong"
};

#define MAX_LAMPS 10 
struct LampRoute { bool assigned; char role[10]; int nodeId; int pin; };
LampRoute routingTable[MAX_LAMPS]; 

// ==============================
// SETUP TASKSCHEDULER
// ==============================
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

Task tWifiCheck(5000, TASK_FOREVER, &tCb_wifiCheck, &runner, true);
Task tTimeSync(10000, TASK_FOREVER, &tCb_timeSync, &runner, true);
Task tBeacon(3000, TASK_FOREVER, &tCb_beacon, &runner, true);
Task tHeartbeat(30000, TASK_FOREVER, &tCb_heartbeat, &runner, true);
Task tProcessAck(20, TASK_FOREVER, &tCb_processAck, &runner, true);
Task tMqttQueue(50, TASK_FOREVER, &tCb_mqttQueue, &runner, true);
Task tProcessInbox(10, TASK_FOREVER, &tCb_processInbox, &runner, true); 
Task tProcessMqttInbox(30, TASK_FOREVER, &tCb_processMqttInbox, &runner, true); 
Task tMqttReconnect(5000, TASK_FOREVER, &tCb_mqttReconnect, &runner, false); 

// ==============================
// FUNGSI DASAR
// ==============================
void tambahPeerESPNow(uint8_t *mac) {
    if (esp_now_is_peer_exist(mac)) esp_now_del_peer(mac);
    esp_now_peer_info_t peerInfo = {}; memcpy(peerInfo.peer_addr, mac, 6);
    peerInfo.channel = currentWifiChannel; peerInfo.encrypt = false; peerInfo.ifidx = WIFI_IF_STA; 
    esp_now_add_peer(&peerInfo);
}
void sendToNextion(String objName, int value) { myNex.writeNum(objName + ".val", value); }
void tulisLog(String pesan) {
    Serial.println(pesan); 
    logLayar[0] = logLayar[1]; logLayar[1] = logLayar[2]; logLayar[2] = logLayar[3]; logLayar[3] = pesan; 
    myNex.writeStr("tLog.txt", logLayar[0] + "\r\n" + logLayar[1] + "\r\n" + logLayar[2] + "\r\n" + logLayar[3]);
}
void startPairingMode() { isPairingMode = true; pairingEndTime = millis() + PAIRING_DURATION; Serial.println("[SYSTEM] PAIRING AKTIF"); }
void connectWiFi() { WiFi.mode(WIFI_STA); esp_wifi_set_ps(WIFI_PS_NONE); WiFi.begin(WIFI_SSID, WIFI_PASS); }
void onMqttConnect(bool sessionPresent) {
    Serial.println("[MQTT] Terhubung!"); tMqttReconnect.disable(); 
    mqttClient.subscribe((String(MQTT_BASE_TOPIC) + "/" + MQTT_CMD_TOPIC + "/#").c_str(), 0);
}
void onMqttDisconnect(AsyncMqttClientDisconnectReason reason) {
    Serial.println("[MQTT] Terputus."); if (WiFi.status() == WL_CONNECTED) tMqttReconnect.enableIfNot();
}
void saveNode(uint8_t *mac) {
    for (int i = 0; i < nodeCount; i++) if (memcmp(nodes[i].mac, mac, 6) == 0) return; 
    if (nodeCount >= MAX_NODE) return;
    memcpy(nodes[nodeCount].mac, mac, 6); prefs.begin("nodes", false); char key[10]; sprintf(key, "n%d", nodeCount); prefs.putBytes(key, mac, 6);
    nodeCount++; prefs.putUInt("count", nodeCount); prefs.end(); tambahPeerESPNow(mac);
}
void loadNodes() {
    prefs.begin("nodes", true); nodeCount = prefs.getUInt("count", 0); if (nodeCount > MAX_NODE) nodeCount = MAX_NODE;
    for (int i = 0; i < nodeCount; i++) { char key[10]; sprintf(key, "n%d", i); prefs.getBytes(key, nodes[i].mac, 6); tambahPeerESPNow(nodes[i].mac); }
    prefs.end();
}
void loadRoutes() { prefs.begin("routes", true); prefs.getBytes("map", routingTable, sizeof(routingTable)); prefs.end(); }
void saveRoutes() { prefs.begin("routes", false); prefs.putBytes("map", routingTable, sizeof(routingTable)); prefs.end(); }

// ==============================
// MESIN PENGIRIM RADIO 
// ==============================
void kirimJson(uint8_t *mac, String msg) {
    size_t len = msg.length() + 1; size_t pad = (16 - (len % 16)) % 16; size_t total = len + pad;
    if (total > 256) return; 
    uint8_t buff[256]; uint8_t cipher[256];
    memset(buff, 0, sizeof(buff)); memcpy(buff, msg.c_str(), len);
    for (size_t i = len; i < total; i++) buff[i] = pad;
    
    for (int i = 0; i < total; i += 16) aes128.encryptBlock(cipher + i, buff + i);
    esp_now_send(mac, cipher, total);
}

void kirimDenganAck(uint8_t *mac, String msg) {
    JsonDocument doc; deserializeJson(doc, msg);
    uint16_t id = msgCounter++; doc["id_ack"] = id; String newMsg; serializeJson(doc, newMsg); kirimJson(mac, newMsg);
    if (pendingCount < MAX_PENDING) {
        pending[pendingCount].id = id; memcpy(pending[pendingCount].mac, mac, 6);
        strlcpy(pending[pendingCount].msg, newMsg.c_str(), sizeof(pending[0].msg)); 
        pending[pendingCount].lastSend = millis(); pending[pendingCount].retry = 0; pendingCount++;
    }
}
void kirimSemuaDenganAck(String msg) { for (int i = 0; i < nodeCount; i++) kirimDenganAck(nodes[i].mac, msg); }

bool enqueueMQTT(String topic, String payload) {
    int next = (mqttHead + 1) % MQTT_QUEUE_SIZE;
    if (next != mqttTail) { mqttQueue[mqttHead] = {topic, payload}; mqttHead = next; return true; } return false;
}

void kontrolLampuVirtual(int lampId, int value) {
    static uint32_t lastSliderTime[MAX_LAMPS] = {0};
    if (millis() - lastSliderTime[lampId] < 50) return; lastSliderTime[lampId] = millis();

    if (lampId < 0 || lampId >= MAX_LAMPS || !routingTable[lampId].assigned) {
        Serial.printf("[ERR] Lampu %d belum di-Mapping!\n", lampId);
        return; 
    }

    String targetRole = String(routingTable[lampId].role); int targetNode = routingTable[lampId].nodeId; int targetPin = routingTable[lampId].pin;
    Serial.printf("[CMD] Eksekusi Lampu %d -> Alat %s di Node %d Pin %d (Nilai: %d)\n", lampId, targetRole.c_str(), targetNode, targetPin, value);

    JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = targetRole; d["id"] = targetNode; d["cmd"] = "set"; d["p"] = targetPin; d["v"] = value;
    String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg);
}

void cmd_lamp(SerialCommands *s) {
    char *idStr = s->Next(); char *valStr = s->Next();
    if (!idStr || !valStr) return; kontrolLampuVirtual(atoi(idStr), atoi(valStr));
}

// ==============================
// PENERIMA INTERRUPT
// ==============================
// 1. DARI RADIO (ESP-NOW)
void onReceive(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *) {
    if (len <= 0 || len > 256) return;
    int next = (inboxHead + 1) % INBOX_SIZE;
    if (next != inboxTail) {
        memcpy(inbox[inboxHead].mac, mac, 6); memcpy(inbox[inboxHead].data, data, len); inbox[inboxHead].len = len; inboxHead = next; 
    }
}

// 2. DARI INTERNET (MQTT) 
void onMqttMessage(char* topic, char* payload, AsyncMqttClientMessageProperties properties, size_t len, size_t index, size_t total) {
    char tempMsg[len + 1]; memcpy(tempMsg, payload, len); tempMsg[len] = '\0';
    int next = (mqttInboxHead + 1) % MQTT_INBOX_SIZE;
    if (next != mqttInboxTail) {
        mqttInbox[mqttInboxHead] = String(tempMsg);
        mqttInboxHead = next;
    }
}

// ==============================
// PEMROSES SURAT (DIJALANKAN TASK UTAMA)
// ==============================
void prosesPesanMasuk(const uint8_t *mac, const uint8_t *data, int len) {
    uint8_t dec[256]; memset(dec, 0, sizeof(dec)); if (len % 16 != 0) return;
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i); 
    int safeLen = min(len, 255); memcpy(decrypted_buffer, dec, safeLen); decrypted_buffer[safeLen] = '\0';
    JsonDocument doc; if (deserializeJson(doc, decrypted_buffer) != DeserializationError::Ok) return;

    if (isPairingMode) saveNode((uint8_t*)mac); 
    else {
        bool registered = false;
        for (int i = 0; i < nodeCount; i++) if (memcmp(nodes[i].mac, mac, 6) == 0) { registered = true; break; }
        if (!registered) return; 
    }

    if (doc["hello"] == true) {
        JsonDocument reqDoc; reqDoc["type"] = "cmd"; reqDoc["from"] = "gw"; reqDoc["to"] = doc["role"] | "all"; reqDoc["id"] = doc["node"] | 0; reqDoc["cmd"] = "req";
        String reqStr; serializeJson(reqDoc, reqStr); kirimJson((uint8_t*)mac, reqStr); return;
    }

    if (doc["ack"]) {
        uint16_t id = doc["ack"];
        for (int i = 0; i < pendingCount; i++) {
            if (pending[i].id == id) { for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1]; pendingCount--; break; }
        } return;
    }

    String tipe = doc["type"] | "";
    if (tipe == "cmd") { String forwardCmd; serializeJson(doc, forwardCmd); kirimSemuaDenganAck(forwardCmd); return; }

    if (tipe == "status") {
        String fromRole = doc["from"] | "unknown"; int nodeId = doc["id"] | -1;
        if (nodeId != -1) {
            String out; serializeJson(doc, out); 
            for (int i = 0; i < nodeCount; i++) if (memcmp(nodes[i].mac, mac, 6) != 0) kirimJson(nodes[i].mac, out); 
            
            // 👇 PERBAIKAN 1: MEMORI TOPIC DIBUAT PERMANEN 👇
            if (isMonitoring && mqttClient.connected()) {
                String topicPantau = String(MQTT_BASE_TOPIC) + "/" + fromRole + "/" + String(nodeId);
                mqttClient.publish(topicPantau.c_str(), 0, false, out.c_str());
            }

            String logSatuBaris = "[INFO] " + fromRole + " " + String(nodeId) + " -> ";
            for (JsonObject obj : doc["ch"].as<JsonArray>()) {
                int p = obj["p"]; int v = obj["v"];
                if (v > 0) logSatuBaris += "P" + String(p) + ":ON "; else logSatuBaris += "P" + String(p) + ":OFF ";
                for(int i = 0; i < MAX_LAMPS; i++) {
                    if(routingTable[i].assigned && routingTable[i].nodeId == nodeId && routingTable[i].pin == p) {
                        sendToNextion(String(namaTombolNextion[i]), (v > 0) ? 1 : 0); break; 
                    }
                }
            } tulisLog(logSatuBaris);
        }
    }
}

// ========================================================
// JADWAL RUTINITAS (TASK SCHEDULER)
// ========================================================
void tCb_processMqttInbox() {
    int maxProcess = 3;
    while (mqttInboxTail != mqttInboxHead && maxProcess--) {
        String msg = mqttInbox[mqttInboxTail];
        mqttInboxTail = (mqttInboxTail + 1) % MQTT_INBOX_SIZE;

        JsonDocument doc; DeserializationError error = deserializeJson(doc, msg);
        if (!error) {
            String cmdType = doc["cmd"] | "";
            if (cmdType == "map") {
                int lampId = doc["lamp"];
                if (lampId >= 0 && lampId < MAX_LAMPS) {
                    routingTable[lampId].assigned = true; strlcpy(routingTable[lampId].role, doc["role"] | "relay", sizeof(routingTable[lampId].role));
                    routingTable[lampId].nodeId = doc["node"]; routingTable[lampId].pin = doc["pin"];
                    saveRoutes(); tulisLog("[SYS] Mapping Lampu " + String(lampId) + " Disimpan");
                }
            }
            else if (cmdType == "set") kontrolLampuVirtual(doc["lamp"], doc["v"]);
            else if (cmdType == "hw_set") {
                String role = doc["role"] | "relay"; int node = doc["node"] | 0; int pin = doc["pin"] | 0; int val = doc["v"] | 0;
                JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = role; d["id"] = node; d["cmd"] = "set"; d["p"] = pin; d["v"] = val;
                String rawMsg; serializeJson(d, rawMsg); kirimSemuaDenganAck(rawMsg);
            }
            else if (cmdType == "pair") {
                String role = doc["role"] | "relay"; 
                int node = doc["node"] | 0; 
                int pin = doc["pin"] | 0; 
                
                // Membuat format pesan untuk dikirim ke Node
                JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = role; 
                d["id"] = node; d["cmd"] = "pair"; d["p"] = pin; 
                
                String rawMsg; serializeJson(d, rawMsg); 
                kirimSemuaDenganAck(rawMsg); // Tembak ke Node
                
                tulisLog("[SYS] Buka Mode Pairing Node " + String(node) + " Pin " + String(pin));
            }
        } 
        else {
            if (msg == "MONITOR ON") { isMonitoring = true; monitorTimeout = millis() + MONITOR_DURATION; Serial.println("[MQTT] Pantau AKTIF");} 
            else if (msg == "MONITOR OFF") { isMonitoring = false; Serial.println("[MQTT] Pantau MATI");} 
            else kirimSemuaDenganAck(msg);
        }
    }
}

void tCb_wifiCheck() {
    if (WiFi.status() == WL_CONNECTED) {
        myNex.writeNum("p0.pic", 22); 
        int routerChannel = WiFi.channel();
        if (routerChannel != currentWifiChannel && routerChannel != 0) {
            currentWifiChannel = routerChannel; tambahPeerESPNow(broadcastMac);
            for (int i = 0; i < nodeCount; i++) tambahPeerESPNow(nodes[i].mac);
        }
        if (!mqttClient.connected()) mqttClient.connect();
    } else { myNex.writeNum("p0.pic", 21); WiFi.reconnect(); }
}
void tCb_mqttReconnect() { mqttClient.connect(); }
void tCb_timeSync() {
    struct tm timeinfo;
    if (getLocalTime(&timeinfo)) {
        char timeStr[10]; char dateStr[20];
        strftime(timeStr, sizeof(timeStr), "%H:%M", &timeinfo); strftime(dateStr, sizeof(dateStr), "%d %b %Y", &timeinfo); 
        JsonDocument d; d["type"] = "time"; d["jam"] = timeStr; d["tgl"] = dateStr; String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg); 
        myNex.writeStr("tJam.txt", timeStr); myNex.writeStr("tTanggal.txt", dateStr);
    }
}
void tCb_beacon() { kirimJson(broadcastMac, "{\"gw\":true}"); }
void tCb_heartbeat() { if(mqttClient.connected()) mqttClient.publish((String(MQTT_BASE_TOPIC) + "/gw/heartbeat").c_str(), 0, false, "{\"status\":\"online\"}"); }
void tCb_processAck() {
    for (int i = 0; i < pendingCount; i++) {
        if (millis() - pending[i].lastSend > 500) { 
            if (pending[i].retry >= 3) { for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1]; pendingCount--; i--; continue; }
            kirimJson(pending[i].mac, String(pending[i].msg)); pending[i].lastSend = millis(); pending[i].retry++; break; 
        }
    }
}
void tCb_processInbox() {
    int maxProcess = 3;
    while (inboxTail != inboxHead && maxProcess--) {
        prosesPesanMasuk(inbox[inboxTail].mac, inbox[inboxTail].data, inbox[inboxTail].len); inboxTail = (inboxTail + 1) % INBOX_SIZE;
    }
}
void tCb_mqttQueue() {
    if (!mqttClient.connected()) return;
    int maxSend = 3; 
    while (maxSend--) {
        if (mqttTail != mqttHead) { mqttClient.publish(mqttQueue[mqttTail].topic.c_str(), 0, false, mqttQueue[mqttTail].payload.c_str()); mqttTail = (mqttTail + 1) % MQTT_QUEUE_SIZE; } else break;
    }
}

// ========================================================
// SETUP UTAMA
// ========================================================
void setup() {
    Serial.begin(115200); Serial2.begin(9600, SERIAL_8N1, 16, 17); myNex.begin(9600); pinMode(0, INPUT_PULLUP); 
    connectWiFi(); configTime(gmtOffset_sec, daylightOffset_sec, ntpServer); aes128.setKey(aesKey, 16);
    easyEspNow.begin(ch, WIFI_IF_STA, 1, true); easyEspNow.onDataReceived(onReceive);
    tambahPeerESPNow(broadcastMac); loadNodes(); loadRoutes();
    
    mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
    mqttClient.onConnect(onMqttConnect); mqttClient.onDisconnect(onMqttDisconnect); mqttClient.onMessage(onMqttMessage);
    
    serial_commands_pc.AddCommand(new SerialCommand("LAMP", cmd_lamp));
    Serial.println("Gateway Ready - No Typos Allowed!");
}

// ========================================================
// LOOP UTAMA 
// ========================================================
void loop() {
    runner.execute();
    myNex.NextionListen(); serial_commands_pc.ReadSerial();

    static uint32_t pressTime = 0; static bool isPressing = false;
    if (digitalRead(0) == LOW) {
        if (!isPressing) { isPressing = true; pressTime = millis(); } 
        else {
            if (millis() - pressTime > 5000) {
                Serial.println("[SYSTEM] HAPUS MEMORI...");
                prefs.begin("net", false); prefs.clear(); prefs.end(); prefs.begin("nodes", false); prefs.clear(); prefs.end(); prefs.begin("routes", false); prefs.clear(); prefs.end();
                delay(1000); ESP.restart();
            }
        }
    } else {
        if (isPressing) { isPressing = false; if (millis() - pressTime < 5000) startPairingMode(); }
    }

    if (isPairingMode && millis() > pairingEndTime) isPairingMode = false;
    if (isMonitoring && millis() > monitorTimeout) isMonitoring = false;
}

// ==============================
// FUNGSI NEXTION INDIVIDUAL
// ==============================
void trigger1() { if (millis() - waktuPerintahTerakhir < 500) return; waktuPerintahTerakhir = millis(); JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = "all"; d["id"] = 0; d["cmd"] = "all"; d["v"] = 255; String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg); }
void trigger2() { if (millis() - waktuPerintahTerakhir < 500) return; waktuPerintahTerakhir = millis(); JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = "all"; d["id"] = 0; d["cmd"] = "all"; d["v"] = 0; String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg); }
void trigger3() { if (millis() - waktuPerintahTerakhir < 500) return; waktuPerintahTerakhir = millis(); JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = "all"; d["id"] = 0; d["cmd"] = "all"; d["v"] = 128; String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg); } 
void trigger4() { if (millis() - waktuPerintahTerakhir < 500) return; waktuPerintahTerakhir = millis(); JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = "all"; d["id"] = 0; d["cmd"] = "reset"; String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg); Serial2.print("rest\xFF\xFF\xFF"); delay(1000); ESP.restart(); }
void trigger5() { if (millis() - waktuPerintahTerakhir < 500) return; waktuPerintahTerakhir = millis(); JsonDocument d; d["type"] = "cmd"; d["from"] = "gw"; d["to"] = "all"; d["id"] = 0; d["cmd"] = "unpair_all"; String msg; serializeJson(d, msg); kirimSemuaDenganAck(msg); prefs.begin("nodes", false); prefs.clear(); prefs.end(); prefs.begin("routes", false); prefs.clear(); prefs.end(); nodeCount = 0; }
void trigger6() { if (millis() - waktuPerintahTerakhir < 500) return; waktuPerintahTerakhir = millis(); if (nodeCount == 0) return; tulisLog("[SYS] Total Node: " + String(nodeCount)); }

void trigger10() { int st = myNex.readNumber("btDapurPend.val"); if (st != 777777) kontrolLampuVirtual(DAPUR_PENDANT, (st == 1) ? 255 : 0); }
void trigger11() { int st = myNex.readNumber("btDapurCeil.val"); if (st != 777777) kontrolLampuVirtual(DAPUR_CEILING, (st == 1) ? 255 : 0); }
void trigger12() { int st = myNex.readNumber("btDapurWall.val"); if (st != 777777) kontrolLampuVirtual(DAPUR_WALL, (st == 1) ? 255 : 0); }
void trigger13() { int st = myNex.readNumber("btTamuWall.val"); if (st != 777777) kontrolLampuVirtual(TAMU_WALL, (st == 1) ? 255 : 0); }
void trigger14() { int st = myNex.readNumber("btTamuCeil.val"); if (st != 777777) kontrolLampuVirtual(TAMU_CEILING, (st == 1) ? 255 : 0); }
void trigger15() { int st = myNex.readNumber("btTamuDine.val"); if (st != 777777) kontrolLampuVirtual(TAMU_DINING, (st == 1) ? 255 : 0); }
void trigger16() { int st = myNex.readNumber("btTamuTrack.val"); if (st != 777777) kontrolLampuVirtual(TAMU_TRACK, (st == 1) ? 255 : 0); }
void trigger17() { int st = myNex.readNumber("btBalkon.val"); if (st != 777777) kontrolLampuVirtual(BALKON_CEILING, (st == 1) ? 255 : 0); }
void trigger18() { int st = myNex.readNumber("btStorage.val"); if (st != 777777) kontrolLampuVirtual(STORAGE_LIGHT, (st == 1) ? 255 : 0); }