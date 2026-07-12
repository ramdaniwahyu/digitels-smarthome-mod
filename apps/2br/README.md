# Digitels 2BR

Folder ini berisi firmware mandiri untuk sistem 2 bedroom.

## Struktur

- `gateway_lcd`: gateway + LCD Nextion dalam satu controller
- `lcd`: LCD node/pure LCD
- `dimmer`: node dimmer
- `relay`: node relay

## Build

```powershell
cd apps\2br\gateway_lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\2br\lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\2br\dimmer
idf.py fullclean build flash monitor
```

```powershell
cd apps\2br\relay
idf.py fullclean build flash monitor
```
