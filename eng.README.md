# Bot Engineering — WAHA + Google Sheets

> **⚠️ LEGACY — tidak lagi dipakai.** Alur WAHA + Google Apps Script sudah
> dinonaktifkan per November 2026. Implementasi aktif memakai
> `whatsapp-web.js` dan tersimpan di website:
>
> - Service bot: `website/bot/` (dokumentasi: `website/bot/README.md`)
> - Logika perintah: `website/bot/src/commands.js` (port dari `eng.js`)
> - Dashboard: `website/src/features/botPage.js`
> - Halaman publik: `website/src/features/botInboxPage.js`
>
> Berkas di bawah ini disimpan sebagai referensi historis. Folder deployment
> WAHA dan seluruh Berkas deployment-nya (WAHA-SETUP.md, docker-compose.waha.yml,
> setup-waha.sh, waha.env.example) sudah **dihapus** dari repository.

Jembatan WhatsApp (WAHA WebJS) ↔ Google Spreadsheet untuk team's engineering:
mencatat komplain tamu, mendata setiap pekerjaan, dan memudahkan pelacakan.

---

## 1. Struktur Spreadsheet

Spreadsheet: **AC Cleaning** (`1qhcQ5MB1xNWZaa4h0cTE_MjSN-VBotzRvf1JeTW-6hQ`)

| Sheet | Isi |
|---|---|
| `WAHA_LOG` | Audit mentah setiap pesan yang masuk (kolom lama dipertahankan, kolom baru ditambahkan di kanan) |
| `TICKETS` | Rekap setiap pekerjaan/komplain — sumber utama pelacakan |
| `DASHBOARD` | Ringkasan otomatis: per status, per tipe, per bulan, beban per PIC, 10 ticket terbaru |

Kolom `TICKETS`:

```
Ticket ID | Type | Status | Priority | Content | Reporter | Reporter Phone |
Group | PIC | Created At | Updated At | Resolution | Closed At | Updated By
```

`Type` = `COMPLAIN` / `MAINTENANCE` / `REPORT`
`Status` = `BARU` / `DIBERJAKAN` / `MENUNGGU` / `SELESAI` / `DIBATALKAN`
`Priority` = `RENDAH` / `NORMAL` / `TINGGI`

Format Ticket ID: `CMP-2026-0001`, `MNT-2026-0001`, `RPT-2026-0001`
(pertahun, nomor urut per tipe, tidak pernah bentrok).

---

## 2. Perintah Bot

| Perintah | Contoh | Fungsi |
|---|---|---|
| `#complaint <isi>` | `#complaint AC kamar 203 tidak dingin` | Buat ticket komplain |
| `#maintenance <isi>` | `#maintenance Ganti filter AC lobby` | Buat ticket pekerjaan |
| `#report <isi>` | `#report Stok.nl Unit 2 tinggal 3` | Buat catatan/laporan |
| `#status <ID>` | `#status CMP-2026-0001` | Lihat detail ticket |
| `#status <ID> <status>` | `#status CMP-2026-0001 DIBERJAKAN` | Ubah status |
| `#pic <ID> <nama>` | `#pic CMP-2026-0001 Budi Santoso` | Tentukan PIC |
| `#tutup <ID> [catatan]` | `#tutup CMP-2026-0001 Kompresor diganti` | Tutup ticket (SELESAI) |
| `#batal <ID> [alasan]` | `#batal CMP-2026-0001 Tamu pindah kamar` | Batalkan ticket |
| `#list [status]` | `#list DIBERJAKAN` | Daftar 10 ticket terbaru |
| `#ringkasan` | `#ringkasan` | Rekap manual |
| `#bantuan` | `#bantuan` | Daftar perintah |

Alias Indonesia: `#komplain`, `#keluhan`, `#perbaikan`, `#servis`, `#laporan`,
`#daftar`, `#rekap`, `#selesai`, `#batal`, `#help`.

**Prioritas:** awali isi dengan `[tinggi]` → prioritas `TINGGI`
(contoh: `#complaint [tinggi] Air panas tidak keluar`).

**Transisi status** dijaga agar data tetap konsisten:

```
BARU        → DIBERJAKAN, MENUNGGU, SELESAI, DIBATALKAN
DIBERJAKAN  → MENUNGGU, SELESAI, DIBATALKAN
MENUNGGU    → DIBERJAKAN, SELESAI, DIBATALKAN
SELESAI     → (tidak bisa diubah)
DIBATALKAN  → BARU
```

Setiap perintah dibalas otomatis ke grup dengan mention pengirim, jadi grup
selalu tahu ticket sudah tercatat dan bisa dilacak.

---

## 3. Setup Apps Script

### a. Script Properties (WAHA - Google Apps Script > Project Settings > Script Properties)

