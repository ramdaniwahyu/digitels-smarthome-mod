#include <Arduino.h>

// Sesuaikan pin ini dengan kabel di gateway Anda
#define RX2_PIN 16 
#define TX2_PIN 17

void setup() {
  // Serial ke PC (Gunakan baudrate 115200)
  Serial.begin(115200);
  
  // Serial ke Modul Zigbee 
  // Coba 115200 dulu, jika muncul karakter aneh ganti ke 57600
  Serial2.begin(115200, SERIAL_8N1, RX2_PIN, TX2_PIN);

  delay(1000);
  Serial.println("--- System Ready: Serial Passthrough ---");
  Serial.println("Ketik perintah atau tunggu data dari Zigbee...");
}

void loop() {
  // 1. Jika ada data dari PC -> Kirim ke Zigbee
  if (Serial.available()) {
    uint8_t dataDariPC = Serial.read();
    Serial2.write(dataDariPC);
  }

  // 2. Jika ada data dari Zigbee -> Kirim ke PC (Monitor)
  if (Serial2.available()) {
    uint8_t dataDariZigbee = Serial2.read();
    
    // Tampilkan dalam dua format: Karakter dan HEX (untuk analisa)
    Serial.print("Data: ");
    if (isprint(dataDariZigbee)) {
        Serial.write(dataDariZigbee); // Tampilkan jika berupa teks
    } else {
        Serial.print("."); // Tampilkan titik jika bukan teks
    }
    
    Serial.print(" [HEX: ");
    Serial.print(dataDariZigbee, HEX);
    Serial.println("]");
  }
}