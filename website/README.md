# engineeringTus Website

Frontend Vite dan backend Node untuk portal engineeringTus berbasis template Stitch.

## Stack

- Vite frontend
- Node.js backend API
- JWT admin session
- MQTT.js di backend untuk broker WebSocket
- Tailwind CSS CDN + Material Symbols
- Visual mengikuti template `admin_dashboard_light`, `admin_login_light`, `engineering_tus_home_light`, `room_settings_light`, dan `aureate_engineering_light`

## Fitur Aktif

- Landing, login, dashboard, database room, provisioning, room settings, OTA update, dan logs
- Login admin dengan token JWT
- Kelola akun admin dan user biasa dari dashboard admin
- Kontrol lamp virtual dan group melalui backend
- Di Smart Home, filter **Semua / ON / OFF** menyaring tampilan status lampu tanpa mengirim perintah; jumlah dan hasil filter mengikuti pembaruan status dari backend.
- Backend mengelola MQTT, ACK command, heartbeat, dan provisioning gateway
- Provisioning multi-room: room memakai pola topic `engineeringtus/{site}/{floor}/{room}` dan gateway bisa di-assign ke room dari dashboard
- Database Room sebagai pusat create, delete, status AES, identity, dan status online/offline semua room dari heartbeat MQTT
- Database Room memuat ulang data saat halaman dibuka. Pencarian mendukung edit dan navigasi halaman; jika pemuatan gagal, pesan kesalahan ditampilkan dan data terakhir tetap terlihat.
- Generate AES, simpan AES ke database room, lalu teknisi input manual lewat Serial Monitor
- Setup room awal melalui `TUS/cmd/gateway/room`
- Backend subscribe ke `digitels/<room_slug>/state/#` dan `event/#`
- Provisioning berisi mapping awal lamp ke role/node/pin/group dan pairing saklar kinetik
- OTA Update mengirim manifest firmware ke `cmd/ota/start` pada room target
- Load/save konfigurasi room ke backend
- **Bot Engineering** — dashboard ringkasan operasional dan grafik ticket, token, jadwal, serta grup; kontrol sesi WhatsApp tersedia di tab Pengaturan
- **Data Masuk** — halaman publik di landing page yang menampilkan ticket masuk dari WhatsApp

## Bot Engineering (whatsapp-web.js)

Service bot terpisah ada di `website/bot/` dan menggantikan WAHA + Google Apps Script.

```bash
npm run dev            # backend + bot + frontend
npm run dev:bot        # hanya service bot (port 3002)
cd bot && npm test     # tes perintah, PocketBase, WhatsApp, dan jadwal
```

Ringkasan:

- Pendaftaran user memakai username unik dan verifikasi email PocketBase; persetujuan admin tidak diperlukan. Akun aktif lama tetap dapat login, sedangkan akun lama yang menunggu persetujuan harus login dengan email dan password untuk meminta verifikasi. Login mendukung username atau email. Admin tetap dapat menonaktifkan akun untuk mencegah login berikutnya.
- Konfigurasi SMTP PocketBase terlebih dahulu dan tetapkan `APP_PUBLIC_URL` di `.env` root ke URL HTTPS website yang dapat diakses pengguna. Jika tidak disetel, URL diturunkan dari `POCKETBASE_PUBLIC_URL` dengan menghapus akhiran `/pb`. Uji pengiriman email dan tautannya sebelum membuka pendaftaran. Memverifikasi email membuktikan akses ke alamat email, bukan bahwa pemiliknya berwenang masuk; semua domain email diterima.
- Ticket, log, pengaturan, jadwal, riwayat eksekusi, pembelian token, dan balance disimpan di PocketBase (`bot_tickets`, `bot_logs`, `bot_settings`, `bot_schedules`, `bot_schedule_runs`, `bot_token_purchases`, `bot_token_balance`).
- Dashboard admin: menu **Bot Engineering** → tab Dashboard / Tickets / Token / Grup / Jadwal / Pengaturan / Log. Kartu ringkasan pada Dashboard dapat dibuka untuk menuju fitur terkait. Tab Token menempatkan ringkasan dan transaksi sebelum pengaturan grup, kontak, dan notifikasi.
- Pada **Bot Engineering → Tickets**, buka ticket untuk mengubah status/PIC, menambahkan keterangan progress atau penyelesaian, serta foto/video. Keterangan dan lampiran bersifat opsional; perubahan tercatat pada riwayat progress. Maksimal 20 lampiran per ticket, foto maksimal 8 MB, total lampiran maksimal 64 MB dan satu video setiap penyimpanan. Video MP4, MOV, 3GP, WebM, dan MKV diproses menjadi MP4 oleh layanan bot; layanan bot harus aktif. Periksa riwayat sebelum mengulangi penyimpanan jika koneksi terputus.
- Balasan tiket baru hanya berisi ID dan mengutip pesan asal. `#list` menampilkan tiket aktif; filter yang tersedia adalah BARU, DIKERJAKAN, dan MENUNGGU. Pengumuman Google Nest membacakan isi tiket tanpa ID.
- Pesan pembuatan tiket dengan teks persis sama dari pengirim dan chat yang sama dalam lima menit menggunakan tiket sebelumnya. Lampiran pesan duplikat dapat ditambahkan dengan `#update`; lihat dokumentasi bot untuk batasannya.
- Catat pembelian token melalui WhatsApp dengan format `#<nama ruangan> <nominal> <keperluan>`, misalnya `#Kamar 203 20k isi token AC` atau `#Lobby 1 jt pemeliharaan`. Nominal mendukung `k`, `rb`, `ribu`, `jt`, `juta`, `mil`, `million`, serta angka rupiah biasa. Foto bukti dapat dikirim bersama caption perintah. Tab Token menampilkan ringkasan, transaksi berpaginasi, pencarian, dan ekspor Excel. Admin mengatur saldo awal; saldo berkurang otomatis sesuai transaksi yang tercatat dan form top up selalu tersedia. Saat saldo di bawah Rp2.000.000, dashboard menampilkan peringatan.
- Pembelian token hanya dicatat dari nomor kontak yang dipilih admin pada **Bot Engineering → Token → Kontak Admin Engineering** dan hanya di grup yang diizinkan. Pilih kontak Admin Engineers jika diperlukan; nama profil saja tidak memberikan akses. Pengirim lain tidak mendapat respons dan jika belum ada kontak dipilih, pencatatan token dinonaktifkan. Foto bukti tertanam dalam ekspor Excel dan rekap saldo WhatsApp; jika foto tidak dapat dimuat, pembuatan laporan gagal dengan pesan kesalahan.
- Nama room pada pesan token harus cocok dengan nama lengkap atau Room Short di Database Room, atau nama room di Electricity (tidak membedakan huruf besar/kecil), diikuti nominal dan keperluan. Transaksi menggunakan nama lengkap Database Room bila tersedia; nama yang cocok dengan beberapa room berbeda ditolak. Pada tab Token, pilih dua grup berbeda yang sudah diizinkan sebagai grup sumber dan grup Save. Semua pesan dan media dari kontak admin token di grup sumber diteruskan ke grup Save, termasuk yang berformat salah; anggota grup Save dapat melihat isinya. Jika kedua pilihan dikosongkan, penerusan tidak aktif dan pencatatan tetap berlaku di semua grup yang diizinkan. Kegagalan penerusan dilaporkan ke grup sumber.
- **Unduh PDF** menghasilkan satu laporan gabungan seluruh transaksi yang cocok dengan pencarian aktif, termasuk foto bukti yang tersimpan. Foto yang gagal dimuat membatalkan ekspor; transaksi tanpa foto tetap dicantumkan.
- Pada tab **Grup**, pencarian nama atau ID menyaring daftar grup yang diizinkan dan grup pengingat checklist. Pilihan tersembunyi tetap disertakan saat disimpan.
- Tujuan pengingat checklist dapat dipilih pada **Bot Engineering → Grup → Grup Pengingat Checklist**, satu atau beberapa grup yang diizinkan. Simpan pilihan kosong untuk menonaktifkan pengiriman; sebelum disetel, bot menggunakan grup ringkasan atau grup terakhir yang diizinkan. Pengingat susulan dikirim empat jam setelah awal shift hanya untuk checklist yang belum diisi.
- Tab **Jadwal** mendukung pengulangan harian, mingguan, bulanan, 3 bulanan, 6 bulanan, dan tahunan. Pengingat dikirim ke grup WhatsApp terpilih satu jam sebelumnya; ticket `MAINTENANCE` berstatus `BARU` dibuat pada waktu jadwal. Jadwal berulang tanpa batas sampai dijeda atau dihapus.
- Semua waktu jadwal menggunakan zona `Asia/Makassar`. Untuk tanggal bulanan yang tidak tersedia, pelaksanaan jatuh pada hari terakhir bulan. Laporan Excel memuat daftar jadwal dan maksimal 500 riwayat pelaksanaan terbaru.
- Halaman publik: landing page → **Data Masuk** (tanpa login), memuat 50 tiket per halaman dengan pencarian dan filter di server.
- Backend meneruskan perintah kontrol sesi (`start` / `stop` / `restart` / `logout`) ke service bot lewat `BOT_SERVICE_URL`.
- Pesan keluar dan reaksi balasan menggunakan antrean yang sama dengan jeda acak 3–10 detik per aksi, termasuk pengingat terjadwal. Jeda ini tidak menjamin akun terhindar dari pembatasan WhatsApp.
- Tab Pengaturan Bot dapat menemukan perangkat Google Cast/Nest di LAN lewat helper `nest-discovery`, lalu menyimpan IP speaker aktif di pengaturan bot. Jika multicast mDNS jaringan tidak meneruskan respons speaker, admin dapat memasukkan IP lokal secara manual.

