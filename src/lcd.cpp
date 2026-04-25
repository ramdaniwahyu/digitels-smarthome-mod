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
#include <SerialCommands.h>
#include "EasyNextionLibrary.h"
#include "../include/config.h"

// =====================================================
// NODE LCD V5 - GENERIC / REUSABLE / SERIAL TESTABLE
// - Tanpa zona
// - Panel dibedakan oleh NODE_ID saja
// - Akses dibatasi oleh desain page / tombol Nextion
// - Gateway headless, semua config dikirim dari LCD
// - Bisa dites penuh lewat Serial Monitor
// =====================================================

#define NODE_ID 2
#define DEVICE_ROLE "lcd"

#define NODE_PAIR_DURATION 60000UL
#define MAX_PENDING 12
#define MSG_HISTORY_SIZE 8

int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;
EasyNex myNex(Serial2);

uint8_t gatewayMac[6] = {0, 0, 0, 0, 0, 0};
bool channelLocked = false;
bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;
uint32_t lastReceiveTime = 0;

String logLayar[4] = {"", "", "", "LCD Siap..."};

uint16_t msgHistory[MSG_HISTORY_SIZE] = {0};
uint8_t msgHistIndex = 0;
uint16_t msgCounter = 1;

struct QueueItem {
    uint8_t mac[6];
    char payload[256];
};
// HIGH: cmd lamp/grup/slider — diproses lebih dulu
// NORMAL: cfg, ack, hello — diproses jika HIGH kosong
QueueHandle_t sendQueueHigh;
QueueHandle_t sendQueue;

// Tambahan Queue untuk Receiver (Mencegah drop packet di interrupt)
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

// Tambahan: Flag sinkronisasi hardware (Flow Control)
volatile bool lcdReadyToSend = true;
void onLcdSendCb(const uint8_t *mac_addr, esp_now_send_status_t status) {
    lcdReadyToSend = true;
}

// Compact array (tanpa bool used) — konsisten dengan Gateway
struct PendingCmd {
    uint16_t id;
    char msg[256];
    uint32_t lastSend;
    uint8_t retry;
    bool highPriority; // untuk retry ke antrian yang benar
};
PendingCmd pending[MAX_PENDING];
int pendingCount = 0;

// =====================================================
// MAP CACHE AKTIF
// =====================================================
int currentLampMapId = -1;
bool currentLampAssigned = false;
String currentLampRole = "";
int currentLampNode = -1;
int currentLampPin = -1;
int currentLampGroup = -1;

// =====================================================
// SERIAL COMMANDS
// =====================================================
char serial_command_buffer_[128];
SerialCommands serial_commands_pc(&Serial, serial_command_buffer_, sizeof(serial_command_buffer_), "\r\n", " ");

// Forward declarations
void setupSerialCommands();
void serialPrintHelp();
void serialPrintCurrentMap();

void cmd_help(SerialCommands *sender);
void cmd_lamp(SerialCommands *sender);
void cmd_group(SerialCommands *sender);
void cmd_slider(SerialCommands *sender);
void cmd_loadmap(SerialCommands *sender);
void cmd_savemap(SerialCommands *sender);
void cmd_clearmap(SerialCommands *sender);
void cmd_pairgw(SerialCommands *sender);
void cmd_listnode(SerialCommands *sender);
void cmd_pairsw(SerialCommands *sender);
void cmd_unpairsw(SerialCommands *sender);
void cmd_clearallsw(SerialCommands *sender);
void cmd_resetnode(SerialCommands *sender);
void cmd_factorynode(SerialCommands *sender);
void cmd_showmap(SerialCommands *sender);
void cmd_unrecognized(SerialCommands *sender, const char *cmd);
void cmd_factoryall(SerialCommands *sender);
void cmd_pairlcd(SerialCommands *sender);

// Command objects
SerialCommand cmd_help_      ("HELP",       cmd_help);
SerialCommand cmd_lamp_      ("LAMP",       cmd_lamp);
SerialCommand cmd_group_     ("GROUP",      cmd_group);
SerialCommand cmd_slider_    ("SLIDER",     cmd_slider);
SerialCommand cmd_loadmap_   ("LOADMAP",    cmd_loadmap);
SerialCommand cmd_savemap_   ("SAVEMAP",    cmd_savemap);
SerialCommand cmd_clearmap_  ("CLEARMAP",   cmd_clearmap);
SerialCommand cmd_pairgw_    ("PAIRGW",     cmd_pairgw);
SerialCommand cmd_listnode_  ("LISTNODE",   cmd_listnode);
SerialCommand cmd_pairsw_    ("PAIRSW",     cmd_pairsw);
SerialCommand cmd_unpairsw_  ("UNPAIRSW",   cmd_unpairsw);
SerialCommand cmd_clearall_  ("CLEARALLSW", cmd_clearallsw);
SerialCommand cmd_resetnode_ ("RESETNODE",  cmd_resetnode);
SerialCommand cmd_factory_   ("FACTORY",    cmd_factorynode);
SerialCommand cmd_showmap_   ("SHOWMAP",    cmd_showmap);
SerialCommand cmd_factoryall_("FACTORYALL", cmd_factoryall);
SerialCommand cmd_pairlcd_("PAIRLCD", cmd_pairlcd);

