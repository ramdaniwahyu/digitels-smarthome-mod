# engineeringTus Website

Frontend Vite untuk portal engineeringTus berbasis template Stitch.

## Stack

- Vite
- PocketBase client
- MQTT.js untuk broker WebSocket
- Tailwind CSS CDN + Material Symbols
- Visual mengikuti template `admin_dashboard_light`, `admin_login_light`, `engineering_tus_home_light`, `room_settings_light`, dan `aureate_engineering_light`

## Fitur Aktif

- Landing, login, dashboard, room settings, mapping, dan logs
- Kontrol lamp virtual dan group dengan publish MQTT
- Generate AES dan push AES ke topic gateway
- Setup room awal melalui `TUS/cmd/gateway/room`
- Subscribe ke `digitels/<room_slug>/state/#` dan `event/#`
- Mapping lamp ke role/node/pin/group
- Load/save room inventory ke PocketBase collection `rooms`

## Development

```bash
npm install
npm run dev
```

Salin `.env.example` menjadi `.env` bila URL PocketBase berbeda dari default. Broker default browser menggunakan TLS: `wss://broker.hivemq.com:8884/mqtt`.
