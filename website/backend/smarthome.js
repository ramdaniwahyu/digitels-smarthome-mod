import "./env.js";
import path from "node:path";
import mqtt from "mqtt";
import PocketBase from "pocketbase";
import { configurePocketBaseAuth } from "./pocketbase-auth.js";
import {
  electricityRoomToRecord,
  ELECTRICITY_CLEARED_RECORD,
  normalizeElectricityRoom,
  recordToElectricityRoom,
} from "./features/electricity.js";
import {
  normalizeProfileId,
  profileForUnitType,
  profileGroups,
  profileLampCount,
  profileLamps,
} from "./shared/lamp-catalog.js";

const DEFAULT_BROKER_URL = process.env.MQTT_BROKER_URL || "";
const DEFAULT_TOPIC_ROOT = "wrart";
const GATEWAY_ONLINE_TTL_MS = 30000;
const COMMAND_ACK_TTL_MS = 30000; // Clean up old ACKs after 30 seconds
const MAX_LANDING_IMAGE_CHARS = 1_500_000;

function unitTypeForRoom(room = {}) {
  return String(room.unit_type || "").trim();
}

// Profil katalog lampu (1BR / 2BR) untuk sebuah room.
function lampProfileForRoom(room = {}) {
  const unitType = unitTypeForRoom(room);
  return unitType ? profileForUnitType(unitType) : "";
}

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
const POCKETBASE_ELECTRICITY_FILTER = 'kwh_room_name != ""';
const POCKETBASE_LAMP_MAPPINGS_COLLECTION = process.env.POCKETBASE_LAMP_MAPPINGS_COLLECTION || "lamp_mappings";
const POCKETBASE_SETTINGS_COLLECTION = process.env.POCKETBASE_SETTINGS_COLLECTION || "app_settings";
const POCKETBASE_TUS_COLLECTION = process.env.POCKETBASE_TUS_COLLECTION || "tus_database";
const POCKETBASE_KWH_REPORTS_COLLECTION = process.env.POCKETBASE_KWH_REPORTS_COLLECTION || "kwh_reports";
const POCKETBASE_LAMP_CATALOG_COLLECTION = process.env.POCKETBASE_LAMP_CATALOG_COLLECTION || "room_lamp_catalogs";

const ROOM_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["site_id", "text"],
  ["floor_id", "text"],
  ["room_id", "text"],
  ["room_short", "text"],
  ["room_name", "text"],
  ["room_slug", "text"],
  ["base_topic", "text"],
  ["gateway_topic", "text"],
  ["aes_key", "text"],
  ["broker_url", "text"],
  ["unit_type", "text"],
  ["lamp_count", "number"],
  ["group_count", "number"],
  ["kwh_room_name", "text"],
  ["kwh_denah_name", "text"],
  ["meter_number", "text"],
  ["kwh_location", "text"],
  ["ats_location", "text"],
  ["remaining_kwh", "text"],
  ["condition", "text"],
  ["unit_label", "text"],
  ["floor", "text"],
  ["smarthome_status", "text"],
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
    mimeTypes: [],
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

const LAMP_MAPPINGS_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["room_id", "text"],
  ["room_name", "text"], // Display name (e.g., "B105", "C308")
  ["lamp_id", "number"],
  ["lamp_name", "text"],
  ["lamp_alias", "text"],
  ["role", "text"],
  ["node_id", "number"],
  ["pin", "number"],
  ["group_id", "number"],
  ["assigned", "bool"],
];

const LAMP_CATALOG_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["room_id", "text"],
  ["profile", "text"],
  ["groups", "json"],
  ["lamps", "json"],
  ["updated_at", "text"],
];

const SETTINGS_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["value", "json"],
];

const TUS_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["workbooks", "json"],
  ["updated_at", "text"],
];

const KWH_REPORT_COLLECTION_FIELDS = [
  ["local_id", "text"],
  ["date", "text"],
  ["file", "file"],
];

export const groups = ["Living", "Kitchen", "Balkon", "M.Bath", "M.Bed", "G.Bath", "G.Bed"];

const DEFAULT_LANDING_CONTENT = {
  slides: Array.from({ length: 3 }, () => ({ image: "", title: "", text: "" })),
  schedule: { title: "", text: "", image: "" },
  handovers: [],
  teamImage: "",
  team: Array.from({ length: 3 }, () => ({ role: "", name: "", text: "", image: "", icon: "" })),
};

function roomSlug(name) {
  const cleaned = String(name || "room")
    .toLowerCase()
    .replace(/^room[-_]*/i, "")  // Strip "room-" or "room_" prefix
    .replace(/[\s_-]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "") || "room";
  return cleaned;
}

function topicToken(value, fallback = "default") {
  return roomSlug(value || fallback);
}

function roomBaseTopic(room) {
  // Simple topic: wrart/<room_id>
  const roomIdentifier = room.room_id || room.room_slug || room.room_name || "room";
  return `${DEFAULT_TOPIC_ROOT}/${roomSlug(roomIdentifier)}`;
}

function normalizeBrokerUrl(url) {
  return String(url || "").trim();
}

