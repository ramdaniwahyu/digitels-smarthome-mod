# Relay Standalone (ESP32)

Versi **mandiri** dari relay 2BR (`digitels-smarthome-mod/apps/2br/relay`).
Bedanya hanya satu hal penting:

| Aspek | Relay 2BR (asli) | Relay Standalone (baru) |
|---|---|---|
| Kontrol | Gateway / LCD via **ESP-NOW** (gateway yang melayani MQTT) | **Web UI di dalam ESP32** + remote **RF 433** |
| MQTT | Diperlukan (lewat gateway) | **Tidak ada sama sekali** |
| Koneksi | ESP-NOW mesh (channel 1–13) | **WiFi Access Point / STA** + mDNS |
| Pairing | 1 klik = pairing gateway, 2–7 klik = pairing RF | 1–6 klik = pairing RF channel 1–6 |
| Web server | Tidak ada | `esp_http_server` di port 80 |

Semua logika yang sudah ada di kode asli **dipertahankan**:
pin relay (GPIO 4/12/17/27/32/33), modul RF 433 (EV1527, GPIO 25),
tombol pairing (GPIO 0), LED indikator watchdog/pairing (GPIO 14),
struktur NVS untuk route remote RF, dan alur pairing/ledakan yang sama.

---

## 1. Struktur folder

```
RELAY STANDALONE/
├── CMakeLists.txt            # project ESP-IDF
├── sdkconfig.defaults        # target esp32, RF GPIO 25, flash 4MB
├── partitions.csv
├── components/
│   ├── common_protocol/      # digitels_config (NVS/serial console) + digitels_power (LED/watchdog)
│   ├── idf-esp32-rf433/      # driver parser RF (disalin dari proyek asli)
│   └── rf_receiver/          # wrapper receiver RF (disalin dari proyek asli)
└── main/
    ├── app_main.c            # entry point
    ├── relay_gpio.c/.h       # kontrol 6 channel relay (sama persis dengan asli)
    ├── relay_logic.c/.h      # inti: pairing RF, tombol, log, API untuk web UI
    ├── node_storage.c/.h     # NVS: route remote RF
    ├── wifi_manager.c/.h     # WiFi AP/STA + mDNS
    ├── web_server.c/.h       # HTTP server + API JSON
    └── web_ui.html           # tampilan web (di-embed ke firmware)
```

> **Tentang `common_protocol`:** disalin dari proyek asli, tetapi `proto.c` /
> `lamp_catalog.c` (yang butuh cJSON) tidak ikut karena tidak dipakai mode standalone.
> Modul ini tetap menyediakan `digitels_config` (NVS + konsol serial) dan
> `digitels_power` (indikator LED), jadi perilaku penyimpanan data tetap sama.

---

## 2. Cara kerja

### Koneksi (3 mode, dipilih di web UI)

| Mode | Arti |
|---|---|
| **Access Point** (default) | **ESP32 sendiri yang memancarkan WiFi.** HP/laptop konek ke SSID-nya lalu buka `http://wrart.local/` (atau IP `http://192.168.4.1/`). Tidak butuh router sama sekali. |
| **Router** | ESP32 connect ke WiFi rumah, web UI dibuka lewat `http://wrart.local/` atau IP dari router. |
| **Keduanya** | Connect ke router sambil tetap memancarkan AP ESP32 agar halaman web bisa diakses dari jaringan lokal maupun router. |

**Autentikasi WiFi:** Access Point memakai **WPA2-PSK** — password minimal 8 karakter, bisa
diubah dari web UI (card *Jaringan → Access Point*). Jadi siapa pun yang mau mengakses web UI
**harus tahu password WiFi-nya dulu**.

Bawaan awal:
- SSID AP: `wrart`
- Password AP: `digitels123`
- Channel: 1
- Alamat web UI: `http://wrart.local/`
- IP cadangan mode AP: `http://192.168.4.1/`

Alamat `.local` menggunakan mDNS dan harus diakses dari perangkat yang tersambung ke AP
ESP32 atau berada pada jaringan lokal yang sama. Beberapa perangkat mungkin tidak mendukung
mDNS; gunakan IP cadangan bila nama tersebut tidak dapat dibuka.

> Setelah mengganti SSID/password AP atau mode jaringan, perangkat **restart** — setting WiFi
> ESP32 dibaca ulang saat boot (batas driver WiFi ESP-IDF: config AP/STA hanya bisa ditulis
> saat interface sedang tidak aktif).

Web server (httpd) selalu aktif di port 80 di semua mode.

### Kontrol relay
- Web UI: klik channel 1–6 (bisa ON/OFF satu per satu atau semua).
- Remote RF 433: kode yang sudah dipairing akan **toggle** relay-nya.

