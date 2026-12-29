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
| Dashboard | `website/src/features/botPage.js` | Ringkasan fitur dan grafik; kontrol sesi ada di tab Pengaturan |
| Halaman publik | `website/src/features/botInboxPage.js` | Tampilkan data masuk (tanpa login) |

Tab **Tickets** pada dashboard mengambil maksimal 10 ticket terbaru per halaman
langsung dari PocketBase. Pencarian dan filter status/tipe juga diterapkan pada
query database, lalu tombol pagination meminta halaman berikutnya tanpa
mengunduh seluruh daftar ke browser.

Admin dapat membuat laporan Excel dari tab tersebut. Workbook memuat ringkasan
ticket dan sheet **Dokumentasi Foto** dengan gambar foto awal, progress, dan
penyelesaian yang tertanam di file.

Admin dapat memeriksa dan memulihkan riwayat melalui **Bot Engineering →
Riwayat Ticket**. Buat backup PocketBase terlebih dahulu, hubungkan WhatsApp,
pilih tiga grup sumber serta grup laporan `#done`, lalu pilih rentang tanggal
WITA dan mulai. Konfirmasikan backup pada panel yang muncul di halaman; status
pengiriman dan kesalahan validasi ditampilkan sebelum proses dimulai. Nomor
hanya dipulihkan bila balasan akun bot yang memuat satu ID
benar-benar mengutip pesan pembuatan. Status selesai dicocokkan berdasarkan ID.
Tanggal tersebut membatasi pesan pembuatan; laporan `#done` diperiksa sejak
awal rentang sampai sebelum proses dimulai.
Konflik, kutipan yang tidak tersedia, lampiran gagal, dan perubahan yang lebih
baru tidak ditimpa; periksa laporan hasil.

Pemeriksaan memuat paling banyak 5.000 pesan terbaru per grup. Bila riwayat tidak
mencapai awal rentang, proses berhenti tanpa memulihkan ticket. WhatsApp tetap
tidak menjamin semua pesan tersedia meskipun batas awal telah tercapai. Foto pada
perintah dan foto susulan yang memiliki balasan bot yang mengutip foto dicoba
dipulihkan; lampiran lain perlu pemeriksaan manual.

Selama pemeriksaan, pesan bot ditahan sementara dalam memori, jadwal ticket dan
perubahan ticket dari website dijeda. Jangan mengubah ticket langsung melalui
PocketBase atau menjalankan instance bot/backend lain selama proses ini.
Jangan restart bot: antrean dan laporan hanya berada di memori dan dapat hilang.
Jika bot terputus atau proses gagal setelah sebagian ticket tersimpan, periksa
hasil dan ulangi setelah kondisi normal. Demi keamanan, perubahan ticket dari
website juga ditolak bila status pemulihan dari service bot tidak tersedia.

Service bot berjalan sebagai container terpisah (`digitels-bot`) agar crash
Chromium tidak menjatuhkan backend utama.

Admin mengatur grup yang dapat diproses bot melalui tab **Bot Engineering → Grup**.
Pesan masuk, balasan, pengiriman manual, dan pengingat hanya diproses untuk grup
yang diizinkan. Chat pribadi mengikuti pengaturan **Hanya proses pesan dari grup**,
kecuali perintah `#ticket` untuk tamu.

Pengingat checklist dikirim ke grup yang dipilih pada **Bot Engineering → Grup →
Grup Pengingat Checklist**. Izinkan grup terlebih dahulu, lalu pilih satu atau
beberapa grup dan simpan. Kosongkan pilihan dan simpan untuk menghentikan
pengiriman checklist; pengaturan ini tidak mengubah tujuan ringkasan harian.
Sebelum pilihan disimpan, perilaku lama tetap berlaku: grup ringkasan, atau grup
terakhir yang diizinkan. Grup yang kemudian dicabut izinnya tidak lagi menerima
pengingat. Pengingat dikirim pada awal shift dan diulangi setelah empat jam hanya
untuk formulir yang belum diisi. Jika satu grup gagal menerima pesan, bot mencoba
ulang grup tersebut tanpa mengirim ulang ke grup yang sudah berhasil.

---

## 2. Perintah Bot

Perintah bisa diawali `#` maupun `/`. Saat pengaturan **Hanya proses pesan dari grup**
aktif, tamu tetap dapat membuat komplain lewat chat pribadi; perintah pengelolaan
ticket tetap dibatasi ke grup.

