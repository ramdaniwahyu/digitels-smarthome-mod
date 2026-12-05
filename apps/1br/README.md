# Digitels 1BR

Folder ini berisi firmware mandiri untuk sistem 1 bedroom.

## Struktur

- `gateway_lcd`: gateway + satu LCD Nextion dalam satu controller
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
cd apps\1br\gateway_lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\1br\dimmer
idf.py fullclean build flash monitor
```

```powershell
cd apps\1br\relay
idf.py fullclean build flash monitor
```
