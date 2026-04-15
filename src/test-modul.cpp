#include "RcSwitchReceiver.hpp"
#include <Arduino.h>
#include <Preferences.h>
#include "driver/pcnt.h" 
#include "soc/rtc_cntl_reg.h"

// --- KONFIGURASI PIN ---
#define RX433_DATA_PIN 25
#define PAIR_BUTTON_PIN 0  
#define STATUS_LED_PIN 14  

// const int relayPins[] = {4, 17, 32, 33, 27, 12}; //RELAY PIN
const int relayPins[] = {5, 4, 33, 12, 32, 27};  //DIMMER PIN
const int numRelays = sizeof(relayPins) / sizeof(relayPins[0]);

// Variabel Kontrol
uint32_t savedIDs[numRelays + 1]; 
uint32_t masterID = 0;
bool isPairingMode = false;
int pairingTarget = -1; 
uint32_t pairingTimeout = 0;

Preferences prefs;
static RcSwitchReceiver<RX433_DATA_PIN> rcSwitchReceiver;

// --- DEFINISI PROTOKOL ---
DATA_ISR_ATTR static const RxProtocolTable <
    makeTimingSpec< 1, 33, 20,   1,   31,    1,  3,    3,  1, false>,
    makeTimingSpec< 2, 350, 20,   1,   31,    1,  3,    3,  1, false>,
    makeTimingSpec< 3, 33, 20,   1,   10,    1,  3,    3,  1, false>, 
    makeTimingSpec< 4, 33, 20,  30,   71,    4, 11,    9,  6, false>
> rxProtocolTable;

// --- FUNGSI SISTEM ---

void setAllRelays(bool state) {
    for(int i=0; i<numRelays; i++) {
        digitalWrite(relayPins[i], state);
    }
}

// Fitur Baru: Animasi Relay Bergantian
void animateRelays() {
    setAllRelays(LOW);
    vTaskDelay(pdMS_TO_TICKS(100));
    for(int i=0; i<numRelays; i++) {
        digitalWrite(relayPins[i], HIGH);
        vTaskDelay(pdMS_TO_TICKS(150));
        digitalWrite(relayPins[i], LOW);
    }
    // Kedip akhir semua relay
    setAllRelays(HIGH);
    vTaskDelay(pdMS_TO_TICKS(300));
    setAllRelays(LOW);
}

void loadSytemState() {
    prefs.begin("relay_sys", true);
    for (int i = 0; i < numRelays; i++) {
        char key[10], sKey[10];
        sprintf(key, "id%d", i); 
        sprintf(sKey, "st%d", i);
        savedIDs[i] = prefs.getUInt(key, 0);
        digitalWrite(relayPins[i], prefs.getBool(sKey, false));
    }
    masterID = prefs.getUInt("idM", 0);
    prefs.end();
}

void saveRelayState(int index, bool state) {
    prefs.begin("relay_sys", false);
    char sKey[10]; sprintf(sKey, "st%d", index);
    prefs.putBool(sKey, state);
    prefs.end();
}

void saveID(int index, uint32_t id) {
    prefs.begin("relay_sys", false);
    if(index < numRelays) {
        char key[10]; sprintf(key, "id%d", index);
        prefs.putUInt(key, id);
        savedIDs[index] = id;
    } else {
        prefs.putUInt("idM", id);
        masterID = id;
    }
    prefs.end();
    
    digitalWrite(STATUS_LED_PIN, HIGH);
    vTaskDelay(pdMS_TO_TICKS(2000));
    digitalWrite(STATUS_LED_PIN, LOW);
}

// Fitur Baru: Menghapus Semua ID Terdaftar
void clearPairedDevices() {
    Serial.println(">>> CLEARING ALL RF IDs <<<");
    prefs.begin("relay_sys", false);
    for (int i = 0; i < numRelays; i++) {
        char key[10]; sprintf(key, "id%d", i);
        prefs.putUInt(key, 0);
        savedIDs[i] = 0;
    }
    prefs.putUInt("idM", 0);
    masterID = 0;
    prefs.end();
    
    animateRelays(); // Jalankan feedback relay bergantian
}

