# Curtain Remote 433 MHz

Remote berbasis web untuk curtain King-Serry/CMT2210 menggunakan ESP32 dan
modul pemancar ASK/OOK 433 MHz. ESP32 membuat Wi-Fi Access Point sendiri,
sehingga tidak memerlukan router maupun tombol fisik.

## Wiring default

| Fungsi | ESP32 | Sambungan lain |
|---|---:|---|
| RF transmitter `DAT` | GPIO26 | - |
| RF transmitter `GND` | GND | - |
| RF transmitter `VCC` | sesuai spesifikasi modul | Jangan ditebak 5 V |
| RF transmitter `ANT` | - | kawat lurus sekitar 17,3 cm |
| External power watchdog | GPIO14 | pulsa keep-alive otomatis |

Setelah firmware berjalan:

1. Hubungkan HP/laptop ke Wi-Fi `Digitels-Curtain`.
2. Masukkan password `digitels433`.
3. Buka `http://192.168.4.1` di browser.
4. Tekan tombol BUKA, PAUSE, atau TUTUP pada halaman kontrol.

Saat boot, firmware langsung mengaktifkan watchdog daya yang sama dengan app
gateway, relay, dan dimmer: GPIO14 diberi pulsa HIGH 5 ms setiap 1 detik.
Serial monitor juga menampilkan alasan reset terakhir (`BROWNOUT`, `WDT`,
`PANIC`, dan sebagainya) untuk membantu diagnosis jika reset tetap terjadi.

## Build dan flash

Jalankan dari terminal ESP-IDF:

```powershell
cd apps/curtain_remote
idf.py set-target esp32
idf.py menuconfig
idf.py build flash monitor
```

GPIO, nama/password Wi-Fi, jumlah pengulangan, inversi output, dan ketiga kode
40-bit dapat diubah di `Curtain remote configuration` dalam `menuconfig`.

Kode bawaan mengikuti contoh protokol King-Serry di repo:

- OPEN: `2F7702 01 8C`
- STOP: `2F7702 02 88`
- CLOSE: `2F7702 04 80`

Receiver curtain harus dimasukkan ke mode learn/pairing lalu masing-masing
perintah direkam. Jika curtain sudah dipasangkan dengan remote lain dan tidak
akan di-pair ulang, ganti raw code dengan hasil capture remote asli.
