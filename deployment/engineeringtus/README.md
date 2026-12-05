# engineeringTus — Deployment Server

Satu file `docker-compose.yml` di root repository menjalankan **seluruh** website:
frontend (Nginx), backend API, bot WhatsApp, PocketBase, dan Mosquitto.

---

## 1. Install (one-shot)

Di server Ubuntu dengan Docker + Compose sudah terpasang:

```bash
git clone <repository> /opt/engineeringtus
cd /opt/engineeringtus
sudo bash deployment/engineeringtus/install.sh
```

Installer akan:

1. membuat folder data persisten,
2. membuat `.env` di root repo (JWT_SECRET & BOT_SERVICE_TOKEN dibuat acak),
3. meminta email/password superuser PocketBase,
4. `docker compose up -d --build` — build image dan jalankan semua service.

Selesai. Tidak ada lagi build frontend manual (`npm run build`) karena image
`website/Dockerfile` sudah multi-stage: Vite build → Nginx.

### Manual (tanpa installer)

```bash
cp .env.example .env
# isi POCKETBASE_EMAIL, POCKETBASE_PASSWORD, JWT_SECRET, BOT_SERVICE_TOKEN
docker compose up -d --build
docker compose ps
```

Compose production membaca `.env` di **root repository**. File `website/.env`
hanya digunakan untuk development lokal dan tidak menggantikan konfigurasi
deployment. Installer membuat `.env` root bila belum tersedia serta meminta
URL publik PocketBase yang digunakan browser, contohnya
`https://domain-anda.com/pb`.

---

## 2. Service & port

| Service | Container | Port host | Keterangan |
|---|---|---|---|
| Frontend | `engineeringtus-web` | `127.0.0.1:8080` | Nginx, static Vite + proxy `/api` & `/pb` |
| Backend API | `engineeringtus-backend` | internal `3001` | Node.js + MQTT + PocketBase |
| Bot WhatsApp | `engineeringtus-bot` | internal `3002` | whatsapp-web.js (butuh Chromium) |
| PocketBase | `engineeringtus-pocketbase` | `127.0.0.1:8090` | database + file storage |
| Mosquitto | `engineeringtus-mosquitto` | `1883` | MQTT broker untuk gateway ESP32 |

Website hanya tersedia pada loopback host di port `8080`, sehingga tidak
bentrok dengan reverse proxy host dan dapat dipakai sebagai origin Cloudflare
Tunnel. Mosquitto membuka port `1883` untuk perangkat di LAN. Backend dan bot
hanya terjangkau lewat Docker network `engineeringtus-net`; PocketBase juga
tersedia pada loopback `127.0.0.1:8090` untuk administrasi.

---

## 3. Data persisten

Semua data runtime ada di `deployment/engineeringtus/data/`:

```text
deployment/engineeringtus/data/
├─ pocketbase/{pb_data,pb_migrations,pb_hooks}   # database & file
├─ mosquitto/{data,log}                          # antrean & log MQTT
├─ bot/                                          # sesi WhatsApp (LocalAuth)
└─ n8n/{data,postgres}                           # data n8n (opsional)
```

**Jangan** memakai `docker compose down -v` — volume akan terhapus.
Untuk update: `git pull && docker compose up -d --build`.

---

## 4. URL & domain

Container `web` sudah mem-proxy:

- `/api/…` → backend (port 3001)
- `/pb/…` → PocketBase (port 8090)

### Cloudflare Tunnel / reverse proxy di host

Website container dipetakan ke `127.0.0.1:8080`, sehingga Nginx atau
Cloudflare Tunnel yang berjalan di host dapat meneruskan domain ke:

```text
http://127.0.0.1:8080
```

Atur `POCKETBASE_PUBLIC_URL` pada `.env` root ke URL HTTPS publik, misalnya
`https://domain-anda.com/pb`, agar browser mengunduh file PocketBase melalui
proxy `/pb/` website. Jangan biarkan nilainya `localhost` pada deployment
production.

Jika Cloudflare Tunnel berjalan sebagai container yang terhubung ke network
`engineeringtus-net`, origin dapat diarahkan langsung ke:

```text
http://engineeringtus-web:80
```

PocketBase tidak perlu diekspos sebagai hostname terpisah; website meneruskan
path `/pb/` ke PocketBase. Akses admin dari server lokal melalui:

```text
http://127.0.0.1:8090/_/
```

---

## 5. Gateway ESP32

Gateway memakai **IP LAN server**, bukan hostname Docker:

```text
mqtt://IP-SERVER:1883
```

Mosquitto mengizinkan akses anonim untuk perangkat LAN. Jangan membuat
port-forward router untuk port `1883`; gunakan DHCP reservation/IP statis untuk
server supaya alamat yang dimasukkan ke gateway ESP32 tetap stabil setelah
restart. PocketBase `8090` hanya listen di localhost.

---

## 6. Pairing bot WhatsApp

1. Buka website melalui domain Cloudflare Tunnel → login admin.
2. Menu **Bot Engineering** → tab **Dashboard** → klik **Start**.
3. Pindai QR yang tampil: WhatsApp di HP → **Perangkat Tertaut** →
   **Tautkan Perangkat** → pindai QR.
4. Status menjadi **READY** setelah terhubung.

Sesi tersimpan di `deployment/engineeringtus/data/bot/session`, jadi pairing
hanya perlu sekali. Tombol **Logout** menghapus sesi sehingga pairing
berikutnya benar-benar baru.

---

## 7. n8n (opsional)

```bash
cp deployment/engineeringtus/n8n.env.example deployment/engineeringtus/n8n.env
# isi N8N_ENCRYPTION_KEY, N8N_POSTGRES_PASSWORD, dll

# tanpa Cloudflare Tunnel
docker compose --env-file deployment/engineeringtus/n8n.env \
  -f docker-compose.yml -f docker-compose.n8n.yml up -d \
  engineeringtus-n8n-postgres engineeringtus-n8n

# dengan Cloudflare Tunnel
docker compose --env-file deployment/engineeringtus/n8n.env \
  -f docker-compose.yml -f docker-compose.n8n.yml --profile tunnel up -d \
  engineeringtus-n8n-postgres engineeringtus-n8n engineeringtus-cloudflared-n8n
```

Editor: `http://127.0.0.1:5678` (di server) atau via tunnel.

Backend website di dalam workflow n8n:

```text
http://engineeringtus-backend:3001
```

---

## 8. Perintah harian

```bash
docker compose ps                 # status
docker compose logs -f            # log semua service
docker compose logs -f backend    # log backend saja
docker compose restart backend    # restart satu service
docker compose stop               # stop semua (volume aman)
docker compose up -d --build      # update setelah git pull
```

---

## 9. Troubleshooting

| Gejala | Penyebab & solusi |
|---|---|
| `web` restart berulang / 502 ke `/api` | Backend belum sehat. Cek `docker compose logs backend`. |
| Halaman login gagal | `POCKETBASE_EMAIL/PASSWORD` salah, atau PocketBase belum siap. |
| Bot `UNAVAILABLE` | Chromium gagal jalan. Cek `docker compose logs bot`. |
| QR tidak muncul | Klik **Start** di dashboard, tunggu status `AUTH_REQUIRED`. |
| File firmware tidak bisa diunduh | `POCKETBASE_PUBLIC_URL` tidak sesuai domain yang dipakai browser. |
| Gateway ESP32 tidak konek | Pakai IP LAN server, bukan hostname container. |
| Origin website tidak bisa diakses | Pastikan Cloudflare Tunnel/reverse proxy mengarah ke `http://127.0.0.1:8080` dan cek `docker compose logs web`. |