Scanner Google Nest menggunakan helper Docker terpisah dengan `network_mode: host` agar mDNS multicast dapat mencapai LAN. Service bot utama tetap berada di bridge network; permintaan scan diteruskan lewat named volume internal tanpa membuka port host. Pastikan Docker host berada di LAN yang sama dengan Nest dan mendukung host networking. Jika mDNS diblokir oleh firewall atau access point, masukkan alamat IPv4 Nest dari Google Home atau router. Pilihan IP dari dashboard tersimpan di PocketBase; `GOOGLE_NEST_IP` tetap menjadi fallback bila belum ada pilihan dashboard.

Environment tambahan:

```bash
set BOT_SERVICE_URL=http://127.0.0.1:3002
set BOT_SERVICE_TOKEN=token-acak-panjang
```

Detail lengkap: [`website/bot/README.md`](bot/README.md).

## Development

```bash
npm install
npm run dev:backend
npm run dev:frontend
```

Frontend berjalan di `http://localhost:5173` dan proxy `/api` ke backend `http://localhost:3001`.

Saat pertama kali dijalankan tanpa user, website akan menampilkan halaman `Buat Admin Pertama`. Tidak ada akun admin bawaan di kode.

Untuk produksi, atur environment `JWT_SECRET`. Broker default dapat diatur lewat `MQTT_BROKER_URL`, misalnya `mqtt://3.238.99.3:1883` untuk broker Mosquitto server.

## PocketBase

Backend otomatis memakai PocketBase jika `POCKETBASE_URL` atau `PB_URL` diisi:

```bash
set POCKETBASE_URL=http://127.0.0.1:8090
set POCKETBASE_PUBLIC_URL=http://127.0.0.1:8090
set POCKETBASE_EMAIL=admin@example.com
set POCKETBASE_PASSWORD=password-admin
npm run dev:backend
```

PocketBase adalah sumber data aplikasi; website tidak memakai JSON lokal atau data bisnis `localStorage` sebagai fallback dan tidak mengimpor data lama secara otomatis. `localStorage` hanya menyimpan preferensi tampilan. Jika collection belum berisi record, halaman menampilkan kondisi kosong. Koneksi MQTT tetap menjadi sumber status perangkat yang sedang berjalan.

Collection utama yang digunakan meliputi `rooms` (data smarthome dan data electricity/KWH dalam satu record), `gateways`, `app_settings`, `landing_content`, `landing_assets`, `lamp_mappings`, `room_lamp_catalogs`, `tus_database`, dan `kwh_reports`; data bot dan akun menggunakan collection terkait masing-masing. Data electricity disimpan di field `kwh_room_name`, `kwh_denah_name`, `unit_label`, `floor`, `meter_number`, `kwh_location`, `ats_location`, `remaining_kwh`, dan `condition` pada `rooms`; room yang hanya ada di database electricity tidak memiliki `base_topic` dan tidak dimuat ke runtime smarthome. Nama collection rooms dan gateways dapat dioverride dengan `POCKETBASE_ROOMS_COLLECTION` dan `POCKETBASE_GATEWAYS_COLLECTION`.

