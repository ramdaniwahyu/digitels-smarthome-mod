import "./env.js";
import fs from "node:fs/promises";
import path from "node:path";
import mqtt from "mqtt";
import PocketBase from "pocketbase";

const HAS_ENV_BROKER_URL = Boolean(process.env.MQTT_BROKER_URL);
const DEFAULT_BROKER_URL = process.env.MQTT_BROKER_URL || "mqtt://192.168.54.110:1883";
const DEFAULT_TOPIC_ROOT = "engineeringtus";
const PROVISIONING_ROOT = `${DEFAULT_TOPIC_ROOT}/provisioning`;
const GATEWAY_ONLINE_TTL_MS = 30000;
const DATA_DIR = new URL("./data/", import.meta.url);
const CONFIG_FILE = new URL("./data/settings.json", import.meta.url);
const LANDING_FILE = new URL("./data/landing.json", import.meta.url);
const ELECTRICITY_FILE = new URL("./data/electricity.json", import.meta.url);
const MAX_LANDING_IMAGE_CHARS = 1_500_000;
function normalizePocketBaseUrl(value = "") {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;

  const host = trimmed.replace(/^\/+/, "");
  const isPrivateOrLocal =
    /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host) ||
    /^[a-z0-9-]+(?::\d+)?$/i.test(host) ||
    /\.wrart\.my\.id(?::\d+)?$/i.test(host);
  return `${isPrivateOrLocal ? "http" : "https"}://${host}`;
}

const POCKETBASE_URL = normalizePocketBaseUrl(process.env.POCKETBASE_URL || process.env.PB_URL || "");
const POCKETBASE_PUBLIC_URL = normalizePocketBaseUrl(process.env.POCKETBASE_PUBLIC_URL || process.env.PB_PUBLIC_URL || POCKETBASE_URL);
const POCKETBASE_EMAIL = process.env.POCKETBASE_EMAIL || process.env.PB_EMAIL || "";
const POCKETBASE_PASSWORD = process.env.POCKETBASE_PASSWORD || process.env.PB_PASSWORD || "";
const POCKETBASE_AUTH_COLLECTION = process.env.POCKETBASE_AUTH_COLLECTION || "users";
const POCKETBASE_ROOMS_COLLECTION = process.env.POCKETBASE_ROOMS_COLLECTION || "rooms";
const POCKETBASE_GATEWAYS_COLLECTION = process.env.POCKETBASE_GATEWAYS_COLLECTION || "gateways";
const POCKETBASE_FIRMWARES_COLLECTION = process.env.POCKETBASE_FIRMWARES_COLLECTION || "firmwares";
const POCKETBASE_LANDING_COLLECTION = process.env.POCKETBASE_LANDING_COLLECTION || "landing_content";
const POCKETBASE_LANDING_ASSETS_COLLECTION = process.env.POCKETBASE_LANDING_ASSETS_COLLECTION || "landing_assets";
const POCKETBASE_ELECTRICITY_COLLECTION = process.env.POCKETBASE_ELECTRICITY_COLLECTION || "electricity_rooms";

const ROOM_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["site_id", "text"],
  ["floor_id", "text"],
  ["room_id", "text"],
  ["room_name", "text"],
  ["room_slug", "text"],
  ["base_topic", "text"],
  ["gateway_topic", "text"],
  ["aes_key", "text"],
  ["broker_url", "text"],
  ["lamp_count", "number"],
  ["group_count", "number"],
];

const GATEWAY_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["mac", "text"],
  ["name", "text"],
  ["ip", "text"],
  ["firmware", "text"],
  ["detected_via", "text"],
  ["assigned_room_id", "text"],
  ["assigned_base_topic", "text"],
  ["status", "text"],
  ["last_seen_at", "text"],
  ["assigned_at", "text"],
];

const FIRMWARE_COLLECTION_FIELDS = [
  ["name", "text"],
  ["role", "text"],
  ["version", "text"],
  {
    name: "file",
    type: "file",
    maxSelect: 1,
    maxSize: 128 * 1024 * 1024,
    mimeTypes: ["application/octet-stream", "application/macbinary", "application/octet-stream+tft"],
    protected: false,
  },
];

const LANDING_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["content", "json"],
];

const LANDING_ASSET_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["name", "text"],
  {
    name: "file",
    type: "file",
    maxSelect: 1,
    maxSize: 8 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml"],
    protected: false,
  },
];

const ELECTRICITY_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["room_name", "text"],
  ["denah_room_name", "text"],
  ["meter_number", "text"],
  ["kwh_location", "text"],
  ["ats_location", "text"],
  ["remaining_kwh", "text"],
  ["condition", "text"],
];

export const groups = ["Living", "Kitchen", "Balkon", "M.Bath", "M.Bed", "G.Bath", "G.Bed"];

const DEFAULT_LANDING_CONTENT = {
  slides: [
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
  ],
  schedule: {
    title: "Informasi jadwal operasional hari ini",
    text: "Area ini disiapkan untuk poster jadwal, pengumuman kerja, atau informasi visual dari tim engineering.",
    image: "https://images.unsplash.com/photo-1517048676732-d65bc937f952?auto=format&fit=crop&w=2200&q=82",
  },
  handovers: [
    { time: "08:00", title: "Panel D Tower", text: "Cek status breaker, suhu panel, dan catat temuan abnormal." },
    { time: "10:30", title: "Smart Room D107", text: "Verifikasi gateway online, lamp mapping, dan respon channel fisik." },
    { time: "14:00", title: "Public Area", text: "Follow up laporan lampu, sensor, dan koordinasi material pengganti." },
    { time: "17:00", title: "Shift Closing", text: "Serahkan catatan pending, prioritas besok, dan kondisi kritikal." },
  ],
  teamImage: "https://images.unsplash.com/photo-1556761175-b413da4baf72?auto=format&fit=crop&w=1400&q=82",
  team: [
    { role: "Building Management", name: "Building Management", text: "Koordinasi tenant, akses area, approval pekerjaan, dan laporan prioritas.", image: "", icon: "domain" },
    { role: "Supervisor Engineering", name: "Supervisor Engineering", text: "Validasi teknis, pembagian manpower, eskalasi gangguan, dan inspeksi hasil.", image: "", icon: "engineering" },
    { role: "Staff Engineering", name: "Staff Engineering", text: "Eksekusi lapangan, monitoring perangkat, dokumentasi temuan, dan closing tiket.", image: "", icon: "badge" },
  ],
};

export const LAMP_DEFINITIONS = [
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

function createDefaultLamps() {
  return LAMP_DEFINITIONS.map((definition) => ({
    id: definition.id,
    name: definition.name,
    alias: definition.alias,
    value: 0,
    group: definition.group,
    assigned: false,
    role: definition.id % 2 === 0 ? "dimmer" : "relay",
    node: Math.floor(definition.id / 4) + 1,
    pin: definition.id % 4,
  }));
}

function roomSlug(name) {
  return String(name || "room")
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "") || "room";
}