| Perintah | Contoh | Fungsi |
|---|---|---|
| `#ticket <isi>` (`#tiket`) | `#ticket AC kamar 203 tidak dingin` | Buat ticket untuk komplain tamu |
| `#maintenance <isi>` | `#maintenance Ganti filter AC lobby` | Buat ticket pekerjaan |
| `#report <isi>` | `#report Stok Unit 2 tinggal 3` | Buat catatan/laporan |
| `#status <ID>` | `#status tkt1220261` | Lihat detail ticket |
| `#status <ID> <status>` | `#status tkt1220261 DIKERJAKAN` | Ubah status |
| `#update <ID> <catatan>` | `#update tkt1220261 AC sudah dicek, menunggu sparepart` | Tambahkan catatan progress dan dokumentasi foto tanpa mengubah isi awal |
| `#pic <ID> <nama>` | `#pic tkt1220261 Budi Santoso` | Tentukan PIC |
| `#done <ID> [catatan] [foto]` (`#selesai`) | `#done tkt1220261 Kompresor diganti` dengan foto terlampir | Selesaikan ticket dan simpan dokumentasi penyelesaian |
| `#batal <ID> [alasan]` | `#batal tkt1220261 Tamu pindah kamar` | Batalkan ticket |
| `#list [status]` | `#list DIKERJAKAN` | Semua ticket terbuka, atau filter per status |
| `#ringkasan` | `#ringkasan` | Rekap manual |
| `#<ruangan> <nominal> <keperluan>` | `#Kamar 203 20k isi token AC` | Catat pembelian token listrik |
| `#help` (`#bantuan`) | `#help` | Daftar perintah |

Pembelian token hanya dicatat dari kontak admin yang dipilih pada dashboard
**Bot Engineering → Token → Kontak Admin Engineering**, dan hanya dalam grup
yang diizinkan. Muat kontak WhatsApp, pilih satu atau beberapa admin, lalu simpan.
Jika belum ada kontak dipilih, tidak ada pembelian token yang dicatat. Pesan
pribadi dan pesan dari kontak lain tidak dicatat.
Pemilihan berdasarkan nomor kontak, bukan nama profil WhatsApp; pilih kontak
**Admin Engineers** secara eksplisit bila nomor tersebut perlu diberi akses.
Pengirim yang tidak terpilih tidak menerima respons untuk perintah token.
Nama ruangan wajib cocok dengan nama lengkap atau Room Short di Database Room,
atau nama room di Electricity, tanpa membedakan huruf besar/kecil. Transaksi
disimpan dengan nama lengkap Database Room bila tersedia. Jika satu nama cocok
dengan beberapa nama lengkap yang berbeda, bot menolak transaksi sampai nama
tersebut dibuat unik. Nominal harus tepat setelah nama room dan diikuti
keperluan; hashtag lain tidak dicatat.

Pada tab Token, pilih grup sumber pendataan dan grup Save yang berbeda dan sudah
diizinkan di Grup Bot. Setiap pesan dan media dari kontak admin token di grup
sumber diteruskan ke grup Save, termasuk pesan berformat salah. Semua anggota
grup Save dapat melihatnya. Kegagalan penerusan diberitahukan ke grup sumber.
Kosongkan kedua pilihan untuk menonaktifkan penerusan; pendataan kemudian tetap
berlaku di semua grup bot yang diizinkan.

Jika pesan tidak diproses, pastikan bot aktif dan terhubung, pengirim bukan akun
WhatsApp bot sendiri, nomornya dipilih sebagai admin token, dan kedua grup masih
diizinkan. Grup sumber harus sesuai pilihan pada tab Token. Untuk pengirim dengan
ID LID, bot harus dapat memperoleh nomor yang terverifikasi dari WhatsApp; jika
tidak, pesan tidak diteruskan maupun dicatat. Periksa log layanan bot untuk
peringatan identitas atau format, lalu cocokkan nama room dengan Database Room
atau Electricity. Peringatan format tidak memuat isi pesan.
Jika modul penerusan WhatsApp belum dimuat, bot mencoba memuatnya sebelum
meneruskan pesan. Kegagalan tetap dilaporkan; periksa log jika masalah berlanjut.

