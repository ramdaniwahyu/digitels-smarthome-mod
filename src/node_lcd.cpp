#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <EasyEspNow.h>
#include <Crypto.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <SerialCommands.h>

// --- PERBAIKAN ERROR LOG LEVEL ---
// Jangan gunakan extern "C", cukup definisikan secara normal
// karena library sudah menyiapkannya sebagai 'extern' di file .h mereka
int CURRENT_LOG_LEVEL = 2;
const char *MAIN_TAG = "GATEWAY_SENDER";

// --- DATABASE MODUL ---
struct DimmerModule
{
    int id;
    uint8_t mac[6];
    const char *nama;
};

DimmerModule daftarModul[] = {
    {1, {0xB0, 0xA7, 0x32, 0x34, 0x3F, 0xBC}, "Dimmer_Tamu"},  // B0:A7:32:34:3F:BC
    {2, {0xB0, 0xA7, 0x32, 0x34, 0x2F, 0x50}, "Dimmer_Kamar"}, // B0:A7:32:34:2F:50
    {3, {0x30, 0xC6, 0xF7, 0x45, 0x0A, 0x74}, "Relay_Living"}, // 30:C6:F7:45:0A:74
    {4, {0x30, 0xC6, 0xF7, 0x45, 0x0A, 0x75}, "Relay_Kamar"}   // 30:C6:F7:45:0A:75
};
const int totalModul = sizeof(daftarModul) / sizeof(daftarModul[0]);
static char decrypted_buffer[128];

// AES & Komunikasi
AES128 aes128;
byte key[16] = {0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F};
uint8_t wifiChannel = 6;

// Serial Setup
char serial_buffer[128];
SerialCommands serial_commands(&Serial, serial_buffer, sizeof(serial_buffer), "\n", " ");

// --- FUNGSI KIRIM (ENKRIPSI) ---
void kirimKeModul(uint8_t *targetMac, String jsonString)
{
    size_t plain_size = jsonString.length() + 1;
    size_t blockSize = 16;
    size_t padding = blockSize - (plain_size % blockSize);
    size_t total_size = plain_size + padding;

    static byte padded_buff[128];
    static byte cipher[128];
    memset(padded_buff, 0, 128);
    memcpy(padded_buff, jsonString.c_str(), plain_size);

    for (size_t i = plain_size; i < total_size; i++)
        padded_buff[i] = (byte)padding;
    for (size_t i = 0; i < total_size; i += blockSize)
        aes128.encryptBlock(cipher + i, padded_buff + i);

    easyEspNow.send(targetMac, cipher, total_size);
}

// Format perintah: START_PAIR [ID_MODUL_TARGET] [NOMOR_PIN]
void cmd_start_pairing_global(SerialCommands *sender)
{
    char *args_modul_id = sender->Next();
    char *args_pin = sender->Next();

    if (args_modul_id && args_pin)
    {
        int idCari = atoi(args_modul_id);
        int pinFisik = atoi(args_pin);

        // 1. Siapkan Pesan JSON
        JsonDocument doc;
        doc["pair_cmd"] = "start";
        doc["target_id"] = idCari;    // Untuk Radio Bridge
        doc["target_pin"] = pinFisik; // Untuk Radio Bridge & Modul

        String msg;
        serializeJson(doc, msg);

        // 3. KIRIM KE MODUL TARGET (Agar modul masuk mode pairing lokal)
        bool modulDitemukan = false;
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                kirimKeModul(daftarModul[i].mac, msg);
                Serial.printf("[LCD] Instruksi dikirim ke Modul: %s (ID:%d)\n", daftarModul[i].nama, idCari);
                modulDitemukan = true;
                break;
            }
        }

        if (!modulDitemukan)
        {
            Serial.println("[Error] ID Modul tidak ditemukan di database Gateway!");
        }
    }
    else
    {
        Serial.println("Gunakan format: START_PAIR [ID_MODUL] [NOMOR_PIN]");
    }
}

