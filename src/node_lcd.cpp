#include <Arduino.h>
#include <WiFi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <SerialCommands.h>
#include <HardwareSerial.h>
#include "secrets.h" 

int CURRENT_LOG_LEVEL = 2; // 0: Muted, 1: Error, 2: Info, 3: Debug
const char* MAIN_TAG = "LCD_NODE";

// --- KONFIGURASI SERIAL ---
char serial_buffer[256];
SerialCommands serial_commands(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");
HardwareSerial nextionSerial(2); 

AES128 aes128;

// --- FUNGSI PEMBANTU NEXTION ---
void sendToNextion(String cmd) {
    nextionSerial.print(cmd);
    nextionSerial.write(0xFF);
    nextionSerial.write(0xFF);
    nextionSerial.write(0xFF);
}

// --- FUNGSI KIRIM PESAN TERENKRIPSI ---
void kirimKeModul(const uint8_t* targetMac, String jsonString) {
    size_t plain_size = jsonString.length() + 1;
    size_t total_size = plain_size + (16 - (plain_size % 16));
    static byte padded[256];
    static byte cipher[256];
    memset(padded, 0, sizeof(padded));
    memcpy(padded, jsonString.c_str(), plain_size);
    byte padVal = 16 - (plain_size % 16);
    for (size_t i = plain_size; i < total_size; i++) padded[i] = padVal;
    for (size_t i = 0; i < total_size; i += 16) aes128.encryptBlock(cipher + i, padded + i);
    easyEspNow.send((uint8_t*)targetMac, cipher, total_size);
}

// --- HANDLER PERINTAH ---

// 1. SET_DIM [ID] [PIN] [VAL]
void cmd_set_dim(SerialCommands* sender) {
    char* args_id = sender->Next();
    char* args_pin = sender->Next();
    char* args_val = sender->Next();
    if (args_id && args_pin && args_val) {
        int targetId = atoi(args_id);
        JsonDocument doc;
        doc["p"] = atoi(args_pin);
        doc["v"] = atoi(args_val);
        String msg; serializeJson(doc, msg);
        for (int i = 0; i < TOTAL_MODUL; i++) {
            if (DAFTAR_MODUL[i].id == targetId) {
                kirimKeModul(DAFTAR_MODUL[i].mac, msg);
                break;
            }
        }
    }
}

// 2. MULTI_SET [ID] [VAL] [P1] [P2]... (FITUR GRUP)
void cmd_multi_set(SerialCommands* sender) {
    char* args_id = sender->Next();
    char* args_val = sender->Next();
    if (args_id && args_val) {
        int targetId = atoi(args_id);
        int value = atoi(args_val);
        char* p = sender->Next();
        while (p != NULL) {
            JsonDocument doc;
            doc["p"] = atoi(p);
            doc["v"] = value;
            String msg; serializeJson(doc, msg);
            for (int i = 0; i < TOTAL_MODUL; i++) {
                if (DAFTAR_MODUL[i].id == targetId) kirimKeModul(DAFTAR_MODUL[i].mac, msg);
            }
            p = sender->Next();
        }
        Serial.printf("[LCD] Multi-Set Modul %d ke Nilai %d Berhasil\n", targetId, value);
    }
}

// 3. START_PAIR [ID] [PIN]
void cmd_start_pairing(SerialCommands* sender) {
    char* args_id = sender->Next();
    char* args_pin = sender->Next();
    if (args_id && args_pin) {
        int targetId = atoi(args_id);
        JsonDocument doc;
        doc["pair_cmd"] = "start";
        doc["target_id"] = targetId;
        doc["target_pin"] = atoi(args_pin);
        String msg; serializeJson(doc, msg);
        kirimKeModul(MAC_RADIO_BRIDGE, msg); // Beritahu Radio Bridge
        for (int i = 0; i < TOTAL_MODUL; i++) {
            if (DAFTAR_MODUL[i].id == targetId) kirimKeModul(DAFTAR_MODUL[i].mac, msg);
        }
    }
}

// 4. ALL_OFF_ALL (MATI TOTAL)
void cmd_all_off(SerialCommands* sender) {
    JsonDocument doc; doc["all"] = 0;
    String msg; serializeJson(doc, msg);
    for (int i = 0; i < TOTAL_MODUL; i++) kirimKeModul(DAFTAR_MODUL[i].mac, msg);
    Serial.println("[LCD] Perintah MATI SEMUA dikirim.");
}

// 5. ALL_ON_ALL (HIDUP TOTAL 100%)
void cmd_all_on(SerialCommands* sender) {
    JsonDocument doc; doc["all"] = 255;
    String msg; serializeJson(doc, msg);
    for (int i = 0; i < TOTAL_MODUL; i++) kirimKeModul(DAFTAR_MODUL[i].mac, msg);
    Serial.println("[LCD] Perintah HIDUP SEMUA dikirim.");
}

// 7. ALL_50_ALL (HIDUP TOTAL 50% / REDUP)
void cmd_all_50(SerialCommands* sender) {
    JsonDocument doc; 
    doc["all"] = 127; // 127 adalah sekitar 50% dari 255
    
    String msg; 
    serializeJson(doc, msg);
    
    for (int i = 0; i < TOTAL_MODUL; i++) {
        kirimKeModul(DAFTAR_MODUL[i].mac, msg);
    }
    Serial.println("[LCD] Perintah REDUP SEMUA (50%) dikirim.");
}

// 6. CLEAR_PAIR [ID] [PIN]
void cmd_clear_pair(SerialCommands* sender) {
    char* args_id = sender->Next();
    char* args_pin = sender->Next();
    if (args_id && args_pin) {
        JsonDocument doc; doc["cmd"] = "clear"; doc["p"] = atoi(args_pin);
        String msg; serializeJson(doc, msg);
        int targetId = atoi(args_id);
        for (int i = 0; i < TOTAL_MODUL; i++) {
            if (DAFTAR_MODUL[i].id == targetId) kirimKeModul(DAFTAR_MODUL[i].mac, msg);
        }
    }
}

// Daftarkan Perintah ke Library
SerialCommand s_set_dim("SET_DIM", cmd_set_dim);
SerialCommand s_multi_set("MULTI_SET", cmd_multi_set); // Fitur Grup
SerialCommand s_start_pair("START_PAIR", cmd_start_pairing);
SerialCommand s_all_off("ALL_OFF_ALL", cmd_all_off);
SerialCommand s_all_on("ALL_ON_ALL", cmd_all_on);
SerialCommand s_all_50("ALL_50_ALL", cmd_all_50);
SerialCommand s_clear_pair("CLEAR_PAIR", cmd_clear_pair);

// --- CALLBACK TERIMA DATA ---
void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame) {
    static byte dec[256];
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec + i, data + i);
    JsonDocument doc;
    if (deserializeJson(doc, (char*)dec) == DeserializationError::Ok) {
        if (doc.containsKey("p") && doc.containsKey("v")) {
            for (int i = 0; i < TOTAL_MODUL; i++) {
                if (memcmp(DAFTAR_MODUL[i].mac, sender, 6) == 0) {
                    // Feedback ke Nextion (Contoh sederhana)
                    if(DAFTAR_MODUL[i].id == 1 && (int)doc["p"] == 27) {
                        sendToNextion("h0.val=" + String((int)doc["v"]));
                    }
                    break;
                }
            }
        }
    }
}