void handleButton() {
    static uint32_t pressStartTime = 0;
    static int clickCount = 0;
    static uint32_t lastClickTime = 0;
    bool isPressed = (digitalRead(PAIR_BUTTON_PIN) == LOW);

    if (isPressed) {
        if (pressStartTime == 0) pressStartTime = millis();
        uint32_t duration = millis() - pressStartTime;
        
        // Indikator Visual LED saat ditekan
        if (duration > 10000) digitalWrite(STATUS_LED_PIN, (millis()/50)%2);      // Kedip cepat (Reset)
        else if (duration > 7000) digitalWrite(STATUS_LED_PIN, (millis()/200)%2); // Kedip sedang (Hapus Data)
        else if (duration > 5000) digitalWrite(STATUS_LED_PIN, HIGH);             // Panteng (Pair Master)
    } 
    else if (pressStartTime != 0) {
        uint32_t duration = millis() - pressStartTime;
        pressStartTime = 0;
        digitalWrite(STATUS_LED_PIN, LOW);

        if (duration >= 10000) {
            Serial.println("!!! FACTORY RESET !!!");
            prefs.begin("relay_sys", false);
            prefs.clear();
            prefs.end();
            setAllRelays(true);
            vTaskDelay(pdMS_TO_TICKS(2000));
            ESP.restart(); 
        } 
        else if (duration >= 7000) {
            clearPairedDevices(); // Eksekusi penghapusan ID
        }
        else if (duration >= 5000) {
            pairingTarget = 6;
            isPairingMode = true;
            pairingTimeout = millis() + 15000;
            Serial.println("MODE: PAIR MASTER");
        } 
        else if (duration > 50) {
            clickCount++;
            lastClickTime = millis();
        }
    }

    if (clickCount > 0 && millis() - lastClickTime > 500) {
        if (clickCount <= numRelays) {
            pairingTarget = clickCount - 1;
            isPairingMode = true;
            pairingTimeout = millis() + 15000;
            Serial.printf("MODE: PAIR RELAY %d\n", clickCount);
        }
        clickCount = 0;
    }
}

void setupHardwareFilter() {
    pcnt_config_t pcnt_config = {};
    pcnt_config.pulse_gpio_num = RX433_DATA_PIN;
    pcnt_config.ctrl_gpio_num = PCNT_PIN_NOT_USED;
    pcnt_config.channel = PCNT_CHANNEL_0;
    pcnt_config.unit = PCNT_UNIT_0;
    pcnt_config.pos_mode = PCNT_COUNT_INC;  
    pcnt_config.neg_mode = PCNT_COUNT_DIS;
    pcnt_config.lctrl_mode = PCNT_MODE_KEEP;
    pcnt_config.hctrl_mode = PCNT_MODE_KEEP;
    pcnt_unit_config(&pcnt_config);
    pcnt_set_filter_value(PCNT_UNIT_0, 1023);
    pcnt_filter_enable(PCNT_UNIT_0);
}

void RF_Core0_Task(void * pvParameters) {
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());

    for(;;) {
        handleButton();

        if (isPairingMode) {
            digitalWrite(STATUS_LED_PIN, (millis() / 150) % 2); 
            if (millis() > pairingTimeout) {
                isPairingMode = false;
                digitalWrite(STATUS_LED_PIN, LOW);
            }
        }

        if (rcSwitchReceiver.available()) {
            uint32_t val = rcSwitchReceiver.receivedValue();
            if (isPairingMode) {
                saveID(pairingTarget, val);
                isPairingMode = false;
            } else {
                if (val != 0 && val == masterID) {
                    bool anyOn = false;
                    for(int i=0; i<numRelays; i++) if(digitalRead(relayPins[i])) anyOn = true;
                    setAllRelays(!anyOn);
                    for(int i=0; i<numRelays; i++) saveRelayState(i, !anyOn);
                } 
                else {
                    for (int i = 0; i < numRelays; i++) {
                        if (val != 0 && val == savedIDs[i]) {
                            bool newState = !digitalRead(relayPins[i]);
                            digitalWrite(relayPins[i], newState);
                            saveRelayState(i, newState);
                            break;
                        }
                    }
                }
            }
            rcSwitchReceiver.resetAvailable();
        }
        vTaskDelay(pdMS_TO_TICKS(1)); 
    }
}