// =====================================================
// GENERIC ALIAS TABLES
// =====================================================
struct LampAlias {
    const char* key;
    const char* button;
    int globalLampId;
};

struct GroupAlias {
    const char* key;
    const char* button;
    int globalGroupId;
};

const LampAlias lampAliases[] = {
    {"LivTrack", "btLivTrack", 0},
    {"LivCeil",  "btLivCeil",  1},
    {"LivWall",  "btLivWall",  2},
    {"LivDine",  "btLivDine",  3},
    {"KitPend",  "btKitPend",  4},
    {"KitCeil",  "btKitCeil",  5},
    {"KitWall",  "btKitWall",  6},
    {"BalCeil",  "btBalCeil",  7},
    {"BalStor",  "btBalStor",  8},

    {"MBathCeil", "btMBathCeil", 9},
    {"MBathWall", "btMBathWall", 10},
    {"MBathBlur", "btMBathBlur", 11},
    {"MBedCeil",  "btMBedCeil",  12},
    {"MBedTrack", "btMBedTrack", 13},
    {"MBedWall",  "btMBedWall",  14},
    {"MBedHead",  "btMBedHead",  15},

    {"GBathCeil", "btGBathCeil", 16},
    {"GBathWall", "btGBathWall", 17},
    {"GBathBlur", "btGBathBlur", 18},
    {"GBedCeil",  "btGBedCeil",  19},
    {"GBedTrack", "btGBedTrack", 20},
    {"GBedWall",  "btGBedWall",  21},
    {"GBedHead",  "btGBedHead",  22},
};

const GroupAlias groupAliases[] = {
    {"GrpLiving",  "btGrpLiving",  0},
    {"GrpKitchen", "btGrpKitchen", 1},
    {"GrpBalkon",  "btGrpBalkon",  2},
    {"GrpMBath",   "btGrpMBath",   3},
    {"GrpMBed",    "btGrpMBed",    4},
    {"GrpGBath",   "btGrpGBath",   5},
    {"GrpGBed",    "btGrpGBed",    6},
};

int getGlobalLampId(String namaLokal) {
    for (const auto &x : lampAliases) {
        if (namaLokal == x.key) return x.globalLampId;
    }
    return -1;
}

int getGlobalGroupId(String namaLokal) {
    for (const auto &x : groupAliases) {
        if (namaLokal == x.key) return x.globalGroupId;
    }
    return -1;
}

String getLocalLampName(int idGlobal) {
    for (const auto &x : lampAliases) {
        if (idGlobal == x.globalLampId) return x.button;
    }
    return "";
}

String getLocalGroupName(int idGlobal) {
    for (const auto &x : groupAliases) {
        if (idGlobal == x.globalGroupId) return x.button;
    }
    return "";
}

String groupNameById(int gId) {
    if (gId == 0) return "Living";
    if (gId == 1) return "Kitchen";
    if (gId == 2) return "Balkon";
    if (gId == 3) return "Master Bath";
    if (gId == 4) return "Master Bed";
    if (gId == 5) return "Guest Bath";
    if (gId == 6) return "Guest Bed";
    return "Belum Diatur";
}

// =====================================================
// LOG
// =====================================================
void tulisLog(String pesan) {
    Serial.println(pesan);

    if (logLayar[3] == pesan) return;

    logLayar[0] = logLayar[1];
    logLayar[1] = logLayar[2];
    logLayar[2] = logLayar[3];
    logLayar[3] = pesan;

    myNex.writeStr("tLog.txt",
                   logLayar[0] + "\r\n" +
                   logLayar[1] + "\r\n" +
                   logLayar[2] + "\r\n" +
                   logLayar[3]);
}

// =====================================================
// DEDUP
// =====================================================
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
// RADIO SEND
// =====================================================
// Kirim ke antrian NORMAL (cfg, ack, hello)
void enqueueEspNow(const uint8_t *mac, const String &msg) {
    if (!channelLocked) { Serial.println("[LCD] GW belum terkunci"); return; }
    QueueItem item;
    memcpy(item.mac, mac, 6);
    strlcpy(item.payload, msg.c_str(), sizeof(item.payload));
    if (xQueueSend(sendQueue, &item, pdMS_TO_TICKS(50)) != pdPASS)
        Serial.println("[ERR] Antrian NORMAL LCD penuh");
}

// Kirim ke antrian HIGH (cmd lamp/grup/slider)
void enqueueEspNowHigh(const uint8_t *mac, const String &msg) {
    if (!channelLocked) { Serial.println("[LCD] GW belum terkunci (HIGH)"); return; }
    QueueItem item;
    memcpy(item.mac, mac, 6);
    strlcpy(item.payload, msg.c_str(), sizeof(item.payload));
    if (xQueueSend(sendQueueHigh, &item, pdMS_TO_TICKS(50)) != pdPASS)
        Serial.println("[ERR] Antrian HIGH LCD penuh");
}

