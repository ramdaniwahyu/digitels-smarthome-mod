# Context for LCD Pure Nextion OTA Project

## Bot Engineering — Migrasi WAHA → whatsapp-web.js (November 2026)

### Kenapa
Bot WhatsApp Engineering sebelumnya berbasis WAHA + Google Apps Script (`eng.js`,
spreadsheet). Sekarang seluruhnya masuk ke sistem website.

### Arsitektur
```
WhatsApp ──► service bot (whatsapp-web.js, container terpisah) ──► PocketBase
                 │  HTTP API internal (BOT_SERVICE_URL)                │
                 ▼                                                    ▼
          backend website (Node) ──► dashboard "Bot Engineering" + landing "Data Masuk"
```

### File Kunci
- `website/bot/src/commands.js` - logika perintah (port dari `eng.js`, murni, ada test)
- `website/bot/src/store.js` - repository PocketBase (`bot_tickets`, `bot_logs`, `bot_settings`)
- `website/bot/src/whatsapp.js` - wrapper whatsapp-web.js (QR, pairing, event message)
- `website/bot/src/server.js` - HTTP API service bot (port 3002)
- `website/backend/features/bot.js` - baca ticket + proxy kontrol sesi
- `website/src/features/botPage.js` - dashboard admin (tab Dashboard/Tickets/Pengaturan/Log)
- `website/src/features/botInboxPage.js` - halaman publik "Data Masuk"

### Perintah
Sama seperti `eng.js`: `#complaint`, `#maintenance`, `#report`, `#status`,
`#pic`, `#tutup`, `#batal`, `#list`, `#ringkasan`, `#bantuan` (+ alias Indonesia).
Transisi status dijaga identik di bot maupun dashboard.

### Penting
- `BOT_SERVICE_TOKEN` wajib diisi di produksi (header `x-bot-token`).
- Chromium sudah baked-in di `website/bot/Dockerfile` (node:20-bookworm-slim).
- WAHA sudah dimatikan; seluruh berkasnya sudah dihapus dari repository.
- Test: `cd website/bot && npm test` (21 assertion).

## Latest Changes (October 2026)

### Problem Fixed
- Nextion OTA was failing with "data error" on LCD Pure
- Root cause: Status publishing during isolated OTA broke ESP-NOW communication

### Solution Implemented
1. **Isolated OTA Process** - No other tasks during Nextion OTA except OTA task
2. **Task Suspension** - Uses `suspend_other_tasks()` / `resume_other_tasks()` before ESP-NOW deinit
3. **Status Only Before/After** - `publish_ota_result()` sends status only:
   - BEFORE starting (via ESP-NOW) - "nextion_started"
   - AFTER completing (via ESP-NOW) - "nextion_done" or "nextion_failed"
4. **Reboot on Success** - Calls `delayed_reboot_task()` after successful OTA

### Key Files Modified (Firmware)
- `apps/2br/lcd/main/lcd_logic.c` - Main LCD Pure logic with OTA implementation
- `apps/2br/lcd/main/nextion_uart.c` - Nextion UART driver with fixed protocol

### OTA Flow
```
1. publish_ota_result("nextion_started", ...)  [ESP-NOW still available]
2. suspend_other_tasks()
3. WiFi OFF + ESP-NOW deinit
4. Isolated OTA (download + upload, NO status publishing)
5. WiFi ON + ESP-NOW init
6. resume_other_tasks()
7. publish_ota_result("nextion_done/failed", ...)  [ESP-NOW restored]
8. If success: delayed_reboot_task() -> esp_restart()
```

### Backend/Website Compatibility
- Website already supports: `nextion_started`, `nextion_progress`, `nextion_done`, `nextion_failed`, `nextion_busy`

### Gateway LCD Reference
- `apps/2br/gateway_lcd/main/lcd_logic.c` - No task suspension needed (WiFi + ESP-NOW always on)

## Website UI Changes (October 2026)

### Nextion OTA Dedicated Status
- **Separate State**: `nextionOtaStatus` - dedicated state for Nextion OTA (separate from ESP32 OTA `lastOtaStatus`)
- **Sticky Top Bar**: Nextion OTA status bar at top of OTA page, visible when scrolling
- **Popup Completion**: Shows popup when Nextion OTA completes or fails

