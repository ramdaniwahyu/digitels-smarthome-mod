# Context for LCD Pure Nextion OTA Project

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