void processSendQueue(void *pvParameters) {
    QueueItem item;
    for (;;) {
        // Cek HIGH queue dulu (non-blocking)
        // Jika kosong, baru ambil dari NORMAL queue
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
            for (size_t i = 0; i < total; i += 16)
                aes128.encryptBlock(cipher + i, buff + i);

            uint32_t waitStart = millis();
            while (!lcdReadyToSend && millis() - waitStart < 50)
                vTaskDelay(pdMS_TO_TICKS(1));
            lcdReadyToSend = false;

            esp_err_t res = esp_now_send(item.mac, cipher, total);
            if (res != ESP_OK) {
                lcdReadyToSend = true;
                Serial.printf("[LCD] esp_now_send gagal, err=%d\n", res);
            }
        }
    }
}

void savePending(uint16_t id, const String &msg, bool highPriority = false) {
    if (pendingCount >= MAX_PENDING) {
        Serial.println("[LCD] Pending penuh");
        return;
    }
    pending[pendingCount].id = id;
    strlcpy(pending[pendingCount].msg, msg.c_str(), sizeof(pending[pendingCount].msg));
    pending[pendingCount].lastSend = millis();
    pending[pendingCount].retry = 0;
    pending[pendingCount].highPriority = highPriority;
    pendingCount++;
}

void removePending(uint16_t ackId) {
    for (int i = 0; i < pendingCount; i++) {
        if (pending[i].id == ackId) {
            for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
            pendingCount--;
            Serial.printf("[LCD] ACK diterima id=%u\n", ackId);
            return;
        }
    }
}

// highPriority=true → antrian HIGH (cmd kontrol)
void sendWithAck(JsonDocument &d, bool highPriority = false) {
    if (!channelLocked) { tulisLog("[LCD] GW belum terkunci"); return; }

    uint16_t id = msgCounter++;
    if (msgCounter == 0) msgCounter = 1;
    d["id_ack"] = id;

    String msg;
    serializeJson(d, msg);

    if (highPriority) enqueueEspNowHigh(gatewayMac, msg);
    else              enqueueEspNow(gatewayMac, msg);

    savePending(id, msg, highPriority);
}

// Konfigurasi selalu LOW priority
void sendCfg(JsonDocument &d) {
    d["type"] = "cfg";
    d["from"] = DEVICE_ROLE;
    sendWithAck(d, false);
}

void processPending() {
    for (int i = 0; i < pendingCount; i++) {
        if (millis() - pending[i].lastSend > 600) { // 600ms: cukup margin untuk AES+queue
            if (pending[i].retry >= 5) {
                Serial.printf("[LCD] Gagal ACK id=%u\n", pending[i].id);
                for (int j = i; j < pendingCount - 1; j++) pending[j] = pending[j + 1];
                pendingCount--;
                i--;
                continue;
            }
            // Retry ke antrian yang sesuai prioritas aslinya
            if (pending[i].highPriority) enqueueEspNowHigh(gatewayMac, String(pending[i].msg));
            else                          enqueueEspNow(gatewayMac, String(pending[i].msg));
            pending[i].lastSend = millis();
            pending[i].retry++;
            Serial.printf("[LCD] Retry id=%u (%u) [%s]\n",
                pending[i].id, pending[i].retry,
                pending[i].highPriority ? "HIGH" : "NORMAL");
        }
    }
}

// ACK selalu LOW (kecil, tidak bersaing dengan kontrol)
void sendAck(uint16_t ackId) {
    JsonDocument ackDoc;
    ackDoc["ack"] = ackId;
    String ackStr;
    serializeJson(ackDoc, ackStr);
    enqueueEspNow(gatewayMac, ackStr);
}

void factoryResetLcdLocal() {
    prefs.begin("net", false);
    prefs.clear();
    prefs.end();

    Serial.println("[FACTORY] Memori LCD dibersihkan");
    delay(500);
    ESP.restart();
}

// =====================================================
// CORE ACTION HELPERS
// =====================================================
void sendLampCmdById(int lampId, int value) {
    if (lampId < 0) { tulisLog("[CTRL] lampId invalid"); return; }
    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = DEVICE_ROLE;
    d["cmd"] = "lamp";
    d["id"] = lampId;
    d["v"] = value;
    sendWithAck(d, true); // HIGH PRIORITY
    tulisLog("[CTRL] Lamp L" + String(lampId) + " = " + String(value));
}

void sendGroupCmdById(int groupId, int value) {
    if (groupId < 0) { tulisLog("[CTRL] groupId invalid"); return; }
    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = DEVICE_ROLE;
    d["cmd"] = "grup";
    d["id"] = groupId;
    d["v"] = value;
    sendWithAck(d, true); // HIGH PRIORITY
    tulisLog("[CTRL] Grup G" + String(groupId) + " = " + String(value));
}

void sendSliderCmdById(int sliderId, int value) {
    if (sliderId < 0) { tulisLog("[CTRL] sliderId invalid"); return; }
    JsonDocument d;
    d["type"] = "cmd";
    d["from"] = DEVICE_ROLE;
    d["cmd"] = "slider_kamar";
    d["id"] = sliderId;
    d["v"] = value;
    sendWithAck(d, true); // HIGH PRIORITY
    tulisLog("[CTRL] Slider " + String(sliderId) + " = " + String(value));
}