| Key | Nilai |
|---|---|
| `SPREADSHEET_ID` | `1qhcQ5MB1xNWZaa4h0cTE_MjSN-VBotzRvf1JeTW-6hQ` |
| `WEBHOOK_TOKEN` | token acak kuat, mis. hasil `Utilities.getUuid()` + random |
| `WAHA_BASE_URL` | `https://waha.example.com` (**tanpa** `/api/sendText`) |
| `WAHA_API_KEY` | API key WAHA (header `X-Api-Key`; kosongkan jika tanpa autentikasi) |
| `WAHA_AUTH_HEADER` | `X-Api-Key` (default) |
| `REPORT_GROUP_ID` | chatId grup engineering (`...@g.us`) — opsional |

> Token **tidak** ditulis di dalam `eng.js` demi keamanan. Nilai rahasia
> dibaca dari Script Properties saat runtime.

### b. Jalankan fungsi setup (sekali)

Urutan di editor Apps Script:

1. `setupProperties()` — simpan konfigurasi dari CONFIG ke Script Properties
2. `initializeSpreadsheet()` — buat sheet `TICKETS` & `DASHBOARD`, lengkapi
   kolom `WAHA_LOG` lama, set timezone
3. `setupTriggers()` — trigger ringkasan harian
4. `diagnoseSpreadsheet()` — pastikan semua hijau

### c. Deploy

`Deploy` → `New deployment` → tipe `Web app`
→ `Execute as: Me` → `Who has access: Anyone`

### d. Webhook WAHA

- URL: `https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec?token=<WEBHOOK_TOKEN>`
- Event: `message`
- Payload: `all`

### e. Setup WAHA (server)

Panduan lengkap: `deployment/engineeringtus/WAHA-SETUP.md`

Ringkas:

```bash
cd deployment/engineeringtus
cp waha.env.example waha.env && chmod 600 waha.env   # isi secret
sudo docker compose -f docker-compose.waha.yml up -d
```

Lalu di `waha.env`:

```env
WAHA_API_KEY=<secret>
WAHA_BASE_URL=https://waha.domain-anda.com
WHATSAPP_HOOK_URL=https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec?token=<WEBHOOK_TOKEN>
WHATSAPP_HOOK_EVENTS=message,group.join,group.leave
```

WAHA/Core gratis penuh (WAHA Plus sudah digabung ke core).

> **Catatan endpoint:** WAHA memakai header `X-Api-Key` (bukan
> `Authorization: Bearer`). `WAHA_BASE_URL` diisi **tanpa** `/api/sendText`
> karena path-nya ditambahkan otomatis oleh kode ini.

---

## 4. Ringkasan Harian Otomatis

Trigger harian mengirim rekap ke grup engineering (jam `CONFIG.DAILY_SUMMARY_HOUR`
= 18:00 Asia/Makassar, dapat diubah).

Isi ringkasan: total ticket, hitungan per status, per tipe, jumlah open,
dan daftar ticket yang dibuat hari ini.

Grup tujuan: `REPORT_GROUP_ID`, atau otomatis ke grup terakhir yang mengirim
perintah bila `REPORT_GROUP_ID` kosong.

> Rebuild sheet `DASHBOARD` di-throttle 2 menit antar perubahan (agar tidak
> melewati timeout webhook). Ringkasan harian tetap rebuild penuh.

---

## 5. Testing

`eng.js` punya test suite lokal (tanpa.apps Script):

```bash
node .eng.spec.js
```

Mock runtime Apps Script (Spreadsheet, ScriptProperties, WAHA API) dibuat
sebagai bagian dari test file. 60+ assertion mencakup pembuatan ticket,
transisi status, alias perintah, dedupe pesan, penulisan log, dan dashboard.

Test manual di editor Apps Script: `testWebhook()` (simulasi `#complaint`).

---

## 6. Perawatan

| Fungsi | Kapan |
|---|---|
| `cleanupDuplicateKeys()` | Mingguan — hapus penanda duplikat yang > 30 hari |
| `diagnoseSpreadsheet()` | Saat ada masalah |
| `sendDailySummary()` | Manual, mis. ingin kirim rekap saat itu juga |

Untuk pesan yang sama, pesan kedua otomatis diabaikan (proteksi
duplikat berbasis `messageId` WAHA).

---

## 7. Catatan Teknis

- **Proteksi duplikat** — hash SHA-256 dari `messageId` WAHA disimpan di Script
  Properties. Mencegah satu pesan terdata dua kali (retry webhook).
- **Lock** — `LockService.getScriptLock()` melindungi penulisan sheet, jadi
  `#complaint` dari dua orang bersamaan tetap aman.
- **Kompatibilitas** — sheet `WAHA_LOG` lama (nama dengan spasi `"WAHA_LOG "`)
  tetap dipakai. Kolom baru (`Detail`, `Ticket ID`, `Status`, `PIC`) hanya
  ditambahkan di kanan, data lama tidak dirusak.
- **Timezone** — semua timestamp memakai `Asia/Makassar`, spreadsheet
  ikut diset ke timezone yang sama.
