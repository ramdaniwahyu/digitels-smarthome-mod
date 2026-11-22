// Katalog lampu per tipe unit (1BR / 2BR).
//
// WAJIB selalu sinkron dengan firmware: components/common_protocol/lamp_catalog.c
// Firmware adalah sumber kebenaran metadata protokol. Katalog ini menjadi
// fallback sebelum katalog gateway/PocketBase diterima.
//
// Struktur entri:
//   id     -> lamp_id pada firmware (index array s_lamp_catalog)
//   name   -> nama tampilan
//   alias  -> alias pendek yang dipakai untuk publish/subscribe MQTT
//   group  -> group_id pada firmware
//   order  -> urutan navigasi pada firmware (s_active_lamp_order)

export const DEFAULT_PROFILE_ID = "2BR";

const PROFILE_1BR = {
  id: "1BR",
  label: "1 Bedroom",
  groups: ["Living Room", "Kitchen", "Balcony", "Bathroom", "Bedroom"],
  lamps: [
    // === KITCHEN (Group 1) ===
    { id: 0, name: "Kitchen Wall", alias: "KitWall", group: 1, order: 0 },
    { id: 15, name: "Kitchen Ceiling", alias: "KitCeil", group: 1, order: 1 },
    { id: 1, name: "Symphony Kitchen", alias: "KitSymphony", group: 1, order: 2 },
    { id: 2, name: "Kitchen Pendant", alias: "KitPend", group: 1, order: 3 },

    // === LIVING (Group 0) ===
    { id: 3, name: "Living Track", alias: "LivTrack", group: 0, order: 4 },
    { id: 4, name: "Living Ceiling", alias: "LivCeil", group: 0, order: 5 },
    { id: 5, name: "Living Wall", alias: "LivWall", group: 0, order: 6 },

    // === BEDROOM (Group 4) ===
    { id: 6, name: "Bedroom Track", alias: "BedTrack", group: 4, order: 7 },
    { id: 8, name: "Bedroom Head", alias: "BedHead", group: 4, order: 8 },
    { id: 7, name: "Bedroom Wall", alias: "BedWall", group: 4, order: 9 },
    { id: 9, name: "Symphony Bedroom", alias: "SymphonyBedroom", group: 4, order: 10 },

    // === BATHROOM (Group 3) ===
    { id: 10, name: "Bathroom Ceiling", alias: "BathCeil", group: 3, order: 11 },
    { id: 12, name: "Bathroom Blurry Glass", alias: "BathBlur", group: 3, order: 12 },
    { id: 11, name: "Bathroom Wall", alias: "BathWall", group: 3, order: 13 },

    // === BALCONY (Group 2) ===
    { id: 13, name: "Balcony Ceiling", alias: "BalCeil", group: 2, order: 14 },
    { id: 14, name: "Balcony Storage", alias: "BalStor", group: 2, order: 15 },
  ],
};