void sendLoadMapCmd(int lampId) {
    JsonDocument d;
    d["cmd"] = "get_lamp_map";
    d["lamp"] = lampId;
    sendCfg(d);

    tulisLog("[CFG] Load map L" + String(lampId));
}

void sendSaveMapCmd(int lampId, const String &role, int node, int pin, int group, bool assigned) {
    JsonDocument d;

    if (assigned) {
        d["cmd"] = "map_lamp";
        d["lamp"] = lampId;
        d["role"] = role;
        d["node"] = node;
        d["pin"] = pin;
        d["group"] = group;
        sendCfg(d);
        tulisLog("[CFG] Save map L" + String(lampId) + " -> " + role + " " +
                 String(node) + " pin " + String(pin) + " grp " + String(group));
    } else {
        d["cmd"] = "clear_lamp_map";
        d["lamp"] = lampId;
        sendCfg(d);
        tulisLog("[CFG] Hapus map L" + String(lampId));
    }
}

void sendGatewayPairingCmd(bool active) {
    JsonDocument d;
    d["cmd"] = active ? "start_pairing" : "stop_pairing";
    sendCfg(d);

    tulisLog(active ? "[CFG] Start pairing gateway" : "[CFG] Stop pairing gateway");
}

void sendListNodeCmd() {
    JsonDocument d;
    d["cmd"] = "list_nodes";
    sendCfg(d);

    tulisLog("[CFG] Minta daftar node");
}

bool ensureCurrentMapReady() {
    if (!currentLampAssigned) {
        tulisLog("[CFG] Map belum di-load / kosong");
        return false;
    }
    if (currentLampRole.length() == 0 || currentLampNode < 0) {
        tulisLog("[CFG] Target node belum valid");
        return false;
    }
    return true;
}

void sendServiceByAction(int action) {
    JsonDocument d;

    if (action == 3) {
        d["cmd"] = "unpair_rf_global";
        sendCfg(d);
        tulisLog("[CFG] Hapus semua memori saklar (Global)");
        return;
    }

    if (!ensureCurrentMapReady()) return;

    if (action == 1) {
        if (currentLampPin < 0) {
            tulisLog("[CFG] Pin invalid untuk pair saklar");
            return;
        }
        d["cmd"] = "pair_rf_channel";
        d["role"] = currentLampRole;
        d["node"] = currentLampNode;
        d["ch"] = currentLampPin;
        d["lamp"] = currentLampMapId;
        d["group"] = currentLampGroup;
        sendCfg(d);

        tulisLog("[CFG] Pair saklar -> " + currentLampRole + " " + String(currentLampNode) +
                 " ch " + String(currentLampPin));
        return;
    }

    if (action == 2) {
        if (currentLampPin < 0) {
            tulisLog("[CFG] Pin invalid untuk hapus saklar");
            return;
        }
        d["cmd"] = "unpair_rf_channel";
        d["role"] = currentLampRole;
        d["node"] = currentLampNode;
        d["ch"] = currentLampPin;
        d["lamp"] = currentLampMapId;
        sendCfg(d);

        tulisLog("[CFG] Hapus saklar -> " + currentLampRole + " " + String(currentLampNode) +
                 " ch " + String(currentLampPin));
        return;
    }

    if (action == 4) {
        d["cmd"] = "reset_node";
        d["role"] = currentLampRole;
        d["node"] = currentLampNode;
        sendCfg(d);

        tulisLog("[CFG] Restart node " + currentLampRole + " " + String(currentLampNode));
        return;
    }

    if (action == 5) {
        d["cmd"] = "factory_reset_node";
        d["role"] = currentLampRole;
        d["node"] = currentLampNode;
        sendCfg(d);

        tulisLog("[CFG] Factory reset node " + currentLampRole + " " + String(currentLampNode));
        return;
    }

    tulisLog("[CFG] Action tidak dikenal");
}

// =====================================================
// CONTROL TRIGGERS (NEXTION)
// =====================================================
void trigger1() {
    int lampId = myNex.readNumber("vaIndex.val");
    int val = myNex.readNumber("vaVal.val");

    if (val == 777777) {
        tulisLog("[CTRL] vaVal invalid");
        return;
    }

    if (lampId == 777777 || lampId < 0) {
        String namaLampu = myNex.readStr("vaName.txt");
        if (namaLampu == "ERROR" || namaLampu.length() == 0) {
            tulisLog("[CTRL] Target lamp invalid");
            return;
        }

        lampId = getGlobalLampId(namaLampu);
        if (lampId == -1) {
            tulisLog("[CTRL] Alias lamp tidak dikenal: " + namaLampu);
            return;
        }
    }

    sendLampCmdById(lampId, (val > 0) ? 255 : 0);
}