// --- FUNGSI TERIMA DATA (FEEDBACK) ---
void onDataReceived(const uint8_t *senderMac, const uint8_t *data, int len, espnow_frame_recv_info_t *info)
{
    static byte dec_padded[128];
    // Pastikan kita mendekripsi ke buffer yang benar
    for (size_t i = 0; i < len; i += 16)
        aes128.decryptBlock(dec_padded + i, data + i);

    // KUNCI: Salin hasil dekripsi ke buffer char agar bisa dibaca JSON
    // dec_padded berisi data yang sudah di-padding, ambil 'len' byte pertama
    memcpy(decrypted_buffer, dec_padded, len);
    decrypted_buffer[len] = '\0'; // Beri terminator agar aman sebagai string

    JsonDocument doc;
    DeserializationError error = deserializeJson(doc, decrypted_buffer);

    if (error)
    {
        return; // Gagal parsing
    }

    // Gunakan as<JsonArray>() seperti yang sudah Anda tulis
    JsonArray statusArray = doc.as<JsonArray>();
    for (JsonObject obj : statusArray)
    {
        int pin = obj["p"];
        int val = obj["v"];
        Serial.printf("Update UI -> Pin: %d, Val: %d\n", pin, val);
        Serial.println("=============================");
    }
}

// --- HANDLER PERINTAH ---

void cmd_set_dimmer(SerialCommands *sender)
{
    char *args_id = sender->Next();
    char *args_pin = sender->Next();
    char *args_val = sender->Next();

    if (args_id && args_pin && args_val)
    {
        int idCari = atoi(args_id);
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                // PERBAIKAN: Menggunakan JsonDocument (ArduinoJson V7)
                JsonDocument doc;
                doc["p"] = atoi(args_pin);
                doc["v"] = atoi(args_val);

                String msg;
                serializeJson(doc, msg);
                kirimKeModul(daftarModul[i].mac, msg);
                return;
            }
        }
    }
}

void cmd_get_status(SerialCommands *sender)
{
    for (int i = 0; i < totalModul; i++)
    {
        kirimKeModul(daftarModul[i].mac, "{\"req\":1}");
    }
    Serial.println("System: Requesting status from all nodes...");
}

// Fungsi mematikan semua (0%)
void cmd_all_off(SerialCommands *sender)
{
    char *args_id = sender->Next();
    if (args_id)
    {
        JsonDocument doc;
        doc["all"] = 0; // Nilai 0
        String msg;
        serializeJson(doc, msg);

        // Cari ID dan kirim
        int idCari = atoi(args_id);
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                kirimKeModul(daftarModul[i].mac, msg);
                Serial.printf("[Scene] %s: SEMUA MATI\n", daftarModul[i].nama);
                return;
            }
        }
    }
}

// Fungsi kecerahan 50% (sekitar 127)
void cmd_all_med(SerialCommands *sender)
{
    char *args_id = sender->Next();
    if (args_id)
    {
        JsonDocument doc;
        doc["all"] = 127; // 50% dari 255
        String msg;
        serializeJson(doc, msg);

        int idCari = atoi(args_id);
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                kirimKeModul(daftarModul[i].mac, msg);
                Serial.printf("[Scene] %s: KECERAHAN 50%%\n", daftarModul[i].nama);
                return;
            }
        }
    }
}

// Fungsi kecerahan 100% (255)
void cmd_all_high(SerialCommands *sender)
{
    char *args_id = sender->Next();
    if (args_id)
    {
        JsonDocument doc;
        doc["all"] = 255; // 100%
        String msg;
        serializeJson(doc, msg);

        int idCari = atoi(args_id);
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                kirimKeModul(daftarModul[i].mac, msg);
                Serial.printf("[Scene] %s: KECERAHAN 100%%\n", daftarModul[i].nama);
                return;
            }
        }
    }
}

