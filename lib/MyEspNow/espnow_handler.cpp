#include "espnow_handler.h"
#include "protocol.h"
#include "radio.h"
#include <Preferences.h>
#include "../include/config.h"

extern Preferences prefs;
extern uint32_t savedIDs[6];

void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame) {
    bool sudahAdaDiDaftar = false;
    for (auto &node : lcdList) {
        if (memcmp(node.mac, sender, 6) == 0) { sudahAdaDiDaftar = true; break; }
    }

    if (!sudahAdaDiDaftar) {
        PeerNode tamuBaru;
        memcpy(tamuBaru.mac, sender, 6);
        lcdList.push_back(tamuBaru);
        esp_now_peer_info_t peerInfo = {};
        memcpy(peerInfo.peer_addr, sender, 6);
        peerInfo.channel = wifiChannel;
        peerInfo.encrypt = false;
        esp_now_add_peer(&peerInfo);
    }

    static byte dec_padded[128];
    memset(dec_padded, 0, 128);
    for (size_t i = 0; i < len; i += 16) aes128.decryptBlock(dec_padded + i, data + i);

    JsonDocument doc;
    if (deserializeJson(doc, (char *)dec_padded) == DeserializationError::Ok) {
        if (!doc["p"].isNull() && !doc["v"].isNull()) {
            updateLampu(doc["p"], doc["v"]);
        }
        else if (doc["pair_cmd"] == "start") {
            int pinTarget = doc["target_pin"];
            for (int i = 0; i < jumlahPin; i++) {
                if (pinDimmer[i] == pinTarget) {
                    pairingTarget = i; isPairingMode = true; pairingTimeout = millis() + 20000;
                    updateLampu(pinTarget, 255, false); delay(200); updateLampu(pinTarget, 0, false);
                    break;
                }
            }
        }
        else if (doc["cmd"] == "reset") {
            ESP.restart();
        }
        // ... (Logika lainnya bisa dimasukkan di sini)
    }
}