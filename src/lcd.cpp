#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <SerialCommands.h>
#include "../include/config.h"

// ==============================
// GLOBAL VARIABLES
// ==============================
#define NODE_ID 2            
#define DEVICE_ROLE ROLE_LCD 
int CURRENT_LOG_LEVEL = 2;

AES128 aes128;
Preferences prefs;

uint8_t gatewayMac[6] = {0, 0, 0, 0, 0, 0};

bool channelLocked = false;
uint32_t lastReceiveTime = 0;

char serial_buffer[256];
SerialCommands serial_commands(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");

// --- LOGIKA PAIRING NODE ---
bool isNodePairing = false;
uint32_t nodePairingTimeout = 0;
#define NODE_PAIR_DURATION 60000 

// ==============================
// FUNGSI ENKRIPSI & KIRIM
// ==============================

// FUNGSI UNTUK MENGIRIM DATA KE NEXTION
void sendToNextion(String objName, int value) {
    Serial.print(objName);
    Serial.print(".val=");
    Serial.print(value);
    Serial.write(0xFF);
    Serial.write(0xFF);
    Serial.write(0xFF);
}

void sendEncrypted(uint8_t *mac, JsonDocument& doc) {
    String msg;
    serializeJson(doc, msg);

    size_t len = msg.length() + 1;
    size_t pad = (16 - (len % 16)) % 16;
    size_t total = len + pad;

    uint8_t buff[256];
    uint8_t cipher[256];
    memset(buff, 0, sizeof(buff));
    memcpy(buff, msg.c_str(), len);

    for (size_t i = len; i < total; i++) buff[i] = pad;
    for (int i = 0; i < total; i += 16) aes128.encryptBlock(cipher + i, buff + i);

    esp_err_t hasil = esp_now_send(mac, cipher, total);
}

// ==============================
// PERINTAH DARI NEXTION -> KE GATEWAY
// ==============================
void cmd_set(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next(); char *pin = s->Next(); char *val = s->Next();
    if (!role || !id || !pin || !val) return;
    
    JsonDocument d; 
    d["type"] = "cmd"; d["from"] = DEVICE_ROLE; d["to"] = role; d["id"] = atoi(id); 
    d["cmd"] = "set"; d["p"] = atoi(pin); d["v"] = atoi(val);
    sendEncrypted(gatewayMac, d); 
}

void cmd_all(SerialCommands *s) {
    char *role = s->Next(); char *val = s->Next();
    if (!role || !val) return;
    
    JsonDocument d; 
    d["type"] = "cmd"; d["from"] = DEVICE_ROLE; d["to"] = role; d["id"] = 0; // 0 = SEMUA
    d["cmd"] = "all"; d["v"] = atoi(val);
    sendEncrypted(gatewayMac, d);
}

void cmd_req(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next();
    JsonDocument d; 
    d["type"] = "cmd"; d["from"] = DEVICE_ROLE; d["to"] = role ? role : "all"; 
    d["id"] = id ? atoi(id) : 0;
    d["cmd"] = "req"; 
    sendEncrypted(gatewayMac, d);
}

void cmd_multi(SerialCommands *s) {
    char *role = s->Next(); char *id = s->Next();
    if (!role || !id) return;

    // 1. Kumpulkan semua angka
    int temp[15];
    int count = 0;
    char *arg;
    while ((arg = s->Next()) != NULL && count < 15) {
        temp[count] = atoi(arg);
        count++;
    }

    if (count < 2) return;

    JsonDocument d; 
    d["type"] = "cmd"; 
    d["from"] = DEVICE_ROLE; 
    d["to"] = role; 
    d["id"] = atoi(id); 
    d["cmd"] = "multi"; 
    
    // 2. Angka paling akhir adalah Nilai Terang (v)
    d["v"] = temp[count - 1];

    // 3. Sisanya dimasukkan ke daftar Pin
    JsonArray arr = d["ch"].to<JsonArray>();
    for (int i = 0; i < count - 1; i++) {
        arr.add(temp[i]);
    }
    
    sendEncrypted(gatewayMac, d); 
}

// ==============================
// TERIMA STATUS DARI GATEWAY -> KE NEXTION
// ==============================
void onRecv(const uint8_t *mac, const uint8_t *data, int len, espnow_frame_recv_info_t *info) {
    lastReceiveTime = millis();
    
    uint8_t dec[256];
    memset(dec, 0, sizeof(dec));
    
    if (len <= 0 || len > 256 || len % 16 != 0) return;
    for (int i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) != DeserializationError::Ok) return;

    if (doc["gw"] == true) {
        if (isNodePairing || !channelLocked) {
            channelLocked = true;
            isNodePairing = false; 
            
            memcpy(gatewayMac, mac, 6); 
            easyEspNow.addPeer(gatewayMac);

            prefs.begin("net", false);
            prefs.putBytes("macGW", gatewayMac, 6);
            prefs.end();
            
            Serial.println("[LCD] Gateway Ditemukan! MAC & Channel Disimpan.");
        }
        return;
    }

    if (doc.containsKey("id_ack")) {
        JsonDocument ackDoc; 
        ackDoc["ack"] = doc["id_ack"];
        sendEncrypted(gatewayMac, ackDoc);
        // PENTING: Jangan gunakan 'return;' di sini agar perintah di bawahnya tetap dieksekusi
    }

    // FILTER PROTOKOL STANDAR BARU
    String tipe = doc["type"] | "";

    if (tipe == "status") {
        String fromRole = doc["from"] | "unknown";
        int nodeId = doc["id"] | -1;
        
        for (JsonObject obj : doc["ch"].as<JsonArray>()) {
            int p = obj["p"];
            int v = obj["v"];
            
            // Membuat nama variabel sesuai format Nextion
            // Contoh hasil: d1_p0 (Artinya: dimmer 1, pin 0)
            String nextionVar = "";
            if (fromRole == "dimmer") nextionVar = "d" + String(nodeId) + "_p" + String(p);
            else if (fromRole == "relay") nextionVar = "r" + String(nodeId) + "_p" + String(p);
            
            // Kirim ke layar Nextion
            if (nextionVar != "") {
                sendToNextion(nextionVar, v);
            }
        }
    }

    // JIKA TERIMA WAKTU (JAM & TANGGAL)
    else if (tipe == "time") {
        String jam = doc["jam"] | "";
        String tgl = doc["tgl"] | "";

        // 1. Kirim Jam ke Nextion (tJam)
        if (jam != "") {
            Serial.print("tJam.txt=\"");
            Serial.print(jam);
            Serial.print("\"");
            Serial.write(0xFF);
            Serial.write(0xFF);
            Serial.write(0xFF);
        }

        // 2. Kirim Tanggal ke Nextion (tTanggal)
        if (tgl != "") {
            Serial.print("tTanggal.txt=\"");
            Serial.print(tgl);
            Serial.print("\"");
            Serial.write(0xFF);
            Serial.write(0xFF);
            Serial.write(0xFF);
        }
        return; 
    }
}