// 1. HIDUP SEMUA (100%)
void cmd_all_on_global(SerialCommands *sender)
{
    JsonDocument doc;
    doc["all"] = 255;
    String msg;
    serializeJson(doc, msg);
    for (int i = 0; i < totalModul; i++)
    {
        kirimKeModul(daftarModul[i].mac, msg);
        delay(20); // Jeda agar tidak tabrakan
    }
    Serial.println("SYSTEM: SEMUA MODUL 100%");
}

// 2. REDUP SEMUA (50%)
void cmd_all_50_global(SerialCommands *sender)
{
    JsonDocument doc;
    doc["all"] = 127;
    String msg;
    serializeJson(doc, msg);
    for (int i = 0; i < totalModul; i++)
    {
        kirimKeModul(daftarModul[i].mac, msg);
        delay(20);
    }
    Serial.println("SYSTEM: SEMUA MODUL 50%");
}

// 3. MATI SEMUA (0%)
void cmd_all_off_global(SerialCommands *sender)
{
    JsonDocument doc;
    doc["all"] = 0;
    String msg;
    serializeJson(doc, msg);
    for (int i = 0; i < totalModul; i++)
    {
        kirimKeModul(daftarModul[i].mac, msg);
        delay(20);
    }
    Serial.println("SYSTEM: SEMUA MODUL MATI");
}

// Format: MULTI_SET [ID] [NILAI] [PIN1] [PIN2] [PIN3] ...
void cmd_multi_set(SerialCommands *sender)
{
    char *args_id = sender->Next();
    char *args_val = sender->Next();

    if (args_id && args_val)
    {
        int idCari = atoi(args_id);
        int nilai = atoi(args_val);

        // Ambil sisa argumen sebagai daftar PIN
        char *args_pin;
        while ((args_pin = sender->Next()) != NULL)
        {
            int pin = atoi(args_pin);

            // Cari modul dan kirim
            for (int i = 0; i < totalModul; i++)
            {
                if (daftarModul[i].id == idCari)
                {
                    JsonDocument doc;
                    doc["p"] = pin;
                    doc["v"] = nilai;
                    String msg;
                    serializeJson(doc, msg);
                    kirimKeModul(daftarModul[i].mac, msg);
                    delay(10); // Jeda singkat
                    break;
                }
            }
        }
    }
}

// --- Tambahkan Fungsi CLEAR_PAIR ke dalam kode Anda ---
void cmd_clear_pair(SerialCommands *sender)
{
    char *args_id = sender->Next();
    char *args_pin = sender->Next();

    if (args_id && args_pin)
    {
        int idCari = atoi(args_id);
        int pinFisik = atoi(args_pin);

        JsonDocument doc;
        doc["pair_cmd"] = "clear"; // Sinkron dengan modul dimmer
        doc["target_pin"] = pinFisik;

        String msg;
        serializeJson(doc, msg);

        bool modulDitemukan = false;
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                kirimKeModul(daftarModul[i].mac, msg);
                Serial.printf("[Gateway] Perintah CLEAR dikirim ke: %s (Pin %d)\n", daftarModul[i].nama, pinFisik);
                modulDitemukan = true;
                break;
            }
        }
        if (!modulDitemukan)
            Serial.println("[Error] ID Modul tidak ditemukan!");
    }
    else
    {
        Serial.println("Gunakan: CLEAR_PAIR [ID_MODUL] [PIN]");
    }
}

void cmd_clear_lcd_mem(SerialCommands *sender)
{
    char *args_id = sender->Next();
    if (args_id)
    {
        int idCari = atoi(args_id);

        // Buat paket JSON perintah hapus
        JsonDocument doc;
        doc["cmd"] = "clear_mem";
        String msg;
        serializeJson(doc, msg);

        // Cari modul berdasarkan ID dan kirim
        bool ditemukan = false;
        for (int i = 0; i < totalModul; i++)
        {
            if (daftarModul[i].id == idCari)
            {
                kirimKeModul(daftarModul[i].mac, msg);
                Serial.printf("[Gateway] Mengirim perintah hapus memori ke: %s\n", daftarModul[i].nama);
                ditemukan = true;
                break;
            }
        }
        if (!ditemukan)
            Serial.println("[Error] ID Modul tidak ditemukan!");
    }
    else
    {
        Serial.println("Gunakan format: CLEAR_MEM [ID_MODUL]");
    }
}

