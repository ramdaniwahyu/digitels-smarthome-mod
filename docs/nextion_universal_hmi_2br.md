# Panduan Membuat Nextion HMI Universal 2BR

Dokumen ini menyimpan prosedur untuk membuat satu file Nextion HMI terpusat yang bisa dipakai oleh LCD living, master, dan guest pada sistem 2BR. Tujuannya adalah menghindari banyak file design HMI yang mirip tetapi berbeda jumlah lampu atau room.

## Target Akhir

Satu file HMI:

```text
2br_universal.HMI
```

Dipakai oleh:

```text
- LCD Living
- LCD Master
- LCD Guest
```

Page utama:

```text
boot
lamp
group
slider
setting
ota
```

Perbedaan living/master/guest tidak dibuat sebagai file HMI berbeda. Perbedaan tersebut diatur oleh firmware melalui profile LCD.

## Prinsip Desain

Jangan buat komponen Nextion berdasarkan nama ruangan atau nama lampu spesifik.

Hindari:

```text
btLivingTrack
btMasterBed
btGuestBath
btMBedTrack
btGBedTrack
```

Gunakan nama generik berbasis slot:

```text
btLamp0 ... btLamp11
btGrp0 ... btGrp3
hSlider0 ... hSlider3
tSlider0 ... tSlider3
```

Nextion hanya mengirim event slot:

```text
CMD:LAMP_SLOT:0
CMD:GROUP_SLOT:1
CMD:SLIDER_SLOT:0:128
```

Firmware yang menerjemahkan slot tersebut menjadi `lamp_id` atau `group_id` sesuai profile LCD aktif.

## 1. Tentukan Kapasitas Maksimum Slot

Hitung jumlah maksimum dari semua LCD.

Contoh:

```text
Living:
- 10 lampu
- 3 group
- 3 slider

Master:
- 7 lampu
- 2 group
- 2 slider

Guest:
- 7 lampu
- 2 group
- 2 slider
```

Untuk aman, gunakan kapasitas lebih longgar:

```text
MAX_LAMP_SLOT   = 12
MAX_GROUP_SLOT  = 4
MAX_SLIDER_SLOT = 4
```

Slot yang tidak dipakai akan disembunyikan oleh firmware menggunakan `.vis=0`.

## 2. Buat File HMI Baru

Buat file baru di Nextion Editor:

```text
2br_universal.HMI
```

Gunakan model dan resolusi Nextion yang sama dengan hardware LCD yang dipakai sekarang.

Saran lokasi penyimpanan:

```text
assets/nextion/2br_universal.HMI
assets/nextion/2br_universal.tft
```

## 3. Buat Page boot

Buat page pertama:

```text
page boot
```

Komponen minimal:

```text
tTitle
tStatus
pWifi
```

`pWifi` optional. Yang penting ada `tStatus` agar firmware bisa menampilkan status boot, pairing, atau sync.

Pada `Postinitialize Event` page `boot`, isi:

```text
prints "CMD:BOOT",0
```

Tujuannya agar ESP tahu bahwa Nextion sudah siap menerima command render profile.

## 4. Buat Page lamp

Buat page:

```text
page lamp
```

Komponen wajib:

```text
tRoomTitle
btLamp0
btLamp1
btLamp2
btLamp3
btLamp4
btLamp5
btLamp6
btLamp7
btLamp8
btLamp9
btLamp10
btLamp11
btNavLamp
btNavGroup
btNavSlider
```

Gunakan tombol biasa atau dual-state button. Jika memakai dual-state button, firmware bisa update `.val` sesuai state ON/OFF.

Event setiap tombol lampu:

```text
btLamp0 Touch Release:
prints "CMD:LAMP_SLOT:0",0

btLamp1 Touch Release:
prints "CMD:LAMP_SLOT:1",0

...

btLamp11 Touch Release:
prints "CMD:LAMP_SLOT:11",0
```

Event tombol navigasi:

```text
btNavLamp Touch Release:
prints "CMD:VIEW:LAMP",0

btNavGroup Touch Release:
prints "CMD:VIEW:GROUP",0

btNavSlider Touch Release:
prints "CMD:VIEW:SLIDER",0
```

Pada `Postinitialize Event` page `lamp`, isi:

```text
prints "CMD:PAGE:LAMP",0
```

Tujuannya agar firmware render ulang label dan state saat page lamp terbuka.

## 5. Buat Page group

Buat page:

```text
page group
```

Komponen wajib:

```text
tRoomTitle
btGrp0
btGrp1
btGrp2
btGrp3
btNavLamp
btNavGroup
btNavSlider
```

