#ifndef ESPNOW_HANDLER_H
#define ESPNOW_HANDLER_H

#include <EasyEspNow.h>

void onEspNowRecv(const uint8_t *sender, const uint8_t *data, int len, espnow_frame_recv_info_t *frame);
#endif