// ==============================
// SCAN CHANNEL GATEWAY
// ==============================
void fastScan() {
    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 1);
    prefs.end();

    uint8_t channels[] = {savedCh, 1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13};
    
    for (uint8_t c : channels) {
        if (c == 0) continue;
        WiFi.disconnect();
        esp_wifi_set_channel(c, WIFI_SECOND_CHAN_NONE);
        delay(10);
        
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
                delay(10);
            }
        }
    }
    Serial.println("[SCAN] Gateway tidak ditemukan.");
}

void startNodePairing() {
    isNodePairing = true;
    nodePairingTimeout = millis() + NODE_PAIR_DURATION;
    Serial.println("====================================");
    Serial.println("[SYSTEM] Mode Pairing Aktif! (1 Menit)");
    Serial.println("[SYSTEM] Sedang mencari Gateway...");
    Serial.println("====================================");
    fastScan(); 
}

// ==============================
// SETUP 
// ==============================
void setup() {
    Serial.begin(115200); 
    pinMode(0, INPUT_PULLUP); 
    WiFi.mode(WIFI_STA);
    aes128.setKey(aesKey, 16);

    serial_commands.AddCommand(new SerialCommand("SET", cmd_set));
    serial_commands.AddCommand(new SerialCommand("ALL", cmd_all));
    serial_commands.AddCommand(new SerialCommand("REQ", cmd_req));
    serial_commands.AddCommand(new SerialCommand("MULTI", cmd_multi));

    prefs.begin("net", true);
    uint8_t savedCh = prefs.getUInt("ch", 0);
    if (prefs.getBytesLength("macGW") == 6) {
        prefs.getBytes("macGW", gatewayMac, 6);
    }
    prefs.end();

    if (savedCh > 0 && gatewayMac[0] != 0) {
        esp_wifi_set_channel(savedCh, WIFI_SECOND_CHAN_NONE);
        easyEspNow.begin(savedCh, WIFI_IF_STA, 1, true);
        easyEspNow.onDataReceived(onRecv);
        easyEspNow.addPeer(gatewayMac);
        channelLocked = true; 
        Serial.printf("[SYSTEM] Menggunakan Channel lama: %d\n", savedCh);
        
        JsonDocument hello;
        hello["hello"] = true;
        hello["role"] = DEVICE_ROLE;
        hello["node"] = NODE_ID;
        sendEncrypted(gatewayMac, hello);
        
        // REQ STANDAR BARU
        JsonDocument req;
        req["type"] = "cmd"; req["from"] = DEVICE_ROLE; req["to"] = "all"; req["id"] = 0;
        req["cmd"] = "req"; 
        sendEncrypted(gatewayMac, req);
    } else {
        Serial.println("[SYSTEM] Belum ada koneksi. Tekan tombol BOOT (GPIO 0) untuk Pairing.");
    }
}

// ==============================
// LOOP
// ==============================
void loop() {
    serial_commands.ReadSerial();

    if (digitalRead(0) == LOW) {
        uint32_t pressTime = millis();
        while (digitalRead(0) == LOW) {
            if (millis() - pressTime > 5000) {
                Serial.println("[SYSTEM] MENGHAPUS SEMUA MEMORI...");
                prefs.begin("net", false); prefs.clear(); prefs.end();
                Serial.println("[SYSTEM] Memori Bersih! Merestart...");
                delay(1000);
                ESP.restart();
            }
        }
        if (millis() - pressTime < 5000) {
            startNodePairing(); 
        }
    }

    if (isNodePairing && (millis() > nodePairingTimeout)) {
        isNodePairing = false;
        Serial.println("[SYSTEM] Pairing Timeout. Berhenti mencari.");
    }

    static uint32_t lastHello = 0;
    if (channelLocked && (millis() - lastHello > 15000)) {
        lastHello = millis();
        JsonDocument h;
        h["hello"] = true;
        h["node"] = NODE_ID;
        sendEncrypted(gatewayMac, h);
    }

    vTaskDelay(10);
}