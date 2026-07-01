# Digitels Gateway 1BR

Project ini adalah varian 1BR dari `apps/gateway`.

Source program gateway tetap di:

- `../gateway/main/app_main.c`
- `../gateway/main/gateway_nextion.c`

Yang membedakan project ini adalah `sdkconfig.defaults` berisi:

```ini
CONFIG_DIGITELS_ROOM_PROFILE_1BR=y
```

Build dari folder ini:

```powershell
cd apps/gateway_1br
idf.py set-target esp32
idf.py build
```

Untuk 2BR gunakan project utama:

```powershell
cd apps/gateway
idf.py set-target esp32
idf.py build
```
