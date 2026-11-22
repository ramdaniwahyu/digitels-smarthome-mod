# Bot Engineering — whatsapp-web.js

Service WhatsApp terpisah untuk engineeringTus. Menggantikan WAHA + Google Apps Script.

---

## 1. Arsitektur

```
WhatsApp  ──►  service bot (whatsapp-web.js)  ──►  PocketBase
                       │                              │
                       │  HTTP API internal          │  dibaca oleh
                       ▼                              ▼
              website backend (Node.js)  ──►  Dashboard "Bot Engineering"
                       │                     Landing page "Data Masuk"
                       ▼
              browser (admin / publik)
```

| Komponen | Lokasi | Tugas |
|---|---|---|
| Service bot | `website/bot/` | Sesi WhatsApp, parsing perintah, tulis ticket ke PocketBase |
| Backend website | `website/backend/features/bot.js` | Baca ticket dari PocketBase, proxy kontrol sesi |
| Dashboard | `website/src/features/botPage.js` | Kontrol sesi, kelola ticket, pengaturan |
| Halaman publik | `website/src/features/botInboxPage.js` | Tampilkan data masuk (tanpa login) |

Service bot berjalan sebagai container terpisah (`digitels-bot`) agar crash
Chromium tidak menjatuhkan backend utama.

---

## 2. Perintah Bot

| Perintah | Contoh | Fungsi |
|---|---|---|
| `#complaint <isi>` | `#complaint AC kamar 203 tidak dingin` | Buat ticket komplain |
| `#maintenance <isi>` | `#maintenance Ganti filter AC lobby` | Buat ticket pekerjaan |
| `#report <isi>` | `#report Stok Unit 2 tinggal 3` | Buat catatan/laporan |
| `#status <ID>` | `#status CMP-2026-0001` | Lihat detail ticket |
| `#status <ID> <status>` | `#status CMP-2026-0001 DIBERJAKAN` | Ubah status |
| `#pic <ID> <nama>` | `#pic CMP-2026-0001 Budi Santoso` | Tentukan PIC |
| `#tutup <ID> [catatan]` | `#tutup CMP-2026-0001 Kompresor diganti` | Tutup ticket |
| `#batal <ID> [alasan]` | `#batal CMP-2026-0001 Tamu pindah kamar` | Batalkan ticket |
| `#list [status]` | `#list DIBERJAKAN` | Daftar 10 ticket terbaru |
| `#ringkasan` | `#ringkasan` | Rekap manual |
| `#bantuan` | `#bantuan` | Daftar perintah |

Alias Indonesia: `#komplain`, `#keluhan`, `#perbaikan`, `#servis`, `#laporan`,
`#daftar`, `#rekap`, `#selesai`, `#batal`, `#help`.

**Prioritas:** awali isi dengan `[tinggi]` → `TINGGI`, `[rendah]` → `RENDAH`.

**Transisi status** dijaga:

```
BARU        → DIBERJAKAN, MENUNGGU, SELESAI, DIBATALKAN
DIBERJAKAN  → MENUNGGU, SELESAI, DIBATALKAN
MENUNGGU    → DIBERJAKAN, SELESAI, DIBATALKAN
SELESAI     → (tidak bisa diubah)
DIBATALKAN  → BARU
```

Prefix perintah, mention pengirim, dan filter "hanya grup" bisa diubah dari
tab **Pengaturan** di dashboard.

---

## 3. Koleksi PocketBase

Dibuat otomatis saat service bot / backend boot.

| Koleksi | Isi |
|---|---|
| `bot_tickets` | Ticket (sumber utama pelacakan) |
| `bot_logs` | Audit setiap pesan perintah yang diproses |
| `bot_settings` | Pengaturan bot (key/value JSON) |

Kolom `bot_tickets`:

```
ticket_id | type | status | priority | content | reporter | reporter_phone
group_id  | pic  | created_at | updated_at | resolution | closed_at
updated_by | message_id
```

`type` = `COMPLAIN` / `MAINTENANCE` / `REPORT`
`status` = `BARU` / `DIBERJAKAN` / `MENUNGGU` / `SELESAI` / `DIBATALKAN`
`priority` = `RENDAH` / `NORMAL` / `TINGGI`

Format ticket ID: `CMP-2026-0001`, `MNT-2026-0001`, `RPT-2026-0001`.

---

## 4. Environment

`website/.env`:

```env
# WAJIB - auth admin PocketBase
POCKETBASE_URL=http://172.16.0.75:8090
POCKETBASE_EMAIL=...
POCKETBASE_PASSWORD=...

# Service bot (backend memanggil service ini)
BOT_SERVICE_URL=http://bot:3002
BOT_SERVICE_TOKEN=token-acak-panjang

# Service bot
BOT_PORT=3002
BOT_AUTO_START=true
WHATSAPP_SESSION_DIR=/app/data/session
PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
```

`BOT_SERVICE_TOKEN` wajib diisi di environment produksi: service bot hanya
memproses request yang membawa header `x-bot-token` yang cocok. Kosongkan
hanya untuk pengembangan lokal.

---

## 5. Menjalankan

### Docker (disarankan)

Bot berjalan sebagai bagian dari stack utama di root repository:

```bash
# dari root repository
docker compose up -d --build bot
```

Chromium sudah baked-in di image `website/bot/Dockerfile`.

### Lokal

```bash
cd website/bot
npm install
npm start
```

Butuh Chromium/Chrome di sistem:

```bash
# Debian/Ubuntu
sudo apt-get install -y chromium
# macOS
brew install --cask chromium
```

Lalu set `PUPPETEER_EXECUTABLE_PATH` sesuai lokasi binary.

---

## 6. Pairing WhatsApp

1. Buka dashboard → **Bot Engineering** → tab **Dashboard**.
2. Klik **Start**.
3. QR tampil di halaman. Di HP: WhatsApp → **Perangkat Tertaut** →
   **Tautkan Perangkat** → pindai QR.
4. Setelah status **READY**, bot aktif menerima perintah di grup engineering.

Sesi tersimpan di `WHATSAPP_SESSION_DIR`, jadi pairing cukup sekali.
Tombol **Logout** menghapus sesi lokal sehingga pairing berikutnya benar-benar baru.

---

## 7. HTTP API service bot (internal)

Semua endpoint butuh header `x-bot-token` (kecuali `/health`).

| Method | Path | Keterangan |
|---|---|---|
| GET | `/health` | Health check |
| GET | `/bot/status` | Status sesi + QR + settings |
| GET | `/bot/events` | SSE stream event bot |
| POST | `/bot/start` | Mulai / pairing sesi |
| POST | `/bot/stop` | Hentikan sesi |
| POST | `/bot/restart` | Restart sesi |
| POST | `/bot/logout` | Logout + hapus sesi lokal |
| POST | `/bot/send` | Kirim pesan (`{ chatId, text }`) |
| GET | `/bot/tickets` | Semua ticket + statistik |
| GET | `/bot/logs?limit=200` | Log audit |
| GET | `/bot/settings` | Pengaturan |
| PUT | `/bot/settings` | Simpan pengaturan |

---

## 8. API website backend

Publik (tanpa login):

| Method | Path | Keterangan |
|---|---|---|
| GET | `/api/bot/incoming` | Data masuk untuk halaman publik |

Admin / login:

| Method | Path | Keterangan |
|---|---|---|
| GET | `/api/bot/status` | Status sesi WhatsApp |
| GET | `/api/bot/tickets` | Ticket + statistik |
| PATCH | `/api/bot/tickets/:id` | Ubah status / PIC |
| DELETE | `/api/bot/tickets/:id` | Hapus ticket |
| GET | `/api/bot/logs` | Log audit |
| GET/PUT | `/api/bot/settings` | Pengaturan bot |
| POST | `/api/bot/session/:action` | `start` / `stop` / `restart` / `logout` |
| POST | `/api/bot/send` | Kirim pesan manual |

---

## 9. Testing

```bash
cd website/bot
npm test
```

21 assertion mencakup pembuatan ticket, transisi status, alias perintah,
prioritas, filter daftar, ringkasan, dan perhitungan statistik.

---

## 10. Catatan Teknis

- **Dedupe pesan** — `messageId` WhatsApp dilacak in-memory per hari agar
  pesan yang sama tidak terdata dua kali.
- **Validasi transisi** — berlaku identik untuk perintah bot maupun perubahan
  status dari dashboard.
- **Isolasi backend** — kegagalan Chromium tidak menjatuhkan backend; status sesi
  hanya jadi `UNAVAILABLE` / `FAILED` dan tampil di dashboard.
- **WAHA** — sudah dinonaktifkan dan seluruh berkasnya (WAHA-SETUP.md,
  docker-compose.waha.yml, setup-waha.sh, waha.env.example) sudah dihapus.
- **Google Sheets** — alur `eng.js` (Apps Script) sudah ditinggalkan; port
  logikanya ada di `website/bot/src/commands.js`.
