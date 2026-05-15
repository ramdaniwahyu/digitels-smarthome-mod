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

## n8n automation server

This project can run n8n beside the website stack using:

```text
docker-compose.n8n.yml
n8n.env
```

Create the environment file:

```bash
cp n8n.env.example n8n.env
```

Recommended values:

```env
N8N_PUBLIC_HOSTNAME=n8n.your-domain.com
N8N_PROTOCOL=https
N8N_SECURE_COOKIE=true
N8N_TIMEZONE=Asia/Makassar
N8N_ENCRYPTION_KEY=replace-with-48-plus-random-characters
N8N_POSTGRES_DB=n8n
N8N_POSTGRES_USER=n8n
N8N_POSTGRES_PASSWORD=replace-with-strong-random-password
CLOUDFLARE_TUNNEL_TOKEN=replace-with-cloudflare-tunnel-token
```

For local-only testing without Cloudflare, temporarily use:

```env
N8N_PUBLIC_HOSTNAME=localhost
N8N_PROTOCOL=http
N8N_SECURE_COOKIE=false
```

Start n8n without the bundled Cloudflare Tunnel:

```bash
docker compose --env-file n8n.env -f docker-compose.yml -f docker-compose.n8n.yml up -d engineeringtus-n8n-postgres engineeringtus-n8n
```

Open local editor:

```text
http://127.0.0.1:5678
```

Start n8n with the bundled Cloudflare Tunnel container:

```bash
docker compose --env-file n8n.env -f docker-compose.yml -f docker-compose.n8n.yml --profile tunnel up -d engineeringtus-n8n-postgres engineeringtus-n8n engineeringtus-cloudflared-n8n
```

Cloudflare Tunnel public hostname:

```text
Hostname: n8n.your-domain.com
Service:  http://engineeringtus-n8n:5678
```

Inside n8n workflows, the website backend is reachable on the Docker network:

```text
http://engineeringtus-backend:3001
```

Use that internal URL for workflows that push `/overhandle` messages into the website API.
