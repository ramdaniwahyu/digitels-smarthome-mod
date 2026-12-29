export function normalizeElectricityRoom(item = {}) {
  return {
    id: item.id || `${item.room_name || item.room || "room"}-${item.denah_room_name || item.sourceRoom || ""}-${item.meter_number || item.meter || ""}`,
    room_name: String(item.room_name ?? item.room ?? "").trim().toUpperCase(),
    denah_room_name: String(item.denah_room_name ?? item.sourceRoom ?? "").trim().toUpperCase(),
    meter_number: String(item.meter_number ?? item.meter ?? "").trim(),
    kwh_location: item.kwh_location ?? item.kwhLocation ?? "",
    ats_location: item.ats_location ?? item.atsLocation ?? "",
    remaining_kwh: item.remaining_kwh ?? item.remainingKwh ?? "",
    condition: item.condition ?? "",
    unit_type: item.unit_type ?? "",
    floor: item.floor ?? "",
  };
}

export function normalizeElectricityRooms(items) {
  return Array.isArray(items) ? items.map(normalizeElectricityRoom) : [];
}

export function parseElectricityRoomInput(value = "") {
  const seen = new Set();
  return String(value)
    .split(/[,\s]+/g)
    .map((item) => item.trim().toUpperCase())
    .filter((item) => {
      if (!item || seen.has(item)) return false;
      seen.add(item);
      return true;
    });
}

export function electricityRoomToken(value = "") {
  return String(value).trim().toUpperCase().replace(/\s*:\s*$/, "");
}

export function electricityUniqueRoomKey(room = {}) {
  return electricityRoomToken(room.room_name || room.denah_room_name || room.id);
}