Nominal token mendukung `k`, `rb`, `ribu` (ribuan), serta `jt`, `juta`, `mil`,
`million` (jutaan), juga angka rupiah biasa. Contoh: `#Lobby 1 jt perawatan`
dan `#Kamar 204 25000 isi token listrik`. Bot membalas setelah transaksi
tersimpan; transaksi yang sama tidak digandakan berdasarkan ID pesan WhatsApp.
Lampirkan foto bukti dengan caption perintah token agar tersimpan dan tampil pada
daftar transaksi di dashboard.
Ekspor Excel dari dashboard dan rekap saldo yang dikirim melalui WhatsApp
menyertakan foto bukti yang tertanam. Bila foto tersimpan gagal dimuat, laporan
tidak dibuat agar tidak menghasilkan laporan tanpa bukti secara diam-diam.
Unduh PDF membuat laporan gabungan transaksi yang sesuai pencarian aktif beserta
foto bukti yang tersedia; kegagalan memuat foto juga membatalkan ekspor PDF.

Admin juga dapat membuka **Bot Engineering → Tickets**, lalu memperbarui status
dan PIC serta menambahkan keterangan progress/penyelesaian dan foto atau video.
Lampiran yang ditambahkan masuk ke riwayat progress atau penyelesaian ticket.
Maksimal 20 lampiran per ticket, foto maksimal 8 MB, total lampiran 64 MB dan satu
video per penyimpanan. Video MP4, MOV, 3GP, WebM, dan MKV dikompres oleh layanan
bot menggunakan FFmpeg bawaan. Layanan bot harus berjalan; bila koneksi terputus
saat menyimpan, periksa riwayat sebelum mengulangi agar dokumentasi tidak ganda.

Saldo awal token diatur dari **Bot Engineering → Token**. Pengeluaran dari transaksi
yang tercatat otomatis mengurangi saldo; form top up tersedia setelah saldo awal
diatur dan dashboard memberi peringatan jika saldo di bawah Rp2.000.000.

Admin website dapat memilih **Pembelian Token → Tambah Manual** atau **Edit**
untuk memasukkan ruangan, waktu WITA, nominal, biaya admin, dan keperluan.
Foto JPEG/PNG/WebP/GIF maksimal 8 MB bersifat opsional; saat edit, foto lama
tetap tersimpan jika tidak memilih pengganti. Pengirim, grup, dan ID pesan
WhatsApp pada transaksi yang diedit tetap dipertahankan.
Transaksi manual mengurangi saldo jika saldo awal telah diatur. Perubahan nominal
atau biaya admin menyesuaikan saldo sebesar selisih, termasuk untuk transaksi
sebelum top up; perubahan waktu saja tidak mengubah saldo. Ringkasan nominal
tidak termasuk biaya admin. Saldo lama dipertahankan saat fitur pertama kali
digunakan sebelum koreksi diterapkan. Jalankan satu instance backend agar
perubahan transaksi dan top up dari website tidak saling menimpa. Jika transaksi
diubah admin lain selama form terbuka, penyimpanan ditolak dan data harus dimuat ulang.

Alias Indonesia: `#tiket`, `#perbaikan`, `#servis`, `#laporan`,
`#daftar`, `#rekap`, `#selesai`, `#perbarui`, `#batal`, `#bantuan`.

Setelah ticket tersimpan, bot membalas pesan `#ticket`/`#tiket` dengan ID
ticket, misalnya `tkt1220261`.
Pesan pembuatan ticket yang teksnya persis sama, dari pengirim dan chat yang sama
dalam lima menit, tidak membuat ticket baru; bot membalas dengan ID ticket
sebelumnya. Lampiran pada pesan duplikat tidak ditambahkan; gunakan `#update`
untuk menambahkannya. ID pesan WhatsApp yang sama juga dikenali setelah bot
dimulai ulang. Pemeriksaan isi berlaku untuk ticket yang dibuat setelah fitur
ini dipasang dan dijalankan pada satu instance bot.
Teks pesan asli dan identitas pengirim disimpan pada koleksi `bot_tickets` untuk
pemeriksaan ini; akses ke PocketBase harus dibatasi sesuai kebutuhan privasi.
Untuk mengubah progress atau menyelesaikan ticket, balas pesan bot tersebut
dengan `#update Filter sudah dibersihkan` atau `#done Kompresor diganti`;
ID akan diambil dari pesan yang dibalas. Cara lama dengan menulis ID langsung
tetap didukung. Fitur reply juga berlaku untuk `#status`, `#pic`, dan `#batal`.
Jika pesan yang dibalas bukan balasan bot atau memuat lebih dari satu ID ticket,
tulis ID secara eksplisit agar tidak salah memperbarui ticket.