Event tombol group:

```text
btGrp0 Touch Release:
prints "CMD:GROUP_SLOT:0",0

btGrp1 Touch Release:
prints "CMD:GROUP_SLOT:1",0

btGrp2 Touch Release:
prints "CMD:GROUP_SLOT:2",0

btGrp3 Touch Release:
prints "CMD:GROUP_SLOT:3",0
```

Event navigasi sama seperti page `lamp`.

Pada `Postinitialize Event` page `group`, isi:

```text
prints "CMD:PAGE:GROUP",0
```

## 6. Buat Page slider

Buat page:

```text
page slider
```

Komponen wajib:

```text
tRoomTitle
hSlider0
hSlider1
hSlider2
hSlider3
tSlider0
tSlider1
tSlider2
tSlider3
btNavLamp
btNavGroup
btNavSlider
```

Untuk awal, lebih stabil memakai tombol mode OFF/MID/ON daripada slider realtime. Jika ingin mode tombol, tambahkan:

```text
btOff0
btMid0
btOn0
btOff1
btMid1
btOn1
...
```

Event tombol mode contoh:

```text
btOff0 Touch Release:
prints "CMD:SLIDER_SLOT:0:0",0

btMid0 Touch Release:
prints "CMD:SLIDER_SLOT:0:128",0

btOn0 Touch Release:
prints "CMD:SLIDER_SLOT:0:255",0
```

Jika tetap memakai slider, command idealnya:

```text
CMD:SLIDER_SLOT:<slot>:<value>
```

Contoh:

```text
CMD:SLIDER_SLOT:0:128
```

Pada `Postinitialize Event` page `slider`, isi:

```text
prints "CMD:PAGE:SLIDER",0
```

## 7. Buat Page setting dan ota

Buat page:

```text
page setting
page ota
```

Komponen awal untuk `setting`:

```text
tRoomName
tProfile
btPair
btSync
btBack
```

Command yang bisa dipakai:

```text
btPair Touch Release:
prints "CMD:LCDPAIR",0

btSync Touch Release:
prints "CMD:SYNC",0

btBack Touch Release:
prints "CMD:VIEW:LAMP",0
```

Page `ota` bisa dibuat sederhana dulu untuk status/progress OTA.

## 8. Format Command Final Nextion

Gunakan command berikut sebagai standar:

```text
CMD:BOOT
CMD:PAGE:LAMP
CMD:PAGE:GROUP
CMD:PAGE:SLIDER

CMD:VIEW:LAMP
CMD:VIEW:GROUP
CMD:VIEW:SLIDER

CMD:LAMP_SLOT:0
CMD:LAMP_SLOT:1
CMD:LAMP_SLOT:2

CMD:GROUP_SLOT:0
CMD:GROUP_SLOT:1

CMD:SLIDER_SLOT:0:0
CMD:SLIDER_SLOT:0:128
CMD:SLIDER_SLOT:0:255
```

Jangan gunakan command berdasarkan nama lampu spesifik seperti:

```text
CMD:LAMP:MBedTrack
CMD:LAMP:GBedWall
```

## 9. Rancangan Profile Firmware

Tambahkan konsep profile LCD di firmware.

Contoh struktur:

```c
#define LCD_MAX_LAMP_SLOTS   12
#define LCD_MAX_GROUP_SLOTS  4
#define LCD_MAX_SLIDER_SLOTS 4

typedef struct {
    int lamp_id;
    const char *label;
} lcd_lamp_slot_t;

typedef struct {
    int group_id;
    const char *label;
} lcd_group_slot_t;

typedef struct {
    const char *title;

    lcd_lamp_slot_t lamps[LCD_MAX_LAMP_SLOTS];
    int lamp_count;

    lcd_group_slot_t groups[LCD_MAX_GROUP_SLOTS];
    int group_count;
} lcd_room_profile_t;
```

Profile living:

```c
static const lcd_room_profile_t profile_living = {
    .title = "Living",
    .lamp_count = 10,
    .lamps = {
        {0,  "Living Track"},
        {1,  "Living Ceiling"},
        {2,  "Living Wall"},
        {24, "Entrance"},
        {25, "Symphony"},
        {3,  "Kitchen Dine"},
        {4,  "Kitchen Pendant"},
        {5,  "Kitchen Ceiling"},
        {6,  "Kitchen Wall"},
        {23, "Kitchen Track"},
    },
    .group_count = 3,
    .groups = {
        {0, "Living"},
        {1, "Kitchen"},
        {2, "Balcony"},
    },
};
```

Profile master:

```c
static const lcd_room_profile_t profile_master = {
    .title = "Master",
    .lamp_count = 7,
    .lamps = {
        {9,  "Bath Ceiling"},
        {10, "Bath Wall"},
        {11, "Bath Blur"},
        {12, "Bed Ceiling"},
        {13, "Bed Track"},
        {14, "Bed Wall"},
        {15, "Bed Head"},
    },
    .group_count = 2,
    .groups = {
        {3, "Bath"},
        {4, "Bed"},
    },
};
```

Profile guest:

```c
static const lcd_room_profile_t profile_guest = {
    .title = "Guest",
    .lamp_count = 7,
    .lamps = {
        {16, "Bath Ceiling"},
        {17, "Bath Wall"},
        {18, "Bath Blur"},
        {19, "Bed Ceiling"},
        {20, "Bed Track"},
        {21, "Bed Wall"},
        {22, "Bed Head"},
    },
    .group_count = 2,
    .groups = {
        {5, "Bath"},
        {6, "Bed"},
    },
};
```

## 10. Pilih Profile Berdasarkan Config LCD

Contoh konsep:

```c
static const lcd_room_profile_t *s_profile = NULL;

static void select_lcd_profile(void) {
    const digitels_runtime_config_t *cfg = digitels_config_current();

    if (cfg->lcd_zone == DIGITELS_LCD_ZONE_LIVING) {
        s_profile = &profile_living;
    } else if (cfg->lcd_zone == DIGITELS_LCD_ZONE_GUEST) {
        s_profile = &profile_guest;
    } else {
        s_profile = &profile_master;
    }
}
```

Jika enum `DIGITELS_LCD_ZONE_LIVING` belum ada, gunakan sementara mapping yang ada. Nanti enum bisa dirapikan.

## 11. Render Page Lamp Dari Firmware

Konsep command yang dikirim ke Nextion:

```text
tRoomTitle.txt="Living"

btLamp0.vis=1
btLamp0.txt="Living Track"
btLamp0.val=0
ref btLamp0

btLamp10.vis=0
btLamp11.vis=0
```

Contoh fungsi:

```c
static void render_lamp_page(void) {
    char cmd[128];

    snprintf(cmd, sizeof(cmd), "tRoomTitle.txt=\"%s\"", s_profile->title);
    nextion_send_cmd(cmd);

    for (int i = 0; i < LCD_MAX_LAMP_SLOTS; i++) {
        if (i < s_profile->lamp_count) {
            int lamp_id = s_profile->lamps[i].lamp_id;
            int on = s_routes[lamp_id].last_state > 0 ? 1 : 0;

            snprintf(cmd, sizeof(cmd), "btLamp%d.vis=1", i);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "btLamp%d.txt=\"%s\"", i, s_profile->lamps[i].label);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "btLamp%d.val=%d", i, on);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "ref btLamp%d", i);
            nextion_send_cmd(cmd);
        } else {
            snprintf(cmd, sizeof(cmd), "btLamp%d.vis=0", i);
            nextion_send_cmd(cmd);
        }
    }
}
```

## 12. Render Page Group

Contoh fungsi:

```c
static bool group_is_on(int group_id) {
    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (!s_routes[lamp].assigned) continue;
        if (s_routes[lamp].group_id != group_id) continue;
        if (s_routes[lamp].last_state > 0) return true;
    }
    return false;
}

static void render_group_page(void) {
    char cmd[128];

    snprintf(cmd, sizeof(cmd), "tRoomTitle.txt=\"%s\"", s_profile->title);
    nextion_send_cmd(cmd);

    for (int i = 0; i < LCD_MAX_GROUP_SLOTS; i++) {
        if (i < s_profile->group_count) {
            int group_id = s_profile->groups[i].group_id;
            int on = group_is_on(group_id) ? 1 : 0;

            snprintf(cmd, sizeof(cmd), "btGrp%d.vis=1", i);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "btGrp%d.txt=\"%s\"", i, s_profile->groups[i].label);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "btGrp%d.val=%d", i, on);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "ref btGrp%d", i);
            nextion_send_cmd(cmd);
        } else {
            snprintf(cmd, sizeof(cmd), "btGrp%d.vis=0", i);
            nextion_send_cmd(cmd);
        }
    }
}
```

## 13. Render Page Slider

Contoh fungsi:

