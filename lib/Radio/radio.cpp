#include "radio.h"
#include "protocol.h"
#include <Preferences.h>
#include "RcSwitchReceiver.hpp"
#include "../include/config.h"

uint32_t savedIDs[6];
uint32_t masterID = 0;
bool isPairingMode = false;
int pairingTarget = -1;
uint32_t pairingTimeout = 0;
uint32_t lastRFTime = 0;
uint32_t lastRFValue = 0;

extern Preferences prefs;

void updateLampu(int targetPin, int value, bool feedback) {
    for (int i = 0; i < jumlahPin; i++) {
        if (pinDimmer[i] == targetPin) {
            ledcWrite(i, constrain(value, 0, 255));
            if (feedback) kirimStatusKeGateway();
            return;
        }
    }
}

void toggleLampu(int targetPin) {
    for (int i = 0; i < jumlahPin; i++) {
        if (pinDimmer[i] == targetPin) {
            int nextVal = (ledcRead(i) > 0) ? 0 : 255;
            updateLampu(targetPin, nextVal);
            return;
        }
    }
}

void handleRFData(uint32_t val) {
    if (val == lastRFValue && (millis() - lastRFTime < RF_DEBOUNCE)) return;

    if (isPairingMode) {
        prefs.begin("rf_ids", false);
        if (pairingTarget < jumlahPin) {
            char k[10]; sprintf(k, "id%d", pairingTarget);
            prefs.putUInt(k, val);
            savedIDs[pairingTarget] = val;
        } else {
            prefs.putUInt("idM", val);
            masterID = val;
        }
        prefs.end();
        isPairingMode = false;
        digitalWrite(STATUS_LED_PIN, LOW);
    } else if (val != 0) {
        bool matched = false;
        if (val == masterID) {
            for (int i = 0; i < jumlahPin; i++) toggleLampu(pinDimmer[i]);
            matched = true;
        } else {
            for (int i = 0; i < jumlahPin; i++) {
                if (val == savedIDs[i]) {
                    toggleLampu(pinDimmer[i]);
                    matched = true;
                    break;
                }
            }
        }
        if (matched) { lastRFTime = millis(); lastRFValue = val; }
    }
}

void RF_Core0_Task(void *pvParameters) {
    rcSwitchReceiver.begin(rxProtocolTable.toTimingSpecTable());
    for (;;) {
        static uint32_t pressStart = 0;
        static int clicks = 0;
        static uint32_t lastClick = 0;

        if (digitalRead(PAIR_BUTTON_PIN) == LOW) {
            if (pressStart == 0) pressStart = millis();
        } else if (pressStart != 0) {
            uint32_t dur = millis() - pressStart;
            pressStart = 0;
            if (dur > 5000) { pairingTarget = 6; isPairingMode = true; pairingTimeout = millis() + 15000; }
            else if (dur > 50) { clicks++; lastClick = millis(); }
        }

        if (clicks > 0 && millis() - lastClick > 500) {
            if (clicks <= jumlahPin) { pairingTarget = clicks - 1; isPairingMode = true; pairingTimeout = millis() + 15000; }
            clicks = 0;
        }

        if (rcSwitchReceiver.available()) {
            handleRFData(rcSwitchReceiver.receivedValue());
            rcSwitchReceiver.resetAvailable();
        }

        if (isPairingMode) {
            digitalWrite(STATUS_LED_PIN, (millis() / 150) % 2);
            if (millis() > pairingTimeout) isPairingMode = false;
        }
        vTaskDelay(pdMS_TO_TICKS(1));
    }
}