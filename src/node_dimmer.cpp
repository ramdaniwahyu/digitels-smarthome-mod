#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include "RcSwitchReceiver.hpp"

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

// --- KONFIGURASI KOMUNIKASI & AES ---
uint8_t wifiChannel = 6;
uint8_t gatewayMac[] = {0xB0, 0xA7, 0x32, 0x34, 0x44, 0xE4}; // B0:A7:32:34:44:E4
AES128 aes128;
byte key[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};

// --- FUNGSI FEEDBACK KE GATEWAY ---
void kirimStatusKeGateway(int pin, int nilai)
{
    JsonDocument doc;
    doc["p"] = pin;
    doc["v"] = nilai;
    String jsonString;
    serializeJson(doc, jsonString);

    size_t plain_size = jsonString.length() + 1;
    size_t total_size = plain_size + (16 - (plain_size % 16));
    static byte padded_buff[128];
    static byte cipher[128];
    memset(padded_buff, 0, 128);
    memcpy(padded_buff, jsonString.c_str(), plain_size);

    for (size_t i = plain_size; i < total_size; i++)
        padded_buff[i] = (byte)(total_size - plain_size);
    for (size_t i = 0; i < total_size; i += 16)
        aes128.encryptBlock(cipher + i, padded_buff + i);

    easyEspNow.send(gatewayMac, cipher, total_size);
}

// --- FUNGSI KONTROL LAMPU ---
void updateLampu(int targetPin, int value, bool feedback = true)
{
    for (int i = 0; i < jumlahPin; i++)
    {
        if (pinLampu[i] == targetPin)
        {
            int v = constrain(value, 0, 255);
            ledcWrite(i, v);
            if (feedback)
                kirimStatusKeGateway(targetPin, v);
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
    static byte dec_padded[128];

    // --- 1. DEKRIPSI AES (JANGAN DIHAPUS) ---
    for (size_t i = 0; i < len; i += 16)
        aes128.decryptBlock(dec_padded + i, data + i);

    byte pad = dec_padded[len - 1];
    if (pad >= 1 && pad <= 16)
    {

        JsonDocument doc; // Pastikan menggunakan JsonDocument untuk ArduinoJson V7
        DeserializationError error = deserializeJson(doc, (char *)dec_padded);

        if (error == DeserializationError::Ok)
        {

            // --- 2. LOGIKA KONTROL PIN (Dari LCD atau Radio Gateway) ---
            // Ini menangani perintah tunggal seperti SET_DIM
            if (doc.containsKey("p") && doc.containsKey("v"))
            {
                updateLampu(doc["p"], doc["v"]);
                Serial.printf("[Node] Perintah Pin %d ke Nilai %d\n", (int)doc["p"], (int)doc["v"]);
            }

            // --- 3. LOGIKA PAIRING JARAK JAUH (Fitur Baru) ---
            // Menerima data hasil tangkapan RF dari Radio Gateway
            else if (doc.containsKey("rf_save"))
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
                        savedIDs[i] = newRF; // Update memori aktif
                        Serial.printf("[Node] RF %u disimpan untuk Pin %d\n", newRF, pinTarget);
                        break;
                    }
                }
                prefs.end();
            }

            else if (doc.containsKey("pair_cmd") && doc["pair_cmd"] == "start")
            {
                int pinDicurigai = doc["target_pin"];
                for (int i = 0; i < jumlahPin; i++)
                {
                    if (pinLampu[i] == pinDicurigai)
                    {
                        pairingTarget = i;
                        isPairingMode = true;
                        pairingTimeout = millis() + 20000; // Beri waktu 20 detik

                        // EFEK VISUAL: Nyalakan lampu target sebentar sebagai tanda
                        updateLampu(pinDicurigai, 255, false);
                        delay(200);
                        updateLampu(pinDicurigai, 0, false);

                        Serial.printf("[Remote] Mode Pairing AKTIF untuk Pin: %d\n", pinDicurigai);
                        break;
                    }
                }
            }

            // Fitur hapus pairing untuk pin tertentu
            else if (doc.containsKey("pair_cmd") && doc["pair_cmd"] == "clear")
            {
                int pinTarget = doc["target_pin"];
                prefs.begin("rf_ids", false);
                for (int i = 0; i < jumlahPin; i++)
                {
                    if (pinLampu[i] == pinTarget)
                    {
                        char k[10];
                        sprintf(k, "id%d", i);
                        prefs.remove(k); // Hapus dari memori flash
                        savedIDs[i] = 0; // Reset memori aktif

                        // Feedback visual: kedip 3x
                        for (int k = 0; k < 3; k++)
                        {
                            updateLampu(pinTarget, 255, false);
                            delay(100);
                            updateLampu(pinTarget, 0, false);
                            delay(100);
                        }
                        Serial.printf("[Node] Pairing dihapus untuk Pin: %d\n", pinTarget);
                        break;
                    }
                }
                prefs.end();
            }

            // --- 4. LOGIKA KONTROL SEMUA (ALL_ON / ALL_OFF) ---
            else if (doc.containsKey("all"))
            {
                int val = doc["all"];
                for (int i = 0; i < jumlahPin; i++)
                {
                    updateLampu(pinLampu[i], val, false);
                }
                // Kirim balik status pin pertama sebagai konfirmasi ke LCD
                kirimStatusKeGateway(pinLampu[0], val);
            }

            // --- 5. LOGIKA REQUEST STATUS ---
            else if (doc.containsKey("req"))
            {
                for (int i = 0; i < jumlahPin; i++)
                {
                    // Cek status fisik pin (apakah sedang HIGH atau LOW)
                    int currentVal = digitalRead(pinLampu[i]) == HIGH ? 255 : 0;
                    kirimStatusKeGateway(pinLampu[i], currentVal);
                }
            }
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
    easyEspNow.addPeer(gatewayMac);

    xTaskCreatePinnedToCore(RF_Core0_Task, "RF_Task", 4096, NULL, 5, NULL, 0);
}

void loop() { vTaskDelay(pdMS_TO_TICKS(1000)); }