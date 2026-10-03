import "./styles.css";
import { TUS_WORKBOOKS } from "./tusWorkbookData.js";
import {
  electricityPositionScore,
  normalizeElectricityRoom,
  normalizeElectricityRooms,
  parseElectricityRoomInput,
  resolveElectricityKwhDraftItems,
  uniqueElectricityRoomsByRoomNumber,
} from "./features/electricity.js";
import { renderElectricityPage } from "./features/electricityPage.js";
import { renderTusDatabasePage } from "./features/tusDatabasePage.js";
const STORAGE_KEY = "engineeringTus.state.v1";
const AUTH_STORAGE_KEY = "engineeringTus.authToken.v1";
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const MAX_LANDING_IMAGE_BYTES = 1024 * 1024;
const DEFAULT_BROKER_URL = "mqtt://engineering:engineering2026@172.16.0.75:1883";
const LANDING_SLIDES = [
  {
    image: "https://images.unsplash.com/photo-1486406146926-c627a92ad1ab?auto=format&fit=crop&w=1800&q=82",
    title: "Building Operation Center",
    text: "Monitoring ruang, perangkat, dan kesiapan operasional dalam satu portal engineering.",
  },
  {
    image: "https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&fit=crop&w=1800&q=82",
    title: "Coordinated Field Work",
    text: "Jadwal, overhandle, dan eskalasi kerja dibuat mudah dibaca oleh tim lapangan.",
  },
  {
    image: "https://images.unsplash.com/photo-1581092160562-40aa08e78837?auto=format&fit=crop&w=1800&q=82",
    title: "Engineering Reliability",
    text: "Smart room, MQTT, OTA, dan database room tetap berada di area aman setelah login.",
  },
];

const LANDING_HANDOVERS = [
  ["08:00", "Panel D Tower", "Cek status breaker, suhu panel, dan catat temuan abnormal."],
  ["10:30", "Smart Room D107", "Verifikasi gateway online, lamp mapping, dan respon channel fisik."],
  ["14:00", "Public Area", "Follow up laporan lampu, sensor, dan koordinasi material pengganti."],
  ["17:00", "Shift Closing", "Serahkan catatan pending, prioritas besok, dan kondisi kritikal."],
];

const LANDING_CONTACTS = [
  ["Building Management", "Koordinasi tenant, akses area, approval pekerjaan, dan laporan prioritas.", "domain"],
  ["Supervisor Engineering", "Validasi teknis, pembagian manpower, eskalasi gangguan, dan inspeksi hasil.", "engineering"],
  ["Staff Engineering", "Eksekusi lapangan, monitoring perangkat, dokumentasi temuan, dan closing tiket.", "badge"],
];

const DEFAULT_LANDING_CONTENT = {
  slides: LANDING_SLIDES,
  schedule: {
    title: "Informasi jadwal operasional hari ini",
    text: "Area ini disiapkan untuk poster jadwal, pengumuman kerja, atau informasi visual dari tim engineering.",
    image: "https://images.unsplash.com/photo-1517048676732-d65bc937f952?auto=format&fit=crop&w=2200&q=82",
  },
  handovers: LANDING_HANDOVERS.map(([time, title, text]) => ({ time, title, text })),
  teamImage: "https://images.unsplash.com/photo-1556761175-b413da4baf72?auto=format&fit=crop&w=1400&q=82",
  team: LANDING_CONTACTS.map(([role, text, iconName]) => ({ role, name: role, text, image: "", icon: iconName })),
};

const groups = ["Living", "Kitchen", "Balkon", "M.Bath", "M.Bed", "G.Bath", "G.Bed"];
const roles = ["dimmer", "relay", "lcd"];
const LAMP_DEFINITIONS = [
  // === LIVING (Group 0) ===
  { id: 0,  name: "Entrance",                group: 0, alias: "Entrance" },
  { id: 1,  name: "Living Track",            group: 0, alias: "LivTrack" },
  { id: 2,  name: "Living Ceiling",          group: 0, alias: "LivCeil" },
  { id: 3,  name: "Living Wall",             group: 0, alias: "LivWall" },
  { id: 4,  name: "Symphony Living",         group: 0, alias: "SymphonyLiving" },

  // === KITCHEN / DINING (Group 1) ===
  { id: 5,  name: "Living Dining",           group: 1, alias: "LivDine" },
  { id: 6,  name: "Kitchen Track Dining",    group: 1, alias: "KitTrackDining" },
  { id: 7,  name: "Kitchen Pendant",          group: 1, alias: "KitPend" },
  { id: 8,  name: "Kitchen Ceiling",          group: 1, alias: "KitCeil" },
  { id: 9,  name: "Kitchen Wall",             group: 1, alias: "KitWall" },

  // === BALKON (Group 2) ===
  { id: 10, name: "Balkon Ceiling",          group: 2, alias: "BalCeil" },
  { id: 11, name: "Balkon Storage",          group: 2, alias: "BalStor" },

  // === MASTER BATH (Group 3) ===
  { id: 12, name: "Master Bath Ceiling",     group: 3, alias: "MBathCeil" },
  { id: 13, name: "Master Bath Wall",         group: 3, alias: "MBathWall" },
  { id: 14, name: "Master Bath Blur",         group: 3, alias: "MBathBlur" },

  // === MASTER BEDROOM (Group 4) ===
  { id: 15, name: "Master Bedroom Ceiling",   group: 4, alias: "MBedCeil" },
  { id: 16, name: "Master Bedroom Track",      group: 4, alias: "MBedTrack" },
  { id: 17, name: "Master Bedroom Wall",      group: 4, alias: "MBedWall" },
  { id: 18, name: "Master Bedroom Head",      group: 4, alias: "MBedHead" },
  { id: 19, name: "Symphony Master Bedroom",  group: 4, alias: "SymphonyMasterBedroom" },

  // === GUEST BATH (Group 5) ===
  { id: 20, name: "Guest Bath Ceiling",       group: 5, alias: "GBathCeil" },
  { id: 21, name: "Guest Bath Wall",         group: 5, alias: "GBathWall" },
  { id: 22, name: "Guest Bath Blur",         group: 5, alias: "GBathBlur" },

  // === GUEST BEDROOM (Group 6) ===
  { id: 23, name: "Guest Bedroom Ceiling",    group: 6, alias: "GBedCeil" },
  { id: 24, name: "Guest Bedroom Track",      group: 6, alias: "GBedTrack" },
  { id: 25, name: "Guest Bedroom Wall",       group: 6, alias: "GBedWall" },
  { id: 26, name: "Guest Bedroom Head",      group: 6, alias: "GBedHead" },
  { id: 27, name: "Symphony Guest Bedroom",  group: 6, alias: "SymphonyGuestBedroom" },
];

const defaultState = {
  view: "landing",
  loggedIn: false,
  connection: "offline",
  pbStatus: "local",
  pbMessage: "JSON lokal",
  selectedRoomId: "",
  brokerUrl: DEFAULT_BROKER_URL,
  rooms: [],
  dbRooms: [], // Local room database from rooms.json
  lamps: createDefaultLamps(),
  rf: Array.from({ length: 8 }, (_, slot) => ({
    slot,
    code: "",
    targetType: 1,
    targetId: slot,
    value: 254,
    mode: 1,
  })),
  logs: [],
  selectedCommandLamp: "LivTrack",
  selectedMappingLamp: "LivTrack",
  mappingDraft: {
    role: "dimmer",
    node: 1,
    pin: 0,
    group: 0,
  },
  mappingMultiChannels: "0,1,2,3",
  pendingMappingLamp: "",
  pendingMappingSince: 0,
  commandAcks: {},
  lastHeartbeat: null,
  lastOtaStatus: null,
  lastMappingResponse: null,
  otaUrls: {
    gateway: "",
    dimmer: "",
    relay: "",
    lcd: "",
    nextion_a: "",
    nextion_b: "",
  },
  roomPresence: {},
  roomLampStates: {}, // Store lamp states per room: { roomId: { lampId: { value, name, alias } } }
  landingContent: DEFAULT_LANDING_CONTENT,
  electricityRooms: [],
  lampMappings: [], // Store lamp mappings for all rooms
  liveControl: {
    role: "dimmer",
    node: 1,
    channel: 0,
    multiChannels: "0,2",
  },
  electricityQuery: "",
  electricityAdminPage: 1,
  electricityKwhInput: "",
  electricityKwhSorted: false,
  tusTab: "tools",
  tusSheet: "",
  tusQuery: "",
  tusEditRow: "",
  authError: "",
  authNotice: "",
  currentUser: null,
  users: [],
  gateways: [],
  setupRequired: false,
};

let state = loadState();
localStorage.removeItem(AUTH_STORAGE_KEY);
let authToken = sessionStorage.getItem(AUTH_STORAGE_KEY) || "";
let backendPollTimer = null;
let heartbeatDisplayTimer = null;

// Update heartbeat display - icon jantung berdenyut (room-specific)
function updateHeartbeatDisplay() {
  // Update header heartbeat icon
  const headerHeartIcon = document.getElementById("header-heartbeat-icon");

  if (headerHeartIcon) {
    headerHeartIcon.classList.remove("heartbeat-alive", "heartbeat-pulse", "heartbeat-fresh", "heartbeat-normal", "heartbeat-medium", "heartbeat-old", "heartbeat-offline");

    // Check room-specific online status
    const room = activeRoom();
    const roomPresence = state.roomPresence || {};
    const selectedRoomPresence = roomPresence[room?.id];
    const seenAt = selectedRoomPresence?.received_at || 0;
    const GATEWAY_ONLINE_TTL_MS = 30000;
    const isRoomOnline = room && (Date.now() - seenAt <= GATEWAY_ONLINE_TTL_MS);

    if (!isRoomOnline) {
      headerHeartIcon.classList.add("heartbeat-offline");
    } else {
      const age = Date.now() - seenAt;
      const ageSec = Math.round(age / 1000);
      headerHeartIcon.classList.add("heartbeat-alive");
      if (ageSec > 30) {
        headerHeartIcon.classList.add("heartbeat-old");
      } else if (ageSec > 10) {
        headerHeartIcon.classList.add("heartbeat-medium");
      } else if (ageSec > 5) {
        headerHeartIcon.classList.add("heartbeat-normal");
      } else {
        headerHeartIcon.classList.add("heartbeat-fresh");
      }
    }
  }
}

if (authToken) {
  state.loggedIn = true;
} else if (!["landing", "electricity", "tus-database", "login", "register", "setup"].includes(state.view)) {
  state.loggedIn = false;
  state.currentUser = null;
  state.view = "landing";
} else {
  state.loggedIn = false;
  state.currentUser = null;
}

function loadState() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return normalizeBrokerState(stored ? { ...defaultState, ...stored } : defaultState);
  } catch {
    return normalizeBrokerState(defaultState);
  }
}

function normalizeBrokerUrl(url) {
  if (!url) return DEFAULT_BROKER_URL;
  return url.includes("broker.hivemq.com") ? DEFAULT_BROKER_URL : url;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeBrokerState(nextState) {
  const lamps = mergeLampState(nextState.lamps);
  const rooms = Array.isArray(nextState.rooms) ? nextState.rooms.filter((room) => !isLegacyDefaultRoom(room)) : [];
  return {
    ...nextState,
    brokerUrl: normalizeBrokerUrl(nextState.brokerUrl),
    rooms: rooms.map((room) => ({
      ...room,
      broker_url: normalizeBrokerUrl(room.broker_url),
      lamp_count: Math.max(Number(room.lamp_count ?? 0), lamps.length),
    })),
    lamps,
    selectedCommandLamp: nextState.selectedCommandLamp ?? lamps[0]?.alias ?? "",
    selectedMappingLamp: nextState.selectedMappingLamp ?? lamps[0]?.alias ?? "",
    mappingDraft: {
      ...defaultState.mappingDraft,
      ...(nextState.mappingDraft ?? {}),
    },
    mappingMultiChannels: nextState.mappingMultiChannels ?? defaultState.mappingMultiChannels,
    pendingMappingLamp: nextState.pendingMappingLamp ?? "",
    pendingMappingSince: Number(nextState.pendingMappingSince ?? 0),
    commandAcks: nextState.commandAcks ?? {},
    lastOtaStatus: nextState.lastOtaStatus ?? null,
    lastMappingResponse: nextState.lastMappingResponse ?? null,
    otaUrls: {
      ...defaultState.otaUrls,
      ...(nextState.otaUrls ?? {}),
    },
    roomPresence: nextState.roomPresence ?? {},
    landingContent: normalizeLandingContent(nextState.landingContent),
    electricityRooms: normalizeElectricityRooms(nextState.electricityRooms),
    lampMappings: Array.isArray(nextState.lampMappings) ? nextState.lampMappings : [],
    currentUser: nextState.currentUser ?? null,
    users: nextState.users ?? [],
    gateways: nextState.gateways ?? [],
    liveControl: {
      ...defaultState.liveControl,
      ...(nextState.liveControl ?? {}),
    },
    electricityQuery: nextState.electricityQuery ?? "",
    electricityAdminPage: Number(nextState.electricityAdminPage ?? 1),
    electricityKwhInput: nextState.electricityKwhInput ?? "",
    electricityKwhSorted: Boolean(nextState.electricityKwhSorted ?? false),
    tusTab: nextState.tusTab ?? "tools",
    tusSheet: nextState.tusSheet ?? "",
    tusQuery: nextState.tusQuery ?? "",
    tusEditRow: nextState.tusEditRow ?? "",
    authError: nextState.authError ?? "",
    authNotice: nextState.authNotice ?? "",
    setupRequired: nextState.setupRequired ?? false,
  };
}

function isLegacyDefaultRoom(room = {}) {
  return room.id === "room-101" && room.room_name === "Room 101" && room.room_id === "room-101";
}

function normalizeLandingContent(content = {}) {
  const slides = Array.from({ length: 3 }, (_, index) => ({
    ...DEFAULT_LANDING_CONTENT.slides[index],
    ...(content.slides?.[index] ?? {}),
  }));
  const sourceHandovers = Array.isArray(content.handovers) && content.handovers.length ? content.handovers : DEFAULT_LANDING_CONTENT.handovers;
  const handovers = sourceHandovers
    .map((item) => ({ time: item?.time || "", title: item?.title || "", text: item?.text || "" }))
    .filter((item) => item.time || item.title || item.text);
  const team = Array.from({ length: 3 }, (_, index) => ({
    ...DEFAULT_LANDING_CONTENT.team[index],
    ...(content.team?.[index] ?? {}),
  }));
  return {
    ...DEFAULT_LANDING_CONTENT,
    ...content,
    slides,
    schedule: { ...DEFAULT_LANDING_CONTENT.schedule, ...(content.schedule ?? {}) },
    handovers,
    teamImage: content.teamImage || DEFAULT_LANDING_CONTENT.teamImage,
    team,
  };
}

function normalizeTusRoomRows(rows = []) {
  let activeRoom = "";
  let activeArea = "";
  return rows
    .map((record) => {
      const roomValue = String(record["NO ROOM / TYPE"] || "").trim();
      const areaValue = String(record.AREA || "").trim();
      if (roomValue.includes("/")) activeRoom = roomValue;
      if (areaValue) activeArea = areaValue;
      return {
        ...record,
        "NO ROOM / TYPE": roomValue.includes("/") ? roomValue : activeRoom,
        AREA: areaValue || activeArea,
        REFERENSI: roomValue && !roomValue.includes("/") ? roomValue : "",
      };
    })
    .filter((record) => record["NO ROOM / TYPE"] || record.AREA || record.UTILITY || record.KONDISI || record.KETERANGAN);
}

const TUS_DATABASES = TUS_WORKBOOKS.map((workbook) => ({
  ...workbook,
  sheets: workbook.sheets.map((sheet) => ({
    ...sheet,
    headers: sheet.headers.filter((header) => !/^Kolom \d+$/i.test(header) || sheet.rows.some((row) => row[header])),
    rows: workbook.id === "rooms" ? normalizeTusRoomRows(sheet.rows) : sheet.rows,
  })),
}));
let tusWorkbooks = structuredClone(TUS_DATABASES);

function activeTusWorkbook() {
  return tusWorkbooks.find((database) => database.id === state.tusTab) || tusWorkbooks[0];
}

function activeTusSheet(workbook = activeTusWorkbook()) {
  return workbook.sheets.find((sheet) => sheet.name === state.tusSheet) || workbook.sheets[0] || { name: "Sheet", headers: [], rows: [] };
}

function tusRecordText(record = {}, sheet = activeTusSheet()) {
  const keys = [...new Set(sheet.headers || [])];
  return keys.map((key) => record[key]).filter(Boolean).join(" ").toLowerCase();
}

function filterTusRows(sheet = activeTusSheet()) {
  const query = String(state.tusQuery || "").trim().toLowerCase();
  const rows = (sheet.rows || []).map((record, index) => ({ record, index }));
  if (!query) return rows;
  const tokens = query.split(/\s+/).filter(Boolean);
  return rows.filter((item) => {
    const text = tusRecordText(item.record, sheet);
    return tokens.every((token) => text.includes(token));
  });
}

function formatTusCell(value = "") {
  const text = String(value ?? "").trim();
  if (!text) return "-";
  return text.replace(/\.0$/, "");
}

function findTusSearchLocation(query = "") {
  const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  for (const workbook of tusWorkbooks) {
    for (const sheet of workbook.sheets) {
      const matchIndex = (sheet.rows || []).findIndex((record) => {
        const text = tusRecordText(record, sheet);
        return tokens.every((token) => text.includes(token));
      });
      if (matchIndex >= 0) return { workbookId: workbook.id, sheetName: sheet.name, rowIndex: matchIndex };
    }
  }
  return null;
}

function resolveElectricityKwhDraft() {
  return resolveElectricityKwhDraftItems({
    rooms: state.electricityRooms,
    input: state.electricityKwhInput,
    sorted: state.electricityKwhSorted,
  });
}

function plannerInputValueByRoomId() {
  return Object.fromEntries(
    [...document.querySelectorAll("[data-electricity-kwh-value]")]
      .map((input) => [input.dataset.electricityKwhValue, input.value]),
  );
}

function localDateStamp(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",").pop() || "");
    reader.onerror = () => reject(reader.error || new Error("Gagal membaca file Excel"));
    reader.readAsDataURL(blob);
  });
}

function currentElectricityPlannerItems() {
  const form = document.querySelector("[data-electricity-kwh-form]");
  const data = form ? Object.fromEntries(new FormData(form)) : {};
  state.electricityKwhInput = parseElectricityRoomInput(data.rooms || state.electricityKwhInput || "").join(" ");
  return resolveElectricityKwhDraft();
}

function saveState() {
  const commandAcks = Object.fromEntries(
    Object.entries(state.commandAcks ?? {})
      .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))
      .slice(0, 30),
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, logs: state.logs.slice(0, 50), commandAcks }));
}

function createDefaultLamps() {
  return LAMP_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: definition.name,
    alias: definition.alias ?? `Lamp${definition.id}`,
    value: definition.id < 5 ? 255 : 0,
    group: definition.group,
    assigned: definition.id < 8,
    role: definition.id % 2 === 0 ? "dimmer" : "relay",
    node: Math.floor(definition.id / 4) + 1,
    pin: definition.id % 4,
  }));
}

function mergeLampState(currentLamps = []) {
  const currentById = new Map(currentLamps.map((lamp) => [Number(lamp.id), lamp]));
  return createDefaultLamps().map((defaults) => ({
    ...defaults,
    ...currentById.get(defaults.id),
    name: defaults.name,
    alias: defaults.alias,
    group: defaults.group,
  }));
}

// Merge backend lamp state INTO existing state (preserves optimistic updates)
function mergeBackendLampsIntoState(backendLamps = []) {
  if (!backendLamps || !Array.isArray(backendLamps)) return;
  const backendById = new Map(backendLamps.map((lamp) => [Number(lamp.id), lamp]));
  state.lamps = state.lamps.map((lamp) => {
    const backend = backendById.get(lamp.id);
    if (!backend) return lamp;
    return {
      ...lamp,
      name: backend.name ?? lamp.name,
      alias: backend.alias ?? lamp.alias,
      group: backend.group ?? lamp.group,
      // Note: backend may send "state" (catalog) or "value" (individual update)
      value: (backend.value ?? backend.state) ?? lamp.value,
      assigned: backend.assigned ?? lamp.assigned,
      role: backend.role ?? lamp.role,
      node: backend.node ?? lamp.node,
      pin: backend.pin ?? lamp.pin,
    };
  });
}