void setup() {
    WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);
    Serial.begin(115200); 
    pinMode(PAIR_BUTTON_PIN, INPUT_PULLUP);
    pinMode(STATUS_LED_PIN, OUTPUT);
    for (int i = 0; i < numRelays; i++) pinMode(relayPins[i], OUTPUT);
    
    loadSytemState();
    setupHardwareFilter();

    xTaskCreatePinnedToCore(RF_Core0_Task, "RF_Task", 4096, NULL, 5, NULL, 0);
    Serial.println("System Ready. Hold 7s to clear IDs, 10s for Factory Reset.");
}

void loop() {
    vTaskDelay(pdMS_TO_TICKS(1000)); 
}
// 1. Tambah angka index (mentok di 18)
if(vaIndex.val<20)
{
  vaIndex.val=vaIndex.val+1
}

// 2. Ganti teks berdasarkan angka index
if(vaIndex.val==0)
{
    tNamaLampu.txt="Dapur Pendant"
}
if(vaIndex.val==1)
{
    tNamaLampu.txt="Dapur Ceiling"
}
if(vaIndex.val==2)
{
    tNamaLampu.txt="Dapur Wall"}

if(vaIndex.val==3){tNamaLampu.txt="Living Wall"}
if(vaIndex.val==4){tNamaLampu.txt="Living Ceiling"}
if(vaIndex.val==5){tNamaLampu.txt="Living Dining"}
if(vaIndex.val==6){tNamaLampu.txt="Living Track"}

if(vaIndex.val==7){tNamaLampu.txt="Balcony Ceiling"}
if(vaIndex.val==8){tNamaLampu.txt="Balcony Storage"}

if(vaIndex.val==9){tNamaLampu.txt="Master Ceiling"}
if(vaIndex.val==10){tNamaLampu.txt="Master Wall"}
if(vaIndex.val==11){tNamaLampu.txt="Master Track"}
if(vaIndex.val==12){tNamaLampu.txt="Master Bedhead"}
if(vaIndex.val==13){tNamaLampu.txt="Master Blury"}
if(vaIndex.val==14){tNamaLampu.txt="Master Bath"}

if(vaIndex.val==15){tNamaLampu.txt="Guest Ceiling"}
if(vaIndex.val==16){tNamaLampu.txt="Guest Wall"}
if(vaIndex.val==17){tNamaLampu.txt="Guest Track"}
if(vaIndex.val==18){tNamaLampu.txt="Guest Bedhead"}
if(vaIndex.val==19){tNamaLampu.txt="Guest Blury"}
if(vaIndex.val==20){tNamaLampu.txt="Guest Bath"}


if(vaIndex.val<5)
{
  vaIndex.val=vaIndex.val+1
}
if(vaIndex.val==0)
{
  tPin.txt="1"
}
if(vaIndex.val==1)
{
  tPin.txt="2"
}
if(vaIndex.val==2)
{
  tPin.txt="3"
}
if(vaIndex.val==3)
{
  tPin.txt="4"
}
if(vaIndex.val==4)
{
  tPin.txt="5"
}
if(vaIndex.val==5)
{
  tPin.txt="6"
}


