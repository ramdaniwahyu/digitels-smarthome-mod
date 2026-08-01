# engineeringTus Website

Frontend Vite dan backend Node untuk portal engineeringTus berbasis template Stitch.

## Stack

- Vite frontend
- Node.js backend API
- JWT admin session
- MQTT.js di backend untuk broker WebSocket
- Tailwind CSS CDN + Material Symbols
- Visual mengikuti template `admin_dashboard_light`, `admin_login_light`, `engineering_tus_home_light`, `room_settings_light`, dan `aureate_engineering_light`

## Fitur Aktif

- Landing, login, dashboard, database room, provisioning, room settings, OTA update, dan logs
- Login admin dengan token JWT
- Kelola akun admin dan user biasa dari dashboard admin
- Kontrol lamp virtual dan group melalui backend
- Backend mengelola MQTT, ACK command, heartbeat, dan provisioning gateway
- Provisioning multi-room: room memakai pola topic `engineeringtus/{site}/{floor}/{room}` dan gateway bisa di-assign ke room dari dashboard
- Database Room sebagai pusat create, delete, status AES, identity, dan status online/offline semua room dari heartbeat MQTT
- Generate AES, simpan AES ke database room, lalu teknisi input manual lewat Serial Monitor
- Setup room awal melalui `TUS/cmd/gateway/room`
- Backend subscribe ke `digitels/<room_slug>/state/#` dan `event/#`
- Provisioning berisi mapping awal lamp ke role/node/pin/group dan pairing saklar kinetik
- OTA Update mengirim manifest firmware ke `cmd/ota/start` pada room target
- Load/save konfigurasi room ke backend

## Development

```bash
npm install
npm run dev:backend
npm run dev:frontend
```

Frontend berjalan di `http://localhost:5173` dan proxy `/api` ke backend `http://localhost:3001`.

Saat pertama kali dijalankan tanpa user, website akan menampilkan halaman `Buat Admin Pertama`. Tidak ada akun admin bawaan di kode.

Untuk produksi, atur environment `JWT_SECRET`. Broker default dapat diatur lewat `MQTT_BROKER_URL`, misalnya `mqtt://3.238.99.3:1883` untuk broker Mosquitto server.

## PocketBase

Backend otomatis memakai PocketBase jika `POCKETBASE_URL` atau `PB_URL` diisi:

```bash
set POCKETBASE_URL=http://127.0.0.1:8090
set POCKETBASE_PUBLIC_URL=http://127.0.0.1:8090
set POCKETBASE_EMAIL=admin@example.com
set POCKETBASE_PASSWORD=password-admin
npm run dev:backend
```

Default collection yang dipakai adalah `rooms` dan `gateways`. Bisa dioverride dengan `POCKETBASE_ROOMS_COLLECTION` dan `POCKETBASE_GATEWAYS_COLLECTION`.

Backend akan otomatis membuat collection `rooms` dan `gateways` saat startup jika collection belum ada. Pastikan `POCKETBASE_EMAIL` dan `POCKETBASE_PASSWORD` memakai akun superuser/admin PocketBase agar backend punya izin membuat collection.

Untuk production Docker, `POCKETBASE_URL` boleh memakai hostname internal seperti `http://engineeringtus-pocketbase:8090`. Jika gambar atau firmware perlu dibuka dari browser, set `POCKETBASE_PUBLIC_URL` ke domain publik PocketBase, misalnya `http://pocketbase.wrart.my.id`. Jika URL diisi tanpa `http://` atau `https://`, backend akan menambahkan protokol yang sesuai.

AES tidak dikirim ke ESP32 lewat MQTT/provisioning. Dashboard hanya generate dan menyimpan AES ke record room. Teknisi memasukkan perintah berikut di Serial Monitor semua perangkat pada room yang sama:

```text
set aes <32 HEX characters>
```

Data akun development tersimpan di `backend/data/users.json`. File ini diabaikan Git agar kredensial lokal tidak ikut terbawa.

## Provisioning Kamar

Gunakan halaman `Provisioning` untuk instalasi banyak kamar:

1. Jalankan backend. MQTT otomatis connect dan subscribe ke `engineeringtus/#`.
2. Nyalakan gateway baru. Gateway yang belum diinisialisasi akan publish announce ke `engineeringtus/provisioning/announce`.
3. Buat room dengan `site_id`, `floor_id`, dan `room_id` dari halaman `Database Room`.
4. Di halaman Provisioning, pilih gateway yang muncul otomatis dan pilih room tujuan.
5. Generate AES untuk room, lalu input `set aes ...` manual di Serial Monitor semua ESP32 room tersebut.
6. Klik `Kirim Config`. Backend akan publish config tanpa AES ke `engineeringtus/provisioning/{gateway_mac}/cmd/config`.
7. Gateway menyimpan `base_topic` ke NVS, berhenti publish provisioning, lalu mulai memakai topic room untuk command/state.

Halaman `Database Room` tidak memilih room target. Ia hanya mencocokkan room di database dengan heartbeat yang masuk dari `engineeringtus/{site}/{floor}/{room}/state/gateway/heartbeat`. Pemilihan room target untuk konfigurasi awal dilakukan di halaman `Provisioning`, sedangkan pengecekan channel dan kontrol harian dilakukan di halaman `Smart Home`.

## Catatan UI

Polling backend tidak boleh memanggil render langsung. Sinkronisasi background hanya boleh memperbarui cache live state dengan `syncStateFromBackend({ background: true })`; full render hanya dilakukan oleh aksi eksplisit user seperti login, register, simpan, load, atau command.
