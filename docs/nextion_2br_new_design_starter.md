# Starter Design Nextion 2BR

Dokumen ini menyesuaikan starter desain Nextion dengan susunan page yang sudah dipakai untuk sistem 2BR.

Prinsipnya:

- `boot`, `home`, `setting`, dan `ota` adalah page general.
- `grpLiving`, `grpMaster`, dan `grpGuest` adalah page pemilihan group besar.
- `Kitchen`, `Living`, `Balcony`, `Dining`, `Mbathroom`, `Mbedroom`, `Gbathroom`, dan `Gbedroom` adalah page channel per group.
- Slider/level diletakkan di area `home`, bukan sebagai page `dimmer` terpisah.

Firmware 2BR saat ini menerima command string `CMD:...` dari Nextion, jadi event di bawah memakai command yang sudah didukung sekarang.

## Susunan Page

Daftar page yang dipakai:

```text
boot
home
grpLiving
grpMaster
grpGuest
Kitchen
Living
Balcony
Dining
Mbathroom
Mbedroom
Gbathroom
Gbedroom
setting
ota
```

## Level Navigasi

Struktur navigasi yang disarankan:

```text
boot -> home

home -> grpLiving
home -> grpMaster
home -> grpGuest
home -> setting
home -> ota

grpLiving -> Living
grpLiving -> Kitchen
grpLiving -> Dining
grpLiving -> Balcony

grpMaster -> Mbathroom
grpMaster -> Mbedroom

grpGuest -> Gbathroom
grpGuest -> Gbedroom

channel page -> page group asal
setting -> home
ota -> home
```

Dengan skema ini, perbedaan utama ada di sisi group dan sisi channel per group. `home` tetap menjadi general dashboard dan tempat akses slider/level global.

## Layout Dasar

Basis layout: 480x320 landscape.

```text
Header:       y 0..48
Content:      y 56..268
Bottom nav:   y 276..319
Margin:       12 px
Gap:          8 px
Button h:     44 px
```

Komponen global yang sebaiknya ada di page utama:

```text
tRoomTitle   judul halaman
tJam         jam, firmware update tJam.txt
tStatus      status/log singkat
vaRoom       variable optional, 0 master dan 1 guest
```

Gunakan Dual-state Button untuk tombol lampu dan group karena firmware mengirim update `.val` ke komponen tombol.

## Command Nextion

Pakai `prints` dengan terminator 0:

```text
prints "CMD:SYNC",0
```

Command yang dipakai:

```text
CMD:LAMP:<alias atau id>
CMD:GROUP:<alias atau id>
CMD:DIM:GROUP:<alias atau id>:<0..255>
CMD:LCDPAIR
CMD:SYNC
CMD:GETMAPS
CMD:CLEAR_MAPS
CMD:LCD_RESET
```

## Page boot

Fungsi: startup singkat lalu masuk `home`.

Komponen:

```text
tLogo       x=24 y=48  w=432 h=40 txt="DIGITELS 2BR"
tStatus     x=24 y=104 w=432 h=32 txt="Starting..."
tRoomTitle  x=24 y=144 w=432 h=28 txt="Smart Room"
tmBoot      timer tim=1200 en=1
```

Page Postinitialize Event:

```text
prints "CMD:SYNC",0
```

`tmBoot` Timer Event:

```text
page home
```

## Page home

Fungsi: general dashboard, akses group besar, setting, OTA, dan slider/level.

Komponen navigasi:

```text
tRoomTitle  x=12  y=8   w=260 h=28 txt="2BR Controller"
tJam        x=340 y=8   w=128 h=28 align=2
btLiving    x=12  y=56  w=144 h=52 txt="Living"
btMaster    x=168 y=56  w=144 h=52 txt="Master"
btGuest     x=324 y=56  w=144 h=52 txt="Guest"
btSetting   x=12  y=276 w=108 h=36 txt="Setting"
btOta       x=132 y=276 w=108 h=36 txt="OTA"
btSync      x=252 y=276 w=96  h=36 txt="Sync"
btPair      x=360 y=276 w=108 h=36 txt="Pair"
```

Komponen slider/level di dalam `home`:

```text
tSliderTitle x=12  y=124 w=180 h=24 txt="Quick Level"
btAllOff     x=12  y=156 w=96  h=44 txt="Off"
btAllMid     x=120 y=156 w=96  h=44 txt="50%"
btAllOn      x=228 y=156 w=96  h=44 txt="On"
btReset      x=336 y=156 w=132 h=44 txt="Restart"
```

Events navigasi:

```text
btLiving Touch Release:  page grpLiving
btMaster Touch Release:  page grpMaster
btGuest Touch Release:   page grpGuest
btSetting Touch Release: page setting
btOta Touch Release:     page ota
btSync Touch Release:    prints "CMD:SYNC",0
btPair Touch Release:    prints "CMD:LCDPAIR",0
btReset Touch Release:   prints "CMD:LCD_RESET",0
```

Events slider/level cepat:

```text
btAllOff Touch Release:
prints "CMD:DIM:GROUP:Living:0",0
prints "CMD:DIM:GROUP:Kitchen:0",0
prints "CMD:DIM:GROUP:Balkon:0",0
prints "CMD:DIM:GROUP:RoomBath:0",0
prints "CMD:DIM:GROUP:RoomBed:0",0

btAllMid Touch Release:
prints "CMD:DIM:GROUP:Living:128",0
prints "CMD:DIM:GROUP:Kitchen:128",0
prints "CMD:DIM:GROUP:Balkon:128",0
prints "CMD:DIM:GROUP:RoomBath:128",0
prints "CMD:DIM:GROUP:RoomBed:128",0

btAllOn Touch Release:
prints "CMD:DIM:GROUP:Living:255",0
prints "CMD:DIM:GROUP:Kitchen:255",0
prints "CMD:DIM:GROUP:Balkon:255",0
prints "CMD:DIM:GROUP:RoomBath:255",0
prints "CMD:DIM:GROUP:RoomBed:255",0
```

Catatan: `RoomBath` dan `RoomBed` mengikuti `lcd_zone`. Untuk panel living/integrated gateway, command living/kitchen/balcony bisa dipakai langsung.

## Page grpLiving

Fungsi: memilih channel area living side.

Komponen:

```text
tRoomTitle x=12  y=8   w=260 h=28 txt="Living Groups"
tJam       x=340 y=8   w=128 h=28
btLiving   x=12  y=68  w=222 h=64 txt="Living"
btKitchen  x=246 y=68  w=222 h=64 txt="Kitchen"
btDining   x=12  y=152 w=222 h=64 txt="Dining"
btBalcony  x=246 y=152 w=222 h=64 txt="Balcony"
btBack     x=12  y=276 w=108 h=36 txt="Home"
```

Events:

```text
btLiving Touch Release:  page Living
btKitchen Touch Release: page Kitchen
btDining Touch Release:  page Dining
btBalcony Touch Release: page Balcony
btBack Touch Release:    page home
```

## Page grpMaster

Fungsi: memilih channel master.

Komponen:

```text
tRoomTitle x=12  y=8   w=260 h=28 txt="Master Groups"
tJam       x=340 y=8   w=128 h=28
btMBath    x=12  y=80  w=222 h=80 txt="Bathroom"
btMBed     x=246 y=80  w=222 h=80 txt="Bedroom"
btBack     x=12  y=276 w=108 h=36 txt="Home"
```

Events:

```text
btMBath Touch Release: page Mbathroom
btMBed Touch Release:  page Mbedroom
btBack Touch Release:  page home
```

## Page grpGuest

Fungsi: memilih channel guest.

Komponen:

```text
tRoomTitle x=12  y=8   w=260 h=28 txt="Guest Groups"
tJam       x=340 y=8   w=128 h=28
btGBath    x=12  y=80  w=222 h=80 txt="Bathroom"
btGBed     x=246 y=80  w=222 h=80 txt="Bedroom"
btBack     x=12  y=276 w=108 h=36 txt="Home"
```

Events:

```text
btGBath Touch Release: page Gbathroom
btGBed Touch Release:  page Gbedroom
btBack Touch Release:  page home
```

## Page Living

Channel lampu group Living.

Komponen tombol yang dikenali firmware untuk update state:

```text
tRoomTitle     txt="Living"
btLivEntrance  txt="Entrance"
btLivTrack     txt="Track"
btLivCeil      txt="Ceiling"
btLivWall      txt="Wall"
btLivSymphony  txt="Symphony"
btGrpLiving    txt="All"
btBack         txt="Groups"
```

