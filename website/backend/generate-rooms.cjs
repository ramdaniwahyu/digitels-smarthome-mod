const { randomBytes } = require('crypto');
const fs = require('fs');

// Parse the pasted data - 2 format room names
const data = `2111 / A215
2109 / A211
2107 / A209
2108 / A206
2102 / A202
3112 / A312
3109 / A309
3102 / A302
2116 / A212
2112 / A210
2106 / A206A
2103 / A205
2101 / A201
3110 / A310
3103 / A303
3101 / A301
3216 / B316
3210 / B310
3203 / B303
3201 / B301
1111 / A111
1110 / A110A
1107 / A107
1102 / A102
3212 / B312
3209 / B309
3202 / B302
G101 / AG01
1112 / A110B
1109 / A109
1103 / A103
1101 / A101
1218 / B112
1211 / B111
1209 / B109
1207 / B107
1203 / B103
1201 / B101
2216 / B212
2212 / B210
2210 / B208
2202 / B202A
G201 / BG01
1216 / B110
1212 / B108
B106A / B106A
1202 / B102A
2211 / B215
2209 / B211
2207 / B209
2203 / B205
2201 / B201
3507 / D305B
3510 / D308B
3506 / D306
3502 / D302
1302 / C102
2606 / E206
3312 / C312
3309 / C309
3302 / C302
3505 / D305A
3508 / D308A
3503 / D303
1303 / C103
1301 / C101
3501 / D301
3310 / C310
3303 / C303
3301 / C301
1309 / C107B
2305 / C205A
2302 / C202
1307 / C107A
1308 / C106B
3518 / D312
3512 / D310A
2307 / C205B
2303 / C203
2301 / C201
3603 / E303
3601 / E301
3516 / D310B
1306 / C106A
2603 / E203
2601 / E201
1311 / C109
2511 / D207B
2506 / D206
2505 / D205A
2502 / D202
2316 / C212
2311 / C209
2308 / C208A
2602 / E202
2512 / D212
1312 / C108B
2509 / D207A
2507 / D205B
2503 / D203
2501 / D201
2312 / C210
2310 / C208B
1310 / C108A
3306 / C306
3308 / C308
3602 / E302
2306 / C206
2508 / D208
2605 / E205
1509 / D107
1605 / E105
G505 / DG05
3305 / C305
3307 / C307
3509 / D307
3605 / E305
2309 / C207
2510 / D210
1305 / C105
1512 / D110
3106 / A306
3108 / A308
2105 / A207
1105 / A105
1108 / A108
3206 / B306
3208 / B308
2208 / B206
1206 / B102
G508 / DG08
G108 / AG08
G208 / BG08
3105 / A305
3107 / A307
G207 / BG09
2110 / A208
1106 / A106
3205 / B305
3207 / B307
2206 / B202
2205 / B207
1205 / B105
G106 / AG06
G206 / BG06
G305 / CG05A
G301 / CG01
1603 / E103
1601 / E101
1507 / D105B
1510 / D108B
1506 / D106
1502 / D102
G307 / CG05B
G303 / CG03
1606 / E106
1602 / E102
1516 / D112
1505 / D105A
1508 / D108A
1503 / D103
1501 / D101
G203 / BG05
G210 / BG10
G212 / BG12
G216 / BG16
G218 / BG18
G102 / AG02
G107 / AG07
G111 / AG11
G110 / AG10A
1210 / B108A
1208 / B106
1316 / C110
G603 / EG03
G601 / EG01
G512 / DG10B
G509 / DG07B
G506 / DG06
G502 / DG02
G318 / CG12
G311 / CG09
G310 / CG08A
G306 / CG06A
G202 / BG02
G205 / BG07
G209 / BG11
G211 / BG15
G215 / BG17
G103 / AG03
G105 / AG05
G109 / AG09
G115 / AG15
G112 / AG10B
1318 / C112
G302 / CG02
G606 / EG06
G602 / EG02
G516 / DG12
G510 / DG10A
G507 / DG07A
G503 / DG03
G501 / DG01
G316 / CG10
G312 / CG08B
G308 / CG06B
G309 / CG07`;

// Parse electricity.json to get meter_number
const electricity = JSON.parse(fs.readFileSync('./data/electricity.json', 'utf8'));
const meterMap = {};
electricity.forEach(e => {
  // Key by room_name (long format) to get meter_number
  meterMap[e.room_name.toUpperCase()] = e.meter_number;
});

// Parse room data
const lines = data.trim().split('\n');
const rooms = lines.map(line => {
  const parts = line.split('/').map(p => p.trim());
  return {
    room_short: parts[0],  // Format pendek (2111)
    room_name: parts[1]     // Format panjang (A215)
  };
});

// Create rooms with meter_id from electricity.json
const roomsWithMeter = rooms.map(room => {
  const meter_id = meterMap[room.room_name.toUpperCase()] || "";
  return {
    room_name: room.room_name,      // A215
    room_short: room.room_short,    // 2111
    meter_id: meter_id,             // dari electricity.json
    aes_key: randomBytes(16).toString('hex').toUpperCase()
  };
});

// Write to rooms.json
fs.writeFileSync('./data/rooms.json', JSON.stringify(roomsWithMeter, null, 2));

console.log('Generated', roomsWithMeter.length, 'rooms');
console.log('\nSample rooms with meter_id:');
roomsWithMeter.slice(0, 5).forEach(r => {
  console.log(`  ${r.room_name} / ${r.room_short} -> Meter: ${r.meter_id || 'TIDAK ADA'}`);
});

// Count rooms with meter_id
const withMeter = roomsWithMeter.filter(r => r.meter_id).length;
const withoutMeter = roomsWithMeter.filter(r => !r.meter_id).length;
console.log(`\nRooms with meter_id: ${withMeter}`);
console.log(`Rooms without meter_id: ${withoutMeter}`);
