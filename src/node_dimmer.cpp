#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "RcSwitchReceiver.hpp"
#include <vector>
#include <array>

// --- KONFIGURASI LOG & TAG ---
int CURRENT_LOG_LEVEL = 2;
const char *MAIN_TAG = "DIMMER_NODE";

// --- KONFIGURASI HARDWARE ---
const int pinLampu[] = {4, 5, 12, 27, 32, 33};
const int jumlahPin = 6;
#define RX433_DATA_PIN 25
#define PAIR_BUTTON_PIN 0
#define STATUS_LED_PIN 14

// --- VARIABEL RF & PAIRING ---
uint32_t savedIDs[6];
uint32_t masterID = 0;
bool isPairingMode = false;
int pairingTarget = -1;
uint32_t pairingTimeout = 0;
uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;
const int RF_DEBOUNCE = 500;

Preferences prefs;
static RcSwitchReceiver<RX433_DATA_PIN> rcSwitchReceiver;

// Protokol RF (Sesuai kode asli Anda)
DATA_ISR_ATTR static const RxProtocolTable<
    makeTimingSpec<1, 33, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec<2, 350, 20, 1, 31, 1, 3, 3, 1, false>,
    makeTimingSpec<3, 33, 20, 1, 10, 1, 3, 3, 1, false>,
    makeTimingSpec<4, 33, 20, 30, 71, 4, 11, 9, 6, false>>
    rxProtocolTable;

// --- Variabel Global ---
uint8_t lastSenderMac[6];
bool hasSender = false;
// Gunakan struct agar lebih rapi dan mudah di-manage
struct PeerNode
{
    uint8_t mac[6];
};

std::vector<PeerNode> lcdList;

// --- KONFIGURASI KOMUNIKASI & AES ---
uint8_t wifiChannel = 6;
AES128 aes128;
byte key[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};

// --- FUNGSI FEEDBACK KE GATEWAY ---
void kirimStatusKeGateway() // Hapus parameter pin dan nilai
{
    if (lcdList.empty())
        return;

    JsonDocument doc;
    JsonArray statusArray = doc.to<JsonArray>();

    // Ambil data dari semua 6 pin
    for (int i = 0; i < jumlahPin; i++)
    {
        JsonObject pinStatus = statusArray.add<JsonObject>();
        pinStatus["p"] = pinLampu[i];
        pinStatus["v"] = ledcRead(i);
    }

    String jsonString;
    serializeJson(doc, jsonString);

    // Enkripsi
    size_t plain_size = jsonString.length() + 1;
    size_t total_size = plain_size + (16 - (plain_size % 16));
    static byte padded_buff[128];
    static byte cipher[128];
    memset(padded_buff, 0, 128);
    memcpy(padded_buff, jsonString.c_str(), plain_size);

    for (size_t i = plain_size; i < total_size; i++)
        padded_buff[i] = (byte)(total_size - plain_size);
    for (int i = 0; i < total_size; i += 16)
        aes128.encryptBlock(cipher + i, padded_buff + i);

    // Broadcast ke semua LCD
    for (auto &node : lcdList)
    {
        esp_now_send(node.mac, cipher, total_size);
        delay(5); // Jeda aman untuk radio ESP-NOW
    }
}

// --- FUNGSI KONTROL LAMPU ---
void updateLampu(int targetPin, int value, bool feedback = true)
{
    for (int i = 0; i < jumlahPin; i++)
    {
        if (pinLampu[i] == targetPin)
        {
            ledcWrite(i, constrain(value, 0, 255));
            if (feedback)
            {
                kirimStatusKeGateway(); // Mengirim snapshot 6 pin sekaligus
            }
            return;
        }
    }
}

void toggleLampu(int targetPin)
{
    for (int i = 0; i < jumlahPin; i++)
    {
        if (pinLampu[i] == targetPin)
        {
            int nextVal = (ledcRead(i) > 0) ? 0 : 255;
            updateLampu(targetPin, nextVal);
            return;
        }
    }
}