Events:

```text
btLivEntrance Touch Release: prints "CMD:LAMP:Entrance",0
btLivTrack Touch Release:    prints "CMD:LAMP:LivTrack",0
btLivCeil Touch Release:     prints "CMD:LAMP:LivCeil",0
btLivWall Touch Release:     prints "CMD:LAMP:LivWall",0
btLivSymphony Touch Release: prints "CMD:LAMP:SymphonyLiving",0
btGrpLiving Touch Release:   prints "CMD:GROUP:Living",0
btBack Touch Release:        page grpLiving
```

## Page Kitchen

Channel lampu group Kitchen.

Komponen:

```text
tRoomTitle    txt="Kitchen"
btKitPend     txt="Pendant"
btKitCeil     txt="Ceiling"
btKitWall     txt="Wall"
btGrpKitchen  txt="All"
btBack        txt="Groups"
```

Events:

```text
btKitPend Touch Release:     prints "CMD:LAMP:KitPend",0
btKitCeil Touch Release:     prints "CMD:LAMP:KitCeil",0
btKitWall Touch Release:     prints "CMD:LAMP:KitWall",0
btGrpKitchen Touch Release:  prints "CMD:GROUP:Kitchen",0
btBack Touch Release:        page grpLiving
```

## Page Dining

Channel dining. Secara firmware, Dining masuk group Kitchen.

Komponen:

```text
tRoomTitle  txt="Dining"
btKitDine   txt="Dining"
btkitTrack  txt="Track"
btGrpKitchen txt="All"
btBack      txt="Groups"
```

Events:

```text
btKitDine Touch Release:     prints "CMD:LAMP:LivDine",0
btkitTrack Touch Release:    prints "CMD:LAMP:LivTrackDining",0
btGrpKitchen Touch Release:  prints "CMD:GROUP:Kitchen",0
btBack Touch Release:        page grpLiving
```

Catatan: nama `btkitTrack` harus persis begitu agar update state dari firmware cocok.

## Page Balcony

Channel lampu group Balkon.

Komponen:

```text
tRoomTitle   txt="Balcony"
btBalCeil    txt="Ceiling"
btBalStor    txt="Storage"
btGrpBalkon  txt="All"
btBack       txt="Groups"
```

Events:

```text
btBalCeil Touch Release:   prints "CMD:LAMP:BalCeil",0
btBalStor Touch Release:   prints "CMD:LAMP:BalStor",0
btGrpBalkon Touch Release: prints "CMD:GROUP:Balkon",0
btBack Touch Release:      page grpLiving
```

## Page Mbathroom

Channel Master Bathroom.

Gunakan alias master langsung supaya page ini selalu master, tidak tergantung `lcd_zone`.

Komponen:

```text
tRoomTitle    txt="Master Bath"
btMBathCeil   txt="Ceiling"
btMBathWall   txt="Wall"
btMBathBlur   txt="Blur"
btGrpMBath    txt="All"
btBack        txt="Groups"
```

Events:

```text
btMBathCeil Touch Release: prints "CMD:LAMP:MBathCeil",0
btMBathWall Touch Release: prints "CMD:LAMP:MBathWall",0
btMBathBlur Touch Release: prints "CMD:LAMP:MBathBlur",0
btGrpMBath Touch Release:  prints "CMD:GROUP:MBath",0
btBack Touch Release:      page grpMaster
```

## Page Mbedroom

Channel Master Bedroom.

Komponen:

```text
tRoomTitle      txt="Master Bed"
btMBedCeil      txt="Ceiling"
btMBedTrack     txt="Track"
btMBedWall      txt="Wall"
btMBedHead      txt="Head"
btMBedSymphony  txt="Symphony"
btGrpMBed       txt="All"
btBack          txt="Groups"
```

Events:

```text
btMBedCeil Touch Release:     prints "CMD:LAMP:MBedCeil",0
btMBedTrack Touch Release:    prints "CMD:LAMP:MBedTrack",0
btMBedWall Touch Release:     prints "CMD:LAMP:MBedWall",0
btMBedHead Touch Release:     prints "CMD:LAMP:MBedHead",0
btMBedSymphony Touch Release: prints "CMD:LAMP:SymphonyMasterBedroom",0
btGrpMBed Touch Release:      prints "CMD:GROUP:MBed",0
btBack Touch Release:         page grpMaster
```

