#include <Arduino.h>
#include <RcSwitchReceiver.hpp>


#define DATA_PIN 25 // Pin input data dari chip radio ke ESP32
#define LED_PIN 4  // LED penanda sinyal berhasil di-decode

// --- Parameter Timing Protokol EV1527 (Perlu dikalibrasi) ---
// Nilai Tipikal (dalam mikrodetik, us) untuk sinyal 1527 
// Nilai ini mungkin BERBEDA tergantung pada timing kristal CMT2150/57L
#define PULSE_TOLERANCE_PERCENT 30 // Toleransi 30% dari nilai referensi

// Durasi rata-rata satu pulsa 'pendek' (T) dalam us
// Untuk 1527, biasanya sekitar 250us - 500us
#define PULSE_LENGTH_US 33 

// Durasi bit '0' = PULSE_LENGTH_US (pendek) + 3 * PULSE_LENGTH_US (panjang)
#define BIT_0_DURATION_US (1 * PULSE_LENGTH_US)
#define BIT_0_GAP_US    (3 * PULSE_LENGTH_US) 
// Durasi bit '1' = 3 * PULSE_LENGTH_US (panjang) + PULSE_LENGTH_US (pendek)
#define BIT_1_DURATION_US (3 * PULSE_LENGTH_US)
#define BIT_1_GAP_US    (1 * PULSE_LENGTH_US) 

// Durasi Start Pulse: 32 * PULSE_LENGTH_US
#define START_PULSE_MIN_US (28 * PULSE_LENGTH_US)
#define START_PULSE_MAX_US (36 * PULSE_LENGTH_US) 

// Panjang data EV1527 adalah 24 bit
#define CODE_LENGTH 24 

// --- Variabel Global untuk Interupsi ---
volatile unsigned long last_time = 0;
volatile int bit_count = 0;
volatile unsigned long received_code = 0;
volatile bool receiving = false;
volatile unsigned long last_decode_time = 0;

// Buffer untuk hasil decode akhir
unsigned long decoded_address = 0;
unsigned long decoded_command = 0;
bool new_data_available = false;

// --- Fungsi Interupsi ---
void IRAM_ATTR data_interrupt() {
  unsigned long current_time = micros();
  unsigned long duration = current_time - last_time;
  last_time = current_time;

  int current_state = digitalRead(DATA_PIN);
  
  if (current_state == HIGH) {
    // Tepi Naik (Rise): Sinyal baru atau Start Pulse
    // Cek Start Pulse
    if (duration > START_PULSE_MIN_US && duration < START_PULSE_MAX_US) {
      // Start Pulse terdeteksi
      bit_count = 0;
      received_code = 0;
      receiving = true;
    }
  } else {
    // Tepi Turun (Fall): Mengukur bit
    if (receiving) {
      if (bit_count < CODE_LENGTH) {
        // Cek bit '0' (pendek-panjang)
        if (duration > (BIT_0_DURATION_US * (100 - PULSE_TOLERANCE_PERCENT) / 100) && 
            duration < (BIT_0_DURATION_US * (100 + PULSE_TOLERANCE_PERCENT) / 100)) {
          // Bit '0' (pulsa pendek) -> bit berikutnya adalah GAP (panjang)
          // Data ditambahkan (0) saat menerima GAP
        } 
        // Cek bit '1' (panjang-pendek)
        else if (duration > (BIT_1_DURATION_US * (100 - PULSE_TOLERANCE_PERCENT) / 100) && 
                 duration < (BIT_1_DURATION_US * (100 + PULSE_TOLERANCE_PERCENT) / 100)) {
          // Bit '1' (pulsa panjang) -> bit berikutnya adalah GAP (pendek)
          // Data ditambahkan (1) saat menerima GAP
          received_code |= (1UL << (CODE_LENGTH - 1 - bit_count));
        } else {
          // Durasi pulsa tidak valid, batalkan penerimaan
          receiving = false;
          return;
        }
      }
      
      // Hitung bit hanya setelah menerima GAP
      bit_count++;
      
      if (bit_count >= CODE_LENGTH) {
        // 24 bit selesai diterima
        if (current_time - last_decode_time > 500000) { // Debounce 500ms
            decoded_address = received_code >> 4; // 20 bit Address
            decoded_command = received_code & 0x0F; // 4 bit Data/Command
            new_data_available = true;
            last_decode_time = current_time;
        }
        receiving = false;
      }
    }
  }
}

// --- Fungsi Setup ---
void setup() {
  Serial.begin(115200);
  pinMode(DATA_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  // Pasang interupsi pada perubahan sinyal (RISING dan FALLING)
  attachInterrupt(digitalPinToInterrupt(DATA_PIN), data_interrupt, CHANGE);

  Serial.println("ESP32 EV1527 Decoder Dijalankan.");
  Serial.println("Menunggu sinyal RF pada Pin 25...");
}

// --- Fungsi Loop ---
void loop() {
  if (new_data_available) {
    // Blokade interupsi sejenak saat memproses data
    detachInterrupt(digitalPinToInterrupt(DATA_PIN));
    
    Serial.println("--- Sinyal Diterima ---");
    Serial.print("Data Raw (Hex): 0x");
    Serial.println(received_code, HEX);
    Serial.print("Address (20 bit): 0x");
    Serial.println(decoded_address, HEX);
    Serial.print("Command/Key (4 bit): 0x");
    Serial.println(decoded_command, HEX);
    
    // Nyalakan LED sebagai penanda
    digitalWrite(LED_PIN, HIGH);
    delay(500); // Tahan 500ms
    digitalWrite(LED_PIN, LOW);

    // Reset flag dan re-enable interupsi
    new_data_available = false;
    attachInterrupt(digitalPinToInterrupt(DATA_PIN), data_interrupt, CHANGE);
  }

  // Tambahkan logika aplikasi utama di sini
  // ...
}