if(vaIndex.val<1)
{
  vaIndex.val=vaIndex.val+1
}
if(vaIndex.val==0)
{
  tGroup.txt="Living Room"
}
if(vaIndex.val==1)
{
  tGroup.txt="Kitchen"
}
if(vaIndex.val==2)
{
  tGroup.txt="Balcony"
}
if(vaIndex.val==3)
{
  tGroup.txt="Guest Room"
}
if(vaIndex.val==4)
{
  tGroup.txt="Master Room"
}


if(vaIndex.val<4)
{
  vaIndex.val=vaIndex.val+1
}
if(vaIndex.val==0)
{
  tGroup.txt="Living Room"
}
if(vaIndex.val==1)
{
  tGroup.txt="Kitchen"
}
if(vaIndex.val==2)
{
  tGroup.txt="Balcony"
}
if(vaIndex.val==3)
{
  tGroup.txt="Guest Room"
}
if(vaIndex.val==4)
{
  tGroup.txt="Master Room"
}


if(vaGrp.val<6)
{
  vaGrp.val=vaGrp.val+1
}
if(vaGrp.val==0)
{
    tGrpName.txt="Dapur"
}
if(vaGrp.val==1)
{
    tGrpName.txt="Tamu"
}
if(vaGrp.val==2)
{
    tGrpName.txt="Balkon"
}
if(vaGrp.val==3)
{
    tGrpName.txt="Master"
}
if(vaGrp.val==4)
{
    tGrpName.txt="Guest"
}   


Saya akan bandingkan model terpusat vs semi-terdistribusi untuk topologi ESP-NOW, RF433, LCD, dan MQTT kamu, dengan fokus pada stabilitas, kemudahan rawat, dan tetap berfungsi lokal saat internet atau gateway bermasalah.

Arahnya sudah cukup tegas: saya merekomendasikan arsitektur hybrid—secara logika terkoordinasi, tetapi operasional lokal tetap hidup saat coordinator mati. Titik penentunya adalah memilih source of truth untuk state lampu dan routing event.

Thought for 12m 33s

Menurut saya, untuk kasusmu jangan pilih ekstrem “semua terpusat di satu actuator” dan jangan juga lompat ke full mesh terdistribusi. Arsitektur yang paling sehat adalah hybrid star: ada satu logical coordinator/gateway sebagai pusat state, routing, dan bridge ke MQTT/internet, tetapi fungsi lokal penting tetap bisa jalan tanpa gateway pada level actuator atau bridge. Dengan jumlah node yang kamu bayangkan—sekitar belasan node jika 5 relay + 5 dimmer + beberapa LCD/RF bridge—itu masih nyaman untuk satu cluster ESP-NOW unicast, karena Espressif mendokumentasikan maksimum paired device 20 per node; kalau memakai native encrypted peers ada batas tersendiri dan default limit-nya lebih rendah. ESP-NOW juga memang cocok untuk smart light dan remote control berlatensi rendah.

Yang penting dibedakan adalah ini: “gateway sebagai role” sebenarnya wajib kalau kamu ingin ada jalur ke MQTT/internet, tetapi “gateway sebagai hardware khusus” bisa dianggap opsional saat prototipe. Untuk sistem final, saya tetap sarankan gateway dedicated, bukan menumpang pada relay atau dimmer. Alasannya bukan cuma kerapian, tapi pemisahan failure domain: kalau node actuator yang juga jadi gateway restart karena Wi‑Fi/MQTT bermasalah, kamu kehilangan dua hal sekaligus—aktuator itu sendiri dan seluruh koordinasi rumah. Selain itu, saat ESP-NOW dipakai bersamaan dengan Wi‑Fi ke AP, channel ESP-NOW harus sama dengan channel AP; ini membuat node yang menjadi gateway sangat sensitif terhadap channel Wi‑Fi rumah.

Arsitektur yang saya sarankan kira-kira seperti ini:

Internet / Home Assistant / MQTT Broker
                |
        Gateway / Coordinator
      (ESP32 dedicated, idealnya fixed)
         /        |         \
       LCD     RF Bridge   Relay/Dimmer nodes
        |          |            |
  perintah UI   event RF    eksekusi lokal

Secara fungsi, saya akan bagi menjadi 4 peran. Gateway/Coordinator menjadi source of truth untuk entity, mapping, scene, group, dan bridge MQTT. Relay/Dimmer adalah leaf actuator: tugasnya mengeksekusi perintah, menyimpan state fisik yang aman, dan tetap bisa merespons input lokal. LCD node adalah command source/HMI, bukan penyimpan kebenaran state. RF bridge sebaiknya berfungsi sebagai event bridge, bukan repeater generik semua paket. Jadi RF bridge cukup bilang, “kode RF ini ditekan,” lalu coordinator memutuskan lampu mana yang berubah. Desain ini jauh lebih sederhana daripada membuat semua node saling peer-to-peer penuh.

Kenapa saya tidak menyarankan “salah satu relay/dimmer jadi gateway”

Itu boleh untuk demo kecil, tetapi kurang bagus untuk rumah yang nanti bertambah node. Beban gateway itu campuran: ESP-NOW RX/TX, MQTT, queue, retry, discovery, state reconciliation, log, kadang UI serial, kadang OTA. Pada saat yang sama relay/dimmer punya tugas real-time untuk eksekusi output dan menerima RF433. Kalau semua ditumpuk di satu node, debugging jadi susah dan satu bug bisa merusak seluruh rumah. Karena callback send/recv ESP-NOW sendiri berjalan di task Wi‑Fi prioritas tinggi dan Espressif menyarankan pekerjaan berat dipindahkan ke queue/task yang lebih rendah, desain node yang terlalu “serba bisa” akan makin rawan blocking dan race condition.

Kenapa saya juga tidak menyarankan full distributed mesh

Secara teori kamu bisa membuat semua node pintar: LCD kirim langsung ke actuator, RF bridge kirim langsung ke actuator, actuator saling broadcast status, dan seterusnya. Tetapi biaya kompleksitasnya besar:

setiap node harus punya routing table dan binding table yang konsisten
scene/group harus disinkronkan ke banyak tempat
dedup, retry, dan conflict resolution jadi lebih susah
integrasi MQTT jadi kacau karena siapa yang jadi sumber state?
begitu ada repeater atau multi-hop, kamu harus menangani TTL, loop, dan congestion

Untuk skala rumah kecil-menengah, star dengan satu coordinator hampir selalu lebih stabil daripada mesh buatan sendiri.

Bentuk hybrid yang paling pas untuk kasusmu

Saya akan bikin sistemmu punya dua jalur kerja:

Jalur normal

MQTT, LCD, dan RF bridge semuanya mengirim event/command ke coordinator. Coordinator menerjemahkan entity → actuator endpoint, lalu mengirim unicast reliable ke relay/dimmer. Actuator membalas status. Ini jalur utama untuk sinkronisasi UI, logging, automasi, dan monitoring.

Jalur fallback lokal

Untuk fungsi yang benar-benar penting—misalnya saklar kinetik di ruangan yang harus tetap menyalakan lampu walau gateway mati—beri binding lokal di actuator atau RF bridge. Jadi kalau coordinator tidak menjawab dalam jendela singkat, misalnya 80–150 ms, node lokal boleh mengeksekusi mapping cadangan. Dengan model ini, gateway bukan single point of control untuk fungsi dasar, tetapi tetap menjadi single point of truth untuk sistem global.

Dengan kata lain:
global intelligence centralized, local survivability distributed.

Peran setiap jenis node yang saya sarankan
1) Gateway / Coordinator

Tugasnya:

registry node: device_uid, role, room, capability, MAC, fw_version
mapping entity: light.master_bed_head -> relay_02/ch3
scene/group execution
bridge MQTT ↔ ESP-NOW
retry/ack/dedup
discovery / provisioning
state reconciliation
heartbeat / availability
time sync / OTA trigger