### Pairing remote RF
- **Dari web UI**: pilih channel → tombol *Mulai Pairing* → tekan remote (mode pairing aktif 60 detik, max 3 kode per sesi).
- **Dari tombol di board**: 1 klik = channel 1, 2 klik = channel 2, … 6 klik = channel 6 (jeda 1,5 detik antar klik).
- **Tahan tombol 5 detik** = factory reset (semua pairing remote dihapus, WiFi tetap tersimpan).

### Status relay
Sengaja **tidak** disimpan permanen (sama seperti unit asli): setelah reboot semua relay OFF.

---

## 3. Web UI

Buka `http://wrart.local/` (atau `http://192.168.4.1/` saat tersambung langsung ke AP).

| Section | Fungsi |
|---|---|
| Kontrol Relay | 6 tombol channel ON/OFF + Semua ON / Semua OFF (klik kanan channel untuk mengganti nama) |
| Remote RF 433 | Mulai pairing per channel, daftar remote yang tersimpan, hapus pairing |
| WiFi / Jaringan | Pilih mode (AP / Router / Keduanya), atur SSID + password + channel Access Point, atur kredensial router |
| Perangkat | IP, mode, RSSI, node ID, free heap, tombol Reboot & Factory Reset |
| Log Kejadian | Riwayat singkat kejadian (pairing, toggle, koneksi) |

### API JSON (untuk integrasi lanjutan)

| Method | URI | Body | Keterangan |
|---|---|---|---|
| GET | `/api/status` | - | Status relay, WiFi, RF, uptime, log |
| POST | `/api/relay` | `{"ch":0,"v":1}` | Set 1 channel (v: 1=ON, 0=OFF) |
| POST | `/api/relay/all` | `{"v":0}` | Set semua channel |
| POST | `/api/rf/pair` | `{"ch":0}` | Mulai pairing RF (60 detik) |
| POST | `/api/rf/unpair` | `{"ch":0}` | Hapus pairing pada channel tsb |
| POST | `/api/rf/unpair/all` | `{}` | Hapus semua pairing RF |
| POST | `/api/wifi` | `{"ssid":"...","password":"..."}` | Simpan kredensial router |
| POST | `/api/wifi/ap` | `{"ssid":"...","password":"...","channel":1}` | Simpan SSID/password/channel Access Point (restart) |
| POST | `/api/wifi/mode` | `{"mode":"ap"}` | Ganti mode: `ap` / `sta` / `apsta` (restart) |
| POST | `/api/reboot` | `{}` | Restart perangkat |
| POST | `/api/factory/reset` | `{}` | Hapus pairing RF + restart |

Contoh:

```bash
curl -X POST http://192.168.0.12/api/relay -H 'Content-Type: application/json' -d '{"ch":0,"v":1}'
```

---

## 4. Build & flash

### Cara tercepat (Windows)

```bat
build.bat                      :: set-target + build
build.bat flash COM5           :: flash + monitor
```

`build.bat` sudah mengatur `IDF_PATH`, `IDF_TOOLS_PATH`, dan menaruh
Python env IDF (`C:\Espressif\python_env\idf6.1_py3.11_env\Scripts`) di PATH.

### Manual

```bash
cd "RELAY STANDALONE"
. $IDF_PATH/export.sh          # Windows: call C:\esp\v6.1\esp-idf\export.bat
idf.py set-target esp32
idf.py build
idf.py -p COM5 flash monitor
```

> Catatan: nama folder mengandung spasi. Bila `idf.py` gagal saat configure,
> pindahkan/rename folder ke path tanpa spasi (mis. `D:\PROJECT\TUS\relay_standalone`).

> Target: **ESP32** (bukan ESP32-S2/S3/C3). Modul RF 433 dan driver-nya
> (RMT + GPIO 25) sama persis dengan unit 2BR yang sudah dipakai.

---

## 5. Konsol serial

Sesi serial bawaan proyek asli tetap dipakai (berguna saat perangkat terpasang di lokasi):

```
help
show
set ssid <nama-wifi>
set password <password>
set node_id <angka>
reboot
reset_config
```

---

## 6. Perbedaan terhadap kode asli (ringkas)

| File asal | Status di proyek ini |
|---|---|
| `relay_gpio.c/.h` | **Disalin apa adanya** |
| `rf_receiver`, `idf-esp32-rf433` | **Disalin apa adanya** |
| `node_storage.c/.h` | Disalin, bagian `gw_mac`/`gw_channel` (ESP-NOW) dibuang, factory reset tidak menghapus kredensial WiFi |
| `node_protocol.c/.h` | Dibuang (protokol gateway/ESP-NOW) → digantikan `relay_logic.c` (pairing RF + tombol + API web) |
| `radio_link`, `crypto_port`, `gateway_core` | Tidak dipakai (dan tidak ikut disalin) |
| `app_main.c` | Ditulis ulang: `relay_logic_init()` → `wifi_manager_start()` → `web_server_start()` |
| **Baru** | `wifi_manager.c/.h`, `web_server.c/.h`, `web_ui.html` |