void setup() {
    Serial.begin(115200);
    nextionSerial.begin(9600, SERIAL_8N1, 16, 17);
    WiFi.mode(WIFI_STA);
    aes128.setKey(AES_KEY, 16);

    if (easyEspNow.begin(WIFI_CHANNEL, WIFI_IF_STA, 1, true)) {
        easyEspNow.onDataReceived(onEspNowRecv);
        for (int i = 0; i < TOTAL_MODUL; i++) easyEspNow.addPeer((uint8_t*)DAFTAR_MODUL[i].mac);
        easyEspNow.addPeer((uint8_t*)MAC_RADIO_BRIDGE);
    }

    serial_commands.AddCommand(&s_set_dim);
    serial_commands.AddCommand(&s_multi_set);
    serial_commands.AddCommand(&s_start_pair);
    serial_commands.AddCommand(&s_all_off);
    serial_commands.AddCommand(&s_all_on);
    serial_commands.AddCommand(&s_clear_pair);
    serial_commands.AddCommand(&s_all_50);
    Serial.println("System Ready.");
}

void loop() {
    serial_commands.ReadSerial();
    if (nextionSerial.available()) {
        String input = nextionSerial.readStringUntil('\n');
        input.trim();
        if (input.length() > 0) Serial.println(input); 
    }
    vTaskDelay(pdMS_TO_TICKS(10));
}