function runtimeBrokerUrl(url) {
  return DEFAULT_BROKER_URL || normalizeBrokerUrl(url);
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
  const MAX_TEAM_MEMBERS = 40;
  const team = (Array.isArray(input.team) ? input.team : [])
    .slice(0, MAX_TEAM_MEMBERS)
    .map((member) => ({
      role: cleanLandingText(member?.role),
      icon: cleanLandingText(member?.icon),
      name: cleanLandingText(member?.name),
      text: cleanLandingText(member?.text),
      image: cleanLandingImage(member?.image, ""),
    }))
    .filter((member) => member.role || member.name || member.text || member.image);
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

// Rooms created only for the electricity database have no MQTT topic and must stay out of smarthome runtime.
function hasSmarthomeConfig(record) {
  return Boolean(record.base_topic || record.aes_key || !record.kwh_room_name);
}

function roomToRecord(room) {
  return {
    local_id: room.id,
    site_id: room.site_id || "",
    floor_id: room.floor_id || "",
    room_id: room.room_id || "",
    room_short: room.room_short || room.room_id || "",
    room_name: room.room_name || "",
    meter_number: room.meter_id || "",
    room_slug: room.room_slug || "",
    base_topic: room.base_topic || "",
    gateway_topic: room.gateway_topic || "",
    aes_key: room.aes_key || "",
    broker_url: normalizeBrokerUrl(room.broker_url || ""),
    unit_type: room.unit_type || "",
    lamp_count: Number(room.lamp_count ?? 0),
    group_count: Number(room.group_count ?? 0),
  };
}

function recordToRoom(record) {
  // PocketBase room records may use either the simplified or runtime shape.
  if (record.room_name && record.meter_number !== undefined) {
    const roomId = record.room_short ? record.room_short.toLowerCase() : roomSlug(record.room_name);
    const slug = roomSlug(record.room_name);
    const unitType = unitTypeForRoom(record);
    return {
      id: migratedRoomLocalId(record) || slug,
      room_name: record.room_name,
      room_id: roomId,
      room_short: record.room_short || roomId,
      room_slug: slug,
      meter_id: record.meter_number || "",
      aes_key: record.aes_key || "",
      base_topic: record.base_topic || `${DEFAULT_TOPIC_ROOT}/${roomId}`,
      gateway_topic: record.gateway_topic || `${DEFAULT_TOPIC_ROOT}/${roomId}/cmd/gateway`,
      broker_url: normalizeBrokerUrl(record.broker_url || DEFAULT_BROKER_URL),
      unit_type: unitType,
      lamp_count: Number(record.lamp_count ?? 0),
      group_count: Number(record.group_count ?? 0),
      site_id: record.site_id || "",
      floor_id: record.floor_id || "",
    };
  }

  // Legacy format (from PocketBase or settings)
  const localId = migratedRoomLocalId(record);
  const unitType = record.unit_type || unitTypeForRoom(record);
  return {
    id: localId || record.app_id || record.room_id || record.id,
    site_id: record.site_id,
    floor_id: record.floor_id,
    room_id: record.room_id,
    room_short: record.room_short || record.room_id || "",
    room_name: record.room_name,
    room_slug: record.room_slug,
    meter_id: record.meter_number || "",
    base_topic: record.base_topic,
    gateway_topic: record.gateway_topic,
    aes_key: record.aes_key || "",
    broker_url: normalizeBrokerUrl(record.broker_url),
    unit_type: unitType,
    lamp_count: Number(record.lamp_count ?? 0),
    group_count: Number(record.group_count ?? 0),
  };
}

function recordToDatabaseRoom(record) {
  const roomShort = record.room_short || record.room_id || "";
  const unitType = record.unit_type || unitTypeForRoom({ ...record, room_short: roomShort });
  return {
    id: record.local_id || record.id,
    room_name: record.room_name || "",
    room_short: roomShort,
    meter_id: record.meter_number || "",
    smarthome_status: record.smarthome_status || "",
    aes_key: record.aes_key || "",
    unit_type: unitType,
    lamp_profile: unitType ? profileForUnitType(unitType) : "",
    lamp_count: Number(record.lamp_count ?? 0),
    group_count: Number(record.group_count ?? 0),
  };
}

const SMARTHOME_STATUSES = ["updated", "old", "none"];

function validSmarthomeStatus(value) {
  const status = String(value || "").trim();
  if (status && !SMARTHOME_STATUSES.includes(status)) throw new Error("status smarthome tidak valid");
  return status;
}

function validAesKey(value, fallback = "") {
  const key = String(value || "").trim().toUpperCase();
  if (!key) return fallback;
  if (!/^[0-9A-F]{32}$/.test(key)) throw new Error("AES key harus 32 karakter hex");
  return key;
}

function databaseRoomToPocketBaseRecord(room, existing = {}) {
  const roomName = String(room.room_name || "").trim();
  const roomShort = String(room.room_short || "").trim();
  const roomSlugValue = roomSlug(roomName);
  const roomId = roomShort.toLowerCase() || roomSlugValue;
  const previousTopic = String(existing.base_topic || "");
  const topicRoot = previousTopic.includes("/")
    ? previousTopic.split("/").slice(0, -1).join("/")
    : DEFAULT_TOPIC_ROOT;
  const unitType = room.unit_type !== undefined ? room.unit_type : existing.unit_type || "";
  const runtimeRoom = {
    id: existing.local_id || roomSlugValue,
    site_id: existing.site_id || "",
    floor_id: existing.floor_id || "",
    room_id: roomId,
    room_short: roomShort,
    room_name: roomName,
    meter_id: room.meter_id || "",
    room_slug: roomSlugValue,
    base_topic: `${topicRoot || DEFAULT_TOPIC_ROOT}/${roomId}`,
    gateway_topic: `${topicRoot || DEFAULT_TOPIC_ROOT}/${roomId}/cmd/gateway`,
    aes_key: room.aes_key || "",
    broker_url: existing.broker_url || DEFAULT_BROKER_URL,
    unit_type: unitType,
    lamp_count: Number(existing.lamp_count ?? room.lamp_count ?? 0),
    group_count: Number(existing.group_count ?? room.group_count ?? 0),
  };
  const record = roomToRecord(runtimeRoom);
  if (room.smarthome_status !== undefined) record.smarthome_status = room.smarthome_status;
  return record;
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

function pocketBaseFieldNeedsUpdate(currentField = {}, desiredField = {}) {
  return Object.entries(desiredField).some(([key, desiredValue]) => {
    if (["id", "name", "system", "type"].includes(key)) return false;
    const currentValue = currentField[key];
    if (Array.isArray(desiredValue)) {
      return JSON.stringify(currentValue || []) !== JSON.stringify(desiredValue);
    }
    return currentValue !== desiredValue;
  });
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

export class SmartHomeBackend {
  constructor() {
    this.config = makeDefaultConfig();
    this.lamps = [];
    this.lampGroups = [];
    this.lampProfile = "";
    this.rf = Array.from({ length: 8 }, (_, slot) => ({ slot, code: "", targetType: 1, targetId: slot, value: 254, mode: 1 }));
    this.logs = [];
    this.commandAcks = {};
    this.lastHeartbeat = null;
    this.lastOtaStatus = null;
    this.nextionOtaStatus = null;  // Dedicated Nextion OTA status
    this.lastMappingResponse = null;
    this.roomPresence = {};
    this.roomLampStates = {}; // Store lamp states per room: { roomId: { lampId: { value, name, alias } } }
    this.roomLampCatalog = {}; // Katalog lampu per room dari gateway: { roomId: { profile, groups, lamps } }
    this.landing = null;
    this.electricityRooms = [];
    this.lampMappings = []; // Store lamp mappings for all rooms
    this.connection = "offline";
    this.client = null;
    this._topicRoomMap = null; // Cache for room lookup by topic
    this._roomTopicMap = {}; // Track which topic identifier was used to match each room
    this._autoSwitchedRooms = new Set(); // Track rooms that have been auto-switched this session
    this.pb = POCKETBASE_URL ? new PocketBase(POCKETBASE_URL) : null;
    this.authenticatePocketBase = this.pb ? configurePocketBaseAuth(this.pb, {
      email: POCKETBASE_EMAIL,
      password: POCKETBASE_PASSWORD,
      collection: POCKETBASE_AUTH_COLLECTION,
    }) : null;
    this.mqttStats = {
      messagesReceived: 0,
      lastMessageAt: null,
      lastOtaMessageAt: null,
      lastError: null,
    };
    this.database = {
      mode: this.pb ? "pocketbase" : "unavailable",
      status: this.pb ? "connecting" : "error",
      message: this.pb ? POCKETBASE_URL : "PocketBase belum dikonfigurasi",
    };
  }

  // Invalidate topic room map cache (call when rooms change)
  invalidateTopicRoomMap() {
    this._topicRoomMap = null;
  }

  async init() {
    if (!this.pb) throw new Error("PocketBase wajib dikonfigurasi; backend tidak memakai data lokal.");

    await this.loadPocketBaseState();
    await this.loadLandingContent();
    await this.loadElectricityRooms();
    await this.loadLampMappings();
    this.applyRuntimeBroker();
    if (this.config.brokerUrl) this.connectMqtt();
    else this.addLog("config", "MQTT belum dikonfigurasi", "Tambahkan broker_url ke pengaturan PocketBase atau MQTT_BROKER_URL.");
  }

  async loadLandingContent() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const record = await this.findPocketBaseRecord(POCKETBASE_LANDING_COLLECTION, "default");
    this.landing = record?.content ? normalizeLandingContent(record.content) : null;
    return this.landing;
  }

  async updateLandingContent(input) {
    const content = normalizeLandingContent({
      ...input,
      updated_at: new Date().toISOString(),
    });

    this.landing = await this.storeLandingInPocketBase(content);
    this.addLog("landing", "Konten landing diperbarui", this.landing.updated_at);
    return { landing: this.landing };
  }

  async storeLandingInPocketBase(content) {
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
      image: await this.uploadLandingAsset(`team-${index + 1}-${Date.now().toString(36)}`, member.image),
    })));
    return normalizeLandingContent(landing);
  }

  async loadElectricityRooms() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const records = await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).getFullList({
      filter: POCKETBASE_ELECTRICITY_FILTER,
      sort: "kwh_room_name,kwh_denah_name",
    });
    this.electricityRooms = records.map(recordToElectricityRoom);
    this.addLog("database", "PocketBase electricity dimuat", `${records.length} records`);
    return this.electricityRooms;
  }

  async saveElectricityRoom(input) {
    const room = normalizeElectricityRoom(input);
    if (!room.room_name && !room.denah_room_name) throw new Error("nama room wajib diisi");
    if (!room.meter_number) throw new Error("nomor meter wajib diisi");

    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    await this.upsertPocketBaseRecord(POCKETBASE_ROOMS_COLLECTION, room.id, electricityRoomToRecord(room));
    const runtimeRoom = this.config.rooms.find((item) => item.id === room.id);
    if (runtimeRoom) runtimeRoom.meter_id = room.meter_number;
    await this.loadElectricityRooms();
    this.addLog("electricity", "Database electricity disimpan", `${room.room_name} / ${room.denah_room_name}`);
    return this.snapshot();
  }

  async deleteElectricityRoom(id) {
    const room = this.electricityRooms.find((item) => item.id === id);
    if (!room) throw new Error("data electricity tidak ditemukan");
    const existing = await this.findPocketBaseRecord(POCKETBASE_ROOMS_COLLECTION, id);
    if (existing) {
      // Rooms with smarthome config keep their record; only the electricity fields are cleared.
      if (hasSmarthomeConfig(existing)) {
        await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).update(existing.id, ELECTRICITY_CLEARED_RECORD);
        const runtimeRoom = this.config.rooms.find((item) => item.id === id);
        if (runtimeRoom) runtimeRoom.meter_id = "";
      }
      else await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).delete(existing.id);
    }
    await this.loadElectricityRooms();
    this.addLog("electricity", "Database electricity dihapus", `${room.room_name} / ${room.denah_room_name}`);
    return this.snapshot();
  }

  // ========== Lamp Mappings CRUD ==========

  async loadLampMappings() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const records = await this.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).getFullList({ sort: "room_name,lamp_id" });
    const mappings = this.cleanupDuplicateMappings(records.map(this.recordToLampMapping));
    this.lampMappings = mappings;
    this.addLog("database", "PocketBase lamp mappings dimuat", `${mappings.length} records`);
    return this.lampMappings;
  }

  // Remove duplicate mappings - keep only ONE entry per lamp_id per room
  // Normalizes room_id to ensure consistent grouping
  cleanupDuplicateMappings(mappings) {
    // First, normalize all room_ids using the rooms config
    const rooms = this.config.rooms || [];
    const roomMap = new Map();

    // Create a map of normalized room_id for each possible variant
    for (const room of rooms) {
      const normalizedId = (room.room_id || "").toLowerCase();
      const normalizedName = (room.room_name || "").toLowerCase();
      const normalizedSlug = (room.room_slug || "").toLowerCase();

      // Store all variants that map to this room's room_id
      roomMap.set(normalizedId, room.room_id);
      roomMap.set(normalizedName, room.room_id);
      roomMap.set(normalizedSlug, room.room_id);
    }

    // Group by lamp_id only (ignore room_id variants - they're all the same room)
    const groups = new Map();

    for (const m of mappings) {
      // Normalize room identifier
      let roomKey = (m.room_id || m.room_name || "").toLowerCase().trim();
      // Try to find the normalized room_id
      if (roomMap.has(roomKey)) {
        roomKey = roomMap.get(roomKey);
      }

      const lampKey = m.lamp_id?.toString() || "0";
      const key = `${roomKey}_${lampKey}`;

      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key).push(m);
    }

    // For each group, pick the best one
    const cleaned = [];
    for (const [key, entries] of groups) {
      if (entries.length === 1) {
        cleaned.push(entries[0]);
      } else {
        // Sort by received_at (newer first)
        entries.sort((a, b) => (b.received_at || 0) - (a.received_at || 0));
        cleaned.push(entries[0]);
      }
    }

    this.addLog("mqtt-debug", "Cleanup mappings", `${mappings.length} -> ${cleaned.length} (${groups.size} unique lamps)`);
    return cleaned;
  }

  async persistLampMappings() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();

    const existingRecords = await this.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).getFullList();

    const existingByKey = new Map();
    for (const record of existingRecords) {
      const key = `${String(record.room_id || "").toLowerCase()}_${record.lamp_id ?? 0}`;
      if (!existingByKey.has(key)) existingByKey.set(key, []);
      existingByKey.get(key).push(record);
    }

    const currentByKey = new Map(this.lampMappings.map((mapping) => [
      `${String(mapping.room_id || "").toLowerCase()}_${mapping.lamp_id ?? 0}`,
      mapping,
    ]));

    for (const [key, records] of existingByKey) {
      const current = currentByKey.get(key);
      if (current) {
        await this.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).update(
          records[0].id,
          this.lampMappingToRecord(current)
        );
      }
      for (const record of current ? records.slice(1) : records) {
        await this.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).delete(record.id);
      }
    }

    for (const mapping of this.lampMappings) {
      const key = `${String(mapping.room_id || "").toLowerCase()}_${mapping.lamp_id ?? 0}`;
      if (!existingByKey.has(key)) {
        await this.pb.collection(POCKETBASE_LAMP_MAPPINGS_COLLECTION).create(this.lampMappingToRecord(mapping));
      }
    }
  }

  recordToLampMapping(record) {
    // Force regenerate ID based on room_id + lamp_id for consistency
    const roomId = (record.room_id || "").toLowerCase() || (record.room_name || "").toLowerCase();
    const lampId = record.lamp_id?.toString() || "0";
    const generatedId = `${roomId}_${lampId}`;

    return {
      id: generatedId, // Always regenerate ID for consistency
      local_id: record.local_id || generatedId,
      room_id: record.room_id || "",
      room_name: record.room_name || "",
      lamp_id: Number(record.lamp_id ?? 0),
      lamp_name: record.lamp_name || "",
      lamp_alias: record.lamp_alias || "",
      role: record.role || "dimmer",
      node_id: Number(record.node_id ?? 1),
      pin: Number(record.pin ?? 0),
      group_id: Number(record.group_id ?? 0),
      assigned: Boolean(record.assigned ?? false),
    };
  }

  lampMappingToRecord(mapping) {
    return {
      local_id: mapping.id,
      room_id: mapping.room_id || "",  // New field
      room_name: mapping.room_name || "",
      lamp_id: mapping.lamp_id ?? 0,
      lamp_name: mapping.lamp_name || "",
      lamp_alias: mapping.lamp_alias || "",
      role: mapping.role || "dimmer",
      node_id: mapping.node_id ?? 1,
      pin: mapping.pin ?? 0,
      group_id: mapping.group_id ?? 0,
      assigned: mapping.assigned ?? false,
    };
  }

  async saveLampMapping(input) {
    const mapping = {
      id: input.id || `${input.room_id || input.room_name}_${input.lamp_id}`,
      room_id: input.room_id || "",
      room_name: input.room_name || "",
      lamp_id: Number(input.lamp_id ?? 0),
      lamp_name: input.lamp_name || "",
      lamp_alias: input.lamp_alias || "",
      role: input.role || "dimmer",
      node_id: Number(input.node_id ?? 1),
      pin: Number(input.pin ?? 0),
      group_id: Number(input.group_id ?? 0),
      assigned: Boolean(input.assigned ?? true),
      received_at: Date.now(), // Add timestamp for tracking
    };

    // Remove any existing entries for the same lamp in the same room
    this.lampMappings = this.lampMappings.filter(m =>
      !(m.room_id === mapping.room_id && m.lamp_id === mapping.lamp_id)
    );

    // Add the new mapping
    this.lampMappings.push(mapping);

    await this.persistLampMappings();
    this.addLog("lamp-mapping", "Lamp mapping disimpan", `${mapping.room_name}[${mapping.room_id}] / ${mapping.lamp_name} -> ${mapping.role}:${mapping.node_id}:${mapping.pin}`);
    return this.snapshot();
  }

  async deleteLampMapping(id) {
    const mapping = this.lampMappings.find((item) => item.id === id);
    if (!mapping) throw new Error("lamp mapping tidak ditemukan");

    this.lampMappings = this.lampMappings.filter((item) => item.id !== id);
    await this.persistLampMappings();
    this.addLog("lamp-mapping", "Lamp mapping dihapus", `${mapping.room_name} / ${mapping.lamp_name}`);
    return this.snapshot();
  }

  // Delete all mappings for a specific room and lamp combination
  async deleteMappingByLampAndRoom(roomId, lampId) {
    const before = this.lampMappings.length;
    this.lampMappings = this.lampMappings.filter(m =>
      !(m.room_id === roomId && m.lamp_id === lampId)
    );
    const deleted = before - this.lampMappings.length;
    if (deleted > 0) {
      this.addLog("lamp-mapping", "Deleted old mappings", `${deleted} entries for lamp ${lampId} in room ${roomId}`);
    }
    return deleted;
  }

  // ========== End Lamp Mappings CRUD ==========

  applyRuntimeBroker() {
    this.config.brokerUrl = runtimeBrokerUrl(this.config.brokerUrl);
    this.config.rooms = (this.config.rooms || []).map((room) => ({
      ...room,
      broker_url: runtimeBrokerUrl(room.broker_url),
    }));
  }

  async ensurePocketBaseAuth() {
    if (!this.pb) return false;
    return this.authenticatePocketBase();
  }

  async ensurePocketBaseCollection(collectionName, fields, rules = {}) {
    let collection;
    try {
      collection = await this.pb.collections.getOne(collectionName);
    } catch (error) {
      if (error?.status !== 404) throw error;
      const created = await this.pb.collections.create(pocketBaseCollectionBody(collectionName, fields, rules));
      this.addLog("database", "PocketBase collection dibuat", collectionName);
      return created;
    }
    const currentFields = collection.fields || collection.schema || [];
    const currentNames = new Set(currentFields.map((field) => field.name));
    const desiredFields = fields.map((field) => pocketBaseField(field));
    const missingFields = desiredFields.filter((field) => !currentNames.has(field.name));
    const updatedFields = currentFields.map((currentField) => {
      const desiredField = desiredFields.find((field) => field.name === currentField.name);
      if (!desiredField || !pocketBaseFieldNeedsUpdate(currentField, desiredField)) return currentField;
      return { ...currentField, ...desiredField };
    });
    const rulePatch = Object.fromEntries(
      ["listRule", "viewRule", "createRule", "updateRule", "deleteRule"]
        .filter((key) => Object.prototype.hasOwnProperty.call(rules, key) && collection[key] !== rules[key])
        .map((key) => [key, rules[key]])
    );
    const patch = {
      ...rulePatch,
      ...(missingFields.length || JSON.stringify(updatedFields) !== JSON.stringify(currentFields)
        ? { fields: [...updatedFields, ...missingFields] }
        : {}),
    };
    if (Object.keys(patch).length) {
      const updated = await this.pb.collections.update(collection.id, patch);
      if (missingFields.length) {
        this.addLog("database", "PocketBase collection field ditambahkan", `${collectionName}: ${missingFields.map((field) => field.name).join(", ")}`);
      }
      return updated;
    }
    return collection;
  }

  async ensurePocketBaseCollections() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi");
    await Promise.all([
      this.ensurePocketBaseCollection(POCKETBASE_ROOMS_COLLECTION, ROOM_COLLECTION_FIELDS),
      this.ensurePocketBaseCollection(POCKETBASE_GATEWAYS_COLLECTION, GATEWAY_COLLECTION_FIELDS),
      this.ensurePocketBaseCollection(POCKETBASE_FIRMWARES_COLLECTION, FIRMWARE_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_LANDING_COLLECTION, LANDING_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_LANDING_ASSETS_COLLECTION, LANDING_ASSET_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_LAMP_MAPPINGS_COLLECTION, LAMP_MAPPINGS_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_LAMP_CATALOG_COLLECTION, LAMP_CATALOG_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_SETTINGS_COLLECTION, SETTINGS_COLLECTION_FIELDS),
      this.ensurePocketBaseCollection(POCKETBASE_TUS_COLLECTION, TUS_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
      this.ensurePocketBaseCollection(POCKETBASE_KWH_REPORTS_COLLECTION, KWH_REPORT_COLLECTION_FIELDS, { listRule: "", viewRule: "" }),
    ]);
  }

  pocketBaseFileUrl(collectionName, record, fileName, options = {}) {
    // Firmware ESP32 butuh HTTP biasa (ESP32 tidak selalu mendukung TLS),
    // sedangkan aset landing page dimuat browser sehingga harus ikut skema
    // website (https) agar tidak kena mixed content.
    const pbUrl = POCKETBASE_PUBLIC_URL || POCKETBASE_URL || "";
    const baseUrl = options.forceHttp ? pbUrl.replace(/^https:/, "http:") : pbUrl;
    return `${baseUrl}/api/files/${collectionName}/${record.id}/${encodeURIComponent(fileName)}`;
  }

  firmwareFileUrl(record, fileName) {
    return this.pocketBaseFileUrl(POCKETBASE_FIRMWARES_COLLECTION, record, fileName, { forceHttp: true });
  }

  async uploadFirmware(input = {}) {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi");
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();

    const role = String(input.role || "").trim();
    const version = String(input.version || "").trim();
    const fileName = String(input.file_name || "").trim();
    const rawBase64 = String(input.file_base64 || "").replace(/^data:.*?;base64,/, "");
    // Support both "nextion" (legacy) and "nextion_gateway"/"nextion_pure" (new slots)
    const allowedRoles = ["gateway", "lcd", "nextion", "nextion_gateway", "nextion_pure"];
    if (!allowedRoles.includes(role)) throw new Error("role firmware tidak valid: " + role);
    const isNextion = role === "nextion" || role.startsWith("nextion_");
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

  async listFirmwares() {
    if (!this.pb) throw new Error("PocketBase belum dikonfigurasi");
    await this.ensurePocketBaseAuth();
    const records = await this.pb.collection(POCKETBASE_FIRMWARES_COLLECTION).getFullList({ sort: "-created" });
    return records.map((record) => ({
      id: record.id,
      role: record.role,
      version: record.version,
      file_name: Array.isArray(record.file) ? record.file[0] : record.file,
      url: this.firmwareFileUrl(record, Array.isArray(record.file) ? record.file[0] : record.file),
      created: record.created,
    }));
  }

  async loadTusDatabase() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const record = await this.findPocketBaseRecord(POCKETBASE_TUS_COLLECTION, "workbooks");
    return {
      workbooks: Array.isArray(record?.workbooks) ? record.workbooks : [],
      updated_at: record?.updated_at || "",
    };
  }

  async saveTusDatabase(input = {}) {
    if (!Array.isArray(input.workbooks)) throw new Error("format database TUS tidak valid");
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const payload = {
      local_id: "workbooks",
      workbooks: input.workbooks,
      updated_at: new Date().toISOString(),
    };
    await this.upsertPocketBaseRecord(POCKETBASE_TUS_COLLECTION, "workbooks", payload);
    return { workbooks: payload.workbooks, updated_at: payload.updated_at };
  }

  async saveKwhReport(input = {}) {
    const date = String(input.date || "").trim();
    const rawBase64 = String(input.file_base64 || "").replace(/^data:.*?;base64,/, "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("tanggal report KWH tidak valid");
    if (!rawBase64) throw new Error("file report KWH kosong");

    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const fileName = `pendataan-kwh-${date}.xlsx`;
    const form = new FormData();
    form.append("local_id", date);
    form.append("date", date);
    form.append("file", new Blob([Buffer.from(rawBase64, "base64")], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }), fileName);
    const existing = await this.findPocketBaseRecord(POCKETBASE_KWH_REPORTS_COLLECTION, date);
    const record = existing
      ? await this.pb.collection(POCKETBASE_KWH_REPORTS_COLLECTION).update(existing.id, form)
      : await this.pb.collection(POCKETBASE_KWH_REPORTS_COLLECTION).create(form);
    const storedFile = Array.isArray(record.file) ? record.file[0] : record.file;
    return { ok: true, file: storedFile || fileName, saved_at: record.updated || record.created || new Date().toISOString() };
  }

  async loadPocketBaseState() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const [roomRecords, gatewayRecords, settingsRecord, catalogRecords] = await Promise.all([
      this.pb.collection(POCKETBASE_ROOMS_COLLECTION).getFullList({ sort: "site_id,floor_id,room_id" }),
      this.pb.collection(POCKETBASE_GATEWAYS_COLLECTION).getFullList({ sort: "-last_seen_at" }),
      this.findPocketBaseRecord(POCKETBASE_SETTINGS_COLLECTION, "runtime"),
      this.pb.collection(POCKETBASE_LAMP_CATALOG_COLLECTION).getFullList(),
    ]);
    this.roomLampCatalog = Object.fromEntries(catalogRecords.map((record) => [
      record.local_id,
      {
        profile: record.profile || "",
        groups: Array.isArray(record.groups) ? record.groups : [],
        lamps: Array.isArray(record.lamps) ? record.lamps : [],
        received_at: record.updated_at ? new Date(record.updated_at).getTime() : 0,
      },
    ]));
    this.config.rooms = roomRecords.filter(hasSmarthomeConfig).map(recordToRoom);
    this.config.gateways = mergeGatewayList(gatewayRecords.map(recordToGateway))
      .map((gateway) => this.normalizeGateway(gateway));
    const settings = settingsRecord?.value || {};
    this.config.topicRoot = settings.topicRoot || DEFAULT_TOPIC_ROOT;
    const requestedRoomId = settings.selectedRoomId || "";
    this.config.selectedRoomId = this.config.rooms.some((room) => room.id === requestedRoomId)
      ? requestedRoomId
      : (this.config.rooms[0]?.id || "");
    this.config.brokerUrl = runtimeBrokerUrl(this.activeRoom()?.broker_url || "");
    this.invalidateTopicRoomMap();

    const activeRoom = this.activeRoom();
    if (activeRoom) this.applyRoomLampProfile(activeRoom);
    else {
      this.lamps = [];
      this.lampGroups = [];
      this.lampProfile = "";
    }

    this.database.status = "synced";
    this.database.message = `PocketBase ${POCKETBASE_URL}`;
    this.addLog("database", "PocketBase state dimuat", `rooms=${roomRecords.length}, gateways=${gatewayRecords.length}`);
  }

  async findPocketBaseRecord(collectionName, localId) {
    try {
      return await this.pb.collection(collectionName).getFirstListItem(`local_id="${pbString(localId)}"`, { requestKey: null });
    } catch (error) {
      if (error?.status === 404 || error?.response?.code === 404) return null;
      throw error;
    }
  }

  async upsertPocketBaseRecord(collectionName, localId, data) {
    const existing = await this.findPocketBaseRecord(collectionName, localId);
    if (existing) return this.pb.collection(collectionName).update(existing.id, data);
    return this.pb.collection(collectionName).create(data);
  }

  async deletePocketBaseRecord(collectionName, localId) {
    const existing = await this.findPocketBaseRecord(collectionName, localId);
    if (existing) await this.pb.collection(collectionName).delete(existing.id);
  }

  async persistRoomLampCatalog(room, catalog) {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    const updatedAt = new Date().toISOString();
    await this.upsertPocketBaseRecord(POCKETBASE_LAMP_CATALOG_COLLECTION, room.id, {
      local_id: room.id,
      room_id: room.room_id || "",
      profile: catalog.profile || "",
      groups: catalog.groups || [],
      lamps: catalog.lamps || [],
      updated_at: updatedAt,
    });
  }

  async syncPocketBaseState() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    await Promise.all([
      ...this.config.rooms.map((room) => this.upsertPocketBaseRecord(POCKETBASE_ROOMS_COLLECTION, room.id, roomToRecord(room))),
      ...mergeGatewayList(this.config.gateways || []).map((gateway) =>
        this.upsertPocketBaseRecord(POCKETBASE_GATEWAYS_COLLECTION, gateway.id || gateway.mac, gatewayToRecord(this.normalizeGateway(gateway)))
      ),
      this.upsertPocketBaseRecord(POCKETBASE_SETTINGS_COLLECTION, "runtime", {
        local_id: "runtime",
        value: {
          topicRoot: this.config.topicRoot,
          selectedRoomId: this.config.selectedRoomId,
        },
      }),
    ]);
    this.database.status = "synced";
    this.database.message = `PocketBase ${POCKETBASE_URL}`;
  }

  normalizeRoom(room) {
    const roomName = room.room_name || room.name || "";
    const rawRoomId = room.room_id || "";
    const cleanedRoomId = rawRoomId ? roomSlug(rawRoomId) : "";
    const slug = cleanedRoomId || roomSlug(roomName);
    const unitType = room.unit_type || unitTypeForRoom(room);
    const next = {
      ...room,
      id: room.id || slug,
      room_id: cleanedRoomId || slug,  // Clean room_id (strip "room-" prefix)
      room_slug: slug,
      site_id: room.site_id || "",
      floor_id: room.floor_id || "",
      room_name: roomName,
      broker_url: normalizeBrokerUrl(room.broker_url || this.config?.brokerUrl || ""),
      unit_type: unitType,
      lamp_count: Number(room.lamp_count ?? 0),
      group_count: Number(room.group_count ?? 0),
    };
    // Recalculate base_topic if it has old format (digitels, engineeringtus, TUS, home, etc.)
    const oldPrefixes = ["digitels/", "engineeringtus/", "TUS/", "home/"];
    const needsRecalc = !room.base_topic || oldPrefixes.some(p => room.base_topic.startsWith(p));
    next.base_topic = needsRecalc ? roomBaseTopic(next) : room.base_topic;
    next.gateway_topic = `${next.base_topic}/cmd/gateway`;
    return next;
  }

  activeRoom() {
    return this.config.rooms.find((room) => room.id === this.config.selectedRoomId) || this.config.rooms[0] || null;
  }

  roomFromTopic(topicName = "") {
    // FIRST: Check if selected room's base_topic matches
    const selectedRoom = this.activeRoom();
    if (selectedRoom && selectedRoom.base_topic) {
      // Check if topic starts with selected room's base_topic
      if (topicName === selectedRoom.base_topic || topicName.startsWith(`${selectedRoom.base_topic}/`)) {
        return selectedRoom;
      }
      // Also check with room_id (e.g., "3308")
      const topicParts = topicName.split('/');
      if (topicParts.length >= 2 && topicParts[1]?.toLowerCase() === selectedRoom.room_id?.toLowerCase()) {
        return selectedRoom;
      }
    }

    // Build lookup map: room_id and room_slug (normalized) -> room
    if (!this._topicRoomMap) {
      this._topicRoomMap = new Map();
      for (const room of this.config.rooms) {
        // Map by room_id (short format like "1205", "3308")
        if (room.room_id) {
          this._topicRoomMap.set(room.room_id.toLowerCase(), room);
        }
        // Map by room_slug (from room_name, like "b105", "c308")
        if (room.room_slug) {
          this._topicRoomMap.set(room.room_slug.toLowerCase(), room);
        }
      }
    }

    // Extract the room identifier from the topic
    // Topic format: wrart/<room_id>/...
    const topicParts = topicName.split('/');
    if (topicParts.length >= 2) {
      const roomIdentifier = topicParts[1]?.toLowerCase();
      const room = this._topicRoomMap.get(roomIdentifier);
      if (room) return room;
    }

    // Fallback: original exact match logic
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

    // Always use room.base_topic (built from room_id/room_short like "1205", "3308")
    // This ensures consistency with gateway's mqtt_base_topic()
    // Previously used _roomTopicMap which could be set from heartbeat and cause mismatch
    return `${room.base_topic}/${pathValue}`.replaceAll("//", "/");
  }

  // Extract the room identifier from a topic string
  extractTopicIdentifier(topicName = "") {
    const topicParts = topicName.split('/');
    return topicParts[1] || "";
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

    // Cleanup old command ACKs periodically
    this.cleanupStaleData();
  }

  // HTTP OTA status update from ESP32 (no auth required)
  updateOtaStatus(data) {
    this.mqttStats.lastOtaMessageAt = Date.now();
    const roomId = data.room_id || this.config.selectedRoomId || 'unknown';

    // Update progress tracking if provided
    const currentStatus = this.lastOtaStatus || {};
    const newProgress = data.progress !== undefined ? Number(data.progress) : currentStatus.progress;
    const newTotalBytes = data.total_bytes !== undefined ? Number(data.total_bytes) : currentStatus.total_bytes;

    this.lastOtaStatus = {
      role: data.role || 'unknown',
      node: data.node || 0,
      status: data.status || 'unknown',
      message: data.message || '',
      progress: newProgress,
      total_bytes: newTotalBytes,
      topic: `http-post/${roomId}/state/ota`,
      topicRoomId: roomId,
      room_name: data.room_name || roomId,
      received_at: Date.now(),
      source: 'http',
    };

    this.addLog("ota-status", `OTA [HTTP:${roomId}] <- ${data.status}`, `${data.message || ''} | progress=${newProgress}% | role=${data.role || 'unknown'}`);
    return { ok: true };
  }

  // Get current OTA status
  getOtaStatus() {
    // Check if status is stale (older than 5 minutes)
    const now = Date.now();
    const isStale = this.lastOtaStatus?.received_at && (now - this.lastOtaStatus.received_at) > 300000;
    const isNextionStale = this.nextionOtaStatus?.received_at && (now - this.nextionOtaStatus.received_at) > 300000;

    return {
      status: this.lastOtaStatus,
      nextionOtaStatus: this.nextionOtaStatus,
      isStale,
      isNextionStale,
      lastUpdated: this.lastOtaStatus?.received_at ? new Date(this.lastOtaStatus.received_at).toISOString() : null,
    };
  }

  cleanupStaleData() {
    const now = Date.now();

    // Cleanup old command ACKs (older than 30 seconds)
    const staleThreshold = COMMAND_ACK_TTL_MS;
    for (const cmdId of Object.keys(this.commandAcks)) {
      const ack = this.commandAcks[cmdId];
      if (ack?.at && now - ack.at > staleThreshold) {
        delete this.commandAcks[cmdId];
      }
    }

    // Cleanup stale room presence (older than 2x TTL)
    const presenceThreshold = GATEWAY_ONLINE_TTL_MS * 2;
    for (const roomId of Object.keys(this.roomPresence)) {
      const presence = this.roomPresence[roomId];
      if (presence?.received_at && now - presence.received_at > presenceThreshold) {
        delete this.roomPresence[roomId];
      }
    }

    // Limit room lamp states cache (keep max 20 rooms)
    const roomIds = Object.keys(this.roomLampStates);
    if (roomIds.length > 20) {
      // Remove oldest entries (first in object iteration order)
      const toRemove = roomIds.slice(0, roomIds.length - 20);
      for (const roomId of toRemove) {
        delete this.roomLampStates[roomId];
      }
    }
  }

  async persistConfig() {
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
      lampGroups: this.lampGroups,
      lampProfile: this.lampProfile,
      rf: this.rf,
      logs: this.logs.slice(0, 80),
      commandAcks: this.commandAcks,
      lastHeartbeat: this.lastHeartbeat,
      lastOtaStatus: this.lastOtaStatus,
      nextionOtaStatus: this.nextionOtaStatus,
      lastGatewayStatus: this.lastGatewayStatus,
      lastMappingResponse: this.lastMappingResponse,
      roomPresence: this.roomPresence,
      roomLampStates: this.roomLampStates,
      landing: this.landing,
      electricityRooms: this.electricityRooms,
      // Filter lampMappings for the selected room only
      lampMappings: this.getMappingsForCurrentRoom(),
      // Keep all mappings in a separate field for the database view
      allLampMappings: this.lampMappings,
      database: this.database,
      // MQTT statistics for debugging connection issues
      mqttStats: {
        ...this.mqttStats,
        connected: this.client?.connected || false,
        lastMessageAge: this.mqttStats.lastMessageAt ? Date.now() - this.mqttStats.lastMessageAt : null,
        lastOtaMessageAge: this.mqttStats.lastOtaMessageAt ? Date.now() - this.mqttStats.lastOtaMessageAt : null,
      },
    };
  }

  // Get lamp mappings for the currently selected room
  // Returns only one entry per lamp_id (no duplicates)
  // Uses room normalization to handle variants like "b105" vs "1205"
  getMappingsForCurrentRoom() {
    const selectedRoom = this.activeRoom();
    if (!selectedRoom) return this.lampMappings;

    const roomId = (selectedRoom.room_id || "").toLowerCase();
    const roomName = (selectedRoom.room_name || "").toLowerCase();
    const roomSlug = (selectedRoom.room_slug || "").toLowerCase();

    // Normalize room_id for matching (map variants to canonical room_id)
    const rooms = this.config.rooms || [];
    const normalizedRoomId = roomId; // Use the selected room's room_id as canonical

    // Filter by room - normalize mapping's room_id to match
    const roomMappings = this.lampMappings.filter(m => {
      const mRoomId = (m.room_id || "").toLowerCase();
      const mRoomName = (m.room_name || "").toLowerCase();

      // Match if room_id, room_name, or room_slug matches selected room
      return mRoomId === roomId || mRoomId === roomName || mRoomId === roomSlug ||
             mRoomName === roomName;
    });

    // Deduplicate: keep only one per lamp_id (prefer by received_at)
    const seen = new Map();
    for (const m of roomMappings) {
      const key = m.lamp_id;
      if (!seen.has(key)) {
        seen.set(key, m);
      } else {
        // Replace if current is newer
        const existing = seen.get(key);
        if ((m.received_at || 0) > (existing.received_at || 0)) {
          seen.set(key, m);
        }
      }
    }

    return Array.from(seen.values()).sort((a, b) => (a.lamp_id || 0) - (b.lamp_id || 0));
  }

  async updateConfig(input) {
    const current = this.activeRoom();
    if (!current) throw new Error("belum ada room di database");
    const roomName = input.room_name || current.room_name;
    const slug = roomSlug(roomName);
    // Tipe unit bisa diubah manual dari UI; fallback ke data inventaris.
    const unitType = String(input.unit_type ?? current.unit_type ?? unitTypeForRoom(current) ?? "").trim();
    const nextRoom = this.normalizeRoom({
      ...current,
      site_id: input.site_id ?? current.site_id,
      floor_id: input.floor_id ?? current.floor_id,
      room_id: input.room_id || current.room_id || slug,
      room_name: roomName,
      room_slug: slug,
      aes_key: input.aes_key ?? current.aes_key,
      broker_url: normalizeBrokerUrl(input.broker_url || current.broker_url || DEFAULT_BROKER_URL),
      unit_type: unitType,
      lamp_count: Number(input.lamp_count ?? current.lamp_count ?? 0),
      group_count: Number(input.group_count ?? current.group_count ?? 0),
    });
    this.config.brokerUrl = normalizeBrokerUrl(nextRoom.broker_url);
    this.config.rooms = this.config.rooms.map((room) => (room.id === nextRoom.id ? nextRoom : room));
    const activeProfileChanged =
      nextRoom.id === this.config.selectedRoomId &&
      lampProfileForRoom(current) !== lampProfileForRoom(nextRoom);
    // Katalog aktif ikut berubah bila tipe unit room diubah
    if (nextRoom.id === this.config.selectedRoomId) this.applyRoomLampProfile(nextRoom);
    await this.persistConfig();
    if (activeProfileChanged) this.requestActiveRoomLampCatalog(nextRoom);
    this.addLog("room", "Room settings updated", nextRoom.base_topic);
    return this.snapshot();
  }

  async createRoom(input) {
    const roomName = input.room_name || input.room_id;
    if (!roomName) {
      throw new Error("nama room wajib diisi");
    }

    const slug = roomSlug(roomName);
    const room = this.config.rooms.find(r => r.room_id === slug || r.room_name === roomName);

    if (!room) {
      throw new Error("room tidak ditemukan di database. Room dikelola dari database file.");
    }

    const { randomBytes } = await import("node:crypto");
    const newAesKey = randomBytes(8).toString("hex").toUpperCase();
    const updatedRoom = { ...room, aes_key: newAesKey };
    this.config.rooms = this.config.rooms.map((item) => item.id === room.id ? updatedRoom : item);
    await this.persistConfig();
    this.addLog("room", "AES key regenerated", `${room.room_name}: ${newAesKey}`);
    return this.snapshot();
  }

  async selectRoom(roomId) {
    const room = this.config.rooms.find((item) => item.id === roomId || item.room_id === roomId);
    if (!room) throw new Error("room tidak ditemukan");
    this.config.selectedRoomId = room.id;

    // Reload lamp mappings from PocketBase to ensure fresh data for this room
    await this.loadLampMappings();

    // Katalog lampu mengikuti tipe unit room (katalog gateway > default 1BR/2BR)
    this.applyRoomLampProfile(room);

    // Load stored lamp states for this room if available
    const storedLampStates = this.roomLampStates[room.id];
    if (storedLampStates) {
      this.lamps = this.lamps.map((lamp) => {
        const stored = storedLampStates[lamp.id];
        if (stored) {
          return {
            ...lamp,
            value: stored.value ?? lamp.value,
            name: stored.name ?? lamp.name,
            alias: stored.alias ?? lamp.alias,
          };
        }
        // Also check for group state
        const groupState = storedLampStates[`group_${lamp.group}`];
        if (groupState) {
          return { ...lamp, value: groupState.value };
        }
        return lamp;
      });
    }

    await this.persistConfig();
    this.addLog("room", "Room target mapping/publish diganti", room.base_topic);
    this.requestActiveRoomLampCatalog(room);
    return this.snapshot();
  }

  async deleteRoom(roomId) {
    const room = this.config.rooms.find((item) => item.id === roomId || item.room_id === roomId);
    if (!room) throw new Error("room tidak ditemukan");
    if (this.config.rooms.length <= 1) throw new Error("minimal harus ada satu room");

    this.config.rooms = this.config.rooms.filter((item) => item.id !== room.id);
    delete this.roomLampCatalog[room.id];
    delete this.roomLampStates[room.id];
    if (this.config.selectedRoomId === room.id) {
      this.config.selectedRoomId = this.config.rooms[0]?.id || "";
    }
    this.config.gateways = (this.config.gateways || []).map((gateway) =>
      gateway.assigned_room_id === room.id
        ? { ...gateway, assigned_room_id: "", assigned_base_topic: "", status: gateway.online ? "unassigned" : "offline" }
        : gateway,
    );
    await this.persistConfig();
    await this.deletePocketBaseRecord(POCKETBASE_ROOMS_COLLECTION, room.id);
    await this.deletePocketBaseRecord(POCKETBASE_LAMP_CATALOG_COLLECTION, room.id);
    this.addLog("room", "Room dihapus", room.base_topic);
    return this.snapshot();
  }

  // ========== Room database CRUD ==========

  async dbReadRooms() {
    const records = await this.readPocketBaseRoomRecords();
    return records.map(recordToDatabaseRoom);
  }

  async readPocketBaseRoomRecords() {
    await this.ensurePocketBaseAuth();
    await this.ensurePocketBaseCollections();
    return this.pb.collection(POCKETBASE_ROOMS_COLLECTION).getFullList({ sort: "room_name" });
  }

  async applyPocketBaseRoomsToRuntime(records) {
    const previousProfile = lampProfileForRoom(this.activeRoom() || {});
    this.config.rooms = records.filter(hasSmarthomeConfig).map(recordToRoom);
    this.invalidateTopicRoomMap();

    const selectedRoom = this.config.rooms.find((room) => room.id === this.config.selectedRoomId);
    if (!selectedRoom && this.config.rooms.length > 0) {
      this.config.selectedRoomId = this.config.rooms[0].id;
    }
    const activeRoom = this.activeRoom();
    if (activeRoom) {
      this.applyRoomLampProfile(activeRoom);
      if (
        activeRoom.id === this.config.selectedRoomId &&
        previousProfile !== lampProfileForRoom(activeRoom)
      ) {
        this.requestActiveRoomLampCatalog(activeRoom);
      }
    }
    else {
      this.lamps = [];
      this.lampGroups = [];
      this.lampProfile = "";
    }
  }

  async dbCreateRoom(input) {
    const { room_name, room_short, meter_id, unit_type, smarthome_status } = input;

    if (!room_name) throw new Error("room_name wajib diisi");

    // Check for duplicate room_name
    const records = this.pb ? await this.readPocketBaseRoomRecords() : null;
    const rooms = records ? records.map(recordToDatabaseRoom) : await this.dbReadRooms();
    if (rooms.some(r => r.room_name.toLowerCase() === room_name.toLowerCase())) {
      throw new Error(`Room "${room_name}" sudah ada di database`);
    }

    // Generate AES key (32 char hex = 16 bytes = 128-bit AES)
    const { randomBytes } = await import('crypto');
    const aes_key = randomBytes(16).toString('hex').toUpperCase();

    const newRoom = {
      room_name: room_name.trim(),
      room_short: room_short?.trim() || "",
      meter_id: meter_id?.trim() || "",
      unit_type: String(unit_type || "").trim().toUpperCase(),
      aes_key: aes_key,
      smarthome_status: smarthome_status !== undefined ? validSmarthomeStatus(smarthome_status) : undefined,
    };

    if (this.pb) {
      await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).create(databaseRoomToPocketBaseRecord(newRoom));
      await this.applyPocketBaseRoomsToRuntime(await this.readPocketBaseRoomRecords());
    }

    this.addLog("db-room", "Room dibuat", `${newRoom.room_name}`);
    return this.snapshot();
  }

  async dbUpdateRoom(roomName, input) {
    const { room_name, room_short, meter_id, aes_key, unit_type, smarthome_status } = input;

    if (!roomName) throw new Error("room_name wajib diisi");

    const records = this.pb ? await this.readPocketBaseRoomRecords() : null;
    const rooms = records ? records.map(recordToDatabaseRoom) : await this.dbReadRooms();
    const index = rooms.findIndex(r => r.room_name.toLowerCase() === roomName.toLowerCase());

    if (index === -1) throw new Error(`Room "${roomName}" tidak ditemukan`);

    // Check if new room_name conflicts with existing (different room)
    if (room_name && room_name.toLowerCase() !== roomName.toLowerCase()) {
      if (rooms.some(r => r.room_name.toLowerCase() === room_name.toLowerCase())) {
        throw new Error(`Room "${room_name}" sudah ada di database`);
      }
    }

    const updatedRoom = {
      room_name: room_name?.trim() || rooms[index].room_name,
      room_short: room_short !== undefined ? room_short?.trim() || "" : rooms[index].room_short,
      meter_id: meter_id !== undefined ? meter_id?.trim() || "" : rooms[index].meter_id,
      aes_key: aes_key !== undefined ? validAesKey(aes_key, rooms[index].aes_key) : rooms[index].aes_key,
      smarthome_status: smarthome_status !== undefined ? validSmarthomeStatus(smarthome_status) : undefined,
      unit_type: unit_type !== undefined ? String(unit_type || "").trim().toUpperCase() : rooms[index].unit_type,
    };

    if (this.pb) {
      const existing = records.find((record) =>
        String(record.room_name || "").toLowerCase() === rooms[index].room_name.toLowerCase()
      );
      await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).update(
        existing.id,
        databaseRoomToPocketBaseRecord(updatedRoom, existing)
      );
      await this.applyPocketBaseRoomsToRuntime(await this.readPocketBaseRoomRecords());
    }

    this.addLog("db-room", "Room diupdate", `${updatedRoom.room_name}`);
    return this.snapshot();
  }

  async dbDeleteRoom(roomName) {
    if (!roomName) throw new Error("room_name wajib diisi");

    const records = this.pb ? await this.readPocketBaseRoomRecords() : null;
    const rooms = records ? records.map(recordToDatabaseRoom) : await this.dbReadRooms();
    const index = rooms.findIndex(r => r.room_name.toLowerCase() === roomName.toLowerCase());

    if (index === -1) throw new Error(`Room "${roomName}" tidak ditemukan`);

    if (rooms.length <= 1) throw new Error("minimal harus ada satu room di database");

    const deletedRoom = rooms[index];
    if (this.pb) {
      const record = records.find((item) =>
        String(item.room_name || "").toLowerCase() === rooms[index].room_name.toLowerCase()
      );
      await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).delete(record.id);
      await this.deletePocketBaseRecord(POCKETBASE_LAMP_CATALOG_COLLECTION, record.local_id || record.id);
      await this.applyPocketBaseRoomsToRuntime(await this.readPocketBaseRoomRecords());
    }

    this.addLog("db-room", "Room dihapus dari database", `${deletedRoom.room_name}`);
    return this.snapshot();
  }

  async dbRegenerateAesKey(roomName) {
    if (!roomName) throw new Error("room_name wajib diisi");

    const records = this.pb ? await this.readPocketBaseRoomRecords() : null;
    const rooms = records ? records.map(recordToDatabaseRoom) : await this.dbReadRooms();
    const index = rooms.findIndex(r => r.room_name.toLowerCase() === roomName.toLowerCase());

    if (index === -1) throw new Error(`Room "${roomName}" tidak ditemukan`);

    const { randomBytes } = await import('crypto');
    const aes_key = randomBytes(16).toString('hex').toUpperCase();

    rooms[index].aes_key = aes_key;
    if (this.pb) {
      const existing = records.find((record) =>
        String(record.room_name || "").toLowerCase() === rooms[index].room_name.toLowerCase()
      );
      await this.pb.collection(POCKETBASE_ROOMS_COLLECTION).update(
        existing.id,
        databaseRoomToPocketBaseRecord(rooms[index], existing)
      );
      await this.applyPocketBaseRoomsToRuntime(await this.readPocketBaseRoomRecords());
    }

    this.addLog("db-room", "AES key di-generate ulang", `${rooms[index].room_name}: ${aes_key}`);
    return { aes_key, ...this.snapshot() };
  }

  // ========== End CRUD Methods ==========

  connectMqtt() {
    const brokerUrl = this.config.brokerUrl || this.activeRoom()?.broker_url || "";
    if (!brokerUrl) {
      this.connection = "error";
      this.mqttStats.lastError = "MQTT broker belum dikonfigurasi di PocketBase atau environment.";
      this.addLog("mqtt-error", "MQTT tidak dikonfigurasi", this.mqttStats.lastError);
      return this.snapshot();
    }

    // Reconnect if client doesn't exist or is disconnected
    const needsConnection = !this.client || !this.client.connected;
    if (!needsConnection) {
      return this.snapshot();
    }

    this.connection = "connecting";
    // Clean up old disconnected client
    if (this.client) {
      try {
        this.client.end(true);
      } catch (e) {
        // Ignore cleanup errors
      }
      this.client = null;
    }

    this.client = mqtt.connect(brokerUrl, {
      clientId: `engineeringTus-backend-${Math.random().toString(16).slice(2)}`,
      reconnectPeriod: 2000,
      connectTimeout: 10000,
      keepalive: 30,
      clean: true,
    });

    this.client.on("connect", () => {
      this.connection = "online";
      // Re-subscribe to ensure we're listening after reconnect
      this.client.subscribe(`${DEFAULT_TOPIC_ROOT}/#`, { qos: 1 }, (err) => {
        if (err) {
          this.addLog("mqtt", "Subscribe error", err.message);
        } else {
          this.addLog("mqtt", "Connected and subscribed", `${DEFAULT_TOPIC_ROOT}/#`);
          this.requestActiveRoomLampCatalog();
        }
      });
    });

    this.client.on("message", (topicName, message) => {
      // Track MQTT statistics
      this.mqttStats.messagesReceived++;
      this.mqttStats.lastMessageAt = Date.now();

      // Log all incoming MQTT messages for debugging
      this.addLog("mqtt-receive", topicName, message.toString().substring(0, 200));
      this.handleMqttMessage(topicName, message.toString());
    });
    this.client.on("error", (error) => {
      this.connection = "error";
      this.mqttStats.lastError = error.message;
      this.addLog("mqtt-error", "MQTT error", error.message);
      console.error("[mqtt-error]", error);
    });
    this.client.on("close", () => {
      this.addLog("mqtt", "MQTT connection closed", "Will reconnect automatically");
      if (this.connection !== "error") this.connection = "offline";
    });
    this.client.on("reconnect", () => {
      this.connection = "reconnecting";
      this.addLog("mqtt", "MQTT reconnecting...", "");
    });
    this.client.on("offline", () => {
      this.addLog("mqtt", "MQTT offline", "");
    });

    return this.snapshot();
  }

  handleMqttMessage(topicName, payload) {
    this.addLog("subscribe", topicName, payload);

    // ALWAYS check if this is an OTA status topic first (for any room)
    // Extract room identifier from topic directly (format: wrart/<room_id>/...)
    const topicParts = topicName.split('/');
    const topicRoomId = topicParts.length >= 2 ? topicParts[1] : null;

    // Find room by topic room_id OR use selected room as fallback
    let topicRoom = null;
    if (topicRoomId) {
      topicRoom = this.config.rooms.find(r =>
        r.room_id?.toLowerCase() === topicRoomId.toLowerCase() ||
        r.room_slug?.toLowerCase() === topicRoomId.toLowerCase()
      );
    }

    // Fallback to selected room if no match
    if (!topicRoom) {
      topicRoom = this.activeRoom();
    }

    const lampMatch = topicName.match(/state\/lamp\/(\d+)/);
    const groupMatch = topicName.match(/state\/group\/(\d+)/);
    const mapMatch = topicName.match(/state\/map\/lamp\/(\d+)/);
    const mapAllMatch = topicName.match(/state\/map\/lamp\/all/);
    const ackMatch = topicName.match(/state\/ack\/([^/]+)$/);
    const otaMatch = topicName.match(/state\/ota$/);
    const lcdOtaMatch = topicName.match(/\/lcd\/[^/]+\/ota$/);  // Match: wrart/<room>/lcd/<mac>/ota

    try {
      const data = JSON.parse(payload);

      // Debug log for LCD OTA messages
      if (data.type === 'nextion_ota' || (lcdOtaMatch && data.device === 'lcd')) {
        console.log('[LCD-OTA] Topic:', topicName, '| Match:', lcdOtaMatch, '| Payload:', payload);
      }

      // Handle Nextion OTA status from LCD Pure via direct MQTT
      // Topic: wrart/<room>/lcd/<mac>/ota
      // Payload: { type: "nextion_ota", device: "lcd", phase: "download", progress: 50, ... }
      if (lcdOtaMatch || data.type === 'nextion_ota') {
        this.mqttStats.lastOtaMessageAt = Date.now();
        const currentStatus = this.lastOtaStatus || {};
        const newProgress = data.progress !== undefined ? Number(data.progress) : currentStatus.progress;
        const newTotalBytes = data.bytes_total !== undefined ? Number(data.bytes_total) : currentStatus.total_bytes;

        // Map phase to status for consistency with ESP32 OTA format
        const statusMap = {
          'download': 'nextion_downloading',
          'flash': 'nextion_progress',
          'done': 'nextion_done',
          'failed': 'nextion_failed',
          'started': 'nextion_started',
          'progress': 'nextion_progress',
        };
        const mappedStatus = statusMap[data.phase] || data.phase || data.status || 'unknown';

        // Update BOTH lastOtaStatus (for ESP32 OTA compatibility) and nextionOtaStatus (dedicated Nextion OTA)
        this.lastOtaStatus = {
          role: 'lcd',
          node: 0,
          status: mappedStatus,
          message: data.message || data.phase || '',
          progress: newProgress,
          total_bytes: newTotalBytes,
          speed_kbps: data.speed_kbps || 0,
          eta_seconds: data.eta_seconds || 0,
          bytes_current: data.bytes_current || 0,
          topic: topicName,
          topicRoomId: topicRoomId,
          room_name: topicRoom?.room_name || topicRoomId,
          received_at: Date.now(),
          source: 'mqtt',  // Mark as MQTT for frontend display
          cmd_id: null,
          // Keep raw data for detailed display
          phase: data.phase,
          device: data.device,
          mac: data.mac,
          timestamp: data.timestamp,
        };

        // Also update dedicated Nextion OTA status for the sticky top bar
        this.nextionOtaStatus = {
          role: 'lcd',
          node: 0,
          status: mappedStatus,
          message: data.message || data.phase || '',
          progress: newProgress,
          total_bytes: newTotalBytes,
          speed_kbps: data.speed_kbps || 0,
          eta_seconds: data.eta_seconds || 0,
          bytes_current: data.bytes_current || 0,
          topic: topicName,
          topicRoomId: topicRoomId,
          room_name: topicRoom?.room_name || topicRoomId,
          received_at: Date.now(),
          source: 'mqtt',
          cmd_id: null,
          phase: data.phase,
          device: data.device,
          mac: data.mac,
          timestamp: data.timestamp,
        };

        this.addLog("ota-status", `Nextion OTA [${topicRoom?.room_name || topicRoomId}] <- ${mappedStatus}`, `${data.message || data.phase || ''} | progress=${newProgress}%`);
        return;
      }

      // Handle ALL OTA status topics - extract room from topic directly
      if (otaMatch) {
        this.mqttStats.lastOtaMessageAt = Date.now();
        // Update progress tracking if provided
        const currentStatus = this.lastOtaStatus || {};
        const newProgress = data.progress !== undefined ? Number(data.progress) : currentStatus.progress;
        const newTotalBytes = data.total_bytes !== undefined ? Number(data.total_bytes) : currentStatus.total_bytes;

        this.lastOtaStatus = {
          role: data.role || 'unknown',
          node: data.node || 0,
          status: data.status || 'unknown',
          message: data.message || '',
          progress: newProgress,
          total_bytes: newTotalBytes,
          topic: topicName,
          topicRoomId: topicRoomId,
          room_name: topicRoom?.room_name || topicRoomId,
          received_at: Date.now(),
          cmd_id: data.cmd_id || null,  // Track cmd_id for OTA completion detection
        };
        this.addLog("ota-status", `OTA [${topicRoom?.room_name || topicRoomId}] <- ${data.status}`, `${data.message || ''} | progress=${newProgress}% | role=${data.role || 'unknown'}`);
        return;
      }

      // Handle gateway status messages (rebooting, online, etc.)
      if (topicName.endsWith("/state/gateway/status")) {
        // Store last gateway status for frontend notification
        this.lastGatewayStatus = {
          status: data.status || 'unknown',
          message: data.message || '',
          received_at: Date.now(),
          topicRoomId: topicRoomId,
          room_name: topicRoom?.room_name || topicRoomId,
        };
        this.addLog("gateway", `Gateway status <- ${data.status || 'unknown'}`, data.message || '');
        return;
      }

      // Handle heartbeat - also update auto-switch tracking
      if (topicRoom && topicName.endsWith("/state/gateway/heartbeat")) {
        this.addLog("mqtt-debug", "Heartbeat processing", `room=${topicRoom.room_name}, selected=${this.config.selectedRoomId}`);
        const presence = {
          ...data,
          gateway_mac: normalizeGatewayMac(data.mac || data.gateway_mac),
          received_at: Date.now(),
          last_seen_at: new Date().toISOString(),
        };
        this.roomPresence[topicRoom.id] = presence;
        if (topicRoom.id === this.config.selectedRoomId) {
          this.lastHeartbeat = presence;
          this.addLog("mqtt-debug", "Heartbeat matches selected room!", topicRoom.room_name);
        }
        return;
      }

      // Only filter non-selected room for non-lamp/non-ack messages
      if (topicRoom && topicRoom.id !== this.config.selectedRoomId && !lampMatch && !groupMatch && !mapMatch && !ackMatch) return;

      if (ackMatch && data.cmd_id) {
        this.commandAcks[data.cmd_id] = { ...(this.commandAcks[data.cmd_id] || {}), stage: data.stage, ok: Boolean(data.ok), message: data.message, at: Date.now() };
        return;
      }
      if (topicName.endsWith("/state/lamp/catalog") && Array.isArray(data.lamps)) {
        const gatewayProfile = typeof data.profile === "string" && data.profile ? normalizeProfileId(data.profile) : "";
        const gatewayGroups = Array.isArray(data.groups)
          ? data.groups.map((group) => (typeof group === "string" ? group : group?.name)).filter((name) => typeof name === "string" && name.length > 0)
          : [];
        const catalog = this.buildLampCatalogFromGateway(data.lamps);
        const roomProfile = topicRoom ? lampProfileForRoom(topicRoom) : "";

        if (roomProfile && (
          (gatewayProfile && gatewayProfile !== roomProfile) ||
          catalog.length !== profileLampCount(roomProfile)
        )) {
          this.addLog(
            "catalog-error",
            "Katalog lampu gateway tidak cocok dengan tipe unit",
            `${topicRoom.room_name}: room ${roomProfile}, gateway ${gatewayProfile || "tanpa profil"} (${catalog.length} lampu)`,
          );
          return;
        }
        const catalogProfile = gatewayProfile || roomProfile;

        // Simpan katalog per room supaya tiap unit bisa punya katalog sendiri (1BR vs 2BR).
        if (topicRoom) {
          this.roomLampCatalog[topicRoom.id] = {
            profile: catalogProfile,
            groups: gatewayGroups,
            lamps: catalog,
            received_at: Date.now(),
          };
          this.persistRoomLampCatalog(topicRoom, this.roomLampCatalog[topicRoom]).catch((error) => {
            this.addLog("database-error", "Gagal menyimpan katalog lampu ke PocketBase", error.message);
          });
        }

        // Terapkan ke state aktif hanya untuk room yang sedang dipilih.
        if (!topicRoom || topicRoom.id === this.config.selectedRoomId) {
          this.lamps = catalog;
          this.lampGroups = gatewayGroups;
          if (catalogProfile) this.lampProfile = catalogProfile;
          if (catalog.length) this.addLog("catalog", "Lamp catalog loaded from gateway", `${catalog.length} lamps (${catalogProfile || this.lampProfile})`);
        }

        // Also store catalog per room for future use
        if (topicRoom) {
          this.roomLampStates[topicRoom.id] = this.roomLampStates[topicRoom.id] || {};
          data.lamps.forEach(lamp => {
            this.roomLampStates[topicRoom.id][lamp.id] = {
              value: Number(lamp.value ?? 0),
              name: lamp.name,
              alias: lamp.alias,
            };
          });
        }
        return;
      }
      if (lampMatch) {
        const id = Number(lampMatch[1]);
        const value = Number(data.value ?? 0);
        const name = data.name;
        const alias = data.alias;

        // Store lamp state per room
        if (topicRoom) {
          this.roomLampStates[topicRoom.id] = this.roomLampStates[topicRoom.id] || {};
          this.roomLampStates[topicRoom.id][id] = { value, name, alias, received_at: Date.now() };
        }

        // Update main lamps array only if this is from the selected room
        if (topicRoom && topicRoom.id === this.config.selectedRoomId) {
          this.lamps = this.lamps.map((lamp) => (lamp.id === id ? { ...lamp, name: name ?? lamp.name, alias: alias ?? lamp.alias, value } : lamp));
        }
      }
      if (groupMatch) {
        const group = Number(groupMatch[1]);
        const value = Number(data.value ?? 0);

        // Store group state per room
        if (topicRoom) {
          this.roomLampStates[topicRoom.id] = this.roomLampStates[topicRoom.id] || {};
          // Store group value with special key
          this.roomLampStates[topicRoom.id][`group_${group}`] = { value, received_at: Date.now() };
        }

        // Update main lamps array only if this is from the selected room
        if (topicRoom && topicRoom.id === this.config.selectedRoomId) {
          this.lamps = this.lamps.map((lamp) => (lamp.group === group ? { ...lamp, value } : lamp));
        }
      }
      if (mapMatch) {
        const id = Number(mapMatch[1]);
        const assigned = Boolean(data.assigned ?? data.mapped ?? data.role);
        const value = Number(data.state ?? 0);
        const role = data.role || "dimmer";
        const node_id = Number(data.node ?? 1);
        const pin = Number(data.pin ?? 0);
        const group_id = Number(data.group ?? 0);
        const lamp_name = data.name || "";
        const lamp_alias = data.alias || "";

        // Store map state per room
        if (topicRoom) {
          this.roomLampStates[topicRoom.id] = this.roomLampStates[topicRoom.id] || {};
          this.roomLampStates[topicRoom.id][id] = {
            ...this.roomLampStates[topicRoom.id][id],
            assigned,
            role: role,
            node: node_id,
            pin: pin,
            group: group_id,
            value,
            received_at: Date.now(),
          };
        }

        // Auto-save mapping to database when received from gateway
        if (assigned && topicRoom) {
          // Use room_id as the room identifier (e.g., "1205", "3308")
          const roomIdentifier = topicRoom.room_id || topicRoom.room_name?.toLowerCase() || "unknown";
          const mappingId = `${roomIdentifier}_${id}`;
          const existingIndex = this.lampMappings.findIndex(m => m.id === mappingId);
          const newMapping = {
            id: mappingId,
            room_id: roomIdentifier,  // Store room identifier
            room_name: topicRoom.room_name || "",
            lamp_id: id,
            lamp_name: lamp_name,
            lamp_alias: lamp_alias,
            role: role,
            node_id: node_id,
            pin: pin,
            group_id: group_id,
            assigned: true,
          };

          if (existingIndex >= 0) {
            // Update existing mapping
            this.lampMappings[existingIndex] = newMapping;
          } else {
            // Add new mapping
            this.lampMappings.push(newMapping);
          }
          // Cleanup duplicates and sort
          this.lampMappings = this.cleanupDuplicateMappings(this.lampMappings);
          this.persistLampMappings().catch((error) => {
            this.addLog("database-error", "Gagal menyimpan mapping lampu ke PocketBase", error.message);
          });
          this.addLog("lamp-mapping", "Auto-sync mapping dari gateway", `${topicRoom.room_name}[${roomIdentifier}]/${lamp_alias || lamp_name} -> ${role}:${node_id}:${pin}`);
        }

        this.lastMappingResponse = {
          ...data,
          id,
          assigned,
          received_at: Date.now(),
          topic: topicName,
        };

        // Update main lamps array only if this is from the selected room
        if (topicRoom && topicRoom.id === this.config.selectedRoomId) {
          this.lamps = this.lamps.map((lamp) =>
            lamp.id === id
              ? {
                ...lamp,
                name: lamp_name || lamp.name,
                alias: lamp_alias || lamp.alias,
                assigned,
                role: role,
                node: node_id,
                pin: pin,
                group: group_id,
                value,
              }
              : lamp,
          );
        }
      }
      // Handle full mapping catalog response (all lamps in one message)
      if (mapAllMatch && Array.isArray(data.mappings)) {
        const roomIdentifier = topicRoom?.room_id || topicRoom?.room_name?.toLowerCase() || "unknown";
        const roomDisplayName = topicRoom?.room_name || "gateway";
        let updated = 0;
        let newMappings = [...this.lampMappings];

        data.mappings.forEach((item) => {
          const lampId = Number(item.lamp ?? item.id);
          const assigned = Boolean(item.assigned ?? item.role);
          const role = item.role || "dimmer";
          const node_id = Number(item.node ?? 1);
          const pin = Number(item.pin ?? 0);
          const group_id = Number(item.group ?? 0);
          const lamp_name = item.name || "";
          const lamp_alias = item.alias || "";

          if (assigned && role) {
            const mappingId = `${roomIdentifier}_${lampId}`;
            const existingIndex = newMappings.findIndex((m) => m.id === mappingId);
            const newMapping = {
              id: mappingId,
              room_id: roomIdentifier,  // Store room identifier
              room_name: roomDisplayName,
              lamp_id: lampId,
              lamp_name: lamp_name,
              lamp_alias: lamp_alias,
              role: role,
              node_id: node_id,
              pin: pin,
              group_id: group_id,
              assigned: true,
            };

            if (existingIndex >= 0) {
              newMappings[existingIndex] = newMapping;
            } else {
              newMappings.push(newMapping);
            }
            updated++;
          }
        });

        // Cleanup duplicates before assigning
        newMappings = this.cleanupDuplicateMappings(newMappings);

        this.lampMappings = newMappings;
        this.persistLampMappings().catch((error) => {
          this.addLog("database-error", "Gagal menyimpan mapping lampu ke PocketBase", error.message);
        });
        this.addLog("lamp-mapping", "Full mapping catalog sync", `${updated} mappings updated dari ${data.mappings.length} lampu untuk room ${roomDisplayName}[${roomIdentifier}] (total: ${this.lampMappings.length})`);
      }
    } catch (error) {
      this.addLog("mqtt-error", "Gagal memproses pesan MQTT", error.message);
    }
  }

  // Katalog lampu & grup harus berasal dari record gateway yang tersimpan di PocketBase.
  applyRoomLampProfile(room) {
    if (!room) return;

    const profileId = lampProfileForRoom(room);
    const cached = this.roomLampCatalog[room.id];
    const cachedLamps = Array.isArray(cached?.lamps) ? cached.lamps : [];
    const cachedProfile = cached?.profile ? normalizeProfileId(cached.profile) : "";
    const cachedMatchesRoom = cached && (
      !profileId ||
      ((!cachedProfile || cachedProfile === profileId) && cachedLamps.length === profileLampCount(profileId))
    );

    if (cachedMatchesRoom) {
      this.lampProfile = profileId || cachedProfile;
      this.lampGroups = cached.groups?.length
        ? [...cached.groups]
        : profileId
          ? profileGroups(profileId)
          : [];
      this.lamps = cachedLamps.map((lamp) => ({ ...lamp }));
      return;
    }

    this.lampProfile = profileId;
    this.lampGroups = profileId ? profileGroups(profileId) : [];
    this.lamps = profileId
      ? profileLamps(profileId).map((lamp) => ({
          ...lamp,
          assigned: false,
          value: 0,
          role: "",
          node: 0,
          pin: 0,
        }))
      : [];
  }

  // Susun daftar lampu dari katalog gateway (shape sama dengan state.lamps).
  buildLampCatalogFromGateway(items = []) {
    const next = items
      .map((item) => {
        const id = Number(item.id ?? item.lamp);
        if (!Number.isInteger(id) || id < 0) return null;
        return {
          id,
          name: item.name || "",
          alias: item.alias || "",
          group: Number(item.group ?? 0),
          order: Number(item.order ?? id),
          assigned: Boolean(item.assigned ?? false),
          value: Number(item.state ?? item.value ?? 0),
          role: item.role || "",
          node: Number(item.node ?? 0),
          pin: Number(item.pin ?? item.channel ?? 0),
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a.group - b.group) || (Number(a.order ?? a.id) - Number(b.order ?? b.id)) || (a.id - b.id));
    return next;
  }

  async requestAllMappingsFromGateway() {
    // Request gateway to publish all lamp mappings
    // This sends a command to gateway to broadcast all mapping states
    this.addLog("lamp-mapping", "Meminta semua mapping dari gateway", "Mohon tunggu...");

    // Request all lamp mappings in one message (new efficient method)
    const room = this.activeRoom();
    const topicName = room ? `${room.base_topic}/cmd/map/lamp/all/get` : "unknown";
    this.addLog("lamp-mapping", "Publish command ke", topicName);

    await this.publish("cmd/map/lamp/all/get", {}, { ack: false });

    this.addLog("lamp-mapping", "Request mapping dikirim", "Menunggu response dari gateway...");
  }

  requestActiveRoomLampCatalog(room = this.activeRoom()) {
    if (!room || !this.client?.connected) return;
    this.publish("cmd/gateway/lamp_catalog/get", {}, { ack: false }).catch((error) => {
      this.addLog("catalog-error", "Gagal meminta katalog lampu dari gateway", error.message);
    });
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

  reconnectMqtt() {
    this.addLog("mqtt", "Manual reconnect requested", "");
    // Force reconnect by clearing the client
    if (this.client) {
      try {
        this.client.end(true);
      } catch (e) {
        // Ignore
      }
      this.client = null;
    }
    return this.connectMqtt();
  }

  projectPath(...parts) {
    return path.join(process.cwd(), ...parts);
  }
}