function applyGatewayLampCatalog(items = []) {
  const currentById = new Map(state.lamps.map((lamp) => [Number(lamp.id), lamp]));
  const nextLamps = items
    .map((item) => {
      const id = Number(item.id ?? item.lamp);
      if (!Number.isInteger(id) || id < 0) return null;
      const current = currentById.get(id) ?? {};
      return {
        ...current,
        id,
        name: item.name || current.name || `Lamp ${id}`,
        alias: item.alias || current.alias || `Lamp${id}`,
        group: Number(item.group ?? current.group ?? 0),
        order: Number(item.order ?? current.order ?? id),
        assigned: Boolean(item.assigned ?? current.assigned ?? false),
        value: Number(item.state ?? item.value ?? current.value ?? 0),
        role: current.role ?? "dimmer",
        node: Number(current.node ?? Math.floor(id / 4) + 1),
        pin: Number(current.pin ?? id % 4),
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.group - b.group) || (Number(a.order ?? a.id) - Number(b.order ?? b.id)) || (a.id - b.id));

  if (!nextLamps.length) return;

  state.lamps = nextLamps;
  state.selectedCommandLamp = nextLamps.some((lamp) => (lamp.alias || lamp.name) === state.selectedCommandLamp)
    ? state.selectedCommandLamp
    : nextLamps[0]?.alias || nextLamps[0]?.name || "";
  state.selectedMappingLamp = nextLamps.some((lamp) => (lamp.alias || lamp.name) === state.selectedMappingLamp)
    ? state.selectedMappingLamp
    : nextLamps[0]?.alias || nextLamps[0]?.name || "";
  state.rooms = state.rooms.map((room) => ({
    ...room,
    lamp_count: Math.max(Number(room.lamp_count ?? 0), nextLamps.length),
  }));
  addLog("catalog", "Lamp catalog loaded from gateway", `${nextLamps.length} lamps`);
}

function resolveLampKey(value) {
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) return raw;
  const normalized = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  const stateLamp = state.lamps.find((lamp) => {
    const name = String(lamp.name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const alias = String(lamp.alias ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return name === normalized || alias === normalized;
  });
  if (stateLamp) return stateLamp.alias || stateLamp.name || String(stateLamp.id);
  const lamp = LAMP_DEFINITIONS.find((definition) => {
    const name = definition.name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const alias = String(definition.alias ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return name === normalized || alias === normalized;
  });
  return lamp?.alias ?? raw.replace(/\s+/g, "");
}

function findLampByKey(value) {
  const key = resolveLampKey(value);
  const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
  return state.lamps.find((lamp) => {
    const id = String(lamp.id);
    const name = String(lamp.name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const alias = String(lamp.alias ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return id === String(key) || name === normalized || alias === normalized;
  });
}

function roomSlug(name) {
  const cleaned = (name || "room")
    .toLowerCase()
    .replace(/^room[-_]*/i, "")  // Strip "room-" or "room_" prefix
    .replace(/[\s_-]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "") || "room";
  return cleaned;
}

function renderMappingSummaryTable(mappings = [], rooms = []) {
  if (!mappings.length) {
    return `<p class="text-muted text-sm p-4 text-center">Belum ada data mapping. Klik "Tambah" untuk menambahkan.</p>`;
  }

  // Group mappings by room
  const byRoom = {};
  for (const m of mappings) {
    const roomName = m.room_name || "Unknown Room";
    if (!byRoom[roomName]) byRoom[roomName] = [];
    byRoom[roomName].push(m);
  }

  return Object.entries(byRoom).map(([roomName, roomMappings]) => `
    <div class="mapping-room-group">
      <div class="mapping-room-header">${escapeHtml(roomName)} (${roomMappings.length})</div>
      <div class="mapping-table-wrapper">
        <table class="mapping-table">
          <thead>
            <tr>
              <th>Lampu</th>
              <th>Role</th>
              <th>Node</th>
              <th>Pin</th>
              <th>Group</th>
              <th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${roomMappings.map(m => `
              <tr data-mapping-id="${escapeHtml(m.id)}">
                <td><strong>${escapeHtml(m.lamp_alias || m.lamp_name || `Lamp ${m.lamp_id}`)}</strong></td>
                <td><span class="chip chip-${m.role === 'dimmer' ? 'ok' : 'neutral'}">${escapeHtml(m.role)}</span></td>
                <td>${m.node_id}</td>
                <td>${m.pin}</td>
                <td>${groups[m.group_id] || m.group_id}</td>
                <td>
                  <div class="flex gap-1">
                    <button class="icon-btn small" type="button" data-edit-mapping="${escapeHtml(m.id)}" title="Edit">${icon("edit")}</button>
                    <button class="icon-btn small" type="button" data-delete-mapping="${escapeHtml(m.id)}" title="Hapus">${icon("delete")}</button>
                  </div>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `).join("");
}

function activeRoom() {
  return state.rooms.find((room) => room.id === state.selectedRoomId) ?? state.rooms[0] ?? null;
}

function topic(path, room = activeRoom()) {
  if (!room) return path;
  return `${room.base_topic}/${path}`.replaceAll("//", "/");
}

function addLog(type, message, payload = "") {
  state.logs.unshift({
    at: new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    type,
    message,
    payload: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
  state.logs = state.logs.slice(0, 80);
  saveState();
}

async function copyTextToClipboard(text = "") {
  const value = String(text || "");
  if (!value) return false;
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return true;
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  return copied;
}

function isSameLampKey(left, right) {
  const lamp = findLampByKey(left);
  if (!lamp) return String(left || "") === String(right || "");
  const keys = [lamp.id, lamp.alias, lamp.name].map((item) => String(item ?? ""));
  return keys.includes(String(right ?? ""));
}

function updateLampStatusGrid() {
  const grid = document.querySelector(".status-lamp-grid");
  if (!grid) return;
  state.lamps.forEach((lamp, index) => {
    const box = grid.querySelectorAll(".lamp-status-box")[index];
    if (!box) return;
    const isActive = lamp.value > 0;
    // Update active class
    if (isActive) box.classList.add("active");
    else box.classList.remove("active");
    // Update chip text and style
    const chip = box.querySelector(".chip");
    if (chip) {
      chip.textContent = isActive ? "ON" : "OFF";
      chip.className = `chip ${isActive ? "chip-ok" : "chip-neutral"}`;
    }
  });
}

function applyBackendState(data = {}, options = {}) {
  if (data.connection) state.connection = data.connection;
  if (data.database) {
    state.pbStatus = data.database.status || data.database.mode || state.pbStatus;
    state.pbMessage = data.database.message || state.pbMessage;
  }
  if (!options.liveOnly) {
    if (Array.isArray(data.rooms)) state.rooms = data.rooms;
    if (data.selectedRoomId) state.selectedRoomId = data.selectedRoomId;
    if (data.brokerUrl) state.brokerUrl = normalizeBrokerUrl(data.brokerUrl);
    if (Array.isArray(data.rf)) state.rf = data.rf;
  }
  // Always update lamps from backend (both foreground and background sync)
  // Use mergeBackendLampsIntoState to preserve optimistic updates
  if (Array.isArray(data.lamps)) {
    const hadLamps = state.lamps.length > 0;
    mergeBackendLampsIntoState(data.lamps);
    // Update UI immediately if lamps were updated
    if (hadLamps) updateLampStatusGrid();
  }
  if (Array.isArray(data.gateways)) state.gateways = data.gateways;
  if (Array.isArray(data.logs)) state.logs = data.logs;
  if (data.commandAcks) state.commandAcks = data.commandAcks;
  if (data.lastHeartbeat) state.lastHeartbeat = data.lastHeartbeat;
  if (data.lastOtaStatus) state.lastOtaStatus = data.lastOtaStatus;
  if (data.lastMappingResponse) applyMappingResponse(data.lastMappingResponse);
  if (data.roomPresence) state.roomPresence = data.roomPresence;
  if (data.roomLampStates) state.roomLampStates = data.roomLampStates;
  if (data.landing) state.landingContent = normalizeLandingContent(data.landing);
  if (data.electricityRooms) state.electricityRooms = normalizeElectricityRooms(data.electricityRooms);
  if (Array.isArray(data.lampMappings)) state.lampMappings = data.lampMappings;
  saveState();
}

function applyMappingResponse(response) {
  if (!response || !state.pendingMappingLamp) return;
  if (Number(response.received_at ?? 0) < Number(state.pendingMappingSince ?? 0)) return;
  const responseKey = response.id ?? response.lamp ?? response.alias ?? response.name;
  if (!isSameLampKey(state.pendingMappingLamp, responseKey)) return;
  state.lastMappingResponse = response;
  const lamp = findLampByKey(state.pendingMappingLamp);
  if (!response.assigned) {
    window.alert(`Lampu ${lamp?.name || state.pendingMappingLamp} belum di map`);
    addLog("mapping", "Lampu belum di map", lamp?.name || state.pendingMappingLamp);
    state.pendingMappingLamp = "";
    state.pendingMappingSince = 0;
    return;
  }
  state.mappingDraft = {
    role: response.role || state.mappingDraft.role || "dimmer",
    node: Number(response.node ?? state.mappingDraft.node ?? 1),
    pin: Number(response.pin ?? state.mappingDraft.pin ?? 0),
    group: Number(response.group ?? state.mappingDraft.group ?? 0),
  };
  state.pendingMappingLamp = "";
  state.pendingMappingSince = 0;
  addLog("mapping", "Mapping dimuat", `${lamp?.name || responseKey} -> ${state.mappingDraft.role}:${state.mappingDraft.node}:${state.mappingDraft.pin}`);
  // Re-render untuk semua view yang memiliki form mapping
  if (["provisioning", "dashboard"].includes(state.view)) {
    render();
  }
}

function gatewayIsProvisionable(gateway) {
  return Boolean(gateway?.mac);
}

function gatewaySeenLabel(gateway) {
  if (!gateway.last_seen_at) return "belum pernah terlihat";
  const age = Math.max(0, Math.round((Date.now() - new Date(gateway.last_seen_at).getTime()) / 1000));
  if (!Number.isFinite(age)) return "belum pernah terlihat";
  return age < 60 ? `${age}s lalu` : `${Math.round(age / 60)}m lalu`;
}

function isAdmin() {
  return state.currentUser?.role === "admin";
}

function humanizeAuthError(message) {
  const text = String(message || "");
  if (text === "invalid_credentials") return "Email atau password tidak cocok.";
  if (text === "email_not_verified") return "Email belum diverifikasi. Cek inbox email Anda lalu klik link verifikasi dari engineeringTus.";
  if (text === "email_verification_sent") return "Email verifikasi sudah dikirim. Cek inbox email Anda lalu klik link verifikasi sebelum login.";
  if (text === "setup_required") return "Admin pertama belum dibuat. Lengkapi setup terlebih dahulu.";
  if (text === "Failed to fetch") return "Backend API belum terhubung. Jalankan npm run dev:backend lalu coba lagi.";
  if (text.includes("HTTP 404")) return "Endpoint API tidak ditemukan. Pastikan frontend memakai proxy /api ke backend.";
  return text || "Proses auth gagal. Coba lagi.";
}

async function checkAuthStatus() {
  try {
    const status = await apiRequest("/auth/status");
    state.setupRequired = Boolean(status.setup_required);
    if (state.setupRequired && !authToken && !["landing", "electricity"].includes(state.view)) state.view = "setup";
    saveState();
    render();
  } catch (error) {
    addLog("auth-error", "Gagal cek status auth", error.message);
  }
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}/api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.auth === false ? {} : (authToken ? { Authorization: `Bearer ${authToken}` } : {})),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function syncStateFromBackend(options = {}) {
  if (!authToken) return;
  const background = options.background !== false;
  try {
    const backendState = await apiRequest("/state");
    applyBackendState(backendState, { liveOnly: background });
    if (background) updateProvisioningGatewayDom();
  } catch (error) {
    if (error.message === "unauthorized") {
      authToken = "";
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      state.loggedIn = false;
      state.view = "login";
      render();
      return;
    }
    addLog("backend-error", "Gagal sinkron backend", error.message);
  }
}

async function loadCurrentUser() {
  if (!authToken) return;
  try {
    const result = await apiRequest("/auth/me");
    state.currentUser = result.user;
    saveState();
  } catch {
    authToken = "";
    sessionStorage.removeItem(AUTH_STORAGE_KEY);
    state.loggedIn = false;
    state.currentUser = null;
  }
}

async function loadLandingContent() {
  try {
    const result = await apiRequest(`/landing?t=${Date.now()}`, { auth: false, cache: "no-store" });
    state.landingContent = normalizeLandingContent(result.landing);
    saveState();
    if (state.view === "landing") render();
    return state.landingContent;
  } catch (error) {
    addLog("landing-error", "Gagal memuat konten landing", error.message);
    return null;
  }
}

async function loadElectricityRooms() {
  try {
    const result = await apiRequest(`/electricity?t=${Date.now()}`, { auth: false, cache: "no-store" });
    state.electricityRooms = normalizeElectricityRooms(result.electricityRooms);
    saveState();
    if (["electricity", "electricity-admin"].includes(state.view)) render();
    return state.electricityRooms;
  } catch (error) {
    addLog("electricity-error", "Gagal memuat database electricity", error.message);
    saveState();
    return state.electricityRooms;
  }
}

// ========== Lamp Mappings CRUD ==========

async function loadLampMappings() {
  try {
    const result = await apiRequest(`/lamp-mappings?t=${Date.now()}`, { auth: false, cache: "no-store" });
    if (Array.isArray(result.lampMappings)) {
      state.lampMappings = result.lampMappings;
      saveState();
    }
    return state.lampMappings;
  } catch (error) {
    addLog("lamp-mapping-error", "Gagal memuat lamp mappings", error.message);
    return state.lampMappings;
  }
}

async function saveLampMapping(mapping) {
  if (!isAdmin()) return;
  try {
    const result = await apiRequest("/lamp-mappings", {
      method: "POST",
      body: JSON.stringify(mapping),
    });
    if (Array.isArray(result.lampMappings)) {
      state.lampMappings = result.lampMappings;
    }
    addLog("lamp-mapping", "Lamp mapping disimpan", `${mapping.room_name} / ${mapping.lamp_name}`);
    saveState();
    return true;
  } catch (error) {
    addLog("lamp-mapping-error", "Simpan lamp mapping gagal", error.message);
    return false;
  }
}

async function deleteLampMapping(id) {
  if (!isAdmin()) return;
  if (!window.confirm("Hapus mapping ini?")) return;
  try {
    const result = await apiRequest(`/lamp-mappings/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (Array.isArray(result.lampMappings)) {
      state.lampMappings = result.lampMappings;
    }
    addLog("lamp-mapping", "Lamp mapping dihapus", id);
    saveState();
    return true;
  } catch (error) {
    addLog("lamp-mapping-error", "Hapus lamp mapping gagal", error.message);
    return false;
  }
}

// ========== End Lamp Mappings CRUD ==========

async function loadTusDatabase() {
  try {
    const result = await apiRequest(`/tus-database?t=${Date.now()}`, { auth: false, cache: "no-store" });
    if (Array.isArray(result.workbooks)) {
      tusWorkbooks = result.workbooks;
      if (state.view === "tus-database") render();
    }
  } catch (error) {
    addLog("tus-error", "Gagal memuat Database TUS", error.message);
  }
}

async function saveTusDatabase() {
  if (!isAdmin()) return;
  const result = await apiRequest("/tus-database", {
    method: "PUT",
    body: JSON.stringify({ workbooks: tusWorkbooks }),
  });
  tusWorkbooks = result.workbooks || tusWorkbooks;
  addLog("tus", "Database TUS disimpan", result.updated_at || "");
}

function updateTusSheetRows(updater) {
  const workbook = activeTusWorkbook();
  const sheet = activeTusSheet(workbook);
  tusWorkbooks = tusWorkbooks.map((item) => item.id !== workbook.id ? item : {
    ...item,
    sheets: item.sheets.map((sourceSheet) => sourceSheet.name !== sheet.name ? sourceSheet : updater(sourceSheet)),
  });
}

async function saveTusRowFromForm(form) {
  if (!isAdmin()) return;
  const workbook = activeTusWorkbook();
  const sheet = activeTusSheet(workbook);
  const data = Object.fromEntries(new FormData(form));
  const rowIndex = data.row_index === "new" ? -1 : Number(data.row_index);
  const row = Object.fromEntries(sheet.headers.map((header) => [header, String(data[header] || "").trim()]));
  updateTusSheetRows((sourceSheet) => ({
    ...sourceSheet,
    rows: rowIndex >= 0
      ? sourceSheet.rows.map((item, index) => index === rowIndex ? row : item)
      : [...sourceSheet.rows, row],
  }));
  state.tusEditRow = "";
  await saveTusDatabase();
  saveState();
  render();
}

async function deleteTusRow(rowIndex) {
  if (!isAdmin()) return;
  if (!window.confirm("Hapus baris Database TUS ini?")) return;
  updateTusSheetRows((sourceSheet) => ({
    ...sourceSheet,
    rows: sourceSheet.rows.filter((_, index) => index !== rowIndex),
  }));
  await saveTusDatabase();
  render();
}

async function saveLandingContentFromForm(form) {
  if (!isAdmin()) return;
  const data = Object.fromEntries(new FormData(form));
  const current = normalizeLandingContent(state.landingContent);
  const slides = await Promise.all(current.slides.map(async (slide, index) => {
    const file = form.elements[`slide_${index}_image_file`]?.files?.[0];
    return {
      title: data[`slide_${index}_title`] || slide.title,
      text: data[`slide_${index}_text`] || slide.text,
      image: file ? await fileToDataUrl(file) : (data[`slide_${index}_image`] || slide.image),
    };
  }));
  const scheduleFile = form.elements.schedule_image_file?.files?.[0];
  const teamImageFile = form.elements.team_image_file?.files?.[0];
  const team = await Promise.all(current.team.map(async (member, index) => {
    const file = form.elements[`team_${index}_image_file`]?.files?.[0];
    return {
      ...member,
      name: data[`team_${index}_name`] || member.name,
      text: data[`team_${index}_text`] || member.text,
      image: file ? await fileToDataUrl(file) : (data[`team_${index}_image`] || member.image),
    };
  }));
  const landing = normalizeLandingContent({
    slides,
    schedule: {
      title: data.schedule_title || current.schedule.title,
      text: data.schedule_text || current.schedule.text,
      image: scheduleFile ? await fileToDataUrl(scheduleFile) : (data.schedule_image || current.schedule.image),
    },
    handovers: [
      ...current.handovers.map((item, index) => ({
      time: data[`handover_${index}_time`] || item.time,
      title: data[`handover_${index}_title`] || item.title,
      text: data[`handover_${index}_text`] || item.text,
      })),
      {
        time: data.handover_new_time || "",
        title: data.handover_new_title || "",
        text: data.handover_new_text || "",
      },
    ].filter((item) => item.time || item.title || item.text),
    teamImage: teamImageFile ? await fileToDataUrl(teamImageFile) : (data.team_image || current.teamImage),
    team,
  });
  try {
    const result = await apiRequest("/landing", {
      method: "POST",
      body: JSON.stringify(landing),
    });
    state.landingContent = normalizeLandingContent(result.landing);
    await loadLandingContent();
    addLog("landing", "Konten landing disimpan", "Landing page publik diperbarui");
    saveState();
    render();
  } catch (error) {
    addLog("landing-error", "Simpan landing gagal", error.message);
    render();
  }
}

function startBackendPolling() {
  if (backendPollTimer || !authToken) return;
  // Background polling updates cached live state only. It must not recreate the UI.
  // Reduced from 3000ms to 500ms for faster real-time updates
  backendPollTimer = setInterval(() => syncStateFromBackend({ background: true }), 500);

  // Also start heartbeat display timer for pulsing animation
  if (!heartbeatDisplayTimer) {
    updateHeartbeatDisplay();
    heartbeatDisplayTimer = setInterval(updateHeartbeatDisplay, 100);
  }
}

function stopBackendPolling() {
  if (backendPollTimer) {
    clearInterval(backendPollTimer);
    backendPollTimer = null;
  }
  if (heartbeatDisplayTimer) {
    clearInterval(heartbeatDisplayTimer);
    heartbeatDisplayTimer = null;
  }
}

async function publish(path, payload = "", options = {}) {
  try {
    addLog("publish-request", path, payload);
    const result = await apiRequest("/commands", {
      method: "POST",
      body: JSON.stringify({ path, payload, options }),
    });
    // Don't apply backend state here - optimistic update already set the correct state
    // The real state update will come from polling when hardware sends feedback
    // Only update logs and command acks that are not covered by optimistic updates
    if (result.state) {
      if (Array.isArray(result.state.logs)) {
        state.logs = result.state.logs;
      }
      if (result.state.commandAcks) {
        state.commandAcks = result.state.commandAcks;
      }
    }
    saveState();
    return result.cmdId;
  } catch (error) {
    addLog("backend-error", "Command gagal dikirim", error.message);
    render();
    return "";
  }
}

function setLamp(id, value) {
  const selected = state.lamps.find((lamp) => lamp.id === id);
  const lampTopicKey = selected?.alias || selected?.name || String(id);
  state.lamps = state.lamps.map((lamp) => (lamp.id === id ? { ...lamp, value } : lamp));
  updateLampStatusGrid();
  publish(`cmd/lamp/${lampTopicKey}/set`, { value });
}

function setGroup(groupId, value) {
  state.lamps = state.lamps.map((lamp) => (lamp.group === groupId ? { ...lamp, value } : lamp));
  updateLampStatusGrid();
  publish(`cmd/group/${groupId}/set`, { value });
}

async function generateAes() {
  const room = activeRoom();
  if (!room) {
    addLog("aes", "Belum ada room untuk generate AES", "Buat room di Database Room");
    render();
    return;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const aes = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  const nextRoom = { ...room, aes_key: aes };
  state.rooms = state.rooms.map((item) => (item.id === room.id ? nextRoom : item));
  addLog("aes", "AES dibuat dan didaftarkan ke room", `${nextRoom.room_name}: set aes ${aes}`);
  saveState();
  render();
  await saveRoomToBackend(nextRoom);
}

async function updateRoomFromForm() {
  const form = document.querySelector("[data-room-form]");
  const data = Object.fromEntries(new FormData(form));
  const currentRoom = activeRoom();
  if (!currentRoom) return;
  const slug = roomSlug(data.room_name);
  const roomId = data.room_id || currentRoom.room_id || slug;
  const baseTopic = `wrart/${roomSlug(roomId)}`;
  const room = {
    ...currentRoom,
    site_id: "wrart",
    floor_id: "wrart",
    room_id: roomId,
    room_name: data.room_name,
    room_slug: slug,
    base_topic: baseTopic,
    gateway_topic: `${baseTopic}/cmd/gateway`,
    aes_key: data.aes_key,
    broker_url: data.broker_url,
    lamp_count: Number(data.lamp_count),
    group_count: Number(data.group_count),
  };
  state.brokerUrl = room.broker_url;
  state.rooms = state.rooms.map((item) => (item.id === room.id ? room : item));
  addLog("room", "Room settings updated", room.base_topic);
  saveState();
  render();
  await saveRoomToBackend(room);
}

async function saveRoomToBackend(room = activeRoom()) {
  try {
    state.pbStatus = "syncing";
    render();
    applyBackendState(await apiRequest("/config", {
      method: "POST",
      body: JSON.stringify({
      room_name: room.room_name,
      room_slug: room.room_slug,
      site_id: room.site_id,
      floor_id: room.floor_id,
      room_id: room.room_id,
      aes_key: room.aes_key,
      broker_url: room.broker_url,
      lamp_count: room.lamp_count,
      group_count: room.group_count,
    }),
    }));
    state.pbStatus = "synced";
    addLog("backend", "Room saved to backend", room.room_name);
  } catch (error) {
    state.pbStatus = "local";
    addLog("error", "Backend save failed", error.message);
  }
  saveState();
  render();
}

async function saveRoomToPocketBase() {
  return saveRoomToBackend();
}

async function loadRoomsFromPocketBase() {
  try {
    state.pbStatus = "syncing";
    dbRoomPage = 1;
    dbRoomOriginal = [];
    dbRoomSearchQuery = "";

    // Only load local room database from rooms.json
    const dbResult = await apiRequest("/rooms");
    state.dbRooms = (dbResult.rooms || []).sort((a, b) =>
      String(a.room_name || "").localeCompare(String(b.room_name || ""), undefined, { numeric: true })
    );
    dbRoomLoaded = true;
    state.pbStatus = "synced";
    addLog("backend", `Room database loaded: ${state.dbRooms.length} rooms`);
    render();
  } catch (error) {
    state.pbStatus = "local";
    addLog("error", "Failed to load room database", error.message);
    render();
  }
}

async function loadUsers() {
  if (!isAdmin()) return;
  try {
    const result = await apiRequest("/users");
    state.users = result.users || [];
    saveState();
    render();
  } catch (error) {
    addLog("user-error", "Gagal memuat akun", error.message);
    render();
  }
}

// ========== Room Database CRUD Functions ==========

let pendingDeleteRoom = null;

function openRoomModal(room = null) {
  const modal = document.getElementById("room-modal");
  const title = document.getElementById("room-modal-title");
  const originalName = document.getElementById("room-original-name");
  const nameInput = document.getElementById("room-name");
  const shortInput = document.getElementById("room-short");
  const meterIdInput = document.getElementById("room-meter-id");

  if (room) {
    title.textContent = "Edit Room";
    originalName.value = room.room_name;
    nameInput.value = room.room_name || "";
    shortInput.value = room.room_short || "";
    meterIdInput.value = room.meter_id || "";
  } else {
    title.textContent = "Tambah Room";
    originalName.value = "";
    nameInput.value = "";
    shortInput.value = "";
    meterIdInput.value = "";
  }

  modal.classList.remove("hidden");
  nameInput.focus();
}

function openDeleteModal(roomName) {
  pendingDeleteRoom = roomName;
  document.getElementById("delete-room-name").textContent = roomName;
  document.getElementById("delete-modal").classList.remove("hidden");
}

function closeModals() {
  document.querySelectorAll(".modal").forEach(m => m.classList.add("hidden"));
  pendingDeleteRoom = null;
}

function openMappingModal(editId = null) {
  const modal = document.getElementById("mapping-modal");
  const title = document.getElementById("mapping-modal-title");
  const editIdInput = document.getElementById("mapping-edit-id");
  const roomSelect = document.getElementById("mapping-room-name");
  const lampNameInput = document.getElementById("mapping-lamp-name");
  const lampAliasInput = document.getElementById("mapping-lamp-alias");
  const lampIdInput = document.getElementById("mapping-lamp-id");
  const roleSelect = document.getElementById("mapping-role");
  const nodeIdInput = document.getElementById("mapping-node-id");
  const pinInput = document.getElementById("mapping-pin");
  const groupIdSelect = document.getElementById("mapping-group-id");

  // Reset form
  editIdInput.value = "";
  roomSelect.value = activeRoom()?.room_name || "";
  lampNameInput.value = "";
  lampAliasInput.value = "";
  lampIdInput.value = "0";
  roleSelect.value = "dimmer";
  nodeIdInput.value = "1";
  pinInput.value = "0";
  groupIdSelect.value = "0";

  if (editId) {
    // Edit mode - populate form
    const mapping = state.lampMappings.find(m => m.id === editId);
    if (mapping) {
      title.textContent = "Edit Mapping";
      editIdInput.value = mapping.id;
      roomSelect.value = mapping.room_name || "";
      lampNameInput.value = mapping.lamp_name || "";
      lampAliasInput.value = mapping.lamp_alias || "";
      lampIdInput.value = mapping.lamp_id ?? 0;
      roleSelect.value = mapping.role || "dimmer";
      nodeIdInput.value = mapping.node_id ?? 1;
      pinInput.value = mapping.pin ?? 0;
      groupIdSelect.value = mapping.group_id ?? 0;
    }
  } else {
    title.textContent = "Tambah Mapping";
  }

  modal.classList.remove("hidden");
  lampNameInput.focus();
}

async function saveMappingFromModal() {
  const editIdInput = document.getElementById("mapping-edit-id");
  const roomSelect = document.getElementById("mapping-room-name");
  const lampNameInput = document.getElementById("mapping-lamp-name");
  const lampAliasInput = document.getElementById("mapping-lamp-alias");
  const lampIdInput = document.getElementById("mapping-lamp-id");
  const roleSelect = document.getElementById("mapping-role");
  const nodeIdInput = document.getElementById("mapping-node-id");
  const pinInput = document.getElementById("mapping-pin");
  const groupIdSelect = document.getElementById("mapping-group-id");

  const roomName = roomSelect.value.trim();
  const lampName = lampNameInput.value.trim();
  const lampAlias = lampAliasInput.value.trim();
  const lampId = parseInt(lampIdInput.value, 10) || 0;
  const role = roleSelect.value;
  const nodeId = parseInt(nodeIdInput.value, 10) || 1;
  const pin = parseInt(pinInput.value, 10) || 0;
  const groupId = parseInt(groupIdSelect.value, 10) || 0;

  if (!roomName || !lampName) {
    window.alert("Room dan Nama Lampu wajib diisi!");
    return;
  }

  const mapping = {
    id: editIdInput.value || `${roomName}_${lampId}`,
    room_name: roomName,
    lamp_id: lampId,
    lamp_name: lampName,
    lamp_alias: lampAlias,
    role: role,
    node_id: nodeId,
    pin: pin,
    group_id: groupId,
    assigned: true,
  };

  const success = await saveLampMapping(mapping);
  if (success) {
    closeModals();
    render();
  }
}

async function saveRoomFromModal() {
  const originalName = document.getElementById("room-original-name").value;
  const roomName = document.getElementById("room-name").value.trim();
  const roomShort = document.getElementById("room-short").value.trim();
  const meterId = document.getElementById("room-meter-id").value.trim();

  if (!roomName) {
    addLog("error", "Nama room wajib diisi");
    render();
    return;
  }

  // For new room, AES is auto-generated
  // For update, AES key is optional (leave empty to keep existing)
  const payload = {
    room_name: roomName,
    room_short: roomShort,
    meter_id: meterId,
  };

  try {
    let url = "/rooms";
    let method = "POST";

    if (originalName) {
      url = `/rooms/${encodeURIComponent(originalName)}`;
      method = "PUT";
    }

    const result = await apiRequest(url, {
      method,
      body: JSON.stringify(payload),
    });

    applyBackendState(result);
    addLog("room", originalName ? "Room diupdate" : "Room dibuat", roomName);
    closeModals();
    await loadRoomsFromPocketBase();
  } catch (error) {
    addLog("error", "Gagal menyimpan room", error.message);
    render();
  }
}

async function confirmDeleteRoom() {
  if (!pendingDeleteRoom) return;

  try {
    applyBackendState(await apiRequest(`/rooms/${encodeURIComponent(pendingDeleteRoom)}`, {
      method: "DELETE",
    }));

    addLog("room", "Room dihapus", pendingDeleteRoom);
    closeModals();
    await loadRoomsFromPocketBase();
  } catch (error) {
    addLog("error", "Gagal menghapus room", error.message);
    render();
  }
}

async function regenerateRoomAes(roomName) {
  if (!roomName) return;

  try {
    const result = await apiRequest(`/rooms/${encodeURIComponent(roomName)}/regenerate-aes`, {
      method: "POST",
    });

    addLog("room", "AES key di-generate ulang", `${roomName}: ${result.aes_key}`);
    await loadRoomsFromPocketBase();
  } catch (error) {
    addLog("error", "Gagal generate AES", error.message);
    render();
  }
}

// ========== End Room CRUD Functions ==========

async function saveUserFromForm(form) {
  const data = Object.fromEntries(new FormData(form));
  const id = data.id;
  const payload = {
    name: data.name,
    email: data.email,
    role: data.role,
    active: data.active === "on",
  };
  if (data.password) payload.password = data.password;

  try {
    const result = await apiRequest(id ? `/users/${encodeURIComponent(id)}` : "/users", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(payload),
    });
    addLog("users", id ? "Akun diperbarui" : "Akun dibuat", result.user?.email || data.email);
    await loadUsers();
  } catch (error) {
    addLog("user-error", "Simpan akun gagal", error.message);
    render();
  }
}

async function saveElectricityFromForm(form) {
  const data = Object.fromEntries(new FormData(form));
  try {
    applyBackendState(await apiRequest("/electricity", {
      method: "POST",
      body: JSON.stringify({
        id: data.id,
        room_name: data.room_name,
        denah_room_name: data.denah_room_name,
        meter_number: data.meter_number,
        kwh_location: data.kwh_location,
        ats_location: data.ats_location,
        remaining_kwh: data.remaining_kwh,
        condition: data.condition,
      }),
    }));
    addLog("electricity", "Data electricity disimpan", `${data.room_name} / ${data.denah_room_name}`);
    await loadElectricityRooms();
  } catch (error) {
    addLog("electricity-error", "Simpan electricity gagal", error.message);
    render();
  }
}

async function deleteElectricityRoom(id) {
  if (!window.confirm("Hapus data electricity room ini?")) return;
  try {
    applyBackendState(await apiRequest(`/electricity/${encodeURIComponent(id)}`, { method: "DELETE" }));
    addLog("electricity", "Data electricity dihapus", id);
    await loadElectricityRooms();
  } catch (error) {
    addLog("electricity-error", "Hapus electricity gagal", error.message);
    render();
  }
}

async function saveElectricityKwhPlanner() {
  const items = currentElectricityPlannerItems().filter((item) => item.room);
  const values = plannerInputValueByRoomId();
  if (!items.length) {
    window.alert("Belum ada room yang cocok untuk disimpan.");
    return;
  }
  try {
    await persistElectricityKwhRows(items, values, new Date());
    state.electricityKwhSorted = true;
    addLog("electricity", "Pendataan KWH disimpan", `${items.length} room`);
    await loadElectricityRooms();
  } catch (error) {
    addLog("electricity-error", "Simpan pendataan KWH gagal", error.message);
    render();
  }
}

async function persistElectricityKwhRows(items, values, savedAt) {
  for (const item of items) {
    const room = item.room;
    const nextKwh = String(values[room.id] ?? room.remaining_kwh ?? "-").trim() || "-";
    await apiRequest("/electricity", {
      method: "POST",
      body: JSON.stringify({
        ...room,
        remaining_kwh: nextKwh,
        condition: `Update pendataan KWH pada ${savedAt.toLocaleString("id-ID")}`,
      }),
    });
  }
}

function xmlText(value = "") {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function crc32(bytes) {
  let crc = -1;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ -1) >>> 0;
}

function uint16(value) {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function uint32(value) {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function excelColumnName(index) {
  let name = "";
  let value = index + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function zipDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function makeZip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  const now = zipDateTime();
  let offset = 0;

  files.forEach((file) => {
    const nameBytes = encoder.encode(file.name);
    const contentBytes = encoder.encode(file.content);
    const checksum = crc32(contentBytes);
    const localHeader = [
      ...uint32(0x04034b50),
      ...uint16(20),
      ...uint16(0x0800),
      ...uint16(0),
      ...uint16(now.time),
      ...uint16(now.date),
      ...uint32(checksum),
      ...uint32(contentBytes.length),
      ...uint32(contentBytes.length),
      ...uint16(nameBytes.length),
      ...uint16(0),
      ...nameBytes,
    ];
    chunks.push(new Uint8Array(localHeader), contentBytes);

    central.push(new Uint8Array([
      ...uint32(0x02014b50),
      ...uint16(20),
      ...uint16(20),
      ...uint16(0x0800),
      ...uint16(0),
      ...uint16(now.time),
      ...uint16(now.date),
      ...uint32(checksum),
      ...uint32(contentBytes.length),
      ...uint32(contentBytes.length),
      ...uint16(nameBytes.length),
      ...uint16(0),
      ...uint16(0),
      ...uint16(0),
      ...uint16(0),
      ...uint32(0),
      ...uint32(offset),
      ...nameBytes,
    ]));
    offset += localHeader.length + contentBytes.length;
  });

  const centralOffset = offset;
  central.forEach((item) => {
    chunks.push(item);
    offset += item.length;
  });
  chunks.push(new Uint8Array([
    ...uint32(0x06054b50),
    ...uint16(0),
    ...uint16(0),
    ...uint16(files.length),
    ...uint16(files.length),
    ...uint32(offset - centralOffset),
    ...uint32(centralOffset),
    ...uint16(0),
  ]));

  return new Blob(chunks, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function makeXlsxBlob(sheetRows) {
  const cellXml = sheetRows.map((row, rowIndex) => `
    <row r="${rowIndex + 1}">
      ${row.map((cell, columnIndex) => {
        const ref = `${excelColumnName(columnIndex)}${rowIndex + 1}`;
        const style = rowIndex === 0 ? 1 : 0;
        return `<c r="${ref}" t="inlineStr" s="${style}"><is><t>${xmlText(cell)}</t></is></c>`;
      }).join("")}
    </row>
  `).join("");
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="8" customWidth="1"/>
    <col min="2" max="2" width="18" customWidth="1"/>
    <col min="3" max="3" width="16" customWidth="1"/>
    <col min="4" max="4" width="14" customWidth="1"/>
    <col min="5" max="5" width="24" customWidth="1"/>
  </cols>
  <sheetData>${cellXml}</sheetData>
</worksheet>`;
  const files = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Pendataan KWH" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>
  <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`,
    },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml },
  ];
  return makeZip(files);
}

async function saveKwhReportFile(blob, dateStamp) {
  const fileBase64 = await blobToBase64(blob);
  return apiRequest("/electricity/kwh-report", {
    method: "POST",
    body: JSON.stringify({
      date: dateStamp,
      file_base64: fileBase64,
    }),
  });
}

async function generateElectricityKwhExcel() {
  const values = plannerInputValueByRoomId();
  const rows = currentElectricityPlannerItems()
    .filter((item) => item.room)
    .map((item, index) => ({
      no: index + 1,
      room: item.room.room_name || "-",
      denah: item.room.denah_room_name || "-",
      kwh: String(values[item.room.id] ?? item.room.remaining_kwh ?? "-").trim() || "-",
      location: item.room.kwh_location || "-",
    }));
  if (!rows.length) {
    window.alert("Generate room terlebih dahulu sebelum membuat file Excel.");
    return;
  }

  const generatedAt = new Date();
  const dateStamp = localDateStamp(generatedAt);
  const createdAt = generatedAt.toLocaleString("id-ID");
  const sheetRows = [
    ["No", "Nama Room", "Denah", "Isi KWH", "Posisi KWH"],
    ...rows.map((row) => [row.no, row.room, row.denah, row.kwh, row.location]),
    [],
    ["Tanggal dibuat", createdAt, "", "Total room", rows.length],
  ];
  try {
    const blob = makeXlsxBlob(sheetRows);
    let report = null;
    if (isAdmin()) {
      const items = currentElectricityPlannerItems().filter((item) => item.room);
      await persistElectricityKwhRows(items, values, generatedAt);
      report = await saveKwhReportFile(blob, dateStamp);
    }
    const link = document.createElement("a");
    link.download = report?.file || `pendataan-kwh-${dateStamp}.xlsx`;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    state.electricityKwhSorted = true;
    saveState();
    addLog("electricity", isAdmin() ? "File Excel pendataan KWH disimpan" : "File Excel pendataan KWH dibuat", `${report?.file || rows.length + " room"}`);
    if (isAdmin()) await loadElectricityRooms();
    else render();
  } catch (error) {
    addLog("electricity-error", "Generate Excel KWH gagal", error.message);
    window.alert(`Generate Excel gagal: ${error.message}`);
    render();
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || "").split(",").pop() || "");
    reader.onerror = () => reject(reader.error || new Error("Gagal membaca file"));
    reader.readAsDataURL(file);
  });
}

function fileToDataUrl(file) {
  if (file.size > MAX_LANDING_IMAGE_BYTES) {
    throw new Error("Ukuran gambar landing maksimal 1 MB. Kompres gambar terlebih dahulu.");
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Gagal membaca file"));
    reader.readAsDataURL(file);
  });
}

async function uploadFirmwareFromForm(form) {
  const data = Object.fromEntries(new FormData(form));
  const file = form.elements.file?.files?.[0];
  if (!file) {
    addLog("firmware-error", "Pilih file firmware terlebih dahulu");
    render();
    return;
  }
  try {
    const result = await uploadFirmwareFile(data.role, data.version, file);
    addLog("firmware", "Firmware uploaded", `${result.role}: ${result.url}`);
    saveState();
    render();
  } catch (error) {
    addLog("firmware-error", "Upload firmware gagal", error.message);
    render();
  }
}

async function uploadFirmwareFile(role, version, file) {
  const result = await apiRequest("/firmwares/upload", {
    method: "POST",
    body: JSON.stringify({
      role,
      version,
      file_name: file.name,
      file_base64: await fileToBase64(file),
    }),
  });
  state.otaUrls = {
    ...defaultState.otaUrls,
    ...(state.otaUrls ?? {}),
    [result.role]: result.url,
  };
  return result;
}

async function uploadNextionTft(role) {
  const input = document.querySelector(`[data-nextion-file="${role}"]`);
  const file = input?.files?.[0];
  if (!file) {
    addLog("ota-error", "Pilih file .tft terlebih dahulu", role);
    render();
    return;
  }
  try {
    const result = await uploadFirmwareFile(role, "nextion", file);
    addLog("firmware", "Nextion TFT uploaded", `${role}: ${result.url}`);
    saveState();
    render();
  } catch (error) {
    addLog("firmware-error", "Upload TFT gagal", error.message);
    render();
  }
}

async function deleteUserAccount(id) {
  try {
    await apiRequest(`/users/${encodeURIComponent(id)}`, { method: "DELETE" });
    addLog("users", "Akun dihapus", id);
    await loadUsers();
  } catch (error) {
    addLog("user-error", "Hapus akun gagal", error.message);
    render();
  }
}

async function createProvisioningRoom(form) {
  const data = Object.fromEntries(new FormData(form));
  try {
    applyBackendState(await apiRequest("/rooms", {
      method: "POST",
      body: JSON.stringify(data),
    }));
    addLog("room-db", "Room dibuat", data.room_name || data.room_id);
    render();
  } catch (error) {
    addLog("room-db-error", "Room gagal dibuat", error.message);
    render();
  }
}

async function selectProvisioningRoom(roomId) {
  try {
    const result = await apiRequest("/rooms/select", {
      method: "POST",
      body: JSON.stringify({ room_id: roomId }),
    });
    applyBackendState(result);
    addLog("room", "Room target mapping diganti", roomId);
    render();
  } catch (error) {
    addLog("room-error", "Gagal mengganti room target", error.message);
    render();
  }
}

async function deleteProvisioningRoom(roomId) {
  if (!window.confirm("Hapus room ini dari database?")) return;
  try {
    applyBackendState(await apiRequest(`/rooms/${encodeURIComponent(roomId)}`, { method: "DELETE" }));
    addLog("room-db", "Room dihapus", roomId);
    render();
  } catch (error) {
    addLog("room-db-error", "Hapus room gagal", error.message);
    render();
  }
}

function icon(name, fill = false) {
  return `<span class="material-symbols-outlined ${fill ? "icon-fill" : ""}">${name}</span>`;
}

function chip(label, tone = "neutral") {
  return `<span class="chip chip-${tone}">${label}</span>`;
}

function searchableRoomSelect(name, selectedId, rooms, extraClass = "") {
  const selectedRoom = rooms.find(r => r.id === selectedId);
  const displayName = selectedRoom ? selectedRoom.room_name : "Pilih Room...";
  return `
    <div class="searchable-select ${extraClass}" data-searchable-select>
      <div class="searchable-select-trigger" data-trigger>
        <span class="searchable-select-value" data-value>${displayName}</span>
        <span class="searchable-select-arrow">${icon("expand_more")}</span>
      </div>
      <div class="searchable-select-dropdown" data-dropdown hidden>
        <input type="text" class="searchable-select-search" placeholder="Cari room..." data-search>
        <div class="searchable-select-list" data-list>
          ${rooms.map(room => `
            <div class="searchable-select-option ${room.id === selectedId ? 'selected' : ''}"
                 data-id="${room.id}" data-name="${room.room_name}">
              <span>${room.room_name}</span>
              <span class="searchable-select-check">${icon("check")}</span>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

function brandLogo(extraClass = "") {
  return `<span class="brand-logo ${extraClass}"><img src="/wrart.svg" alt="WRART"></span>`;
}

function renderLanding() {
  const landing = normalizeLandingContent(state.landingContent);
  const visibleHandovers = landing.handovers.slice(0, 8);
  const hiddenHandoverCount = Math.max(0, landing.handovers.length - visibleHandovers.length);
  const dashboardButton = `<button class="btn-primary" data-login>${icon("login")}Admin Login</button>`;
  return `
    <main class="landing-page min-h-screen bg-surface text-on-surface font-body">
      <nav class="fixed top-0 left-0 w-full z-50 transition-colors duration-300 md:bg-white/95 md:backdrop-blur-md md:border-b md:border-outline-variant">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="brand-wordmark text-white md:text-on-surface" data-view="landing">
            ${brandLogo()}
            <span class="hidden md:inline font-bold">engineeringTus</span>
          </button>
          
          <div class="hidden md:flex items-center gap-6">
            <div class="landing-nav-links flex items-center gap-6">
              <a class="nav-link active" href="#home">Home</a>
              <a class="nav-link" href="#schedule">Jadwal</a>
              <a class="nav-link" href="#overhandle">Overhandle</a>
              <a class="nav-link" href="#team">Team</a>
              <button class="nav-link" data-view="electricity">Electricity</button>
              <button class="nav-link" data-view="tus-database">Database TUS</button>
            </div>
            ${dashboardButton}
          </div>
          
          <div class="md:hidden">
            <button class="icon-btn text-white bg-black/20 backdrop-blur-md shadow-sm rounded-full w-10 h-10 flex items-center justify-center" onclick="document.getElementById('landing-mobile-menu').classList.toggle('hidden')" aria-label="Menu">${icon("menu")}</button>
          </div>
        </div>
        <div id="landing-mobile-menu" class="hidden absolute top-full left-0 w-full flex-col gap-1 px-6 pt-2 pb-4 bg-white/95 backdrop-blur-md shadow-lg border-b border-outline-variant md:hidden">
            <a class="side-link active" href="#home">Home</a>
            <a class="side-link" href="#schedule">Jadwal</a>
            <a class="side-link" href="#overhandle">Overhandle</a>
            <a class="side-link" href="#team">Team</a>
            <button class="side-link" data-view="electricity">Electricity</button>
            <button class="side-link" data-view="tus-database">Database TUS</button>
            <div class="mt-4">${dashboardButton}</div>
        </div>
      </nav>
      <section id="home" class="landing-hero">
        <div class="landing-slider" aria-hidden="true">
          ${landing.slides.map((slide, index) => `<img class="landing-slide landing-slide-${index + 1}" src="${escapeHtml(slide.image)}" alt="">`).join("")}
        </div>
        <div class="landing-hero-copy">
          <p class="label">Engineering Operations Portal</p>
          <h1>engineeringTus</h1>
          <p>Portal kerja untuk informasi engineering, jadwal operasional, overhandle tim lapangan, dan akses aman ke sistem smart room internal.</p>
          <div class="landing-hero-actions">
            ${dashboardButton}
            <a class="btn-secondary" href="#schedule">${icon("event_note")}Lihat Informasi</a>
          </div>
        </div>
        <div class="landing-hero-strip">
          ${landing.slides.map((slide) => `<div><strong>${escapeHtml(slide.title)}</strong><span>${escapeHtml(slide.text)}</span></div>`).join("")}
        </div>
      </section>

      <section id="schedule" class="landing-section landing-schedule">
        <div class="landing-section-head">
          <p class="label">Engineering Schedule</p>
          <h2>${escapeHtml(landing.schedule.title)}</h2>
          <p>${escapeHtml(landing.schedule.text)}</p>
        </div>
        <img src="${escapeHtml(landing.schedule.image)}" alt="Engineering schedule briefing">
      </section>

      <section id="overhandle" class="landing-section">
        <div class="landing-section-head compact">
          <p class="label">Field Overhandle</p>
          <h2>Serah terima pekerjaan lapangan</h2>
        </div>
        <div class="handover-list">
          ${visibleHandovers.map(({ time, title, text }) => `
            <article class="handover-item">
              <time>${escapeHtml(time)}</time>
              <div>
                <h3>${escapeHtml(title)}</h3>
                <p>${escapeHtml(text)}</p>
              </div>
              ${icon("arrow_forward")}
            </article>
          `).join("")}
          ${hiddenHandoverCount ? `<div class="handover-hidden-note">${hiddenHandoverCount} overhandle lain disembunyikan dari tampilan ringkas.</div>` : ""}
        </div>
      </section>

      <section id="team" class="landing-section landing-team">
        <div class="landing-team-content">
          <div class="landing-section-head compact">
            <p class="label">Coordination Line</p>
            <h2>Building management, supervisor, dan staff engineering</h2>
            <p>Informasi ini membantu tim memahami arah koordinasi sebelum masuk ke sistem teknis internal.</p>
          </div>
          <div class="coordination-controls" aria-label="Geser coordination line">
            <button class="icon-btn" type="button" data-team-scroll="-1" aria-label="Geser kiri">${icon("chevron_left")}</button>
            <button class="icon-btn primary" type="button" data-team-scroll="1" aria-label="Geser kanan">${icon("chevron_right")}</button>
          </div>
          <div class="team-grid" data-team-rail>
            ${landing.team.map(({ role, name, text, image, icon: iconName }) => {
              const lineImage = image || landing.teamImage;
              return `
              <article>
                <div class="team-card-media">
                  ${lineImage ? `<img src="${escapeHtml(lineImage)}" alt="${escapeHtml(name || role)}">` : `<div class="team-card-placeholder">${icon(iconName)}</div>`}
                </div>
                <div class="team-card-copy">
                  <span>${escapeHtml(role)}</span>
                  <h3>${escapeHtml(name || role)}</h3>
                  <p>${escapeHtml(text)}</p>
                </div>
              </article>
            `; }).join("")}
          </div>
        </div>
      </section>

      <footer class="landing-footer">
        <span>engineeringTus</span>
        <span>Operational visibility for engineering teams.</span>
      </footer>
    </main>
  `;
}

function renderElectricity() {
  return renderElectricityPage({
    state,
    ui: { brandLogo, chip, escapeHtml, icon },
    plannerHtml: renderElectricityKwhPlannerV2({ allowSave: false }),
  });
}

function renderTusWorkspace(adminMode = false) {
  const workbook = activeTusWorkbook();
  const sheet = activeTusSheet(workbook);
  const rows = filterTusRows(sheet);
  const sheetRows = sheet.rows.length;
  const headers = sheet.headers.filter((header) => rows.some((item) => item.record[header]) || sheet.rows.some((record) => record[header]));
  const editingIndex = state.tusEditRow === "new" ? -1 : Number(state.tusEditRow);
  const editingRecord = state.tusEditRow === "new" ? {} : (Number.isFinite(editingIndex) ? sheet.rows[editingIndex] : null);
  return `
    <section class="tus-workspace">
      ${adminMode ? `
        <div class="tus-workbook-tabs">
          ${tusWorkbooks.map((item) => {
            const count = item.sheets.reduce((sum, sourceSheet) => sum + sourceSheet.rows.length, 0);
            return `<button class="${workbook.id === item.id ? "active" : ""}" type="button" data-tus-tab="${item.id}">${icon(item.icon)}<span>${escapeHtml(item.title)}</span><strong>${count}</strong></button>`;
          }).join("")}
        </div>
      ` : ""}
      <form class="tus-search" data-tus-search>
        <label class="field-label">Cari Data
          <input class="input" name="query" value="${escapeHtml(state.tusQuery || "")}" placeholder="Contoh: A101, transformer, kunci, panel">
        </label>
        <button class="btn-primary" type="submit">${icon("search")}Cari</button>
        <button class="btn-secondary" type="button" data-tus-clear>${icon("close")}Reset</button>
      </form>
      <div class="tus-section-head">
        <div>
          <p class="label">${escapeHtml(workbook.title)} · ${escapeHtml(sheet.name)}</p>
          <h2>${escapeHtml(workbook.subtitle)}</h2>
        </div>
        <div class="tus-head-actions">
          ${chip(`${rows.length} dari ${sheetRows} baris`, rows.length ? "ok" : "warn")}
          ${adminMode ? `<button class="btn-secondary" type="button" data-tus-edit-row="new">${icon("add")}Tambah Baris</button>` : ""}
        </div>
      </div>
      ${adminMode && editingRecord ? `
        <form class="tus-edit-form" data-tus-row-form>
          <input type="hidden" name="row_index" value="${state.tusEditRow === "new" ? "new" : editingIndex}">
          <div class="tus-edit-grid">
            ${sheet.headers.map((header) => `
              <label class="field-label">${escapeHtml(header)}
                <textarea class="input" name="${escapeHtml(header)}" rows="${String(editingRecord?.[header] || "").length > 80 ? 3 : 1}">${escapeHtml(editingRecord?.[header] || "")}</textarea>
              </label>
            `).join("")}
          </div>
          <div class="form-actions">
            <button class="btn-primary" type="submit">${icon("save")}Simpan Baris</button>
            <button class="btn-secondary" type="button" data-tus-cancel-edit>${icon("close")}Batal</button>
          </div>
        </form>
      ` : ""}
      <div class="tus-sheet-tabs">
        ${workbook.sheets.map((sourceSheet) => `
          <button class="${sourceSheet.name === sheet.name ? "active" : ""}" type="button" data-tus-sheet="${escapeHtml(sourceSheet.name)}">
            <span>${escapeHtml(sourceSheet.name)}</span>
            <strong>${sourceSheet.rows.length}</strong>
          </button>
        `).join("")}
      </div>
      ${rows.length ? `
        <div class="tus-table-wrap">
          <table class="tus-table">
            <thead><tr>${adminMode ? "<th>Aksi</th>" : ""}${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
            <tbody>
              ${rows.map((record) => `
                <tr>
                  ${adminMode ? `<td class="tus-actions-cell"><button class="icon-btn" type="button" data-tus-edit-row="${record.index}" aria-label="Edit">${icon("edit")}</button><button class="icon-btn" type="button" data-tus-delete-row="${record.index}" aria-label="Hapus">${icon("delete")}</button></td>` : ""}
                  ${headers.map((header) => `<td>${escapeHtml(formatTusCell(record.record[header]))}</td>`).join("")}
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
        <div class="tus-mobile-list">
          ${rows.map((record) => `
            <article class="tus-mobile-card">
              ${adminMode ? `<div class="tus-mobile-actions"><button class="btn-secondary" type="button" data-tus-edit-row="${record.index}">${icon("edit")}Edit</button><button class="btn-secondary" type="button" data-tus-delete-row="${record.index}">${icon("delete")}Hapus</button></div>` : ""}
              ${headers.map((header) => record.record[header] ? `<div><span>${escapeHtml(header)}</span><strong>${escapeHtml(formatTusCell(record.record[header]))}</strong></div>` : "").join("")}
            </article>
          `).join("")}
        </div>
      ` : `<div class="empty-state">${icon("search_off")}Data tidak ditemukan.</div>`}
    </section>
  `;
}

function renderTusDatabase(options = {}) {
  const adminMode = options.admin === true;
  return renderTusDatabasePage({
    tusWorkbooks,
    workbook: activeTusWorkbook(),
    renderWorkspace: renderTusWorkspace,
    ui: { brandLogo, escapeHtml, icon },
    adminMode,
  });
  const workbook = activeTusWorkbook();
  const sheet = activeTusSheet(workbook);
  const rows = filterTusRows(sheet);
  const totalRows = tusWorkbooks.reduce((sum, item) => sum + item.sheets.reduce((sheetSum, sourceSheet) => sheetSum + sourceSheet.rows.length, 0), 0);
  const sheetRows = sheet.rows.length;
  const headers = sheet.headers.filter((header) => rows.some((item) => item.record[header]) || sheet.rows.some((record) => record[header]));
  const editingIndex = state.tusEditRow === "new" ? -1 : Number(state.tusEditRow);
  const editingRecord = state.tusEditRow === "new" ? {} : (Number.isFinite(editingIndex) ? sheet.rows[editingIndex] : null);
  return `
    <main class="landing-page tus-page min-h-screen bg-surface text-on-surface font-body">
      <nav class="landing-nav">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="brand-wordmark" data-view="landing">${brandLogo()}<span>engineeringTus</span></button>
          <div class="landing-nav-links compact-links">
            <button class="nav-link" data-view="landing">Home</button>
            <button class="nav-link" data-view="electricity">Electricity</button>
            <button class="nav-link active" data-view="tus-database">Database TUS</button>
          </div>
          <button class="btn-primary" data-login>${icon("login")}Admin Login</button>
        </div>
      </nav>
      <section class="tus-hero">
        <div>
          <p class="label">Technical Unit Support</p>
          <h1>Database TUS</h1>
          <p>Gabungan database tools, utilitas gedung, dan kelengkapan room dalam tampilan yang mudah discan dari handphone.</p>
        </div>
        <div class="tus-summary">
          <div><strong>${totalRows}</strong><span>Total data</span></div>
          ${tusWorkbooks.map((item) => {
            const count = item.sheets.reduce((sum, sourceSheet) => sum + sourceSheet.rows.length, 0);
            return `<button class="${workbook.id === item.id ? "active" : ""}" type="button" data-tus-tab="${item.id}">${icon(item.icon)}<span>${count}</span>${escapeHtml(item.title)}</button>`;
          }).join("")}
        </div>
      </section>
      ${renderTusWorkspace(adminMode)}
      <section class="tus-workspace legacy-hidden">
        <form class="tus-search" data-tus-search>
          <label class="field-label">Cari Data
            <input class="input" name="query" value="${escapeHtml(state.tusQuery || "")}" placeholder="Contoh: A101, transformer, kunci, panel">
          </label>
          <button class="btn-primary" type="submit">${icon("search")}Cari</button>
          <button class="btn-secondary" type="button" data-tus-clear>${icon("close")}Reset</button>
        </form>
        <div class="tus-section-head">
          <div>
            <p class="label">${escapeHtml(workbook.title)} · ${escapeHtml(sheet.name)}</p>
            <h2>${escapeHtml(workbook.subtitle)}</h2>
          </div>
          <div class="tus-head-actions">
            ${chip(`${rows.length} dari ${sheetRows} baris`, rows.length ? "ok" : "warn")}
            ${adminMode ? `<button class="btn-secondary" type="button" data-tus-edit-row="new">${icon("add")}Tambah Baris</button>` : ""}
          </div>
        </div>
        ${adminMode && editingRecord ? `
          <form class="tus-edit-form" data-tus-row-form>
            <input type="hidden" name="row_index" value="${state.tusEditRow === "new" ? "new" : editingIndex}">
            <div class="tus-edit-grid">
              ${sheet.headers.map((header) => `
                <label class="field-label">${escapeHtml(header)}
                  <textarea class="input" name="${escapeHtml(header)}" rows="${String(editingRecord?.[header] || "").length > 80 ? 3 : 1}">${escapeHtml(editingRecord?.[header] || "")}</textarea>
                </label>
              `).join("")}
            </div>
            <div class="form-actions">
              <button class="btn-primary" type="submit">${icon("save")}Simpan Baris</button>
              <button class="btn-secondary" type="button" data-tus-cancel-edit>${icon("close")}Batal</button>
            </div>
          </form>
        ` : ""}
        <div class="tus-sheet-tabs">
          ${workbook.sheets.map((sourceSheet) => `
            <button class="${sourceSheet.name === sheet.name ? "active" : ""}" type="button" data-tus-sheet="${escapeHtml(sourceSheet.name)}">
              <span>${escapeHtml(sourceSheet.name)}</span>
              <strong>${sourceSheet.rows.length}</strong>
            </button>
          `).join("")}
        </div>
        ${rows.length ? `
          <div class="tus-table-wrap">
            <table class="tus-table">
              <thead>
                <tr>${adminMode ? "<th>Aksi</th>" : ""}${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr>
              </thead>
              <tbody>
                ${rows.map((record) => `
                  <tr>
                    ${adminMode ? `<td class="tus-actions-cell"><button class="icon-btn" type="button" data-tus-edit-row="${record.index}" aria-label="Edit">${icon("edit")}</button><button class="icon-btn" type="button" data-tus-delete-row="${record.index}" aria-label="Hapus">${icon("delete")}</button></td>` : ""}
                    ${headers.map((header) => `<td>${escapeHtml(formatTusCell(record.record[header]))}</td>`).join("")}
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
          <div class="tus-mobile-list">
            ${rows.map((record) => `
              <article class="tus-mobile-card">
                ${adminMode ? `<div class="tus-mobile-actions"><button class="btn-secondary" type="button" data-tus-edit-row="${record.index}">${icon("edit")}Edit</button><button class="btn-secondary" type="button" data-tus-delete-row="${record.index}">${icon("delete")}Hapus</button></div>` : ""}
                ${headers.map((header) => record.record[header] ? `<div><span>${escapeHtml(header)}</span><strong>${escapeHtml(formatTusCell(record.record[header]))}</strong></div>` : "").join("")}
              </article>
            `).join("")}
          </div>
        ` : `<div class="empty-state">${icon("search_off")}Data tidak ditemukan.</div>`}
      </section>
    </main>
  `;
}

function renderTusAdmin() {
  if (!isAdmin()) {
    return renderShell(
      `<section class="panel"><div class="panel-head"><div><p class="label">Database TUS</p><h2>Akses Ditolak</h2></div></div><p class="helper-text">Hanya admin yang dapat mengelola Database TUS.</p></section>`,
      "Database TUS",
      "Kelola workbook, sheet, dan baris data TUS.",
    );
  }
  return renderShell(
    renderTusWorkspace(true),
    "Database TUS",
    "Tambah, edit, hapus, dan simpan data TUS yang tampil pada halaman publik.",
  );
}

function renderLogin() {
  return `
    <main class="grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <div class="mb-8">
          ${brandLogo("auth-logo")}
          <p class="label">Account Access</p>
          <h1 class="mt-2 font-display text-3xl font-bold">engineeringTus</h1>
        </div>
        <form data-login-form class="space-y-4">
          <label class="field-label">Email<input name="email" type="email" class="input" autocomplete="username"></label>
          <label class="field-label">Password<input name="password" type="password" class="input" autocomplete="current-password"></label>
          ${state.authNotice ? `<p class="auth-notice">${escapeHtml(state.authNotice)}</p>` : ""}
          ${state.authError ? `<p class="auth-error">${escapeHtml(state.authError)}</p>` : ""}
          <button class="btn-primary w-full py-3" type="submit">Masuk Dashboard</button>
        </form>
        <button class="auth-switch" type="button" data-register-link>Buat akun user baru</button>
      </section>
    </main>
  `;
}

function renderSetup() {
  return `
    <main class="grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <div class="mb-8">
          ${brandLogo("auth-logo")}
          <p class="label">First Setup</p>
          <h1 class="mt-2 font-display text-3xl font-bold">Buat Admin Pertama</h1>
          <p class="helper-text mt-3">Tidak ada akun bawaan. Buat admin pertama untuk mengelola room, gateway, dan akun user.</p>
        </div>
        <form data-setup-form class="space-y-4">
          <label class="field-label">Nama Admin<input name="name" type="text" class="input" placeholder="Administrator"></label>
          <label class="field-label">Email Admin<input name="email" type="email" class="input" autocomplete="username"></label>
          <label class="field-label">Password<input name="password" type="password" class="input" placeholder="Minimal 6 karakter" autocomplete="new-password"></label>
          ${state.authError ? `<p class="auth-error">${escapeHtml(state.authError)}</p>` : ""}
          <button class="btn-primary w-full py-3" type="submit">Buat Admin</button>
        </form>
      </section>
    </main>
  `;
}

function renderRegister() {
  return `
    <main class="grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <div class="mb-8">
          ${brandLogo("auth-logo")}
          <p class="label">User Registration</p>
          <h1 class="mt-2 font-display text-3xl font-bold">engineeringTus</h1>
        </div>
        <form data-register-form class="space-y-4">
          <label class="field-label">Nama<input name="name" type="text" class="input" placeholder="Nama lengkap"></label>
          <label class="field-label">Email<input name="email" type="email" class="input" placeholder="user@engineeringtus.local"></label>
          <label class="field-label">Password<input name="password" type="password" class="input" placeholder="Minimal 4 karakter"></label>
          ${state.authNotice ? `<p class="auth-notice">${escapeHtml(state.authNotice)}</p>` : ""}
          ${state.authError ? `<p class="auth-error">${escapeHtml(state.authError)}</p>` : ""}
          <button class="btn-primary w-full py-3" type="submit">Daftar sebagai User</button>
        </form>
        <button class="auth-switch" type="button" data-login-link>Sudah punya akun? Masuk</button>
      </section>
    </main>
  `;
}

function renderUserForm(user = null) {
  const id = user?.id || "new";
  return `
    <form class="account-form" data-user-form="${id}">
      <input type="hidden" name="id" value="${user?.id || ""}">
      <label class="field-label">Nama<input class="input" name="name" value="${user?.name || ""}" placeholder="Nama akun"></label>
      <label class="field-label">Email<input class="input" name="email" type="email" value="${user?.email || ""}" placeholder="user@engineeringtus.local"></label>
      <label class="field-label">Role
        <select class="input" name="role">
          <option value="user" ${user?.role === "user" ? "selected" : ""}>User biasa</option>
          <option value="admin" ${user?.role === "admin" ? "selected" : ""}>Admin</option>
        </select>
      </label>
      <label class="field-label">Password<input class="input" name="password" type="password" placeholder="${user ? "Kosongkan jika tidak diganti" : "Password"}"></label>
      <label class="check-row"><input type="checkbox" name="active" ${user?.active === false ? "" : "checked"}> Aktif</label>
      <div class="flex flex-wrap gap-2">
        <button class="btn-primary" type="submit">${icon("save")}Simpan</button>
        ${user ? `<button class="btn-secondary" type="button" data-user-delete="${user.id}">${icon("delete")}Hapus</button>` : ""}
      </div>
    </form>
  `;
}

function renderAccounts() {
  if (!isAdmin()) {
    return renderShell(
      `<section class="panel"><div class="panel-head"><div><p class="label">Accounts</p><h2>Akses Ditolak</h2></div></div><p class="helper-text">Hanya admin yang dapat mengelola akun.</p></section>`,
      "Accounts",
      "Kelola akun engineeringTus.",
    );
  }

  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div class="panel xl:col-span-5">
          <div class="panel-head"><div><p class="label">New Account</p><h2>Tambah Akun</h2></div></div>
          ${renderUserForm()}
        </div>
        <div class="panel xl:col-span-7">
          <div class="panel-head"><div><p class="label">Admin Tools</p><h2>Kelola Akun</h2></div><button class="btn-secondary" data-load-users>${icon("refresh")}Refresh</button></div>
          <div class="account-list">
            ${state.users.length ? state.users.map(renderUserCard).join("") : `<p class="helper-text">Belum ada data akun dimuat.</p>`}
          </div>
        </div>
      </section>
    `,
    "Accounts",
    "Tambah admin, tambah user biasa, dan ubah akses akun.",
  );
}

function renderUserCard(user) {
  return `
    <details class="account-card">
      <summary>
        <span><strong>${user.name || user.email}</strong><small>${user.email}</small></span>
        <span class="flex gap-2">${chip(user.role, user.role === "admin" ? "ok" : "neutral")}${chip(user.active === false ? "inactive" : "active", user.active === false ? "warn" : "ok")}</span>
      </summary>
      ${renderUserForm(user)}
    </details>
  `;
}

function renderElectricityAdminForm(item = null) {
  const room = normalizeElectricityRoom(item || {});
  return `
    <form class="account-form" data-electricity-form>
      <input type="hidden" name="id" value="${escapeHtml(item ? room.id : "")}">
      <label class="field-label">Nama Room<input class="input" name="room_name" value="${escapeHtml(item ? room.room_name : "")}" placeholder="D107"></label>
      <label class="field-label">Nama Room Denah<input class="input" name="denah_room_name" value="${escapeHtml(item ? room.denah_room_name : "")}" placeholder="1509"></label>
      <label class="field-label">Nomor Meter<input class="input" name="meter_number" value="${escapeHtml(item ? room.meter_number : "")}" placeholder="86261269285"></label>
      <label class="field-label">Lokasi KWH<input class="input" name="kwh_location" value="${escapeHtml(item ? room.kwh_location : "")}" placeholder="DEPAN 4 ATAS"></label>
      <label class="field-label">Lokasi Panel ATS<input class="input" name="ats_location" value="${escapeHtml(item ? room.ats_location : "")}" placeholder="DEPAN 4 (3)"></label>
      <label class="field-label">Sisa KWH<input class="input" name="remaining_kwh" value="${escapeHtml(item ? room.remaining_kwh : "-")}" placeholder="-"></label>
      <label class="field-label">Kondisi Room<textarea class="input" name="condition" rows="3">${escapeHtml(item ? room.condition : "")}</textarea></label>
      <div class="flex flex-wrap gap-2">
        <button class="btn-primary" type="submit">${icon("save")}Simpan</button>
        ${item ? `<button class="btn-secondary" type="button" data-delete-electricity="${escapeHtml(room.id)}">${icon("delete")}Hapus</button>` : ""}
      </div>
    </form>
  `;
}

function renderElectricityKwhPlanner() {
  const items = resolveElectricityKwhDraft();
  const matched = items.filter((item) => item.room).length;
  return `
    <section class="panel electricity-planner">
      <div class="panel-head">
        <div>
          <p class="label">Pendataan KWH</p>
          <h2>Urutan Posisi Meter</h2>
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-primary" type="button" data-electricity-kwh-sort>${icon("sort")}Urutkan</button>
        </div>
      </div>
      <form class="electricity-planner-form" data-electricity-kwh-form>
        <label class="field-label">
          Nama room
          <textarea class="input" name="rooms" rows="4" placeholder="Contoh: A101 A102, B201 D107">${escapeHtml(state.electricityKwhInput || "")}</textarea>
        </label>
        <p class="helper-text">Pisahkan room dengan spasi atau koma. Bisa memakai nama room utama seperti D107 atau nama denah seperti 1509.</p>
      </form>
      <div class="electricity-planner-summary">
        ${chip(`${matched}/${items.length} cocok`, matched === items.length && items.length ? "ok" : "warn")}
        ${chip(state.electricityKwhSorted ? "sudah diurutkan" : "urutan input", "neutral")}
      </div>
      <div class="electricity-planner-list">
        ${items.length ? items.map((item, index) => item.room ? `
          <article class="electricity-planner-row">
            <strong>${index + 1}</strong>
            <div>
              <h3>${escapeHtml(item.room.room_name || "-")}</h3>
              <p>Denah ${escapeHtml(item.room.denah_room_name || "-")} · KWH ${escapeHtml(item.room.kwh_location || "-")}</p>
            </div>
            ${chip(item.room.remaining_kwh || "-", "ok")}
          </article>
        ` : `
          <article class="electricity-planner-row missing">
            <strong>${index + 1}</strong>
            <div>
              <h3>${escapeHtml(item.token)}</h3>
              <p>Room tidak ditemukan di database electricity.</p>
            </div>
            ${chip("missing", "warn")}
          </article>
        `).join("") : `<div class="empty-state">${icon("electric_meter")}Masukkan nama room untuk membuat urutan KWH.</div>`}
      </div>
    </section>
  `;
}

function renderElectricityKwhPlannerV2(options = {}) {
  const allowSave = options.allowSave === true;
  const items = resolveElectricityKwhDraft();
  const matched = items.filter((item) => item.room).length;
  return `
    <section class="panel electricity-planner">
      <div class="panel-head">
        <div>
          <p class="label">Pendataan KWH</p>
          <h2>Urutan Posisi Meter</h2>
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-secondary" type="button" data-electricity-kwh-generate>${icon("view_list")}Generate</button>
          <button class="btn-primary" type="button" data-electricity-kwh-sort>${icon("sort")}Urutkan</button>
        </div>
      </div>
      <form class="electricity-planner-form" data-electricity-kwh-form>
        <label class="field-label">
          Nama room
          <textarea class="input" name="rooms" rows="4" placeholder="Contoh: A101 A102, B201 D107">${escapeHtml(state.electricityKwhInput || "")}</textarea>
        </label>
        <p class="helper-text">Pisahkan room dengan spasi atau koma. Bisa memakai nama room utama seperti D107 atau nama denah seperti 1509.</p>
      </form>
      <div class="electricity-planner-summary">
        ${chip(`${matched}/${items.length} cocok`, matched === items.length && items.length ? "ok" : "warn")}
        ${chip(state.electricityKwhSorted ? "sudah diurutkan" : "urutan input", "neutral")}
      </div>
      <div class="electricity-planner-list">
        ${items.length ? items.map((item, index) => item.room ? `
          <article class="electricity-planner-row">
            <strong>${index + 1}</strong>
            <div>
              <h3>${escapeHtml(item.room.room_name || "-")}</h3>
              <p>Denah ${escapeHtml(item.room.denah_room_name || "-")} - KWH ${escapeHtml(item.room.kwh_location || "-")}</p>
            </div>
            <label class="field-label electricity-kwh-inline">
              Isi KWH
              <input class="input" data-electricity-kwh-value="${escapeHtml(item.room.id)}" value="${escapeHtml(item.room.remaining_kwh || "")}" placeholder="0.00">
            </label>
          </article>
        ` : `
          <article class="electricity-planner-row missing">
            <strong>${index + 1}</strong>
            <div>
              <h3>${escapeHtml(item.token)}</h3>
              <p>Room tidak ditemukan di database electricity.</p>
            </div>
            ${chip("missing", "warn")}
          </article>
        `).join("") : `<div class="empty-state">${icon("electric_meter")}Masukkan nama room untuk membuat urutan KWH.</div>`}
      </div>
      <div class="electricity-planner-actions">
        ${allowSave ? `<button class="btn-primary" type="button" data-electricity-kwh-save>${icon("save")}Save KWH</button>` : ""}
        <button class="btn-secondary" type="button" data-electricity-kwh-excel>${icon("download")}Generate Excel</button>
      </div>
    </section>
  `;
}

function renderElectricityAdmin() {
  if (!isAdmin()) {
    return renderShell(
      `<section class="panel"><div class="panel-head"><div><p class="label">Electricity DB</p><h2>Akses Ditolak</h2></div></div><p class="helper-text">Hanya admin yang dapat mengelola database electricity.</p></section>`,
      "Electricity DB",
      "Kelola data electricity room.",
    );
  }
  const rooms = normalizeElectricityRooms(state.electricityRooms)
    .sort((a, b) => electricityPositionScore(a) - electricityPositionScore(b));
  const pageSize = 5;
  const totalPages = Math.max(1, Math.ceil(rooms.length / pageSize));
  const currentPage = Math.min(Math.max(Number(state.electricityAdminPage || 1), 1), totalPages);
  state.electricityAdminPage = currentPage;
  const pageRooms = rooms.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Create</p><h2>Tambah Electricity Room</h2></div></div>
          ${renderElectricityAdminForm()}
        </div>
        <section class="panel xl:col-span-8">
          <div class="panel-head"><div><p class="label">PocketBase</p><h2>Database Electricity</h2></div><button class="btn-secondary" type="button" data-load-electricity>${icon("refresh")}Refresh</button></div>
          <div class="pagination-bar">
            <span>${rooms.length} room · halaman ${currentPage} dari ${totalPages}</span>
            <div class="flex flex-wrap gap-2">
              <button class="btn-secondary" type="button" data-electricity-page="${currentPage - 1}" ${currentPage <= 1 ? "disabled" : ""}>${icon("chevron_left")}Prev</button>
              <button class="btn-secondary" type="button" data-electricity-page="${currentPage + 1}" ${currentPage >= totalPages ? "disabled" : ""}>Next${icon("chevron_right")}</button>
            </div>
          </div>
          <div class="room-db-grid">
            ${pageRooms.length ? pageRooms.map((room) => `
              <details class="room-db-card">
                <summary class="room-db-card-head">
                  <div>
                    <h3>${escapeHtml(room.room_name || "-")}</h3>
                    <p>Nama room denah: ${escapeHtml(room.denah_room_name || "-")}</p>
                  </div>
                  <div class="flex flex-wrap justify-end gap-2">
                    ${chip(room.remaining_kwh || "-", "ok")}
                  </div>
                </summary>
                <div class="room-db-meta">
                  <span>Nomor Meter</span><code>${escapeHtml(room.meter_number || "-")}</code>
                  <span>Lokasi KWH</span><code>${escapeHtml(room.kwh_location || "-")}</code>
                  <span>Panel ATS</span><code>${escapeHtml(room.ats_location || "-")}</code>
                </div>
                <div class="mt-4">
                  ${renderElectricityAdminForm(room)}
                </div>
              </details>
            `).join("") : `<div class="empty-state">${icon("bolt")}Belum ada data electricity.</div>`}
          </div>
        </section>
      </section>
    `,
    "Electricity DB",
    "Tambah, edit, dan hapus database electricity yang tampil di halaman publik.",
  );
}

// Room database pagination state
let dbRoomPage = 1;
const dbRoomPageSize = 25;
let dbRoomOriginal = []; // Store original rooms for search
let dbRoomSearchQuery = "";
let dbRoomLoaded = false;

function updateRoomTable() {
  const admin = isAdmin();
  const totalPages = Math.ceil(state.dbRooms.length / dbRoomPageSize);
  const startIdx = (dbRoomPage - 1) * dbRoomPageSize;
  const paginatedRooms = state.dbRooms.slice(startIdx, startIdx + dbRoomPageSize);

  // Update counter
  const counter = document.querySelector(".panel-subtle");
  if (counter) {
    counter.textContent = `${state.dbRooms.length} rooms (${startIdx + 1}-${Math.min(startIdx + dbRoomPageSize, state.dbRooms.length)})`;
  }

  // Update table body
  const tbody = document.querySelector(".room-table tbody");
  if (tbody) {
    if (paginatedRooms.length) {
      tbody.innerHTML = paginatedRooms.map((room, idx) => `
        <tr>
          <td>${startIdx + idx + 1}</td>
          <td class="room-name-cell"><strong>${room.room_name}</strong></td>
          <td><code>${room.room_short || "-"}</code></td>
          <td><code>${room.meter_id || "-"}</code></td>
          <td><code class="aes-display">${room.aes_key || "-"}</code></td>
          <td class="action-cell">
            <button class="icon-btn small" type="button" data-action="copy-aes" data-aes="${room.aes_key || ""}" title="Copy AES">${icon("content_copy")}</button>
            <button class="icon-btn small" type="button" data-action="regenerate-aes" data-room-name="${room.room_name}" title="Regen AES">${icon("refresh")}</button>
            ${admin ? `<button class="icon-btn small" type="button" data-action="edit-room" data-room-name="${room.room_name}" data-room-short="${room.room_short || ""}" data-meter-id="${room.meter_id || ""}" data-aes-key="${room.aes_key || ""}" title="Edit">${icon("edit")}</button>` : ""}
            ${admin ? `<button class="icon-btn small danger" type="button" data-action="delete-room" data-room-name="${room.room_name}" title="Hapus">${icon("delete")}</button>` : ""}
          </td>
        </tr>
      `).join("");
    } else {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">Tidak ada room.</td></tr>`;
    }
  }

  // Update pagination
  const pagination = document.querySelector(".pagination-bar");
  if (pagination) {
    if (totalPages > 1) {
      pagination.innerHTML = `
        <button class="btn-secondary small" type="button" data-action="dbroom-first" ${dbRoomPage <= 1 ? 'disabled' : ''}>${icon("first_page")}</button>
        <button class="btn-secondary small" type="button" data-action="dbroom-prev" ${dbRoomPage <= 1 ? 'disabled' : ''}>${icon("chevron_left")}</button>
        <span class="pagination-text">${dbRoomPage} / ${totalPages}</span>
        <button class="btn-secondary small" type="button" data-action="dbroom-next" ${dbRoomPage >= totalPages ? 'disabled' : ''}>${icon("chevron_right")}</button>
        <button class="btn-secondary small" type="button" data-action="dbroom-last" ${dbRoomPage >= totalPages ? 'disabled' : ''}>${icon("last_page")}</button>
      `;
    } else {
      pagination.innerHTML = "";
    }
  }
}

function renderRoomDatabase() {
  const admin = isAdmin();
  const totalPages = Math.ceil(state.dbRooms.length / dbRoomPageSize);
  const startIdx = (dbRoomPage - 1) * dbRoomPageSize;
  const paginatedRooms = state.dbRooms.slice(startIdx, startIdx + dbRoomPageSize);

  // Show loading state if not loaded
  if (!dbRoomLoaded && state.dbRooms.length === 0) {
    return renderShell(
      `
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Database</p>
            <h2>Daftar Room</h2>
          </div>
          <button class="btn-secondary" type="button" data-action="load-rooms">${icon("sync")}Muat Data</button>
        </div>
        <p class="text-muted" style="padding:2rem;text-align:center;">
          Tekan tombol "Muat Data" untuk memuat database room.
        </p>
      </section>
      `,
      "Database Room",
      "Database semua ruangan dengan meter ID dan AES key.",
    );
  }

  return renderShell(
    `
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Database</p>
            <h2>Daftar Room</h2>
            <p class="panel-subtle">${state.dbRooms.length} rooms (${startIdx + 1}-${Math.min(startIdx + dbRoomPageSize, state.dbRooms.length)})</p>
          </div>
          <div class="flex gap-2">
            ${admin ? `<button class="btn-primary" type="button" data-action="add-room">${icon("add")}Tambah</button>` : ""}
            <button class="btn-secondary" type="button" data-action="load-rooms">${icon("sync")}Refresh</button>
          </div>
        </div>

        <div class="room-list-toolbar">
          <input class="input" type="text" id="room-search" placeholder="Cari room..." data-action="room-search" value="${dbRoomSearchQuery}">
        </div>

        <div class="room-table-container">
          <table class="room-table">
            <thead>
              <tr>
                <th>No</th>
                <th>Room</th>
                <th>Room Short</th>
                <th>Meter ID</th>
                <th>AES Key</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${
                paginatedRooms.length
                  ? paginatedRooms.map((room, idx) => `
                    <tr>
                      <td>${startIdx + idx + 1}</td>
                      <td class="room-name-cell"><strong>${room.room_name}</strong></td>
                      <td><code>${room.room_short || "-"}</code></td>
                      <td><code>${room.meter_id || "-"}</code></td>
                      <td><code class="aes-display">${room.aes_key || "-"}</code></td>
                      <td class="action-cell">
                        <button class="icon-btn small" type="button" data-action="copy-aes" data-aes="${room.aes_key || ""}" title="Copy AES">${icon("content_copy")}</button>
                        <button class="icon-btn small" type="button" data-action="regenerate-aes" data-room-name="${room.room_name}" title="Regen AES">${icon("refresh")}</button>
                        ${admin ? `<button class="icon-btn small" type="button" data-action="edit-room" data-room-name="${room.room_name}" data-room-short="${room.room_short || ""}" data-meter-id="${room.meter_id || ""}" data-aes-key="${room.aes_key || ""}" title="Edit">${icon("edit")}</button>` : ""}
                        ${admin ? `<button class="icon-btn small danger" type="button" data-action="delete-room" data-room-name="${room.room_name}" title="Hapus">${icon("delete")}</button>` : ""}
                      </td>
                    </tr>
                  `).join("")
                  : `<tr><td colspan="6" class="empty-cell">Tidak ada room.</td></tr>`
              }
            </tbody>
          </table>
        </div>

        ${totalPages > 1 ? `
        <div class="pagination-bar">
          <button class="btn-secondary small" type="button" data-action="dbroom-first" ${dbRoomPage <= 1 ? 'disabled' : ''}>${icon("first_page")}</button>
          <button class="btn-secondary small" type="button" data-action="dbroom-prev" ${dbRoomPage <= 1 ? 'disabled' : ''}>${icon("chevron_left")}</button>
          <span class="pagination-text">${dbRoomPage} / ${totalPages}</span>
          <button class="btn-secondary small" type="button" data-action="dbroom-next" ${dbRoomPage >= totalPages ? 'disabled' : ''}>${icon("chevron_right")}</button>
          <button class="btn-secondary small" type="button" data-action="dbroom-last" ${dbRoomPage >= totalPages ? 'disabled' : ''}>${icon("last_page")}</button>
        </div>
        ` : ''}
      </section>

      <!-- Modal Add/Edit Room -->
      <div id="room-modal" class="modal hidden">
        <div class="modal-backdrop" data-action="close-modal"></div>
        <div class="modal-content">
          <div class="modal-header">
            <h3 id="room-modal-title">Tambah Room</h3>
            <button class="icon-btn" type="button" data-action="close-modal">${icon("close")}</button>
          </div>
          <form class="modal-body" data-action="save-room">
            <input type="hidden" id="room-original-name" value="">
            <label class="field-label">Nama Room
              <input class="input" type="text" id="room-name" placeholder="Contoh: A101" required>
            </label>
            <label class="field-label">Room Short
              <input class="input" type="text" id="room-short" placeholder="Contoh: 1101">
            </label>
            <label class="field-label">Meter ID
              <input class="input" type="text" id="room-meter-id" placeholder="Contoh: 86271241761">
            </label>
            <p class="helper-text">AES Key akan di-generate otomatis (32 karakter hex)</p>
            <div class="modal-actions">
              <button class="btn-secondary" type="button" data-action="close-modal">Batal</button>
              <button class="btn-primary" type="submit">Simpan</button>
            </div>
          </form>
        </div>
      </div>

      <!-- Modal Delete Confirmation -->
      <div id="delete-modal" class="modal hidden">
        <div class="modal-backdrop" data-action="close-modal"></div>
        <div class="modal-content">
          <div class="modal-header">
            <h3>Hapus Room</h3>
            <button class="icon-btn" type="button" data-action="close-modal">${icon("close")}</button>
          </div>
          <div class="modal-body">
            <p>Yakin hapus room <strong id="delete-room-name"></strong>?</p>
          </div>
          <div class="modal-actions">
            <button class="btn-secondary" type="button" data-action="close-modal">Batal</button>
            <button class="btn-danger" type="button" data-action="confirm-delete-room">Hapus</button>
          </div>
        </div>
      </div>

      <!-- Modal Lamp Mapping Editor -->
      <div id="mapping-modal" class="modal hidden">
        <div class="modal-backdrop" data-action="close-modal"></div>
        <div class="modal-content modal-lg">
          <div class="modal-header">
            <h3 id="mapping-modal-title">Tambah Mapping</h3>
            <button class="icon-btn" type="button" data-action="close-modal">${icon("close")}</button>
          </div>
          <form id="mapping-form" class="modal-body">
            <input type="hidden" id="mapping-edit-id" value="">
            <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
              <label class="field-label">Room
                <select class="input" id="mapping-room-name" required>
                  <option value="">-- Pilih Room --</option>
                  ${state.rooms.map(r => `<option value="${escapeHtml(r.room_name)}">${escapeHtml(r.room_name)}</option>`).join("")}
                </select>
              </label>
              <label class="field-label">Nama Lampu
                <input class="input" type="text" id="mapping-lamp-name" placeholder="Contoh: Living Track" required>
              </label>
              <label class="field-label">Alias Lampu
                <input class="input" type="text" id="mapping-lamp-alias" placeholder="Contoh: LivTrack">
              </label>
              <label class="field-label">Lamp ID
                <input class="input" type="number" id="mapping-lamp-id" value="0" min="0" max="255" required>
              </label>
              <label class="field-label">Role
                <select class="input" id="mapping-role">
                  <option value="dimmer">Dimmer</option>
                  <option value="relay">Relay</option>
                  <option value="lcd">LCD</option>
                </select>
              </label>
              <label class="field-label">Node ID
                <input class="input" type="number" id="mapping-node-id" value="1" min="0" max="255" required>
              </label>
              <label class="field-label">Pin/Channel
                <input class="input" type="number" id="mapping-pin" value="0" min="0" max="64" required>
              </label>
              <label class="field-label">Group
                <select class="input" id="mapping-group-id">
                  ${groups.map((g, i) => `<option value="${i}">${g}</option>`).join("")}
                </select>
              </label>
            </div>
            <div class="modal-actions mt-4">
              <button class="btn-secondary" type="button" data-action="close-modal">Batal</button>
              <button class="btn-primary" type="submit">Simpan Mapping</button>
            </div>
          </form>
        </div>
      </div>
    `,
    "Database Room",
    "Database semua ruangan dengan meter ID dan AES key.",
  );
}

function renderRoomTargetSelector(label = "Pilih Room untuk Subscribe/Publish", dataAttr = "data-mapping-room-select") {
  const room = activeRoom();
  if (!room) {
    return `
      <div class="panel xl:col-span-12">
        <div class="panel-head"><div><p class="label">Room Target</p><h2>Belum ada room</h2></div></div>
        <p class="helper-text">Database room masih kosong atau belum tersinkron dari PocketBase.</p>
        <button class="btn-secondary mt-4" type="button" data-view="room-database">${icon("database")}Buka Database Room</button>
      </div>
    `;
  }
  const roomOptions = state.rooms
    .map((item) => `<option value="${item.id}" ${item.id === room.id ? "selected" : ""}>${item.room_name} - ${item.base_topic}</option>`)
    .join("");
  return `
    <div class="panel xl:col-span-12">
      <div class="panel-head"><div><p class="label">Room Target</p><h2>${room.room_name}</h2><p class="panel-subtle">${room.base_topic}</p></div></div>
      <label class="field-label">${label}
        <select class="input" ${dataAttr}>${roomOptions}</select>
      </label>
    </div>
  `;
}

function renderOtaUpdate() {
  const room = activeRoom();
  if (!room) return renderNoRoomState("OTA Update");
  const ota = state.lastOtaStatus;
  const otaUrls = { ...defaultState.otaUrls, ...(state.otaUrls ?? {}) };
  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        ${renderRoomTargetSelector("Pilih Room target OTA", "data-ota-room-select")}
        <form class="panel xl:col-span-5" data-firmware-upload-form>
          <div class="panel-head"><div><p class="label">Upload</p><h2>Firmware Bin</h2></div></div>
          <div class="space-y-4">
            <label class="field-label">Role Firmware
              <select class="input" name="role">
                <option value="gateway">Gateway</option>
                <option value="dimmer">Dimmer</option>
                <option value="relay">Relay</option>
                <option value="lcd">LCD</option>
                <option value="nextion_a">Nextion Type A</option>
                <option value="nextion_b">Nextion Type B</option>
              </select>
            </label>
            <label class="field-label">Version Label<input class="input" name="version" placeholder="2026.05.11-1"></label>
            <label class="field-label">File .bin / .tft<input class="input" name="file" type="file" accept=".bin,.tft,application/octet-stream"></label>
            <button class="btn-secondary w-full" type="submit">${icon("upload_file")}Upload & Generate URL</button>
          </div>
        </form>
        <form class="panel xl:col-span-7" data-ota-form>
          <div class="panel-head"><div><p class="label">Firmware</p><h2>OTA Manifest</h2></div></div>
          <div class="space-y-4">
            <label class="field-label">Target Module
              <select class="input" name="module">
                <option value="all">All devices</option>
                <option value="gateway">Gateway only</option>
                <option value="dimmer">Dimmer nodes</option>
                <option value="relay">Relay nodes</option>
                <option value="lcd">LCD panels</option>
              </select>
            </label>
            <label class="field-label">Version Label<input class="input" name="version" placeholder="2026.05.11-1"></label>
            <label class="field-label">Gateway .bin URL<input class="input" name="gateway_url" value="${otaUrls.gateway}" placeholder="http://server.local/firmware/gateway.bin"></label>
            <label class="field-label">Dimmer .bin URL<input class="input" name="dimmer_url" value="${otaUrls.dimmer}" placeholder="http://server.local/firmware/dimmer.bin"></label>
            <label class="field-label">Relay .bin URL<input class="input" name="relay_url" value="${otaUrls.relay}" placeholder="http://server.local/firmware/relay.bin"></label>
            <label class="field-label">LCD .bin URL<input class="input" name="lcd_url" value="${otaUrls.lcd}" placeholder="http://server.local/firmware/lcd.bin"></label>
            <button class="btn-primary w-full" type="submit">${icon("system_update_alt")}Start OTA</button>
          </div>
        </form>
        <form class="panel xl:col-span-12" data-nextion-ota-form>
          <div class="panel-head"><div><p class="label">Nextion</p><h2>TFT OTA by LCD Node ID</h2></div></div>
          <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <label class="field-label">LCD Node ID
              <select class="input" name="node_id">
                <option value="1">LCD 1 - Type A</option>
                <option value="2">LCD 2 - Type B</option>
                <option value="3">LCD 3 - Type B</option>
              </select>
            </label>
            <div class="control-form compact-form">
              <label class="field-label">Nextion Type A .tft<input class="input" type="file" accept=".tft,application/octet-stream" data-nextion-file="nextion_a"></label>
              <button class="btn-secondary" type="button" data-upload-nextion="nextion_a">${icon("upload_file")}Upload Type A</button>
              <code class="text-xs break-all">${otaUrls.nextion_a || "belum ada file Type A"}</code>
            </div>
            <div class="control-form compact-form">
              <label class="field-label">Nextion Type B .tft<input class="input" type="file" accept=".tft,application/octet-stream" data-nextion-file="nextion_b"></label>
              <button class="btn-secondary" type="button" data-upload-nextion="nextion_b">${icon("upload_file")}Upload Type B</button>
              <code class="text-xs break-all">${otaUrls.nextion_b || "belum ada file Type B"}</code>
            </div>
          </div>
          <button class="btn-primary mt-4 w-full" type="submit">${icon("developer_board")}Update Nextion Target</button>
          <p class="helper-text mt-4">Default target: LCD node 1 memakai Type A, sedangkan LCD node 2 dan 3 memakai Type B. Command tetap dikirim ke LCD node id yang dipilih.</p>
        </form>
        <section class="panel xl:col-span-12">
          <div class="panel-head"><div><p class="label">Status</p><h2>OTA Monitor</h2></div></div>
          <div class="room-db-meta">
            <span>Room</span><code>${room.room_name}</code>
            <span>Topic</span><code>${room.base_topic}/cmd/ota/start</code>
            <span>Status</span><code>${ota?.status || "Belum ada status"}</code>
            <span>Role</span><code>${ota?.role || "-"}</code>
            <span>Node</span><code>${ota?.node ?? "-"}</code>
            <span>Message</span><code>${ota?.message || "-"}</code>
          </div>
          <p class="helper-text mt-4">ESP32 harus bisa mengakses URL firmware dari jaringan WiFi perangkat. Untuk server lokal, gunakan IP komputer/server, bukan localhost.</p>
        </section>
      </section>
    `,
    "OTA Update",
    "Kirim manifest firmware ke gateway dan node pada room target.",
  );
}

function renderShell(content, title, subtitle) {
  const nav = [
    ["landing", "home", "Home"],
    ["dashboard", "home_max_dots", "Smart Home"],
    ["room-database", "database", "Database Room"],
    ["electricity-admin", "bolt", "Electricity DB"],
    ...(isAdmin() ? [["tus-admin", "edit_note", "Edit Database TUS"]] : []),
    ["ota", "system_update_alt", "OTA Update"],
    ...(isAdmin() ? [["accounts", "manage_accounts", "Accounts"], ["landing-content", "web_asset", "Landing Content"]] : []),
    ["logs", "receipt_long", "Logs"],
  ];

  const online = state.lamps.filter((lamp) => lamp.value > 0).length;
  const assigned = state.lamps.filter((lamp) => lamp.assigned).length;
  const room = activeRoom();

  // Page-specific top bar content
  const pageTopBar = getPageTopBar(state.view, { online, assigned, room });

  return `
    <main class="min-h-screen bg-surface text-on-surface font-body lg:flex">
      <aside class="sidebar-template">
        <div class="mb-8 flex items-center gap-3">
          ${brandLogo()}
          <div>
            <div class="font-display text-lg font-bold">engineeringTus</div>
            <div class="text-xs text-on-surface-variant">Admin Dashboard</div>
          </div>
        </div>
        <nav class="flex flex-col gap-1">
          ${nav
            .map(
              ([view, iconName, label]) => `
              <button class="side-link ${state.view === view ? "active" : ""}" data-view="${view}">
                ${icon(iconName, state.view === view)}<span>${label}</span>
              </button>`,
            )
            .join("")}
        </nav>
        <div class="mt-auto border-t border-outline-variant pt-4">
          <div class="status-card">
            <p class="label">Backend</p>
            <strong>Node API</strong>
            <code>/api/state</code>
            <small>${state.currentUser?.email || "not signed in"} · ${state.currentUser?.role || "guest"}</small>
            <div class="mt-2">
              <span class="chip chip-${state.connection === "online" ? "ok" : state.connection === "error" ? "bad" : "warn"}">${state.connection}</span>
            </div>
          </div>
          <button class="side-link mt-3" data-logout>${icon("logout")}<span>Logout</span></button>
        </div>
      </aside>
      <nav class="mobile-nav-template">
        <div class="mobile-brand-row">
          <button class="mobile-brand" data-view="dashboard">
            ${brandLogo()}
            <span>
              <strong>engineeringTus</strong>
              <small>Admin Dashboard</small>
            </span>
          </button>
          <div class="flex items-center gap-1">
            <button class="icon-btn" onclick="document.getElementById('mobile-menu').classList.toggle('hidden')" aria-label="Menu">${icon("menu")}</button>
            <button class="icon-btn text-error" data-logout aria-label="Logout">${icon("logout")}</button>
          </div>
        </div>
        <div id="mobile-menu" class="hidden flex-col gap-1 mt-3 pb-2" aria-label="Mobile navigation">
          ${nav
            .map(
              ([view, iconName, label]) => `
              <button class="side-link ${state.view === view ? "active" : ""}" data-view="${view}">
                ${icon(iconName, state.view === view)}<span>${label}</span>
              </button>`,
            )
            .join("")}
        </div>
      </nav>

      <!-- Main Content Area -->
      <div class="main-content-wrapper lg:ml-64">
        <!-- Page-Specific Top Bar - STICKY on ALL pages -->
        <div class="page-top-bar-wrapper px-4 py-3 lg:px-6 lg:py-4">
          <div class="page-top-bar mx-auto max-w-container-max">
            ${pageTopBar}
          </div>
        </div>

        <!-- Page Content - with top padding for visual gap from sticky header -->
        <section class="min-w-0 flex-1 pt-4">
          <div class="mx-auto max-w-container-max px-4 pb-6 lg:px-8 lg:pb-8">${content}</div>
        </section>
      </div>
    </main>
  `;
}

// Generate page-specific top bar content based on current view
function getPageTopBar(view, { online, assigned, room }) {
  const connection = state.connection;

  // Base elements
  // Broker: simple dot - green for online, red for offline/error (NO animation)
  const brokerDotColor = connection === "online" ? "bg-green-500" : connection === "error" ? "bg-red-500" : "bg-gray-400";
  const badgeDot = `<span class="inline-block w-2.5 h-2.5 rounded-full ${brokerDotColor}"></span>`;

  // Heartbeat: room-specific - check if selected room has recent heartbeat (within 30 seconds)
  const GATEWAY_ONLINE_TTL_MS = 30000; // 30 seconds
  const roomPresence = state.roomPresence || {};
  const selectedRoomPresence = roomPresence[room?.id];
  const seenAt = selectedRoomPresence?.received_at || 0;
  const isRoomOnline = room && (Date.now() - seenAt <= GATEWAY_ONLINE_TTL_MS);
  const heartbeatIconClass = isRoomOnline ? "heartbeat-alive" : "heartbeat-offline";
  const heartbeatIcon = `<span class="heartbeat-icon ${heartbeatIconClass}" id="header-heartbeat-icon">❤</span>`;

  switch(view) {
    case "dashboard":
      // Smart Home page - search input, room name large, uniform buttons, clean heartbeat
      const searchResults = state.rooms.map(r => `
        <div class="room-search-item px-3 py-2 cursor-pointer hover:bg-gray-100 text-sm ${r.id === room?.id ? 'bg-blue-50' : ''}" data-room-id="${r.id}">
          <span class="font-medium">${r.room_name}</span>
          <span class="text-gray-400 text-xs ml-2">${r.room_short || r.room_id || r.room_slug}</span>
        </div>
      `).join('');

      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3 flex-wrap">
            <span class="text-2xl font-bold text-gray-800" id="selected-room-name">
              ${room?.room_short ? `${room.room_short} - ` : ""}${room?.room_name || "Pilih Ruangan"}
            </span>
            <div class="relative">
              <div class="flex items-center gap-3 bg-white border border-gray-200 rounded-lg px-4 py-2">
                <span class="text-gray-500">${icon("search")}</span>
                <input
                  type="text"
                  id="room-search-input"
                  class="border-none outline-none bg-transparent w-32 lg:w-48 text-sm"
                  placeholder="Cari ruangan..."
                >
              </div>
              <div id="room-search-dropdown" class="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-60 overflow-y-auto z-50 hidden">
                ${searchResults}
              </div>
            </div>
            <div class="flex items-center gap-2">
              <button class="btn-action" data-sync>${icon("sync")}<span>Sync</span></button>
              ${room ? `<button class="btn-action" data-view="settings">${icon("settings")}<span>Settings</span></button>` : ""}
            </div>
          </div>
          <div class="flex items-center gap-4 text-sm">
            <div class="flex items-center gap-2">
              <span>📡</span>
              <span class="hidden lg:inline">Broker</span>
              ${badgeDot}
            </div>
            <div class="hidden md:flex items-center gap-4">
              <div class="flex items-center gap-1">
                <span>💡</span>
                <span class="font-semibold">${online}/${state.lamps.length}</span>
              </div>
              <div class="flex items-center gap-1">
                <span>🔗</span>
                <span class="font-semibold">${assigned}/${state.lamps.length}</span>
              </div>
            </div>
            ${heartbeatIcon}
          </div>
        </div>
      `;

    case "settings":
      // Room Settings page - only accessible from Dashboard
      return `
        <div class="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <button class="btn-action" data-view="dashboard">${icon("arrow_back")}<span>Back</span></button>
            <span class="text-xl">⚙️</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">Room Settings</h1>
              <p class="text-xs text-gray-500 hidden lg:block">Konfigurasi ${room?.room_name || "room"}</p>
            </div>
          </div>
          <div class="flex items-center gap-4 text-sm">
            <div class="flex items-center gap-2">
              ${badgeDot}
              <span class="hidden lg:inline">${connection}</span>
            </div>
            ${room ? `<span class="text-sm text-gray-600 font-medium">${room.room_name}</span>` : ""}
          </div>
        </div>
      `;

    case "room-database":
      // Room Database page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">🗄️</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">Database Room</h1>
              <p class="text-xs text-gray-500 hidden lg:block">${state.dbRooms.length} rooms terdaftar</p>
            </div>
          </div>
          <div class="flex items-center gap-4 text-sm">
            <div class="flex items-center gap-2">
              ${badgeDot}
              <span class="hidden lg:inline">${connection}</span>
            </div>
            ${isAdmin() ? `<span class="chip chip-ok">Admin</span>` : `<span class="chip chip-neutral">User</span>`}
          </div>
        </div>
      `;

    case "ota":
      // OTA Update page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">📦</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">OTA Update</h1>
              <p class="text-xs text-gray-500 hidden lg:block">Update firmware over-the-air</p>
            </div>
          </div>
          <div class="flex items-center gap-4 text-sm">
            ${badgeDot}
            <span class="hidden lg:inline">${connection}</span>
          </div>
        </div>
      `;

    case "logs":
      // Logs page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">📋</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">System Logs</h1>
              <p class="text-xs text-gray-500 hidden lg:block">${state.logs.length} events</p>
            </div>
          </div>
          <button class="btn-secondary btn-sm" data-clear-logs>${icon("delete")}Clear</button>
        </div>
      `;

    case "electricity-admin":
      // Electricity Admin page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">⚡</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">Electricity DB</h1>
              <p class="text-xs text-gray-500 hidden lg:block">Kelola data electricity room</p>
            </div>
          </div>
          <div class="flex items-center gap-4 text-sm">
            ${badgeDot}
            <span class="hidden lg:inline">${connection}</span>
          </div>
        </div>
      `;

    case "accounts":
      // Accounts page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">👥</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">Accounts</h1>
              <p class="text-xs text-gray-500 hidden lg:block">${state.users.length} users</p>
            </div>
          </div>
          <span class="chip chip-ok">Admin</span>
        </div>
      `;

    case "landing-content":
      // Landing Content page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">🌐</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">Landing Content</h1>
              <p class="text-xs text-gray-500 hidden lg:block">Edit halaman publik</p>
            </div>
          </div>
          <span class="chip chip-ok">Admin</span>
        </div>
      `;

    case "tus-admin":
      // TUS Admin page
      return `
        <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">📝</span>
            <div>
              <h1 class="text-lg font-bold lg:text-xl">Edit Database TUS</h1>
              <p class="text-xs text-gray-500 hidden lg:block">Kelola data TUS</p>
            </div>
          </div>
          <span class="chip chip-ok">Admin</span>
        </div>
      `;

    default:
      // Default fallback for other pages
      return `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-3">
            <span class="text-xl">📱</span>
            <span class="text-lg font-bold">${title || "Dashboard"}</span>
          </div>
          <div class="flex items-center gap-3">
            ${badgeDot}
            <span class="text-sm">${connection}</span>
          </div>
        </div>
      `;
  }
}

function renderDashboard() {
  const room = activeRoom();
  if (!room) return renderNoRoomState("Smart Home");
  const online = state.lamps.filter((lamp) => lamp.value > 0).length;
  const assigned = state.lamps.filter((lamp) => lamp.assigned).length;
  const latestAck = Object.values(state.commandAcks ?? {}).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const roomOptions = state.rooms
    .map((item) => `<option value="${item.id}" ${item.id === room.id ? "selected" : ""}>${item.room_name}</option>`)
    .join("");

  const selectedLamp = state.lamps.find((lamp) => (lamp.alias || lamp.name) === state.selectedMappingLamp) ?? state.lamps[0];
  const mapping = { ...defaultState.mappingDraft, ...(state.mappingDraft ?? {}) };

  return renderShell(
    `
      <section class="grid grid-cols-1 gap-4 xl:grid-cols-4">
        <!-- Live Lamp State + Quick Command in one box -->
        <div class="panel xl:col-span-3">
          <!-- Quick Command at top -->
          <div class="quick-command-bar">
            <span class="quick-command-label">Quick Command</span>
            <form class="quick-command-form" data-lamp-command-form>
              <label class="quick-select-label">
                ${lampStepper("command", state.selectedCommandLamp)}
              </label>
              <label class="quick-range-label">
                <span>Dim</span>
                <input class="range" name="value" type="range" min="0" max="255" value="255">
              </label>
              <div class="quick-buttons">
                <button class="btn-primary btn-sm" type="button" data-command-lamp-on>${icon("toggle_on")}ON</button>
                <button class="btn-secondary btn-sm" type="button" data-command-lamp-off>${icon("toggle_off")}OFF</button>
                <button class="btn-secondary btn-sm" type="button" data-command-lamp-dim>${icon("tune")}Dim</button>
              </div>
              ${latestAck ? `<span class="ack-inline">${latestAck.stage} ${latestAck.ok === false ? "✗" : "✓"}</span>` : ""}
            </form>
          </div>
          <!-- Live Lamp State below -->
          <div class="panel-head"><div><p class="label">Status Lampu</p><h2>Live Lamp State</h2></div></div>
          <div class="status-lamp-grid">
            ${state.lamps
              .map(
                (lamp) => `
                <article class="lamp-status-box ${lamp.value > 0 ? "active" : ""}" title="${lamp.name}">
                  <span class="lamp-dot"></span>
                  <div>
                    <h3>${lamp.name}</h3>
                    <p>${groups[lamp.group] ?? "No Group"}</p>
                  </div>
                  ${chip(lamp.value > 0 ? "ON" : "OFF", lamp.value > 0 ? "ok" : "neutral")}
                </article>`,
              )
              .join("")}
          </div>
        </div>

        <!-- Right column -->
        <div class="right-column-stack">
          <!-- Group Zones -->
          <div class="panel">
            <div class="panel-head"><div><p class="label">Group Zones</p><h2>Room Zones</h2></div></div>
            <div class="space-y-2 text-sm">
              ${groups
                .map(
                  (group, id) => `
                  <div class="group-row">
                    <div><strong>${group}</strong><span class="text-muted text-xs ml-2">${state.lamps.filter((lamp) => lamp.group === id).length}</span></div>
                    <div class="flex gap-1">
                      <button class="icon-btn" data-group-off="${id}">${icon("toggle_off")}</button>
                      <button class="icon-btn primary" data-group-on="${id}">${icon("toggle_on")}</button>
                    </div>
                  </div>`,
                )
                .join("")}
            </div>
          </div>
        </div>
      </section>

      <!-- Mapping Summary & Initial Room Config - Side by side -->
      <div class="mapping-panels-grid mt-4">
        <!-- Left: Initial Room Config -->
        <section class="panel">
          <div class="panel-head"><div><p class="label">Initial Room Config</p><h2>Virtual To Physical</h2></div></div>
          <form class="v2p-grid" data-lamp-map-form>
            <div class="v2p-left">
              <label class="field-label">Nama Lampu
                ${lampStepper("mapping", selectedLamp?.alias || selectedLamp?.name)}
              </label>
              <label class="field-label">Role Node<select class="input" name="role">${roles.map((role) => `<option ${mapping.role === role ? "selected" : ""}>${role}</option>`).join("")}</select></label>
              ${numberStepper("ID Node", "node", mapping.node ?? 1, 0, 255)}
              ${numberStepper("Channel Node", "pin", mapping.pin ?? 0, 0, 64)}
              <label class="field-label">Group Lampu
                <select class="input" name="group">
                  ${groups.map((group, id) => `<option value="${id}" ${Number(mapping.group ?? 0) === id ? "selected" : ""}>${group}</option>`).join("")}
                </select>
              </label>
              <div class="form-actions">
                <button class="btn-primary" type="submit" data-mapping-save>${icon("settings_input_hdmi")}MAPPING</button>
                <button class="btn-secondary" type="button" data-get-map>${icon("download")}Load</button>
                <button class="btn-secondary" type="button" data-clear-map>${icon("delete")}Clear</button>
              </div>
            </div>
            <div class="v2p-right">
              <p class="label">Physical Test</p>
              <div class="multi-stepper compact-multi-stepper">
                <button class="icon-btn" type="button" data-mapping-multi-remove>${icon("remove")}</button>
                <input class="input" name="multiPins" value="${state.mappingMultiChannels || "0,1,2,3"}" readonly>
                <button class="icon-btn primary" type="button" data-mapping-multi-add>${icon("add")}</button>
              </div>
              <div class="physical-test-actions">
                <button class="btn-primary" type="button" data-mapping-channel-on>${icon("toggle_on")}Ch ON</button>
                <button class="btn-secondary" type="button" data-mapping-channel-off>${icon("toggle_off")}Ch OFF</button>
                <button class="btn-primary" type="button" data-mapping-multi-on>${icon("select_all")}Multi ON</button>
                <button class="btn-secondary" type="button" data-mapping-multi-off>${icon("deselect")}Multi OFF</button>
              </div>
            </div>
          </form>
        </section>

        <!-- Right: Mapping Summary Database -->
        <section class="panel">
          <div class="panel-head"><div><p class="label">Mapping Database</p><h2>Rangkuman Mapping</h2></div>
            <button class="btn-secondary" type="button" data-open-mapping-modal>${icon("add")}Tambah</button>
          </div>
          <div class="mapping-summary-list" data-mapping-summary>
            ${renderMappingSummaryTable(state.lampMappings, state.rooms)}
          </div>
        </section>
      </div>
    `,
    "Smart Home",
    "Dashboard kontrol lamp, group, dan monitoring state dari room target.",
  );
}

function renderSettings() {
  const room = activeRoom();
  if (!room) return renderNoRoomState("Room Settings");
  const roomOptions = state.rooms
    .map((item) => `<option value="${item.id}" ${item.id === room.id ? "selected" : ""}>${item.room_name} - ${item.room_id || item.room_slug}</option>`)
    .join("");
  return renderShell(
    `
      <form class="grid grid-cols-1 gap-6 xl:grid-cols-12" data-room-form>
        <section class="panel xl:col-span-12">
          <div class="panel-head"><div><p class="label">Editor</p><h2>Room Target</h2><p class="panel-subtle">${room.base_topic}</p></div></div>
          <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <label class="field-label lg:col-span-2">Pilih Room dari Database
              ${searchableRoomSelect("room", room.id, state.rooms)}
            </label>
            <div class="form-actions self-end">
              <button class="btn-secondary" type="button" data-view="room-database">${icon("database")}Database Room</button>
              <button class="btn-secondary" type="button" data-delete-active-room>${icon("delete")}Delete Room</button>
            </div>
          </div>
        </section>
        <section class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Room</p><h2>Identity</h2></div></div>
          <div class="space-y-4">
            <label class="field-label">Site ID<input class="input" name="site_id" value="${room.site_id || "site-a"}" placeholder="hotel-a"></label>
            <label class="field-label">Floor ID<input class="input" name="floor_id" value="${room.floor_id || "floor-01"}" placeholder="floor-03"></label>
            <label class="field-label">Room ID<input class="input" name="room_id" value="${room.room_id || room.room_slug}" placeholder="room-301"></label>
            <label class="field-label">Room Name<input class="input" name="room_name" value="${room.room_name}"></label>
            <label class="field-label">Lamp Count<input class="input" name="lamp_count" type="number" min="1" max="64" value="${room.lamp_count}"></label>
            <label class="field-label">Group Count<input class="input" name="group_count" type="number" min="1" max="16" value="${room.group_count}"></label>
          </div>
        </section>
        <section class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Security</p><h2>AES Registry</h2></div><button class="btn-secondary" type="button" data-generate-aes>${icon("refresh")}Generate</button></div>
          <label class="field-label">AES 128-bit<input class="input font-mono" name="aes_key" value="${room.aes_key}" placeholder="Generate untuk membuat key" readonly></label>
          <div class="mt-4 rounded border border-outline-variant bg-surface-container-low p-3 text-sm">
            <p class="helper-text">Key ini hanya disimpan di database room. ESP32 diisi manual lewat Serial Monitor.</p>
            <code class="mt-2 block break-all">set aes ${room.aes_key || "&lt;generate dulu&gt;"}</code>
          </div>
          <button class="btn-secondary mt-4 w-full justify-center" type="button" data-copy-aes-command>${icon("content_copy")}Copy Serial Command</button>
        </section>
        <section class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Network</p><h2>Topics</h2></div></div>
          <label class="field-label">MQTT WebSocket<input class="input" name="broker_url" value="${room.broker_url}"></label>
          <div class="mt-4 rounded border border-outline-variant bg-surface-container-low p-3 text-sm">
            <p><strong>Base:</strong> ${room.base_topic}</p>
            <p><strong>Gateway:</strong> ${room.gateway_topic}</p>
          </div>
        </section>
        <section class="panel xl:col-span-12">
          <div class="flex flex-wrap gap-3">
            <button class="btn-primary" type="submit">${icon("save")}Update Room Database</button>
            <button class="btn-secondary" type="button" data-load-pb>${icon("cloud_download")}Load Backend</button>
            <button class="btn-secondary" type="button" data-setup-room>${icon("home_work")}Setup Room dari TUS</button>
          </div>
        </section>
      </form>
    `,
    "Room Settings",
    "Editor konfigurasi room target: ubah identity, generate AES, update database, atau hapus room.",
  );
}

function renderLandingContentAdmin() {
  if (!isAdmin()) {
    return renderShell(
      `<section class="panel"><div class="panel-head"><div><p class="label">Landing Content</p><h2>Akses Ditolak</h2></div></div><p class="helper-text">Hanya admin yang dapat mengubah konten landing page.</p></section>`,
      "Landing Content",
      "Kelola tampilan publik engineeringTus.",
    );
  }
  const landing = normalizeLandingContent(state.landingContent);
  return renderShell(
    `
      <form class="landing-admin-form" data-landing-content-form>
        <section class="panel">
          <div class="panel-head"><div><p class="label">Hero Slider</p><h2>Gambar awal landing</h2><p class="panel-subtle">Update terakhir: ${escapeHtml(landing.updated_at || "belum ada")}</p></div></div>
          <div class="landing-admin-grid">
            ${landing.slides.map((slide, index) => `
              <article class="landing-admin-card">
                <img src="${escapeHtml(slide.image)}" alt="Slide ${index + 1}">
                <input type="hidden" name="slide_${index}_image" value="${escapeHtml(slide.image)}">
                <label class="field-label">Upload Gambar<input class="input" type="file" name="slide_${index}_image_file" accept="image/*"></label>
                <label class="field-label">Judul<input class="input" name="slide_${index}_title" value="${escapeHtml(slide.title)}"></label>
                <label class="field-label">Deskripsi<textarea class="input" name="slide_${index}_text" rows="3">${escapeHtml(slide.text)}</textarea></label>
              </article>
            `).join("")}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><div><p class="label">Schedule</p><h2>Gambar jadwal engineering</h2></div></div>
          <div class="landing-admin-split">
            <img src="${escapeHtml(landing.schedule.image)}" alt="Jadwal engineering">
            <div class="control-form">
              <input type="hidden" name="schedule_image" value="${escapeHtml(landing.schedule.image)}">
              <label class="field-label">Upload Gambar Jadwal<input class="input" type="file" name="schedule_image_file" accept="image/*"></label>
              <label class="field-label">Judul<input class="input" name="schedule_title" value="${escapeHtml(landing.schedule.title)}"></label>
              <label class="field-label">Keterangan<textarea class="input" name="schedule_text" rows="3">${escapeHtml(landing.schedule.text)}</textarea></label>
            </div>
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><div><p class="label">Overhandle</p><h2>Tambah satu serah terima lapangan</h2><p class="panel-subtle">Landing menampilkan maksimal 8 overhandle pertama; sisanya disembunyikan dari tampilan ringkas.</p></div></div>
          ${landing.handovers.map((item, index) => `
            <input type="hidden" name="handover_${index}_time" value="${escapeHtml(item.time)}">
            <input type="hidden" name="handover_${index}_title" value="${escapeHtml(item.title)}">
            <input type="hidden" name="handover_${index}_text" value="${escapeHtml(item.text)}">
          `).join("")}
          <div class="landing-admin-overhandle">
            <label class="field-label">Jam<input class="input" name="handover_new_time" placeholder="Contoh: 08:00"></label>
            <label class="field-label">Judul<input class="input" name="handover_new_title" placeholder="Contoh: Panel D Tower"></label>
            <label class="field-label">Catatan<textarea class="input" name="handover_new_text" rows="3" placeholder="Catatan overhandle terbaru"></textarea></label>
          </div>
          <div class="handover-admin-preview">
            ${landing.handovers.length ? landing.handovers.map((item) => `<div><strong>${escapeHtml(item.time)} · ${escapeHtml(item.title)}</strong><span>${escapeHtml(item.text)}</span></div>`).join("") : `<p class="helper-text">Belum ada overhandle.</p>`}
          </div>
        </section>

        <section class="panel">
          <div class="panel-head"><div><p class="label">Coordination Line</p><h2>Gambar dan keterangan tiap line</h2><p class="panel-subtle">Setiap kartu di landing memakai gambar, nama, dan keterangan dari input di bawah.</p></div></div>
          <div class="landing-admin-split mb-6 coordination-section-image-admin">
            <img src="${escapeHtml(landing.teamImage)}" alt="Team engineering">
            <div class="control-form">
              <input type="hidden" name="team_image" value="${escapeHtml(landing.teamImage)}">
              <label class="field-label">Backup Gambar Section<input class="input" type="file" name="team_image_file" accept="image/*"></label>
              <p class="helper-text">Gambar ini disimpan sebagai fallback, sedangkan tampilan utama memakai gambar masing-masing line.</p>
            </div>
          </div>
          <div class="landing-admin-grid">
            ${landing.team.map((member, index) => `
              <article class="landing-admin-card">
                ${member.image ? `<img src="${escapeHtml(member.image)}" alt="${escapeHtml(member.name)}">` : `<div class="landing-admin-empty">${icon(member.icon)}</div>`}
                <input type="hidden" name="team_${index}_image" value="${escapeHtml(member.image)}">
                <label class="field-label">Upload Gambar Line ${escapeHtml(member.role)}<input class="input" type="file" name="team_${index}_image_file" accept="image/*"></label>
                <label class="field-label">Nama Line<input class="input" name="team_${index}_name" value="${escapeHtml(member.name)}"></label>
                <label class="field-label">Keterangan Line<textarea class="input" name="team_${index}_text" rows="4">${escapeHtml(member.text)}</textarea></label>
              </article>
            `).join("")}
          </div>
        </section>

        <section class="panel">
          <div class="form-actions">
            <button class="btn-primary" type="submit">${icon("save")}Simpan Landing Page</button>
            <button class="btn-secondary" type="button" data-view="landing">${icon("visibility")}Lihat Landing</button>
          </div>
        </section>
      </form>
    `,
    "Landing Content",
    "Input gambar jadwal, overhandle, building management, supervisor, dan staff engineering.",
  );
}

function numberStepper(label, name, value, min, max) {
  return `
    <label class="field-label">${label}
      <div class="number-stepper" data-stepper="${name}" data-min="${min}" data-max="${max}">
        <button class="icon-btn" type="button" data-step-minus="${name}">${icon("remove")}</button>
        <input class="input" name="${name}" value="${value}" inputmode="numeric" readonly>
        <button class="icon-btn primary" type="button" data-step-plus="${name}">${icon("add")}</button>
      </div>
    </label>
  `;
}

function lampStepper(scope, selectedKey) {
  const selectedLamp = findLampByKey(selectedKey) ?? state.lamps[0];
  const selectedIndex = Math.max(0, state.lamps.findIndex((lamp) => lamp.id === selectedLamp?.id));
  return `
    <div class="lamp-stepper" data-lamp-stepper="${scope}" data-index="${selectedIndex}">
      <button class="icon-btn" type="button" data-lamp-step-minus="${scope}">${icon("remove")}</button>
      <div class="lamp-stepper-display">
        <strong>${selectedLamp?.name ?? "No Lamp"}</strong>
        <span>${groups[selectedLamp?.group] ?? "No Group"}</span>
      </div>
      <button class="icon-btn primary" type="button" data-lamp-step-plus="${scope}">${icon("add")}</button>
      <input type="hidden" name="lamp" value="${selectedLamp?.alias || selectedLamp?.name || ""}">
    </div>
  `;
}

function publishLampCommandFromForm(value) {
  const form = document.querySelector("[data-lamp-command-form]");
  if (!form) return;
  const selectedLamp = findLampByKey(form.elements.lamp.value);
  if (!selectedLamp) return;
  state.selectedCommandLamp = selectedLamp.alias || selectedLamp.name;
  setLamp(selectedLamp.id, value);
}

function saveLiveControlFromForm() {
  const form = document.querySelector("[data-live-control-form]");
  if (!form) return;
  const data = Object.fromEntries(new FormData(form));
  state.liveControl = {
    role: data.role || state.liveControl?.role || "dimmer",
    node: Number(data.node ?? state.liveControl?.node ?? 1),
    channel: Number(data.channel ?? state.liveControl?.channel ?? 0),
    multiChannels: String(data.multiChannels || state.liveControl?.multiChannels || "0,2"),
  };
  saveState();
}

function saveMappingDraftFromForm() {
  const form = document.querySelector("[data-lamp-map-form]");
  if (!form) return null;
  const data = Object.fromEntries(new FormData(form));
  const selectedLamp = findLampByKey(data.lamp);
  if (!selectedLamp) return null;
  const mapped = {
    role: data.role || selectedLamp.role || "dimmer",
    node: Number(data.node ?? state.mappingDraft?.node ?? 1),
    pin: Number(data.pin ?? state.mappingDraft?.pin ?? 0),
    group: Number(data.group ?? state.mappingDraft?.group ?? 0),
  };
  state.selectedMappingLamp = data.lamp;
  state.mappingDraft = mapped;
  state.mappingMultiChannels = String(data.multiPins || state.mappingMultiChannels || defaultState.mappingMultiChannels);
  saveState();
  return { ...selectedLamp, ...mapped, multiPins: state.mappingMultiChannels };
}

function publishLiveChannel(value) {
  const form = document.querySelector("[data-live-control-form]");
  if (!form) return;
  saveLiveControlFromForm();
  const data = Object.fromEntries(new FormData(form));
  publish(`cmd/node/${data.role}/${Number(data.node)}/set/${Number(data.channel)}`, { v: value });
}

function publishLiveMultiChannel(value) {
  const form = document.querySelector("[data-live-control-form]");
  if (!form) return;
  saveLiveControlFromForm();
  const data = Object.fromEntries(new FormData(form));
  const channels = parseMultiChannels(data.multiChannels);
  publish(`cmd/node/${data.role}/${Number(data.node)}/set`, { p: channels, v: value });
}

function publishMappingChannel(value) {
  const selectedLamp = saveMappingDraftFromForm();
  if (!selectedLamp) return;
  const role = selectedLamp.role || "dimmer";
  const node = Number(selectedLamp.node ?? 1);
  const channel = Number(selectedLamp.pin ?? 0);
  state.lamps = state.lamps.map((lamp) => (lamp.id === selectedLamp.id ? { ...lamp, value } : lamp));
  saveState();
  // Payload HARUS include pin untuk mapping physical
  publish(`cmd/node/${role}/${node}/set/${channel}`, {
    v: value,
    p: channel,  // pin/channel untuk mapping physical
    lamp: selectedLamp.alias || selectedLamp.name || selectedLamp.id
  });
}

function publishMappingMultiChannel(value) {
  const selectedLamp = saveMappingDraftFromForm();
  if (!selectedLamp) return;
  const role = selectedLamp.role || "dimmer";
  const node = Number(selectedLamp.node ?? 1);
  const channels = parseMultiChannels(selectedLamp.multiPins || state.mappingMultiChannels);
  // Payload HARUS include pin untuk mapping physical
  publish(`cmd/node/${role}/${node}/set`, {
    p: channels,
    v: value,
    lamp: selectedLamp.alias || selectedLamp.name || selectedLamp.id
  });
}

function publishMappingPairing() {
  const selectedLamp = saveMappingDraftFromForm();
  if (!selectedLamp) return;
  const role = "dimmer";
  const node = Number(selectedLamp.node ?? 1);
  const channel = Number(selectedLamp.pin ?? 0);
  publish(`cmd/node/${role}/${node}/pair/${channel}`, { role, node, channel, lamp: selectedLamp.alias || selectedLamp.name || selectedLamp.id });
}

function parseMultiChannels(value) {
  return String(value)
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isInteger(item) && item >= 0);
}

function updateMultiChannels(direction) {
  const input = document.querySelector("[data-live-control-form] [name='multiChannels']");
  if (!input) return;
  const channels = parseMultiChannels(input.value);
  if (direction > 0) {
    channels.push(channels.length ? Math.max(...channels) + 1 : 0);
  } else {
    channels.pop();
  }
  input.value = channels.join(",");
  saveLiveControlFromForm();
}

function updateMappingMultiChannels(direction) {
  const input = document.querySelector("[data-lamp-map-form] [name='multiPins']");
  if (!input) return;
  const channels = parseMultiChannels(input.value);
  if (direction > 0) {
    channels.push(channels.length ? Math.max(...channels) + 1 : 0);
  } else {
    channels.pop();
  }
  input.value = channels.join(",");
  saveMappingDraftFromForm();
}

function renderLogsPage() {
  return renderShell(
    `<section class="panel"><div class="panel-head"><div><p class="label">Telemetry</p><h2>MQTT And System Logs</h2></div><button class="btn-secondary" data-clear-logs>Clear</button></div>${renderLogList(60)}</section>`,
    "Logs",
    "Riwayat publish, subscribe, backend, dan error runtime.",
  );
}

function metricCard(label, value, detail, iconName) {
  return `
    <article class="metric-card">
      <div class="flex items-center justify-between">${icon(iconName)}${chip(label)}</div>
      <strong>${value}</strong>
      <p>${detail}</p>
    </article>
  `;
}

function renderLogList(limit) {
  const logs = state.logs.slice(0, limit);
  if (!logs.length) return `<div class="empty-state">${icon("receipt_long")}Belum ada event.</div>`;
  return `<div class="log-list">${logs.map((log) => `<div><span>${log.at}</span><strong>${log.type}</strong><p>${log.message}</p><code>${log.payload}</code></div>`).join("")}</div>`;
}

function renderNoRoomState(title) {
  return renderShell(
    `<section class="panel"><div class="panel-head"><div><p class="label">Database Room</p><h2>Belum ada room aktif</h2></div></div><p class="helper-text">Pilih room terlebih dahulu di halaman Smart Home, kemudian akses Settings dari tombol yang tersedia.</p><div class="form-actions mt-4"><button class="btn-primary" type="button" data-view="dashboard">${icon("home")}Buka Smart Home</button><button class="btn-secondary" type="button" data-view="room-database">${icon("database")}Database Room</button></div></section>`,
    title,
    "Pilih room di Smart Home terlebih dahulu.",
  );
}

function render() {
  const app = document.querySelector("#app");
  if (state.view === "setup") app.innerHTML = renderSetup();
  else if (state.view === "login") app.innerHTML = renderLogin();
  else if (state.view === "register") app.innerHTML = renderRegister();
  else if (state.view === "landing") app.innerHTML = renderLanding();
  else if (state.view === "electricity") app.innerHTML = renderElectricity();
  else if (state.view === "tus-database") app.innerHTML = renderTusDatabase();
  else if (!state.loggedIn) app.innerHTML = renderLogin();
  else if (state.view === "tus-admin") app.innerHTML = renderTusAdmin();
  else if (state.view === "room-database") {
    app.innerHTML = renderRoomDatabase();
  }
  else if (state.view === "electricity-admin") app.innerHTML = renderElectricityAdmin();
  else if (state.view === "settings") app.innerHTML = renderSettings();
  else if (state.view === "ota") app.innerHTML = renderOtaUpdate();
  else if (state.view === "accounts") app.innerHTML = renderAccounts();
  else if (state.view === "landing-content") app.innerHTML = renderLandingContentAdmin();
  else if (state.view === "logs") app.innerHTML = renderLogsPage();
  else app.innerHTML = renderDashboard();

  // Update heartbeat display after render
  updateHeartbeatDisplay();

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextView = button.dataset.view;
      const publicViews = ["landing", "electricity", "tus-database"];
      const mustLoginFromLanding = state.view === "landing" && nextView !== "landing";
      if (!publicViews.includes(nextView) && (!authToken || mustLoginFromLanding)) {
        if (mustLoginFromLanding) {
          authToken = "";
          sessionStorage.removeItem(AUTH_STORAGE_KEY);
          state.loggedIn = false;
          state.currentUser = null;
        }
        state.view = "login";
      } else {
        state.authError = "";
        state.authNotice = "";
        state.view = nextView;
      }
      saveState();
      render();
    });
  });
  document.querySelectorAll("[data-login]").forEach((button) => {
    button.addEventListener("click", () => {
      authToken = "";
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      state.loggedIn = false;
      state.currentUser = null;
      state.authError = "";
      state.authNotice = "";
      state.view = state.setupRequired ? "setup" : "login";
      render();
    });
  });
  document.querySelectorAll("[data-team-scroll]").forEach((button) => {
    button.addEventListener("click", () => {
      const rail = document.querySelector("[data-team-rail]");
      const direction = Number(button.dataset.teamScroll || 1);
      rail?.scrollBy({ left: direction * Math.round(rail.clientWidth * 0.86), behavior: "smooth" });
    });
  });
  document.querySelector("[data-register-link]")?.addEventListener("click", () => {
    state.authError = "";
    state.authNotice = "";
    state.view = "register";
    saveState();
    render();
  });
  document.querySelector("[data-login-link]")?.addEventListener("click", () => {
    state.authError = "";
    state.authNotice = "";
    state.view = state.setupRequired ? "setup" : "login";
    saveState();
    render();
  });
  document.querySelector("[data-setup-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.authError = "";
    state.authNotice = "";
    try {
      const result = await apiRequest("/auth/setup", {
        method: "POST",
        body: JSON.stringify({ name: data.name, email: data.email, password: data.password }),
      });
      authToken = result.token;
      sessionStorage.setItem(AUTH_STORAGE_KEY, authToken);
      state.setupRequired = false;
      state.authError = "";
      state.authNotice = "";
      state.currentUser = result.user;
      state.loggedIn = true;
      state.view = "dashboard";
      addLog("auth", "Admin pertama dibuat", result.user.email);
      await syncStateFromBackend({ background: false });
      startBackendPolling();
      saveState();
      render();
    } catch (error) {
      state.authError = humanizeAuthError(error.message);
      addLog("auth-error", "Setup admin gagal", error.message);
      render();
    }
  });
  document.querySelector("[data-login-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.authError = "";
    state.authNotice = "";
    try {
      const result = await apiRequest("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: data.email, password: data.password }),
      });
      authToken = result.token;
      sessionStorage.setItem(AUTH_STORAGE_KEY, authToken);
      state.authError = "";
      state.authNotice = "";
      state.currentUser = result.user;
      state.loggedIn = true;
      state.view = "dashboard";
      addLog("auth", "User signed in", result.user.email);
      await syncStateFromBackend({ background: false });
      if (isAdmin()) await loadUsers();
      startBackendPolling();
      saveState();
      render();
    } catch (error) {
      state.authError = humanizeAuthError(error.message);
      if (error.message === "setup_required") state.view = "setup";
      addLog("auth-error", "Login gagal", error.message);
      render();
    }
  });
  document.querySelector("[data-register-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.authError = "";
    state.authNotice = "";
    try {
      const result = await apiRequest("/auth/register", {
        method: "POST",
        body: JSON.stringify({ name: data.name, email: data.email, password: data.password }),
      });
      state.authError = "";
      state.authNotice = result.verification_required
        ? `Registrasi berhasil. Link verifikasi sudah dikirim ke ${result.user.email}. Verifikasi email terlebih dahulu sebelum login.`
        : "Registrasi berhasil. Anda bisa login sekarang.";
      state.currentUser = null;
      state.loggedIn = false;
      state.view = "login";
      addLog("auth", "User registered, verification email sent", result.user.email);
      saveState();
      render();
    } catch (error) {
      state.authError = humanizeAuthError(error.message);
      if (error.message === "setup_required") state.view = "setup";
      addLog("auth-error", "Registrasi gagal", error.message);
      render();
    }
  });
  document.querySelector("[data-landing-content-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    saveLandingContentFromForm(event.currentTarget);
  });
  document.querySelector("[data-electricity-search]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.electricityQuery = String(data.query || "").trim();
    saveState();
    render();
    requestAnimationFrame(() => document.querySelector("#electricity-results")?.scrollIntoView({ block: "start" }));
  });
  document.querySelector("[data-electricity-clear]")?.addEventListener("click", () => {
    state.electricityQuery = "";
    saveState();
    render();
  });
  document.querySelectorAll("[data-electricity-copy-meter]").forEach((button) => {
    button.addEventListener("click", async () => {
      const meter = button.dataset.electricityCopyMeter || "";
      try {
        await copyTextToClipboard(meter);
        addLog("electricity", "Nomor KWH dicopy", meter);
      } catch (error) {
        addLog("electricity-error", "Copy nomor KWH gagal", error.message);
      }
      render();
    });
  });
  document.querySelector("[data-load-electricity]")?.addEventListener("click", loadElectricityRooms);
  document.querySelector("[data-tus-search]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.tusQuery = data.query || "";
    const location = findTusSearchLocation(state.tusQuery);
    if (location) {
      state.tusTab = location.workbookId;
      state.tusSheet = location.sheetName;
    }
    saveState();
    render();
  });
  document.querySelectorAll("[data-tus-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.tusTab = button.dataset.tusTab || "tools";
      state.tusSheet = "";
      state.tusEditRow = "";
      saveState();
      render();
    });
  });
  document.querySelectorAll("[data-tus-sheet]").forEach((button) => {
    button.addEventListener("click", () => {
      state.tusSheet = button.dataset.tusSheet || "";
      state.tusEditRow = "";
      saveState();
      render();
    });
  });
  document.querySelector("[data-tus-clear]")?.addEventListener("click", () => {
    state.tusQuery = "";
    state.tusEditRow = "";
    saveState();
    render();
  });
  document.querySelectorAll("[data-tus-edit-row]").forEach((button) => {
    button.addEventListener("click", () => {
      state.tusEditRow = button.dataset.tusEditRow;
      saveState();
      render();
    });
  });
  document.querySelectorAll("[data-tus-delete-row]").forEach((button) => {
    button.addEventListener("click", () => deleteTusRow(Number(button.dataset.tusDeleteRow)));
  });
  document.querySelector("[data-tus-cancel-edit]")?.addEventListener("click", () => {
    state.tusEditRow = "";
    saveState();
    render();
  });
  document.querySelector("[data-tus-row-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveTusRowFromForm(event.currentTarget);
  });
  document.querySelectorAll("[data-electricity-page]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextPage = Number(button.dataset.electricityPage || 1);
      if (!Number.isFinite(nextPage) || nextPage < 1) return;
      state.electricityAdminPage = nextPage;
      saveState();
      render();
    });
  });
  document.querySelector("[data-electricity-kwh-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
  });
  document.querySelector("[data-electricity-kwh-sort]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-electricity-kwh-form]");
    const data = form ? Object.fromEntries(new FormData(form)) : {};
    state.electricityKwhInput = parseElectricityRoomInput(data.rooms || "").join(" ");
    state.electricityKwhSorted = true;
    saveState();
    render();
  });
  document.querySelector("[data-electricity-kwh-generate]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-electricity-kwh-form]");
    const data = form ? Object.fromEntries(new FormData(form)) : {};
    state.electricityKwhInput = parseElectricityRoomInput(data.rooms || "").join(" ");
    state.electricityKwhSorted = false;
    saveState();
    render();
  });
  document.querySelector("[data-electricity-kwh-save]")?.addEventListener("click", saveElectricityKwhPlanner);
  document.querySelector("[data-electricity-kwh-excel]")?.addEventListener("click", generateElectricityKwhExcel);
  document.querySelectorAll("[data-electricity-form]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      saveElectricityFromForm(event.currentTarget);
    });
  });
  document.querySelectorAll("[data-delete-electricity]").forEach((button) => {
    button.addEventListener("click", () => deleteElectricityRoom(button.dataset.deleteElectricity));
  });
  document.querySelectorAll("[data-logout]").forEach((button) => {
    button.addEventListener("click", () => {
      authToken = "";
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      if (backendPollTimer) clearInterval(backendPollTimer);
      backendPollTimer = null;
      if (heartbeatDisplayTimer) clearInterval(heartbeatDisplayTimer);
      heartbeatDisplayTimer = null;
      state.loggedIn = false;
      state.currentUser = null;
      state.users = [];
      state.view = "landing";
      saveState();
      render();
    });
  });
  // Searchable Room Select - initialize all searchable selects
  document.querySelectorAll("[data-searchable-select]").forEach((container) => {
    const trigger = container.querySelector("[data-trigger]");
    const dropdown = container.querySelector("[data-dropdown]");
    const searchInput = container.querySelector("[data-search]");
    const list = container.querySelector("[data-list]");

    if (!trigger || !dropdown || !searchInput || !list) return;

    // Toggle dropdown
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = container.classList.contains("open");
      // Close all other dropdowns
      document.querySelectorAll("[data-searchable-select].open").forEach(el => {
        if (el !== container) el.classList.remove("open");
      });
      container.classList.toggle("open");
      if (!isOpen) {
        dropdown.hidden = false;
        searchInput.focus();
      } else {
        dropdown.hidden = true;
      }
    });

    // Filter options on search
    searchInput.addEventListener("input", () => {
      const query = searchInput.value.toLowerCase();
      list.querySelectorAll("[data-id]").forEach((option) => {
        const name = option.dataset.name.toLowerCase();
        option.style.display = name.includes(query) ? "" : "none";
      });
    });

    // Select option
    list.querySelectorAll("[data-id]").forEach((option) => {
      option.addEventListener("click", () => {
        const id = option.dataset.id;
        const name = option.dataset.name;
        const valueSpan = container.querySelector("[data-value]");
        if (valueSpan) valueSpan.textContent = name;
        dropdown.hidden = true;
        container.classList.remove("open");
        // Update selected state
        list.querySelectorAll("[data-id]").forEach(el => el.classList.remove("selected"));
        option.classList.add("selected");
        // Trigger room change
        selectProvisioningRoom(id);
      });
    });
  });

  // Close dropdowns when clicking outside
  document.addEventListener("click", () => {
    document.querySelectorAll("[data-searchable-select].open").forEach((container) => {
      container.classList.remove("open");
      const dropdown = container.querySelector("[data-dropdown]");
      if (dropdown) dropdown.hidden = true;
    });
  });

  document.querySelector("[data-mapping-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
  });
  document.querySelector("[data-firmware-upload-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    uploadFirmwareFromForm(event.currentTarget);
  });
  document.querySelectorAll("[data-select-room]").forEach((button) => {
    button.addEventListener("click", () => selectProvisioningRoom(button.dataset.selectRoom));
  });
  document.querySelectorAll("[data-edit-room]").forEach((button) => {
    button.addEventListener("click", async () => {
      await selectProvisioningRoom(button.dataset.editRoom);
      state.view = "settings";
      saveState();
      render();
    });
  });
  document.querySelector("[data-settings-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
  });
  document.querySelectorAll("[data-delete-room]").forEach((button) => {
    button.addEventListener("click", () => deleteProvisioningRoom(button.dataset.deleteRoom));
  });
  document.querySelectorAll("[data-copy-aes]").forEach((button) => {
    button.addEventListener("click", () => {
      const aes = button.dataset.copyAes;
      if (aes) {
        navigator.clipboard.writeText(aes);
        button.style.opacity = "0.5";
        setTimeout(() => button.style.opacity = "", 500);
      }
    });
  });
  document.querySelectorAll("[data-select-room]").forEach((button) => {
    button.addEventListener("click", () => {
      selectProvisioningRoom(button.dataset.selectRoom);
    });
  });

  // Room CRUD handlers
  document.querySelectorAll("[data-action='add-room']").forEach((button) => {
    button.addEventListener("click", () => openRoomModal());
  });

  document.querySelectorAll("[data-action='edit-room']").forEach((button) => {
    button.addEventListener("click", () => {
      openRoomModal({
        room_name: button.dataset.roomName,
        room_short: button.dataset.roomShort,
        meter_id: button.dataset.meterId,
        aes_key: button.dataset.aesKey,
      });
    });
  });

  document.querySelectorAll("[data-action='delete-room']").forEach((button) => {
    button.addEventListener("click", () => openDeleteModal(button.dataset.roomName));
  });

  // Regenerate AES handler
  document.querySelectorAll("[data-action='regenerate-aes']").forEach((button) => {
    button.addEventListener("click", () => {
      regenerateRoomAes(button.dataset.roomName);
    });
  });

  // Room database search - filter directly without render
  let roomSearchTimeout;
  document.addEventListener("input", (e) => {
    if (!e.target.matches("[data-action='room-search']")) return;
    e.preventDefault();
    e.stopPropagation();

    clearTimeout(roomSearchTimeout);
    roomSearchTimeout = setTimeout(() => {
      const query = e.target.value.toLowerCase();
      dbRoomPage = 1;
      dbRoomSearchQuery = query;

      if (query && dbRoomOriginal.length === 0) {
        dbRoomOriginal = [...state.dbRooms];
      }

      if (query) {
        state.dbRooms = dbRoomOriginal.filter(r =>
          (r.room_name || "").toLowerCase().includes(query) ||
          (r.room_short || "").toLowerCase().includes(query) ||
          (r.meter_id || "").toLowerCase().includes(query)
        );
      } else {
        state.dbRooms = dbRoomOriginal;
        dbRoomOriginal = [];
      }

      // Update table directly without full render
      updateRoomTable();
    }, 300);
  });

  // Room pagination
  document.querySelector("[data-action='dbroom-first']")?.addEventListener("click", () => {
    dbRoomPage = 1;
    render();
  });
  document.querySelector("[data-action='dbroom-prev']")?.addEventListener("click", () => {
    if (dbRoomPage > 1) { dbRoomPage--; render(); }
  });
  document.querySelector("[data-action='dbroom-next']")?.addEventListener("click", () => {
    const totalPages = Math.ceil(state.dbRooms.length / dbRoomPageSize);
    if (dbRoomPage < totalPages) { dbRoomPage++; render(); }
  });
  document.querySelector("[data-action='dbroom-last']")?.addEventListener("click", () => {
    dbRoomPage = Math.ceil(state.dbRooms.length / dbRoomPageSize);
    render();
  });

  // Load rooms button
  document.querySelector("[data-action='load-rooms']")?.addEventListener("click", () => {
    loadRoomsFromPocketBase();
  });

  // Copy AES
  document.querySelectorAll("[data-action='copy-aes']").forEach((button) => {
    button.addEventListener("click", () => {
      const aes = button.dataset.aes;
      if (aes) {
        navigator.clipboard.writeText(aes);
        button.style.opacity = "0.5";
        addLog("info", "AES copied to clipboard");
        setTimeout(() => button.style.opacity = "", 500);
      }
    });
  });

  document.querySelectorAll("[data-action='close-modal']").forEach((button) => {
    button.addEventListener("click", closeModals);
  });

  document.querySelector("[data-action='save-room']")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    await saveRoomFromModal();
  });

  document.querySelector("[data-action='confirm-delete-room']")?.addEventListener("click", async () => {
    await confirmDeleteRoom();
  });
  document.querySelector("[data-delete-active-room]")?.addEventListener("click", () => {
    const room = activeRoom();
    if (room) deleteProvisioningRoom(room.id);
  });

  // Lamp Mapping Modal handlers
  document.querySelector("[data-open-mapping-modal]")?.addEventListener("click", () => {
    openMappingModal();
  });
  document.querySelectorAll("[data-edit-mapping]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.dataset.editMapping;
      openMappingModal(id);
    });
  });
  document.querySelectorAll("[data-delete-mapping]").forEach((button) => {
    button.addEventListener("click", async () => {
      const id = button.dataset.deleteMapping;
      await deleteLampMapping(id);
      render();
    });
  });
  document.querySelector("#mapping-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    await saveMappingFromModal();
  });
  document.querySelector("[data-load-users]")?.addEventListener("click", loadUsers);
  document.querySelectorAll("[data-user-form]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      saveUserFromForm(event.currentTarget);
    });
  });
  document.querySelectorAll("[data-user-delete]").forEach((button) => {
    button.addEventListener("click", () => deleteUserAccount(button.dataset.userDelete));
  });
  document.querySelectorAll("[data-load-pb]").forEach((button) => {
    button.addEventListener("click", loadRoomsFromPocketBase);
  });
  document.querySelectorAll("[data-save-pb]").forEach((button) => {
    button.addEventListener("click", saveRoomToPocketBase);
  });
  document.querySelectorAll("[data-generate-aes]").forEach((button) => {
    button.addEventListener("click", generateAes);
  });
  document.querySelector("[data-copy-aes-command]")?.addEventListener("click", async () => {
    const room = activeRoom();
    if (!room) return;
    const aes = room.aes_key;
    if (!aes) {
      addLog("aes", "Belum ada AES untuk dicopy", room.room_name);
      render();
      return;
    }
    await navigator.clipboard?.writeText(`set aes ${aes}`);
    addLog("aes", "Serial command AES dicopy", room.room_name);
    render();
  });
  document.querySelector("[data-clear-logs]")?.addEventListener("click", async () => {
    state.logs = [];
    try {
      applyBackendState(await apiRequest("/state/logs", { method: "DELETE" }));
    } catch {
      saveState();
    }
    render();
  });
  document.querySelector("[data-room-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    updateRoomFromForm();
  });
  document.querySelector("[data-setup-room]")?.addEventListener("click", () => {
    const room = activeRoom();
    if (room) publish("cmd/gateway/room", { name: room.room_name });
  });
  document.querySelector("[data-sync]")?.addEventListener("click", () => {
    publish("cmd/gateway/lamp_catalog/get");
    state.lamps.forEach((lamp) => publish(`cmd/map/lamp/${lamp.alias || lamp.name || lamp.id}/get`));
  });

  // Room search input handler
  const roomSearchInput = document.getElementById("room-search-input");
  const roomSearchDropdown = document.getElementById("room-search-dropdown");
  if (roomSearchInput && roomSearchDropdown) {
    // Show dropdown on focus
    roomSearchInput.addEventListener("focus", () => {
      roomSearchDropdown.classList.remove("hidden");
    });

    // Filter dropdown items on input
    roomSearchInput.addEventListener("input", (e) => {
      const query = e.target.value.toLowerCase();
      const items = roomSearchDropdown.querySelectorAll(".room-search-item");
      items.forEach((item) => {
        const roomName = item.querySelector("span:first-child")?.textContent.toLowerCase() || "";
        const roomId = item.querySelector("span:last-child")?.textContent.toLowerCase() || "";
        const matches = roomName.includes(query) || roomId.includes(query);
        item.style.display = matches ? "block" : "none";
      });
      roomSearchDropdown.classList.remove("hidden");
    });

    // Hide dropdown when clicking outside
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#room-search-input") && !e.target.closest("#room-search-dropdown")) {
        roomSearchDropdown.classList.add("hidden");
      }
    });

    // Handle dropdown item click
    roomSearchDropdown.addEventListener("click", async (e) => {
      const item = e.target.closest(".room-search-item");
      if (item) {
        const roomId = item.dataset.roomId;
        roomSearchDropdown.classList.add("hidden");
        try {
          applyBackendState(await apiRequest("/rooms/select", {
            method: "POST",
            body: JSON.stringify({ room_id: roomId }),
          }));
          addLog("room", "Room target diganti", roomId);
        } catch (error) {
          addLog("room-error", "Gagal mengganti room target", error.message);
        }
        render();
      }
    });

    // Select room on Enter key
    roomSearchInput.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        const query = e.target.value.toLowerCase();
        const matchedRoom = state.rooms.find(room =>
          room.room_name?.toLowerCase().includes(query) ||
          room.room_short?.toLowerCase().includes(query) ||
          room.room_id?.toLowerCase().includes(query)
        );
        if (matchedRoom) {
          roomSearchDropdown.classList.add("hidden");
          try {
            applyBackendState(await apiRequest("/rooms/select", {
              method: "POST",
              body: JSON.stringify({ room_id: matchedRoom.id }),
            }));
            addLog("room", "Room target diganti", matchedRoom.id);
          } catch (error) {
            addLog("room-error", "Gagal mengganti room target", error.message);
          }
          render();
        }
      }
      // Close dropdown on Escape
      if (e.key === "Escape") {
        roomSearchDropdown.classList.add("hidden");
      }
    });
  }

  document.querySelector("[data-dashboard-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
  });
  document.querySelector("[data-command-lamp-on]")?.addEventListener("click", () => publishLampCommandFromForm(255));
  document.querySelector("[data-command-lamp-off]")?.addEventListener("click", () => publishLampCommandFromForm(0));
  document.querySelector("[data-command-lamp-dim]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-command-form]");
    publishLampCommandFromForm(Number(form.elements.value.value));
  });
  document.querySelectorAll("[data-lamp-step-plus], [data-lamp-step-minus]").forEach((button) => {
    button.addEventListener("click", () => {
      const stepper = button.closest("[data-lamp-stepper]");
      const scope = stepper.dataset.lampStepper;
      const currentIndex = Number(stepper.dataset.index || 0);
      const direction = button.hasAttribute("data-lamp-step-plus") ? 1 : -1;
      const nextIndex = (currentIndex + direction + state.lamps.length) % state.lamps.length;
      const nextLamp = state.lamps[nextIndex];
      if (scope === "mapping") state.selectedMappingLamp = nextLamp.alias || nextLamp.name;
      else state.selectedCommandLamp = nextLamp.alias || nextLamp.name;
      saveState();
      render();
    });
  });
  document.querySelectorAll("[data-lamp-on]").forEach((button) => button.addEventListener("click", () => setLamp(Number(button.dataset.lampOn), 255)));
  document.querySelectorAll("[data-lamp-off]").forEach((button) => button.addEventListener("click", () => setLamp(Number(button.dataset.lampOff), 0)));
  document.querySelectorAll("[data-lamp-range]").forEach((range) => {
    range.addEventListener("change", () => setLamp(Number(range.dataset.lampRange), Number(range.value)));
  });
  document.querySelectorAll("[data-group-on]").forEach((button) => button.addEventListener("click", () => setGroup(Number(button.dataset.groupOn), 255)));
  document.querySelectorAll("[data-group-off]").forEach((button) => button.addEventListener("click", () => setGroup(Number(button.dataset.groupOff), 0)));
  document.querySelectorAll("[data-step-plus], [data-step-minus]").forEach((button) => {
    button.addEventListener("click", () => {
      const stepper = button.closest("[data-stepper]");
      const input = stepper.querySelector("input");
      const min = Number(stepper.dataset.min);
      const max = Number(stepper.dataset.max);
      const direction = button.hasAttribute("data-step-plus") ? 1 : -1;
      input.value = Math.min(max, Math.max(min, Number(input.value || 0) + direction));
      if (stepper.closest("[data-live-control-form]")) saveLiveControlFromForm();
      if (stepper.closest("[data-lamp-map-form]")) saveMappingDraftFromForm();
    });
  });
  document.querySelector("[data-live-role]")?.addEventListener("change", saveLiveControlFromForm);
  document.querySelector("[data-lamp-map-form] [name='role']")?.addEventListener("change", saveMappingDraftFromForm);
  document.querySelector("[data-lamp-map-form] [name='group']")?.addEventListener("change", saveMappingDraftFromForm);
  document.querySelector("[data-lamp-map-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const lampKey = resolveLampKey(data.lamp);
    const selectedLamp = findLampByKey(data.lamp);
    const mapped = {
      role: data.role,
      node: Number(data.node),
      pin: Number(data.pin),
      group: Number(data.group),
    };
    state.selectedMappingLamp = data.lamp;
    if (selectedLamp) {
      state.lamps = state.lamps.map((lamp) => (lamp.id === selectedLamp.id ? { ...lamp, ...mapped, assigned: true } : lamp));
    }
    saveState();
    addLog("mapping", "Web Mapping disimpan", `${lampKey} -> ${mapped.role}:${mapped.node}:${mapped.pin}`);
    publish(`cmd/map/lamp/${lampKey}/set`, mapped);
  });
  document.querySelector("[data-get-map]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-map-form]");
    const lampKey = resolveLampKey(form.elements.lamp.value);
    state.pendingMappingLamp = form.elements.lamp.value;
    state.pendingMappingSince = Date.now();
    saveState();
    addLog("mapping", "Load mapping dari gateway", lampKey);
    publish(`cmd/map/lamp/${lampKey}/get`);
  });
  document.querySelector("[data-clear-map]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-map-form]");
    const lampKey = resolveLampKey(form.elements.lamp.value);
    addLog("mapping", "Clear mapping", lampKey);
    publish(`cmd/map/lamp/${lampKey}/clear`);
  });
  document.querySelector("[data-pair-kinetic]")?.addEventListener("click", publishMappingPairing);
  document.querySelector("[data-mapping-channel-on]")?.addEventListener("click", () => {
    const selectedLamp = saveMappingDraftFromForm();
    const lampName = selectedLamp ? (selectedLamp.alias || selectedLamp.name || selectedLamp.id) : "unknown";
    addLog("mapping", "Web Ch ON physical", `${lampName} -> ${selectedLamp?.role}:${selectedLamp?.node}:${selectedLamp?.pin}`);
    publishMappingChannel(255);
  });
  document.querySelector("[data-mapping-channel-off]")?.addEventListener("click", () => {
    const selectedLamp = saveMappingDraftFromForm();
    const lampName = selectedLamp ? (selectedLamp.alias || selectedLamp.name || selectedLamp.id) : "unknown";
    addLog("mapping", "Web Ch OFF physical", `${lampName} -> ${selectedLamp?.role}:${selectedLamp?.node}:${selectedLamp?.pin}`);
    publishMappingChannel(0);
  });
  document.querySelector("[data-mapping-multi-on]")?.addEventListener("click", () => {
    const selectedLamp = saveMappingDraftFromForm();
    const lampName = selectedLamp ? (selectedLamp.alias || selectedLamp.name || selectedLamp.id) : "unknown";
    const channels = selectedLamp?.multiPins || state.mappingMultiChannels;
    addLog("mapping", "Web Multi ON physical", `${lampName} ch:[${channels}] -> ${selectedLamp?.role}:${selectedLamp?.node}`);
    publishMappingMultiChannel(255);
  });
  document.querySelector("[data-mapping-multi-off]")?.addEventListener("click", () => {
    const selectedLamp = saveMappingDraftFromForm();
    const lampName = selectedLamp ? (selectedLamp.alias || selectedLamp.name || selectedLamp.id) : "unknown";
    const channels = selectedLamp?.multiPins || state.mappingMultiChannels;
    addLog("mapping", "Web Multi OFF physical", `${lampName} ch:[${channels}] -> ${selectedLamp?.role}:${selectedLamp?.node}`);
    publishMappingMultiChannel(0);
  });
  document.querySelector("[data-mapping-multi-add]")?.addEventListener("click", () => updateMappingMultiChannels(1));
  document.querySelector("[data-mapping-multi-remove]")?.addEventListener("click", () => updateMappingMultiChannels(-1));
  document.querySelector("[data-ota-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const firmware = {};
    if (data.gateway_url) firmware.gateway = { url: data.gateway_url };
    if (data.dimmer_url) firmware.dimmer = { url: data.dimmer_url };
    if (data.relay_url) firmware.relay = { url: data.relay_url };
    if (data.lcd_url) firmware.lcd = { url: data.lcd_url };
    publish("cmd/ota/start", {
      target: "all",
      module: data.module || "all",
      version: data.version || "",
      firmware,
    });
  });
  document.querySelector("[data-nextion-ota-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const nodeId = Number(data.node_id || 1);
    const type = nodeId === 1 ? "a" : "b";
    const url = type === "a" ? state.otaUrls?.nextion_a : state.otaUrls?.nextion_b;
    if (!url) {
      addLog("ota-error", "URL Nextion belum ada", `LCD ${nodeId} membutuhkan Type ${type.toUpperCase()}`);
      render();
      return;
    }
    publish("cmd/ota/start", {
      target: `lcd:${nodeId}`,
      module: "nextion",
      nextion: { url, type, node_id: nodeId },
    });
  });
  document.querySelectorAll("[data-upload-nextion]").forEach((button) => {
    button.addEventListener("click", () => uploadNextionTft(button.dataset.uploadNextion));
  });
  document.querySelector("[data-channel-on]")?.addEventListener("click", () => publishLiveChannel(255));
  document.querySelector("[data-channel-off]")?.addEventListener("click", () => publishLiveChannel(0));
  document.querySelector("[data-multi-on]")?.addEventListener("click", () => publishLiveMultiChannel(255));
  document.querySelector("[data-multi-off]")?.addEventListener("click", () => publishLiveMultiChannel(0));
  document.querySelector("[data-multi-add]")?.addEventListener("click", () => updateMultiChannels(1));
  document.querySelector("[data-multi-remove]")?.addEventListener("click", () => updateMultiChannels(-1));
}

render();
loadLandingContent();
loadElectricityRooms();
loadTusDatabase();
if (authToken) {
  loadCurrentUser().then(() => {
    if (isAdmin()) loadUsers();
  });
  syncStateFromBackend({ background: false });
  startBackendPolling();
} else {
  checkAuthStatus();
}
