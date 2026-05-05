# SmartHome MQTT Dashboard

Dashboard React + Vite + Tailwind CSS untuk monitoring dan kontrol smart home berbasis MQTT.

## Fitur

- Koneksi MQTT over WebSocket dari browser.
- Monitoring `TUS/state/#`, event RF, dan status pairing gateway.
- Kontrol virtual lamp: `TUS/cmd/lamp/{id}/set`.
- Kontrol group: `TUS/cmd/group/{id}/set`.
- Kontrol node fisik dimmer/relay: set, pair, unpair, unpair_all, reset, factory_reset.
- Mapping lamp virtual ke node fisik.
- Mapping RF kinetik global.
- Setting jumlah lamp/group sesuai batas gateway, room name gateway, broker URL, base topic, dan client ID.
- Nama lampu dan group tampil sebagai label UI, sementara ID numerik tetap dipakai untuk topic MQTT gateway.

## Setup

```bash
npm install
npm run dev
```

Buka URL yang tampil di terminal, biasanya `http://localhost:5173`.

## Build production

```bash
npm run build
npm run preview
```

## Catatan koneksi MQTT

File firmware/gateway menggunakan broker TCP `mqtt://broker.hivemq.com:1883`. Browser tidak bisa membuka koneksi TCP MQTT langsung dari JavaScript, jadi dashboard memakai MQTT over WebSocket.

Default `.env.example` memakai:

```bash
VITE_MQTT_URL=ws://broker.hivemq.com:8000/mqtt
VITE_MQTT_BASE_TOPIC=TUS
VITE_MQTT_GATEWAY_TOPIC=TUS
VITE_SUPABASE_URL=https://onxgthohaydoknxzbeyj.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_vhyEtNTCKmCLqvnaXhWp0g_1yHgeogO
VITE_SUPABASE_ROOM_TABLE=rooms
VITE_SUPABASE_FIRMWARE_BUCKET=firmware
```

Vite juga menerima prefix `NEXT_PUBLIC_` karena `vite.config.js` sudah mengaktifkan `envPrefix` untuk `NEXT_PUBLIC_`.

Untuk OTA, buat bucket Supabase Storage bernama `firmware` atau isi env
`VITE_SUPABASE_FIRMWARE_BUCKET`. Bucket harus public agar ESP32 bisa download
file `.bin` lewat URL tanpa header Authorization.

## Database Room Supabase

Dashboard utama bisa load dan simpan inventory kamar dari tabel `rooms`.
Kolom yang dipakai:

- `room_name` unik untuk nama/nomor kamar.
- `room_slug`
- `base_topic`
- `gateway_topic`
- `aes_key`
- `broker_url`
- `lamp_count`
- `group_count`
- `updated_at`

Saat teknisi memilih kamar, dashboard mengganti `roomName`, `baseTopic`, `gatewayTopic`, dan AES lokal sesuai data Supabase.

Untuk deployment HTTPS, hindari mixed content. Gunakan broker yang menyediakan `wss://...` atau buat reverse proxy TLS untuk WebSocket MQTT.

## Struktur penting

```text
src/App.jsx                     UI utama dashboard
src/hooks/useMqttClient.js      koneksi MQTT, subscribe, publish, parsing state
src/lib/smartHomeTopics.js      generator topic command dan parser payload state
src/index.css                   Tailwind dan komponen glass UI
```

## Command yang diimplementasikan

- Lamp virtual: `TUS/cmd/lamp/{id}/set`
- Group: `TUS/cmd/group/{id}/set`
- Node set: `TUS/cmd/node/{role}/{nodeId}/set/{channel}`
- Node pair: `TUS/cmd/node/{role}/{nodeId}/pair/{channel}`
- Node unpair: `TUS/cmd/node/{role}/{nodeId}/unpair/{channel}`
- Node unpair all: `TUS/cmd/node/{role}/{nodeId}/unpair_all/-1`
- Node reset: `TUS/cmd/node/{role}/{nodeId}/reset/-1`
- Factory reset: `TUS/cmd/node/{role}/{nodeId}/factory_reset/-1`
- Map lamp: `TUS/cmd/map/lamp/{id}/set`
- Clear map lamp: `TUS/cmd/map/lamp/{id}/clear`
- Load map lamp dari gateway: `TUS/cmd/map/lamp/{id}/get`, response `TUS/state/map/lamp/{id}`
- Map RF: `TUS/cmd/map/rf/{id}/set`
- Clear map RF: `TUS/cmd/map/rf/{id}/clear`
- Load map RF dari gateway: `TUS/cmd/map/rf/{id}/get`, response `TUS/state/map/rf/{id}`
- Gateway pairing start/stop: `home/cmd/gateway/pair/start` dan `home/cmd/gateway/pair/stop`
- Gateway room name: `home/cmd/gateway/room`

## Batas gateway

Firmware saat ini memakai `MAX_LAMPS=23`, `MAX_GROUPS=7`, dan `MAX_RF_ROUTES=32`. Dashboard mengikuti batas ini:

- Lamp ID: `0..22`
- Group ID: `0..6`
- RF Map ID: `0..31`

## Testing cepat tanpa perangkat

1. Jalankan dashboard.
2. Pastikan status MQTT `CONNECTED`.
3. Buka HiveMQ WebSocket Client atau MQTT client lain.
4. Publish state contoh:

```json
Topic: TUS/state/lamp/0
Payload: {"lamp":0,"value":255,"on":true}
```

Lamp 0 di dashboard akan berubah ON.