// --- LOGIKA RF DATA ---
void handleRFData(uint32_t val)
{
    if (val == lastRFValue && (millis() - lastRFTime < RF_DEBOUNCE))
        return;

    if (isPairingMode)
    {
        prefs.begin("rf_ids", false);
        if (pairingTarget < jumlahPin)
        {
            char k[10];
            sprintf(k, "id%d", pairingTarget);
            prefs.putUInt(k, val);
            savedIDs[pairingTarget] = val;
        }
        else
        {
            prefs.putUInt("idM", val);
            masterID = val;
        }
        prefs.end();
        Serial.println("[Pairing] Berhasil disimpan!");
        isPairingMode = false;
        digitalWrite(STATUS_LED_PIN, LOW);
    }
    else
    {
        if (val != 0)
        {
            bool matched = false;
            if (val == masterID)
            {
                for (int i = 0; i < jumlahPin; i++)
                    toggleLampu(pinLampu[i]);
                matched = true;
            }
            else
            {
                for (int i = 0; i < jumlahPin; i++)
                {
                    if (val == savedIDs[i])
                    {
                        toggleLampu(pinLampu[i]);
                        matched = true;
                        break;
                    }
                }
            }
            if (matched)
            {
                lastRFTime = millis();
                lastRFValue = val;
            }
        }
    }
}

