# EngineeringTUS — Docker Deployment

Deployment sekarang memakai **satu** docker compose di root repository yang
menjalankan seluruh website (frontend, backend, bot WhatsApp, PocketBase,
Mosquitto).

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
| Frontend (Nginx) | 80 |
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