## Page Gbathroom

Channel Guest Bathroom.

Komponen:

```text
tRoomTitle    txt="Guest Bath"
btGBathCeil   txt="Ceiling"
btGBathWall   txt="Wall"
btGBathBlur   txt="Blur"
btGrpGBath    txt="All"
btBack        txt="Groups"
```

Events:

```text
btGBathCeil Touch Release: prints "CMD:LAMP:GBathCeil",0
btGBathWall Touch Release: prints "CMD:LAMP:GBathWall",0
btGBathBlur Touch Release: prints "CMD:LAMP:GBathBlur",0
btGrpGBath Touch Release:  prints "CMD:GROUP:GBath",0
btBack Touch Release:      page grpGuest
```

## Page Gbedroom

Channel Guest Bedroom.

Komponen:

```text
tRoomTitle      txt="Guest Bed"
btGBedCeil      txt="Ceiling"
btGBedTrack     txt="Track"
btGBedWall      txt="Wall"
btGBedHead      txt="Head"
btGBedSymphony  txt="Symphony"
btGrpGBed       txt="All"
btBack          txt="Groups"
```

Events:

```text
btGBedCeil Touch Release:     prints "CMD:LAMP:GBedCeil",0
btGBedTrack Touch Release:    prints "CMD:LAMP:GBedTrack",0
btGBedWall Touch Release:     prints "CMD:LAMP:GBedWall",0
btGBedHead Touch Release:     prints "CMD:LAMP:GBedHead",0
btGBedSymphony Touch Release: prints "CMD:LAMP:SymphonyGuestBedroom",0
btGrpGBed Touch Release:      prints "CMD:GROUP:GBed",0
btBack Touch Release:         page grpGuest
```

## Page setting

Komponen:

```text
tRoomTitle   txt="Setting"
tStatus      txt="Ready"
btPair       txt="Pair LCD"
btSync       txt="Sync"
btMaps       txt="Load Maps"
btClearMaps  txt="Clear Maps"
btReset      txt="Restart"
btBack       txt="Home"
```

Events:

```text
btPair Touch Release:      prints "CMD:LCDPAIR",0
btSync Touch Release:      prints "CMD:SYNC",0
btMaps Touch Release:      prints "CMD:GETMAPS",0
btClearMaps Touch Release: prints "CMD:CLEAR_MAPS",0
btReset Touch Release:     prints "CMD:LCD_RESET",0
btBack Touch Release:      page home
```

## Page ota

Komponen awal:

```text
tRoomTitle  txt="OTA"
tOtaStatus  txt="Waiting OTA command"
jOta        val=0
btBack      txt="Home"
```

Events:

```text
btBack Touch Release: page home
```

## Mapping Group 2BR

```text
0 Living
1 Kitchen
2 Balkon
3 Master Bath
4 Master Bed
5 Guest Bath
6 Guest Bed
```

## Mapping Page Ke Group

```text
Living     -> group 0 Living
Kitchen    -> group 1 Kitchen
Dining     -> group 1 Kitchen
Balcony    -> group 2 Balkon
Mbathroom  -> group 3 Master Bath
Mbedroom   -> group 4 Master Bed
Gbathroom  -> group 5 Guest Bath
Gbedroom   -> group 6 Guest Bed
```

## Catatan Firmware

Page master dan guest di skema ini memakai alias eksplisit seperti `MBathCeil` dan `GBathCeil`. Ini lebih cocok dengan susunan page Anda karena `Mbathroom` harus selalu master dan `Gbathroom` harus selalu guest.

Alias `RoomBath` dan `RoomBed` tetap bisa dipakai untuk desain yang page-nya sama antara master dan guest, tetapi tidak dipakai sebagai dasar utama di skema ini.

Jika nanti ingin satu desain universal penuh berbasis slot, lanjutkan dengan implementasi `CMD:LAMP_SLOT`, `CMD:GROUP_SLOT`, profile LCD, dan renderer label/visibility seperti rancangan di `docs/nextion_universal_hmi_2br.md`.
