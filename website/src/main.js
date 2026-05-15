import "./styles.css";
import { TUS_WORKBOOKS } from "./tusWorkbookData.js";
const STORAGE_KEY = "engineeringTus.state.v1";
const AUTH_STORAGE_KEY = "engineeringTus.authToken.v1";
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const MAX_LANDING_IMAGE_BYTES = 1024 * 1024;
const DEFAULT_BROKER_URL = "mqtt://192.168.54.110:1883";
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
  { id: 0, name: "Living Track", group: 0, alias: "LivTrack" },
  { id: 1, name: "Living Ceiling", group: 0, alias: "LivCeil" },
  { id: 2, name: "Living Wall", group: 0, alias: "LivWall" },
  { id: 24, name: "Entrance", group: 0, alias: "Entrance" },
  { id: 25, name: "Symphony Living", group: 0, alias: "SymphonyLiving" },
  { id: 3, name: "Living Dining", group: 1, alias: "LivDine" },
  { id: 4, name: "Kitchen Pendant", group: 1, alias: "KitPend" },
  { id: 5, name: "Kitchen Ceiling", group: 1, alias: "KitCeil" },
  { id: 6, name: "Kitchen Wall", group: 1, alias: "KitWall" },
  { id: 23, name: "Living Track Dining", group: 1, alias: "LivTrackDining" },
  { id: 7, name: "Balkon Ceiling", group: 2, alias: "BalCeil" },
  { id: 8, name: "Balkon Storage", group: 2, alias: "BalStor" },
  { id: 9, name: "Master Bath Ceiling", group: 3, alias: "MBathCeil" },
  { id: 10, name: "Master Bath Wall", group: 3, alias: "MBathWall" },
  { id: 11, name: "Master Bath Blur", group: 3, alias: "MBathBlur" },
  { id: 12, name: "Master Bedroom Ceiling", group: 4, alias: "MBedCeil" },
  { id: 13, name: "Master Bedroom Track", group: 4, alias: "MBedTrack" },
  { id: 14, name: "Master Bedroom Wall", group: 4, alias: "MBedWall" },
  { id: 15, name: "Master Bedroom Head", group: 4, alias: "MBedHead" },
  { id: 26, name: "Symphony Master Bedroom", group: 4, alias: "SymphonyMasterBedroom" },
  { id: 16, name: "Guest Bath Ceiling", group: 5, alias: "GBathCeil" },
  { id: 17, name: "Guest Bath Wall", group: 5, alias: "GBathWall" },
  { id: 18, name: "Guest Bath Blur", group: 5, alias: "GBathBlur" },
  { id: 19, name: "Guest Bedroom Ceiling", group: 6, alias: "GBedCeil" },
  { id: 20, name: "Guest Bedroom Track", group: 6, alias: "GBedTrack" },
  { id: 21, name: "Guest Bedroom Wall", group: 6, alias: "GBedWall" },
  { id: 22, name: "Guest Bedroom Head", group: 6, alias: "GBedHead" },
  { id: 27, name: "Symphony Guest Bedroom", group: 6, alias: "SymphonyGuestBedroom" },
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
  landingContent: DEFAULT_LANDING_CONTENT,
  electricityRooms: [],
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
    view: nextState.view === "mapping" ? "provisioning" : nextState.view,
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

function normalizeElectricityRoom(item = {}) {
  return {
    id: item.id || `${item.room_name || item.room || "room"}-${item.denah_room_name || item.sourceRoom || ""}-${item.meter_number || item.meter || ""}`,
    room_name: String(item.room_name ?? item.room ?? "").trim().toUpperCase(),
    denah_room_name: String(item.denah_room_name ?? item.sourceRoom ?? "").trim().toUpperCase(),
    meter_number: String(item.meter_number ?? item.meter ?? "").trim(),
    kwh_location: item.kwh_location ?? item.kwhLocation ?? "-",
    ats_location: item.ats_location ?? item.atsLocation ?? "-",
    remaining_kwh: item.remaining_kwh ?? item.remainingKwh ?? "-",
    condition: item.condition ?? "Rincian kondisi room akan dilengkapi pada tahap berikutnya.",
  };
}

function normalizeElectricityRooms(items) {
  return Array.isArray(items) ? items.map(normalizeElectricityRoom) : [];
}

function electricityUniqueRoomKey(room = {}) {
  return electricityRoomToken(room.room_name || room.denah_room_name || room.id);
}