Untuk menyertakan dokumentasi, kirim foto sebagai gambar dengan caption perintah
dan isi ticket, misalnya `#ticket AC kamar 203 tidak dingin`. Foto tanpa caption
yang dikirim dari pengirim dan chat yang sama akan dilampirkan ke ticket terbaru
jika dikirim dalam 10 menit. Beberapa foto yang dikirim sekaligus dalam satu
album diproses berurutan agar tidak ada lampiran yang terlewat. Maksimal 20 foto
per ticket; format JPEG, PNG, WebP, dan GIF dengan ukuran maksimum 8 MB per foto.
Foto disimpan pada field file
`photos` di koleksi PocketBase `bot_tickets` dan ditampilkan sebagai galeri pada
dashboard serta halaman Data Masuk. Foto tanpa caption dari teknisi dan chat yang
sama dalam 10 menit akan dilampirkan ke ticket terbaru atau laporan progress
terbaru yang cocok.

Untuk melaporkan progress beserta foto, kirim gambar dengan caption seperti
`#update tkt1220261 Filter AC dibersihkan, perlu pemantauan`. Foto lain dalam
album yang sama atau foto susulan dari teknisi dan chat yang sama dalam 10 menit
akan ditautkan ke laporan progress tersebut. Riwayat progress dan foto-fotonya
ditampilkan terpisah dari foto keluhan awal pada detail ticket dashboard.

Untuk menyelesaikan ticket beserta dokumentasi, kirim foto dengan caption
`#done tkt1220261 Kompresor sudah diganti`. Foto akan tampil sebagai dokumentasi
penyelesaian di detail ticket dan halaman Data Masuk. Gunakan `#done` (atau
alias `#selesai`); `#tutup` tidak lagi menjadi perintah.

**Prioritas:** awali isi dengan `[tinggi]` → `TINGGI`, `[rendah]` → `RENDAH`.

**Transisi status** dijaga:

```
BARU        → DIKERJAKAN, MENUNGGU, SELESAI, DIBATALKAN
DIKERJAKAN  → MENUNGGU, SELESAI, DIBATALKAN
MENUNGGU    → DIKERJAKAN, SELESAI, DIBATALKAN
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
| `bot_schedules` | Definisi jadwal maintenance berulang |
| `bot_schedule_runs` | Idempotensi, status pengingat, dan riwayat pembuatan ticket |
| `bot_token_purchases` | Pembelian token, nominal rupiah, keperluan, foto bukti, pengirim, dan grup |
| `bot_token_balance` | Saldo awal/top up terakhir dan total pengeluaran yang sudah diperhitungkan |

Kolom `bot_tickets`:

```
ticket_id | type | status | priority | content | reporter | reporter_phone
group_id  | group_name | pic | created_at | updated_at | resolution | updates
closed_at | updated_by | message_id | photo | photos | progress_updates
schedule_run_id
```

`schedule_run_id` menghubungkan ticket otomatis ke satu eksekusi jadwal agar
restart service tidak membuat ticket duplikat.

`reporter` menyimpan nama profil WhatsApp pelapor, sedangkan `reporter_phone`
tetap menyimpan nomor untuk keperluan kontak. `group_name` menyimpan nama grup
asli; `group_id` tetap dipakai sebagai ID teknis dan tidak ditampilkan sebagai
nama pada detail ticket. Saat WhatsApp tersambung, bot juga mencoba melengkapi
nama untuk ticket lama yang masih menyimpan nomor/JID.

`type` = `COMPLAIN` / `MAINTENANCE` / `REPORT`
`status` = `BARU` / `DIKERJAKAN` / `MENUNGGU` / `SELESAI` / `DIBATALKAN`
`priority` = `RENDAH` / `NORMAL` / `TINGGI`
`photos` menyimpan semua foto ticket; `progress_updates` menyimpan jenis laporan,
catatan, teknisi, waktu, dan nama file foto progress/penyelesaian.

Format ticket ID: `tkt` + bulan dua digit + tahun + nomor urut bulanan.
Contoh: `tkt1220261` = ticket pertama pada Desember 2026. Urutan kembali ke 1
pada bulan baru dan berlaku untuk semua tipe ticket.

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

# Opsional - IP speaker Google Nest dengan reservasi DHCP.
# Bisa dipilih langsung dari Bot Engineering > Pengaturan > Google Nest.
GOOGLE_NEST_IP=
```

`BOT_SERVICE_TOKEN` wajib diisi di environment produksi: service bot hanya
memproses request yang membawa header `x-bot-token` yang cocok. Kosongkan
hanya untuk pengembangan lokal.