void trigger2() {
    int grupId = myNex.readNumber("vaIndex.val");
    int val = myNex.readNumber("vaVal.val");

    if (val == 777777) {
        tulisLog("[CTRL] vaVal invalid");
        return;
    }

    if (grupId == 777777 || grupId < 0) {
        String namaGrup = myNex.readStr("vaName.txt");
        if (namaGrup == "ERROR" || namaGrup.length() == 0) {
            tulisLog("[CTRL] Target grup invalid");
            return;
        }

        grupId = getGlobalGroupId(namaGrup);
        if (grupId == -1) {
            tulisLog("[CTRL] Alias grup tidak dikenal: " + namaGrup);
            return;
        }
    }

    sendGroupCmdById(grupId, (val > 0) ? 255 : 0);
}

void trigger3() {
    int val = myNex.readNumber("vaVal.val");
    int sliderId = myNex.readNumber("vaIndex.val");

    if (val == 777777 || sliderId == 777777 || sliderId < 0) {
        tulisLog("[CTRL] Slider target/value invalid");
        return;
    }

    sendSliderCmdById(sliderId, val);
}

// =====================================================
// CONFIG TRIGGERS (NEXTION)
// =====================================================
void trigger40() {
    int lampId = myNex.readNumber("vaIndex.val");
    if (lampId == 777777 || lampId < 0) {
        tulisLog("[CFG] vaIndex invalid");
        return;
    }
    sendLoadMapCmd(lampId);
}

void trigger41() {
    int lampId = myNex.readNumber("vaIndex.val");
    int node   = myNex.readNumber("nNode.val");
    int pin    = myNex.readNumber("nPin.val");
    int group  = myNex.readNumber("vaGrp.val");
    String role = myNex.readStr("tRole.txt");

    if (lampId == 777777 || lampId < 0) { tulisLog("[CFG] Lamp ID invalid"); return; }
    if (node == 777777 || node < 0)      { tulisLog("[CFG] Node invalid"); return; }
    if (pin == 777777 || pin < 0)        { tulisLog("[CFG] Pin invalid"); return; }
    if (group == 777777 || group < 0)    { tulisLog("[CFG] Group invalid"); return; }
    if (role == "ERROR" || role.length() == 0) { tulisLog("[CFG] Role invalid"); return; }

    sendSaveMapCmd(lampId, role, node, pin, group, true);
}

void trigger42() {
    int lampId = myNex.readNumber("vaIndex.val");
    if (lampId == 777777 || lampId < 0) {
        tulisLog("[CFG] vaIndex invalid");
        return;
    }
    sendSaveMapCmd(lampId, "", 0, 0, 0, false);
}

void trigger44() {
    sendGatewayPairingCmd(true);
}

void trigger46() {
    sendListNodeCmd();
}

void trigger51() {
    int action = myNex.readNumber("vaPair.val");
    if (action == 777777 || action <= 0) {
        tulisLog("[CFG] vaPair invalid");
        return;
    }
    sendServiceByAction(action);
}

// =====================================================
// HANDLE CONFIG RESPONSES
// =====================================================
void serialPrintCurrentMap() {
    Serial.println("=== CURRENT MAP CACHE ===");
    Serial.printf("assigned=%d lamp=%d role=%s node=%d pin=%d group=%d\n",
                  currentLampAssigned ? 1 : 0,
                  currentLampMapId,
                  currentLampRole.c_str(),
                  currentLampNode,
                  currentLampPin,
                  currentLampGroup);
}