```c
static int group_value_average(int group_id) {
    int total = 0;
    int count = 0;

    for (int lamp = 0; lamp < MAX_LAMPS; lamp++) {
        if (!s_routes[lamp].assigned) continue;
        if (s_routes[lamp].group_id != group_id) continue;

        total += s_routes[lamp].last_state;
        count++;
    }

    if (count == 0) return 0;
    return total / count;
}

static void render_slider_page(void) {
    char cmd[128];

    snprintf(cmd, sizeof(cmd), "tRoomTitle.txt=\"%s\"", s_profile->title);
    nextion_send_cmd(cmd);

    for (int i = 0; i < LCD_MAX_SLIDER_SLOTS; i++) {
        if (i < s_profile->group_count) {
            int group_id = s_profile->groups[i].group_id;
            int value = group_value_average(group_id);

            snprintf(cmd, sizeof(cmd), "hSlider%d.vis=1", i);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "tSlider%d.vis=1", i);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "tSlider%d.txt=\"%s\"", i, s_profile->groups[i].label);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "hSlider%d.val=%d", i, value);
            nextion_send_cmd(cmd);
        } else {
            snprintf(cmd, sizeof(cmd), "hSlider%d.vis=0", i);
            nextion_send_cmd(cmd);

            snprintf(cmd, sizeof(cmd), "tSlider%d.vis=0", i);
            nextion_send_cmd(cmd);
        }
    }
}
```

## 14. Handle Navigasi Page

Simpan active view:

```c
typedef enum {
    LCD_VIEW_LAMP,
    LCD_VIEW_GROUP,
    LCD_VIEW_SLIDER,
} lcd_view_t;

static lcd_view_t s_active_view = LCD_VIEW_LAMP;
```

Fungsi render active view:

```c
static void render_active_view(void) {
    if (s_active_view == LCD_VIEW_LAMP) {
        render_lamp_page();
    } else if (s_active_view == LCD_VIEW_GROUP) {
        render_group_page();
    } else if (s_active_view == LCD_VIEW_SLIDER) {
        render_slider_page();
    }
}
```

Fungsi switch view:

```c
static void switch_view_lamp(void) {
    s_active_view = LCD_VIEW_LAMP;
    nextion_send_cmd("page lamp");
    render_lamp_page();
}

static void switch_view_group(void) {
    s_active_view = LCD_VIEW_GROUP;
    nextion_send_cmd("page group");
    render_group_page();
}

static void switch_view_slider(void) {
    s_active_view = LCD_VIEW_SLIDER;
    nextion_send_cmd("page slider");
    render_slider_page();
}
```

## 15. Handle Lamp Slot

Nextion mengirim:

```text
CMD:LAMP_SLOT:3
```

Firmware:

```c
static bool handle_lamp_slot(int slot) {
    if (!s_profile) return false;
    if (slot < 0 || slot >= s_profile->lamp_count) return false;

    int lamp_id = s_profile->lamps[slot].lamp_id;
    int value = s_routes[lamp_id].last_state > 0 ? 0 : 255;

    return send_lamp_value(lamp_id, value);
}
```

## 16. Handle Group Slot

Nextion mengirim:

```text
CMD:GROUP_SLOT:1
```

Firmware:

```c
static bool handle_group_slot(int slot) {
    if (!s_profile) return false;
    if (slot < 0 || slot >= s_profile->group_count) return false;

    int group_id = s_profile->groups[slot].group_id;
    int value = group_is_on(group_id) ? 0 : 255;

    return send_group_value(group_id, value);
}
```

## 17. Handle Slider Slot

Nextion mengirim:

```text
CMD:SLIDER_SLOT:0:128
```

Firmware:

```c
static bool handle_slider_slot(int slot, int value) {
    if (!s_profile) return false;
    if (slot < 0 || slot >= s_profile->group_count) return false;

    if (value < 0) value = 0;
    if (value > 255) value = 255;

    int group_id = s_profile->groups[slot].group_id;
    return send_group_value(group_id, value);
}
```

## 18. Parser Command Nextion

Tambahkan parsing command baru di handler string Nextion.

Contoh konsep:

```c
if (strcmp(token, "BOOT") == 0) {
    select_lcd_profile();
    switch_view_lamp();
} else if (strcmp(token, "PAGE") == 0) {
    char *page = strtok(NULL, ":");
    if (page && strcmp(page, "LAMP") == 0) {
        s_active_view = LCD_VIEW_LAMP;
        render_lamp_page();
    } else if (page && strcmp(page, "GROUP") == 0) {
        s_active_view = LCD_VIEW_GROUP;
        render_group_page();
    } else if (page && strcmp(page, "SLIDER") == 0) {
        s_active_view = LCD_VIEW_SLIDER;
        render_slider_page();
    }
} else if (strcmp(token, "VIEW") == 0) {
    char *view = strtok(NULL, ":");
    if (view && strcmp(view, "LAMP") == 0) switch_view_lamp();
    else if (view && strcmp(view, "GROUP") == 0) switch_view_group();
    else if (view && strcmp(view, "SLIDER") == 0) switch_view_slider();
} else if (strcmp(token, "LAMP_SLOT") == 0) {
    char *slot_str = strtok(NULL, ":");
    if (slot_str) handle_lamp_slot(atoi(slot_str));
} else if (strcmp(token, "GROUP_SLOT") == 0) {
    char *slot_str = strtok(NULL, ":");
    if (slot_str) handle_group_slot(atoi(slot_str));
} else if (strcmp(token, "SLIDER_SLOT") == 0) {
    char *slot_str = strtok(NULL, ":");
    char *val_str = strtok(NULL, ":");
    if (slot_str && val_str) handle_slider_slot(atoi(slot_str), atoi(val_str));
}
```