function topicToken(value, fallback = "default") {
  return roomSlug(value || fallback);
}

function roomBaseTopic(room) {
  return [
    DEFAULT_TOPIC_ROOT,
    topicToken(room.site_id, "site"),
    topicToken(room.floor_id, "floor"),
    topicToken(room.room_id || room.room_slug || room.room_name, "room"),
  ].join("/");
}

function normalizeBrokerUrl(url) {
  if (!url) return DEFAULT_BROKER_URL;
  const value = String(url);
  return value.includes("broker.hivemq.com") ? DEFAULT_BROKER_URL : value;
}

function runtimeBrokerUrl(url) {
  return HAS_ENV_BROKER_URL ? DEFAULT_BROKER_URL : normalizeBrokerUrl(url);
}

function makeDefaultConfig() {
  return {
    selectedRoomId: "",
    brokerUrl: DEFAULT_BROKER_URL,
    topicRoot: DEFAULT_TOPIC_ROOT,
    rooms: [],
    gateways: [],
  };
}

function createCommandId() {
  return `cmd-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
}

function cleanLandingText(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function cleanLandingImage(value, fallback = "") {
  const image = cleanLandingText(value, fallback);
  if (!image.startsWith("data:")) return image;
  return image.length <= MAX_LANDING_IMAGE_CHARS ? image : fallback;
}

function parseDataUrl(value = "") {
  const match = String(value).match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!match) return null;
  const mimeType = match[1] || "application/octet-stream";
  const isBase64 = Boolean(match[2]);
  const raw = match[3] || "";
  return {
    mimeType,
    buffer: isBase64 ? Buffer.from(raw, "base64") : Buffer.from(decodeURIComponent(raw), "utf8"),
  };
}

function extensionFromMime(mimeType = "") {
  if (mimeType.includes("jpeg")) return "jpg";
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("webp")) return "webp";
  if (mimeType.includes("gif")) return "gif";
  if (mimeType.includes("svg")) return "svg";
  return "bin";
}

function landingWasTrimmed(input = {}, output = {}) {
  const sourceImages = [
    ...(input.slides || []).map((slide) => slide?.image),
    input.schedule?.image,
    input.teamImage,
    ...(input.team || []).map((member) => member?.image),
  ];
  const normalizedImages = [
    ...(output.slides || []).map((slide) => slide?.image),
    output.schedule?.image,
    output.teamImage,
    ...(output.team || []).map((member) => member?.image),
  ];
  return sourceImages.some((image, index) => typeof image === "string" && image !== normalizedImages[index]);
}

function normalizeLandingContent(input = {}) {
  const slides = Array.from({ length: 3 }, (_, index) => ({
    ...DEFAULT_LANDING_CONTENT.slides[index],
    ...(input.slides?.[index] ?? {}),
    title: cleanLandingText(input.slides?.[index]?.title, DEFAULT_LANDING_CONTENT.slides[index].title),
    text: cleanLandingText(input.slides?.[index]?.text, DEFAULT_LANDING_CONTENT.slides[index].text),
    image: cleanLandingImage(input.slides?.[index]?.image, DEFAULT_LANDING_CONTENT.slides[index].image),
  }));
  const sourceHandovers = Array.isArray(input.handovers) && input.handovers.length ? input.handovers : DEFAULT_LANDING_CONTENT.handovers;
  const handovers = sourceHandovers
    .map((item = {}) => ({
      time: cleanLandingText(item.time),
      title: cleanLandingText(item.title),
      text: cleanLandingText(item.text),
    }))
    .filter((item) => item.time || item.title || item.text);
  const team = Array.from({ length: 3 }, (_, index) => ({
    ...DEFAULT_LANDING_CONTENT.team[index],
    ...(input.team?.[index] ?? {}),
    role: DEFAULT_LANDING_CONTENT.team[index].role,
    icon: DEFAULT_LANDING_CONTENT.team[index].icon,
    name: cleanLandingText(input.team?.[index]?.name, DEFAULT_LANDING_CONTENT.team[index].name),
    text: cleanLandingText(input.team?.[index]?.text, DEFAULT_LANDING_CONTENT.team[index].text),
    image: cleanLandingImage(input.team?.[index]?.image, ""),
  }));
  return {
    ...DEFAULT_LANDING_CONTENT,
    ...input,
    slides,
    schedule: {
      ...DEFAULT_LANDING_CONTENT.schedule,
      ...(input.schedule ?? {}),
      title: cleanLandingText(input.schedule?.title, DEFAULT_LANDING_CONTENT.schedule.title),
      text: cleanLandingText(input.schedule?.text, DEFAULT_LANDING_CONTENT.schedule.text),
      image: cleanLandingImage(input.schedule?.image, DEFAULT_LANDING_CONTENT.schedule.image),
    },
    handovers,
    teamImage: cleanLandingImage(input.teamImage, DEFAULT_LANDING_CONTENT.teamImage),
    team,
  };
}

function normalizeGatewayMac(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-f0-9]/g, "");
}

function gatewayMacFromProvisioningTopic(topicName = "") {
  const prefix = `${PROVISIONING_ROOT}/`;
  if (!topicName.startsWith(prefix)) return "";
  const token = topicName.slice(prefix.length).split("/")[0];
  if (token === "announce") return "";
  const mac = normalizeGatewayMac(token);
  return mac.length === 12 ? mac : "";
}

function gatewayAgeMs(gateway) {
  const seen = Date.parse(gateway?.last_seen_at || "");
  return Number.isFinite(seen) ? Date.now() - seen : Infinity;
}

function gatewayProvisioningMode(gateway = {}) {
  return gateway.configured === false || gateway.status === "unassigned";
}

function mergeGatewayList(gateways = []) {
  const byMac = new Map();
  for (const gateway of gateways) {
    const mac = normalizeGatewayMac(gateway.mac || gateway.gateway_mac);
    if (!mac) continue;
    const normalized = { ...gateway, mac, id: gateway.id || mac };
    const existing = byMac.get(mac);
    if (!existing || gatewayAgeMs(normalized) <= gatewayAgeMs(existing)) {
      byMac.set(mac, { ...existing, ...normalized });
    }
  }
  return Array.from(byMac.values());
}

function withCommandId(payload, cmdId) {
  if (!cmdId) return payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) return { ...payload, cmd_id: cmdId };
  if (payload === "" || payload == null) return { cmd_id: cmdId };
  return { value: payload, cmd_id: cmdId };
}

function pbString(value = "") {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function roomToRecord(room) {
  return {
    local_id: room.id,
    site_id: room.site_id || "",
    floor_id: room.floor_id || "",
    room_id: room.room_id || "",
    room_name: room.room_name || "",
    room_slug: room.room_slug || "",
    base_topic: room.base_topic || "",
    gateway_topic: room.gateway_topic || "",
    aes_key: room.aes_key || "",
    broker_url: normalizeBrokerUrl(room.broker_url || ""),
    lamp_count: Number(room.lamp_count ?? LAMP_DEFINITIONS.length),
    group_count: Number(room.group_count ?? groups.length),
  };
}

function recordToRoom(record) {
  const localId = migratedRoomLocalId(record);
  return {
    id: localId || record.app_id || record.room_id || record.id,
    site_id: record.site_id,
    floor_id: record.floor_id,
    room_id: record.room_id,
    room_name: record.room_name,
    room_slug: record.room_slug,
    base_topic: record.base_topic,
    gateway_topic: record.gateway_topic,
    aes_key: record.aes_key || "",
    broker_url: normalizeBrokerUrl(record.broker_url),
    lamp_count: record.lamp_count,
    group_count: record.group_count,
  };
}

function migratedRoomLocalId(record = {}) {
  const localId = record.local_id || "";
  if (localId === "room-101" && record.room_name !== "Room 101") {
    return `${topicToken(record.site_id, "site")}-${topicToken(record.floor_id, "floor")}-${topicToken(record.room_id || record.room_slug || record.room_name, "room")}`;
  }
  return localId;
}

function gatewayToRecord(gateway) {
  return {
    local_id: gateway.id || gateway.mac,
    mac: gateway.mac || "",
    name: gateway.name || "",
    ip: gateway.ip || "",
    firmware: gateway.firmware || "",
    detected_via: gateway.detected_via || "",
    assigned_room_id: gateway.assigned_room_id || "",
    assigned_base_topic: gateway.assigned_base_topic || "",
    status: gateway.status || "",
    last_seen_at: gateway.last_seen_at || "",
    assigned_at: gateway.assigned_at || "",
  };
}

function pocketBaseField(field) {
  if (!Array.isArray(field)) {
    return {
      required: false,
      hidden: false,
      presentable: false,
      ...field,
    };
  }
  const [name, type] = field;
  return {
    name,
    type,
    required: false,
    hidden: false,
    presentable: name === "room_name" || name === "mac",
  };
}

function pocketBaseCollectionBody(name, fields, rules = {}) {
  return {
    name,
    type: "base",
    system: false,
    fields: fields.map((field) => pocketBaseField(field)),
    indexes: [],
    listRule: rules.listRule ?? null,
    viewRule: rules.viewRule ?? null,
    createRule: rules.createRule ?? null,
    updateRule: rules.updateRule ?? null,
    deleteRule: rules.deleteRule ?? null,
  };
}

function recordToGateway(record) {
  return {
    id: record.local_id || record.mac || record.id,
    mac: record.mac,
    name: record.name,
    ip: record.ip,
    firmware: record.firmware,
    detected_via: record.detected_via,
    assigned_room_id: record.assigned_room_id,
    assigned_base_topic: record.assigned_base_topic,
    status: record.status,
    last_seen_at: record.last_seen_at,
    assigned_at: record.assigned_at,
  };
}

function defaultElectricityRooms() {
  return [];
}

function electricityRoomId(room) {
  return roomSlug(`${room.room_name || "room"}-${room.denah_room_name || ""}-${room.meter_number || ""}`);
}

function normalizeElectricityRoom(input = {}) {
  const roomName = String(input.room_name ?? input.room ?? "").trim().toUpperCase();
  const denahRoomName = String(input.denah_room_name ?? input.sourceRoom ?? "").trim().toUpperCase();
  const meterNumber = String(input.meter_number ?? input.meter ?? "").trim();
  const room = {
    id: input.id || input.local_id || "",
    room_name: roomName,
    denah_room_name: denahRoomName,
    meter_number: meterNumber,
    kwh_location: String(input.kwh_location ?? input.kwhLocation ?? "").trim() || "-",
    ats_location: String(input.ats_location ?? input.atsLocation ?? "").trim() || "-",
    remaining_kwh: String(input.remaining_kwh ?? input.remainingKwh ?? "").trim() || "-",
    condition: String(input.condition ?? "").trim() || "Rincian kondisi room akan dilengkapi pada tahap berikutnya.",
  };
  room.id = room.id || electricityRoomId(room);
  return room;
}

function electricityRoomToRecord(room) {
  return {
    local_id: room.id,
    room_name: room.room_name,
    denah_room_name: room.denah_room_name,
    meter_number: room.meter_number,
    kwh_location: room.kwh_location,
    ats_location: room.ats_location,
    remaining_kwh: room.remaining_kwh,
    condition: room.condition,
  };
}

function recordToElectricityRoom(record) {
  return normalizeElectricityRoom({
    id: record.local_id || record.id,
    room_name: record.room_name,
    denah_room_name: record.denah_room_name,
    meter_number: record.meter_number,
    kwh_location: record.kwh_location,
    ats_location: record.ats_location,
    remaining_kwh: record.remaining_kwh,
    condition: record.condition,
  });
}

export class SmartHomeBackend {
  constructor() {
    this.config = makeDefaultConfig();
    this.lamps = createDefaultLamps();
    this.rf = Array.from({ length: 8 }, (_, slot) => ({ slot, code: "", targetType: 1, targetId: slot, value: 254, mode: 1 }));
    this.logs = [];
    this.commandAcks = {};
    this.lastHeartbeat = null;
    this.lastOtaStatus = null;
    this.lastMappingResponse = null;
    this.roomPresence = {};
    this.landing = normalizeLandingContent();
    this.electricityRooms = defaultElectricityRooms();
    this.connection = "offline";
    this.client = null;
    this.pb = POCKETBASE_URL ? new PocketBase(POCKETBASE_URL) : null;
    this.database = {
      mode: this.pb ? "pocketbase" : "local",
      status: this.pb ? "connecting" : "local",
      message: this.pb ? POCKETBASE_URL : "JSON lokal",
    };
  }

  async init() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    try {
      const stored = JSON.parse(await fs.readFile(CONFIG_FILE, "utf8"));
      this.config = { ...this.config, ...stored };
      this.config.rooms = (this.config.rooms || []).map((room) => this.normalizeRoom(room));
      this.config.gateways = mergeGatewayList(this.config.gateways || []).map((gateway) => this.normalizeGateway(gateway));
    } catch {
      await this.persistConfig();
    }
    await this.loadPocketBaseState();
    await this.loadLandingContent();
    await this.loadElectricityRooms();
    this.applyRuntimeBroker();
    this.connectMqtt();
  }

  async loadLandingContent() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    if (this.pb) {
      try {
        await this.ensurePocketBaseAuth();
        await this.ensurePocketBaseCollections();
        const record = await this.findPocketBaseRecord(POCKETBASE_LANDING_COLLECTION, "default");
        if (record?.content) {
          this.landing = normalizeLandingContent(record.content);
          await this.persistLandingContent();
          return;
        }
      } catch (error) {
        this.database.status = "error";
        this.database.message = error.message;
        this.addLog("database-error", "PocketBase landing gagal, memakai cache lokal", error.message);
      }
    }
    try {
      const stored = JSON.parse(await fs.readFile(LANDING_FILE, "utf8"));
      this.landing = normalizeLandingContent(stored);
      if (landingWasTrimmed(stored, this.landing)) {
        await this.persistLandingContent();
        this.addLog("landing", "Konten landing dibersihkan", "Gambar data URL terlalu besar diganti fallback");
      }
      if (this.pb) {
        this.landing = await this.storeLandingInPocketBase(this.landing);
        await this.persistLandingContent();
      }
    } catch {
      this.landing = normalizeLandingContent();
      await this.persistLandingContent();
    }
  }

  async persistLandingContent() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(LANDING_FILE, JSON.stringify(this.landing, null, 2));
  }

  async updateLandingContent(input) {
    const content = normalizeLandingContent({
      ...input,
      updated_at: new Date().toISOString(),
    });

    this.landing = this.pb ? await this.storeLandingInPocketBase(content) : content;
    await this.persistLandingContent();
    this.addLog("landing", "Konten landing diperbarui", this.landing.updated_at);
    return { landing: this.landing };
  }

  async storeLandingInPocketBase(content) {
    try {
      await this.ensurePocketBaseAuth();
      await this.ensurePocketBaseCollections();
      const landing = await this.uploadLandingImages(content);
      await this.upsertPocketBaseRecord(POCKETBASE_LANDING_COLLECTION, "default", {
        local_id: "default",
        content: landing,
      });
      this.database.status = "synced";
      this.database.message = `PocketBase ${POCKETBASE_URL}`;
      return landing;
    } catch (error) {
      this.database.status = "error";
      this.database.message = error.message;
      this.addLog("database-error", "PocketBase landing sync gagal, memakai cache lokal", error.message);
      return content;
    }
  }

  async uploadLandingAsset(assetKey, value) {
    const parsed = parseDataUrl(value);
    if (!parsed) return value;

    const fileName = `${assetKey}.${extensionFromMime(parsed.mimeType)}`;
    const form = new FormData();
    form.append("local_id", assetKey);
    form.append("name", assetKey);
    form.append("file", new Blob([parsed.buffer], { type: parsed.mimeType }), fileName);

    const existing = await this.findPocketBaseRecord(POCKETBASE_LANDING_ASSETS_COLLECTION, assetKey);
    const record = existing
      ? await this.pb.collection(POCKETBASE_LANDING_ASSETS_COLLECTION).update(existing.id, form)
      : await this.pb.collection(POCKETBASE_LANDING_ASSETS_COLLECTION).create(form);
    const storedFile = Array.isArray(record.file) ? record.file[0] : record.file;
    return this.pocketBaseFileUrl(POCKETBASE_LANDING_ASSETS_COLLECTION, record, storedFile || fileName);
  }

  async uploadLandingImages(content) {
    const landing = structuredClone(content);
    landing.slides = await Promise.all(landing.slides.map(async (slide, index) => ({
      ...slide,
      image: await this.uploadLandingAsset(`slide-${index + 1}`, slide.image),
    })));
    landing.schedule = {
      ...landing.schedule,
      image: await this.uploadLandingAsset("schedule", landing.schedule.image),
    };
    landing.teamImage = await this.uploadLandingAsset("team-section", landing.teamImage);
    landing.team = await Promise.all(landing.team.map(async (member, index) => ({
      ...member,
      image: await this.uploadLandingAsset(`team-${index + 1}`, member.image),
    })));
    return normalizeLandingContent(landing);
  }

  async loadElectricityRooms() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    if (this.pb) {
      try {
        await this.ensurePocketBaseAuth();
        await this.ensurePocketBaseCollections();
        const records = await this.pb.collection(POCKETBASE_ELECTRICITY_COLLECTION).getFullList({ sort: "room_name,denah_room_name" });
        const pocketBaseRooms = records.map(recordToElectricityRoom);
        const pocketBaseIds = new Set(pocketBaseRooms.map((room) => room.id));
        const localRooms = await this.readElectricityFile();
        const localOnlyRooms = localRooms
          .filter((room) => room.id && !pocketBaseIds.has(room.id));
        this.electricityRooms = [...pocketBaseRooms, ...localOnlyRooms]
          .sort((a, b) => `${a.room_name} ${a.denah_room_name}`.localeCompare(`${b.room_name} ${b.denah_room_name}`));
        if (localOnlyRooms.length) {
          await Promise.all(localOnlyRooms.map((room) =>
            this.upsertPocketBaseRecord(POCKETBASE_ELECTRICITY_COLLECTION, room.id, electricityRoomToRecord(room))
          ));
          this.addLog("database", "PocketBase electricity diseed dari cache lokal", `${localOnlyRooms.length} room`);
        } else {
          this.addLog("database", "PocketBase electricity dimuat", `pocketbase=${pocketBaseRooms.length}, lokal=${localRooms.length}`);
        }
        await this.persistElectricityRooms();
        return;
      } catch (error) {
        this.database.status = "error";
        this.database.message = error.message;
        this.addLog("database-error", "PocketBase electricity gagal, memakai cache lokal", error.message);
      }
    }

    try {
      const stored = await this.readElectricityFile();
      this.electricityRooms = stored.length ? stored : defaultElectricityRooms();
    } catch {
      this.electricityRooms = defaultElectricityRooms();
      await this.persistElectricityRooms();
    }
  }

  async readElectricityFile() {
    try {
      const stored = JSON.parse(await fs.readFile(ELECTRICITY_FILE, "utf8"));
      return Array.isArray(stored) ? stored.map(normalizeElectricityRoom) : [];
    } catch {
      return [];
    }
  }

  async persistElectricityRooms() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(ELECTRICITY_FILE, JSON.stringify(this.electricityRooms, null, 2));
  }

  async saveElectricityRoom(input) {
    const room = normalizeElectricityRoom(input);
    if (!room.room_name && !room.denah_room_name) throw new Error("nama room wajib diisi");
    if (!room.meter_number) throw new Error("nomor meter wajib diisi");

    this.electricityRooms = [
      ...this.electricityRooms.filter((item) => item.id !== room.id),
      room,
    ].sort((a, b) => String(a.room_name).localeCompare(String(b.room_name)));

    await this.persistElectricityRooms();
    if (this.pb) {
      await this.upsertPocketBaseRecord(POCKETBASE_ELECTRICITY_COLLECTION, room.id, electricityRoomToRecord(room));
      this.database.status = "synced";
      this.database.message = `PocketBase ${POCKETBASE_URL}`;
    }
    this.addLog("electricity", "Database electricity disimpan", `${room.room_name} / ${room.denah_room_name}`);
    return this.snapshot();
  }

  async deleteElectricityRoom(id) {
    const room = this.electricityRooms.find((item) => item.id === id);
    if (!room) throw new Error("data electricity tidak ditemukan");
    this.electricityRooms = this.electricityRooms.filter((item) => item.id !== id);
    await this.persistElectricityRooms();
    if (this.pb) await this.deletePocketBaseRecord(POCKETBASE_ELECTRICITY_COLLECTION, id);
    this.addLog("electricity", "Database electricity dihapus", `${room.room_name} / ${room.denah_room_name}`);
    return this.snapshot();
  }

  applyRuntimeBroker() {
    this.config.brokerUrl = runtimeBrokerUrl(this.config.brokerUrl);
    this.config.rooms = (this.config.rooms || []).map((room) => ({
      ...room,
      broker_url: runtimeBrokerUrl(room.broker_url),
    }));
  }

  async ensurePocketBaseAuth() {
    if (!this.pb) return false;
    this.pb.autoCancellation(false);
    if (this.pb.authStore.isValid || !POCKETBASE_EMAIL || !POCKETBASE_PASSWORD) return true;

    const authCollections = [POCKETBASE_AUTH_COLLECTION, "_superusers"].filter((value, index, items) => value && items.indexOf(value) === index);
    let lastError = null;
    for (const collectionName of authCollections) {
      try {
        await this.pb.collection(collectionName).authWithPassword(POCKETBASE_EMAIL, POCKETBASE_PASSWORD);
        return true;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("PocketBase auth gagal");
  }

  async ensurePocketBaseCollection(collectionName, fields, rules = {}) {
    try {
      const collection = await this.pb.collections.getOne(collectionName);
      const currentFields = collection.fields || collection.schema || [];
      const currentNames = new Set(currentFields.map((field) => field.name));
      const missingFields = fields
        .map((field) => pocketBaseField(field))
        .filter((field) => !currentNames.has(field.name));
      const rulePatch = Object.fromEntries(
        ["listRule", "viewRule", "createRule", "updateRule", "deleteRule"]
          .filter((key) => Object.prototype.hasOwnProperty.call(rules, key) && collection[key] !== rules[key])
          .map((key) => [key, rules[key]])
      );
      const patch = {
        ...rulePatch,
        ...(missingFields.length ? { fields: [...currentFields, ...missingFields] } : {}),
      };
      if (Object.keys(patch).length) {
        const updated = await this.pb.collections.update(collection.id, patch);
        if (missingFields.length) {
          this.addLog("database", "PocketBase collection field ditambahkan", `${collectionName}: ${missingFields.map((field) => field.name).join(", ")}`);
        }
        return updated;
      }
      return collection;
    } catch (error) {
      const created = await this.pb.collections.create(pocketBaseCollectionBody(collectionName, fields, rules));
      this.addLog("database", "PocketBase collection dibuat", collectionName);
      return created;
    }
  }

  async ensurePocketBaseCollections() {
    if (!this.pb) return;
    await Promise.all([
      this.ensurePocketBaseCollection(POCKETBASE_ROOMS_COLLECTION, ROOM_COLLECTION_FIELDS),
      this.ensurePocketBaseCollection(POCKETBASE_GATEWAYS_COLLECTION, GATEWAY_COLLECTION_FIELDS),
      this.ensurePocketBaseCollection(POCKETBASE_FIRMWARES_COLLECTION, FIRMWARE_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_LANDING_COLLECTION, LANDING_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_LANDING_ASSETS_COLLECTION, LANDING_ASSET_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_ELECTRICITY_COLLECTION, ELECTRICITY_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
    ]);
  }

  pocketBaseFileUrl(collectionName, record, fileName) {
    return `${POCKETBASE_PUBLIC_URL}/api/files/${collectionName}/${record.id}/${encodeURIComponent(fileName)}`;
  }

  firmwareFileUrl(record, fileName) {
    return this.pocketBaseFileUrl(POCKETBASE_FIRMWARES_COLLECTION, record, fileName);
  }

  async uploadFirmware(input = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi");
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();

    const role = String(input.role || "").trim();
    const version = String(input.version || "").trim();
    const fileName = String(input.file_name || "").trim();
    const rawBase64 = String(input.file_base64 || "").replace(/^data:.*?;base64,/, "");
    const allowedRoles = ["gateway", "dimmer", "relay", "lcd", "nextion_a", "nextion_b"];
    if (!allowedRoles.includes(role)) throw new Error("role firmware tidak valid");
    const isNextion = role.startsWith("nextion_");
    if (isNextion && !fileName.toLowerCase().endsWith(".tft")) throw new Error("file Nextion harus .tft");
    if (!isNextion && !fileName.toLowerCase().endsWith(".bin")) throw new Error("file firmware harus .bin");
    if (!rawBase64) throw new Error("file firmware kosong");

    const buffer = Buffer.from(rawBase64, "base64");
    const form = new FormData();
    form.append("name", fileName.replace(/\.(bin|tft)$/i, ""));
    form.append("role", role);
    form.append("version", version);
    form.append("file", new Blob([buffer], { type: "application/octet-stream" }), fileName);

    const record = await this.pb.collection(POCKETBASE_FIRMWARES_COLLECTION).create(form);
    const storedFile = Array.isArray(record.file) ? record.file[0] : record.file;
    const url = this.firmwareFileUrl(record, storedFile || fileName);
    this.addLog("firmware", "Firmware uploaded", `${role}: ${url}`);
    return { role, version, file: storedFile || fileName, url, record };
  }

  async loadPocketBaseState() {
    if (!this.pb) return;
    try {
      await this.ensurePocketBaseAuth();
      await this.ensurePocketBaseCollections();
      const [roomRecords, gatewayRecords] = await Promise.all([
        this.pb.collection(POCKETBASE_ROOMS_COLLECTION).getFullList({ sort: "site_id,floor_id,room_id" }),
        this.pb.collection(POCKETBASE_GATEWAYS_COLLECTION).getFullList({ sort: "-last_seen_at" }),
      ]);
      await Promise.all(roomRecords
        .filter((record) => record.local_id && migratedRoomLocalId(record) !== record.local_id)
        .map((record) => this.pb.collection(POCKETBASE_ROOMS_COLLECTION).update(record.id, { local_id: migratedRoomLocalId(record) })));
      const normalizedRoomRecords = roomRecords.map((record) => ({ ...record, local_id: migratedRoomLocalId(record) }));
      const pocketBaseRooms = normalizedRoomRecords.map((record) => this.normalizeRoom(recordToRoom(record)));
      const pocketBaseRoomIds = new Set(pocketBaseRooms.map((room) => room.id));
      const localOnlyRooms = (this.config.rooms || [])
        .map((room) => this.normalizeRoom(room))
        .filter((room) => room.id && !pocketBaseRoomIds.has(room.id));
      const mergedRooms = [...pocketBaseRooms, ...localOnlyRooms];
      if (mergedRooms.length) {
        this.config.rooms = mergedRooms;
        if (!this.config.rooms.some((room) => room.id === this.config.selectedRoomId)) {
          this.config.selectedRoomId = this.config.rooms[0].id;
        }
      }
      this.config.gateways = mergeGatewayList(gatewayRecords.map(recordToGateway)).map((gateway) => this.normalizeGateway(gateway));
      this.config.brokerUrl = normalizeBrokerUrl(this.activeRoom()?.broker_url || this.config.brokerUrl);
      this.database.status = "synced";
      this.database.message = `PocketBase ${POCKETBASE_URL}`;
      await fs.writeFile(CONFIG_FILE, JSON.stringify(this.config, null, 2));
      await this.syncPocketBaseState();
    } catch (error) {
      this.database.status = "error";
      this.database.message = error.message;
      this.addLog("database-error", "PocketBase load gagal, memakai cache lokal", error.message);
    }
  }

  async findPocketBaseRecord(collectionName, localId) {
    try {
      return await this.pb.collection(collectionName).getFirstListItem(`local_id="${pbString(localId)}"`, { requestKey: null });
    } catch {
      return null;
    }
  }

  async upsertPocketBaseRecord(collectionName, localId, data) {
    const existing = await this.findPocketBaseRecord(collectionName, localId);
    if (existing) return this.pb.collection(collectionName).update(existing.id, data);
    return this.pb.collection(collectionName).create(data);
  }

  async deletePocketBaseRecord(collectionName, localId) {
    try {
      const existing = await this.findPocketBaseRecord(collectionName, localId);
      if (existing) await this.pb.collection(collectionName).delete(existing.id);
    } catch (error) {
      this.database.status = "error";
      this.database.message = error.message;
      this.addLog("database-error", "PocketBase delete gagal", error.message);
    }
  }

  async syncPocketBaseState() {
    if (!this.pb) return;
    try {
      await this.ensurePocketBaseAuth();
      await this.ensurePocketBaseCollections();
      await Promise.all([
        ...this.config.rooms.map((room) => this.upsertPocketBaseRecord(POCKETBASE_ROOMS_COLLECTION, room.id, roomToRecord(room))),
        ...mergeGatewayList(this.config.gateways || []).map((gateway) => this.upsertPocketBaseRecord(POCKETBASE_GATEWAYS_COLLECTION, gateway.id || gateway.mac, gatewayToRecord(this.normalizeGateway(gateway)))),
      ]);
      this.database.status = "synced";
      this.database.message = `PocketBase ${POCKETBASE_URL}`;
    } catch (error) {
      this.database.status = "error";
      this.database.message = error.message;
      this.addLog("database-error", "PocketBase sync gagal", error.message);
    }
  }

  normalizeRoom(room) {
    const roomName = room.room_name || room.name || "Room";
    const slug = room.room_slug || roomSlug(roomName);
    const next = {
      ...room,
      id: room.id || slug,
      site_id: room.site_id || "site-a",
      floor_id: room.floor_id || "floor-01",
      room_id: room.room_id || slug,
      room_name: roomName,
      room_slug: slug,
      broker_url: normalizeBrokerUrl(room.broker_url || this.config?.brokerUrl || DEFAULT_BROKER_URL),
      lamp_count: Number(room.lamp_count ?? LAMP_DEFINITIONS.length),
      group_count: Number(room.group_count ?? groups.length),
    };
    next.base_topic = room.base_topic?.startsWith("digitels/") ? roomBaseTopic(next) : (room.base_topic || roomBaseTopic(next));
    next.gateway_topic = `${next.base_topic}/cmd/gateway`;
    return next;
  }

  activeRoom() {
    return this.config.rooms.find((room) => room.id === this.config.selectedRoomId) || this.config.rooms[0] || null;
  }

  roomFromTopic(topicName = "") {
    return this.config.rooms.find((room) => topicName === room.base_topic || topicName.startsWith(`${room.base_topic}/`));
  }

  roomOnline(room) {
    const seenAt = this.roomPresence[room.id]?.received_at || 0;
    return Date.now() - seenAt <= GATEWAY_ONLINE_TTL_MS;
  }

  roomWithRuntime(room) {
    const presence = this.roomPresence[room.id] || {};
    return {
      ...room,
      online: this.roomOnline(room),
      last_seen_at: presence.last_seen_at || "",
      last_seen_age_ms: presence.received_at ? Date.now() - presence.received_at : null,
      gateway_mac: presence.gateway_mac || "",
    };
  }

  normalizeGateway(gateway = {}) {
    const mac = normalizeGatewayMac(gateway.mac || gateway.gateway_mac);
    const online = gatewayAgeMs(gateway) <= GATEWAY_ONLINE_TTL_MS;
    const provisioningMode = gatewayProvisioningMode(gateway);
    const assignedRoomId = provisioningMode ? "" : (gateway.assigned_room_id || "");
    return {
      ...gateway,
      id: gateway.id || mac,
      mac,
      name: gateway.name || (mac ? `Gateway ${mac}` : "Gateway"),
      assigned_room_id: assignedRoomId,
      status: online ? (assignedRoomId ? "assigned" : "unassigned") : "offline",
      online,
      last_seen_age_ms: Number.isFinite(gatewayAgeMs(gateway)) ? gatewayAgeMs(gateway) : null,
    };
  }

  topic(pathValue) {
    if (pathValue.startsWith("TUS/")) return pathValue;
    const room = this.activeRoom();
    if (!room) throw new Error("belum ada room di database");
    return `${room.base_topic}/${pathValue}`.replaceAll("//", "/");
  }

  addLog(type, message, payload = "") {
    if (type === "database-error" || type === "error") {
      console.error(`[${type}] ${message}:`, payload);
    } else if (type === "database") {
      console.log(`[${type}] ${message}: ${payload}`);
    }
    this.logs.unshift({
      at: new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      type,
      message,
      payload: typeof payload === "string" ? payload : JSON.stringify(payload),
    });
    this.logs = this.logs.slice(0, 120);
  }

  async persistConfig() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(CONFIG_FILE, JSON.stringify(this.config, null, 2));
    await this.syncPocketBaseState();
  }

  snapshot() {
    const gateways = mergeGatewayList(this.config.gateways || []).map((gateway) => this.normalizeGateway(gateway));
    const rooms = this.config.rooms.map((room) => this.roomWithRuntime(room));
    return {
      connection: this.connection,
      config: this.config,
      rooms,
      gateways,
      selectedRoomId: this.config.selectedRoomId,
      brokerUrl: this.config.brokerUrl,
      lamps: this.lamps,
      rf: this.rf,
      logs: this.logs.slice(0, 80),
      commandAcks: this.commandAcks,
      lastHeartbeat: this.lastHeartbeat,
      lastOtaStatus: this.lastOtaStatus,
      lastMappingResponse: this.lastMappingResponse,
      roomPresence: this.roomPresence,
      landing: this.landing,
      electricityRooms: this.electricityRooms,
      database: this.database,
    };
  }

  async updateConfig(input) {
    const current = this.activeRoom();
    if (!current) throw new Error("belum ada room di database");
    const roomName = input.room_name || current.room_name;
    const slug = roomSlug(roomName);
    const nextRoom = this.normalizeRoom({
      ...current,
      site_id: input.site_id || current.site_id,
      floor_id: input.floor_id || current.floor_id,
      room_id: input.room_id || current.room_id || slug,
      room_name: roomName,
      room_slug: slug,
      aes_key: input.aes_key ?? current.aes_key,
      broker_url: normalizeBrokerUrl(input.broker_url || current.broker_url || DEFAULT_BROKER_URL),
      lamp_count: Number(input.lamp_count ?? current.lamp_count ?? LAMP_DEFINITIONS.length),
      group_count: Number(input.group_count ?? current.group_count ?? groups.length),
    });
    this.config.brokerUrl = normalizeBrokerUrl(nextRoom.broker_url);
    this.config.rooms = this.config.rooms.map((room) => (room.id === nextRoom.id ? nextRoom : room));
    await this.persistConfig();
    this.addLog("room", "Room settings updated", nextRoom.base_topic);
    return this.snapshot();
  }

  async createRoom(input) {
    const roomName = input.room_name || input.room_id || "Room";
    const slug = roomSlug(input.room_id || roomName);
    const siteId = input.site_id || "site-a";
    const floorId = input.floor_id || "floor-01";
    const room = this.normalizeRoom({
      id: input.id || `${topicToken(siteId)}-${topicToken(floorId)}-${slug}`,
      site_id: siteId,
      floor_id: floorId,
      room_id: input.room_id || slug,
      room_name: roomName,
      room_slug: slug,
      aes_key: input.aes_key || "",
      broker_url: normalizeBrokerUrl(input.broker_url || this.config.brokerUrl),
      lamp_count: input.lamp_count ?? LAMP_DEFINITIONS.length,
      group_count: input.group_count ?? groups.length,
    });
    if (this.config.rooms.some((item) => item.id === room.id || item.base_topic === room.base_topic)) {
      throw new Error("room sudah ada");
    }
    this.config.rooms.push(room);
    await this.persistConfig();
    this.addLog("room", "Room provisioning dibuat", room.base_topic);
    return this.snapshot();
  }

  async selectRoom(roomId) {
    const room = this.config.rooms.find((item) => item.id === roomId || item.room_id === roomId);
    if (!room) throw new Error("room tidak ditemukan");
    this.config.selectedRoomId = room.id;
    await this.persistConfig();
    this.addLog("room", "Room target mapping/publish diganti", room.base_topic);
    return this.snapshot();
  }

  async deleteRoom(roomId) {
    const room = this.config.rooms.find((item) => item.id === roomId || item.room_id === roomId);
    if (!room) throw new Error("room tidak ditemukan");
    if (this.config.rooms.length <= 1) throw new Error("minimal harus ada satu room");

    this.config.rooms = this.config.rooms.filter((item) => item.id !== room.id);
    if (this.config.selectedRoomId === room.id) {
      this.config.selectedRoomId = this.config.rooms[0]?.id || "";
    }
    this.config.gateways = (this.config.gateways || []).map((gateway) =>
      gateway.assigned_room_id === room.id
        ? { ...gateway, assigned_room_id: "", assigned_base_topic: "", status: gateway.online ? "unassigned" : "offline" }
        : gateway,
    );
    await this.persistConfig();
    if (this.pb) await this.deletePocketBaseRecord(POCKETBASE_ROOMS_COLLECTION, room.id);
    this.addLog("room", "Room dihapus", room.base_topic);
    return this.snapshot();
  }

  async registerGateway(input) {
    const mac = normalizeGatewayMac(input.mac || input.gateway_mac);
    if (!mac) throw new Error("MAC gateway wajib diisi");
    const now = new Date().toISOString();
    this.config.gateways = mergeGatewayList(this.config.gateways || []);
    const existing = this.config.gateways.find((gateway) => normalizeGatewayMac(gateway.mac) === mac);
    const provisioningMode = gatewayProvisioningMode(input);
    if (existing) {
      Object.assign(existing, {
        name: input.name || existing.name,
        ip: input.ip || existing.ip,
        firmware: input.firmware || existing.firmware,
        detected_via: "provisioning",
        assigned_room_id: provisioningMode ? "" : existing.assigned_room_id,
        status: provisioningMode ? "unassigned" : (existing.assigned_room_id ? "assigned" : (input.status || "unassigned")),
        last_seen_at: now,
        online: true,
      });
    } else {
      this.config.gateways.push({
        id: mac,
        mac,
        name: input.name || `Gateway ${mac}`,
        ip: input.ip || "",
        firmware: input.firmware || "",
        detected_via: "provisioning",
        assigned_room_id: input.assigned_room_id || "",
        status: input.assigned_room_id ? "assigned" : "unassigned",
        online: true,
        last_seen_at: now,
        created_at: now,
      });
    }
    await this.persistConfig();
    return this.snapshot();
  }

  async deleteGateway(macInput) {
    const mac = normalizeGatewayMac(macInput);
    if (!mac) throw new Error("MAC gateway wajib diisi");
    const before = this.config.gateways.length;
    this.config.gateways = (this.config.gateways || []).filter((gateway) => normalizeGatewayMac(gateway.mac) !== mac);
    if (this.config.gateways.length === before) throw new Error("gateway tidak ditemukan");
    await this.persistConfig();
    if (this.pb) await this.deletePocketBaseRecord(POCKETBASE_GATEWAYS_COLLECTION, mac);
    this.addLog("provisioning", "Gateway dihapus", mac);
    return this.snapshot();
  }

  async assignGateway(input) {
    const mac = normalizeGatewayMac(input.mac);
    const roomId = input.room_id || input.assigned_room_id;
    this.config.gateways = mergeGatewayList(this.config.gateways || []);
    const gateway = this.config.gateways.find((item) => normalizeGatewayMac(item.mac) === mac);
    const room = this.config.rooms.find((item) => item.id === roomId || item.room_id === roomId);
    if (!gateway) throw new Error("gateway tidak ditemukan");
    if (!room) throw new Error("room tidak ditemukan");

    const payload = {
      type: "provision_config",
      gateway_mac: gateway.mac,
      site_id: room.site_id,
      floor_id: room.floor_id,
      room_id: room.room_id,
      room_name: room.room_name,
      base_topic: room.base_topic,
      broker_url: normalizeBrokerUrl(room.broker_url || this.config.brokerUrl),
    };
    await this.publishProvisioningConfig(gateway.mac, payload);

    gateway.assigned_room_id = room.id;
    gateway.assigned_base_topic = room.base_topic;
    gateway.status = "assigned";
    gateway.assigned_at = new Date().toISOString();
    await this.persistConfig();

    this.addLog("provisioning", "Gateway assigned ke room", `${gateway.mac} -> ${room.base_topic}`);
    return this.snapshot();
  }

  async publishProvisioningConfig(mac, payload) {
    const topicName = `${PROVISIONING_ROOT}/${normalizeGatewayMac(mac)}/cmd/config`;
    if (this.client?.connected) {
      this.client.publish(topicName, JSON.stringify(payload), { qos: 1 });
      this.addLog("publish", topicName, payload);
      return;
    }
    const client = mqtt.connect(this.config.brokerUrl || DEFAULT_BROKER_URL, { connectTimeout: 8000, reconnectPeriod: 0 });
    await new Promise((resolve, reject) => {
      client.once("connect", resolve);
      client.once("error", reject);
    });
    client.publish(topicName, JSON.stringify(payload), { qos: 1 }, () => client.end(true));
    this.addLog("publish", topicName, payload);
  }

  connectMqtt() {
    if (this.client) {
      return this.snapshot();
    }

    this.connection = "connecting";
    this.client = mqtt.connect(this.config.brokerUrl || this.activeRoom()?.broker_url || DEFAULT_BROKER_URL, {
      clientId: `engineeringTus-backend-${Math.random().toString(16).slice(2)}`,
      reconnectPeriod: 2000,
      connectTimeout: 8000,
    });

    this.client.on("connect", () => {
      this.connection = "online";
      this.client.subscribe(`${DEFAULT_TOPIC_ROOT}/#`);
      this.addLog("mqtt", "Connected and subscribed", `${DEFAULT_TOPIC_ROOT}/#`);
    });

    this.client.on("message", (topicName, message) => this.handleMqttMessage(topicName, message.toString()));
    this.client.on("error", (error) => {
      this.connection = "error";
      this.addLog("error", "MQTT error", error.message);
    });
    this.client.on("close", () => {
      if (this.connection !== "error") this.connection = "offline";
    });

    return this.snapshot();
  }

  handleMqttMessage(topicName, payload) {
    this.addLog("subscribe", topicName, payload);
    const lampMatch = topicName.match(/state\/lamp\/(\d+)/);
    const groupMatch = topicName.match(/state\/group\/(\d+)/);
    const mapMatch = topicName.match(/state\/map\/lamp\/(\d+)/);
    const ackMatch = topicName.match(/state\/ack\/([^/]+)$/);
    const topicRoom = this.roomFromTopic(topicName);

    if (topicName.startsWith(`${PROVISIONING_ROOT}/`)) {
      let data = {};
      try {
        data = JSON.parse(payload);
      } catch {
        data = {};
      }
      const topicMac = gatewayMacFromProvisioningTopic(topicName);
      const payloadMac = normalizeGatewayMac(data.mac || data.gateway_mac);
      const mac = payloadMac || topicMac;
      if (mac) {
        this.registerGateway({
          mac,
          name: data.name,
          ip: data.ip,
          firmware: data.firmware || data.fw,
          status: data.status || "unassigned",
          configured: data.configured,
        }).catch((error) => this.addLog("error", "Provisioning announce gagal", error.message));
      }
      return;
    }

    try {
      const data = JSON.parse(payload);
      if (topicRoom && topicName.endsWith("/state/gateway/heartbeat")) {
        const presence = {
          ...data,
          gateway_mac: normalizeGatewayMac(data.mac || data.gateway_mac),
          received_at: Date.now(),
          last_seen_at: new Date().toISOString(),
        };
        this.roomPresence[topicRoom.id] = presence;
        if (topicRoom.id === this.config.selectedRoomId) this.lastHeartbeat = presence;
        return;
      }
      if (topicRoom && topicName.endsWith("/state/ota")) {
        this.lastOtaStatus = {
          ...data,
          room_id: topicRoom.id,
          room_name: topicRoom.room_name,
          received_at: Date.now(),
          topic: topicName,
        };
        return;
      }
      if (topicRoom && topicRoom.id !== this.config.selectedRoomId) return;
      if (ackMatch && data.cmd_id) {
        this.commandAcks[data.cmd_id] = { ...(this.commandAcks[data.cmd_id] || {}), stage: data.stage, ok: Boolean(data.ok), message: data.message, at: Date.now() };
        return;
      }
      if (topicName.endsWith("/state/lamp/catalog") && Array.isArray(data.lamps)) {
        this.applyGatewayLampCatalog(data.lamps);
        return;
      }
      if (lampMatch) {
        const id = Number(lampMatch[1]);
        this.lamps = this.lamps.map((lamp) => (lamp.id === id ? { ...lamp, name: data.name ?? lamp.name, alias: data.alias ?? lamp.alias, value: Number(data.value ?? lamp.value) } : lamp));
      }
      if (groupMatch) {
        const group = Number(groupMatch[1]);
        this.lamps = this.lamps.map((lamp) => (lamp.group === group ? { ...lamp, value: Number(data.value ?? lamp.value) } : lamp));
      }
      if (mapMatch) {
        const id = Number(mapMatch[1]);
        const assigned = Boolean(data.assigned ?? data.mapped ?? data.role);
        this.lastMappingResponse = {
          ...data,
          id,
          assigned,
          received_at: Date.now(),
          topic: topicName,
        };
        this.lamps = this.lamps.map((lamp) =>
          lamp.id === id
            ? {
              ...lamp,
              name: data.name ?? lamp.name,
              alias: data.alias ?? lamp.alias,
              assigned,
              role: data.role ?? lamp.role,
              node: Number(data.node ?? lamp.node),
              pin: Number(data.pin ?? lamp.pin),
              group: Number(data.group ?? lamp.group),
              value: Number(data.state ?? lamp.value),
            }
            : lamp,
        );
      }
    } catch {
      // Plain MQTT diagnostics are kept in logs only.
    }
  }

  applyGatewayLampCatalog(items = []) {
    const currentById = new Map(this.lamps.map((lamp) => [Number(lamp.id), lamp]));
    const next = items
      .map((item) => {
        const id = Number(item.id ?? item.lamp);
        if (!Number.isInteger(id) || id < 0) return null;
        const current = currentById.get(id) || {};
        return {
          ...current,
          id,
          name: item.name || current.name || `Lamp ${id}`,
          alias: item.alias || current.alias || `Lamp${id}`,
          group: Number(item.group ?? current.group ?? 0),
          order: Number(item.order ?? current.order ?? id),
          assigned: Boolean(item.assigned ?? current.assigned ?? false),
          value: Number(item.state ?? item.value ?? current.value ?? 0),
          role: item.role ?? current.role ?? "dimmer",
          node: Number(item.node ?? current.node ?? Math.floor(id / 4) + 1),
          pin: Number(item.pin ?? item.channel ?? current.pin ?? id % 4),
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a.group - b.group) || (Number(a.order ?? a.id) - Number(b.order ?? b.id)) || (a.id - b.id));
    if (next.length) {
      this.lamps = next;
      this.addLog("catalog", "Lamp catalog loaded from gateway", `${next.length} lamps`);
    }
  }

  async publish(pathValue, payload = "", options = {}) {
    const topicName = this.topic(pathValue);
    const cmdId = options.ack === false ? "" : createCommandId();
    const outgoing = withCommandId(payload, cmdId);
    if (cmdId) this.commandAcks[cmdId] = { stage: "sent", ok: null, topic: topicName, at: Date.now() };
    this.addLog("publish", topicName, outgoing);

    if (!this.client?.connected) this.connectMqtt();
    if (this.client?.connected) {
      this.client.publish(topicName, typeof outgoing === "string" ? outgoing : JSON.stringify(outgoing), { qos: 1 });
    }

    return { cmdId, state: this.snapshot() };
  }

  clearLogs() {
    this.logs = [];
    return this.snapshot();
  }

  projectPath(...parts) {
    return path.join(process.cwd(), ...parts);
  }
}