// Fungsi untuk memicu reset semua modul
void cmd_reset_all_nodes(SerialCommands *sender)
{
    JsonDocument doc;
    doc["cmd"] = "reset"; // Perintah reset
    String msg;
    serializeJson(doc, msg);

    // Kirim ke semua modul di database
    for (int i = 0; i < totalModul; i++)
    {
        kirimKeModul(daftarModul[i].mac, msg);
        Serial.printf("[System] Mengirim perintah RESET ke: %s\n", daftarModul[i].nama);
        delay(50); // Jeda agar radio tidak penuh
    }
    Serial.println("[System] Perintah reset global dikirim.");
}

SerialCommand s_cmd_set_dim("SET_DIM", cmd_set_dimmer);
SerialCommand s_cmd_status("GET_STATUS", cmd_get_status);
SerialCommand s_cmd_off("ALL_OFF", cmd_all_off);
SerialCommand s_cmd_med("ALL_50", cmd_all_med);
SerialCommand s_cmd_high("ALL_100", cmd_all_high);
SerialCommand s_cmd_on_all("ALL_ON_ALL", cmd_all_on_global);
SerialCommand s_cmd_50_all("ALL_50_ALL", cmd_all_50_global);
SerialCommand s_cmd_off_all("ALL_OFF_ALL", cmd_all_off_global);
SerialCommand s_cmd_multi("MULTI_SET", cmd_multi_set);
SerialCommand s_cmd_pair("START_PAIR", cmd_start_pairing_global);
SerialCommand s_cmd_clear("CLEAR_PAIR", cmd_clear_pair);
SerialCommand s_cmd_clear_mem("CLEAR_MEM", cmd_clear_lcd_mem);
SerialCommand s_cmd_reset_all("RESET_ALL", cmd_reset_all_nodes);

void setup()
{
    Serial.begin(115200);
    WiFi.mode(WIFI_STA);
    Serial.println(WiFi.macAddress());
    aes128.setKey(key, 16);

    if (easyEspNow.begin(wifiChannel, WIFI_IF_STA, 1, true))
    {
        easyEspNow.onDataReceived(onDataReceived);
        for (int i = 0; i < totalModul; i++)
            easyEspNow.addPeer(daftarModul[i].mac);
        Serial.println("Gateway Ready.");
    }

    // Auto-Sync: Minta status ke semua dimmer agar LCD tidak kosong saat boot
    delay(1000); // Tunggu modul stabil
    for (int i = 0; i < totalModul; i++)
    {
        kirimKeModul(daftarModul[i].mac, "{\"req\":1}");
        delay(30); // Jeda agar radio tidak overflow
    }
    Serial.println("[System] Auto-sync complete.");

    serial_commands.AddCommand(&s_cmd_set_dim);
    serial_commands.AddCommand(&s_cmd_status);
    serial_commands.AddCommand(&s_cmd_off);
    serial_commands.AddCommand(&s_cmd_med);
    serial_commands.AddCommand(&s_cmd_high);
    serial_commands.AddCommand(&s_cmd_on_all);
    serial_commands.AddCommand(&s_cmd_50_all);
    serial_commands.AddCommand(&s_cmd_off_all);
    serial_commands.AddCommand(&s_cmd_multi);
    serial_commands.AddCommand(&s_cmd_pair);
    serial_commands.AddCommand(&s_cmd_clear);
    serial_commands.AddCommand(&s_cmd_clear_mem);
    serial_commands.AddCommand(&s_cmd_reset_all);
}

void loop()
{
    serial_commands.ReadSerial();
}