# Digitels SmartHome

Panduan teknisi dan peta kode untuk firmware ESP32, perangkat pendukung, dan
website SmartHome Digitels. Gunakan halaman ini untuk memilih aplikasi yang
sesuai, menemukan kode yang perlu diubah, serta membangun dan mendiagnosis
firmware.

> Panduan ini menjelaskan source code dalam repository. Verifikasi wiring,
> tegangan, dan revisi PCB terhadap dokumentasi perangkat di lokasi sebelum
> memasang atau mengubah hardware.

## Mulai cepat

1. Tentukan perangkat/varian yang akan dikerjakan dari tabel [pilihan firmware](#pilihan-firmware).
2. Buka [peta kode](#peta-kode-firmware) untuk menemukan entry point, logika, dan driver.
3. Siapkan terminal ESP-IDF, lalu ikuti [build, flash, dan monitor](#build-flash-dan-monitor).
4. Untuk provisioning kamar dan koneksi portal, lihat [website README](website/README.md).

## Isi repository

| Lokasi | Isi |
| --- | --- |
| [`apps/1br/`](apps/1br/) | Firmware SmartHome untuk konfigurasi 1 bedroom |
| [`apps/2br/`](apps/2br/) | Firmware SmartHome untuk konfigurasi 2 bedroom dan aset HMI Nextion |
| [`apps/curtain_remote/`](apps/curtain_remote/) | Remote tirai berbasis web dan pemancar RF 433 MHz |
| [`components/`](components/) | Komponen bersama firmware: protokol, radio, gateway, konfigurasi, penyimpanan, dan OTA |
| [`website/`](website/) | Frontend dan backend portal teknisi/SmartHome |
| [`deployment/engineeringtus/`](deployment/engineeringtus/) | Berkas deployment production portal |
| [`tools/`](tools/) | Skrip build Windows yang tersedia |
| [`docs/`](docs/) | Catatan teknis dan desain HMI Nextion |

## Pilihan firmware

Setiap folder di bawah `apps/` adalah proyek ESP-IDF tersendiri. Build dan flash
hanya target yang sesuai dengan perangkat yang sedang diprogram.

| Varian/perangkat | Proyek | Peran |
| --- | --- | --- |
| 1BR gateway + LCD | [`apps/1br/gateway_lcd/`](apps/1br/gateway_lcd/) | Gateway SmartHome dan HMI Nextion dalam satu ESP32 |
| 1BR dimmer | [`apps/1br/dimmer/`](apps/1br/dimmer/) | Node pengendali dimmer |
| 1BR relay | [`apps/1br/relay/`](apps/1br/relay/) | Node pengendali relay |
| 2BR gateway + LCD | [`apps/2br/gateway_lcd/`](apps/2br/gateway_lcd/) | Gateway SmartHome dan HMI Nextion terintegrasi |
| 2BR LCD Pure | [`apps/2br/lcd/`](apps/2br/lcd/) | ESP32 khusus LCD Nextion; fungsi gateway tidak dijalankan di node ini |
| 2BR dimmer | [`apps/2br/dimmer/`](apps/2br/dimmer/) | Node pengendali dimmer |
| 2BR relay | [`apps/2br/relay/`](apps/2br/relay/) | Node pengendali relay |
| Remote tirai | [`apps/curtain_remote/`](apps/curtain_remote/) | Access Point lokal, web control, dan RF 433 MHz |

README yang lebih spesifik: [1BR](apps/1br/README.md), [2BR](apps/2br/README.md),
dan [remote tirai](apps/curtain_remote/README.md).

## Gambaran komunikasi

```text
Portal website/backend
        │ MQTT (gateway)
        ▼
Gateway ESP32 ── ESP-NOW ── node relay / dimmer / LCD Pure
        │
        └── UART ── Nextion HMI (pada gateway + LCD terintegrasi)

Ponsel/laptop ── Wi-Fi AP lokal ── ESP32 curtain_remote ── RF 433 MHz ── tirai
```

- Gateway menangani koneksi jaringan dan integrasi dengan backend. Implementasi
  gateway memakai komponen bersama di [`components/gateway_core/`](components/gateway_core/)
  serta [`components/radio_link/`](components/radio_link/).
- Node relay, dimmer, dan LCD berkomunikasi dengan gateway menggunakan ESP-NOW.
  Format dan definisi pesan bersama berada di
  [`components/common_protocol/`](components/common_protocol/).
- Pada konfigurasi LCD terintegrasi, logika HMI ada di `main/lcd_logic.c` dan
  driver UART Nextion ada di `main/nextion_uart.c`. Pada 2BR LCD Pure, proyek
  [`apps/2br/lcd/`](apps/2br/lcd/) menjalankan LCD sebagai node terpisah.
- Remote tirai adalah aplikasi mandiri; jalur kendalinya melalui halaman web
  lokal dan pemancar RF 433 MHz, bukan melalui gateway SmartHome.

## Peta kode firmware

| Jika ingin mengubah... | Mulai dari... |
| --- | --- |
| Urutan inisialisasi dan jenis perangkat saat boot | `main/app_main.c` pada proyek perangkat terkait |
| Alur perintah, status, sinkronisasi perangkat | `main/*_logic.c` pada proyek terkait |
| Format pesan antar-node dan definisi protokol bersama | [`components/common_protocol/include/proto.h`](components/common_protocol/include/proto.h), [`components/common_protocol/include/proto_defs.h`](components/common_protocol/include/proto_defs.h), dan `main/node_protocol.c` |
| Pengiriman/penerimaan ESP-NOW | [`components/radio_link/radio_link.c`](components/radio_link/radio_link.c) dan `main/node_protocol.c` |
| Pemetaan fungsi lampu, group, scene, dan route RF di gateway | [`components/gateway_core/`](components/gateway_core/) dan `main/lcd_logic.c` pada proyek gateway |
| Output PWM dimmer | `main/dimmer_logic.c`, `main/dimmer_pwm.c`, dan `main/dimmer_pwm.h` |
| Output pin relay | `main/relay_logic.c`, `main/relay_gpio.c`, dan `main/relay_gpio.h` |
| Tampilan atau perintah UART Nextion | `main/lcd_logic.c`, `main/nextion_uart.c`, dan `main/nextion_uart.h` |
| RF remote tirai dan antarmuka web lokal | `apps/curtain_remote/main/curtain_rf.c` dan `apps/curtain_remote/main/web_control.c` |
| Konfigurasi perangkat, NVS, dan console provisioning | [`components/common_protocol/digitels_config.c`](components/common_protocol/digitels_config.c), [`components/common_protocol/include/digitels_config.h`](components/common_protocol/include/digitels_config.h), dan menu `Digitels` di `idf.py menuconfig` |
| Penyimpanan persisten pada perangkat | `main/*_store.c`, `main/node_storage.c`, dan [`components/storage_port/`](components/storage_port/) |
| Firmware OTA ESP32 atau Nextion | [`components/ota_manager/`](components/ota_manager/) serta implementasi pemanggilnya di `main/lcd_logic.c` |
| Portal, API, atau integrasi MQTT backend | [`website/README.md`](website/README.md) dan [`website/backend/`](website/backend/) |

`app_main.c` umumnya memulai layanan dasar, memuat konfigurasi perangkat,
kemudian menyerahkan pekerjaan ke modul logika masing-masing. Setiap proyek
aplikasi menggunakan komponen bersama dari `components/`; lihat
`CMakeLists.txt` proyek tersebut sebelum memindahkan atau menambah dependency.

## Build, flash, dan monitor

### Persiapan

- Gunakan terminal yang sudah mengaktifkan environment ESP-IDF dan pastikan
  `idf.py` tersedia.
- Hubungkan hanya satu board yang benar; identifikasi port serialnya (contoh
  Windows: `COM5`).
- Jalankan perintah dari root repository. Argumen `-C` memilih proyek ESP-IDF;
  ganti `COM5` dengan port board sebenarnya.

### Build

```powershell
idf.py -C apps\1br\gateway_lcd build
idf.py -C apps\1br\dimmer build
idf.py -C apps\1br\relay build

idf.py -C apps\2br\gateway_lcd build
idf.py -C apps\2br\lcd build
idf.py -C apps\2br\dimmer build
idf.py -C apps\2br\relay build

idf.py -C apps\curtain_remote build
```

Untuk konfigurasi menu, jalankan `idf.py -C <folder-proyek> menuconfig`.
Saat pertama kali menyiapkan build directory untuk board ESP32, pilih target
dengan `idf.py -C <folder-proyek> set-target esp32` bila diminta oleh ESP-IDF.

### Flash dan serial monitor

Contoh untuk gateway 1BR:

```powershell
idf.py -C apps\1br\gateway_lcd -p COM5 flash monitor
```

Ganti folder proyek untuk perangkat lain menggunakan tabel di atas. Untuk
keluar dari serial monitor ESP-IDF, tekan `Ctrl+]`. Jika hanya ingin membaca
log tanpa flash ulang, gunakan:

```powershell
idf.py -C apps\1br\gateway_lcd -p COM5 monitor
```

Skrip build Windows di [`tools/`](tools/) menjalankan build saja (tidak flash
atau membuka monitor). Periksa isi skrip sebelum digunakan; beberapa skrip
memilih proyek secara tetap.

## Konfigurasi dan keamanan

- Pengaturan compile-time berada di `sdkconfig.defaults` dan menu Kconfig tiap
  proyek. Opsi runtime tertentu disimpan di NVS oleh komponen konfigurasi bersama.
- Untuk provisioning kamar, portal menyimpan AES per kamar dan teknisi
  memasukkan kunci yang sama secara lokal pada setiap perangkat kamar melalui
  Serial Monitor: `set aes <32 digit HEX>`. Ikuti prosedur provisioning di
  [website README](website/README.md).
- Jangan memasukkan password Wi-Fi, kunci AES, token, atau kredensial server ke
  README, screenshot log, issue publik, maupun commit. Gunakan nilai yang
  disediakan dan disetujui untuk instalasi; jangan menyalin secret dari source
  code ke perangkat atau dokumentasi lain.
- Setelah mengganti konfigurasi keamanan, pastikan seluruh perangkat pada kamar
  menggunakan konfigurasi yang cocok, lalu uji koneksi dan kontrol sebelum serah
  terima.

## OTA Nextion pada 2BR LCD Pure

Implementasi Nextion OTA LCD Pure berada di
[`apps/2br/lcd/main/lcd_logic.c`](apps/2br/lcd/main/lcd_logic.c), sedangkan
protokol komunikasi HMI berada di
[`apps/2br/lcd/main/nextion_uart.c`](apps/2br/lcd/main/nextion_uart.c).
Selama transfer, proses OTA mengisolasi komunikasi Nextion dari aktivitas lain
yang dapat mengganggu UART; Wi-Fi/ESP-NOW dihentikan sementara lalu dipulihkan
setelah transfer. Status hasil dikirim setelah koneksi dipulihkan. Jangan
menambahkan publish status atau pekerjaan jaringan ke bagian transfer terisolasi
tanpa menguji alur OTA end-to-end. Setelah update berhasil perangkat dijadwalkan
untuk reboot.

Aset `.tft` untuk 2BR ada di [`apps/2br/nextion/`](apps/2br/nextion/). Pastikan
file HMI yang dipilih cocok dengan desain/perangkat tujuan dan mekanisme
distribusi OTA yang dipakai instalasi.

## Diagnosis lapangan

| Gejala | Pemeriksaan awal |
| --- | --- |
| `idf.py` tidak ditemukan | Buka terminal ESP-IDF yang sudah diinisialisasi; pastikan environment dan versi toolchain sesuai setup proyek. |
| Build gagal menemukan komponen | Build dari root repository dengan `-C` ke folder aplikasi; jangan memindahkan proyek keluar dari repository karena proyek memakai `components/` bersama. |
| Board tidak terdeteksi saat flash | Pastikan kabel USB mendukung data, port serial benar, board tidak sedang dimonitor proses lain, dan driver USB-serial tersedia. |
| Node tidak merespons gateway | Periksa daya/reset dan log serial kedua perangkat; pastikan konfigurasi channel ESP-NOW/Wi-Fi serta kunci AES antarperangkat sesuai. Periksa penerimaan/pengiriman di `radio_link` dan `node_protocol`. |
| Dimmer atau relay tidak berubah | Cocokkan node yang online, role/node ID, mapping lampu, serta log command/ACK gateway; lanjutkan pemeriksaan di modul `dimmer_*` atau `relay_*`. |
| Nextion kosong/tidak merespons | Periksa catu daya dan sambungan UART sesuai board, kecocokan desain HMI, serta log `lcd_logic`/`nextion_uart`. Hindari menebak level tegangan atau pin. |
| LCD Pure gagal OTA Nextion | Periksa URL/akses file TFT, kecocokan slot dan desain HMI, log `nextion_*`, dan pastikan task/jalur publish tambahan tidak berjalan selama transfer terisolasi. |
| ESP32 sering reboot | Catat alasan reset dari serial monitor; periksa suplai daya, konektor, dan indikasi brownout/watchdog sebelum mengubah firmware. |
| Remote tirai tidak terlihat atau tidak mengirim | Pastikan SSID AP remote terlihat, buka alamat lokal sesuai README remote, periksa log boot/reset, wiring pemancar, antena, dan proses pairing receiver. |

Saat melaporkan masalah, sertakan nama target firmware, revisi board, langkah
reproduksi, alasan reset, serta log serial yang sudah dibersihkan dari password,
AES, token, dan informasi sensitif lainnya.
