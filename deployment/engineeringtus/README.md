# engineeringtus production deployment

Production layout on the server:

```text
/opt/engineeringtus
├─ docker-compose.yml
├─ nginx/
├─ mosquitto/
├─ pocketbase/
└─ website/
```

Build frontend before starting containers:

```bash
cd /opt/engineeringtus/website
npm install
npm run build
```

Start services:

```bash
cd /opt/engineeringtus
docker compose up -d --build
```

Backend environment should be stored in:

```text
/opt/engineeringtus/website/.env
```

Recommended production values when PocketBase is exposed through Cloudflare Tunnel:

```env
POCKETBASE_URL=http://pocketbase.wrart.my.id
POCKETBASE_PUBLIC_URL=http://pocketbase.wrart.my.id
POCKETBASE_EMAIL=your-pocketbase-superuser-email
POCKETBASE_PASSWORD=your-pocketbase-superuser-password
JWT_SECRET=replace-with-long-random-secret
MQTT_BROKER_URL=mqtt://engineeringtus-mosquitto:1883
```

Dengan konfigurasi ini, backend dan browser sama-sama memakai domain publik PocketBase sehingga tidak ada beda URL internal dan URL publik. PocketBase tetap dipublish ke host sebagai `127.0.0.1:8090:8090`, jadi Cloudflare Tunnel di server bisa meneruskan `pocketbase.wrart.my.id` ke `http://127.0.0.1:8090`, tetapi port `8090` tidak terbuka langsung dari internet.

PocketBase settings:

```text
Settings > Application > Application URL = http://pocketbase.wrart.my.id
```

Cloudflare Tunnel route:

```text
Hostname: pocketbase.wrart.my.id
Service:  http://127.0.0.1:8090
```

ESP32 gateway should use the LAN IP of the server, not the Docker service name:

```text
mqtt://SERVER_LAN_IP:1883
```
