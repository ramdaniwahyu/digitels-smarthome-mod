# Digitels 2BR

Folder ini berisi firmware mandiri untuk sistem 2 bedroom.

## Struktur

- `gateway_lcd`: gateway + LCD Nextion dalam satu controller
- `lcd`: LCD node/pure LCD
- `dimmer`: node dimmer
- `relay`: node relay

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
