# engineeringtus production deployment

## Website (frontend + backend) dengan layanan yang sudah ada

Gunakan langkah ini bila Nginx, Mosquitto, dan PocketBase sudah berjalan. Installer membangun dua image aplikasi secara otomatis: frontend Vite dilayani Nginx internal container, sedangkan backend Node menangani API. Container layanan lama tidak dihentikan, dihapus, atau dibangun ulang.

1. Clone/copy repository ke Ubuntu Server agar folder `website/` dan `deployment/engineeringtus/` tersedia.
2. Masuk ke folder repository dan jalankan:

   ```bash
   sudo bash deployment/engineeringtus/setup-backend.sh
   ```

3. Pilih Docker network yang dipakai bersama oleh Nginx, PocketBase, dan Mosquitto, lalu pilih container PocketBase dan Mosquitto. Masukkan URL PocketBase yang dapat diakses browser dan kredensial superuser PocketBase saat diminta. Installer membuat `JWT_SECRET` acak; secret disimpan lokal dengan permission terbatas dan diabaikan Git.
4. Setelah image frontend dan backend selesai dibangun, ganti blok `location /` lama pada `server` block domain website dengan konfigurasi yang dicetak installer. Pastikan container Nginx bergabung ke Docker network yang dipilih, lalu jalankan `nginx -t` dan reload Nginx. Konfigurasi ini mengharuskan Nginx berjalan sebagai container di network tersebut.
5. Buka `https://DOMAIN_WEBSITE` dan tes `https://DOMAIN_WEBSITE/api/health`. Respons API yang diharapkan berisi `{"ok":true,"service":"engineeringTus-backend"}`.

Installer menaruh file deployment di `/opt/engineeringtus`:

```text
/opt/engineeringtus/
├─ docker-compose.yml
├─ .env
├─ backend.env
├─ backend-data/
└─ nginx-website-location.conf
```

Source repository tetap berada di lokasi clone/copy saat ini. Installer menaruh path tersebut pada konfigurasi Compose agar backend bisa dibangun dari source. Installer berhenti bila file deployment atau data backend sudah ada, supaya tidak menimpa secret/data sebelumnya.

Jika versi backend-only dari installer sebelumnya sudah terpasang, jangan jalankan installer lagi dan jangan hapus folder deployment. Dari source repository, perbarui hanya file Compose lalu rebuild aplikasi:

```bash
sudo cp deployment/engineeringtus/docker-compose.backend.yml /opt/engineeringtus/docker-compose.yml
sudo docker compose --project-directory /opt/engineeringtus \
  --env-file /opt/engineeringtus/.env \
  -f /opt/engineeringtus/docker-compose.yml up -d --build
```

Perintah ini mempertahankan `.env`, `backend.env`, dan `backend-data/`; setelahnya tetap ubah routing Nginx dari API backend langsung ke frontend `engineeringtus-web`.

Untuk memperbarui frontend dan backend setelah mengubah kode, masuk ke source repository lalu tarik perubahan terbaru; setelah itu bangun ulang kedua image aplikasi:

```bash
cd /lokasi/repository
git pull
cd /opt/engineeringtus
sudo docker compose --env-file .env up -d --build
```

Compose hanya menjalankan/memperbarui container `engineeringtus-web` dan `engineeringtus-backend`; Nginx/Mosquitto/PocketBase yang sudah ada tetap berjalan. Jangan gunakan `docker compose down` untuk update. Jangan membuka port MQTT ke Internet hanya untuk menghubungkan backend: backend terhubung melalui Docker network. Gateway ESP32 tetap memakai alamat broker yang bisa dicapai dari LAN, bukan hostname internal Docker.

## Alternative: deploy on a server without existing services

Bagian berikut adalah konfigurasi terpisah untuk server baru yang belum memiliki Nginx, Mosquitto, atau PocketBase. Jangan gunakan konfigurasi ini untuk memperbarui deployment di atas karena ia mengelola stack dan volume layanan tersebut sendiri.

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
MQTT_BROKER_URL=mqtt://3.238.99.3:1883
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