### Nextion OTA Status Flow
```
idle -> nextion_started (Memulai download TFT...)
     -> nextion_downloading (Download TFT... progress 10-50%)
     -> nextion_progress (Upload ke Nextion... progress 50-80%)
     -> nextion_done (Update selesai!) [popup appears]
     -> nextion_failed (Update gagal) [popup appears]
```

### Key Files Modified (Website)
- `website/src/main.js` - Frontend logic with Nextion OTA dedicated functions
- `website/backend/smarthome.js` - Backend MQTT handler for separate nextionOtaStatus
- `website/src/styles.css` - Sticky top bar and popup styles

### Layout Changes
- **Removed**: Old progress card (ota-card) from right column
- **New Layout**: 2-column grid (ESP32 left, Nextion right) on large screens
- **Info Cards**: 3 info cards at bottom explaining each section
- **Each Upload Box**: Gradient background, rounded corners, clear visual hierarchy

## Profil Unit 1BR / 2BR (November 2026)

### Problem
Website memakai katalog lampu 2BR (28 lampu / 7 grup) untuk SEMUA room. Room
1BR (166 unit) jadi tampil 28 lampu: 16 benar + 12 lampu hantu 2BR, dan
`mergeLampState()` menimpa nama/alias/group dari backend dengan default 2BR
(id 6 tampil "Kitchen Track Dining", padahal "Bedroom Track").

### Katalog Lampu Per Profil
Sumber kebenaran tetap firmware: `components/common_protocol/lamp_catalog.c`
(dibelah `#if CONFIG_DIGITELS_ROOM_PROFILE_1BR`). Website mirror-nya di:

- `website/backend/shared/lamp-catalog.js` - definisi 1BR (16 lampu/5 grup) &
  2BR (28 lampu/7 grup), dipakai backend + frontend
- `website/backend/shared/unit-types.js` - map room_short -> tipe unit
  (1BR / 2BR / PENTHOUSE), ikut ter-deploy ke image Docker

### Tipe Unit Room
- Default dari `shared/unit-types.js` (166 x 1BR, 38 x 2BR, 3 x PENTHOUSE)
- Override opsional: `website/backend/data/unit-types.json` (gitignored,
  format `{ "rooms": { "<room_short>": "1BR" } }`)
- Sumber data: `Room Inventory - Unit Type.txt` (repo root)
- PENTHOUSE memakai katalog 2BR. Bisa diubah manual di UI (Room > Identity >
  Unit Type), atau di katalog `lamp_catalog.c` + `apps/<unit>/relay`, `dimmer`,
  `lcd` (ganti `CONFIG_DIGITELS_ROOM_PROFILE_*` di `sdkconfig.defaults`)

### Alur di Backend
```
init()           -> load unit types -> applyRoomLampProfile(room aktif)
selectRoom()     -> applyRoomLampProfile(room)   (ganti room = ganti katalog)
MQTT catalog     -> disimpan per room (roomLampCatalog[roomId])
                    hanya room terpilih yang jadi this.lamps
```
Katalog gateway selalu menang atas default 1BR/2BR.

### Firmware: Mapping ID Lampu Halaman Kamar
ID lampu halaman kamar (btRoomBathCeil, btRoomBedTrack, ...) TIDAK boleh
hardcode - nilainya diambil dari katalog saat boot lewat
`lamp_catalog_find_id("MBathCeil")` dll (`init_room_lamp_ids()`), supaya
mapping otomatis ikut saat katalog berubah.

- `apps/1br/gateway_lcd` - 1BR hanya 1 LCD, lampu kamar muncul di halaman
  utama (tombol alias) DAN halaman kamar (btRoom*) - keduanya diupdate
- `apps/2br/gateway_lcd` - 2BR, ID diambil dari katalog (sebelumnya masih
  pakai ID lama: master bath 9-11, guest bath 16-18)
- `apps/2br/lcd` - LCD standalone, sudah pakai ID benar

### Test
```bash
cd website && npm test
```
`website/test/lamp-catalog.test.js` mem-parse `lamp_catalog.c` langsung, jadi
website otomatis gagal test kalau katalognya tidak sinkron dengan firmware.