export function uniqueElectricityRoomsByRoomNumber(items = []) {
  const seen = new Set();
  return normalizeElectricityRooms(items).filter((room) => {
    const key = electricityUniqueRoomKey(room);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const KWH_ZONE_ORDER = { DEPAN: 0, TENGAH: 1, BELAKANG: 2 };

// Urutan: zona (depan, tengah, belakang) -> nomor -> atas sebelum bawah; lokasi kosong/tidak dikenal di akhir.
export function electricityKwhLocationRank(location = "") {
  const match = String(location || "").trim().toUpperCase().match(/^(DEPAN|TENGAH|BELAKANG)\s*(\d+)?\s*(ATAS|BAWAH)?/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const [, zone, number, level] = match;
  return KWH_ZONE_ORDER[zone] * 10_000 + (Number(number) || 0) * 10 + (level === "BAWAH" ? 1 : 0);
}

export function compareElectricityRooms(a = {}, b = {}) {
  const byLocation = electricityKwhLocationRank(a.kwh_location) - electricityKwhLocationRank(b.kwh_location);
  if (byLocation) return byLocation;
  const aName = a.room_name || a.denah_room_name || a.meter_number || a.id || "";
  const bName = b.room_name || b.denah_room_name || b.meter_number || b.id || "";
  return String(aName).localeCompare(String(bName), undefined, { numeric: true, sensitivity: "base" });
}

function electricitySearchToken(value = "") {
  return String(value ?? "").trim().toUpperCase();
}

function electricityCompactToken(value = "") {
  return electricitySearchToken(value).replace(/[^A-Z0-9]/g, "");
}

function electricitySearchNeedles(query = "") {
  const token = electricitySearchToken(query);
  const compact = electricityCompactToken(token);
  const withoutRoomPrefix = electricitySearchToken(token.replace(/^ROOM\s+/i, ""));
  const needles = [token, withoutRoomPrefix, compact].filter(Boolean);
  return [...new Set(needles)];
}

function roomNameMatches(value = "", needles = []) {
  const token = electricitySearchToken(value);
  const compact = electricityCompactToken(value);
  if (!token && !compact) return false;
  return needles.some((needle) => {
    const compactNeedle = electricityCompactToken(needle);
    return token.includes(needle) || (compactNeedle && compact.includes(compactNeedle));
  });
}

function meterNumberMatches(value = "", query = "") {
  const meter = electricityCompactToken(value);
  const needle = electricityCompactToken(query);
  return Boolean(meter && needle && meter === needle);
}

export function electricityRoomSearchMatch(room = {}, query = "") {
  const needles = electricitySearchNeedles(query);
  if (!needles.length) return { matched: true, type: "empty" };

  if (roomNameMatches(room.room_name, needles)) return { matched: true, type: "room" };
  if (roomNameMatches(room.denah_room_name, needles)) return { matched: true, type: "denah" };
  if (meterNumberMatches(room.meter_number, query)) return { matched: true, type: "meter" };
  return { matched: false, type: "" };
}

function electricitySearchRank(room = {}, query = "", fallbackIndex = 0) {
  const needles = electricitySearchNeedles(query);
  if (!needles.length) return fallbackIndex;

  const roomName = electricitySearchToken(room.room_name);
  const denahName = electricitySearchToken(room.denah_room_name);
  const roomCompact = electricityCompactToken(room.room_name);
  const denahCompact = electricityCompactToken(room.denah_room_name);
  const match = electricityRoomSearchMatch(room, query);
  const exactRoom = needles.some((needle) => {
    const compactNeedle = electricityCompactToken(needle);
    return roomName === needle || denahName === needle || roomCompact === compactNeedle || denahCompact === compactNeedle;
  });
  const startsWithRoom = needles.some((needle) => {
    const compactNeedle = electricityCompactToken(needle);
    return roomName.startsWith(needle) || denahName.startsWith(needle) || roomCompact.startsWith(compactNeedle) || denahCompact.startsWith(compactNeedle);
  });

  if (exactRoom) return fallbackIndex / 1000;
  if (match.type === "meter") return 1_000 + fallbackIndex / 1000;
  if (startsWithRoom) return 2_000 + fallbackIndex / 1000;
  if (match.matched) return 3_000 + fallbackIndex / 1000;
  return 4_000 + fallbackIndex;
}

function electricityQueryTokens(query = "") {
  const tokens = String(query || "")
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter((token) => electricityCompactToken(token) && token.toUpperCase() !== "ROOM");
  return [...new Set(tokens.map((token) => token.toUpperCase()))];
}

export function filterElectricityRooms(rooms = [], query = "") {
  const needle = String(query || "").trim().toLowerCase();
  const source = uniqueElectricityRoomsByRoomNumber(rooms);
  if (!needle) return [...source].sort(compareElectricityRooms);

  const rankedMatches = (term) => source
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => electricityRoomSearchMatch(item, term).matched)
    .sort((a, b) => electricitySearchRank(a.item, term, a.index) - electricitySearchRank(b.item, term, b.index))
    .map(({ item }) => item);

  const tokens = electricityQueryTokens(needle);
  if (tokens.length <= 1) return rankedMatches(needle);

  const seen = new Set();
  const results = [];
  for (const item of rankedMatches(needle)) {
    seen.add(item);
    results.push(item);
  }
  for (const token of tokens) {
    for (const item of rankedMatches(token)) {
      if (seen.has(item)) continue;
      seen.add(item);
      results.push(item);
    }
  }
  return results;
}

export function resolveElectricityKwhDraftItems({ rooms = [], input = "", sorted = false } = {}) {
  const tokens = parseElectricityRoomInput(input);
  const uniqueRooms = uniqueElectricityRoomsByRoomNumber(rooms);
  const byName = new Map();
  uniqueRooms.forEach((room) => {
    const roomToken = electricityRoomToken(room.room_name);
    const denahToken = electricityRoomToken(room.denah_room_name);
    if (roomToken && !byName.has(roomToken)) byName.set(roomToken, room);
    if (denahToken && !byName.has(denahToken)) byName.set(denahToken, room);
  });
  const seenRooms = new Set();
  const items = tokens
    .map((token, index) => ({
      token,
      index,
      room: byName.get(token) || null,
    }))
    .filter((item) => {
      if (!item.room) return true;
      const key = electricityUniqueRoomKey(item.room);
      if (seenRooms.has(key)) return false;
      seenRooms.add(key);
      return true;
    });
  return sorted
    ? [...items].sort((a, b) => {
        if (a.room && b.room) return compareElectricityRooms(a.room, b.room) || a.index - b.index;
        if (a.room) return -1;
        if (b.room) return 1;
        return a.index - b.index;
      })
    : items;
}