Bot membacakan ID, jenis, dan ringkasan isi setelah ticket baru tersimpan,
termasuk ticket yang dibuat dari jadwal. Update ticket tidak memicu pengumuman
ulang. Teks pengumuman dibatasi 200 karakter. Library menggunakan layanan
Google Translate TTS dan memerlukan akses internet.

Tab Pengaturan menyediakan scanner perangkat Google Cast melalui helper
`nest-discovery`. Helper menggunakan network host untuk menerima mDNS multicast;
service bot utama tetap berada di Docker bridge. Permintaan dan hasil scan
dibagikan lewat named volume `engineeringtus-nest-discovery-data`, jadi helper
tidak membuka port TCP dan tidak memerlukan token service bot. Pilih perangkat
Google Nest yang benar dari hasil scan untuk menyimpan IP ke pengaturan bot.
Perubahan berlaku langsung dan tersimpan di PocketBase. `GOOGLE_NEST_IP` di
`.env` tetap menjadi fallback bila belum ada IP yang dipilih dari dashboard.
Jika Nest tidak muncul karena mDNS multicast diblokir oleh jaringan, admin juga
dapat memasukkan IPv4 speaker secara manual dari halaman yang sama.

Docker host harus berada di LAN yang sama dengan Nest dan mendukung host
networking container. Pada Docker Desktop, aktifkan dukungan host networking.
Jika scan kosong, pastikan multicast mDNS tidak diblokir oleh VLAN, firewall,
atau access point isolation.

Saat menjalankan `npm run dev` atau `npm run dev:bot` langsung di Windows,
service bot melakukan discovery mDNS dari host dan tidak memakai named volume.
Jika Windows Firewall meminta izin untuk Node.js, izinkan akses pada jaringan
Private yang sama dengan Google Nest.

Semua pesan keluar diproses satu per satu dengan jeda acak 3–10 detik,
termasuk balasan pertama. Rentang ini ditetapkan oleh service bot.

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

1. Buka dashboard → **Bot Engineering** → tab **Pengaturan**.
2. Pada bagian **Session WhatsApp**, klik **Hubungkan / QR**.
3. QR tampil di halaman. Di HP: WhatsApp → **Perangkat Tertaut** →
   **Tautkan Perangkat** → pindai QR.
4. Setelah status **READY**, bot aktif menerima perintah di grup engineering.

Sesi tersimpan di `WHATSAPP_SESSION_DIR`, jadi pairing cukup sekali.
Tombol **Logout** menghapus sesi lokal sehingga pairing berikutnya benar-benar baru.
Jika koneksi berhenti di **Autentikasi berhasil** lebih dari dua menit, status ini
berarti QR diterima tetapi WhatsApp Web belum selesai inisialisasi. Penyebabnya
bisa berupa jaringan/Chromium atau profil sesi lokal yang usang; riwayat
sebelumnya pernah menunjukkan lock Chromium lama, tetapi hal itu belum
membuktikan penyebab setiap stuck. Admin dapat memakai **Hapus sesi lama & QR
baru** untuk menghapus profil sesi lokal dan memulai pairing ulang. Tiket tidak
dihapus; QR baru perlu dipindai dari HP. Jika Chromium masih memakai profil itu,
aksi akan gagal dengan pesan yang menjelaskan bahwa sesi tidak dihapus.

## 7. Jadwal Maintenance

Admin dapat membuat jadwal dari **Bot Engineering → Jadwal**. Pilih grup WhatsApp
yang sudah diizinkan, waktu mulai WITA, dan frekuensi harian, mingguan, bulanan,
3 bulanan, 6 bulanan, atau tahunan. Frekuensi harian dan mingguan mengikuti hari
yang dicentang; frekuensi bulanan hingga tahunan mengikuti tanggal dalam bulan.
Pengingat dikirim satu jam sebelum waktu mulai, lalu
ticket `MAINTENANCE` berstatus `BARU` otomatis dibuat saat jadwal berlangsung.
Jadwal berulang terus sampai dijeda atau dihapus. Jika tanggal bulanan tidak
ada, pelaksanaan memakai hari terakhir bulan; semua jadwal menggunakan
`Asia/Makassar`. Laporan Excel berisi jadwal dan maksimal 500 riwayat eksekusi.

---

## 8. HTTP API service bot (internal)

Semua endpoint butuh header `x-bot-token` (kecuali `/health`).