void handleCfgResp(JsonDocument &doc) {
    String resp = doc["resp"] | "";

    if (resp == "lamp_map") {
        int lamp = doc["lamp"] | -1;
        bool assigned = doc["assigned"] | false;
        String role = doc["role"] | "";

        currentLampMapId = lamp;
        currentLampAssigned = assigned;

        if (assigned) {
            int node = doc["node"] | 0;
            int pin = doc["pin"] | 0;
            int group = doc["group"] | 0;

            currentLampRole = role;
            currentLampNode = node;
            currentLampPin = pin;
            currentLampGroup = group;

            myNex.writeNum("nNode.val", node);
            myNex.writeNum("nPin.val", pin);
            myNex.writeNum("vaGrp.val", group);
            myNex.writeStr("tRole.txt", role);
            myNex.writeStr("tGrpName.txt", groupNameById(group));
            tulisLog("[CFG] Map L" + String(lamp) + " dimuat");
        } else {
            currentLampRole = "";
            currentLampNode = -1;
            currentLampPin = -1;
            currentLampGroup = -1;

            myNex.writeNum("nNode.val", 0);
            myNex.writeNum("nPin.val", 0);
            myNex.writeNum("vaGrp.val", 0);
            myNex.writeStr("tRole.txt", "");
            myNex.writeStr("tGrpName.txt", "Belum Diatur");
            tulisLog("[CFG] Map L" + String(lamp) + " kosong");
        }

        serialPrintCurrentMap();
        return;
    }

    if (resp == "node_list") {
        tulisLog("[CFG] Daftar node diterima");
        JsonArray arr = doc["nodes"].as<JsonArray>();
        for (JsonObject n : arr) {
            char line[96];
            snprintf(line, sizeof(line), "%s %d",
                     (const char*)(n["role"] | ""),
                     (int)(n["node"] | 0));
            tulisLog(String(line));
        }
        return;
    }

    if (resp == "pairing") {
        bool active = doc["active"] | false;
        if (active) {
            tulisLog("[CFG] Pairing aktif");
            myNex.writeStr("tStatus.txt", "PAIRING AKTIF");
        } else {
            tulisLog("[CFG] Pairing nonaktif");
            myNex.writeStr("tStatus.txt", "PAIRING OFF");
        }
        return;
    }

    if (resp == "pair_rf_channel") {
        bool ok = doc["ok"] | false;
        if (ok) tulisLog("[CFG] Node masuk mode pair saklar");
        else    tulisLog("[CFG] Gagal pair saklar");
        return;
    }

    if (resp == "unpair_rf_channel") {
        bool ok = doc["ok"] | false;
        int removed = doc["removedRoutes"] | 0;

        if (ok) tulisLog("[CFG] Saklar channel dihapus, route gw=" + String(removed));
        else    tulisLog("[CFG] Gagal hapus saklar");
        return;
    }

    if (resp == "unpair_rf_all") {
        bool ok = doc["ok"] | false;
        int removed = doc["removedRoutes"] | 0;

        if (ok) tulisLog("[CFG] Semua memori saklar node dihapus, route gw=" + String(removed));
        else    tulisLog("[CFG] Gagal hapus semua memori saklar");
        return;
    }

    if (resp == "unpair_rf_global") {
        bool ok = doc["ok"] | false;
        if (ok) tulisLog("[CFG] Semua memori RF sistem dihapus");
        else    tulisLog("[CFG] Gagal hapus RF sistem");
        return;
    }

    if (resp == "reset_node") {
        bool ok = doc["ok"] | false;
        if (ok) tulisLog("[CFG] Perintah restart node dikirim");
        else    tulisLog("[CFG] Gagal kirim restart node");
        return;
    }

    if (resp == "factory_reset_node") {
        bool ok = doc["ok"] | false;
        if (ok) tulisLog("[CFG] Perintah factory reset dikirim");
        else    tulisLog("[CFG] Gagal kirim factory reset");
        return;
    }
}

// =====================================================
// RX FROM GATEWAY
// =====================================================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    if (len <= 0 || len > 256 || len % 16 != 0) return;
    
    RxItem item;
    memcpy(item.mac, mac, 6);
    memcpy(item.data, data, len);
    item.len = len;
    xQueueSendFromISR(recvQueue, &item, NULL);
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

