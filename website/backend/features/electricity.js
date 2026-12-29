function roomSlug(name) {
  return String(name || "room")
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "") || "room";
}

export function electricityRoomId(room) {
  return roomSlug(`${room.room_name || "room"}-${room.denah_room_name || ""}-${room.meter_number || ""}`);
}

export function normalizeElectricityRoom(input = {}) {
  const roomName = String(input.room_name ?? input.room ?? "").trim().toUpperCase();
  const denahRoomName = String(input.denah_room_name ?? input.sourceRoom ?? "").trim().toUpperCase();
  const meterNumber = String(input.meter_number ?? input.meter ?? "").trim();
  const room = {
    id: input.id || input.local_id || "",
    room_name: roomName,
    denah_room_name: denahRoomName,
    meter_number: meterNumber,
    kwh_location: String(input.kwh_location ?? input.kwhLocation ?? "").trim(),
    ats_location: String(input.ats_location ?? input.atsLocation ?? "").trim(),
    remaining_kwh: String(input.remaining_kwh ?? input.remainingKwh ?? "").trim(),
    condition: String(input.condition ?? "").trim(),
    unit_type: String(input.unit_type ?? "").trim(),
    floor: String(input.floor ?? "").trim(),
  };
  room.id = room.id || electricityRoomId(room);
  return room;
}

export function electricityRoomToRecord(room) {
  return {
    local_id: room.id,
    kwh_room_name: room.room_name,
    kwh_denah_name: room.denah_room_name,
    meter_number: room.meter_number,
    kwh_location: room.kwh_location,
    ats_location: room.ats_location,
    remaining_kwh: room.remaining_kwh,
    condition: room.condition,
    unit_label: room.unit_type,
    floor: room.floor,
  };
}

export const ELECTRICITY_CLEARED_RECORD = Object.fromEntries(
  Object.keys(electricityRoomToRecord({})).filter((key) => key !== "local_id").map((key) => [key, ""]),
);

export function recordToElectricityRoom(record) {
  return normalizeElectricityRoom({
    id: record.local_id || record.id,
    room_name: record.kwh_room_name,
    denah_room_name: record.kwh_denah_name,
    meter_number: record.meter_number,
    kwh_location: record.kwh_location,
    ats_location: record.ats_location,
    remaining_kwh: record.remaining_kwh,
    condition: record.condition,
    unit_type: record.unit_label,
    floor: record.floor,
  });
}
