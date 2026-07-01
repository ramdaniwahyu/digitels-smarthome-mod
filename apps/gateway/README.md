# Digitels Gateway 2BR

Project ini adalah varian 2BR dan tetap menjadi project gateway utama.

Konfigurasi 2BR dikunci di `sdkconfig.defaults`:

```ini
CONFIG_DIGITELS_ROOM_PROFILE_2BR=y
```

Build dari folder ini:

```powershell
cd apps/gateway
idf.py set-target esp32
idf.py build
```

Untuk varian 1BR gunakan project:

```powershell
cd apps/gateway_1br
idf.py set-target esp32
idf.py build
```