| Method | Path | Keterangan |
|---|---|---|
| GET | `/health` | Health check |
| GET | `/bot/status` | Status sesi + QR + settings |
| GET | `/bot/events` | SSE stream event bot |
| GET | `/bot/groups` | Daftar grup WhatsApp dari sesi aktif |
| POST | `/bot/start` | Mulai / pairing sesi |
| POST | `/bot/stop` | Hentikan sesi |
| POST | `/bot/restart` | Restart sesi |
| POST | `/bot/logout` | Logout + hapus sesi lokal |
| POST | `/bot/reset` | Hapus profil sesi lokal lalu mulai pairing baru |
| POST | `/bot/send` | Kirim pesan (`{ chatId, text }`) |
| GET | `/bot/tickets` | Semua ticket + statistik |
| GET | `/bot/logs?limit=200` | Log audit |
| GET | `/bot/settings` | Pengaturan |
| PUT | `/bot/settings` | Simpan pengaturan |

---

## 9. API website backend

Publik (tanpa login):

| Method | Path | Keterangan |
|---|---|---|
| GET | `/api/bot/incoming` | Data masuk untuk halaman publik |

Admin / login:

| Method | Path | Keterangan |
|---|---|---|
| GET | `/api/bot/status` | Status sesi WhatsApp |
| GET | `/api/bot/tickets` | Ticket + statistik |
| GET | `/api/bot/token-purchases` | Riwayat pembelian token berpaginasi dan ringkasan biaya |
| POST | `/api/bot/token-purchases` | Tambah transaksi token manual |
| PUT | `/api/bot/token-purchases?id=ID` | Edit transaksi token dan opsional ganti foto |
| GET | `/api/bot/token-purchases/export` | Seluruh transaksi token untuk laporan Excel |
| PUT | `/api/bot/token-balance` | Atur saldo awal token |
| POST | `/api/bot/token-balance/topup` | Tambah saldo token |
| PATCH | `/api/bot/tickets/:id` | Ubah status / PIC |
| DELETE | `/api/bot/tickets/:id` | Hapus ticket |
| GET | `/api/bot/logs` | Log audit |
| GET/PUT | `/api/bot/groups` | Daftar grup dan simpan allowlist grup |
| GET | `/api/bot/schedule-groups` | Grup WhatsApp untuk formulir jadwal |
| GET/POST | `/api/bot/schedules` | Daftar jadwal / buat jadwal berulang |
| PATCH/DELETE | `/api/bot/schedules/:id` | Jeda, lanjutkan, atau hapus jadwal |
| GET | `/api/bot/schedules/export` | Jadwal dan riwayat untuk laporan Excel |
| GET/PUT | `/api/bot/settings` | Pengaturan bot |
| POST | `/api/bot/session/:action` | `start` / `stop` / `restart` / `logout` |
| POST | `/api/bot/send` | Kirim pesan manual |

---

## 10. Testing

```bash
cd website/bot
npm test
```

Test mencakup pembuatan ticket, transisi status, alias perintah, prioritas,
filter daftar, ringkasan, stabilitas koneksi, dan antrean pesan keluar.

---

## 11. Catatan Teknis

- **Dedupe pesan** — `messageId` WhatsApp dilacak in-memory per hari agar
  pesan yang sama tidak terdata dua kali.
- **Validasi transisi** — berlaku identik untuk perintah bot maupun perubahan
  status dari dashboard.
- **Isolasi backend** — kegagalan Chromium tidak menjatuhkan backend; status sesi
  hanya jadi `UNAVAILABLE` / `FAILED` dan tampil di dashboard.
- **Koneksi WhatsApp** — koneksi mencoba ulang setelah gangguan sementara dengan
  backoff eksponensial hingga 5 menit. `Stop` dan `Logout` membatalkan retry;
  kegagalan autentikasi dan penolakan kebijakan WhatsApp tidak di-retry otomatis.
- **Lock Chromium** — lock profil hanya dibersihkan jika tidak ada proses/socket
  aktif yang memakainya; data autentikasi sesi tidak dihapus.
- **Pengiriman pesan** — antrean serial mengatur jeda minimum antar pesan untuk
  menghindari burst, tetapi tidak menjamin akun bebas dari pembatasan WhatsApp.
  Untuk integrasi bisnis produksi, gunakan WhatsApp Business Platform resmi dan
  patuhi kebijakan pesan.
- **WAHA** — sudah dinonaktifkan dan seluruh berkasnya (WAHA-SETUP.md,
  docker-compose.waha.yml, setup-waha.sh, waha.env.example) sudah dihapus.
- **Google Sheets** — alur `eng.js` (Apps Script) sudah ditinggalkan; port
  logikanya ada di `website/bot/src/commands.js`.
