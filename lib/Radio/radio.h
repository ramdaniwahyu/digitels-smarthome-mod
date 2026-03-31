#ifndef RADIO_H
#define RADIO_H

#include <Arduino.h>

extern bool isPairingMode;
extern int pairingTarget;
extern uint32_t pairingTimeout;

void updateLampu(int targetPin, int value, bool feedback = true);
void toggleLampu(int targetPin);
void RF_Core0_Task(void *pvParameters);
#endif