void processAppQueue() {
    AppMsg item;
    while (xQueueReceive(appRecvQueue, &item, 0) == pdPASS) {
        JsonDocument doc;
        if (deserializeJson(doc, item.jsonStr) != DeserializationError::Ok) continue;

        lastReceiveTime = millis();
        myNex.writeStr("tStatus.txt", "GW ONLINE");
        Serial.println("[LCD-RX] " + String(item.jsonStr));

        if (!doc["ack"].isNull()) {
            removePending(doc["ack"] | 0);
            continue;
        }

        if (!doc["id_ack"].isNull()) {
            uint16_t incomingId = doc["id_ack"] | 0;
            sendAck(incomingId);
            if (isDuplicateMessage(incomingId)) continue;
        }

        if (doc["gw"] == true) {
            if (isNodePairing || !channelLocked) {
                channelLocked = true;
                isNodePairing = false;
                memcpy(gatewayMac, item.mac, 6);

                if (esp_now_is_peer_exist(gatewayMac)) {
                    esp_now_del_peer(gatewayMac);
                }
                esp_now_peer_info_t peerInfo = {};
                memcpy(peerInfo.peer_addr, gatewayMac, 6);
                peerInfo.channel = WiFi.channel();
                peerInfo.encrypt = false;
                esp_now_add_peer(&peerInfo);

                prefs.begin("net", false);
                prefs.putBytes("macGW", gatewayMac, 6);
                prefs.end();

                Serial.println("[LCD] Gateway ditemukan");

                JsonDocument hello;
                hello["hello"] = true;
                hello["role"] = DEVICE_ROLE;
                hello["node"] = NODE_ID;
                String msgH;
                serializeJson(hello, msgH);
                enqueueEspNow(gatewayMac, msgH);
            }
            continue;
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
        else if (tipe == "cfg_resp") {
            handleCfgResp(doc);
        }
        else if (tipe == "log") {
            tulisLog(doc["msg"] | "");
        }
        else if (tipe == "cmd") {
            String cmd = doc["cmd"] | "";
            String to = doc["to"] | "";
            int id = doc["id"] | -1;

            if ((to == DEVICE_ROLE || to == "all") && (id == 0 || id == NODE_ID)) {
                if (cmd == "factory_reset") {
                    tulisLog("[FACTORY] Reset dari gateway");
                    factoryResetLcdLocal();
                }
            }
        }
    }
}

// =====================================================
// SCAN & BOOT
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
            esp_now_register_send_cb(onLcdSendCb); // Daftarkan hardware flow control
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

// Helper agar fungsi scan wifi channel tidak membuat layar dan sistem hang
void startBackgroundScan() {
    if (!isNodePairing) {
        xTaskCreate(
            [](void*) {
                startNodePairing();
                vTaskDelete(NULL);
            },
            "ScanTask",
            4096,
            NULL,
            1,
            NULL
        );
    }
}

// =====================================================
// SERIAL COMMAND IMPLEMENTATION
// =====================================================
void serialPrintHelp() {
    Serial.println("=== LCD SERIAL COMMANDS ===");
    Serial.println("HELP");
    Serial.println("LAMP <lampId> <0|1|0-255>");
    Serial.println("GROUP <groupId> <0|1|0-255>");
    Serial.println("SLIDER <sliderId> <0-255>");
    Serial.println("LOADMAP <lampId>");
    Serial.println("SAVEMAP <lampId> <role> <node> <pin> <group>");
    Serial.println("CLEARMAP <lampId>");
    Serial.println("PAIRGW");
    Serial.println("LISTNODE");
    Serial.println("SHOWMAP");
    Serial.println("PAIRSW [lampId]");
    Serial.println("UNPAIRSW [lampId]");
    Serial.println("CLEARALLSW");
    Serial.println("RESETNODE [lampId]");
    Serial.println("FACTORYNODE [lampId]");
    Serial.println("PAIRLCD");
}

void cmd_help(SerialCommands *sender) {
    serialPrintHelp();
}

void cmd_lamp(SerialCommands *sender) {
    char *a1 = sender->Next();
    char *a2 = sender->Next();
    if (!a1 || !a2) {
        sender->GetSerial()->println("Usage: LAMP <lampId> <0|1|0-255>");
        return;
    }
    int lampId = atoi(a1);
    int value = atoi(a2);
    if (value == 1) value = 255;
    sendLampCmdById(lampId, value);
}

void cmd_group(SerialCommands *sender) {
    char *a1 = sender->Next();
    char *a2 = sender->Next();
    if (!a1 || !a2) {
        sender->GetSerial()->println("Usage: GROUP <groupId> <0|1|0-255>");
        return;
    }
    int groupId = atoi(a1);
    int value = atoi(a2);
    if (value == 1) value = 255;
    sendGroupCmdById(groupId, value);
}

void cmd_slider(SerialCommands *sender) {
    char *a1 = sender->Next();
    char *a2 = sender->Next();
    if (!a1 || !a2) {
        sender->GetSerial()->println("Usage: SLIDER <sliderId> <0-255>");
        return;
    }
    sendSliderCmdById(atoi(a1), atoi(a2));
}

void cmd_loadmap(SerialCommands *sender) {
    char *a1 = sender->Next();
    if (!a1) {
        sender->GetSerial()->println("Usage: LOADMAP <lampId>");
        return;
    }
    sendLoadMapCmd(atoi(a1));
}

void cmd_savemap(SerialCommands *sender) {
    char *a1 = sender->Next();
    char *a2 = sender->Next();
    char *a3 = sender->Next();
    char *a4 = sender->Next();
    char *a5 = sender->Next();

    if (!a1 || !a2 || !a3 || !a4 || !a5) {
        sender->GetSerial()->println("Usage: SAVEMAP <lampId> <role> <node> <pin> <group>");
        return;
    }

    sendSaveMapCmd(atoi(a1), String(a2), atoi(a3), atoi(a4), atoi(a5), true);
}

void cmd_factoryall(SerialCommands *sender) {
    JsonDocument d;
    d["cmd"] = "factory_reset_all";
    sendCfg(d);
    tulisLog("[FACTORY] Minta reset semua modul");
}

void cmd_clearmap(SerialCommands *sender) {
    char *a1 = sender->Next();
    if (!a1) {
        sender->GetSerial()->println("Usage: CLEARMAP <lampId>");
        return;
    }
    sendSaveMapCmd(atoi(a1), "", 0, 0, 0, false);
}

void cmd_pairgw(SerialCommands *sender) {
    sendGatewayPairingCmd(true);
}

void cmd_listnode(SerialCommands *sender) {
    sendListNodeCmd();
}

void cmd_showmap(SerialCommands *sender) {
    serialPrintCurrentMap();
}

void cmd_pairsw(SerialCommands *sender) {
    char *a1 = sender->Next();
    if (a1) {
        JsonDocument d; d["cmd"] = "pair_rf_channel"; d["lamp"] = atoi(a1); sendCfg(d);
        tulisLog("[CFG] Pair saklar L" + String(a1));
    } else sendServiceByAction(1);
}

void cmd_unpairsw(SerialCommands *sender) {
    char *a1 = sender->Next();
    if (a1) {
        JsonDocument d; d["cmd"] = "unpair_rf_channel"; d["lamp"] = atoi(a1); sendCfg(d);
        tulisLog("[CFG] Hapus saklar L" + String(a1));
    } else sendServiceByAction(2);
}

void cmd_clearallsw(SerialCommands *sender) {
    JsonDocument d; 
    d["cmd"] = "unpair_rf_global"; 
    sendCfg(d);
    tulisLog("[CFG] Hapus SEMUA memori RF di sistem");
}

void cmd_resetnode(SerialCommands *sender) {
    char *a1 = sender->Next();
    if (a1) {
        JsonDocument d; d["cmd"] = "reset_node"; d["lamp"] = atoi(a1); sendCfg(d);
        tulisLog("[CFG] Restart node milik L" + String(a1));
    } else sendServiceByAction(4);
}

void cmd_factorynode(SerialCommands *sender) {
    char *a1 = sender->Next();
    if (a1) {
        JsonDocument d; d["cmd"] = "factory_reset_node"; d["lamp"] = atoi(a1); sendCfg(d);
        tulisLog("[CFG] Factory reset node milik L" + String(a1));
    } else sendServiceByAction(5);
}

void cmd_unrecognized(SerialCommands *sender, const char *cmd) {
    sender->GetSerial()->print("Unknown command: ");
    sender->GetSerial()->println(cmd ? cmd : "(null)");
    serialPrintHelp();
}

void cmd_pairlcd(SerialCommands *sender) {
    tulisLog("[PAIR] LCD scan gateway...");
    startBackgroundScan();
}

void setupSerialCommands() {
    serial_commands_pc.SetDefaultHandler(cmd_unrecognized);

    serial_commands_pc.AddCommand(&cmd_help_);
    serial_commands_pc.AddCommand(&cmd_lamp_);
    serial_commands_pc.AddCommand(&cmd_group_);
    serial_commands_pc.AddCommand(&cmd_slider_);
    serial_commands_pc.AddCommand(&cmd_loadmap_);
    serial_commands_pc.AddCommand(&cmd_savemap_);
    serial_commands_pc.AddCommand(&cmd_clearmap_);
    serial_commands_pc.AddCommand(&cmd_pairgw_);
    serial_commands_pc.AddCommand(&cmd_listnode_);
    serial_commands_pc.AddCommand(&cmd_pairsw_);
    serial_commands_pc.AddCommand(&cmd_unpairsw_);
    serial_commands_pc.AddCommand(&cmd_clearall_);
    serial_commands_pc.AddCommand(&cmd_resetnode_);
    serial_commands_pc.AddCommand(&cmd_factory_);
    serial_commands_pc.AddCommand(&cmd_showmap_);
    serial_commands_pc.AddCommand(&cmd_factoryall_);
    serial_commands_pc.AddCommand(&cmd_pairlcd_);
    

    Serial.println("[SERIAL] Commands ready. Type HELP");
}

// =====================================================
// SETUP & LOOP
// =====================================================
void setup() {
    Serial.begin(115200);
    setupSerialCommands();

    Serial2.begin(115200, SERIAL_8N1, 16, 17);
    myNex.begin(115200);

    sendQueueHigh = xQueueCreate(20, sizeof(QueueItem)); // HIGH: cmd kontrol
    sendQueue     = xQueueCreate(60, sizeof(QueueItem)); // NORMAL: cfg, ack, hello
    recvQueue     = xQueueCreate(30, sizeof(RxItem));
    appRecvQueue  = xQueueCreate(30, sizeof(AppMsg));

    // Bebankan Kriptografi AES dan ESPNOW MAC Layer ke Core 0
    xTaskCreatePinnedToCore(processSendQueue, "TxTask", 4096, NULL, 2, NULL, 0);
    xTaskCreatePinnedToCore(cryptoRxTask, "CryptoRx", 4096, NULL, 2, NULL, 0);

    pinMode(0, INPUT_PULLUP);
    WiFi.mode(WIFI_STA);
    esp_wifi_set_ps(WIFI_PS_NONE);
    aes128.setKey(aesKey, 16);

    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 0);
    if (prefs.getBytesLength("macGW") == 6) {
        prefs.getBytes("macGW", gatewayMac, 6);
    }
    prefs.end();

    tulisLog("LCD Generik Siap");

    if (savedCh > 0 && gatewayMac[0] != 0) {
        esp_wifi_set_channel(savedCh, WIFI_SECOND_CHAN_NONE);
        easyEspNow.begin(savedCh, WIFI_IF_STA, 1, true);
        easyEspNow.onDataReceived(onRecv);
        esp_now_register_send_cb(onLcdSendCb); // Daftarkan hardware flow control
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
    serial_commands_pc.ReadSerial();
    processAppQueue();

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

        if (millis() - pressTime < 5000) {
            startBackgroundScan();
        }
    }

    if (isNodePairing && millis() > nodePairingTimeout) {
        isNodePairing = false;
    }

    static uint32_t lastHello = 0;
    if (channelLocked && millis() - lastHello > 30000) {
        lastHello = millis();

        JsonDocument h;
        h["hello"] = true;
        h["role"] = DEVICE_ROLE;
        h["node"] = NODE_ID;
        String msg;
        serializeJson(h, msg);
        enqueueEspNow(gatewayMac, msg);
    }

    static uint32_t lastGwCheck = 0;
    if (millis() - lastGwCheck > 5000) {
        lastGwCheck = millis();
        if (channelLocked && millis() - lastReceiveTime > 15000) {
            tulisLog("[GW] Gateway Offline! Mencari ulang...");
            myNex.writeStr("tStatus.txt", "GW OFFLINE");
            channelLocked = false;
            startBackgroundScan();
        }
    }

    processPending();
}