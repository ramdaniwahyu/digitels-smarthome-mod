#include "protocol.h"
#include <EasyEspNow.h>
#include "../include/config.h"

std::vector<PeerNode> lcdList;
AES128 aes128;

void kirimStatusKeGateway() {
    if (lcdList.empty()) return;

    JsonDocument doc;
    JsonArray statusArray = doc.to<JsonArray>();

    for (int i = 0; i < jumlahPin; i++) {
        JsonObject pinStatus = statusArray.add<JsonObject>();
        pinStatus["p"] = pinDimmer[i];
        pinStatus["v"] = ledcRead(i);
    }

    String jsonString;
    serializeJson(doc, jsonString);

    size_t plain_size = jsonString.length() + 1;
    size_t total_size = plain_size + (16 - (plain_size % 16));
    static byte padded_buff[128];
    static byte cipher[128];
    memset(padded_buff, 0, 128);
    memcpy(padded_buff, jsonString.c_str(), plain_size);

    for (size_t i = plain_size; i < total_size; i++)
        padded_buff[i] = (byte)(total_size - plain_size);
    for (int i = 0; i < total_size; i += 16)
        aes128.encryptBlock(cipher + i, padded_buff + i);

    for (auto &node : lcdList) {
        esp_now_send(node.mac, cipher, total_size);
        delay(5);
    }
}