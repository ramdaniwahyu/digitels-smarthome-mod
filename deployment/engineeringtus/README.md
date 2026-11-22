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

---

## 2. Service & port

| Service | Container | Port host | Keterangan |
|---|---|---|---|
| Frontend | `engineeringtus-web` | `80` | Nginx, static Vite + proxy `/api` & `/pb` |
| Backend API | `engineeringtus-backend` | internal `3001` | Node.js + MQTT + PocketBase |
| Bot WhatsApp | `engineeringtus-bot` | internal `3002` | whatsapp-web.js (butuh Chromium) |
| PocketBase | `engineeringtus-pocketbase` | `127.0.0.1:8090` | database + file storage |
| Mosquitto | `engineeringtus-mosquitto` | `1883` | MQTT broker untuk gateway ESP32 |

Hanya port `80` dan `1883` yang terbuka ke jaringan. Backend, bot, dan
PocketBase hanya terjangkau lewat Docker network `engineeringtus-net`.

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

### Skenario A — Nginx sudah ada di server (paling umum)

Server sudah punya Nginx + Cloudflare Tunnel. Arahkan root domain ke container web:

```nginx
location / {
    resolver 127.0.0.11 valid=10s ipv6=off;
    set $website_upstream engineeringtus-web:80;
    proxy_pass http://$website_upstream;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 200m;
}
```

Nginx host harus bergabung ke network Docker yang sama:

```bash
docker network connect engineeringtus-net <container-nginx>
```

Lalu set `.env`:

```env
POCKETBASE_PUBLIC_URL=https://domain-anda.com/pb
```

### Skenario B — tanpa Nginx di server

Container `web` sudah listen di port `80` server. Arahkan domain langsung ke
IP server, atau pakai Cloudflare Tunnel:

```bash
docker run -d --name cloudflared --restart unless-stopped \
  --network engineeringtus-net \
  cloudflare/cloudflared:latest tunnel --no-autoupdate run --token <TOKEN>
```

### Cloudflare Tunnel untuk PocketBase

PocketBase publish di `127.0.0.1:8090`, jadi tunnel diarahkan ke:

```text
Hostname: pocketbase.domain-anda.com
Service:  http://127.0.0.1:8090
```

Sett PocketBase (`Settings > Application > Application URL`) sesuai URL publiknya.

---

## 5. Gateway ESP32

Gateway memakai **IP LAN server**, bukan hostname Docker:

```text
mqtt://IP-SERVER:1883
```

Mosquitto mengizinkan akses anonim pada port `1883`.

---

## 6. Pairing bot WhatsApp

1. Buka `http://IP-SERVER/` → login admin.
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
| Port 80 bentrok | Ada service lain (mis. Nginx host) memakai port 80 — hentikan salah satu. |
