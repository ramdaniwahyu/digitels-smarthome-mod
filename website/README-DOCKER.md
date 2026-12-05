# EngineeringTUS — Docker Deployment

Deployment production memakai **satu** `docker-compose.yml` di root repository
untuk menjalankan frontend, backend, bot WhatsApp, PocketBase, dan Mosquitto.
Compose production membaca `.env` di root repository; `website/.env` hanya
untuk development lokal dan tidak dipakai oleh deployment ini.

Panduan lengkap: [`../deployment/engineeringtus/README.md`](../deployment/engineeringtus/README.md)

## Ringkas

```bash
git clone <repository> /opt/engineeringtus
cd /opt/engineeringtus
sudo bash deployment/engineeringtus/install.sh
```

atau manual:

```bash
cp .env.example .env      # isi secret + kredensial PocketBase
docker compose up -d --build
docker compose ps
```

| Service | Port host |
|---|---|
| Frontend (Nginx) | `127.0.0.1:8080` |
| MQTT broker | 1883 |
| PocketBase | 127.0.0.1:8090 |
| Backend API | internal saja (3001) |
| Bot WhatsApp | internal saja (3002) |

## Perintah harian

```bash
docker compose ps
docker compose logs -f
docker compose up -d --build    # setelah git pull
docker compose stop
```

> Jangan memakai `docker compose down -v` — volume data akan terhapus.

Website container hanya dipublikasikan pada `127.0.0.1:8080` agar tidak
bentrok dengan reverse proxy di host. Arahkan Cloudflare Tunnel ke
`http://127.0.0.1:8080`. Jika port tersebut sudah dipakai, ubah `WEB_PORT` di
`.env` root lalu jalankan ulang `docker compose up -d`.

Broker MQTT tetap tersedia pada port `1883` untuk perangkat SmartHome di LAN.
Gunakan DHCP reservation/IP statis untuk server dan jangan port-forward `1883`
atau PocketBase `8090` ke internet. Atur `POCKETBASE_PUBLIC_URL` di `.env` root
ke URL publik HTTPS yang dipakai browser, misalnya `https://domain-anda.com/pb`.
