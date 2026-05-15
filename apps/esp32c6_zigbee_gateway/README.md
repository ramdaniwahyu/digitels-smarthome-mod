# ESP32-C6 Zigbee Gateway

Experimental ESP32-C6 Zigbee coordinator and gateway app.

This app replaces the SM-011 path for devices that will be reset and paired
again to a new ESP32-C6 Zigbee network.

Initial features:

- Forms a Zigbee coordinator network.
- Opens permit-join after formation/reboot.
- Detects newly joined On/Off lights.
- Stores discovered short address and endpoint in RAM.
- Provides a serial console to send On/Off/Toggle commands.

Serial commands:

- `help`
- `info`
- `permit [seconds]`
- `devices`
- `on <index>`
- `off <index>`
- `toggle <index>`
- `all on`
- `all off`
- `all toggle`

Build:

```powershell
cd apps/esp32c6_zigbee_gateway
idf.py set-target esp32c6
idf.py build
idf.py flash monitor
```

Pairing flow:

1. Flash and boot the ESP32-C6.
2. Wait until the log says the network is formed and open for joining.
3. Factory-reset the Zigbee lamp/node.
4. Watch for `New device commissioned` and `Found On/Off light`.
5. Use `devices` then `toggle 0`.