// --- TASK CORE 0 (RF & TOMBOL) ---
void RF_Core0_Task(void *pvParameters)
{
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    for (;;)
    {
        static uint32_t pressStart = 0;
        static int clicks = 0;
        static uint32_t lastClick = 0;

        if (digitalRead(PAIR_BUTTON_PIN) == LOW)
        {
            if (pressStart == 0)
                pressStart = millis();
        }
        else if (pressStart != 0)
        {
            uint32_t dur = millis() - pressStart;
            pressStart = 0;
            if (dur > 5000)
            {
                pairingTarget = 6;
                isPairingMode = true;
                pairingTimeout = millis() + 15000;
            }
            else if (dur > 50)
            {
                clicks++;
                lastClick = millis();
            }
        }

        if (clicks > 0 && millis() - lastClick > 500)
        {
            if (clicks <= jumlahPin)
            {
                pairingTarget = clicks - 1;
                isPairingMode = true;
                pairingTimeout = millis() + 15000;
            }
            clicks = 0;
        }

        if (rcSwitchReceiver.available())
        {
            handleRFData(rcSwitchReceiver.receivedValue());
            rcSwitchReceiver.resetAvailable();
        }

        if (isPairingMode)
        {
            digitalWrite(STATUS_LED_PIN, (millis() / 150) % 2);
            if (millis() > pairingTimeout)
                isPairingMode = false;
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}

// --- CALLBACK ESP-NOW ---
void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame)
{
    // 1. CEK & DAFTAR PEER OTOMATIS (Dinamis)
    bool sudahAdaDiDaftar = false;
    for (int i = 0; i < lcdList.size(); i++)
    {
        if (memcmp(lcdList[i].mac, sender, 6) == 0)
        {
            sudahAdaDiDaftar = true;
            break;
        }
    }

    if (!sudahAdaDiDaftar)
    {
        PeerNode tamuBaru;
        memcpy(tamuBaru.mac, sender, 6);
        lcdList.push_back(tamuBaru);

        esp_now_peer_info_t peerInfo = {};
        memcpy(peerInfo.peer_addr, sender, 6);
        peerInfo.channel = wifiChannel;
        peerInfo.encrypt = false;
        esp_now_add_peer(&peerInfo);
        Serial.println("[System] LCD baru terdeteksi dan dicatat.");
    }
    memcpy(lastSenderMac, sender, 6);
    hasSender = true;

    // 2. DEKRIPSI DATA
    static byte dec_padded[128];
    memset(dec_padded, 0, 128);
    for (size_t i = 0; i < len; i += 16)
        aes128.decryptBlock(dec_padded + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char *)dec_padded) == DeserializationError::Ok)
    {
        // A. KONTROL LAMPU BIASA (SET_DIM)
        if (!doc["p"].isNull() && !doc["v"].isNull())
        {
            updateLampu(doc["p"], doc["v"]);
        }

        // B. FITUR PAIRING (Start)
        else if (doc["pair_cmd"] == "start")
        {
            int pinTarget = doc["target_pin"];
            for (int i = 0; i < jumlahPin; i++)
            {
                if (pinLampu[i] == pinTarget)
                {
                    pairingTarget = i;
                    isPairingMode = true;
                    pairingTimeout = millis() + 20000;
                    updateLampu(pinTarget, 255, false);
                    delay(200);
                    updateLampu(pinTarget, 0, false);
                    break;
                }
            }
        }

        // C. FITUR HAPUS PAIRING (Clear)
        else if (doc["pair_cmd"] == "clear")
        {
            int pinTarget = doc["target_pin"];
            prefs.begin("rf_ids", false);
            for (int i = 0; i < jumlahPin; i++)
            {
                if (pinLampu[i] == pinTarget)
                {
                    char k[10];
                    sprintf(k, "id%d", i);
                    prefs.remove(k);
                    savedIDs[i] = 0;
                    for (int k = 0; k < 3; k++)
                    {
                        updateLampu(pinTarget, 255, false);
                        delay(100);
                        updateLampu(pinTarget, 0, false);
                        delay(100);
                    }
                    break;
                }
            }
            prefs.end();
        }

        // D. HAPUS MEMORI
        else if (doc["cmd"] == "clear_mem")
        {
            Serial.println("[System] Menerima perintah hapus memori!");
            for (auto &node : lcdList)
            {
                esp_now_del_peer(node.mac);
            }
            lcdList.clear();
            for (int k = 0; k < 3; k++)
            {
                for (int i = 0; i < jumlahPin; i++)
                    updateLampu(pinLampu[i], 255, false);
                delay(100);
                for (int i = 0; i < jumlahPin; i++)
                    updateLampu(pinLampu[i], 0, false);
                delay(100);
            }
            return;
        }

        // E. RF SAVE
        else if (!doc["rf_save"].isNull())
        {
            uint32_t newRF = doc["rf_save"];
            int pinTarget = doc["p"];
            prefs.begin("rf_ids", false);
            for (int i = 0; i < jumlahPin; i++)
            {
                if (pinLampu[i] == pinTarget)
                {
                    char k[10];
                    sprintf(k, "id%d", i);
                    prefs.putUInt(k, newRF);
                    savedIDs[i] = newRF;
                    break;
                }
            }
            prefs.end();
        }

        // F. KONTROL GLOBAL (ALL ON/OFF)
        else if (!doc["all"].isNull())
        {
            int val = doc["all"];
            for (int i = 0; i < jumlahPin; i++)
                updateLampu(pinLampu[i], val, false);

            // Panggil tanpa parameter
            kirimStatusKeGateway();
        }

        // G. REQUEST STATUS
        else if (!doc["req"].isNull())
        {
            // Panggil tanpa parameter (mengirim snapshot semua pin)
            kirimStatusKeGateway();
        }

        // Tambahkan di dalam onEspNowRecv (di bagian bawah, setelah pengecekan cmd lain)

        else if (doc["cmd"] == "reset")
        {
            Serial.println("[System] Perintah RESET diterima dari Gateway!");

            // Efek visual sebelum mati (opsional: kedip cepat)
            for (int i = 0; i < 5; i++)
            {
                for (int j = 0; j < jumlahPin; j++)
                    updateLampu(pinLampu[j], 255, false);
                delay(50);
                for (int j = 0; j < jumlahPin; j++)
                    updateLampu(pinLampu[j], 0, false);
                delay(50);
            }

            // Lakukan restart ESP32
            ESP.restart();
        }
    }
}

void setup()
{
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);

    // TAMPILKAN MAC ADDRESS (Gunakan ini untuk diisi di kode Gateway)
    Serial.print("\n[INFO] MAC Address Dimmer ini: ");
    Serial.println(WiFi.macAddress());

    aes128.setKey(key, 16);
    pinMode(PAIR_BUTTON_PIN, INPUT_PULLUP);
    pinMode(STATUS_LED_PIN, OUTPUT);

    for (int i = 0; i < jumlahPin; i++)
    {
        ledcSetup(i, 5000, 8);
        ledcAttachPin(pinLampu[i], i);
    }

    prefs.begin("rf_ids", true);
    for (int i = 0; i < jumlahPin; i++)
    {
        char k[10];
        sprintf(k, "id%d", i);
        savedIDs[i] = prefs.getUInt(k, 0);
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();

    easyEspNow.begin(wifiChannel, WIFI_IF_STA, 1, true);
    easyEspNow.onDataReceived(onEspNowRecv);

    xTaskCreatePinnedToCore(RF_Core0_Task, "RF_Task", 4096, NULL, 5, NULL, 0);
}

void loop() { vTaskDelay(pdMS_TO_TICKS(1000)); }