const PROFILE_2BR = {
  id: "2BR",
  label: "2 Bedroom",
  groups: ["Living", "Kitchen", "Balkon", "M.Bath", "M.Bed", "G.Bath", "G.Bed"],
  lamps: [
    // === LIVING (Group 0) ===
    { id: 0, name: "Entrance", alias: "Entrance", group: 0, order: 0 },
    { id: 1, name: "Living Track", alias: "LivTrack", group: 0, order: 1 },
    { id: 2, name: "Living Ceiling", alias: "LivCeil", group: 0, order: 2 },
    { id: 3, name: "Living Wall", alias: "LivWall", group: 0, order: 3 },
    { id: 4, name: "Symphony Living", alias: "SymphonyLiving", group: 0, order: 4 },

    // === KITCHEN / DINING (Group 1) ===
    { id: 5, name: "Living Dining", alias: "LivDine", group: 1, order: 5 },
    { id: 6, name: "Kitchen Track Dining", alias: "KitTrackDining", group: 1, order: 6 },
    { id: 7, name: "Kitchen Pendant", alias: "KitPend", group: 1, order: 7 },
    { id: 8, name: "Kitchen Ceiling", alias: "KitCeil", group: 1, order: 8 },
    { id: 9, name: "Kitchen Wall", alias: "KitWall", group: 1, order: 9 },

    // === BALKON (Group 2) ===
    { id: 10, name: "Balkon Ceiling", alias: "BalCeil", group: 2, order: 10 },
    { id: 11, name: "Balkon Storage", alias: "BalStor", group: 2, order: 11 },

    // === MASTER BATH (Group 3) ===
    { id: 12, name: "Master Bath Ceiling", alias: "MBathCeil", group: 3, order: 12 },
    { id: 13, name: "Master Bath Wall", alias: "MBathWall", group: 3, order: 13 },
    { id: 14, name: "Master Bath Blur", alias: "MBathBlur", group: 3, order: 14 },

    // === MASTER BEDROOM (Group 4) ===
    { id: 15, name: "Master Bedroom Ceiling", alias: "MBedCeil", group: 4, order: 15 },
    { id: 16, name: "Master Bedroom Track", alias: "MBedTrack", group: 4, order: 16 },
    { id: 17, name: "Master Bedroom Wall", alias: "MBedWall", group: 4, order: 17 },
    { id: 18, name: "Master Bedroom Head", alias: "MBedHead", group: 4, order: 18 },
    { id: 19, name: "Symphony Master Bedroom", alias: "SymphonyMasterBedroom", group: 4, order: 19 },

    // === GUEST BATH (Group 5) ===
    { id: 20, name: "Guest Bath Ceiling", alias: "GBathCeil", group: 5, order: 20 },
    { id: 21, name: "Guest Bath Wall", alias: "GBathWall", group: 5, order: 21 },
    { id: 22, name: "Guest Bath Blur", alias: "GBathBlur", group: 5, order: 22 },

    // === GUEST BEDROOM (Group 6) ===
    { id: 23, name: "Guest Bedroom Ceiling", alias: "GBedCeil", group: 6, order: 23 },
    { id: 24, name: "Guest Bedroom Track", alias: "GBedTrack", group: 6, order: 24 },
    { id: 25, name: "Guest Bedroom Wall", alias: "GBedWall", group: 6, order: 25 },
    { id: 26, name: "Guest Bedroom Head", alias: "GBedHead", group: 6, order: 26 },
    { id: 27, name: "Symphony Guest Bedroom", alias: "SymphonyGuestBedroom", group: 6, order: 27 },
  ],
};

export const LAMP_PROFILES = {
  "1BR": PROFILE_1BR,
  "2BR": PROFILE_2BR,
};

// Normalisasi input bebas ("1 br", "1BR", "2 Bedroom", "PENTHOUSE", ...) -> id profil.
export function normalizeProfileId(value = "") {
  const raw = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  if (raw === "1BR" || raw === "1BEDROOM" || raw === "1") return "1BR";
  if (raw === "2BR" || raw === "2BEDROOM" || raw === "2") return "2BR";
  return DEFAULT_PROFILE_ID;
}

// Tipe unit pada data inventaris -> profil katalog lampu yang dipakai.
export function profileForUnitType(unitType = "") {
  const raw = String(unitType || "").trim().toUpperCase().replace(/\s+/g, "");
  if (raw === "PENTHOUSE") return DEFAULT_PROFILE_ID;
  return normalizeProfileId(raw);
}

export function profileLamps(profileId = DEFAULT_PROFILE_ID) {
  const profile = LAMP_PROFILES[normalizeProfileId(profileId)] || LAMP_PROFILES[DEFAULT_PROFILE_ID];
  // Urutan tampilan: kelompokkan per group, di dalam group ikut urutan navigasi firmware.
  return [...profile.lamps].sort(
    (a, b) => a.group - b.group || a.order - b.order || a.id - b.id
  );
}

export function profileGroups(profileId = DEFAULT_PROFILE_ID) {
  const profile = LAMP_PROFILES[normalizeProfileId(profileId)] || LAMP_PROFILES[DEFAULT_PROFILE_ID];
  return [...profile.groups];
}

export function profileLampCount(profileId = DEFAULT_PROFILE_ID) {
  return profileLamps(profileId).length;
}

export function profileGroupCount(profileId = DEFAULT_PROFILE_ID) {
  return profileGroups(profileId).length;
}