## 19. Saat Status Lampu Masuk

Saat status dari node/gateway diterima dan `s_routes[lamp].last_state` berubah, panggil:

```c
render_active_view();
```

Dengan begitu UI mengikuti state aktual, bukan hanya asumsi setelah tombol ditekan.

## 20. Urutan Implementasi Aman

Jangan langsung pindahkan semua sekaligus. Urutan yang disarankan:

1. Buat `2br_universal.HMI`.
2. Buat page `boot`.
3. Buat page `lamp` dengan `btLamp0..btLamp11`.
4. Isi event tombol dengan `CMD:LAMP_SLOT:x`.
5. Flash TFT ke satu LCD test.
6. Ubah firmware agar menerima `CMD:LAMP_SLOT:x`.
7. Tambahkan profile living/master/guest.
8. Test satu LCD sebagai master dulu.
9. Test guest.
10. Test living.
11. Setelah page lamp stabil, tambah page `group`.
12. Setelah group stabil, tambah page `slider`.
13. Baru rapikan `setting` dan `ota`.

## 21. Checklist HMI

Page `boot`:

```text
tStatus
```

Page `lamp`:

```text
tRoomTitle
btLamp0
btLamp1
btLamp2
btLamp3
btLamp4
btLamp5
btLamp6
btLamp7
btLamp8
btLamp9
btLamp10
btLamp11
btNavLamp
btNavGroup
btNavSlider
```

Page `group`:

```text
tRoomTitle
btGrp0
btGrp1
btGrp2
btGrp3
btNavLamp
btNavGroup
btNavSlider
```

Page `slider`:

```text
tRoomTitle
hSlider0
hSlider1
hSlider2
hSlider3
tSlider0
tSlider1
tSlider2
tSlider3
btNavLamp
btNavGroup
btNavSlider
```

## 22. Checklist Event Nextion

Page events:

```text
boot Postinitialize:
prints "CMD:BOOT",0

lamp Postinitialize:
prints "CMD:PAGE:LAMP",0

group Postinitialize:
prints "CMD:PAGE:GROUP",0

slider Postinitialize:
prints "CMD:PAGE:SLIDER",0
```

Lamp button events:

```text
btLampX Touch Release:
prints "CMD:LAMP_SLOT:X",0
```

Group button events:

```text
btGrpX Touch Release:
prints "CMD:GROUP_SLOT:X",0
```

Navigation events:

```text
btNavLamp Touch Release:
prints "CMD:VIEW:LAMP",0

btNavGroup Touch Release:
prints "CMD:VIEW:GROUP",0

btNavSlider Touch Release:
prints "CMD:VIEW:SLIDER",0
```

Slider mode events:

```text
btOffX Touch Release:
prints "CMD:SLIDER_SLOT:X:0",0

btMidX Touch Release:
prints "CMD:SLIDER_SLOT:X:128",0

btOnX Touch Release:
prints "CMD:SLIDER_SLOT:X:255",0
```

## 23. Hal Yang Perlu Dihindari

Jangan hardcode nama ruangan di komponen HMI.

Jangan membuat command berdasarkan nama lampu spesifik.

Jangan membuat page room-specific jika layout masih bisa disatukan.

Jangan update state final di Nextion hanya karena tombol ditekan. State final sebaiknya dikirim ulang oleh firmware setelah status aktual diterima.

## 24. Kesimpulan

Arsitektur HMI universal yang disarankan:

```text
Nextion HMI:
slot generic + page generic

Firmware:
profile room + mapping slot -> lamp_id/group_id

Gateway/node:
eksekusi command dan kirim status aktual
```

Dengan pola ini, satu file `2br_universal.HMI` bisa dipakai untuk LCD living, master, dan guest. Perbedaan jumlah lampu cukup diatur lewat profile dan visibility slot.