function uniqueElectricityRoomsByRoomNumber(items = []) {
  const seen = new Set();
  return normalizeElectricityRooms(items).filter((room) => {
    const key = electricityUniqueRoomKey(room);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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

function parseElectricityRoomInput(value = "") {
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

function electricityRoomToken(value = "") {
  return String(value).trim().toUpperCase().replace(/\s*:\s*$/, "");
}

function electricityPositionScore(room = {}, fallbackIndex = 0) {
  const location = String(room.kwh_location || "").toUpperCase();
  const numbers = location.match(/\d+/g)?.map(Number) || [];
  const area = location.includes("DEPAN") ? 0 : location.includes("TENGAH") ? 1 : location.includes("BELAKANG") ? 2 : 3;
  const vertical = location.includes("ATAS") ? 0 : location.includes("TENGAH") ? 1 : location.includes("BAWAH") ? 2 : 3;
  const first = numbers[0] ?? 999;
  const second = numbers[1] ?? 999;
  return area * 1_000_000 + first * 10_000 + vertical * 1_000 + second * 10 + fallbackIndex / 1000;
}

function resolveElectricityKwhDraft() {
  const tokens = parseElectricityRoomInput(state.electricityKwhInput);
  const rooms = uniqueElectricityRoomsByRoomNumber(state.electricityRooms);
  const byName = new Map();
  rooms.forEach((room) => {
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
  return state.electricityKwhSorted
    ? [...items].sort((a, b) => {
        if (a.room && b.room) return electricityPositionScore(a.room, a.index) - electricityPositionScore(b.room, b.index);
        if (a.room) return -1;
        if (b.room) return 1;
        return a.index - b.index;
      })
    : items;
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
  return name
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "");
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

function isSameLampKey(left, right) {
  const lamp = findLampByKey(left);
  if (!lamp) return String(left || "") === String(right || "");
  const keys = [lamp.id, lamp.alias, lamp.name].map((item) => String(item ?? ""));
  return keys.includes(String(right ?? ""));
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
    if (Array.isArray(data.lamps)) state.lamps = mergeLampState(data.lamps);
    if (Array.isArray(data.rf)) state.rf = data.rf;
  }
  if (Array.isArray(data.gateways)) state.gateways = data.gateways;
  if (Array.isArray(data.logs)) state.logs = data.logs;
  if (data.commandAcks) state.commandAcks = data.commandAcks;
  if (data.lastHeartbeat) state.lastHeartbeat = data.lastHeartbeat;
  if (data.lastOtaStatus) state.lastOtaStatus = data.lastOtaStatus;
  if (data.lastMappingResponse) applyMappingResponse(data.lastMappingResponse);
  if (data.roomPresence) state.roomPresence = data.roomPresence;
  if (data.landing) state.landingContent = normalizeLandingContent(data.landing);
  if (data.electricityRooms) state.electricityRooms = normalizeElectricityRooms(data.electricityRooms);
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
  if (state.view === "provisioning") render();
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

function renderGatewayOptions() {
  const options = state.gateways
    .filter(gatewayIsProvisionable)
    .map((gateway) => `<option value="${gateway.mac}">${gateway.name || gateway.mac} - ${gateway.status || "terdeteksi"}</option>`)
    .join("");
  return options || `<option value="">Belum ada gateway</option>`;
}

function renderGatewayStatusList() {
  if (!state.gateways.length) {
    return `<p class="helper-text">Gateway akan muncul otomatis dari provisioning announce, atau bisa didaftarkan manual.</p>`;
  }
  return state.gateways
    .map((gateway) => `<div><strong>${gateway.name || gateway.mac}</strong><small>${gateway.mac} - ${gateway.status || "unassigned"} - ${gatewaySeenLabel(gateway)}</small><code>${gateway.assigned_room_id || "unassigned"}</code><button class="btn-secondary" type="button" data-delete-gateway="${gateway.mac}">${icon("delete")}Hapus</button></div>`)
    .join("");
}

function updateProvisioningGatewayDom() {
  if (state.view !== "provisioning") return;
  const select = document.querySelector("[data-gateway-select]");
  const list = document.querySelector("[data-gateway-list]");
  if (select) select.innerHTML = renderGatewayOptions();
  if (list) {
    list.innerHTML = renderGatewayStatusList();
    list.querySelectorAll("[data-delete-gateway]").forEach((button) => {
      button.addEventListener("click", () => deleteProvisioningGateway(button.dataset.deleteGateway));
    });
  }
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
  backendPollTimer = setInterval(() => syncStateFromBackend({ background: true }), 5000);
}

async function publish(path, payload = "", options = {}) {
  try {
    addLog("publish-request", path, payload);
    const result = await apiRequest("/commands", {
      method: "POST",
      body: JSON.stringify({ path, payload, options }),
    });
    applyBackendState(result.state ?? result);
    render();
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
  publish(`cmd/lamp/${lampTopicKey}/set`, { value });
}

function setGroup(groupId, value) {
  state.lamps = state.lamps.map((lamp) => (lamp.group === groupId ? { ...lamp, value } : lamp));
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
  const siteId = data.site_id || currentRoom.site_id || "site-a";
  const floorId = data.floor_id || currentRoom.floor_id || "floor-01";
  const roomId = data.room_id || currentRoom.room_id || slug;
  const baseTopic = `engineeringtus/${roomSlug(siteId)}/${roomSlug(floorId)}/${roomSlug(roomId)}`;
  const room = {
    ...currentRoom,
    site_id: siteId,
    floor_id: floorId,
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
    render();
    await syncStateFromBackend({ background: false });
    state.pbStatus = "synced";
    addLog("backend", "Rooms loaded from backend");
  } catch (error) {
    state.pbStatus = "local";
    addLog("error", "Backend load failed", error.message);
  }
  saveState();
  render();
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
    const items = currentElectricityPlannerItems().filter((item) => item.room);
    await persistElectricityKwhRows(items, values, generatedAt);
    const blob = makeXlsxBlob(sheetRows);
    const report = await saveKwhReportFile(blob, dateStamp);
    const link = document.createElement("a");
    link.download = report.file || `pendataan-kwh-${dateStamp}.xlsx`;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    state.electricityKwhSorted = true;
    saveState();
    addLog("electricity", "File Excel pendataan KWH disimpan", `${report.file || rows.length + " room"}`);
    await loadElectricityRooms();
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
    applyBackendState(await apiRequest("/provisioning/rooms", {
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

async function registerProvisioningGateway(form) {
  const data = Object.fromEntries(new FormData(form));
  try {
    applyBackendState(await apiRequest("/provisioning/gateways", {
      method: "POST",
      body: JSON.stringify(data),
    }));
    addLog("provisioning", "Gateway didaftarkan", data.mac);
    render();
  } catch (error) {
    addLog("provisioning-error", "Gateway gagal didaftarkan", error.message);
    render();
  }
}

async function assignProvisioningGateway(form) {
  const data = Object.fromEntries(new FormData(form));
  try {
    applyBackendState(await apiRequest("/provisioning/assign", {
      method: "POST",
      body: JSON.stringify(data),
    }));
    addLog("provisioning", "Gateway assigned", `${data.mac} -> ${data.room_id}`);
    render();
  } catch (error) {
    addLog("provisioning-error", "Assign gateway gagal", error.message);
    render();
  }
}

async function selectProvisioningRoom(roomId) {
  try {
    applyBackendState(await apiRequest("/rooms/select", {
      method: "POST",
      body: JSON.stringify({ room_id: roomId }),
    }));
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
    applyBackendState(await apiRequest(`/provisioning/rooms/${encodeURIComponent(roomId)}`, { method: "DELETE" }));
    addLog("room-db", "Room dihapus", roomId);
    render();
  } catch (error) {
    addLog("room-db-error", "Hapus room gagal", error.message);
    render();
  }
}

async function deleteProvisioningGateway(mac) {
  if (!window.confirm("Hapus gateway ini dari database?")) return;
  try {
    applyBackendState(await apiRequest(`/provisioning/gateways/${encodeURIComponent(mac)}`, { method: "DELETE" }));
    addLog("provisioning", "Gateway dihapus", mac);
    render();
  } catch (error) {
    addLog("provisioning-error", "Hapus gateway gagal", error.message);
    render();
  }
}

function icon(name, fill = false) {
  return `<span class="material-symbols-outlined ${fill ? "icon-fill" : ""}">${name}</span>`;
}

function chip(label, tone = "neutral") {
  return `<span class="chip chip-${tone}">${label}</span>`;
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
  const query = String(state.electricityQuery || "").trim().toLowerCase();
  const source = uniqueElectricityRoomsByRoomNumber(state.electricityRooms);
  const results = source.filter((item) => {
    if (!query) return true;
    return [item.room_name, item.denah_room_name, item.meter_number, item.kwh_location, item.ats_location].some((value) => String(value).toLowerCase().includes(query));
  });
  return `
    <main class="landing-page electricity-page min-h-screen bg-surface text-on-surface font-body">
      <nav class="landing-nav">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="brand-wordmark" data-view="landing">${brandLogo()}<span>engineeringTus</span></button>
          <div class="landing-nav-links compact-links">
            <button class="nav-link" data-view="landing">Home</button>
            <button class="nav-link active" data-view="electricity">Electricity</button>
            <button class="nav-link" data-view="tus-database">Database TUS</button>
          </div>
          <button class="btn-primary" data-login>${icon("login")}Admin Login</button>
        </div>
      </nav>
      <section class="electricity-hero">
        <div>
          <p class="label">Electricity Room Lookup</p>
          <h1>Informasi listrik per room</h1>
          <p>Gunakan pencarian untuk melihat nomor meter, lokasi KWH, lokasi panel ATS, dan sisa KWH room.</p>
        </div>
        <form class="electricity-search" data-electricity-search>
          <label class="field-label">Cari Room
            <input class="input" name="query" value="${escapeHtml(state.electricityQuery || "")}" placeholder="Contoh: D107, A207, 1509, 86261269285">
          </label>
          <button class="btn-primary" type="submit">${icon("search")}Cari</button>
        </form>
      </section>
      <section class="electricity-results">
        ${results.length ? results.map((item) => `
          <article class="electricity-card">
            <div class="electricity-card-head">
              <div>
                <p class="label">Nama Room</p>
                <h2>${escapeHtml(item.room_name || "-")}</h2>
                <p class="panel-subtle">Nama room denah: ${escapeHtml(item.denah_room_name || "-")}</p>
              </div>
              ${chip(item.remaining_kwh, "ok")}
            </div>
            <dl class="electricity-meta">
              <dt>Nama Room Denah</dt><dd>${escapeHtml(item.denah_room_name || "-")}</dd>
              <dt>Nomor Meter Room</dt><dd>${escapeHtml(item.meter_number)}</dd>
              <dt>Lokasi KWH</dt><dd>${escapeHtml(item.kwh_location)}</dd>
              <dt>Lokasi Panel ATS</dt><dd>${escapeHtml(item.ats_location)}</dd>
              <dt>Sisa KWH</dt><dd>${escapeHtml(item.remaining_kwh)}</dd>
            </dl>
            <div class="electricity-condition">
              <p class="label">Kondisi Room</p>
              <p>${escapeHtml(item.condition)}</p>
            </div>
          </article>
        `).join("") : `<div class="empty-state">${icon("search_off")}Room tidak ditemukan.</div>`}
      </section>
    </main>
  `;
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

function renderElectricityKwhPlannerV2() {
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
        <button class="btn-primary" type="button" data-electricity-kwh-save>${icon("save")}Save KWH</button>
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
    .sort((a, b) => `${a.room_name} ${a.denah_room_name}`.localeCompare(`${b.room_name} ${b.denah_room_name}`));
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
      ${renderElectricityKwhPlannerV2()}
    `,
    "Electricity DB",
    "Tambah, edit, dan hapus database electricity yang tampil di halaman publik.",
  );
}

function renderRoomDatabase() {
  const sortedRooms = [...state.rooms].sort((a, b) => String(a.room_name || "").localeCompare(String(b.room_name || "")));
  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <form class="panel xl:col-span-4" data-provision-room-form>
          <div class="panel-head"><div><p class="label">Create</p><h2>Room Baru</h2></div></div>
          <div class="space-y-4">
            <label class="field-label">Site ID<input class="input" name="site_id" value="site-a" placeholder="hotel-a"></label>
            <label class="field-label">Floor ID<input class="input" name="floor_id" value="floor-01" placeholder="floor-03"></label>
            <label class="field-label">Room ID<input class="input" name="room_id" placeholder="room-301"></label>
            <label class="field-label">Room Name<input class="input" name="room_name" placeholder="Room 301"></label>
            <label class="field-label">Broker<input class="input" name="broker_url" value="${state.brokerUrl}"></label>
            <button class="btn-primary w-full" type="submit">${icon("add_home")}Create Room</button>
          </div>
        </form>
        <section class="panel xl:col-span-8">
          <div class="panel-head"><div><p class="label">Database</p><h2>Semua Room</h2></div><button class="btn-secondary" type="button" data-load-pb>${icon("cloud_download")}Refresh</button></div>
          <div class="room-db-grid">
            ${
              sortedRooms.length
                ? sortedRooms
                    .map(
                      (room) => `
                        <article class="room-db-card ${room.online ? "online" : ""}">
                          <div class="room-db-card-head">
                            <div>
                              <h3>${room.room_name}</h3>
                              <p>${room.site_id || "-"} / ${room.floor_id || "-"} / ${room.room_id || "-"}</p>
                            </div>
                            <div class="flex flex-wrap justify-end gap-2">
                              ${chip(room.online ? "online" : "offline", room.online ? "ok" : "neutral")}
                              ${chip(room.aes_key ? "AES generated" : "AES kosong", room.aes_key ? "ok" : "warn")}
                            </div>
                          </div>
                          <div class="room-db-meta">
                            <span>Base Topic</span><code>${room.base_topic || "-"}</code>
                            <span>Gateway Topic</span><code>${room.gateway_topic || "-"}</code>
                            <span>AES Key</span><code>${room.aes_key || "Belum generate"}</code>
                            <span>Last Seen</span><code>${room.last_seen_at || "Belum ada heartbeat"}</code>
                            <span>Broker</span><code>${room.broker_url || "-"}</code>
                          </div>
                          <div class="form-actions">
                            <button class="btn-secondary" type="button" data-edit-room="${room.id}">${icon("edit")}Edit</button>
                            <button class="btn-secondary" type="button" data-delete-room="${room.id}">${icon("delete")}Delete</button>
                          </div>
                        </article>
                      `,
                    )
                    .join("")
                : `<div class="empty-state">${icon("meeting_room")}Belum ada room.</div>`
            }
          </div>
        </section>
      </section>
    `,
    "Database Room",
    "Database semua ruangan, status AES, dan status online dari heartbeat topic engineeringtus.",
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

function renderInitialMappingPanel() {
  const selectedLamp = state.lamps.find((lamp) => (lamp.alias || lamp.name) === state.selectedMappingLamp) ?? state.lamps[0];
  const mapping = { ...defaultState.mappingDraft, ...(state.mappingDraft ?? {}) };
  return `
    <div class="panel xl:col-span-12">
      <div class="panel-head"><div><p class="label">Initial Room Config</p><h2>Virtual To Physical</h2></div></div>
      <form class="grid grid-cols-1 gap-6" data-lamp-map-form>
        <section class="control-form compact-form">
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
            <button class="btn-primary" type="submit">${icon("save")}Simpan Mapping</button>
            <button class="btn-secondary" type="button" data-get-map>${icon("download")}Load Mapping</button>
            <button class="btn-secondary" type="button" data-clear-map>${icon("delete")}Hapus Mapping</button>
          </div>
          <div class="physical-inline-control">
            <div>
              <p class="label">Physical Test</p>
              <strong>Kontrol channel dari kolom di atas</strong>
            </div>
            <div class="mapping-control-strip">
              <div class="multi-stepper compact-multi-stepper">
                <button class="icon-btn" type="button" data-mapping-multi-remove>${icon("remove")}</button>
                <input class="input" name="multiPins" value="${state.mappingMultiChannels || "0,1,2,3"}" readonly>
                <button class="icon-btn primary" type="button" data-mapping-multi-add>${icon("add")}</button>
              </div>
              <button class="btn-primary" type="button" data-mapping-channel-on>${icon("toggle_on")}Ch ON</button>
              <button class="btn-secondary" type="button" data-mapping-channel-off>${icon("toggle_off")}Ch OFF</button>
              <button class="btn-primary" type="button" data-mapping-multi-on>${icon("select_all")}Multi ON</button>
              <button class="btn-secondary" type="button" data-mapping-multi-off>${icon("deselect")}Multi OFF</button>
              <button class="btn-secondary" type="button" data-pair-kinetic>${icon("settings_remote")}Pairing</button>
            </div>
          </div>
        </section>
      </form>
    </div>
  `;
}

function renderLiveControlPanel() {
  const live = { ...defaultState.liveControl, ...(state.liveControl ?? {}) };
  return `
    <div class="panel xl:col-span-12">
      <div class="panel-head"><div><p class="label">Channel Check</p><h2>Direct Node Channel</h2></div></div>
      <form class="grid grid-cols-1 gap-6 xl:grid-cols-2" data-live-control-form>
        <section class="control-form compact-form">
          <label class="field-label">Node Role<select class="input" name="role" data-live-role>${roles.slice(0, 2).map((role) => `<option ${live.role === role ? "selected" : ""}>${role}</option>`).join("")}</select></label>
          ${numberStepper("ID Node", "node", Number(live.node ?? 1), 0, 255)}
          ${numberStepper("Channel Node", "channel", Number(live.channel ?? 0), 0, 64)}
          <div class="form-actions">
            <button class="btn-primary" type="button" data-channel-on>${icon("toggle_on")}Channel ON</button>
            <button class="btn-secondary" type="button" data-channel-off>${icon("toggle_off")}Channel OFF</button>
          </div>
        </section>
        <section class="control-form compact-form">
          <label class="field-label">Multi Channel
            <div class="multi-stepper">
              <button class="icon-btn" type="button" data-multi-remove>${icon("remove")}</button>
              <input class="input" name="multiChannels" value="${live.multiChannels || "0,2"}" readonly>
              <button class="icon-btn primary" type="button" data-multi-add>${icon("add")}</button>
            </div>
          </label>
          <div class="helper-text">Gunakan untuk cek beberapa channel pada room target tanpa masuk ke konfigurasi awal.</div>
          <div class="form-actions">
            <button class="btn-primary" type="button" data-multi-on>${icon("toggle_on")}Multi ON</button>
            <button class="btn-secondary" type="button" data-multi-off>${icon("toggle_off")}Multi OFF</button>
          </div>
        </section>
      </form>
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

function renderProvisioning() {
  if (!state.rooms.length) {
    return renderShell(
      `<section class="panel"><div class="panel-head"><div><p class="label">Database Room</p><h2>Belum ada room</h2></div></div><p class="helper-text">Buat room terlebih dahulu. Room akan disimpan ke PocketBase collection rooms.</p><button class="btn-primary mt-4" type="button" data-view="room-database">${icon("add_home")}Buka Database Room</button></section>`,
      "Provisioning",
      "Assign gateway membutuhkan room dari database.",
    );
  }
  const roomOptions = state.rooms
    .map((room) => `<option value="${room.id}">${room.room_name} - ${room.base_topic}</option>`)
    .join("");

  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        ${renderRoomTargetSelector("Pilih Room untuk konfigurasi awal")}
        <div class="panel xl:col-span-12">
          <div class="panel-head"><div><p class="label">Petunjuk Teknisi</p><h2>Flow Provisioning MQTT</h2></div></div>
          <div class="provision-steps">
            <div><strong>1. Broker wajib online</strong><span>Backend otomatis subscribe <code>engineeringtus/#</code>.</span></div>
            <div><strong>2. Gateway terdeteksi</strong><span>Gateway provisioning langsung muncul di pilihan gateway.</span></div>
            <div><strong>3. Pilih room database</strong><span>Room dibuat dan dikelola dari halaman Database Room.</span></div>
            <div><strong>4. Input serial</strong><span>Teknisi input <code>set aes ...</code> manual di semua ESP32 room tersebut.</span></div>
            <div><strong>5. Kirim Config</strong><span>Backend publish topic room ke gateway tanpa mengirim AES.</span></div>
          </div>
        </div>
        <form class="panel xl:col-span-7" data-provision-assign-form>
          <div class="panel-head"><div><p class="label">Commissioning</p><h2>Assign Gateway</h2></div></div>
          <div class="space-y-4">
            <label class="field-label">Gateway<select class="input" name="mac" data-gateway-select>${renderGatewayOptions()}</select></label>
            <label class="field-label">Room<select class="input" name="room_id">${roomOptions}</select></label>
            <button class="btn-primary w-full" type="submit">${icon("conversion_path")}Kirim Config</button>
          </div>
        </form>
        <section class="panel xl:col-span-5">
          <div class="panel-head"><div><p class="label">Room Source</p><h2>Database Room</h2></div></div>
          <p class="helper-text">Pembuatan dan penghapusan room sekarang dipusatkan di halaman Database Room. Provisioning hanya memilih room yang sudah ada lalu mengirim config gateway.</p>
          <button class="btn-secondary mt-4" type="button" data-view="room-database">${icon("database")}Buka Database Room</button>
        </section>
        <section class="panel xl:col-span-12">
          <div class="panel-head"><div><p class="label">Gateways</p><h2>Status Gateway</h2></div></div>
          <div class="provision-list" data-gateway-list>
            ${renderGatewayStatusList()}
          </div>
        </section>
        ${renderInitialMappingPanel()}
      </section>
    `,
    "Provisioning",
    "Assign gateway, mapping awal lampu, dan pairing kinetik untuk konfigurasi awal room.",
  );
}

function renderShell(content, title, subtitle) {
  const nav = [
    ["landing", "home", "Home"],
    ["dashboard", "home_max_dots", "Smart Home"],
    ["room-database", "database", "Database Room"],
    ["electricity-admin", "bolt", "Electricity DB"],
    ...(isAdmin() ? [["tus-admin", "edit_note", "Edit Database TUS"]] : []),
    ["provisioning", "add_home", "Provisioning"],
    ["settings", "settings", "Room Settings"],
    ["ota", "system_update_alt", "OTA Update"],
    ...(isAdmin() ? [["accounts", "manage_accounts", "Accounts"], ["landing-content", "web_asset", "Landing Content"]] : []),
    ["logs", "receipt_long", "Logs"],
  ];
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
            <small title="${escapeHtml(state.pbMessage || "")}">${escapeHtml(state.pbMessage || "")}</small>
            ${chip(state.pbStatus, state.pbStatus === "synced" ? "ok" : "warn")}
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
      <section class="min-w-0 flex-1 lg:ml-64">
        <header class="sticky top-0 z-30 border-b border-outline-variant bg-surface-container-lowest px-6 py-5 lg:px-8">
          <div class="mx-auto flex max-w-container-max flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <h1 class="font-display text-3xl font-semibold tracking-tight">${title}</h1>
              <p class="text-on-surface-variant">${subtitle}</p>
            </div>
            <div class="flex flex-wrap items-center gap-3">
              ${chip(`Broker ${state.connection}`, state.connection === "online" ? "ok" : state.connection === "error" ? "bad" : "warn")}
              <button class="btn-secondary" data-load-pb>${icon("cloud_download")}Load Backend</button>
            </div>
          </div>
        </header>
        <div class="mx-auto max-w-container-max p-6 lg:p-8">${content}</div>
      </section>
    </main>
  `;
}

function renderDashboard() {
  const room = activeRoom();
  if (!room) return renderNoRoomState("Smart Home");
  const online = state.lamps.filter((lamp) => lamp.value > 0).length;
  const assigned = state.lamps.filter((lamp) => lamp.assigned).length;
  const latestAck = Object.values(state.commandAcks ?? {}).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const heartbeatAge = state.lastHeartbeat?.received_at ? Math.round((Date.now() - state.lastHeartbeat.received_at) / 1000) : null;
  return renderShell(
    `
      <section class="mb-6 grid grid-cols-2 gap-3 md:gap-6 xl:grid-cols-4">
        ${metricCard("Room", room.room_name, room.base_topic, "meeting_room")}
        ${metricCard("Lamp Active", `${online}/${state.lamps.length}`, "Virtual lamp state", "lightbulb")}
        ${metricCard("Mapped", `${assigned}/${state.lamps.length}`, "Gateway route map", "account_tree")}
        ${metricCard("Broker", state.connection, room.broker_url, "settings_input_antenna")}
      </section>
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        ${renderRoomTargetSelector("Pilih Room yang akan dikontrol", "data-dashboard-room-select")}
        <div class="panel xl:col-span-8">
          <div class="panel-head"><div><p class="label">Status Lampu</p><h2>Live Lamp State</h2></div><button class="btn-secondary" data-sync>${icon("sync")}Sync Gateway</button></div>
          <div class="status-lamp-grid">
            ${state.lamps
              .map(
                (lamp) => `
                <article class="lamp-status-box ${lamp.value > 0 ? "active" : ""}">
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
        <div class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Perintah Lampu</p><h2>Command Box</h2></div></div>
          <form class="control-form" data-lamp-command-form>
            <label class="field-label">Pilih Lampu
              ${lampStepper("command", state.selectedCommandLamp)}
            </label>
            <label class="field-label">Nilai Dimming
              <input class="range" name="value" type="range" min="0" max="255" value="255">
            </label>
            <div class="form-actions">
              <button class="btn-primary" type="button" data-command-lamp-on>${icon("toggle_on")}Hidupkan</button>
              <button class="btn-secondary" type="button" data-command-lamp-off>${icon("toggle_off")}Matikan</button>
              <button class="btn-secondary" type="button" data-command-lamp-dim>${icon("tune")}Set Dimming</button>
            </div>
            <div class="ack-box">
              <strong>ACK</strong>
              <span>${latestAck ? `${latestAck.stage} · ${latestAck.ok === false ? "failed" : "ok"}` : "belum ada command"}</span>
            </div>
          </form>
        </div>
        <div class="panel xl:col-span-5">
          <div class="panel-head"><div><p class="label">Perintah Group</p><h2>Room Zones</h2></div></div>
          <div class="space-y-3">
            ${groups
              .map(
                (group, id) => `
                <div class="group-row">
                  <div><strong>${group}</strong><p>${state.lamps.filter((lamp) => lamp.group === id).length} lampu</p></div>
                  <div class="flex gap-2">
                    <button class="icon-btn" data-group-off="${id}">${icon("toggle_off")}</button>
                    <button class="icon-btn primary" data-group-on="${id}">${icon("toggle_on")}</button>
                  </div>
                </div>`,
              )
              .join("")}
          </div>
        </div>
        <div class="panel xl:col-span-3">
          <div class="panel-head"><div><p class="label">Provisioning</p><h2>AES Registry</h2></div></div>
          <div class="grid gap-3">
            <button class="btn-primary justify-center" data-generate-aes>${icon("key")}Generate & Save AES</button>
            <code class="text-xs break-all">set aes ${room.aes_key || "&lt;generate dulu&gt;"}</code>
            <button class="btn-secondary justify-center" data-setup-room>${icon("home_work")}Setup Room dari TUS</button>
          </div>
        </div>
        <div class="panel xl:col-span-7">
          <div class="panel-head"><div><p class="label">MQTT Monitor</p><h2>Live Events</h2><p class="panel-subtle">Heartbeat: ${heartbeatAge == null ? "belum ada" : `${heartbeatAge}s lalu`}</p></div><button class="btn-secondary" data-clear-logs>Clear</button></div>
          ${renderLogList(8)}
        </div>
        ${renderLiveControlPanel()}
      </section>
    `,
    "Smart Home",
    "Dashboard kontrol lamp, group, provisioning, dan monitoring state dari room target.",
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
              <select class="input" data-settings-room-select>${roomOptions}</select>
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
  publish(`cmd/node/${role}/${node}/set/${channel}`, { v: value, lamp: selectedLamp.alias || selectedLamp.name || selectedLamp.id });
}

function publishMappingMultiChannel(value) {
  const selectedLamp = saveMappingDraftFromForm();
  if (!selectedLamp) return;
  const role = selectedLamp.role || "dimmer";
  const node = Number(selectedLamp.node ?? 1);
  const channels = parseMultiChannels(selectedLamp.multiPins || state.mappingMultiChannels);
  publish(`cmd/node/${role}/${node}/set`, { p: channels, v: value, lamp: selectedLamp.alias || selectedLamp.name || selectedLamp.id });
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
    `<section class="panel"><div class="panel-head"><div><p class="label">Database Room</p><h2>Belum ada room aktif</h2></div></div><p class="helper-text">Room tidak lagi di-hardcode. Buat room baru atau refresh dari PocketBase pada halaman Database Room.</p><div class="form-actions mt-4"><button class="btn-primary" type="button" data-view="room-database">${icon("database")}Database Room</button><button class="btn-secondary" type="button" data-load-pb>${icon("refresh")}Refresh PocketBase</button></div></section>`,
    title,
    "Room diambil dari PocketBase collection rooms.",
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
  else if (state.view === "room-database") app.innerHTML = renderRoomDatabase();
  else if (state.view === "electricity-admin") app.innerHTML = renderElectricityAdmin();
  else if (state.view === "provisioning") app.innerHTML = renderProvisioning();
  else if (state.view === "settings") app.innerHTML = renderSettings();
  else if (state.view === "ota") app.innerHTML = renderOtaUpdate();
  else if (state.view === "accounts") app.innerHTML = renderAccounts();
  else if (state.view === "landing-content") app.innerHTML = renderLandingContentAdmin();
  else if (state.view === "logs") app.innerHTML = renderLogsPage();
  else app.innerHTML = renderDashboard();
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
    state.electricityQuery = data.query || "";
    saveState();
    render();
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
      state.loggedIn = false;
      state.currentUser = null;
      state.users = [];
      state.view = "landing";
      saveState();
      render();
    });
  });
  document.querySelector("[data-mapping-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
  });
  document.querySelector("[data-dashboard-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
  });
  document.querySelector("[data-ota-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
  });
  document.querySelector("[data-firmware-upload-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    uploadFirmwareFromForm(event.currentTarget);
  });
  document.querySelector("[data-provision-room-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    createProvisioningRoom(event.currentTarget);
  });
  document.querySelector("[data-provision-gateway-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    registerProvisioningGateway(event.currentTarget);
  });
  document.querySelector("[data-provision-assign-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    assignProvisioningGateway(event.currentTarget);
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
  document.querySelector("[data-delete-active-room]")?.addEventListener("click", () => {
    const room = activeRoom();
    if (room) deleteProvisioningRoom(room.id);
  });
  document.querySelectorAll("[data-delete-gateway]").forEach((button) => {
    button.addEventListener("click", () => deleteProvisioningGateway(button.dataset.deleteGateway));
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
    publish(`cmd/map/lamp/${lampKey}/set`, mapped);
  });
  document.querySelector("[data-get-map]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-map-form]");
    const lampKey = resolveLampKey(form.elements.lamp.value);
    state.pendingMappingLamp = form.elements.lamp.value;
    state.pendingMappingSince = Date.now();
    saveState();
    publish(`cmd/map/lamp/${lampKey}/get`);
  });
  document.querySelector("[data-clear-map]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-map-form]");
    publish(`cmd/map/lamp/${resolveLampKey(form.elements.lamp.value)}/clear`);
  });
  document.querySelector("[data-pair-kinetic]")?.addEventListener("click", publishMappingPairing);
  document.querySelector("[data-mapping-channel-on]")?.addEventListener("click", () => publishMappingChannel(255));
  document.querySelector("[data-mapping-channel-off]")?.addEventListener("click", () => publishMappingChannel(0));
  document.querySelector("[data-mapping-multi-on]")?.addEventListener("click", () => publishMappingMultiChannel(255));
  document.querySelector("[data-mapping-multi-off]")?.addEventListener("click", () => publishMappingMultiChannel(0));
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
