#ifndef PROTOCOL_H
#define PROTOCOL_H

#include <Arduino.h>
#include <AES.h>
#include <ArduinoJson.h>
#include <vector>

struct PeerNode {
    uint8_t mac[6];
};

extern std::vector<PeerNode> lcdList;
extern AES128 aes128;

void kirimStatusKeGateway();
#endif