Halaman Electricity menyediakan satu pencarian dengan pilihan Data Ruangan, Data Token, atau Pendataan KWH. Pada Pendataan KWH, masukkan satu atau beberapa nama room atau denah, lalu pilih Generate. Tombol Reset draft hanya mengosongkan daftar dan isian yang sedang dikerjakan, bukan data KWH atau laporan yang sudah tersimpan. Nilai draft bertahan saat berpindah jenis data selama halaman masih terbuka. Seperti sebelumnya, Generate Excel oleh admin juga menyimpan nilai KWH dan laporan ke backend.

Backend akan membuat collection yang belum ada saat startup. Pastikan `POCKETBASE_EMAIL` dan `POCKETBASE_PASSWORD` memakai akun superuser/admin PocketBase agar backend punya izin membuat collection. Katalog lampu hanya muncul setelah tersedia dari gateway dan tersimpan di PocketBase.

Backend memperbarui sesi PocketBase saat token kedaluwarsa dan mencoba login ulang bila sesi ditolak. Kegagalan login dicatat dengan awalan `[pocketbase]`; periksa kredensial, izin akun, dan koneksi PocketBase jika kegagalan berlanjut. Endpoint `/api/health` hanya menunjukkan proses backend hidup, bukan status koneksi PocketBase.

Untuk production Docker, gunakan deployment stack di [panduan Ubuntu](../deployment/engineeringtus/README.md). Compose membaca `.env` di root repository; `website/.env` hanya untuk development lokal. `POCKETBASE_URL` production memakai hostname internal seperti `http://engineeringtus-pocketbase:8090`. Atur `POCKETBASE_PUBLIC_URL` ke URL publik HTTPS, misalnya `https://domain-anda.com/pb`. Jika URL diisi tanpa `http://` atau `https://`, backend akan menambahkan protokol yang sesuai.

AES tidak dikirim ke ESP32 lewat MQTT/provisioning. Dashboard hanya generate dan menyimpan AES ke record room. Teknisi memasukkan perintah berikut di Serial Monitor semua perangkat pada room yang sama:

```text
set aes <32 HEX characters>
```

Data akun development tersimpan di `backend/data/users.json`. File ini diabaikan Git agar kredensial lokal tidak ikut terbawa.

## Provisioning Kamar

Gunakan halaman `Provisioning` untuk instalasi banyak kamar:

1. Jalankan backend. MQTT otomatis connect dan subscribe ke `engineeringtus/#`.
2. Nyalakan gateway baru. Gateway yang belum diinisialisasi akan publish announce ke `engineeringtus/provisioning/announce`.
3. Buat room dengan `site_id`, `floor_id`, dan `room_id` dari halaman `Database Room`.
4. Di halaman Provisioning, pilih gateway yang muncul otomatis dan pilih room tujuan.
5. Generate AES untuk room, lalu input `set aes ...` manual di Serial Monitor semua ESP32 room tersebut.
6. Klik `Kirim Config`. Backend akan publish config tanpa AES ke `engineeringtus/provisioning/{gateway_mac}/cmd/config`.
7. Gateway menyimpan `base_topic` ke NVS, berhenti publish provisioning, lalu mulai memakai topic room untuk command/state.

Halaman `Database Room` tidak memilih room target. Ia hanya mencocokkan room di database dengan heartbeat yang masuk dari `engineeringtus/{site}/{floor}/{room}/state/gateway/heartbeat`. Pemilihan room target untuk konfigurasi awal dilakukan di halaman `Provisioning`, sedangkan pengecekan channel dan kontrol harian dilakukan di halaman `Smart Home`.

## Catatan UI

Polling backend tidak boleh memanggil render langsung. Sinkronisasi background hanya boleh memperbarui cache live state dengan `syncStateFromBackend({ background: true })`; full render hanya dilakukan oleh aksi eksplisit user seperti login, register, simpan, load, atau command.
