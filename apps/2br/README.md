# Digitels 2BR

Folder ini berisi firmware mandiri untuk sistem 2 bedroom.

## Struktur

- `gateway_lcd`: gateway + LCD Nextion dalam satu controller
- `lcd`: LCD node/pure LCD
- `dimmer`: node dimmer
- `relay`: node relay

## Channel ESP-NOW

Semua modul memakai satu channel tetap (default `1`) dan tidak pernah
memindai atau pindah channel. LCD mengontrol dimmer/relay langsung, dengan
atau tanpa gateway.

Untuk mengganti channel, jalankan di serial monitor **setiap** perangkat:

```text
set gw_channel 6
reboot
```

Selama `gateway_lcd` masih tersambung WiFi, router 2.4 GHz harus dikunci ke
channel yang sama. Jika berbeda, `gateway_lcd` menampilkan peringatan dan tidak
dapat menjangkau node.

Perubahan protokol channel ini mengharuskan keempat firmware di-flash bersamaan.

## Build

### Mengubah IP server MQTT

Pada firmware `gateway_lcd`, buka serial monitor lalu jalankan:

```text
set server_ip 192.168.1.10
reboot
```

Ganti contoh IP dengan alamat server yang berlaku di jaringan Anda. Nilai
tersimpan setelah perangkat mati/menyala; periksa dengan perintah `show`.

```powershell
cd apps\2br\gateway_lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\2br\lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\2br\dimmer
idf.py fullclean build flash monitor
```

```powershell
cd apps\2br\relay
idf.py fullclean build flash monitor
```