Kalau bisa, jadikan ini board khusus. Idealnya diletakkan di posisi tengah rumah dengan PSU yang stabil. Kalau kamu bisa pakai gateway ber-Ethernet, itu lebih bagus lagi: karena pembatas “ESP-NOW harus satu channel dengan AP” muncul saat radio Wi‑Fi dipakai bersamaan dengan koneksi AP, maka memakai Ethernet untuk backhaul adalah cara elegan untuk mengurangi ketergantungan pada channel Wi‑Fi rumah. Itu inferensi teknis dari constraint channel tadi.

2) Relay / Dimmer node

Tugasnya harus simpel:

terima command set, scene, group, pair, unpair
eksekusi output secepat mungkin
simpan reported_state
kirim status saat berubah
punya binding RF lokal untuk fungsi kritis
jangan pegang logika routing global

Node actuator tidak perlu tahu MQTT, tidak perlu tahu topologi seluruh rumah, dan idealnya tidak tahu MAC node lain selain coordinator.

3) LCD node

LCD sebaiknya bicara dalam level entity atau logical command, bukan pin fisik. Misalnya:

cmd light.master_bed_head = on
cmd group.master_bed = 50%
scene bedtime

Jangan biarkan LCD tahu bahwa lampu ini ada di relay node 2 pin 3, karena itu membuat HMI terikat ke wiring. Mapping semacam itu milik coordinator. LCD boleh menyimpan cache UI lokal, tapi bukan source of truth.

4) RF433 bridge node

Ini peran penting di sistemmu. Saya sarankan RF bridge bukan transparan repeater, melainkan semantic bridge:

menerima kode RF433
kirim event ke coordinator: rf_event {code, bridge_id, timestamp, rssi?}
coordinator memutuskan aksi

Keuntungannya:

remap saklar tidak perlu flash ulang bridge
satu tombol bisa memicu scene, bukan hanya satu channel
mudah dedup bila dua bridge mendengar tombol yang sama
tidak perlu replay raw waveform atau forward paket buta

Kalau satu tombol RF kadang didengar oleh beberapa bridge, coordinator cukup dedup dengan jendela waktu pendek, misalnya 200–500 ms, dan memilih event pertama atau yang kualitas sinyalnya terbaik.

Protokol komunikasi yang saya sarankan

Pakai satu envelope pesan yang konsisten di semua node, misalnya:

{
  "ver": 1,
  "msg_id": 1234,
  "src": "lcd.master_01",
  "dst": "gw",
  "type": "cmd",
  "entity": "light.master_bed_head",
  "value": 255,
  "ts": 1712345678
}

Kelas pesan minimal:

hello / announce
cmd
ack
status
event
heartbeat
config

Untuk reliability, tetap gunakan:

msg_id
ack
timeout + retry
dedup cache
command idempotent

Ini bukan cuma preferensi desain: dokumentasi Espressif memang menegaskan bahwa sukses di callback send ESP-NOW hanya berarti sukses di MAC layer, bukan jaminan aplikasi penerima benar-benar memproses payload; mereka juga menyarankan ack aplikasi, retransmit saat timeout, dan sequence number untuk drop duplicate.

Tentang payload dan format data

Untuk skala belasan node, JSON masih bisa dipakai selama disiplin, tetapi saya akan jujur: untuk sistem final saya lebih suka binary ringan atau CBOR/MsgPack di atas ESP-NOW. Alasannya, walau ESP-NOW versi baru bisa membawa payload lebih besar, untuk kompatibilitas luas perangkat v1.0 angka aman klasik tetap 250 byte, dan Espressif juga mengingatkan bahwa pengiriman terlalu rapat bisa membuat callback send tidak berurutan. Buat sistem lampu, payload kecil dan deterministic lebih penting daripada human-readable di udara.

Kalau tetap mau JSON, aturan saya:

command/event maksimal ~120–160 byte
status ringkas
jangan kirim nama panjang berulang-ulang
slider/dimmer harus di-throttle, misalnya 50–100 ms, lalu kirim nilai final
MQTT sebaiknya diposisikan bagaimana

MQTT jangan dijadikan “otak utama” untuk fungsi dasar lampu. Jadikan MQTT sebagai:

bridge ke HA/dashboard/remote control
automation input/output tingkat atas
histori dan observability

Source of truth lokal tetap coordinator, bukan cloud. Di sisi implementasi gateway, gunakan jalur MQTT yang non-blocking dan berbasis queue/outbox, bukan publish sinkron di jalur kontrol. Espressif memang menyediakan model enqueue/outbox agar pengiriman dilakukan di task MQTT sendiri.

Topik sederhana yang rapi misalnya:

smarthome/cmd/light/master_bed_head/set
smarthome/state/light/master_bed_head
smarthome/event/rf/bridge01
smarthome/availability/relay02

Gunakan retained state untuk state dan availability/LWT untuk monitoring.

Apakah gateway “opsional”?

Kalau maksudmu opsional sebagai perangkat fisik khusus, jawabannya: ya, untuk prototipe.
Kalau maksudmu opsional sebagai peran sistem, jawabannya: tidak, karena tanpa node yang menjadi bridge MQTT/internet, tidak ada jalur ke broker. Jadi yang tepat adalah:

Prototype kecil: boleh satu ESP32 merangkap gateway + actuator
Sistem final: tetap punya satu logical gateway, dan sangat disarankan dedicated hardware
Skalabilitas yang saya sarankan

Dengan jumlah node yang kamu sebut sekarang, satu coordinator masih masuk akal. Tetapi saya akan siapkan desain supaya nanti bisa naik kelas:

Sampai sekitar 10–15 node
satu ESP-NOW cluster
satu dedicated coordinator
star topology
unicast reliable ke actuator
RF bridge kirim event ke coordinator
Di atas itu, atau rumah mulai besar / bertingkat
pecah per zona/lantai
satu coordinator per zona
MQTT jadi backbone antar-zona
entity namespace per zona
RF bridge ditempatkan per dead spot, bukan dijadikan mesh global

Dengan begitu kamu tidak cepat mentok di limit paired peers dan tidak memaksa semua traffic lewat satu airtime yang sama. Batas paired device unicast resmi adalah 20; kalau broadcast dipakai, batasnya berbeda, tetapi untuk kontrol yang perlu reliabilitas saya tetap lebih suka unicast + ack.

Prinsip desain yang menurut saya wajib untuk proyekmu
Satu logical coordinator
Dedicated gateway untuk final system
Actuator tetap bisa survive lokal
RF bridge kirim event, bukan repeater generik
Entity ID/logical address, bukan pin fisik di UI
App-layer ack + retry + dedup
State report event-driven, bukan polling berat
Throttle command burst, terutama dimmer
Pisahkan control plane lokal dari cloud plane
Semua node punya device UID unik — jangan hanya mengandalkan NODE_ID kecil yang mudah bentrok
Rekomendasi akhir saya

Untuk kasusmu, arsitektur terbaik adalah:

Dedicated coordinator/gateway + star ESP-NOW + actuator leaf nodes + RF bridge sebagai event bridge + fallback lokal untuk fungsi kritis.

Itu memberi kamu:

latensi lokal rendah
integrasi MQTT tetap rapi
UI LCD sederhana
RF433 tetap berguna walau sinyal tidak langsung ke actuator
kegagalan gateway tidak langsung mematikan fungsi dasar rumah
kompleksitas firmware tetap terkendali

Kalau kamu mau, langkah berikutnya yang paling berguna adalah saya bantu gambar arsitektur final versi konkret untuk rumahmu: daftar node, role tiap node, topic MQTT, format payload, flow ack/retry, dan skema pairing RF per ruangan.