# Shympony Gateway

Experimental ESP32 app for discovering the host protocol exposed by a ZYZBP008
(SM-011) Zigbee 3.0 module.

The ESP32 does not speak Zigbee directly through this app. It talks to the
SM-011 over UART and helps discover which host commands the current SM-011
firmware accepts.

Default wiring:

- ESP32 GPIO17 -> SM-011 UART RX
- ESP32 GPIO16 -> SM-011 UART TX
- Common GND
- SM-011 powered at the voltage required by the module/carrier board

Default UART:

- UART2
- 115200 baud
- 8 data bits, no parity, 1 stop bit

Power latch:

- GPIO14 sends a 5 ms pulse every 1000 ms as an external watchdog/keep-alive
  signal.
- GPIO0 is driven high at boot to hold the board power latch on.
- If your board revision uses an active-low latch, change
  `SHYMPONY_POWER_LATCH_ACTIVE_LEVEL` in `main/app_main.c` to `0`.
- GPIO0 is an ESP32 boot strap pin. Keep the normal flash/boot circuit intact;
  this firmware only drives it after the chip has booted.
- If the board still resets, measure GPIO14 with a scope or logic analyzer. The
  LED labeled ESP32 watchdog may be very dim or barely visible because the pulse
  is intentionally short.

Serial prompt commands from the ESP32 USB console:

- `help`
- `baud 9600` changes the SM-011 UART baudrate
- `pins 17 16` changes the UART TX/RX pins at runtime
- `level` prints the current UART/power/watchdog GPIO levels
- `smstat` prints SM-011 frame counters and the last valid frame
- `smecho` echoes the last valid SM-011 frame exactly
- `smquery` sends a candidate SM-011 status/query frame
- `smq 0` sends one SM-011 query variant
- `smscan` sends SM-011 query variants 0 through 6
- `smreq 0x01 0x02` sends a generic SM-011 request
- `smsend 0x01 0x00 0x02 0x00` builds a custom SM-011 frame
- `smsubscan 0x01 0x00 0x10` scans sub values for one command ID
- `smcmdscan 0x00 0x10 0x02` scans command IDs with the same first payload byte
- `smp0scan 0x00 0x00 0x10` scans first payload values for one command ID
- `smp1scan 0x00 0x00 0x00 0x10` scans second payload values
- `smp2scan 0x00 0x00 0x00 0x00 0x10` scans third payload values
- `ashparse 1` enables legacy ASH parser logs, disabled by default
- `wake` sends the Silicon Labs ASH wake byte `FF`
- `can` sends the Silicon Labs ASH cancel byte `1A`
- `rst` sends the Silicon Labs ASH reset frame `C0 38 BC 7E`
- `probe` sends the current safe discovery sequence
- `scan` probes common baudrates
- `hex 1A` sends raw bytes
- `frame FE 0D 01 80 ...` sends an SM-011 candidate frame and appends the XOR
  checksum automatically
- `str text` sends raw ASCII text

If the module replies after `rst` with an ASH RSTACK frame, the firmware may
expose a Silicon Labs NCP/EZSP style host protocol. If there is no reply, check
wiring, baudrate, boot mode, and whether the installed SM-011 firmware exposes
a host UART protocol at all.

If the monitor prints `E BOD:` or `Brownout detector was triggered`, fix power
before continuing. Use a stable 3.3 V supply with enough current for the ESP32
and SM-011, common ground, short wiring, and decoupling close to the module.
