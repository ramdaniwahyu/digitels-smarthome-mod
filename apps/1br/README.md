# Digitels 1BR

Folder ini berisi firmware mandiri untuk sistem 1 bedroom.

## Struktur

- `gateway_lcd`: gateway + LCD Nextion dalam satu controller
- `lcd`: LCD node/pure LCD
- `dimmer`: node dimmer
- `relay`: node relay

## Build

```powershell
cd apps\1br\gateway_lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\1br\lcd
idf.py fullclean build flash monitor
```

```powershell
cd apps\1br\dimmer
idf.py fullclean build flash monitor
```

```powershell
cd apps\1br\relay
idf.py fullclean build flash monitor
```
