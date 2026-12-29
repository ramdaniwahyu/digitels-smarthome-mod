import "./styles.css";
import {
  compareElectricityRooms,
  normalizeElectricityRoom,
  normalizeElectricityRooms,
  parseElectricityRoomInput,
  resolveElectricityKwhDraftItems,
  uniqueElectricityRoomsByRoomNumber,
} from "./features/electricity.js";
import { renderElectricityPage } from "./features/electricityPage.js";
import { renderTusDatabasePage } from "./features/tusDatabasePage.js";
import {
  matchesBotGroupSearch,
  normalizeBotSearchText,
  renderBotConnectionDetails,
  renderBotConnectionError,
  renderBotConnectionInfo,
  renderBotConnectionProgress,
  renderBotPage,
  renderBotStatusBadge,
} from "./features/botPage.js";
import { renderBotInboxPage } from "./features/botInboxPage.js";
import { mountChecklistPage } from "./features/checklistPage.js";
import { renderTokenPublicSection } from "./features/tokenPublicPage.js";
import { renderPublicNav } from "./features/publicNav.js";
import { sameBotStatus } from "./features/botStatus.js";
import { nextScheduleOccurrence, parseScheduleStart } from "../bot/shared/bot-schedules.js";
import { botTicketReportPhotos, botTicketReportRows, isTicketVideoUrl } from "./features/botTicketReport.js";
import { destroyBotDashboardCharts, renderBotDashboardCharts } from "./features/botDashboardCharts.js";
import { mergeBackendLamps } from "./features/lampState.js";
import { makeXlsxBlob } from "./features/xlsx.js";
import { landingImageDataUrl } from "./features/landingImage.js";
import { bindScheduleZoom, renderScheduleImage } from "./features/scheduleZoom.js";
import { normalizeProfileId } from "../backend/shared/lamp-catalog.js";
const STORAGE_KEY = "engineeringTus.state.v1";
const AUTH_STORAGE_KEY = "engineeringTus.authToken.v1";
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const MAX_LANDING_TEAM_MEMBERS = 40;
const MAX_LANDING_JSON_BYTES = 6 * 1024 * 1024;
// Role merupakan pilihan protokol; katalog lampu aktual dimuat dari backend.
const roles = ["dimmer", "relay", "lcd"];

const defaultState = {
  view: "landing",
  loggedIn: false,
  connection: "offline",
  pbStatus: "connecting",
  pbMessage: "",
  landingLoadError: "",
  electricityLoadError: "",
  selectedRoomId: "",
  brokerUrl: "",
  rooms: [],
  dbRooms: [],
  lamps: [],
  rf: Array.from({ length: 8 }, (_, slot) => ({
    slot,
    code: "",
    targetType: 1,
    targetId: slot,
    value: 254,
    mode: 1,
  })),
  logs: [],
  selectedCommandLamp: "",
  selectedMappingLamp: "",
  dashboardLampFilter: "all",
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
  nextionOtaStatus: null,  // Dedicated Nextion OTA status (separate from ESP32 OTA)
  lastGatewayStatus: null,  // Last gateway status (rebooting, online, etc.)
  pendingOtaCmdId: null,  // Track pending OTA command ID for completion detection
  lastMappingResponse: null,
  otaUrls: {
    gateway: "",
    lcd: "",
    nextion_gateway: "",
    nextion_pure: "",
  },
  uploadedFirmwares: {}, // Store uploaded firmware info from PocketBase
  mqttStats: {
    messagesReceived: 0,
    lastMessageAge: null,
    lastOtaMessageAge: null,
    connected: false,
    lastError: null,
  },
  roomPresence: {},
  roomLampStates: {}, // Store lamp states per room: { roomId: { lampId: { value, name, alias } } }
  landingContent: null,
  electricityRooms: [],
  lampMappings: [], // Store lamp mappings for current room
  allLampMappings: [], // Store ALL lamp mappings for database view
  lampGroups: [],
  lampProfile: "",
  liveControl: {
    role: "dimmer",
    node: 1,
    channel: 0,
    multiChannels: "0,2",
  },
  electricityQuery: "",
  electricityAdminPage: 1,
  electricityAdminQuery: "",
  electricityKwhInput: "",
  electricityKwhSorted: false,
  electricitySearchMode: "room",
  electricitySearchDrafts: {},
  electricityKwhValues: {},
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
  bot: {
    tab: "dashboard",
    status: { available: false, state: "UNAVAILABLE", qr: "", phone: "", push_name: "", connected_at: "", last_error: "", last_message_at: "", received_count: 0, module_available: false },
    tickets: [],
    stats: { total: 0, byStatus: {}, byType: {}, byPic: {}, byPriority: {}, todayCreated: 0, todayClosed: 0, open: 0 },
    logs: [],
    settings: {},
    ticketPage: 1,
    ticketPagination: { page: 1, perPage: 10, totalPages: 1, totalItems: 0 },
    tokenPurchases: [],
    tokenPurchasePage: 1,
    tokenPurchasePagination: { page: 1, perPage: 10, totalPages: 1, totalItems: 0 },
    tokenPurchaseSummary: { count: 0, totalAmount: 0, monthCount: 0, monthAmount: 0 },
    tokenPurchaseQuery: "",
    tokenPurchaseDraft: null,
    tokenPurchaseSaving: false,
    tokenPurchaseError: "",
    tokenPurchaseNotice: "",
    tokenBalance: { balance: null, updated_at: "" },
    tokenBalanceDraft: null,
    tokenAlert: null,
    tokenAlertLoaded: false,
    tokenAlertSaving: false,
    contacts: [],
    contactsLoaded: false,
    contactsLoading: false,
    contactsError: "",
    contactQuery: "",
    tokenSenderDraft: null,
    tokenSenderSaving: false,
    schedules: [],
    scheduleRuns: [],
    scheduleGroups: [],
    scheduleGroupsFetchedAt: 0,
    whatsappGroups: [],
    allowedGroupIds: [],
    allowedGroupDraft: null,
    groupQuery: "",
    whatsappGroupsFetchedAt: 0,
    ticketHistory: null,
    ticketHistoryError: "",
    ticketHistoryConfirming: false,
    ticketHistoryStarting: false,
    ticketHistoryStartingSlow: false,
    ticketHistoryDraft: { from: "2026-12-20", to: "2026-12-22" },
    checklistGroupDraft: null,
    query: "",
    statusFilter: "",
    typeFilter: "",
    selectedTicketIds: [],
    busy: false,
    error: "",
    notice: "",
    googleNestDevices: [],
    googleNestScanBusy: false,
    googleNestScanError: "",
    googleNestScannedAt: "",
    sendForm: { chatId: "", text: "" },
  },
  botInbox: {
    tickets: [],
    stats: { total: 0, byStatus: {}, byType: {}, open: 0 },
    pagination: { page: 1, perPage: 50, totalPages: 1, totalItems: 0 },
    type: "",
    status: "",
    query: "",
    busy: false,
    error: "",
    updatedAt: "",
  },
  tokenPublic: {
    purchases: [],
    pagination: { page: 1, totalPages: 1, totalItems: 0 },
    summary: {},
    balance: {},
    query: "",
    page: 1,
    busy: false,
    error: "",
  },
};

let state = loadState();
let emailVerificationToken = "";
if (window.location.hash.startsWith("#verify-email=")) {
  emailVerificationToken = window.location.hash.slice("#verify-email=".length);
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  state.view = "login";
}
localStorage.removeItem(AUTH_STORAGE_KEY);
let authToken = sessionStorage.getItem(AUTH_STORAGE_KEY) || "";
let backendPollTimer = null;
let heartbeatDisplayTimer = null;
let backendSyncInFlight = false;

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
} else if (!["landing", "electricity", "tus-database", "bot-inbox", "login", "register", "setup"].includes(state.view)) {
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
    const preferences = stored && typeof stored === "object" ? {
      view: stored.view,
      selectedRoomId: stored.selectedRoomId,
      selectedCommandLamp: stored.selectedCommandLamp,
      selectedMappingLamp: stored.selectedMappingLamp,
      mappingDraft: stored.mappingDraft,
      mappingMultiChannels: stored.mappingMultiChannels,
      liveControl: stored.liveControl,
      electricityQuery: stored.electricityQuery,
      electricityAdminPage: stored.electricityAdminPage,
      electricityKwhInput: stored.electricityKwhInput,
      electricityKwhSorted: stored.electricityKwhSorted,
      tusTab: stored.tusTab,
      tusSheet: stored.tusSheet,
      tusQuery: stored.tusQuery,
      bot: stored.bot,
      botInbox: stored.botInbox,
    } : {};
    return normalizeBrokerState({ ...defaultState, ...preferences });
  } catch {
    return normalizeBrokerState(defaultState);
  }
}

function normalizeBrokerUrl(url) {
  return String(url || "").trim();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Format bytes to human readable string
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Nama grup aktif. Untuk 1BR gateway mengirim 5 grup (Living Room/Kitchen/Balcony/Bathroom/Bedroom),
// untuk 2BR tetap 7 grup seperti DEFAULT_GROUPS. Fallback mengikuti profil unit aktif.
function activeGroups() {
  return Array.isArray(state.lampGroups) ? state.lampGroups : [];
}

function groupLabel(groupId) {
  const list = activeGroups();
  const id = Number(groupId);
  return list[id] ?? `G${groupId}`;
}

function normalizeBrokerState(nextState) {
  const lampProfile = nextState.lampProfile ? normalizeProfileId(nextState.lampProfile) : "";
  const lamps = Array.isArray(nextState.lamps) ? nextState.lamps : [];
  const rooms = Array.isArray(nextState.rooms) ? nextState.rooms : [];
  return {
    ...nextState,
    brokerUrl: normalizeBrokerUrl(nextState.brokerUrl),
    rooms: rooms.map((room) => ({
      ...room,
      broker_url: normalizeBrokerUrl(room.broker_url),
      lamp_count: Number(room.lamp_count ?? 0),
    })),
    lamps,
    lampProfile,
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
    nextionOtaStatus: nextState.nextionOtaStatus ?? null,
    lastMappingResponse: nextState.lastMappingResponse ?? null,
    otaUrls: {
      ...defaultState.otaUrls,
      ...(nextState.otaUrls ?? {}),
    },
    uploadedFirmwares: nextState.uploadedFirmwares ?? {},
    roomPresence: nextState.roomPresence ?? {},
    landingContent: nextState.landingContent ? normalizeLandingContent(nextState.landingContent) : null,
    electricityRooms: normalizeElectricityRooms(nextState.electricityRooms),
    lampMappings: Array.isArray(nextState.lampMappings) ? nextState.lampMappings : [],
    allLampMappings: Array.isArray(nextState.allLampMappings) ? nextState.allLampMappings : [],
    lampGroups: Array.isArray(nextState.lampGroups) ? nextState.lampGroups : [],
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
    bot: {
      ...defaultState.bot,
      ...(nextState.bot ?? {}),
      tab: nextState.bot?.tab || "dashboard",
      ticketPage: Math.max(1, Number(nextState.bot?.ticketPage) || 1),
      tokenPurchasePage: Math.max(1, Number(nextState.bot?.tokenPurchasePage) || 1),
      ticketPagination: {
        ...defaultState.bot.ticketPagination,
        ...(nextState.bot?.ticketPagination ?? {}),
      },
      tokenPurchasePagination: {
        ...defaultState.bot.tokenPurchasePagination,
        ...(nextState.bot?.tokenPurchasePagination ?? {}),
      },
      tokenBalance: {
        ...defaultState.bot.tokenBalance,
        ...(nextState.bot?.tokenBalance ?? {}),
      },
      tokenBalanceDraft: typeof nextState.bot?.tokenBalanceDraft === "string"
        ? nextState.bot.tokenBalanceDraft
        : null,
      selectedTicketIds: Array.isArray(nextState.bot?.selectedTicketIds) ? nextState.bot.selectedTicketIds : [],
      sendForm: {
        ...defaultState.bot.sendForm,
        ...(nextState.bot?.sendForm ?? {}),
      },
    },
    botInbox: {
      ...defaultState.botInbox,
      ...(nextState.botInbox ?? {}),
    },
    tokenPublic: {
      ...defaultState.tokenPublic,
      query: nextState.tokenPublic?.query || "",
    },
  };
}

// URL file PocketBase tersimpan dengan host absolut (mis. localhost) sehingga rusak di perangkat lain.
function relativeAssetUrl(value) {
  return typeof value === "string" ? value.replace(/^https?:\/\/[^/]+(?=\/pb\/)/, "") : value;
}

let landingTicketSummary = null;
let landingSummary = { smarthome: null, token: null };

async function loadTicketSummary() {
  const previous = JSON.stringify([landingTicketSummary, landingSummary]);
  try {
    const result = await apiRequest(`/tickets/summary?t=${Date.now()}`, { auth: false, cache: "no-store" });
    landingTicketSummary = result.counts || null;
    landingSummary = { smarthome: result.smarthome || null, token: result.token || null };
  } catch {
    landingTicketSummary = null;
    landingSummary = { smarthome: null, token: null };
  }
  if (state.view === "landing" && JSON.stringify([landingTicketSummary, landingSummary]) !== previous) render();
}

function normalizeLandingContent(content = {}) {
  if (!content || typeof content !== "object") content = {};
  const slides = (Array.isArray(content.slides) ? content.slides : [])
    .map((slide) => ({ ...slide, image: relativeAssetUrl(slide?.image || "") }));
  const handovers = (Array.isArray(content.handovers) ? content.handovers : [])
    .map((item) => ({ time: item?.time || "", title: item?.title || "", text: item?.text || "" }))
    .filter((item) => item.time || item.title || item.text);
  const team = (Array.isArray(content.team) ? content.team : [])
    .map((member) => ({ ...member, image: relativeAssetUrl(member?.image || "") }));
  const schedule = content.schedule && typeof content.schedule === "object" ? content.schedule : {};
  return {
    ...content,
    slides,
    schedule: { ...schedule, image: relativeAssetUrl(schedule.image || "") },
    handovers,
    teamImage: relativeAssetUrl(content.teamImage || ""),
    team,
  };
}

function landingEditorContent(content = null) {
  const landing = normalizeLandingContent(content || {});
  return {
    ...landing,
    slides: Array.from({ length: 3 }, (_, index) => landing.slides[index] || ({ image: "", title: "", text: "" })),
  };
}

function teamAdminCard(member, index) {
  return `
    <article class="landing-admin-card" data-team-card>
      ${member.image ? `<img src="${escapeHtml(member.image)}" alt="${escapeHtml(member.name)}">` : `<div class="landing-admin-empty">${icon(member.icon || "person")}</div>`}
      <input type="hidden" name="team_${index}_image" value="${escapeHtml(member.image)}">
      <label class="field-label">Upload Foto<input class="input" type="file" name="team_${index}_image_file" accept="image/*"></label>
      <label class="field-label">Nama<input class="input" name="team_${index}_name" value="${escapeHtml(member.name)}"></label>
      <label class="field-label">Jabatan<input class="input" name="team_${index}_role" value="${escapeHtml(member.role)}"></label>
      <label class="field-label">Keterangan (opsional)<textarea class="input" name="team_${index}_text" rows="2">${escapeHtml(member.text)}</textarea></label>
      <button class="btn-secondary small" type="button" data-team-remove>${icon("delete")}Hapus kartu</button>
    </article>`;
}
let tusWorkbooks = [];
let tusLoadError = "";

function activeTusWorkbook() {
  return tusWorkbooks.find((database) => database.id === state.tusTab) || tusWorkbooks[0] || null;
}

function activeTusSheet(workbook = activeTusWorkbook()) {
  return workbook?.sheets?.find((sheet) => sheet.name === state.tusSheet) || workbook?.sheets?.[0] || { name: "", headers: [], rows: [] };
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
  const form = document.querySelector("[data-electricity-kwh-form]") ||
    (state.electricitySearchMode === "kwh" ? document.querySelector("[data-electricity-search]") : null);
  if (form) {
    const data = new FormData(form);
    state.electricityKwhInput = parseElectricityRoomInput(data.get("rooms") ?? data.get("query") ?? "").join(" ");
    state.electricitySearchDrafts.kwh = state.electricityKwhInput;
  }
  return resolveElectricityKwhDraft();
}

function saveState() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      view: state.view,
      selectedRoomId: state.selectedRoomId,
      selectedCommandLamp: state.selectedCommandLamp,
      selectedMappingLamp: state.selectedMappingLamp,
      mappingDraft: state.mappingDraft,
      mappingMultiChannels: state.mappingMultiChannels,
      liveControl: state.liveControl,
      electricityQuery: state.electricityQuery,
      electricityAdminPage: state.electricityAdminPage,
      electricityKwhInput: state.electricityKwhInput,
      electricityKwhSorted: state.electricityKwhSorted,
      tusTab: state.tusTab,
      tusSheet: state.tusSheet,
      tusQuery: state.tusQuery,
      bot: {
        tab: state.bot?.tab || "dashboard",
        query: state.bot?.query || "",
        statusFilter: state.bot?.statusFilter || "",
        typeFilter: state.bot?.typeFilter || "",
        ticketPage: Math.max(1, Number(state.bot?.ticketPage) || 1),
        tokenPurchasePage: Math.max(1, Number(state.bot?.tokenPurchasePage) || 1),
        tokenPurchaseQuery: state.bot?.tokenPurchaseQuery || "",
      },
      botInbox: {
        type: state.botInbox?.type || "",
        status: state.botInbox?.status || "",
        query: state.botInbox?.query || "",
      },
    }),
  );
}

// Terapkan daftar lampu aktual dari backend.
function mergeBackendLampsIntoState(backendLamps = []) {
  const next = mergeBackendLamps(backendLamps);
  if (next === state.lamps) return;
  state.lamps = next;
  // Lamp yang dipilih harus masih ada di katalog baru (mis. pindah room 2BR -> 1BR)
  state.selectedCommandLamp = next.some((lamp) => (lamp.alias || lamp.name) === state.selectedCommandLamp)
    ? state.selectedCommandLamp
    : next[0]?.alias || next[0]?.name || "";
  state.selectedMappingLamp = next.some((lamp) => (lamp.alias || lamp.name) === state.selectedMappingLamp)
    ? state.selectedMappingLamp
    : next[0]?.alias || next[0]?.name || "";
}

function resolveLampKey(value) {
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) return raw;
  if (!state.lamps.length) return raw.replace(/\s+/g, "");
  const normalized = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  const stateLamp = state.lamps.find((lamp) => {
    const name = String(lamp.name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const alias = String(lamp.alias ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return name === normalized || alias === normalized;
  });
  if (stateLamp) return stateLamp.alias || stateLamp.name || String(stateLamp.id);
  return raw.replace(/\s+/g, "");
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
    return `<p class="text-muted text-sm p-4 text-center">Belum ada data mapping.<br>Klik "Sync dari Gateway" untuk mengambil data.</p>`;
  }

  // Deduplicate: keep only the LATEST entry per lamp_name based on received_at
  const seenLamps = new Map();
  for (const m of mappings) {
    const lampName = m.lamp_alias || m.lamp_name || `L${m.lamp_id}`;
    const existing = seenLamps.get(lampName);
    if (!existing) {
      seenLamps.set(lampName, m);
    } else {
      // Replace if current is newer (higher received_at)
      const existingTime = existing.received_at || 0;
      const currentTime = m.received_at || 0;
      if (currentTime > existingTime) {
        seenLamps.set(lampName, m);
      }
    }
  }

  // Convert back to array and sort by lamp_id
  const uniqueMappings = Array.from(seenLamps.values()).sort((a, b) => (a.lamp_id || 0) - (b.lamp_id || 0));

  return `
    <div class="mapping-table-wrapper">
      <table class="mapping-table compact-mapping-table">
        <thead>
          <tr>
            <th>Lamp</th>
            <th>Role</th>
            <th>Node</th>
            <th>Pin</th>
            <th>Group</th>
          </tr>
        </thead>
        <tbody>
          ${uniqueMappings.map(m => `
            <tr data-mapping-id="${escapeHtml(m.id)}">
              <td class="mapping-lamp-cell"><span class="mapping-lamp-name">${escapeHtml(m.lamp_alias || m.lamp_name || `L${m.lamp_id}`)}</span></td>
              <td>${escapeHtml(m.role || "-")}</td>
              <td><span class="mapping-node-id" style="--node-color: ${getNodeColor(m.node_id)}; --node-text: ${getNodeTextColor(m.node_id)}">N${m.node_id}</span></td>
              <td>${m.pin ?? "-"}</td>
              <td class="mapping-group-text">${groupLabel(m.group_id)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

// Color functions for mapping table (distinct but theme-compatible colors)
function getNodeColor(nodeId) {
  // More distinct colors using theme's accent color variations
  const colors = [
    "#fef3c7",  // N0 - very light amber
    "#fde68a",  // N1 - light amber
    "#fcd34d",  // N2 - amber 300
    "#fbbf24",  // N3 - amber 400
    "#f59e0b",  // N4 - amber 500
    "#d97706",  // N5 - amber 600
    "#b45309",  // N6 - amber 700
    "#92400e",  // N7 - amber 800
    "#78350f",  // N8 - amber 900
    "#451a03",  // N9 - dark amber
  ];
  return colors[(Number(nodeId) || 0) % colors.length];
}

function getNodeTextColor(nodeId) {
  // Text color matches background for contrast
  const colors = [
    "#92400e",  // N0 - amber 800
    "#92400e",  // N1 - amber 800
    "#78350f",  // N2 - amber 900
    "#78350f",  // N3 - amber 900
    "#451a03",  // N4 - amber 950
    "#ffffff",   // N5 - white
    "#ffffff",   // N6 - white
    "#ffffff",   // N7 - white
    "#ffffff",   // N8 - white
    "#ffffff",   // N9 - white
  ];
  return colors[(Number(nodeId) || 0) % colors.length];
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
  const filter = state.dashboardLampFilter;
  const boxes = grid.querySelectorAll(".lamp-status-box");
  let visibleCount = 0;
  state.lamps.forEach((lamp, index) => {
    const box = boxes[index];
    if (!box) return;
    const isActive = lamp.value > 0;
    box.classList.toggle("active", isActive);
    box.hidden = filter === "on" ? !isActive : filter === "off" ? isActive : false;
    if (!box.hidden) visibleCount += 1;
    const chip = box.querySelector(".chip");
    if (chip) {
      chip.textContent = isActive ? "ON" : "OFF";
      chip.className = `chip ${isActive ? "chip-ok" : "chip-neutral"}`;
    }
  });
  const onCount = state.lamps.filter((lamp) => lamp.value > 0).length;
  const counts = { all: state.lamps.length, on: onCount, off: state.lamps.length - onCount };
  const mappingCount = document.querySelector("[data-dashboard-mapping-count]");
  if (mappingCount) mappingCount.textContent = `${state.lamps.filter((lamp) => lamp.assigned).length} / ${state.lamps.length} terpetakan`;
  document.querySelectorAll("[data-dashboard-lamp-filter]").forEach((button) => {
    const key = button.dataset.dashboardLampFilter;
    button.setAttribute("aria-pressed", String(key === filter));
    const count = button.querySelector("[data-lamp-filter-count]");
    if (count) count.textContent = counts[key];
  });
  const empty = document.querySelector("[data-dashboard-lamp-empty]");
  if (empty) empty.hidden = visibleCount > 0;
}

function applyBackendState(data = {}, options = {}) {
  const previousLampProfile = state.lampProfile;
  const previousLampIds = state.lamps.map((lamp) => String(lamp.id)).join(",");
  if (Object.prototype.hasOwnProperty.call(data, "connection")) state.connection = data.connection;
  if (data.database) {
    state.pbStatus = data.database.status || data.database.mode || "error";
    state.pbMessage = data.database.message || "";
  }
  if (!options.liveOnly) {
    if (Array.isArray(data.rooms)) state.rooms = data.rooms;
    if (Object.prototype.hasOwnProperty.call(data, "selectedRoomId")) state.selectedRoomId = data.selectedRoomId || "";
    if (Object.prototype.hasOwnProperty.call(data, "brokerUrl")) state.brokerUrl = normalizeBrokerUrl(data.brokerUrl);
    if (Array.isArray(data.rf)) state.rf = data.rf;
  }
  // Profil unit (1BR / 2BR) & grup aktif - harus diupdate sebelum daftar lampu
  // supaya katalog yang dipakai sesuai room yang sedang dipilih.
  if (Object.prototype.hasOwnProperty.call(data, "lampProfile")) {
    const profile = data.lampProfile ? normalizeProfileId(data.lampProfile) : "";
    if (profile !== state.lampProfile) {
      state.lampProfile = profile;
      if (profile) addLog("catalog", "Lamp catalog profile", profile);
    }
  }
  if (Array.isArray(data.lampGroups)) state.lampGroups = data.lampGroups;

  // An empty catalog from the backend clears the previous room's catalog.
  if (Array.isArray(data.lamps)) {
    const hadLamps = state.lamps.length > 0;
    mergeBackendLampsIntoState(data.lamps);
    const lampCatalogChanged = previousLampIds !== state.lamps.map((lamp) => String(lamp.id)).join(",");
    // Update UI immediately if lamps were updated
    if (hadLamps && !lampCatalogChanged) updateLampStatusGrid();
  }

  // Also merge roomLampStates for more real-time updates (per-room lamp states)
  if (data.roomLampStates && data.selectedRoomId) {
    const roomLampStates = data.roomLampStates[data.selectedRoomId];
    if (roomLampStates) {
      // Update lamp values from roomLampStates for real-time responsiveness
      state.lamps = state.lamps.map((lamp) => {
        const roomState = roomLampStates[lamp.id];
        if (roomState && roomState.value !== undefined) {
          return { ...lamp, value: roomState.value, name: roomState.name ?? lamp.name, alias: roomState.alias ?? lamp.alias };
        }
        // Also check for group state
        const groupState = roomLampStates[`group_${lamp.group}`];
        if (groupState && groupState.value !== undefined) {
          return { ...lamp, value: groupState.value };
        }
        return lamp;
      });
      // Update grid with merged room states
      updateLampStatusGrid();
    }
  }
  if (Array.isArray(data.gateways)) state.gateways = data.gateways;
  if (Array.isArray(data.logs)) state.logs = data.logs;
  if (data.commandAcks) state.commandAcks = data.commandAcks;
  if (Object.prototype.hasOwnProperty.call(data, "lastHeartbeat")) state.lastHeartbeat = data.lastHeartbeat;
  if (Object.prototype.hasOwnProperty.call(data, "lastOtaStatus")) state.lastOtaStatus = data.lastOtaStatus;
  if (Object.prototype.hasOwnProperty.call(data, "nextionOtaStatus")) state.nextionOtaStatus = data.nextionOtaStatus;
  if (Object.prototype.hasOwnProperty.call(data, "lastGatewayStatus")) state.lastGatewayStatus = data.lastGatewayStatus;
  if (Object.prototype.hasOwnProperty.call(data, "lastMappingResponse")) {
    state.lastMappingResponse = data.lastMappingResponse;
    if (data.lastMappingResponse) applyMappingResponse(data.lastMappingResponse);
  }
  if (Object.prototype.hasOwnProperty.call(data, "roomPresence")) state.roomPresence = data.roomPresence || {};
  if (Object.prototype.hasOwnProperty.call(data, "roomLampStates")) state.roomLampStates = data.roomLampStates || {};
  if (Object.prototype.hasOwnProperty.call(data, "landing")) {
    state.landingContent = data.landing ? normalizeLandingContent(data.landing) : null;
  }
  if (Array.isArray(data.electricityRooms)) state.electricityRooms = normalizeElectricityRooms(data.electricityRooms);
  if (Array.isArray(data.lampMappings)) state.lampMappings = data.lampMappings;
  if (Array.isArray(data.allLampMappings)) state.allLampMappings = data.allLampMappings;
  if (data.mqttStats) {
    state.mqttStats = {
      ...state.mqttStats,
      ...data.mqttStats,
    };
  }
  saveState();
  const lampProfileChanged = previousLampProfile !== state.lampProfile;
  const lampIdsChanged = previousLampIds !== state.lamps.map((lamp) => String(lamp.id)).join(",");
  if (state.view === "dashboard" && (lampProfileChanged || lampIdsChanged)) render();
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
  if (text === "invalid_credentials") return "Username, email, atau password tidak cocok.";
  if (text === "email_unverified") return "Email belum diverifikasi. Periksa email atau kirim ulang tautan.";
  if (text === "email_verification_sent") return "Permintaan verifikasi dikirim. Periksa email Anda sebelum login.";
  if (text === "account_pending") return "Akun Anda masih menunggu persetujuan admin.";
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
  if (!authToken || backendSyncInFlight) return;
  backendSyncInFlight = true;
  const background = options.background !== false;
  try {
    const backendState = await apiRequest("/state");
    if (!authToken) return;
    const prevOtaStatus = state.lastOtaStatus?.status;
    const prevOtaCmdId = state.lastOtaStatus?.cmd_id;
    const prevOtaProgress = state.lastOtaStatus?.progress;
    const prevNextionStatus = state.nextionOtaStatus?.status;
    const prevNextionProgress = state.nextionOtaStatus?.progress;
    const prevGatewayStatus = state.lastGatewayStatus?.status;
    applyBackendState(backendState, { liveOnly: background });

    const newStatus = state.lastOtaStatus?.status;
    const newProgress = state.lastOtaStatus?.progress;
    const newNextionStatus = state.nextionOtaStatus?.status;
    const newNextionProgress = state.nextionOtaStatus?.progress;
    const newGatewayStatus = state.lastGatewayStatus?.status;

    // Show toast notification when gateway comes online after reboot
    if (prevGatewayStatus === 'rebooting' && newGatewayStatus === 'online') {
      showOtaToast('success', 'Gateway Online! Reboot berhasil.');
    } else if (prevGatewayStatus !== 'online' && newGatewayStatus === 'online') {
      showOtaToast('success', 'Gateway Online');
    }

    // Reset popup tracking when new OTA starts
    if (newStatus === 'received' || newNextionStatus === 'nextion_started') {
      popupShownForSession = null;
    }

    // Show popup for Nextion OTA completion/failure (only once per session)
    const nextionSessionKey = `nextion_${state.nextionOtaStatus?.received_at || Date.now()}`;
    if (newNextionStatus === 'nextion_done' && prevNextionStatus !== 'nextion_done' && popupShownForSession !== nextionSessionKey) {
      popupShownForSession = nextionSessionKey;
      showNextionOtaPopup('nextion_done', state.nextionOtaStatus?.message);
      // Reset nextionOtaStatus after showing popup (auto-clear after 5 seconds)
      setTimeout(() => {
        state.nextionOtaStatus = null;
        popupShownForSession = null;
        saveState();
        if (state.view === "ota") render();
      }, 5000);
    } else if (newNextionStatus === 'nextion_failed' && prevNextionStatus !== 'nextion_failed' && popupShownForSession !== nextionSessionKey) {
      popupShownForSession = nextionSessionKey;
      showNextionOtaPopup('nextion_failed', state.nextionOtaStatus?.message);
      // Reset nextionOtaStatus after showing popup
      setTimeout(() => {
        state.nextionOtaStatus = null;
        popupShownForSession = null;
        saveState();
        if (state.view === "ota") render();
      }, 5000);
    }

    // Manage OTA card active state
    const otaCard = document.querySelector('.ota-card');
    if (otaCard) {
      if (isOtaActive(newStatus)) {
        otaCard.classList.add('active');
      } else {
        otaCard.classList.remove('active');
      }
    }

    // Trigger animation on significant OTA status change
    const statusKey = `${state.lastOtaStatus?.role}-${newStatus}-${newProgress}`;
    if (statusKey !== lastOtaStatusKey && (newStatus !== prevOtaStatus || newProgress !== prevOtaProgress)) {
      triggerOtaAnimation(newStatus);
      lastOtaStatusKey = statusKey;
    }

    // Check if this is OTA completion (online status with matching cmd_id)
    if (state.pendingOtaCmdId && state.lastOtaStatus?.status === 'online' && state.lastOtaStatus?.cmd_id === state.pendingOtaCmdId) {
      // This is the post-OTA reboot confirmation
      addLog("ota", "OTA SELESAI ✅", `cmd_id: ${state.pendingOtaCmdId} - Firmware berhasil di-update`);
      state.pendingOtaCmdId = null;  // Clear pending OTA
      // Remove active state after completion
      if (otaCard) otaCard.classList.remove('active');
      // Reset OTA status after showing completion (auto-clear after 5 seconds)
      setTimeout(() => {
        state.lastOtaStatus = null;
        saveState();
        if (state.view === "ota") render();
      }, 5000);
    }

    // Auto-render OTA page when OTA status OR progress changes (for inline progress bar updates)
    if (state.view === "ota" && (
      newStatus !== prevOtaStatus ||
      state.lastOtaStatus?.cmd_id !== prevOtaCmdId ||
      newNextionStatus !== prevNextionStatus ||
      newProgress !== prevOtaProgress ||
      newNextionProgress !== prevNextionProgress
    )) {
      render();
    }

    // Always update lamp status grid on every sync (for real-time responsiveness)
    // This is a lightweight update that doesn't require full re-render
    updateLampStatusGrid();

    if (background && typeof updateProvisioningGatewayDom === "function") updateProvisioningGatewayDom();
  } catch (error) {
    if (error.message === "unauthorized") {
      authToken = "";
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      state.loggedIn = false;
      navigateTo("login");
      return;
    }
    state.rooms = [];
    state.dbRooms = [];
    state.gateways = [];
    state.lamps = [];
    state.lampGroups = [];
    state.lampProfile = "";
    state.roomPresence = {};
    state.roomLampStates = {};
    state.lampMappings = [];
    state.allLampMappings = [];
    state.lastHeartbeat = null;
    state.lastOtaStatus = null;
    state.nextionOtaStatus = null;
    state.lastGatewayStatus = null;
    state.lastMappingResponse = null;
    state.logs = [];
    state.landingContent = null;
    state.electricityRooms = [];
    state.selectedRoomId = "";
    state.brokerUrl = "";
    state.pbStatus = "error";
    state.pbMessage = error.message;
    addLog("backend-error", "Gagal sinkron backend", error.message);
    render();
  } finally {
    backendSyncInFlight = false;
  }
}

// Poll OTA status via HTTP (separate from MQTT)
let otaHttpPollTimer = null;
let lastOtaStatusKey = null; // Track last status for change detection
let popupShownForSession = null; // Track popup session to prevent duplicates

// Active OTA statuses that should show animation
const OTA_ACTIVE_STATUSES = ['received', 'wifi_connecting', 'checking', 'downloading', 'installing', 'nextion_started', 'nextion_progress', 'rebooting'];

// Check if status is an active OTA status
function isOtaActive(status) {
  return OTA_ACTIVE_STATUSES.includes(status);
}

// Check if status is a terminal status (success/failure)
function isOtaTerminal(status) {
  return ['online', 'success', 'downloaded', 'failed', 'skipped', 'rejected'].includes(status);
}

// Trigger OTA animation based on status
function triggerOtaAnimation(status) {
  if (typeof document === 'undefined') return;

  // Only trigger for active or terminal statuses
  if (!status || (!isOtaActive(status) && !isOtaTerminal(status))) return;

  // Remove any existing flash
  const existingFlash = document.querySelector('.ota-flash');
  if (existingFlash) existingFlash.remove();

  // Add flash effect only for terminal statuses
  if (isOtaTerminal(status)) {
    const flash = document.createElement('div');
    flash.className = 'ota-flash active';
    document.body.appendChild(flash);
    setTimeout(() => flash.remove(), 500);
  }

  // Update OTA card animation state
  const otaCard = document.querySelector('.ota-card');
  if (otaCard) {
    // Remove all animation states
    otaCard.classList.remove('active', 'success', 'error');

    if (status === 'online' || status === 'success' || status === 'downloaded') {
      otaCard.classList.add('success');
      playOtaSound('success');
      showOtaToast('success', 'OTA Berhasil! Firmware berhasil di-update.');
    } else if (status?.includes('failed') || status === 'rejected') {
      otaCard.classList.add('error');
      playOtaSound('error');
      showOtaToast('error', 'OTA Gagal! ' + (status || 'Unknown error'));
    } else if (isOtaActive(status)) {
      otaCard.classList.add('active');
      if (status === 'rebooting') {
        showOtaToast('info', 'Device rebooting...');
      }
    }
  }
}

// Play OTA sound feedback
function playOtaSound(type) {
  try {
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();

    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);

    if (type === 'success') {
      // Success chime: two ascending tones
      oscillator.frequency.setValueAtTime(523.25, audioContext.currentTime); // C5
      oscillator.frequency.setValueAtTime(659.25, audioContext.currentTime + 0.1); // E5
      oscillator.frequency.setValueAtTime(783.99, audioContext.currentTime + 0.2); // G5
      gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.4);
      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + 0.4);
    } else if (type === 'error') {
      // Error tone: descending
      oscillator.frequency.setValueAtTime(440, audioContext.currentTime);
      oscillator.frequency.setValueAtTime(330, audioContext.currentTime + 0.15);
      gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.3);
      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + 0.3);
    }
  } catch (e) {
    // Silently ignore audio errors
  }
}

// Show floating toast notification for OTA
function showOtaToast(type, message) {
  if (typeof document === 'undefined') return;

  // Remove existing toast
  const existingToast = document.querySelector('.ota-toast');
  if (existingToast) existingToast.remove();

  const toast = document.createElement('div');
  toast.className = `ota-toast ota-toast-${type}`;

  const icons = {
    success: '✅',
    error: '❌',
    info: 'ℹ️',
    progress: '⏳'
  };

  toast.innerHTML = `
    <span class="ota-toast-icon">${icons[type] || icons.info}</span>
    <span class="ota-toast-message">${message}</span>
    <button class="ota-toast-close" onclick="this.parentElement.remove()">×</button>
  `;

  document.body.appendChild(toast);

  // Auto remove after delay
  if (type === 'success' || type === 'error') {
    setTimeout(() => {
      if (toast.parentElement) {
        toast.classList.add('fade-out');
        setTimeout(() => toast.remove(), 300);
      }
    }, 5000);
  }
}

async function pollOtaHttpStatus() {
  if (!authToken) return;
  try {
    const resp = await apiRequest("/ota/status");
    if (resp.status) {
      // Check if this is a new update
      const existingStatus = state.lastOtaStatus;
      const isNew = !existingStatus ||
                    resp.status.status !== existingStatus.status ||
                    resp.status.received_at !== existingStatus.received_at;

      if (isNew) {
        const prevStatus = state.lastOtaStatus?.status;
        const statusKey = `${resp.status.role}-${resp.status.status}-${resp.status.progress}`;

        // Trigger animation on status change
        if (statusKey !== lastOtaStatusKey) {
          triggerOtaAnimation(resp.status.status);
          lastOtaStatusKey = statusKey;
        }

        state.lastOtaStatus = resp.status;
        // Also update the source indicator
        if (resp.status.source !== 'http') {
          state.lastOtaStatus.source = 'http-poll';
        }

        // Check if this is OTA completion (online status with matching cmd_id)
        if (state.pendingOtaCmdId && resp.status.status === 'online' && resp.status.cmd_id === state.pendingOtaCmdId) {
          // This is the post-OTA reboot confirmation
          addLog("ota", "OTA SELESAI ✅", `cmd_id: ${state.pendingOtaCmdId} - Firmware berhasil di-update`);
          state.pendingOtaCmdId = null;  // Clear pending OTA
        }

        // Log if there's an OTA status change
        if (resp.status.status && resp.status.status !== prevStatus) {
          addLog("ota-http", `OTA HTTP: ${resp.status.status}`, resp.status.message || '');
        }

        // Re-render if on OTA page
        if (state.view === "ota") {
          render();
        }
      }
    }

    // Also poll Nextion OTA status if available
    if (resp.nextionOtaStatus) {
      const prevNextionStatus = state.nextionOtaStatus?.status;
      state.nextionOtaStatus = resp.nextionOtaStatus;

      // Reset popup tracking when new OTA starts
      if (resp.nextionOtaStatus.status === 'nextion_started') {
        popupShownForSession = null;
      }

      // Show popup on completion (only once per session)
      const nextionSessionKey = `nextion_${resp.nextionOtaStatus.received_at || Date.now()}`;
      if (resp.nextionOtaStatus.status === 'nextion_done' && prevNextionStatus !== 'nextion_done' && popupShownForSession !== nextionSessionKey) {
        popupShownForSession = nextionSessionKey;
        showNextionOtaPopup('nextion_done', resp.nextionOtaStatus.message);
        // Reset after showing popup
        setTimeout(() => {
          state.nextionOtaStatus = null;
          popupShownForSession = null;
          saveState();
          if (state.view === "ota") render();
        }, 5000);
      } else if (resp.nextionOtaStatus.status === 'nextion_failed' && prevNextionStatus !== 'nextion_failed' && popupShownForSession !== nextionSessionKey) {
        popupShownForSession = nextionSessionKey;
        showNextionOtaPopup('nextion_failed', resp.nextionOtaStatus.message);
        // Reset after showing popup
        setTimeout(() => {
          state.nextionOtaStatus = null;
          popupShownForSession = null;
          saveState();
          if (state.view === "ota") render();
        }, 5000);
      }
    }
  } catch (err) {
    // Silently ignore HTTP poll errors - MQTT is the primary source
  }
}

function startOtaHttpPolling() {
  if (otaHttpPollTimer) return;
  // Poll every 1 second for fast OTA updates
  otaHttpPollTimer = setInterval(pollOtaHttpStatus, 1000);
}

function stopOtaHttpPolling() {
  if (otaHttpPollTimer) {
    clearInterval(otaHttpPollTimer);
    otaHttpPollTimer = null;
  }
}

async function loadCurrentUser() {
  if (!authToken) return;
  try {
    const result = await apiRequest("/auth/me");
    state.currentUser = result.user;
    saveState();
    render();
  } catch {
    authToken = "";
    sessionStorage.removeItem(AUTH_STORAGE_KEY);
    state.loggedIn = false;
    state.currentUser = null;
    render();
  }
}

async function loadLandingContent() {
  try {
    const result = await apiRequest(`/landing?t=${Date.now()}`, { auth: false, cache: "no-store" });
    if (!Object.prototype.hasOwnProperty.call(result, "landing")) throw new Error("Respons konten landing dari backend tidak valid.");
    state.landingContent = result.landing ? normalizeLandingContent(result.landing) : null;
    state.landingLoadError = "";
    saveState();
    if (state.view === "landing") render();
    return state.landingContent;
  } catch (error) {
    state.landingContent = null;
    state.landingLoadError = error.message;
    addLog("landing-error", "Gagal memuat konten landing", error.message);
    if (state.view === "landing") render();
    return null;
  }
}

async function loadElectricityRooms() {
  try {
    const result = await apiRequest(`/electricity?t=${Date.now()}`, { auth: false, cache: "no-store" });
    if (!Array.isArray(result.electricityRooms)) throw new Error("Respons database electricity dari backend tidak valid.");
    state.electricityRooms = normalizeElectricityRooms(result.electricityRooms);
    state.electricityLoadError = "";
    saveState();
    if (["electricity", "electricity-admin"].includes(state.view)) render();
    return state.electricityRooms;
  } catch (error) {
    state.electricityRooms = [];
    state.electricityLoadError = error.message;
    addLog("electricity-error", "Gagal memuat database electricity", error.message);
    saveState();
    if (["electricity", "electricity-admin"].includes(state.view)) render();
    return state.electricityRooms;
  }
}

// ========== Bot Engineering ==========

let botPollTimer = null;
let botDataPollTimer = null;
let botStatusPollInFlight = false;
let botEventController = null;
let botEventReconnectTimer = null;
let botTicketListUpdatePending = false;
let botTicketFetchSequence = 0;
let botTokenPurchaseFetchSequence = 0;
let botSearchDebounceTimer = null;

function renderBotPollingStatus() {
  if (state.view !== "bot") return;
  const ui = { escapeHtml, icon, chip };
  const status = state.bot.status || {};
  const badgeMarkup = renderBotStatusBadge(status, ui);

  document.querySelectorAll("[data-bot-status-badge]").forEach((badge) => {
    if (badge.innerHTML !== badgeMarkup) badge.innerHTML = badgeMarkup;
  });

  const connectionInfo = document.querySelector("[data-bot-connection-info]");
  const nextConnectionInfo = renderBotConnectionInfo(status, ui);
  if (connectionInfo && connectionInfo.innerHTML !== nextConnectionInfo) {
    connectionInfo.innerHTML = nextConnectionInfo;
  }

  const connectionError = document.querySelector("[data-bot-connection-error]");
  const nextConnectionError = renderBotConnectionError(status, ui);
  if (connectionError && connectionError.innerHTML !== nextConnectionError) {
    connectionError.innerHTML = nextConnectionError;
  }

  const connectionDetails = document.querySelector("[data-bot-connection-details]");
  const nextConnectionDetails = renderBotConnectionDetails(status, ui);
  if (connectionDetails && connectionDetails.innerHTML !== nextConnectionDetails) {
    connectionDetails.innerHTML = nextConnectionDetails;
  }

  const connectionProgress = document.querySelector("[data-bot-connection-progress]");
  const nextConnectionProgress = renderBotConnectionProgress(status, ui);
  if (connectionProgress && connectionProgress.innerHTML !== nextConnectionProgress) {
    connectionProgress.innerHTML = nextConnectionProgress;
  }

  const stateName = status.state || "DISCONNECTED";
  const isDown = stateName === "DISCONNECTED" || stateName === "UNAVAILABLE";
  const isReady = stateName === "READY";
  const isConnecting = ["CONNECTING", "SCANNING", "AUTH_REQUIRED", "AUTHENTICATED"].includes(stateName);
  const isUnavailable = stateName === "UNAVAILABLE";
  const actions = {
    start: state.bot.busy || isReady || isConnecting || isUnavailable,
    stop: state.bot.busy || isDown,
    restart: state.bot.busy || isUnavailable,
    logout: state.bot.busy,
    reset: state.bot.busy,
  };
  Object.entries(actions).forEach(([action, disabled]) => {
    const button = document.querySelector(`[data-bot-action="${action}"]`);
    if (button) button.disabled = disabled;
  });
}

function createBotPageTemplate() {
  const template = document.createElement("template");
  template.innerHTML = renderBotPage({ state, ui: { brandLogo, escapeHtml, icon, chip } });
  return template.content;
}

function updateBotTicketList(current, next) {
  if (!current || !next) return;
  const dirtyTicket = [...current.querySelectorAll("[data-bot-ticket-row]")].some((row) => {
    const status = row.querySelector("[data-bot-ticket-status]");
    const pic = row.querySelector("[data-bot-ticket-pic]");
    const note = row.querySelector("[data-bot-ticket-note]");
    const media = row.querySelector("[data-bot-ticket-media]");
    return (status && status.value !== row.dataset.botOriginalStatus) ||
      (pic && pic.value !== pic.defaultValue) || Boolean(note?.value || media?.files?.length) ||
      Boolean(row.querySelector("[data-bot-ticket-save]:disabled"));
  });
  if (current.contains(document.activeElement) || dirtyTicket) {
    botTicketListUpdatePending = true;
    return;
  }
  botTicketListUpdatePending = false;
  if (current.innerHTML === next.innerHTML) return;

  const openTickets = new Set(
    [...current.querySelectorAll("details[open]")].map((ticket) => ticket.dataset.botTicket),
  );
  current.innerHTML = next.innerHTML;
  current.querySelectorAll("details[data-bot-ticket]").forEach((ticket) => {
    ticket.open = openTickets.has(ticket.dataset.botTicket);
  });
}

function renderBotPollingData() {
  if (state.view !== "bot") return;
  const nextPage = createBotPageTemplate();

  for (const selector of ["[data-bot-logs-content]"]) {
    const current = document.querySelector(selector);
    const next = nextPage.querySelector(selector);
    if (current && next && current.innerHTML !== next.innerHTML) current.innerHTML = next.innerHTML;
  }

  const currentCount = document.querySelector("[data-bot-ticket-count]");
  const nextCount = nextPage.querySelector("[data-bot-ticket-count]");
  if (currentCount && nextCount) {
    if (currentCount.textContent !== nextCount.textContent) {
      currentCount.textContent = nextCount.textContent;
    }
    if (currentCount.dataset.total !== nextCount.dataset.total) {
      currentCount.dataset.total = nextCount.dataset.total;
    }
  }

  updateBotTicketList(
    document.querySelector("[data-bot-ticket-list]"),
    nextPage.querySelector("[data-bot-ticket-list]"),
  );
  updateBotTicketSelectionUI();

  const currentEmpty = document.querySelector("[data-bot-ticket-empty]");
  const nextEmpty = nextPage.querySelector("[data-bot-ticket-empty]");
  if (currentEmpty && nextEmpty && currentEmpty.style.display !== nextEmpty.style.display) {
    currentEmpty.style.display = nextEmpty.style.display;
  }

  const currentPagination = document.querySelector("[data-bot-ticket-pagination]");
  const nextPagination = nextPage.querySelector("[data-bot-ticket-pagination]");
  if (currentPagination && nextPagination && currentPagination.innerHTML !== nextPagination.innerHTML) {
    currentPagination.innerHTML = nextPagination.innerHTML;
  }

  const nextSettings = new Map(
    [...nextPage.querySelectorAll("[data-bot-setting]")].map((input) => [input.dataset.botSetting, input]),
  );
  document.querySelectorAll("[data-bot-setting]").forEach((input) => {
    const next = nextSettings.get(input.dataset.botSetting);
    if (!next || input === document.activeElement) return;
    if (input.type === "checkbox") input.checked = next.checked;
    else if (input.value !== next.value) input.value = next.value;
  });

  renderBotPollingFeedback();
}

function renderBotPollingFeedback() {
  const feedback = [
    ["[data-bot-feedback-error]", state.bot.error],
    ["[data-bot-feedback-notice]", state.bot.notice],
  ];
  feedback.forEach(([selector, message]) => {
    const element = document.querySelector(selector);
    if (!element) return;
    const text = message || "";
    if (element.textContent !== text) element.textContent = text;
    element.hidden = !text;
  });
}

let botInboxRequestId = 0;

async function loadBotInbox(options = {}) {
  const { silent = false } = options;
  const requestId = ++botInboxRequestId;
  state.botInbox.busy = true;
  if (!silent) render();
  try {
    const params = new URLSearchParams();
    if (state.botInbox.type) params.set("type", state.botInbox.type);
    if (state.botInbox.status) params.set("status", state.botInbox.status);
    if (state.botInbox.query) params.set("query", state.botInbox.query);
    params.set("page", String(state.botInbox.pagination.page));
    params.set("t", String(Date.now()));
    const result = await apiRequest(`/bot/incoming?${params.toString()}`, { auth: false, cache: "no-store" });
    if (requestId !== botInboxRequestId) return;
    if (!Array.isArray(result.tickets) || !result.pagination) throw new Error("Respons ticket bot dari backend tidak valid.");
    state.botInbox.tickets = result.tickets;
    state.botInbox.pagination = result.pagination;
    state.botInbox.stats = result.stats || { total: 0, byStatus: {}, byType: {}, open: 0 };
    state.botInbox.updatedAt = result.updated_at || "";
    state.botInbox.error = "";
  } catch (error) {
    if (requestId !== botInboxRequestId) return;
    state.botInbox.tickets = [];
    state.botInbox.stats = { total: 0, byStatus: {}, byType: {}, open: 0 };
    state.botInbox.pagination = { page: 1, perPage: 50, totalPages: 1, totalItems: 0 };
    state.botInbox.updatedAt = "";
    state.botInbox.error = error.message;
  } finally {
    if (requestId === botInboxRequestId) {
      state.botInbox.busy = false;
      if (state.view === "bot-inbox") render();
    }
  }
}

async function loadTokenPublic(options = {}) {
  const { silent = false } = options;
  state.tokenPublic.busy = true;
  if (!silent) render();
  try {
    const params = new URLSearchParams({ page: String(state.tokenPublic.page || 1), t: String(Date.now()) });
    if (state.tokenPublic.query) params.set("query", state.tokenPublic.query);
    const result = await apiRequest(`/bot/token-public?${params.toString()}`, { auth: false, cache: "no-store" });
    if (!Array.isArray(result.purchases)) throw new Error("Respons token dari backend tidak valid.");
    state.tokenPublic.purchases = result.purchases;
    state.tokenPublic.pagination = result.pagination || { page: 1, totalPages: 1, totalItems: 0 };
    state.tokenPublic.page = state.tokenPublic.pagination.page || 1;
    state.tokenPublic.summary = result.summary || {};
    state.tokenPublic.balance = result.balance || {};
    state.tokenPublic.error = "";
  } catch (error) {
    state.tokenPublic.error = error.message;
  } finally {
    state.tokenPublic.busy = false;
    if (state.view === "electricity") render();
  }
}

let ticketHistoryTimer = null;
let ticketHistoryLoading = false;
let ticketHistoryFetchSequence = 0;

async function loadTicketHistory({ groups = false } = {}) {
  if (!isAdmin() || ticketHistoryLoading) return;
  ticketHistoryLoading = true;
  const sequence = ++ticketHistoryFetchSequence;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const [history, access] = await Promise.all([
      apiRequest("/bot/ticket-history", { cache: "no-store", signal: controller.signal }),
      groups ? apiRequest("/bot/groups", { cache: "no-store", signal: controller.signal }) : Promise.resolve(null),
    ]);
    if (sequence !== ticketHistoryFetchSequence) return;
    if (!history.job || (groups && !Array.isArray(access.groups))) throw new Error("Respons riwayat ticket tidak valid.");
    state.bot.ticketHistory = history.job;
    if (access) {
      state.bot.whatsappGroups = access.groups;
      state.bot.allowedGroupIds = access.allowed_group_ids || [];
      state.bot.whatsappGroupsFetchedAt = Date.now();
    }
    state.bot.ticketHistoryError = "";
  } catch (error) {
    if (sequence === ticketHistoryFetchSequence) {
      state.bot.ticketHistoryError = error.name === "AbortError"
        ? "Server belum merespons permintaan status. Muat ulang status sebelum memulai lagi."
        : error.message;
    }
  } finally {
    clearTimeout(timeout);
    ticketHistoryLoading = false;
    if (state.view === "bot" && state.bot.tab === "history") render();
    if (ticketHistoryTimer) clearTimeout(ticketHistoryTimer);
    ticketHistoryTimer = null;
    if (state.view === "bot" && state.bot.tab === "history" && state.bot.ticketHistory?.status === "running") {
      ticketHistoryTimer = setTimeout(() => loadTicketHistory(), 3000);
    }
  }
}

async function submitTicketHistory(form) {
  if (!isAdmin() || state.bot.ticketHistoryStarting || state.bot.ticketHistoryConfirming ||
      state.bot.ticketHistory?.status === "running") return;
  const values = Object.fromEntries(new FormData(form));
  state.bot.ticketHistoryDraft = values;
  state.bot.ticketHistoryError = "";
  const invalid = form.querySelector(":invalid");
  if (invalid) {
    const labels = {
      from: "tanggal awal", to: "tanggal akhir",
      source1: "grup sumber 1", source2: "grup sumber 2",
      source3: "grup sumber 3", report: "grup laporan",
    };
    state.bot.ticketHistoryError = `Isi ${labels[invalid.name] || "semua kolom"} dengan benar sebelum melanjutkan.`;
    render();
    return;
  }
  if (values.from > values.to) {
    state.bot.ticketHistoryError = "Tanggal awal tidak boleh setelah tanggal akhir.";
    render();
    return;
  }
  if (new Set([values.source1, values.source2, values.source3, values.report]).size !== 4) {
    state.bot.ticketHistoryError = "Pilih tiga grup sumber dan satu grup laporan yang berbeda.";
    render();
    return;
  }
  state.bot.ticketHistoryConfirming = true;
  render();
}

async function startTicketHistory() {
  if (!isAdmin() || !state.bot.ticketHistoryConfirming || state.bot.ticketHistoryStarting) return;
  const values = state.bot.ticketHistoryDraft;
  state.bot.ticketHistoryConfirming = false;
  state.bot.ticketHistoryStarting = true;
  state.bot.ticketHistoryStartingSlow = false;
  state.bot.ticketHistoryError = "";
  ticketHistoryFetchSequence += 1;
  const slowTimer = setTimeout(() => {
    if (!state.bot.ticketHistoryStarting) return;
    state.bot.ticketHistoryStartingSlow = true;
    if (state.view === "bot" && state.bot.tab === "history") render();
  }, 15_000);
  render();
  try {
    const result = await apiRequest("/bot/ticket-history", {
      method: "POST",
      body: JSON.stringify({
        from: values.from,
        to: values.to,
        source_group_ids: [values.source1, values.source2, values.source3],
        report_group_id: values.report,
      }),
    });
    if (!result.job) throw new Error("Respons pemulihan ticket tidak valid.");
    state.bot.ticketHistory = result.job;
  } catch (error) {
    state.bot.ticketHistoryError = `${error.message}. Status proses mungkin belum pasti; muat status sebelum mencoba lagi.`;
  } finally {
    clearTimeout(slowTimer);
    state.bot.ticketHistoryStarting = false;
    state.bot.ticketHistoryStartingSlow = false;
  }
  if (state.view === "bot" && state.bot.tab === "history") render();
  if (state.bot.ticketHistory?.status === "running") loadTicketHistory();
}

async function loadBotData(options = {}) {
  const { silent = false } = options;
  const previousData = silent
    ? JSON.stringify({
        tickets: state.bot.tickets,
        ticketPagination: state.bot.ticketPagination,
        tokenPurchases: state.bot.tokenPurchases,
        tokenPurchasePagination: state.bot.tokenPurchasePagination,
        tokenPurchaseSummary: state.bot.tokenPurchaseSummary,
        tokenBalance: state.bot.tokenBalance,
        stats: state.bot.stats,
        logs: state.bot.logs,
        settings: state.bot.settings,
        schedules: state.bot.schedules,
        scheduleRuns: state.bot.scheduleRuns,
        scheduleGroups: state.bot.scheduleGroups,
        whatsappGroups: state.bot.whatsappGroups,
        allowedGroupIds: state.bot.allowedGroupIds,
        error: state.bot.error,
      })
    : "";
  let statusChanged = false;
  if (!silent) {
    state.bot.busy = true;
    render();
  }
  const loadTicketPage = state.bot.tab === "tickets";
  const loadDashboardOverview = state.bot.tab === "dashboard" && isAdmin();
  const loadTokenPurchases = isAdmin() && (state.bot.tab === "tokens" || loadDashboardOverview);
  const loadStats = state.bot.tab === "dashboard";
  const loadSchedules = isAdmin() && (state.bot.tab === "schedules" || loadDashboardOverview);
  const loadManagedGroups = isAdmin() && (state.bot.tab === "groups" || state.bot.tab === "tokens" || loadDashboardOverview) &&
    Date.now() - Number(state.bot.whatsappGroupsFetchedAt || 0) > 5 * 60 * 1000;
  const loadScheduleGroups =
    loadSchedules &&
    state.bot.tab === "schedules" &&
    Date.now() - Number(state.bot.scheduleGroupsFetchedAt || 0) > 5 * 60 * 1000;
  const ticketRequestId = ++botTicketFetchSequence;
  const tokenPurchaseRequestId = ++botTokenPurchaseFetchSequence;
  const ticketParams = new URLSearchParams({
    page: String(state.bot.ticketPage || 1),
  });
  const searchQuery = String(state.bot.query || "").trim();
  if (searchQuery) ticketParams.set("query", searchQuery);
  if (state.bot.statusFilter) ticketParams.set("status", state.bot.statusFilter);
  if (state.bot.typeFilter) ticketParams.set("type", state.bot.typeFilter);
  const tokenPurchaseParams = new URLSearchParams({
    page: String(state.bot.tokenPurchasePage || 1),
  });
  const tokenPurchaseQuery = String(state.bot.tokenPurchaseQuery || "").trim();
  if (tokenPurchaseQuery) tokenPurchaseParams.set("query", tokenPurchaseQuery);
  try {
    const results = await Promise.allSettled([
      apiRequest("/bot/status", { cache: "no-store" }),
      loadTicketPage
        ? apiRequest(`/bot/tickets?${ticketParams.toString()}`, { cache: "no-store" })
        : Promise.resolve({ skipped: true }),
      loadStats
        ? apiRequest("/bot/stats", { cache: "no-store" })
        : Promise.resolve({ skipped: true }),
      apiRequest("/bot/logs?limit=200", { cache: "no-store" }),
      apiRequest("/bot/settings", { cache: "no-store" }),
      loadSchedules
        ? apiRequest("/bot/schedules", { cache: "no-store" })
        : Promise.resolve({ skipped: true }),
      loadScheduleGroups
        ? apiRequest("/bot/schedule-groups", { cache: "no-store" })
        : Promise.resolve({ skipped: true }),
      loadManagedGroups
        ? apiRequest("/bot/groups", { cache: "no-store" })
        : Promise.resolve({ skipped: true }),
      loadTokenPurchases
        ? apiRequest(`/bot/token-purchases?${tokenPurchaseParams.toString()}`, { cache: "no-store" })
        : Promise.resolve({ skipped: true }),
    ]);
    const errors = [];
    const [status, tickets, stats, logs, settings, schedules, scheduleGroups, managedGroups, tokenPurchaseResult] = results;
    if (status.status === "fulfilled") {
      statusChanged = !sameBotStatus(state.bot.status, status.value);
      state.bot.status = status.value;
    } else {
      const nextStatus = { ...defaultState.bot.status, last_error: status.reason.message };
      statusChanged = !sameBotStatus(state.bot.status, nextStatus);
      state.bot.status = nextStatus;
      errors.push(status.reason.message);
    }
    if (
      loadTicketPage &&
      ticketRequestId === botTicketFetchSequence &&
      tickets.status === "fulfilled" &&
      Array.isArray(tickets.value.tickets) &&
      tickets.value.pagination
    ) {
      state.bot.tickets = tickets.value.tickets;
      state.bot.ticketPagination = tickets.value.pagination;
      state.bot.ticketPage = tickets.value.pagination.page || state.bot.ticketPage;
    } else if (loadTicketPage && ticketRequestId === botTicketFetchSequence && tickets.status === "rejected") {
      errors.push(tickets.reason.message);
    } else if (
      loadTicketPage &&
      ticketRequestId === botTicketFetchSequence &&
      tickets.status === "fulfilled" &&
      !tickets.value.skipped
    ) {
      errors.push("Respons ticket bot dari backend tidak valid.");
    }
    if (loadStats && stats.status === "fulfilled" && stats.value.stats) {
      state.bot.stats = stats.value.stats;
    } else if (loadStats && stats.status === "rejected") {
      errors.push(stats.reason.message);
    } else if (loadStats && stats.status === "fulfilled" && !stats.value.skipped) {
      errors.push("Respons statistik ticket bot dari backend tidak valid.");
    }
    if (logs.status === "fulfilled" && Array.isArray(logs.value.logs)) {
      state.bot.logs = logs.value.logs;
    } else {
      state.bot.logs = [];
      errors.push(logs.status === "rejected" ? logs.reason.message : "Respons log bot dari backend tidak valid.");
    }
    if (settings.status === "fulfilled" && settings.value.settings && typeof settings.value.settings === "object") {
      state.bot.settings = settings.value.settings;
    } else {
      state.bot.settings = {};
      errors.push(settings.status === "rejected" ? settings.reason.message : "Respons pengaturan bot dari backend tidak valid.");
    }
    if (loadSchedules && schedules.status === "fulfilled") {
      if (Array.isArray(schedules.value.schedules) && Array.isArray(schedules.value.runs)) {
        state.bot.schedules = schedules.value.schedules;
        state.bot.scheduleRuns = schedules.value.runs;
      } else {
        errors.push("Respons jadwal bot dari backend tidak valid.");
      }
    } else if (loadSchedules && schedules.status === "rejected") {
      errors.push(schedules.reason.message);
    }
    if (loadScheduleGroups && scheduleGroups.status === "fulfilled") {
      if (Array.isArray(scheduleGroups.value.groups)) {
        state.bot.scheduleGroups = scheduleGroups.value.groups;
        state.bot.scheduleGroupsFetchedAt = Date.now();
      } else {
        errors.push("Respons grup WhatsApp dari backend tidak valid.");
      }
    } else if (loadScheduleGroups && scheduleGroups.status === "rejected") {
      state.bot.scheduleGroups = [];
      state.bot.scheduleGroupsFetchedAt = Date.now();
      errors.push(scheduleGroups.reason.message);
    }
    if (loadManagedGroups && managedGroups.status === "fulfilled") {
      if (Array.isArray(managedGroups.value.groups) && Array.isArray(managedGroups.value.allowed_group_ids)) {
        state.bot.whatsappGroups = managedGroups.value.groups;
        state.bot.allowedGroupIds = managedGroups.value.allowed_group_ids;
        state.bot.whatsappGroupsFetchedAt = Date.now();
      } else {
        errors.push("Respons allowlist grup WhatsApp dari backend tidak valid.");
      }
    } else if (loadManagedGroups && managedGroups.status === "rejected") {
      state.bot.whatsappGroups = [];
      state.bot.allowedGroupIds = [];
      state.bot.whatsappGroupsFetchedAt = Date.now();
      errors.push(managedGroups.reason.message);
    }
    if (
      loadTokenPurchases &&
      tokenPurchaseRequestId === botTokenPurchaseFetchSequence &&
      tokenPurchaseResult.status === "fulfilled" &&
      Array.isArray(tokenPurchaseResult.value.purchases) &&
      tokenPurchaseResult.value.pagination &&
      tokenPurchaseResult.value.summary &&
      tokenPurchaseResult.value.balance
    ) {
      state.bot.tokenPurchases = tokenPurchaseResult.value.purchases;
      state.bot.tokenPurchasePagination = tokenPurchaseResult.value.pagination;
      state.bot.tokenPurchasePage = tokenPurchaseResult.value.pagination.page || state.bot.tokenPurchasePage;
      state.bot.tokenPurchaseSummary = tokenPurchaseResult.value.summary;
      state.bot.tokenBalance = tokenPurchaseResult.value.balance;
    } else if (
      loadTokenPurchases &&
      tokenPurchaseRequestId === botTokenPurchaseFetchSequence &&
      tokenPurchaseResult.status === "rejected"
    ) {
      errors.push(tokenPurchaseResult.reason.message);
    } else if (
      loadTokenPurchases &&
      tokenPurchaseRequestId === botTokenPurchaseFetchSequence &&
      tokenPurchaseResult.status === "fulfilled" &&
      !tokenPurchaseResult.value?.skipped
    ) {
      errors.push("Respons data pembelian token dari backend tidak valid.");
    }
    state.bot.error = errors.join(" · ");
    loadBotTokenAlert();
  } finally {
    state.bot.busy = false;
    const dataChanged = !silent || previousData !== JSON.stringify({
      tickets: state.bot.tickets,
      ticketPagination: state.bot.ticketPagination,
      tokenPurchases: state.bot.tokenPurchases,
      tokenPurchasePagination: state.bot.tokenPurchasePagination,
      tokenPurchaseSummary: state.bot.tokenPurchaseSummary,
      tokenBalance: state.bot.tokenBalance,
      stats: state.bot.stats,
      logs: state.bot.logs,
      settings: state.bot.settings,
      schedules: state.bot.schedules,
      scheduleRuns: state.bot.scheduleRuns,
      scheduleGroups: state.bot.scheduleGroups,
      whatsappGroups: state.bot.whatsappGroups,
      allowedGroupIds: state.bot.allowedGroupIds,
      error: state.bot.error,
    });
    if (state.view === "bot") {
      if (statusChanged) renderBotPollingStatus();
      if (dataChanged) {
        if (["dashboard", "groups", "schedules", "tokens"].includes(state.bot.tab)) render();
        else renderBotPollingData();
      }
    }
  }
}

async function downloadBotTicketsExcel(button) {
  if (!button || button.disabled) return;
  const originalLabel = button.innerHTML;
  button.disabled = true;
  button.textContent = "Menyiapkan laporan...";
  try {
    const params = new URLSearchParams();
    const query = String(state.bot.query || "").trim();
    if (query) params.set("query", query);
    if (state.bot.statusFilter) params.set("status", state.bot.statusFilter);
    if (state.bot.typeFilter) params.set("type", state.bot.typeFilter);

    const result = await apiRequest(`/bot/tickets/export?${params.toString()}`, { cache: "no-store" });
    if (!Array.isArray(result.tickets)) {
      throw new Error("Respons laporan ticket dari backend tidak valid.");
    }

    const reportPhotos = botTicketReportPhotos(result.tickets);
    const photoRows = [[
      "ID Ticket",
      "Jenis Dokumentasi",
      "Catatan / Progress",
      "Pelapor / Teknisi",
      "Tanggal",
      "Link Asli",
      "Foto (tertanam)",
    ]];
    const images = [];
    for (const [index, photo] of reportPhotos.entries()) {
      button.textContent = `Memuat foto ${index + 1}/${reportPhotos.length}...`;
      if (isTicketVideoUrl(photo.url)) {
        photoRows.push([
          photo.ticketId,
          `${photo.kind} (video)`,
          photo.note,
          photo.author,
          photo.createdAt,
          new URL(photo.url, window.location.origin).href,
          "Video - buka link",
        ]);
        continue;
      }
      const bytes = await fetchTicketReportPhoto(photo.ticketId, photo.url);
      const row = photoRows.length + 1;
      photoRows.push([
        photo.ticketId,
        photo.kind,
        photo.note,
        photo.author,
        photo.createdAt,
        photo.url,
        "Foto tertanam",
      ]);
      images.push({
        ...bytes,
        row,
        column: 6,
        description: `${photo.ticketId} - ${photo.kind}`,
      });
    }

    const blob = makeXlsxBlob(
      botTicketReportRows(result.tickets),
      [18, 16, 16, 12, 48, 24, 18, 28, 20, 20, 20, 20, 40, 60, 55, 60],
      {
        sheetName: "Laporan Ticket",
        documentationSheet: {
          name: "Dokumentasi Foto",
          rows: photoRows,
          widths: [20, 24, 48, 24, 22, 55, 26],
          images,
        },
      },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `laporan-ticket-${localDateStamp()}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    addLog("bot", "Laporan ticket diekspor", `${result.tickets.length} ticket`);
  } catch (error) {
    addLog("bot-error", "Unduh laporan ticket gagal", error.message);
    window.alert(`Unduh laporan ticket gagal: ${error.message}`);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.innerHTML = originalLabel;
    }
  }
}

async function downloadBotTokenPurchasesExcel(button) {
  if (!button || button.disabled) return;
  const originalLabel = button.innerHTML;
  button.disabled = true;
  button.textContent = "Menyiapkan laporan...";
  try {
    const params = new URLSearchParams();
    const query = String(state.bot.tokenPurchaseQuery || "").trim();
    if (query) params.set("query", query);
    const queryString = params.toString();
    const result = await apiRequest(`/bot/token-purchases/export${queryString ? `?${queryString}` : ""}`, {
      cache: "no-store",
    });
    if (!Array.isArray(result.purchases)) throw new Error("Respons laporan pembelian token tidak valid.");
    const purchases = [...result.purchases].sort(
      (a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0),
    );
    const costOf = (purchase) => (Number(purchase.amount) || 0) + (Number(purchase.admin_fee) || 0);
    const currentBalance = Number(state.bot.tokenBalance?.balance);
    // Saldo per transaksi = saldo sekarang + pengeluaran setelahnya; hanya akurat bila semua transaksi diekspor.
    const canComputeBalance = !query && Number.isFinite(currentBalance);
    let laterSpending = 0;
    const balanceAfter = new Array(purchases.length).fill("");
    if (canComputeBalance) {
      for (let index = purchases.length - 1; index >= 0; index -= 1) {
        balanceAfter[index] = currentBalance + laterSpending;
        laterSpending += costOf(purchases[index]);
      }
    }
    const rows = [
      ["Tanggal", "Ruangan", "Nominal (Rp)", "Biaya admin (Rp)", "Pengeluaran (Rp)", "Saldo setelah transaksi (Rp)", "Keperluan", "Foto bukti", "Pengirim", "No. HP", "Grup"],
    ];
    const images = [];
    for (const [index, purchase] of purchases.entries()) {
      const date = new Date(purchase.created_at || "");
      const timestamp = Number.isNaN(date.getTime())
        ? (purchase.created_at || "")
        : date.toLocaleString("id-ID", { timeZone: "Asia/Makassar" });
      rows.push([
        timestamp,
        purchase.room_name || "",
        Number(purchase.amount) || 0,
        Number(purchase.admin_fee) || 0,
        costOf(purchase),
        balanceAfter[index],
        purchase.purpose || "",
        purchase.photo_url ? "" : "-",
        purchase.sender || "",
        purchase.sender_phone || "",
        purchase.group_name || "",
      ]);
      if (purchase.photo_url) {
        button.textContent = `Memuat foto ${index + 1}/${purchases.length}...`;
        const photoParams = new URLSearchParams({ id: purchase.id });
        const photoResponse = await fetch(`${API_BASE_URL}/api/bot/token-purchases/photo?${photoParams}`, {
          headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
        });
        if (!photoResponse.ok) throw new Error(`Foto bukti transaksi ${purchase.room_name || index + 1} gagal dimuat (HTTP ${photoResponse.status}).`);
        const bytes = await reportImageFromBlob(await photoResponse.blob(), `transaksi ${purchase.room_name || index + 1}`);
        images.push({ ...bytes, row: rows.length, column: 7, description: `Bukti ${purchase.room_name || ""}` });
      }
    }
    const totalSpending = purchases.reduce((sum, purchase) => sum + costOf(purchase), 0);
    rows.push(
      [],
      ["Total pengeluaran", "", "", "", totalSpending],
      ["Sisa saldo saat ini", "", "", "", "", Number.isFinite(currentBalance) ? currentBalance : ""],
    );
    const blob = makeXlsxBlob(rows, [24, 24, 16, 16, 18, 24, 40, 24, 24, 20, 32], {
      sheetName: "Pembelian Token",
      images,
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `laporan-pembelian-token-${localDateStamp()}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    addLog("bot", "Laporan pembelian token diekspor", `${result.purchases.length} transaksi`);
  } catch (error) {
    addLog("bot-error", "Unduh laporan pembelian token gagal", error.message);
    window.alert(`Unduh laporan pembelian token gagal: ${error.message}`);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.innerHTML = originalLabel;
    }
  }
}

async function downloadBotTokenPurchasesPdf(button) {
  if (!button || button.disabled) return;
  const label = button.innerHTML;
  button.disabled = true;
  button.textContent = "Menyiapkan PDF...";
  try {
    const params = new URLSearchParams();
    const query = String(state.bot.tokenPurchaseQuery || "").trim();
    if (query) params.set("query", query);
    const result = await apiRequest(`/bot/token-purchases/export${params.toString() ? `?${params}` : ""}`, { cache: "no-store" });
    if (!Array.isArray(result.purchases)) throw new Error("Respons laporan token tidak valid.");
    const { createTokenPurchasesPdf } = await import("./features/tokenPdf.js");
    const bytes = await createTokenPurchasesPdf(result.purchases, async (purchase) => {
      button.textContent = `Memuat bukti ${purchase.room_name || ""}...`;
      const photoParams = new URLSearchParams({ id: purchase.id });
      const response = await fetch(`${API_BASE_URL}/api/bot/token-purchases/photo?${photoParams}`, {
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      });
      if (!response.ok) throw new Error(`Foto bukti ${purchase.room_name || purchase.id} gagal dimuat (HTTP ${response.status}).`);
      return response.blob();
    });
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `laporan-pembelian-token-${localDateStamp()}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    addLog("bot", "PDF pembelian token diekspor", `${result.purchases.length} transaksi`);
  } catch (error) {
    addLog("bot-error", "Unduh PDF token gagal", error.message);
    window.alert(`Unduh PDF token gagal: ${error.message}`);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.innerHTML = label;
    }
  }
}

async function fetchTicketReportPhoto(ticketId, photoUrl) {
  const params = new URLSearchParams({ ticket_id: ticketId, url: photoUrl });
  const response = await fetch(`${API_BASE_URL}/api/bot/tickets/photo?${params}`, {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || `Gagal mengunduh foto dokumentasi (HTTP ${response.status}).`);
  }

  const source = await response.blob();
  return reportImageFromBlob(source, `ticket ${ticketId}`);
}

async function reportImageFromBlob(source, label) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(source);
    const scale = Math.min(1, 1200 / bitmap.width, 900 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const displayScale = Math.min(1, 150 / width, 100 / height);
    const displayWidth = Math.max(1, Math.round(width * displayScale));
    const displayHeight = Math.max(1, Math.round(height * displayScale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Browser tidak dapat memproses foto dokumentasi.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const jpeg = await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Foto dokumentasi gagal dikonversi untuk laporan Excel."));
      }, "image/jpeg", 0.82);
    });
    return {
      bytes: new Uint8Array(await jpeg.arrayBuffer()),
      widthPx: displayWidth,
      heightPx: displayHeight,
    };
  } catch (error) {
    if (error instanceof Error && error.message.includes("Foto dokumentasi")) throw error;
    throw new Error(`Foto dokumentasi tidak dapat diproses untuk ${label}.`, { cause: error });
  } finally {
    bitmap?.close();
  }
}

async function runBotSessionAction(action) {
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest(`/bot/session/${action}`, { method: "POST", body: JSON.stringify({}) });
    if (result.ok === false) throw new Error(result.error || `Aksi "${action}" gagal.`);
    state.bot.status = { ...state.bot.status, ...result };
    if (["FAILED", "UNAVAILABLE"].includes(result.state)) {
      state.bot.error = result.last_error || `Koneksi WhatsApp gagal (${result.state}).`;
    } else {
      if (action === "reset" && result.state === "AUTH_REQUIRED") {
        state.bot.notice = "Sesi lama di server sudah dihapus. Pindai QR baru untuk menautkan WhatsApp.";
      } else if (action === "start" && result.state === "AUTH_REQUIRED") {
        state.bot.notice = "QR WhatsApp siap dipindai dari HP.";
      } else {
        state.bot.notice = `Aksi "${action}" selesai.`;
      }
    }
    addLog("bot", `Sesi bot: ${action}`, result?.state || "");
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
    await loadBotData({ silent: true });
  }
}

async function loadBotStatus() {
  if (botStatusPollInFlight) return;
  botStatusPollInFlight = true;
  let statusChanged = false;
  try {
    const nextStatus = await apiRequest("/bot/status", { cache: "no-store" });
    statusChanged = !sameBotStatus(state.bot.status, nextStatus);
    state.bot.status = nextStatus;
  } catch (error) {
    const nextStatus = { ...defaultState.bot.status, last_error: error.message };
    statusChanged = !sameBotStatus(state.bot.status, nextStatus);
    state.bot.status = nextStatus;
  } finally {
    botStatusPollInFlight = false;
    if (state.view === "bot" && statusChanged) renderBotPollingStatus();
  }
}

function stopBotEventStream() {
  if (botEventReconnectTimer) {
    clearTimeout(botEventReconnectTimer);
    botEventReconnectTimer = null;
  }
  if (botEventController) {
    botEventController.abort();
    botEventController = null;
  }
}

async function startBotEventStream() {
  stopBotEventStream();
  if (!authToken) return;

  const controller = new AbortController();
  botEventController = controller;
  let reader = null;
  try {
    const response = await fetch(`${API_BASE_URL}/api/bot/events`, {
      headers: {
        Accept: "text/event-stream",
        Authorization: `Bearer ${authToken}`,
      },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `HTTP ${response.status}`);
    }
    if (!response.body) throw new Error("Stream status WhatsApp tidak tersedia.");

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || "";
      if (frames.some((frame) => frame.split(/\r?\n/).some((line) => line.startsWith("data:")))) {
        void loadBotStatus();
      }
    }
    if (!controller.signal.aborted && state.view === "bot") {
      botEventReconnectTimer = setTimeout(() => startBotEventStream(), 5000);
    }
  } catch (error) {
    if (!controller.signal.aborted && state.view === "bot") {
      state.bot.error = `Realtime status WhatsApp terputus; polling tetap aktif. ${error.message}`;
      renderBotPollingFeedback();
      botEventReconnectTimer = setTimeout(() => startBotEventStream(), 5000);
    }
  } finally {
    reader?.releaseLock();
    if (botEventController === controller) botEventController = null;
  }
}

function applyBotTicketFilters() {
  const list = document.querySelector("[data-bot-ticket-list]");
  if (!list) return;

  const terms = normalizeBotSearchText(state.bot.query).split(/\s+/).filter(Boolean);
  const statusFilter = state.bot.statusFilter || "";
  const typeFilter = state.bot.typeFilter || "";
  let visibleCount = 0;

  list.querySelectorAll("[data-bot-search-text]").forEach((ticket) => {
    const matches =
      (!statusFilter || ticket.dataset.botSearchStatus === statusFilter) &&
      (!typeFilter || ticket.dataset.botSearchType === typeFilter) &&
      terms.every((term) => (ticket.dataset.botSearchText || "").includes(term));
    ticket.style.display = matches ? "" : "none";
    if (matches) visibleCount += 1;
  });

  const count = document.querySelector("[data-bot-ticket-count]");
  if (count) count.textContent = `${visibleCount} dari ${count.dataset.total || "0"} ticket`;
  const empty = document.querySelector("[data-bot-ticket-empty]");
  if (empty) empty.style.display = visibleCount ? "none" : "";
  updateBotTicketSelectionUI();
}

function updateBotTicketSelectionUI() {
  const list = document.querySelector("[data-bot-ticket-list]");
  const selectedIds = new Set(state.bot.selectedTicketIds || []);
  list?.querySelectorAll("[data-bot-ticket-select]").forEach((input) => {
    input.checked = selectedIds.has(input.dataset.botTicketSelect || "");
  });

  const rows = [...(list?.querySelectorAll("[data-bot-search-text]") || [])];
  const visibleIds = rows
    .filter((row) => row.style.display !== "none")
    .map((row) => row.dataset.botTicketRow)
    .filter(Boolean);
  const selectedVisible = visibleIds.filter((id) => selectedIds.has(id)).length;
  const selectVisible = document.querySelector("[data-bot-ticket-select-visible]");
  if (selectVisible) {
    selectVisible.checked = visibleIds.length > 0 && selectedVisible === visibleIds.length;
    selectVisible.indeterminate = selectedVisible > 0 && selectedVisible < visibleIds.length;
    selectVisible.disabled = visibleIds.length === 0;
  }

  const deleteButton = document.querySelector("[data-bot-ticket-delete-selected]");
  if (deleteButton) {
    deleteButton.disabled = selectedIds.size === 0 || state.bot.busy;
    const label = deleteButton.querySelector("[data-bot-ticket-delete-label]");
    if (label) label.textContent = `Hapus terpilih (${selectedIds.size})`;
  }
}

function toggleBotTicketSelection(ticketId, selected) {
  const selectedIds = new Set(state.bot.selectedTicketIds || []);
  if (selected) selectedIds.add(ticketId);
  else selectedIds.delete(ticketId);
  state.bot.selectedTicketIds = [...selectedIds];
  updateBotTicketSelectionUI();
}

function selectVisibleBotTickets(selected) {
  const list = document.querySelector("[data-bot-ticket-list]");
  const visibleIds = [...(list?.querySelectorAll("[data-bot-search-text]") || [])]
    .filter((row) => row.style.display !== "none")
    .map((row) => row.dataset.botTicketRow)
    .filter(Boolean);
  const selectedIds = new Set(state.bot.selectedTicketIds || []);
  for (const id of visibleIds) {
    if (selected) selectedIds.add(id);
    else selectedIds.delete(id);
  }
  state.bot.selectedTicketIds = [...selectedIds];
  updateBotTicketSelectionUI();
}

async function deleteSelectedBotTickets() {
  if (!isAdmin()) return;
  const ticketIds = [...new Set(state.bot.selectedTicketIds || [])];
  if (!ticketIds.length) return;

  const confirmation = ticketIds.length === 1
    ? `Hapus ticket ${ticketIds[0]} secara permanen? Tindakan ini tidak dapat dibatalkan.`
    : `Hapus ${ticketIds.length} ticket terpilih secara permanen? Tindakan ini tidak dapat dibatalkan.`;
  if (!window.confirm(confirmation)) return;

  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();

  const deletedIds = [];
  const failures = [];
  for (const ticketId of ticketIds) {
    try {
      await apiRequest(`/bot/tickets/${encodeURIComponent(ticketId)}`, { method: "DELETE" });
      deletedIds.push(ticketId);
    } catch (error) {
      failures.push(`${ticketId}: ${error.message}`);
    }
  }

  state.bot.selectedTicketIds = ticketIds.filter((ticketId) => !deletedIds.includes(ticketId));
  if (deletedIds.length) addLog("bot", "Ticket bot dihapus", deletedIds.join(", "));
  await loadBotData({ silent: true });

  if (deletedIds.length) {
    state.bot.notice = `${deletedIds.length} ticket berhasil dihapus.`;
  }
  if (failures.length) {
    state.bot.error = [state.bot.error, `Gagal menghapus: ${failures.join(" · ")}`].filter(Boolean).join(" · ");
  }
  render();
}

async function saveBotTicket(ticketId) {
  const row = document.querySelector(`[data-bot-ticket-row="${CSS.escape(ticketId)}"]`);
  const statusSelect = row?.querySelector("[data-bot-ticket-status]");
  const picInput = row?.querySelector("[data-bot-ticket-pic]");
  const noteInput = row?.querySelector("[data-bot-ticket-note]");
  const mediaInput = row?.querySelector("[data-bot-ticket-media]");
  const button = row?.querySelector("[data-bot-ticket-save]");
  const message = row?.querySelector("[data-bot-ticket-save-message]");
  if (!statusSelect || !picInput || !noteInput || !mediaInput || !button || !message || button.disabled) return;
  const files = [...mediaInput.files];
  const controls = [statusSelect, picInput, noteInput, mediaInput, button];
  controls.forEach((control) => { control.disabled = true; });
  message.textContent = "Menyimpan ticket dan memproses dokumentasi...";
  try {
    const extensions = {
      jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
      mp4: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp",
      webm: "video/webm", mkv: "video/x-matroska",
    };
    const allowed = new Set(Object.values(extensions));
    if (files.length > 20 || files.reduce((total, file) => total + file.size, 0) > 64 * 1024 * 1024) {
      throw new Error("Maksimal 20 lampiran dan total 64 MB per penyimpanan.");
    }
    const media = [];
    let videos = 0;
    for (const file of files) {
      const extension = file.name.split(".").pop().toLowerCase();
      const type = String(file.type || extensions[extension] || "").toLowerCase();
      if (!allowed.has(type) || !file.size) throw new Error(`Format lampiran ${file.name} tidak didukung.`);
      if (type.startsWith("image/") && file.size > 8 * 1024 * 1024) {
        throw new Error(`Foto ${file.name} melebihi 8 MB.`);
      }
      if (type.startsWith("video/") && ++videos > 1) {
        throw new Error("Maksimal satu video setiap penyimpanan.");
      }
      media.push({ type, data: await fileToBase64(file) });
    }
    await apiRequest("/bot/tickets/dashboard-update", {
      method: "POST",
      body: JSON.stringify({
        ticketId,
        status: statusSelect.value,
        expectedStatus: row.dataset.botOriginalStatus,
        pic: picInput.value,
        note: noteInput.value,
        media,
      }),
    });
    row.dataset.botOriginalStatus = statusSelect.value;
    picInput.defaultValue = picInput.value;
    noteInput.value = "";
    mediaInput.value = "";
    message.textContent = "Ticket berhasil diperbarui.";
    addLog("bot", "Ticket bot diperbarui", ticketId);
    button.blur();
    controls.forEach((control) => { control.disabled = false; });
    await loadBotData({ silent: true });
  } catch (error) {
    message.textContent = `${error.message} Periksa riwayat sebelum mencoba lagi jika hasil penyimpanan belum pasti.`;
  } finally {
    controls.forEach((control) => { control.disabled = false; });
  }
}

async function saveBotSettingsFromForm(form) {
  const read = (key, fallback = "") => {
    const field = form.querySelector(`[data-bot-setting="${key}"]`);
    if (!field) return fallback;
    if (field.type === "checkbox") return field.checked;
    return field.value;
  };
  const settings = {
    enabled: read("enabled", true),
    groupOnly: read("groupOnly", true),
    mentionSender: read("mentionSender", true),
    autoReplyEnabled: read("autoReplyEnabled", true),
    dailySummaryEnabled: read("dailySummaryEnabled", true),
    prefix: String(read("prefix", "#")),
    reportGroupId: String(read("reportGroupId", "")),
    dailySummaryHour: Number(read("dailySummaryHour", 18)),
    dailySummaryMinute: Number(read("dailySummaryMinute", 0)),
    autoReplyText: String(read("autoReplyText", "")),
    dedupeRetentionDays: Number(read("dedupeRetentionDays", 30)),
  };
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest("/bot/settings", { method: "PUT", body: JSON.stringify({ settings }) });
    state.bot.settings = result.settings || settings;
    state.bot.notice = "Pengaturan bot disimpan.";
    addLog("bot", "Pengaturan bot disimpan", "");
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
  }
}

async function scanGoogleNestDevices() {
  if (state.bot.googleNestScanBusy) return;
  state.bot.googleNestScanBusy = true;
  state.bot.googleNestScanError = "";
  state.bot.googleNestDevices = [];
  render();
  try {
    const result = await apiRequest("/bot/google-nest/devices");
    if (!Array.isArray(result.devices)) {
      throw new Error("Respons scanner Google Nest tidak valid.");
    }
    state.bot.googleNestDevices = result.devices.filter((device) =>
      device &&
      typeof device.name === "string" &&
      typeof device.address === "string" &&
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(device.address),
    );
    state.bot.googleNestScannedAt = new Date().toISOString();
    if (state.bot.googleNestDevices.length === 0) {
      state.bot.notice = "Pemindaian selesai, tetapi tidak menemukan perangkat Google Cast.";
    }
  } catch (error) {
    state.bot.googleNestScanError = error.message;
  } finally {
    state.bot.googleNestScanBusy = false;
    render();
  }
}

async function saveGoogleNestIp(ip) {
  if (state.bot.busy) return;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest("/bot/settings", {
      method: "PUT",
      body: JSON.stringify({ settings: { googleNestIp: ip } }),
    });
    if (typeof result.settings?.googleNestIp !== "string") {
      throw new Error("Respons pengaturan Google Nest tidak valid.");
    }
    state.bot.settings = { ...state.bot.settings, ...result.settings };
    state.bot.notice = ip
      ? `Google Nest ${ip} dipilih untuk pengumuman ticket.`
      : "Pengumuman Google Nest dinonaktifkan.";
    addLog("bot", ip ? "Speaker Google Nest dipilih" : "Speaker Google Nest dinonaktifkan", ip);
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
  }
}

async function submitBotTokenBalance(endpoint, payload, amount, actionLabel) {
  if (state.bot.balanceSaving) return;
  state.bot.balanceSaving = true;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest(endpoint, {
      method: endpoint.endsWith("/topup") ? "POST" : "PUT",
      body: JSON.stringify(payload),
    });
    if (!result.balance || !Number.isSafeInteger(result.balance.balance)) {
      throw new Error("Respons balance token dari backend tidak valid.");
    }
    botTokenPurchaseFetchSequence += 1;
    state.bot.tokenBalance = result.balance;
    state.bot.tokenBalanceDraft = null;
    state.bot.notice = `${actionLabel} berhasil disimpan.`;
    addLog("bot", actionLabel, `Rp${new Intl.NumberFormat("id-ID").format(amount)}`);
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.balanceSaving = false;
    state.bot.busy = false;
    render();
  }
}

function tokenPurchaseDateInput(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Makassar", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(date).replace(" ", "T");
}

function openBotTokenPurchaseForm(purchase = null) {
  if (!isAdmin() || state.bot.tokenPurchaseSaving) return;
  const date = tokenPurchaseDateInput(purchase?.created_at || new Date());
  state.bot.tokenPurchaseDraft = {
    id: purchase?.id || "",
    room_name: purchase?.room_name || "",
    amount: purchase?.amount ?? "",
    admin_fee: purchase ? (purchase.admin_fee ?? 0) : (state.bot.tokenBalance?.admin_fee ?? 0),
    purpose: purchase?.purpose || "",
    date,
    originalDate: date,
    hasPhoto: Boolean(purchase?.photo_url),
    expected: purchase ? {
      room_name: String(purchase.room_name || ""),
      amount: Number(purchase.amount),
      admin_fee: Number(purchase.admin_fee || 0),
      purpose: String(purchase.purpose || ""),
      created_at: String(purchase.created_at || ""),
      photo: String((Array.isArray(purchase.photo) ? purchase.photo[0] : purchase.photo) || ""),
    } : null,
    photo: null,
  };
  state.bot.error = "";
  state.bot.notice = "";
  state.bot.tokenPurchaseError = "";
  state.bot.tokenPurchaseNotice = "";
  render();
  document.querySelector("[data-bot-token-purchase-form]")?.scrollIntoView({ block: "nearest" });
}

function readBotTokenPurchaseDraft(form) {
  const draft = state.bot.tokenPurchaseDraft;
  if (!draft) return;
  for (const name of ["room_name", "amount", "admin_fee", "purpose", "date"]) {
    draft[name] = form.elements.namedItem(name)?.value ?? "";
  }
}

async function saveBotTokenPurchaseFromForm(form) {
  if (!isAdmin() || state.bot.tokenPurchaseSaving || !state.bot.tokenPurchaseDraft) return;
  readBotTokenPurchaseDraft(form);
  const draft = state.bot.tokenPurchaseDraft;
  state.bot.tokenPurchaseSaving = true;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  state.bot.tokenPurchaseError = "";
  state.bot.tokenPurchaseNotice = "";
  render();
  try {
    const body = {
      room_name: draft.room_name,
      amount: draft.amount,
      admin_fee: draft.admin_fee,
      purpose: draft.purpose,
    };
    if (!draft.id || draft.date !== draft.originalDate) {
      body.created_at = parseScheduleStart(draft.date, "Asia/Makassar").toISOString();
    }
    if (draft.id) body.expected = draft.expected;
    if (draft.photo) {
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(draft.photo.type) ||
          !draft.photo.size || draft.photo.size > 8 * 1024 * 1024) {
        throw new Error("Foto harus berupa JPEG, PNG, WebP, atau GIF berukuran maksimal 8 MB.");
      }
      body.photo = `data:${draft.photo.type};base64,${await fileToBase64(draft.photo)}`;
    }
    const path = draft.id ? `/bot/token-purchases?id=${encodeURIComponent(draft.id)}` : "/bot/token-purchases";
    const result = await apiRequest(path, { method: draft.id ? "PUT" : "POST", body: JSON.stringify(body) });
    if (!result.purchase?.id) throw new Error("Respons penyimpanan transaksi tidak valid. Periksa riwayat sebelum mencoba lagi.");
    botTokenPurchaseFetchSequence += 1;
    state.bot.tokenPurchaseDraft = null;
    state.bot.notice = draft.id ? "Transaksi token berhasil diperbarui." : "Transaksi token berhasil ditambahkan.";
    state.bot.tokenPurchaseNotice = state.bot.notice;
    await loadBotData({ silent: true });
  } catch (error) {
    state.bot.error = draft.id ? error.message : `${error.message} Periksa riwayat sebelum mencoba lagi agar transaksi tidak tercatat ganda.`;
    state.bot.tokenPurchaseError = state.bot.error;
  } finally {
    state.bot.tokenPurchaseSaving = false;
    state.bot.busy = false;
    render();
  }
}

async function saveBotTokenBalanceFromForm(form) {
  const input = form.querySelector('input[name="balance"]');
  const rawBalance = String(input?.value || "").trim();
  const balance = Number(rawBalance);
  if (!rawBalance || !Number.isSafeInteger(balance) || balance < 0) {
    state.bot.tokenBalanceDraft = rawBalance;
    state.bot.error = "Saldo awal harus berupa bilangan rupiah bulat yang tidak negatif.";
    state.bot.notice = "";
    render();
    return;
  }
  state.bot.tokenBalanceDraft = rawBalance;
  await submitBotTokenBalance("/bot/token-balance", { balance }, balance, "Saldo awal token");
}

async function loadBotTokenAlert() {
  if (state.bot.tokenAlertLoaded || !isAdmin()) return;
  state.bot.tokenAlertLoaded = true;
  try {
    const result = await apiRequest("/bot/token-alert", { cache: "no-store" });
    state.bot.tokenAlert = result.alert;
  } catch (error) {
    state.bot.tokenAlertLoaded = false;
    state.bot.error = error.message;
  }
  if (state.view === "bot" && state.bot.tab === "tokens") render();
}

async function loadBotContacts() {
  if (state.bot.contactsLoading) return;
  state.bot.contactsLoading = true;
  state.bot.contactsError = "";
  render();
  try {
    const result = await apiRequest("/bot/contacts", { cache: "no-store" });
    state.bot.contacts = Array.isArray(result.contacts) ? result.contacts : [];
    state.bot.contactsLoaded = true;
  } catch (error) {
    state.bot.contactsError = error.message;
  } finally {
    state.bot.contactsLoading = false;
    render();
  }
}

async function saveBotTokenSenders() {
  if (!isAdmin() || state.bot.tokenSenderSaving) return;
  const allowedSenderIds = state.bot.tokenSenderDraft
    ?? (Array.isArray(state.bot.settings.allowedTokenSenderIds) ? state.bot.settings.allowedTokenSenderIds : []);
  state.bot.tokenSenderSaving = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest("/bot/token-senders", {
      method: "PUT",
      body: JSON.stringify({ allowed_sender_ids: allowedSenderIds }),
    });
    if (!Array.isArray(result.settings?.allowedTokenSenderIds)) {
      throw new Error("Respons kontak admin token tidak valid.");
    }
    state.bot.settings = result.settings;
    state.bot.tokenSenderDraft = null;
    state.bot.notice = "Kontak admin pembelian token berhasil disimpan.";
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.tokenSenderSaving = false;
    render();
  }
}

async function saveBotTokenAlertFromForm(form) {
  const alert = state.bot.tokenAlert;
  if (!alert || state.bot.tokenAlertSaving) return;
  const threshold = Number(String(form.querySelector('input[name="threshold"]')?.value || "").trim());
  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    state.bot.error = "Batas saldo harus berupa bilangan rupiah bulat yang tidak negatif.";
    render();
    return;
  }
  const enabled = Boolean(form.querySelector('input[name="enabled"]')?.checked);
  state.bot.tokenAlertSaving = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest("/bot/token-alert", {
      method: "PUT",
      body: JSON.stringify({ enabled, threshold, recipients: alert.recipients }),
    });
    state.bot.tokenAlert = result.alert;
    state.bot.notice = "Notifikasi saldo berhasil disimpan.";
    addLog("bot", "Notifikasi saldo token disimpan", `batas Rp${new Intl.NumberFormat("id-ID").format(threshold)}`);
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.tokenAlertSaving = false;
    render();
  }
}

function readBotTokenAlertDraft(form) {
  const alert = state.bot.tokenAlert;
  if (!alert || !form) return;
  alert.enabled = Boolean(form.querySelector('input[name="enabled"]')?.checked);
  const threshold = Number(form.querySelector('input[name="threshold"]')?.value);
  if (Number.isSafeInteger(threshold) && threshold >= 0) alert.threshold = threshold;
}

async function saveBotTokenAdminFeeFromForm(form) {
  const rawFee = String(form.querySelector('input[name="admin_fee"]')?.value || "").trim();
  const fee = Number(rawFee);
  if (!/^\d+$/.test(rawFee) || !Number.isSafeInteger(fee)) {
    state.bot.error = "Biaya admin harus berupa bilangan rupiah bulat yang tidak negatif.";
    state.bot.notice = "";
    render();
    return;
  }
  await submitBotTokenBalance("/bot/token-admin-fee", { admin_fee: fee }, fee, "Biaya admin token");
}

async function topUpBotTokenBalanceFromForm(form) {
  const input = form.querySelector('input[name="amount"]');
  const rawAmount = String(input?.value || "").trim();
  const amount = Number(rawAmount);
  if (!rawAmount || !Number.isSafeInteger(amount) || amount <= 0) {
    state.bot.error = "Nominal top up harus berupa bilangan rupiah bulat lebih dari nol.";
    state.bot.notice = "";
    render();
    return;
  }
  await submitBotTokenBalance("/bot/token-balance/topup", { amount }, amount, "Top up saldo token");
}

async function sendBotMessageFromForm(form) {
  const data = Object.fromEntries(new FormData(form));
  state.bot.sendForm = { chatId: String(data.chatId || ""), text: String(data.text || "") };
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    await apiRequest("/bot/send", {
      method: "POST",
      body: JSON.stringify({ chatId: state.bot.sendForm.chatId, text: state.bot.sendForm.text }),
    });
    state.bot.notice = "Pesan berhasil dikirim.";
    state.bot.sendForm = { chatId: state.bot.sendForm.chatId, text: "" };
    addLog("bot", "Pesan manual dikirim", state.bot.sendForm.chatId);
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
  }
}

function updateBotScheduleFormVisibility(form) {
  const frequency = form.querySelector('[name="frequency"]')?.value || "DAILY";
  const showWeekdays = ["DAILY", "WEEKLY"].includes(frequency);
  const showMonthDay = ["MONTHLY", "QUARTERLY", "SEMIANNUAL", "ANNUAL"].includes(frequency);
  const weekdays = form.querySelector("[data-bot-schedule-weekdays]");
  const monthDay = form.querySelector("[data-bot-schedule-month-day]");
  const wrapper = form.querySelector("[data-bot-schedule-weekdays-wrap]");
  if (weekdays) weekdays.hidden = !showWeekdays;
  if (monthDay) monthDay.hidden = !showMonthDay;
  if (wrapper) wrapper.hidden = !showWeekdays && !showMonthDay;
  if (showMonthDay) updateBotSchedulePreview(form, frequency);
}

function updateBotSchedulePreview(form, frequency) {
  const preview = form.querySelector("[data-bot-schedule-preview]");
  const startValue = form.querySelector('[name="start_at"]')?.value || "";
  const dayInput = form.querySelector('[name="day_of_month"]');
  if (!preview) return;
  try {
    const start = parseScheduleStart(startValue, "Asia/Makassar");
    if (dayInput) dayInput.value = String(Number(startValue.slice(8, 10)));
    const schedule = {
      frequency,
      start_at: start.toISOString(),
      day_of_month: Number(startValue.slice(8, 10)),
      month_end: "last-day",
    };
    const dates = [];
    let cursor = new Date(start.getTime() - 1);
    for (let index = 0; index < 4; index += 1) {
      const next = nextScheduleOccurrence(schedule, cursor, "Asia/Makassar");
      dates.push(new Date(next).toLocaleDateString("id-ID", {
        timeZone: "Asia/Makassar", day: "numeric", month: "long", year: "numeric",
      }));
      cursor = new Date(next);
    }
    preview.textContent = dates.join(" → ");
  } catch {
    preview.textContent = "Pilih tanggal dan waktu mulai.";
  }
}

async function saveBotGroupAllowlist(form) {
  if (!isAdmin() || state.bot.busy) return;
  const allowedGroupIds = [...form.querySelectorAll('[name="allowed_group_ids"]:checked')]
    .map((input) => input.value);
  state.bot.allowedGroupDraft = allowedGroupIds;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest("/bot/groups", {
      method: "PUT",
      body: JSON.stringify({ allowed_group_ids: allowedGroupIds }),
    });
    if (!Array.isArray(result.groups) || !Array.isArray(result.allowed_group_ids)) {
      throw new Error("Respons allowlist grup WhatsApp dari backend tidak valid.");
    }
    state.bot.whatsappGroups = result.groups;
    state.bot.allowedGroupIds = result.allowed_group_ids;
    state.bot.allowedGroupDraft = null;
    state.bot.whatsappGroupsFetchedAt = Date.now();
    state.bot.scheduleGroups = [];
    state.bot.scheduleGroupsFetchedAt = 0;
    state.bot.notice = "Pilihan grup yang diizinkan berhasil disimpan.";
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
  }
}

async function saveBotChecklistGroups(form) {
  if (!isAdmin() || state.bot.busy) return;
  const groupIds = [...form.querySelectorAll('[name="checklist_group_ids"]:checked')]
    .map((input) => input.value);
  state.bot.checklistGroupDraft = groupIds;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    const result = await apiRequest("/bot/checklist-reminder-groups", {
      method: "PUT",
      body: JSON.stringify({ group_ids: groupIds }),
    });
    if (!Array.isArray(result.settings?.checklistReminderGroupIds)) {
      throw new Error("Respons grup pengingat checklist tidak valid.");
    }
    state.bot.settings = result.settings;
    state.bot.checklistGroupDraft = null;
    state.bot.notice = "Grup pengingat checklist berhasil disimpan.";
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
  }
}

async function submitBotSchedule(form) {
  if (!isAdmin()) return;
  const formData = new FormData(form);
  const schedule = Object.fromEntries(formData);
  schedule.weekdays = [...form.querySelectorAll('[name="weekdays"]:checked')].map((input) => Number(input.value));
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    await apiRequest("/bot/schedules", { method: "POST", body: JSON.stringify(schedule) });
    state.bot.notice = "Jadwal berhasil disimpan.";
    state.bot.scheduleGroupsFetchedAt = 0;
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
    if (!state.bot.error) await loadBotData({ silent: true });
  }
}

async function updateBotSchedule(scheduleId, active) {
  if (!isAdmin() || !scheduleId) return;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    await apiRequest(`/bot/schedules/${encodeURIComponent(scheduleId)}`, {
      method: "PATCH",
      body: JSON.stringify({ active }),
    });
    state.bot.notice = active ? "Jadwal dilanjutkan." : "Jadwal dijeda.";
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
    if (!state.bot.error) await loadBotData({ silent: true });
  }
}

async function deleteBotSchedule(scheduleId) {
  if (!isAdmin() || !scheduleId) return;
  if (!window.confirm("Hapus jadwal ini? Riwayat dan ticket yang sudah dibuat tidak akan dihapus.")) return;
  state.bot.busy = true;
  state.bot.error = "";
  state.bot.notice = "";
  render();
  try {
    await apiRequest(`/bot/schedules/${encodeURIComponent(scheduleId)}`, { method: "DELETE" });
    state.bot.notice = "Jadwal berhasil dihapus.";
  } catch (error) {
    state.bot.error = error.message;
  } finally {
    state.bot.busy = false;
    render();
    if (!state.bot.error) await loadBotData({ silent: true });
  }
}

async function downloadBotSchedulesExcel(button) {
  if (!button || button.disabled || !isAdmin()) return;
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = "Menyiapkan laporan...";
  try {
    const result = await apiRequest("/bot/schedules/export", { cache: "no-store" });
    if (!Array.isArray(result.schedules) || !Array.isArray(result.runs)) {
      throw new Error("Respons laporan jadwal dari backend tidak valid.");
    }
    const frequencyName = (frequency) =>
      ({ DAILY: "Harian", WEEKLY: "Mingguan", MONTHLY: "Bulanan", QUARTERLY: "3 bulanan", SEMIANNUAL: "6 bulanan", ANNUAL: "Tahunan" }[frequency] || frequency || "-");
    const schedules = [
      ["Nama Jadwal", "Deskripsi", "Frekuensi", "Grup WhatsApp", "Mulai", "Jadwal Berikutnya", "Status", "Ticket Terakhir"],
      ...result.schedules.map((schedule) => [
        schedule.name || "",
        schedule.description || "",
        frequencyName(schedule.frequency),
        schedule.group_name || "",
        schedule.start_at || "",
        schedule.next_run_at || "",
        schedule.active ? "Aktif" : "Dijeda",
        schedule.last_ticket_id || "",
      ]),
    ];
    const runs = [
      ["Nama Jadwal", "Waktu Pelaksanaan", "Grup WhatsApp", "Ticket", "Pengingat Terkirim", "Status", "Error"],
      ...result.runs.map((run) => [
        run.schedule_name || "",
        run.scheduled_for || "",
        run.group_name || "",
        run.ticket_id || "",
        run.reminder_sent_at || "",
        run.status || "",
        run.last_error || "",
      ]),
    ];
    const blob = makeXlsxBlob(schedules, [28, 60, 16, 32, 28, 28, 12, 20], {
      sheetName: "Jadwal",
      documentationSheet: { name: "Riwayat", rows: runs, widths: [28, 28, 32, 20, 28, 20, 60] },
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `laporan-jadwal-${localDateStamp()}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch (error) {
    state.bot.error = error.message;
    render();
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

function startBotPolling() {
  stopBotPolling();
  loadBotStatus();
  startBotEventStream();
  if (state.bot.tab === "history") loadTicketHistory({ groups: true });
  botPollTimer = setInterval(() => {
    if (state.view !== "bot") return;
    loadBotStatus();
  }, 2000);
  botDataPollTimer = setInterval(() => {
    if (state.view !== "bot" || state.bot.busy) return;
    loadBotData({ silent: true });
  }, 15000);
}

function stopBotPolling() {
  if (botPollTimer) {
    clearInterval(botPollTimer);
    botPollTimer = null;
  }
  if (botDataPollTimer) {
    clearInterval(botDataPollTimer);
    botDataPollTimer = null;
  }
  stopBotEventStream();
}

// ========== Lamp Mappings CRUD ==========

async function loadLampMappings() {
  try {
    const result = await apiRequest(`/lamp-mappings?t=${Date.now()}`, { auth: false, cache: "no-store" });
    // Store ALL mappings in allLampMappings (for database view)
    if (Array.isArray(result.lampMappings)) {
      state.allLampMappings = result.lampMappings;
    }
    // Trigger state refresh to get filtered lampMappings for current room
    await refreshState();
    saveState();
    return state.allLampMappings;
  } catch (error) {
    addLog("lamp-mapping-error", "Gagal memuat lamp mappings", error.message);
    return state.allLampMappings;
  }
}

async function saveLampMapping(mapping) {
  if (!isAdmin()) return;
  try {
    const result = await apiRequest("/lamp-mappings", {
      method: "POST",
      body: JSON.stringify(mapping),
    });
    // Store ALL mappings in allLampMappings
    if (Array.isArray(result.lampMappings)) {
      state.allLampMappings = result.lampMappings;
    }
    // Trigger state refresh to get filtered lampMappings for current room
    await refreshState();
    addLog("lamp-mapping", "Lamp mapping disimpan", `${mapping.room_name} / ${mapping.lamp_name}`);
    saveState();
    return true;
  } catch (error) {
    addLog("lamp-mapping-error", "Simpan lamp mapping gagal", error.message);
    return false;
  }
}

async function syncMappingsFromGateway() {
  if (!isAdmin()) return;
  try {
    const result = await apiRequest("/lamp-mappings/sync", { method: "POST" });
    addLog("lamp-mapping", "Sync mapping diminta", "Menunggu response dari gateway...");
    // Reload mappings after a delay to allow gateway to respond
    setTimeout(async () => {
      await loadLampMappings();
      render();
    }, 3000);
  } catch (error) {
    addLog("lamp-mapping-error", "Sync mapping gagal", error.message);
  }
}

async function deleteLampMapping(id) {
  if (!isAdmin()) return;
  if (!window.confirm("Hapus mapping ini?")) return;
  try {
    const result = await apiRequest(`/lamp-mappings/${encodeURIComponent(id)}`, { method: "DELETE" });
    // Store ALL mappings in allLampMappings
    if (Array.isArray(result.lampMappings)) {
      state.allLampMappings = result.lampMappings;
    }
    // Trigger state refresh to get filtered lampMappings for current room
    await refreshState();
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
    if (!Array.isArray(result.workbooks)) throw new Error("Respons Database TUS dari backend tidak valid.");
    tusWorkbooks = result.workbooks;
    tusLoadError = "";
    if (state.view === "tus-database") render();
  } catch (error) {
    tusWorkbooks = [];
    tusLoadError = error.message;
    addLog("tus-error", "Gagal memuat Database TUS", error.message);
    if (state.view === "tus-database") render();
  }
}

let materials = [];
let materialLoadError = "";
let materialQuery = "";
let materialEdit = "";
let materialFormError = "";

async function loadMaterials() {
  try {
    const result = await apiRequest(`/materials?t=${Date.now()}`, { auth: false, cache: "no-store" });
    if (!Array.isArray(result.materials)) throw new Error("Respons data material dari backend tidak valid.");
    materials = result.materials;
    materialLoadError = "";
  } catch (error) {
    materialLoadError = error.message;
    addLog("material-error", "Gagal memuat data material", error.message);
  }
  if (["tus-database", "tus-admin"].includes(state.view) && state.tusTab === "material") render();
}

async function saveMaterialFromForm(form) {
  if (!isAdmin()) return;
  const data = Object.fromEntries(new FormData(form));
  const itemId = data.item_id;
  try {
    await apiRequest(itemId ? `/materials/${encodeURIComponent(itemId)}` : "/materials", {
      method: itemId ? "PUT" : "POST",
      body: JSON.stringify({ name: data.name, stock_in: data.stock_in, used: data.used, stock: data.stock }),
    });
    addLog("material", itemId ? "Material diperbarui" : "Material ditambahkan", data.name);
    materialEdit = "";
    materialFormError = "";
    await loadMaterials();
  } catch (error) {
    materialFormError = error.message;
  }
  render();
}

async function deleteMaterial(itemId) {
  if (!isAdmin()) return;
  const item = materials.find((entry) => entry.item_id === itemId);
  if (!window.confirm(`Hapus material ${itemId}${item ? ` (${item.name})` : ""}?`)) return;
  try {
    await apiRequest(`/materials/${encodeURIComponent(itemId)}`, { method: "DELETE" });
    addLog("material", "Material dihapus", itemId);
    await loadMaterials();
  } catch (error) {
    materialFormError = error.message;
  }
  render();
}

async function saveTusDatabase() {
  if (!isAdmin()) return;
  const result = await apiRequest("/tus-database", {
    method: "PUT",
    body: JSON.stringify({ workbooks: tusWorkbooks }),
  });
  if (!Array.isArray(result.workbooks)) throw new Error("Respons Database TUS dari backend tidak valid.");
  tusWorkbooks = result.workbooks;
  addLog("tus", "Database TUS disimpan", result.updated_at || "");
}

function updateTusSheetRows(updater) {
  const workbook = activeTusWorkbook();
  if (!workbook) return;
  const sheet = activeTusSheet(workbook);
  tusWorkbooks = tusWorkbooks.map((item) => item.id !== workbook.id ? item : {
    ...item,
    sheets: item.sheets.map((sourceSheet) => sourceSheet.name !== sheet.name ? sourceSheet : updater(sourceSheet)),
  });
}

async function saveTusRowFromForm(form) {
  if (!isAdmin()) return;
  const workbook = activeTusWorkbook();
  if (!workbook) return;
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
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const originalLabel = button.innerHTML;
  button.disabled = true;
  button.textContent = "Memproses gambar dan menyimpan...";
  form.inert = true;
  try {
    const data = Object.fromEntries(new FormData(form));
    const current = landingEditorContent(state.landingContent);
    const slides = [];
    for (const [index, slide] of current.slides.entries()) {
      const file = form.elements[`slide_${index}_image_file`]?.files?.[0];
      slides.push({
        title: data[`slide_${index}_title`] || slide.title,
        text: data[`slide_${index}_text`] || slide.text,
        image: file ? await landingImageDataUrl(file, 350 * 1024, 1920) : (data[`slide_${index}_image`] || slide.image),
      });
    }
    const scheduleFile = form.elements.schedule_image_file?.files?.[0];
    const teamImageFile = form.elements.team_image_file?.files?.[0];
    const teamIndexes = [...new Set(Array.from(form.elements)
      .map((el) => /^team_(\d+)_name$/.exec(el.name || "")?.[1])
      .filter((value) => value !== undefined)
      .map(Number))].sort((a, b) => a - b);
    if (teamIndexes.length > MAX_LANDING_TEAM_MEMBERS) {
      throw new Error(`Maksimal ${MAX_LANDING_TEAM_MEMBERS} kartu Coordination Line.`);
    }
    const team = [];
    for (const index of teamIndexes) {
      const member = current.team[index] || { role: "", name: "", text: "", image: "", icon: "" };
      const file = form.elements[`team_${index}_image_file`]?.files?.[0];
      team.push({
        ...member,
        role: data[`team_${index}_role`] ?? member.role,
        name: data[`team_${index}_name`] ?? member.name,
        text: data[`team_${index}_text`] ?? member.text,
        image: file ? await landingImageDataUrl(file, 70 * 1024, 600) : (data[`team_${index}_image`] || member.image),
      });
    }
    const landing = normalizeLandingContent({
      slides,
      schedule: {
        title: data.schedule_title || current.schedule.title,
        text: data.schedule_text || current.schedule.text,
        image: scheduleFile ? await landingImageDataUrl(scheduleFile, 350 * 1024, 1920) : (data.schedule_image || current.schedule.image),
      },
      handovers: current.handovers,
      teamImage: teamImageFile ? await landingImageDataUrl(teamImageFile, 350 * 1024, 1920) : (data.team_image || current.teamImage),
      team,
    });
    const body = JSON.stringify(landing);
    if (new TextEncoder().encode(body).length > MAX_LANDING_JSON_BYTES) {
      throw new Error("Data terlalu besar untuk disimpan sekaligus. Simpan sebagian gambar terlebih dahulu.");
    }
    const result = await apiRequest("/landing", {
      method: "POST",
      body,
    });
    state.landingContent = normalizeLandingContent(result.landing);
    await loadLandingContent();
    addLog("landing", "Konten landing disimpan", "Landing page publik diperbarui");
    saveState();
    render();
  } catch (error) {
    addLog("landing-error", "Simpan landing gagal", error.message);
    window.alert(`Simpan landing gagal: ${error.message}`);
  } finally {
    form.inert = false;
    button.disabled = false;
    button.innerHTML = originalLabel;
  }
}

function startBackendPolling() {
  if (backendPollTimer || !authToken) return;
  // Keep the 500ms cadence for live lamp, gateway, and OTA status updates.
  // syncStateFromBackend skips ticks while a previous request is still in flight.
  backendPollTimer = setInterval(() => syncStateFromBackend({ background: true }), 500);

  // Also start heartbeat display timer for pulsing animation
  if (!heartbeatDisplayTimer) {
    updateHeartbeatDisplay();
    heartbeatDisplayTimer = setInterval(updateHeartbeatDisplay, 100);
  }

  // Start OTA HTTP polling for status updates via HTTP
  startOtaHttpPolling();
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
  // Stop OTA HTTP polling
  stopOtaHttpPolling();
}

async function reconnectMqtt() {
  addLog("mqtt", "Reconnecting MQTT...", "");
  try {
    const result = await apiRequest("/mqtt/toggle", { method: "POST" });
    if (result.connection) {
      state.connection = result.connection;
      addLog("mqtt", "MQTT reconnected", result.connection);
    }
    await syncStateFromBackend({ background: false });
  } catch (err) {
    addLog("mqtt-error", "Failed to reconnect", err.message);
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
  const baseTopic = `wrart/${roomId.toLowerCase()}`;
  const unitType = String(data.unit_type || currentRoom.unit_type || "").trim().toUpperCase();
  const room = {
    ...currentRoom,
    site_id: String(data.site_id || "").trim(),
    floor_id: String(data.floor_id || "").trim(),
    room_id: roomId,
    room_name: data.room_name,
    room_slug: slug,
    base_topic: baseTopic,
    gateway_topic: `${baseTopic}/cmd/gateway`,
    aes_key: data.aes_key,
    broker_url: data.broker_url,
    unit_type: unitType,
    lamp_count: Number(data.lamp_count || 0),
    group_count: Number(data.group_count || 0),
  };
  state.brokerUrl = room.broker_url;
  state.rooms = state.rooms.map((item) => (item.id === room.id ? room : item));
  addLog("room", "Room settings updated", room.base_topic);
  saveState();
  render();
  await saveRoomToBackend(room);
  // Also notify gateway about the room name and base_topic update
  publish("cmd/gateway/room", { name: room.room_name, base_topic: room.base_topic });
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
        base_topic: room.base_topic,
        aes_key: room.aes_key,
        broker_url: room.broker_url,
        unit_type: room.unit_type,
        lamp_count: room.lamp_count,
        group_count: room.group_count,
      }),
    }));
    state.pbStatus = "synced";
    addLog("backend", "Room saved to backend", room.room_name);
  } catch (error) {
    state.pbStatus = "error";
    state.pbMessage = error.message;
    addLog("error", "Backend save failed", error.message);
  }
  saveState();
  render();
}

async function saveRoomToPocketBase() {
  return saveRoomToBackend();
}

async function loadRoomsFromPocketBase() {
  const requestId = ++dbRoomRequestId;
  dbRoomLoading = true;
  dbRoomError = "";
  state.pbStatus = "syncing";
  if (state.view === "room-database") render();
  try {
    const dbResult = await apiRequest("/rooms");
    if (!Array.isArray(dbResult.rooms)) throw new Error("Respons database Room dari backend tidak valid.");
    if (requestId !== dbRoomRequestId) return;
    state.dbRooms = dbResult.rooms.sort((a, b) =>
      String(a.room_name || "").localeCompare(String(b.room_name || ""), undefined, { numeric: true })
    );
    dbRoomLoaded = true;
    dbRoomPage = Math.min(dbRoomPage, Math.max(1, Math.ceil(filteredDatabaseRooms().length / dbRoomPageSize)));
    state.pbStatus = "synced";
    addLog("backend", `Room database loaded: ${state.dbRooms.length} rooms`);
  } catch (error) {
    if (requestId !== dbRoomRequestId) return;
    dbRoomLoaded = true;
    dbRoomError = error.message;
    state.pbStatus = "error";
    state.pbMessage = error.message;
    addLog("error", "Failed to load room database", error.message);
  } finally {
    if (requestId === dbRoomRequestId) {
      dbRoomLoading = false;
      if (state.view === "room-database") render();
    }
  }
}

async function loadUsers() {
  if (!isAdmin()) return;
  try {
    const result = await apiRequest("/users");
    if (!Array.isArray(result.users)) throw new Error("Respons daftar akun dari backend tidak valid.");
    state.users = result.users;
    saveState();
    render();
  } catch (error) {
    state.users = [];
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
  const unitTypeInput = document.getElementById("room-unit-type");
  const statusInput = document.getElementById("room-smarthome-status");
  const aesInput = document.getElementById("room-aes-key");

  if (room) {
    title.textContent = "Edit Room";
    originalName.value = room.room_name;
    nameInput.value = room.room_name || "";
    shortInput.value = room.room_short || "";
    meterIdInput.value = room.meter_id || "";
    unitTypeInput.value = String(room.unit_type || "").toUpperCase().replace(/\s+/g, "");
    statusInput.value = room.smarthome_status || "";
    aesInput.value = room.aes_key || "";
  } else {
    title.textContent = "Tambah Room";
    originalName.value = "";
    nameInput.value = "";
    shortInput.value = "";
    meterIdInput.value = "";
    unitTypeInput.value = "";
    statusInput.value = "";
    aesInput.value = "";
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

async function saveRoomFromModal() {
  const originalName = document.getElementById("room-original-name").value;
  const roomName = document.getElementById("room-name").value.trim();
  const roomShort = document.getElementById("room-short").value.trim();
  const meterId = document.getElementById("room-meter-id").value.trim();
  const unitType = document.getElementById("room-unit-type").value;
  const smarthomeStatus = document.getElementById("room-smarthome-status").value;
  const aesKey = document.getElementById("room-aes-key").value.trim();

  if (!roomName) {
    addLog("error", "Nama room wajib diisi");
    render();
    return;
  }

  // New room: empty AES key is auto-generated. Update: empty AES key keeps the existing one.
  const payload = {
    room_name: roomName,
    room_short: roomShort,
    meter_id: meterId,
    unit_type: unitType,
    smarthome_status: smarthomeStatus,
  };
  if (originalName && aesKey) payload.aes_key = aesKey;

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
        unit_type: data.unit_type,
        floor: data.floor,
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
    state.electricityKwhValues = {};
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
      state.electricityKwhValues = {};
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
  // Store firmware URL for OTA
  state.otaUrls = {
    ...defaultState.otaUrls,
    ...(state.otaUrls ?? {}),
    [result.role]: result.url,
  };
  // Store full firmware info for display
  state.uploadedFirmwares = {
    ...(state.uploadedFirmwares ?? {}),
    [result.role]: {
      role: result.role,
      version: result.version || version,
      file_name: result.file || file.name,
      url: result.url,
      uploaded_at: new Date().toISOString(),
    },
  };
  return result;
}

async function loadFirmwares() {
  try {
    const data = await apiRequest("/firmwares");
    const firmwares = Array.isArray(data) ? data : (data.firmwares || []);
    if (firmwares.length > 0) {
      // Convert array to object keyed by role
      const fwMap = {};
      for (const fw of firmwares) {
        // Keep only the latest version for each role
        if (!fwMap[fw.role] || new Date(fw.created) > new Date(fwMap[fw.role].uploaded_at)) {
          fwMap[fw.role] = {
            role: fw.role,
            version: fw.version,
            file_name: fw.file_name,
            url: fw.url,
            uploaded_at: fw.created,
          };
        }
      }
      state.uploadedFirmwares = fwMap;
    }
  } catch (error) {
    console.log("Could not load firmwares:", error.message);
  }
}

async function uploadNextionTft(slot) {
  const input = document.querySelector(`[data-nextion-file="nextion"][data-slot="${slot}"]`);
  const file = input?.files?.[0];
  if (!file) {
    addLog("ota-error", `Pilih file .tft untuk slot ${slot} terlebih dahulu`, "");
    render();
    return;
  }
  // Extract version from filename (e.g., "nextion_v1.0.tft" -> "1.0")
  const versionMatch = file.name.match(/[_\-]v?(\d+[\d.]*)/i);
  const version = versionMatch ? versionMatch[1] : file.name.replace(/\.tft$/i, "").replace(/[_\-]/g, ".");
  const role = `nextion_${slot}`;
  try {
    const result = await uploadFirmwareFile(role, version, file);
    addLog("firmware", `Nextion TFT (${slot}) uploaded`, result.url);
    saveState();
    render();
  } catch (error) {
    addLog("firmware-error", `Upload TFT (${slot}) gagal`, error.message);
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
  const slides = landing.slides.filter((slide) => slide.image);
  const team = landing.team.filter((member) => member.image || member.name || member.role);
  const counts = landingTicketSummary;
  const openCount = counts ? counts.BARU + counts.DIKERJAKAN + counts.MENUNGGU : 0;
  const doneCount = counts ? counts.SELESAI : 0;
  const handledTotal = openCount + doneCount;
  const donePercent = handledTotal ? Math.round((doneCount / handledTotal) * 100) : 0;
  const year = new Date().getFullYear();
  return `
    <main class="landing-page min-h-screen bg-surface text-on-surface font-body">
      ${renderPublicNav({ active: "landing", ui: { brandLogo, icon } })}

      <!-- Hero Slider Section -->
      <section id="home" class="landing-hero">
        <div class="landing-slider" aria-hidden="true">
          ${slides.map((slide, index) => `<img class="landing-slide landing-slide-${index + 1}" src="${escapeHtml(slide.image)}" alt="" onerror="this.remove()">`).join("")}
        </div>
        <div class="landing-hero-copy">
          <p class="landing-hero-kicker">Operasional Engineering</p>
          <h1>engineeringTus</h1>
          <p>Portal kerja untuk tim engineering dalam monitoring dan koordinasi operasional.</p>
          <a class="btn-secondary" href="#schedule">${icon("event_note")}Lihat Jadwal</a>
        </div>
        <div class="landing-slide-dots">
          ${slides.map((_, index) => `<span class="dot" data-slide="${index}"></span>`).join("")}
        </div>
      </section>
      ${state.landingLoadError
        ? `<div class="empty-state">${icon("error")}Gagal memuat konten PocketBase: ${escapeHtml(state.landingLoadError)}</div>`
        : !state.landingContent
          ? `<div class="empty-state">${icon("search_off")}Belum ada konten landing di PocketBase.</div>`
          : ""}

      <!-- Schedule Section -->
      <section id="schedule" class="landing-section landing-schedule">
        <div class="landing-section-head">
          <p class="label">Jadwal Operasional</p>
          <h2>${escapeHtml(landing.schedule.title || "Jadwal Engineering")}</h2>
          ${landing.schedule.text ? `<p>${escapeHtml(landing.schedule.text)}</p>` : ""}
        </div>
        ${renderScheduleImage({ image: landing.schedule.image, title: landing.schedule.title || "Jadwal Engineering", escapeHtml, icon })}
      </section>

      <!-- Ringkasan: tiket, smarthome, token -->
      <section id="overhandle" class="landing-section landing-summary">
        <div class="landing-section-head">
          <p class="label">Overhandle</p>
          <h2>Ringkasan operasional</h2>
        </div>
        <div class="summary-grid">
          <article class="summary-panel">
            <h3>${icon("confirmation_number")}Tiket</h3>
            ${counts ? `
            <div class="summary-stats cols-2">
              <div class="stat stat-ok"><strong>${openCount}</strong><small>Belum selesai</small></div>
              <div class="stat"><strong>${doneCount}</strong><small>Selesai</small></div>
            </div>
            <div class="recap-bar" role="img" aria-label="${donePercent}% tiket selesai"><span style="width:${donePercent}%"></span></div>
            <p class="summary-note">${counts.BARU} baru &middot; ${counts.DIKERJAKAN} dikerjakan &middot; ${counts.MENUNGGU} menunggu &middot; ${donePercent}% selesai</p>` : `<p class="summary-note">Data belum tersedia.</p>`}
          </article>
          <article class="summary-panel">
            <h3>${icon("home_iot_device")}Smarthome</h3>
            ${landingSummary.smarthome ? `
            <div class="summary-stats">
              <div class="stat stat-ok"><strong>${landingSummary.smarthome.installed}</strong><small>Terinstall</small></div>
              <div class="stat"><strong>${landingSummary.smarthome.old}</strong><small>Sistem lama</small></div>
              <div class="stat"><strong>${landingSummary.smarthome.notInstalled}</strong><small>Belum</small></div>
            </div>
            <p class="summary-note">Total ${landingSummary.smarthome.total} room</p>` : `<p class="summary-note">Data belum tersedia.</p>`}
          </article>
          <article class="summary-panel">
            <h3>${icon("bolt")}Token Listrik</h3>
            ${landingSummary.token ? (() => {
              const { summary = {}, balance = {} } = landingSummary.token;
              const rupiah = (value) => `Rp${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Math.round(Number(value) || 0))}`;
              const hasBalance = balance.balance !== null && balance.balance !== undefined;
              return `<div class="summary-stats cols-2">
                <div class="stat stat-ok"><strong>${hasBalance ? rupiah(balance.balance) : "-"}</strong><small>Sisa saldo</small></div>
                <div class="stat"><strong>${rupiah(summary.monthAmount)}</strong><small>Keluar bulan ini</small></div>
              </div>
              <p class="summary-note">${Number(summary.count) || 0} transaksi &middot; <button class="link-btn" type="button" data-view="electricity">Detail listrik</button></p>`;
            })() : `<p class="summary-note">Data belum tersedia.</p>`}
          </article>
        </div>
      </section>

      <!-- Kemampuan sistem -->
      <section id="features" class="landing-section landing-features">
        <div class="landing-section-head">
          <p class="label">Kemampuan Sistem</p>
          <h2>Satu portal untuk operasional engineering</h2>
          <p>Mengumpulkan pencatatan lapangan, monitoring, dan pelaporan dalam satu tempat.</p>
        </div>
        <div class="feature-grid">
          ${[
            ["confirmation_number", "Tiket via WhatsApp", "Komplain tamu dicatat lewat #tiket di grup, lengkap dengan foto atau video, nomor tiket, dan status penanganan."],
            ["fact_check", "Checklist harian", "Pengganti Google Form: isian per shift dengan foto bukti ber-timemark, peringatan otomatis, dan laporan Excel."],
            ["event_repeat", "Jadwal &amp; pengingat", "Jadwal rutin harian hingga tahunan dengan pengingat WhatsApp dan pelacakan keterlambatan."],
            ["home_iot_device", "Monitoring smarthome", "Kontrol dan status perangkat smarthome tiap room, termasuk status instalasi sistem baru dan lama."],
            ["bolt", "Token listrik", "Pencatatan pembelian token, saldo otomatis, peringatan saldo rendah, dan laporan Excel dengan foto bukti."],
            ["inventory_2", "Material &amp; database", "Stok material, database room, dan data listrik per unit yang bisa dicari dengan cepat."],
          ].map(([iconName, title, text]) => `
            <article class="feature-card">
              <span class="feature-icon">${icon(iconName)}</span>
              <div><h3>${title}</h3><p>${text}</p></div>
            </article>`).join("")}
        </div>
      </section>

      ${team.length ? `
      <section id="team" class="landing-section landing-team">
        <div class="landing-section-head compact-head"><p class="label">Tim</p><h2>Tim Engineering</h2></div>
        <div class="team-slider">
          <button class="team-nav prev" type="button" data-team-scroll="-1" aria-label="Sebelumnya">${icon("chevron_left")}</button>
          <div class="team-rail" data-team-rail>
            ${team.map((member, index) => `
              <article class="team-card" ${member.text ? `tabindex="0" aria-describedby="team-detail-${index}"` : ""}>
                <div class="team-portrait">
                  ${member.image
                    ? `<img src="${escapeHtml(member.image)}" alt="${escapeHtml(member.name || "Anggota tim")}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'team-avatar-empty',textContent:'${escapeHtml((member.name || "?").charAt(0).toUpperCase())}'}))">`
                    : `<span class="team-avatar-empty">${escapeHtml((member.name || "?").charAt(0).toUpperCase())}</span>`}
                  ${member.text ? `<span class="team-card-detail" id="team-detail-${index}" role="tooltip">${escapeHtml(member.text)}</span>` : ""}
                </div>
                <h3>${escapeHtml(member.name || "-")}</h3>
                ${member.role ? `<p class="team-role">${escapeHtml(member.role)}</p>` : ""}
              </article>`).join("")}
          </div>
          <button class="team-nav next" type="button" data-team-scroll="1" aria-label="Berikutnya">${icon("chevron_right")}</button>
        </div>
      </section>` : ""}

      <footer class="landing-footer">
        <div class="footer-grid">
          <div class="footer-brand">
            <div class="footer-logo">${brandLogo()}<span>engineeringTus</span></div>
            <p>Portal kerja tim engineering untuk monitoring, pencatatan tiket, checklist, dan koordinasi operasional.</p>
          </div>
          <nav class="footer-links" aria-label="Navigasi footer">
            <h4>Menu</h4>
            <a href="#home">Beranda</a>
            <a href="#schedule">Jadwal</a>
            <a href="#overhandle">Rekap Tiket</a>
          </nav>
          <div class="footer-links">
            <h4>Layanan</h4>
            <span>Tiket &amp; komplain via WhatsApp</span>
            <span>Checklist harian</span>
            <span>Monitoring listrik &amp; token</span>
          </div>
        </div>
        <div class="footer-bottom">
          <span>&copy; ${year} engineeringTus. Seluruh hak dilindungi.</span>
          <span>Operational visibility for engineering teams.</span>
        </div>
      </footer>
    </main>
  `;
}

function renderElectricity() {
  return renderElectricityPage({
    state,
    ui: { brandLogo, chip, escapeHtml, icon },
    plannerHtml: renderElectricityKwhPlannerV2({ allowSave: false, sharedSearch: true }),
  });
}

function formatMaterialQty(value) {
  return String(Math.round((Number(value) || 0) * 1000) / 1000);
}

function renderTusAdminTabs(activeId) {
  return `
    <div class="tus-workbook-tabs">
      ${tusWorkbooks.map((item) => {
        const count = item.sheets.reduce((sum, sourceSheet) => sum + sourceSheet.rows.length, 0);
        return `<button class="${activeId === item.id ? "active" : ""}" type="button" data-tus-tab="${item.id}">${icon(item.icon)}<span>${escapeHtml(item.title)}</span><strong>${count}</strong></button>`;
      }).join("")}
      <button class="${activeId === "material" ? "active" : ""}" type="button" data-tus-tab="material">${icon("inventory_2")}<span>Material</span><strong>${materials.length}</strong></button>
    </div>
  `;
}

function renderMaterialWorkspace(adminMode = false) {
  const tokens = materialQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items = materials.filter((item) => {
    const text = `${item.item_id} ${item.name}`.toLowerCase();
    return tokens.every((token) => text.includes(token));
  });
  const editing = materialEdit === "new" ? {} : materials.find((item) => item.item_id === materialEdit);
  const outOfStock = materials.filter((item) => item.stock <= 0).length;
  return `
    <section class="tus-workspace">
      ${adminMode ? renderTusAdminTabs("material") : ""}
      <form class="tus-search" data-material-search>
        <label class="field-label">Cari Material
          <input class="input" name="query" value="${escapeHtml(materialQuery)}" placeholder="Contoh: M012, downlight, kabel, ppr">
        </label>
        <button class="btn-primary" type="submit">${icon("search")}Cari</button>
        <button class="btn-secondary" type="button" data-material-clear>${icon("close")}Reset</button>
      </form>
      <div class="tus-section-head">
        <div>
          <p class="label">Material Engineering</p>
          <h2>Stok material &amp; barang</h2>
        </div>
        <div class="tus-head-actions">
          ${chip(`${items.length} dari ${materials.length} item`, items.length ? "ok" : "warn")}
          ${outOfStock ? chip(`${outOfStock} habis`, "warn") : ""}
          ${adminMode ? `<button class="btn-secondary" type="button" data-material-edit="new">${icon("add")}Tambah Material</button>` : ""}
        </div>
      </div>
      ${materialLoadError ? `<div class="empty-state">${icon("error")}${escapeHtml(materialLoadError)}</div>` : ""}
      ${materialFormError ? `<p class="helper-text" style="color:#b3261e">${escapeHtml(materialFormError)}</p>` : ""}
      ${adminMode && editing ? `
        <form class="tus-edit-form" data-material-form>
          <input type="hidden" name="item_id" value="${escapeHtml(editing.item_id || "")}">
          <div class="tus-edit-grid">
            <label class="field-label">Nama Material
              <input class="input" name="name" value="${escapeHtml(editing.name || "")}" required>
            </label>
            <label class="field-label">Barang Masuk
              <input class="input" name="stock_in" inputmode="decimal" value="${editing.item_id ? formatMaterialQty(editing.stock_in) : "0"}">
            </label>
            <label class="field-label">Digunakan
              <input class="input" name="used" inputmode="decimal" value="${editing.item_id ? formatMaterialQty(editing.used) : "0"}">
            </label>
            <label class="field-label">Sisa Stok
              <input class="input" name="stock" inputmode="decimal" value="${editing.item_id ? formatMaterialQty(editing.stock) : ""}" placeholder="Kosong = masuk - digunakan">
            </label>
          </div>
          <p class="helper-text">${editing.item_id ? `ID ${escapeHtml(editing.item_id)}` : "ID dibuat otomatis setelah disimpan."}</p>
          <div class="form-actions">
            <button class="btn-primary" type="submit">${icon("save")}Simpan</button>
            <button class="btn-secondary" type="button" data-material-cancel>${icon("close")}Batal</button>
          </div>
        </form>
      ` : ""}
      ${items.length ? `
        <div class="tus-table-wrap">
          <table class="tus-table">
            <thead><tr>${adminMode ? "<th>Aksi</th>" : ""}<th>ID</th><th>Nama Material</th><th>Barang Masuk</th><th>Digunakan</th><th>Sisa Stok</th></tr></thead>
            <tbody>
              ${items.map((item) => `
                <tr>
                  ${adminMode ? `<td class="tus-actions-cell"><button class="icon-btn" type="button" data-material-edit="${escapeHtml(item.item_id)}" aria-label="Edit">${icon("edit")}</button><button class="icon-btn" type="button" data-material-delete="${escapeHtml(item.item_id)}" aria-label="Hapus">${icon("delete")}</button></td>` : ""}
                  <td>${escapeHtml(item.item_id)}</td>
                  <td>${escapeHtml(item.name)}</td>
                  <td>${formatMaterialQty(item.stock_in)}</td>
                  <td>${formatMaterialQty(item.used)}</td>
                  <td>${item.stock <= 0 ? chip("Habis", "warn") : `<strong>${formatMaterialQty(item.stock)}</strong>`}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
        <div class="tus-mobile-list">
          ${items.map((item) => `
            <article class="tus-mobile-card">
              ${adminMode ? `<div class="tus-mobile-actions"><button class="btn-secondary" type="button" data-material-edit="${escapeHtml(item.item_id)}">${icon("edit")}Edit</button><button class="btn-secondary" type="button" data-material-delete="${escapeHtml(item.item_id)}">${icon("delete")}Hapus</button></div>` : ""}
              <div><span>ID</span><strong>${escapeHtml(item.item_id)}</strong></div>
              <div><span>Nama Material</span><strong>${escapeHtml(item.name)}</strong></div>
              <div><span>Barang Masuk</span><strong>${formatMaterialQty(item.stock_in)}</strong></div>
              <div><span>Digunakan</span><strong>${formatMaterialQty(item.used)}</strong></div>
              <div><span>Sisa Stok</span><strong>${formatMaterialQty(item.stock)}</strong></div>
            </article>
          `).join("")}
        </div>
      ` : `<div class="empty-state">${icon("search_off")}Material tidak ditemukan.</div>`}
    </section>
  `;
}

function renderTusWorkspace(adminMode = false) {
  if (state.tusTab === "material") return renderMaterialWorkspace(adminMode);
  const workbook = activeTusWorkbook();
  if (!workbook) {
    return `
      <section class="tus-workspace">
        <div class="empty-state">${icon(tusLoadError ? "error" : "search_off")}${escapeHtml(tusLoadError || "Belum ada database TUS di PocketBase.")}</div>
      </section>
    `;
  }
  const sheet = activeTusSheet(workbook);
  const rows = filterTusRows(sheet);
  const sheetRows = sheet.rows.length;
  const headers = sheet.headers.filter((header) => rows.some((item) => item.record[header]) || sheet.rows.some((record) => record[header]));
  const editingIndex = state.tusEditRow === "new" ? -1 : Number(state.tusEditRow);
  const editingRecord = state.tusEditRow === "new" ? {} : (Number.isFinite(editingIndex) ? sheet.rows[editingIndex] : null);
  return `
    <section class="tus-workspace">
      ${adminMode ? renderTusAdminTabs(workbook.id) : ""}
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
    workbook: state.tusTab === "material" ? null : activeTusWorkbook(),
    materialCount: materials.length,
    materialActive: state.tusTab === "material",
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
      ${renderPublicNav({ active: "tus-database", ui: { brandLogo, icon } })}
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

function renderBotAdmin() {
  return renderShell(
    renderBotPage({ state, ui: { brandLogo, escapeHtml, icon, chip } }),
    "Bot Engineering",
    "Kontrol & konfigurasi bot WhatsApp Engineering (whatsapp-web.js).",
  );
}

function renderLogin() {
  return `
    <main class="auth-screen grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="auth-card w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <button class="auth-back" type="button" data-view="landing">${icon("arrow_back")}Kembali ke Beranda</button>
        <div class="mb-8">
          ${brandLogo("auth-logo")}
          <p class="label">Akses akun</p>
          <h1 class="mt-2 font-display text-3xl font-bold">engineeringTus</h1>
        </div>
        <form data-login-form class="space-y-4">
          <label class="field-label">Username atau email<input name="email" type="text" class="input" autocomplete="username" required></label>
          <label class="field-label">Password<input name="password" type="password" class="input" autocomplete="current-password"></label>
          ${state.authNotice ? `<p class="auth-notice">${escapeHtml(state.authNotice)}</p>` : ""}
          ${state.authError ? `<p class="auth-error">${escapeHtml(state.authError)}</p>` : ""}
          <button class="btn-primary w-full py-3" type="submit">Masuk Dashboard</button>
          <button class="auth-switch" type="button" data-resend-verification>Kirim ulang email verifikasi</button>
        </form>
        ${emailVerificationToken ? `<button class="btn-primary w-full py-3" type="button" data-confirm-verification>Verifikasi email</button>` : ""}
        <button class="auth-switch" type="button" data-register-link>Buat akun user baru</button>
      </section>
    </main>
  `;
}

function renderSetup() {
  return `
    <main class="auth-screen grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="auth-card w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <div class="mb-8">
          ${brandLogo("auth-logo")}
          <p class="label">Pengaturan awal</p>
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
    <main class="auth-screen grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="auth-card w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <button class="auth-back" type="button" data-view="landing">${icon("arrow_back")}Kembali ke Beranda</button>
        <div class="mb-8">
          ${brandLogo("auth-logo")}
          <p class="label">Pendaftaran pengguna</p>
          <h1 class="mt-2 font-display text-3xl font-bold">engineeringTus</h1>
        </div>
        <form data-register-form class="space-y-4">
          <label class="field-label">Nama<input name="name" type="text" class="input" placeholder="Nama lengkap" minlength="2" maxlength="100" required></label>
          <label class="field-label">Username<input name="username" type="text" class="input" placeholder="3–30 huruf, angka, titik, _ atau -" minlength="3" maxlength="30" autocomplete="username" required></label>
          <label class="field-label">Email<input name="email" type="email" class="input" placeholder="nama@contoh.com" autocomplete="email" required></label>
          <label class="field-label">Password<input name="password" type="password" class="input" placeholder="Minimal 8 karakter" minlength="8" maxlength="256" autocomplete="new-password" required></label>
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
      <label class="field-label">Nama<input class="input" name="name" value="${escapeHtml(user?.name || "")}" placeholder="Nama akun"></label>
      <label class="field-label">Email<input class="input" name="email" type="email" value="${escapeHtml(user?.email || "")}" placeholder="user@engineeringtus.local"></label>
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
  const pending = ["pending", "pending_verification"].includes(user.approval_status);
  return `
    <details class="account-card">
      <summary>
        <span><strong>${escapeHtml(user.name || user.email)}</strong><small>${escapeHtml(user.email)}</small></span>
        <span class="flex gap-2">${chip(user.role, user.role === "admin" ? "ok" : "neutral")}${pending ? chip("menunggu verifikasi email", "warn") : chip(user.active === false ? "inactive" : "active", user.active === false ? "warn" : "ok")}</span>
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
      <label class="field-label">Tipe Unit<input class="input" name="unit_type" value="${escapeHtml(item ? room.unit_type : "")}" placeholder="1 BR"></label>
      <label class="field-label">Lantai<input class="input" name="floor" value="${escapeHtml(item ? room.floor : "")}" placeholder="GF"></label>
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
  const sharedSearch = options.sharedSearch === true;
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
          ${sharedSearch ? "" : `<button class="btn-secondary" type="button" data-electricity-kwh-generate>${icon("view_list")}Generate</button>`}
          <button class="btn-primary" type="button" data-electricity-kwh-sort>${icon("sort")}Urutkan</button>
          <button class="btn-secondary" type="button" data-electricity-kwh-reset>${icon("restart_alt")}Reset draft</button>
        </div>
      </div>
      ${sharedSearch ? "" : `<form class="electricity-planner-form" data-electricity-kwh-form>
        <label class="field-label">
          Nama room
          <textarea class="input" name="rooms" rows="4" placeholder="Contoh: A101 A102, B201 D107">${escapeHtml(state.electricityKwhInput || "")}</textarea>
        </label>
        <p class="helper-text">Pisahkan room dengan spasi atau koma. Bisa memakai nama room utama seperti D107 atau nama denah seperti 1509.</p>
      </form>`}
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
              <input class="input" data-electricity-kwh-value="${escapeHtml(item.room.id)}" value="${escapeHtml(state.electricityKwhValues[item.room.id] ?? item.room.remaining_kwh ?? "")}" placeholder="0.00">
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
  const adminQuery = String(state.electricityAdminQuery || "").trim().toLowerCase();
  const rooms = normalizeElectricityRooms(state.electricityRooms)
    .sort(compareElectricityRooms)
    .filter((room) => !adminQuery || [
      room.room_name, room.denah_room_name, room.unit_type, room.floor,
      room.meter_number, room.kwh_location, room.ats_location,
    ].some((value) => String(value || "").toLowerCase().includes(adminQuery)));
  const pageSize = 20;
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
          <form class="flex flex-wrap gap-2 mb-3" data-electricity-admin-search>
            <input class="input" style="flex:1;min-width:180px" name="query" value="${escapeHtml(state.electricityAdminQuery || "")}" placeholder="Cari room, denah, meter, lokasi KWH...">
            <button class="btn-primary" type="submit">${icon("search")}Cari</button>
            ${adminQuery ? `<button class="btn-secondary" type="button" data-electricity-admin-clear>${icon("close")}Reset</button>` : ""}
          </form>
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
                    <p>Denah: ${escapeHtml(room.denah_room_name || "-")} · ${escapeHtml([room.unit_type, room.floor].filter(Boolean).join(" · ") || "-")} · ${escapeHtml(room.kwh_location || "-")}</p>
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
let dbRoomSearchQuery = "";
let dbRoomLoaded = false;
let dbRoomLoading = false;
let dbRoomError = "";
let dbRoomRequestId = 0;

function filteredDatabaseRooms() {
  const query = dbRoomSearchQuery.trim().toLowerCase();
  return state.dbRooms.filter((room) => [
    room.room_name, room.room_short, room.meter_id, room.unit_type,
    SMARTHOME_STATUS[room.smarthome_status]?.label,
  ].some((value) => String(value || "").toLowerCase().includes(query)));
}

// Badge metadata katalog yang memang tersimpan pada record room.
function renderUnitTypeBadge(room = {}) {
  const unitType = String(room.unit_type || "").toUpperCase().replace(/\s+/g, "");
  const lampCount = Number(room.lamp_count ?? 0);
  const groupCount = Number(room.group_count ?? 0);
  const tone = unitType === "1BR" ? "chip-ok" : unitType === "PENTHOUSE" ? "chip-warn" : "chip-neutral";
  const label = unitType || "Tipe belum diatur";
  return `<span class="chip ${tone}" title="${lampCount} lampu / ${groupCount} grup">${escapeHtml(label)}</span>`;
}

const SMARTHOME_STATUS = {
  updated: { label: "Sudah Update", tone: "chip-ok" },
  old: { label: "Sistem Lama", tone: "chip-warn" },
  none: { label: "Tanpa Smarthome", tone: "chip-neutral" },
};

function renderSmarthomeStatusBadge(room = {}) {
  const meta = SMARTHOME_STATUS[room.smarthome_status];
  return meta ? `<span class="chip ${meta.tone}">${meta.label}</span>` : "-";
}

function renderSmarthomeStatusSummary(rooms = []) {
  const count = (status) => rooms.filter((room) => room.smarthome_status === status).length;
  const unset = rooms.filter((room) => !SMARTHOME_STATUS[room.smarthome_status]).length;
  return `
    <div class="flex flex-wrap gap-2 mb-3">
      ${Object.entries(SMARTHOME_STATUS).map(([status, meta]) => `<span class="chip ${meta.tone}">${meta.label}: ${count(status)}</span>`).join("")}
      ${unset ? `<span class="chip chip-neutral">Belum diatur: ${unset}</span>` : ""}
      <span class="chip chip-neutral">Total: ${rooms.length}</span>
    </div>
  `;
}

function renderRoomDatabase() {
  const admin = isAdmin();
  const filteredRooms = filteredDatabaseRooms();
  const totalPages = Math.ceil(filteredRooms.length / dbRoomPageSize);
  const startIdx = (dbRoomPage - 1) * dbRoomPageSize;
  const paginatedRooms = filteredRooms.slice(startIdx, startIdx + dbRoomPageSize);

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
          <button class="btn-secondary" type="button" data-action="load-rooms" ${dbRoomLoading ? "disabled" : ""}>${icon("sync")}Muat Data</button>
        </div>
        <p class="text-muted" style="padding:2rem;text-align:center;">
          Memuat database room...
        </p>
      </section>
      `,
      "Database Room",
      "Database semua ruangan dengan nomor meter dan AES key.",
    );
  }

  return renderShell(
    `
      <section class="panel">
        <div class="panel-head">
          <div>
            <p class="label">Database</p>
            <h2>Daftar Room</h2>
            <p class="panel-subtle">${filteredRooms.length} rooms (${filteredRooms.length ? startIdx + 1 : 0}-${Math.min(startIdx + dbRoomPageSize, filteredRooms.length)})</p>
          </div>
          <div class="flex gap-2">
            ${admin ? `<button class="btn-primary" type="button" data-action="add-room" ${dbRoomLoading ? "disabled" : ""}>${icon("add")}Tambah</button>` : ""}
            <button class="btn-secondary" type="button" data-action="load-rooms" ${dbRoomLoading ? "disabled" : ""}>${icon("sync")}${dbRoomLoading ? "Memuat..." : "Refresh"}</button>
          </div>
        </div>

        ${dbRoomError ? `<p role="alert" class="text-red-600">Gagal memuat database room: ${escapeHtml(dbRoomError)}</p>` : ""}
        ${renderSmarthomeStatusSummary(state.dbRooms)}
        <div class="room-list-toolbar">
          <input class="input" type="text" id="room-search" placeholder="Cari room..." data-action="room-search" value="${escapeHtml(dbRoomSearchQuery)}">
        </div>

        <div class="room-table-container">
          <table class="room-table">
            <thead>
              <tr>
                <th>No</th>
                <th>Room</th>
                <th>Room Short</th>
                <th>Tipe Unit</th>
                <th>Status Smarthome</th>
                <th>Nomor Meter</th>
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
                      <td class="room-name-cell"><strong>${escapeHtml(room.room_name)}</strong></td>
                      <td><code>${escapeHtml(room.room_short || "-")}</code></td>
                      <td>${renderUnitTypeBadge(room)}</td>
                      <td>${renderSmarthomeStatusBadge(room)}</td>
                      <td><code>${escapeHtml(room.meter_id || "-")}</code></td>
                      <td><code class="aes-display">${escapeHtml(room.aes_key || "-")}</code></td>
                      <td class="action-cell">
                        <button class="icon-btn small" type="button" data-action="copy-aes" data-aes="${escapeHtml(room.aes_key || "")}" title="Copy AES">${icon("content_copy")}</button>
                        <button class="icon-btn small" type="button" data-action="regenerate-aes" data-room-name="${escapeHtml(room.room_name)}" title="Regen AES" ${dbRoomLoading ? "disabled" : ""}>${icon("refresh")}</button>
                        ${admin ? `<button class="icon-btn small" type="button" data-action="edit-room" data-room-name="${escapeHtml(room.room_name)}" data-room-short="${escapeHtml(room.room_short || "")}" data-meter-id="${escapeHtml(room.meter_id || "")}" data-unit-type="${escapeHtml(room.unit_type || "")}" data-smarthome-status="${escapeHtml(room.smarthome_status || "")}" data-aes-key="${escapeHtml(room.aes_key || "")}" title="Edit" ${dbRoomLoading ? "disabled" : ""}>${icon("edit")}</button>` : ""}
                        ${admin ? `<button class="icon-btn small danger" type="button" data-action="delete-room" data-room-name="${escapeHtml(room.room_name)}" title="Hapus" ${dbRoomLoading ? "disabled" : ""}>${icon("delete")}</button>` : ""}
                      </td>
                    </tr>
                  `).join("")
                  : `<tr><td colspan="8" class="empty-cell">Tidak ada room.</td></tr>`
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
            <label class="field-label">Nomor Meter
              <input class="input" type="text" id="room-meter-id" placeholder="Contoh: 86271241761">
            </label>
            <label class="field-label">Tipe Unit
              <select class="input" id="room-unit-type">
                <option value="">Pilih tipe unit</option>
                ${["1BR", "2BR", "PENTHOUSE"].map((unitType) => `<option value="${unitType}">${unitType}</option>`).join("")}
              </select>
            </label>
            <label class="field-label">Status Instalasi Smarthome
              <select class="input" id="room-smarthome-status">
                <option value="">Belum diatur</option>
                ${Object.entries(SMARTHOME_STATUS).map(([value, meta]) => `<option value="${value}">${meta.label}</option>`).join("")}
              </select>
            </label>
            <label class="field-label">AES Key
              <div class="flex gap-2">
                <input class="input" type="text" id="room-aes-key" maxlength="32" placeholder="32 karakter hex (kosong = otomatis/tetap)" style="flex:1;font-family:monospace">
                <button class="btn-secondary" type="button" data-action="generate-aes-input">${icon("refresh")}Generate</button>
              </div>
            </label>
            <p class="helper-text">Kosongkan AES Key untuk room baru agar di-generate otomatis, atau untuk edit agar kunci lama tetap dipakai.</p>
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
    `,
    "Database Room",
    "Database semua ruangan dengan nomor meter dan AES key.",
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

// Helper function to format OTA message for display
function formatOtaMessage(ota) {
  if (!ota.message) return '-';

  const msg = ota.message;

  // Status-based messages (Indonesian)
  const statusMessages = {
    'queued': 'OTA masuk antrian...',
    'busy': 'OTA sedang berjalan - tunggu selesai',
    'nodes_notified': 'OTA command dikirim ke node target',
    'rejected': 'OTA command ditolak - format tidak valid',
    'started': 'OTA dimulai - menghubungkan ke WiFi...',
    'wifi_connecting': 'Menyambungkan ke WiFi...',
    'wifi_connected': 'WiFi tersambung - download firmware',
    'wifi_failed': 'WiFi gagal tersambung - cek SSID/password',
    'downloading': 'Download firmware...',
    'download_failed': 'Download firmware gagal',
    'flashing': 'Flash firmware ke ESP32...',
    'flash_failed': 'Flash firmware gagal',
    'rebooting': 'Reboot device...',
    'online': 'Device online - update berhasil!',
    'success': 'Update berhasil!',
    'done': 'Update selesai!',
    'skipped': 'Sudah menggunakan versi terbaru - tidak perlu update',
    'failed': 'OTA gagal',
    'retrying': 'Mencoba lagi...',
    // Nextion OTA messages
    'nextion_started': 'Download TFT ke LCD...',
    'nextion_progress': 'Upload TFT ke Nextion...',
    'nextion_done': 'Nextion TFT update selesai!',
    'nextion_failed': 'Nextion TFT update gagal',
    'nextion_busy': 'Nextion OTA sedang berjalan',
  };

  if (statusMessages[ota.status]) {
    return statusMessages[ota.status];
  }

  // If downloading status, append progress percentage if available
  if (ota.status === 'downloading' && ota.progress !== undefined && ota.progress !== null) {
    return `${msg} ${ota.progress}%`;
  }

  // If message contains version info, format nicely
  if (msg.includes('->') || msg.includes('Sukses')) {
    const parts = msg.split(/->|\s+/);
    if (parts.length >= 2) {
      return `Update firmware ${msg}`;
    }
  }

  return msg;
}

// Helper function to format OTA error for display
function formatOtaError(ota) {
  const msg = ota.message || '';
  const err = ota.err || '';

  // Common ESP32 OTA errors
  const errorMap = {
    'ESP_ERR_OTA_VALIDATE_FAILED': 'Firmware tidak valid - checksum gagal',
    'ESP_ERR_OTA_PARTITION_CONFLICT': 'Partition conflict - reboot device',
    'ESP_ERR_OTA_SELECT_NEW_PARTITION': 'Partition error - factory reset diperlukan',
    'ESP_FAIL': 'Download gagal - server tidak responsif',
    'ESP_ERR_INVALID_SIZE': 'Ukuran firmware tidak sesuai',
    'ERR_CONNECTION_REFUSED': 'Server menolak koneksi',
    'ERR_CONNECTION_TIMED_OUT': 'Koneksi timeout - server tidak reachable',
    'ERR_NAME_NOT_RESOLVED': 'DNS error - hostname tidak ditemukan',
  };

  // Check for known errors
  for (const [key, value] of Object.entries(errorMap)) {
    if (msg.includes(key) || err.includes(key)) {
      return value;
    }
  }

  // Extract URL or specific error
  if (msg.includes('http')) {
    const urlMatch = msg.match(/https?:\/\/[^\s]+/);
    if (urlMatch) {
      return `URL: ${urlMatch[0]}`;
    }
  }

  // Generic error
  if (msg.includes('gagal') || msg.includes('failed') || msg.includes('error')) {
    return msg;
  }

  return 'Error tidak dikenal - cek serial log device';
}

// Helper to get OTA status icon
function getOtaStatusIcon(status) {
  const icons = {
    'received': '📥',
    'queued': '⏳',
    'checking': '🔍',
    'version_checked': '📋',
    'wifi_connecting': '📡',
    'wifi_connected': '✅',
    'wifi_failed': '❌',
    'downloading': '⬇️',
    'download_failed': '❌',
    'installing': '💾',
    'success': '✅',
    'done': '✅',
    'downloaded': '✅',
    'rebooting': '🔄',
    'online': '✅',
    'failed': '❌',
    'busy': '⏳',
    'skipped': '⏭️',
    'rejected': '🚫',
    // Nextion OTA statuses (from LCD)
    'nextion_started': '📺',
    'nextion_progress': '📺',
    'nextion_done': '📺',
    'nextion_failed': '📺',
    'nextion_busy': '📺',
  };
  return icons[status] || '📦';
}

// Check if OTA status is stale (older than 30 seconds)
function isOtaStatusStale(ota) {
  if (!ota?.received_at) return true;
  return Date.now() - ota.received_at > 30000;
}

// Get stale warning message
function getOtaStaleWarning(ota) {
  if (!ota?.received_at) return null;
  const age = Date.now() - ota.received_at;
  const ageSec = Math.round(age / 1000);
  if (ageSec < 30) return null;

  if (ageSec < 60) return `${ageSec}d ago`;
  if (ageSec < 3600) return `${Math.round(ageSec / 60)}m ago`;
  return `${Math.round(ageSec / 3600)}h ago`;
}

// Get OTA progress label based on status
function getOtaProgressLabel(ota) {
  const status = ota?.status || '';
  const labels = {
    'received': 'Menerima perintah...',
    'wifi_connecting': 'Sambungkan WiFi...',
    'wifi_connected': 'WiFi tersambung',
    'checking': 'Cek versi firmware...',
    'version_checked': 'Versi OK!',
    'downloading': 'Download firmware...',
    'installing': 'Install ke flash...',
    'downloaded': 'Download selesai!',
    'rebooting': 'Reboot...',
    // Nextion OTA labels
    'nextion_started': 'Download TFT Nextion...',
    'nextion_progress': 'Upload TFT ke Nextion...',
    'nextion_done': 'Nextion Update selesai!',
  };

  let label = labels[status] || 'Processing...';

  // Show actual download progress if available
  if (status === 'downloading' && ota?.progress !== undefined && ota?.progress !== null) {
    label = `Download firmware... ${ota.progress}%`;
  }

  // Show Nextion OTA details
  if ((status === 'nextion_started' || status === 'nextion_progress' || status === 'downloading') && ota?.message) {
    label = ota.message;
  }

  return label;
}

// Get formatted bytes for display
function formatBytesOta(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Get download details for display
function getOtaDownloadDetails(ota) {
  if (!ota) return '';
  const total = ota.total_bytes;
  const downloaded = ota.bytes_current || (total ? Math.round(total * (ota.progress || 0) / 100) : 0);

  // Format details based on OTA type
  let details = '';
  if (total > 0) {
    details = `${formatBytesOta(downloaded)} / ${formatBytesOta(total)}`;
  }

  // Add speed and ETA for Nextion OTA
  if (ota.speed_kbps && ota.speed_kbps > 0) {
    const speed = `${ota.speed_kbps} KB/s`;
    if (ota.eta_seconds && ota.eta_seconds > 0) {
      const eta = formatDuration(ota.eta_seconds);
      details += ` | ${speed} | ETA: ${eta}`;
    } else {
      details += ` | ${speed}`;
    }
  }

  return details;
}

// Format duration in seconds to human readable
function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '-';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

// Get OTA progress percentage based on status or actual progress value
function getOtaProgressPercent(ota) {
  // Prioritas: Gunakan progress dari backend jika tersedia
  if (ota?.progress !== undefined && ota?.progress !== null && ota?.progress >= 0) {
    return Math.min(100, Math.max(0, Number(ota.progress)));
  }

  // Fallback: berdasarkan status
  const progress = {
    'received': 5,
    'wifi_connecting': 15,
    'wifi_connected': 20,
    'checking': 25,
    'version_checked': 30,
    'downloading': 50,
    'installing': 80,
    'downloaded': 95,
    'rebooting': 98,
    // Nextion OTA progress
    'nextion_started': 20,
    'nextion_progress': 60,
    'nextion_done': 100,
  };
  return progress[ota?.status] || 0;
}

// Get OTA status class for styling
function getOtaStatusClass(ota) {
  const status = ota?.status || '';
  if (status === 'online' || status === 'success' || status === 'done' || status === 'downloaded') return 'success';
  if (status === 'downloading' || status === 'received' || status === 'wifi_connecting' || status === 'checking' || status === 'nextion_started') return 'starting';
  if (status === 'installing' || status === 'nextion_progress') return 'installing';
  if (status.includes('failed') || status === 'rejected' || status === 'wifi_failed' || status === 'nextion_failed') return 'error';
  return 'idle';
}

// Get OTA status display name
function getOtaStatusName(ota) {
  const status = ota?.status || '';
  const names = {
    'received': 'Memulai',
    'wifi_connecting': 'Koneksi',
    'wifi_connected': 'Tersambung',
    'checking': 'Verifikasi',
    'version_checked': 'Versi OK',
    'downloading': 'Download',
    'installing': 'Install',
    'downloaded': 'Selesai',
    'rebooting': 'Reboot',
    'success': 'Berhasil',
    'online': 'Online',
    'failed': 'Gagal',
    'busy': 'Sibuk',
    'skipped': 'Skip',
    'rejected': 'Ditolak',
    'wifi_failed': 'WiFi Gagal',
    'nextion_started': 'Nextion',
    'nextion_progress': 'Nextion',
    'nextion_done': 'Nextion OK',
    'nextion_failed': 'Nextion Gagal',
    'nextion_busy': 'Nextion Sibuk',
  };
  return names[status] || status;
}

// Get OTA status icon
function getOtaStatusIconNew(ota) {
  const status = ota?.status || '';
  const icons = {
    'received': '📡',
    'wifi_connecting': '📶',
    'wifi_connected': '✅',
    'checking': '🔍',
    'version_checked': '📋',
    'downloading': '⬇️',
    'installing': '⚡',
    'downloaded': '💾',
    'rebooting': '🔄',
    'success': '🎉',
    'online': '🟢',
    'failed': '❌',
    'busy': '⏳',
    'skipped': '⏭️',
    'rejected': '🚫',
    'wifi_failed': '📵',
    'nextion_started': '📺',
    'nextion_progress': '📺',
    'nextion_done': '📺',
    'nextion_failed': '📺',
    'nextion_busy': '📺',
  };
  return icons[status] || '📦';
}

// Get OTA step list based on status
function getOtaSteps(ota) {
  const status = ota?.status || '';
  const progress = getOtaProgressPercent(ota);

  const steps = [
    { id: 'received', label: 'Start', icon: '📡' },
    { id: 'wifi_connected', label: 'WiFi', icon: '📶' },
    { id: 'downloading', label: 'Download', icon: '⬇️' },
    { id: 'installing', label: 'Install', icon: '⚡' },
    { id: 'rebooting', label: 'Reboot', icon: '🔄' },
    { id: 'online', label: 'Online', icon: '🟢' },
  ];

  const statusOrder = ['received', 'wifi_connecting', 'wifi_connected', 'checking', 'version_checked', 'downloading', 'installing', 'downloaded', 'rebooting', 'success', 'online', 'nextion_started', 'nextion_progress', 'nextion_done'];

  steps.forEach(step => {
    const stepIndex = statusOrder.indexOf(step.id);
    const currentIndex = statusOrder.indexOf(status);

    if (status === 'success' || status === 'online' || status === 'downloaded') {
      step.state = 'completed';
    } else if (currentIndex >= stepIndex) {
      step.state = 'completed';
    } else if (currentIndex === stepIndex - 1) {
      step.state = 'active';
    } else {
      step.state = 'pending';
    }
  });

  return steps;
}

// Render modern OTA status card
function renderOtaStatusCard(ota) {
  const statusClass = getOtaStatusClass(ota);
  const statusName = getOtaStatusName(ota);
  const statusIcon = getOtaStatusIconNew(ota);
  const progress = getOtaProgressPercent(ota);
  const steps = getOtaSteps(ota);
  const isActive = ['received', 'wifi_connecting', 'checking', 'downloading', 'installing', 'nextion_started', 'nextion_progress'].includes(ota?.status);

  return `
    <div class="ota-card ${isActive ? 'active' : ''} p-6 bg-white rounded-2xl shadow-lg border border-gray-100">
      <!-- Header -->
      <div class="flex items-center justify-between mb-6">
        <div class="flex items-center gap-4">
          <div class="ota-icon ${statusClass === 'success' ? 'success' : isActive ? 'downloading' : ''} bg-${statusClass === 'success' ? 'green' : statusClass === 'error' ? 'red' : statusClass === 'installing' ? 'purple' : 'blue'}-100">
            ${isActive ? `<div class="ota-spinner text-${statusClass === 'installing' ? 'purple' : 'blue'}-600"></div>` : statusIcon}
          </div>
          <div>
            <span class="ota-status-badge ${statusClass}">
              ${isActive ? `<div class="ota-spinner" style="width:12px;height:12px;"></div>` : ''}
              ${statusIcon} ${statusName}
            </span>
          </div>
        </div>
        ${ota?.timestamp ? `<span class="text-xs text-gray-400">${formatTimeAgo(ota.timestamp)}</span>` : ''}
      </div>

      <!-- Progress Details -->
      <div class="flex items-center gap-6 mb-6">
        <div class="ota-progress-ring flex-shrink-0">
          <svg width="64" height="64">
            <circle class="ota-progress-ring-circle-bg" cx="32" cy="32" r="28"></circle>
            <circle class="ota-progress-ring-circle" cx="32" cy="32" r="28"
              stroke-dasharray="${28 * 2 * Math.PI}"
              stroke-dashoffset="${28 * 2 * Math.PI * (1 - progress / 100)}"
              style="stroke: ${statusClass === 'success' ? '#10b981' : statusClass === 'error' ? '#ef4444' : statusClass === 'installing' ? '#8b5cf6' : '#3b82f6'}">
            </circle>
          </svg>
          <div class="ota-progress-ring-text">${progress}%</div>
        </div>
        <div class="flex-1">
          <div class="ota-progress-bar mb-2">
            <div class="ota-progress-fill ${statusClass === 'success' ? 'success' : statusClass === 'error' ? 'error' : statusClass === 'installing' ? 'installing' : 'downloading'}"
              style="width: ${progress}%">
            </div>
          </div>
          <p class="text-sm text-gray-600">${getOtaProgressLabel(ota)}</p>
          ${getOtaDownloadDetails(ota) ? `<p class="text-xs text-gray-500 mt-1">${getOtaDownloadDetails(ota)}</p>` : ''}
        </div>
      </div>

      <!-- Steps -->
      <div class="ota-steps mb-6">
        ${steps.map(step => `
          <div class="ota-step ${step.state}">
            <div class="text-lg">${step.icon}</div>
            <div class="ota-step-label">${step.label}</div>
          </div>
        `).join('')}
      </div>

      <!-- Message -->
      ${ota?.message ? `
        <div class="bg-gray-50 rounded-lg p-3 text-sm">
          <p class="text-gray-600">${ota.message}</p>
        </div>
      ` : ''}

      <!-- Role/Node Info -->
      <div class="flex items-center gap-4 mt-4 text-xs text-gray-500">
        ${ota?.role ? `<span>Target: <strong>${ota.role.toUpperCase()}</strong></span>` : ''}
        ${ota?.node ? `<span>Node: <strong>#${ota.node}</strong></span>` : ''}
        ${ota?.mac ? `<span>MAC: <strong>${ota.mac}</strong></span>` : ''}
        ${ota?.source === 'http' ? `<span class="px-2 py-0.5 bg-blue-100 text-blue-700 rounded">HTTP</span>` : ''}
        ${ota?.source === 'mqtt' ? `<span class="px-2 py-0.5 bg-green-100 text-green-700 rounded">MQTT</span>` : ''}
      </div>
    </div>
  `;
}

// ========== Nextion OTA Dedicated Status (Separate Topic) ==========

// Nextion OTA statuses
const NEXTION_OTA_STATUS = {
  IDLE: 'idle',
  STARTED: 'nextion_started',
  DOWNLOADING: 'nextion_downloading',
  FLASHING: 'nextion_progress',
  DONE: 'nextion_done',
  FAILED: 'nextion_failed',
};

// Check if Nextion OTA is running
function isNextionOtaRunning(status) {
  return [NEXTION_OTA_STATUS.STARTED, NEXTION_OTA_STATUS.DOWNLOADING, NEXTION_OTA_STATUS.FLASHING].includes(status);
}

// Get Nextion OTA progress label
function getNextionOtaLabel(status) {
  const labels = {
    [NEXTION_OTA_STATUS.IDLE]: 'Siap',
    [NEXTION_OTA_STATUS.STARTED]: 'Memulai download TFT...',
    [NEXTION_OTA_STATUS.DOWNLOADING]: 'Download TFT...',
    [NEXTION_OTA_STATUS.FLASHING]: 'Upload ke Nextion...',
    [NEXTION_OTA_STATUS.DONE]: 'Update selesai!',
    [NEXTION_OTA_STATUS.FAILED]: 'Update gagal',
  };
  return labels[status] || 'Unknown';
}

// Get Nextion OTA icon
function getNextionOtaIcon(status) {
  const icons = {
    [NEXTION_OTA_STATUS.IDLE]: '📺',
    [NEXTION_OTA_STATUS.STARTED]: '📥',
    [NEXTION_OTA_STATUS.DOWNLOADING]: '⬇️',
    [NEXTION_OTA_STATUS.FLASHING]: '⚡',
    [NEXTION_OTA_STATUS.DONE]: '✅',
    [NEXTION_OTA_STATUS.FAILED]: '❌',
  };
  return icons[status] || '📺';
}

// Get Nextion OTA color class
function getNextionOtaColorClass(status) {
  if (status === NEXTION_OTA_STATUS.DONE) return 'success';
  if (status === NEXTION_OTA_STATUS.FAILED) return 'error';
  if (status === NEXTION_OTA_STATUS.FLASHING) return 'flashing';
  if ([NEXTION_OTA_STATUS.STARTED, NEXTION_OTA_STATUS.DOWNLOADING].includes(status)) return 'active';
  return 'idle';
}

// Get Nextion OTA progress percentage
function getNextionOtaProgress(ota) {
  if (!ota) return 0;
  const status = ota.status || NEXTION_OTA_STATUS.IDLE;

  // Use actual progress if available
  if (ota.progress !== undefined && ota.progress !== null) {
    return Math.min(100, Math.max(0, Number(ota.progress)));
  }

  // Fallback based on status
  const progressMap = {
    [NEXTION_OTA_STATUS.IDLE]: 0,
    [NEXTION_OTA_STATUS.STARTED]: 10,
    [NEXTION_OTA_STATUS.DOWNLOADING]: 50,
    [NEXTION_OTA_STATUS.FLASHING]: 80,
    [NEXTION_OTA_STATUS.DONE]: 100,
    [NEXTION_OTA_STATUS.FAILED]: 0,
  };
  return progressMap[status] || 0;
}

// Render inline OTA progress bar (integrated into header)
function renderOtaProgressInline() {
  const ota = state.lastOtaStatus;
  const nextionOta = state.nextionOtaStatus;

  // Check if any OTA is running
  const activeStatuses = ['received', 'downloading', 'installing', 'nextion_started', 'nextion_downloading', 'nextion_progress'];
  const isOtaRunning = activeStatuses.includes(ota?.status) || activeStatuses.includes(nextionOta?.status);

  // Get progress info (prioritize lastOtaStatus for ESP32, use nextionOta for Nextion)
  const status = ota?.status || nextionOta?.status || '';
  const progress = ota?.progress ?? nextionOta?.progress ?? 0;
  const message = ota?.message || nextionOta?.message || '';
  const role = ota?.role || nextionOta?.device || '';
  const source = ota?.source || nextionOta?.source || '';

  // Determine color based on status
  const isSuccess = status === 'downloaded' || status === 'done' || status === 'online' || status === 'nextion_done';
  const isError = status === 'failed' || status === 'nextion_failed' || status === 'rejected';
  const isProgress = status === 'downloading' || status === 'nextion_downloading' || status === 'nextion_progress';

  if (!isOtaRunning && status !== 'downloaded' && status !== 'nextion_done' && status !== 'failed') {
    return '';
  }

  const barColor = isSuccess ? 'bg-green-500' : isError ? 'bg-red-500' : isProgress ? 'bg-blue-500' : 'bg-gray-400';
  const statusIcon = isSuccess ? '✅' : isError ? '❌' : isProgress ? '⏳' : '📥';
  const statusText = isSuccess ? 'Selesai' : isError ? 'Gagal' : isProgress ? 'Mengupdate...' : 'Memulai';

  return `
    <div class="mb-4 p-4 rounded-lg border ${isSuccess ? 'bg-green-50 border-green-200' : isError ? 'bg-red-50 border-red-200' : 'bg-blue-50 border-blue-200'}">
      <div class="flex items-center justify-between mb-2">
        <div class="flex items-center gap-2">
          <span class="text-lg">${statusIcon}</span>
          <span class="font-semibold text-gray-800">${statusText}</span>
          <span class="text-sm text-gray-600">${role ? `(${role})` : ''} ${message ? `- ${message}` : ''}</span>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-sm font-medium ${isSuccess ? 'text-green-600' : isError ? 'text-red-600' : 'text-blue-600'}">${progress}%</span>
          <span class="text-xs text-gray-400">${source === 'mqtt' ? 'via MQTT' : 'via HTTP'}</span>
        </div>
      </div>
      <div class="w-full bg-gray-200 rounded-full h-2">
        <div class="${barColor} h-2 rounded-full transition-all duration-300" style="width: ${progress}%"></div>
      </div>
    </div>
  `;
}

// Render Nextion OTA sticky top bar (visible when scrolling)
function renderNextionOtaTopBar() {
  const ota = state.nextionOtaStatus;
  const status = ota?.status || NEXTION_OTA_STATUS.IDLE;
  const isRunning = isNextionOtaRunning(status);
  const colorClass = getNextionOtaColorClass(status);
  const label = getNextionOtaLabel(status);
  const icon = getNextionOtaIcon(status);
  const progress = getNextionOtaProgress(ota);
  const device = ota?.device || 'unknown';

  // Only show if there's a status or it's running
  if (status === NEXTION_OTA_STATUS.IDLE && !ota) {
    return '';
  }

  return `
    <div class="nextion-ota-bar nextion-ota-bar-${colorClass}" id="nextion-ota-bar">
      <div class="nextion-ota-bar-content">
        <div class="nextion-ota-bar-left">
          <span class="nextion-ota-icon">${isRunning ? `<div class="nextion-spinner"></div>` : icon}</span>
          <span class="nextion-ota-label">${label}</span>
          ${ota?.message ? `<span class="nextion-ota-message">${escapeHtml(ota.message)}</span>` : ''}
        </div>
        <div class="nextion-ota-bar-right">
          <span class="nextion-ota-device">${escapeHtml(device)}</span>
          <div class="nextion-ota-progress-bar">
            <div class="nextion-ota-progress-fill ${colorClass}" style="width: ${progress}%"></div>
          </div>
          <span class="nextion-ota-percent">${progress}%</span>
        </div>
      </div>
    </div>
  `;
}

// Show Nextion OTA completion popup
function showNextionOtaPopup(status, message) {
  const isSuccess = status === NEXTION_OTA_STATUS.DONE;
  const icon = getNextionOtaIcon(status);
  const title = isSuccess ? 'Update Nextion Selesai!' : 'Update Nextion Gagal';
  const colorClass = isSuccess ? 'success' : 'error';

  // Remove existing popup
  const existingPopup = document.getElementById('nextion-ota-popup');
  if (existingPopup) existingPopup.remove();

  // Create popup
  const popup = document.createElement('div');
  popup.id = 'nextion-ota-popup';
  popup.className = `nextion-ota-popup nextion-ota-popup-${colorClass}`;
  popup.innerHTML = `
    <div class="nextion-ota-popup-content">
      <div class="nextion-ota-popup-icon">${icon}</div>
      <div class="nextion-ota-popup-text">
        <h3>${title}</h3>
        <p>${message || (isSuccess ? 'Nextion TFT berhasil diupdate.' : 'Update Nextion TFT gagal. Silakan coba lagi.')}</p>
      </div>
      <button class="nextion-ota-popup-close" onclick="closeNextionOtaPopup()">×</button>
    </div>
  `;

  document.body.appendChild(popup);

  // Play sound
  playOtaSound(isSuccess ? 'success' : 'error');

  // Auto remove after delay
  setTimeout(() => {
    if (popup.parentElement) {
      popup.classList.add('fade-out');
      setTimeout(() => popup.remove(), 500);
    }
  }, 5000);

  return popup;
}

// Close Nextion OTA popup (exposed globally)
window.closeNextionOtaPopup = function() {
  const popup = document.getElementById('nextion-ota-popup');
  if (popup) {
    popup.classList.add('fade-out');
    setTimeout(() => popup.remove(), 300);
  }
};

// Update Nextion OTA status (called from MQTT handler or HTTP poll)
function updateNextionOtaStatus(statusData) {
  const prevStatus = state.nextionOtaStatus?.status;
  const newStatus = statusData.status;

  // Check if status changed to done or failed
  if (newStatus === NEXTION_OTA_STATUS.DONE && prevStatus !== NEXTION_OTA_STATUS.DONE) {
    showNextionOtaPopup(NEXTION_OTA_STATUS.DONE, statusData.message);
  } else if (newStatus === NEXTION_OTA_STATUS.FAILED && prevStatus !== NEXTION_OTA_STATUS.FAILED) {
    showNextionOtaPopup(NEXTION_OTA_STATUS.FAILED, statusData.message);
  }

  // Update state
  state.nextionOtaStatus = {
    ...statusData,
    received_at: Date.now(),
  };

  // Re-render if on OTA page
  if (state.view === "ota") {
    const bar = document.getElementById('nextion-ota-bar');
    if (bar) {
      bar.outerHTML = renderNextionOtaTopBar();
    }
  }

  saveState();
}

// ========== End Nextion OTA Dedicated Status ==========

// Render OTA idle state
function renderOtaIdleState() {
  return `
    <div class="ota-card p-6 bg-white rounded-2xl shadow-lg border border-gray-100 text-center">
      <div class="w-16 h-16 mx-auto mb-4 rounded-full bg-gray-100 flex items-center justify-center">
        <span class="text-3xl">📦</span>
      </div>
      <h3 class="text-lg font-semibold text-gray-700 mb-2">Siap Update Firmware</h3>
      <p class="text-sm text-gray-500">Upload firmware dan mulai proses OTA untuk update perangkat ESP32 atau Nextion</p>
    </div>
  `;
}

function renderOtaUpdate() {
  const room = activeRoom();
  if (!room) return renderNoRoomState("OTA Update");
  const ota = state.lastOtaStatus;
  const uploadedFirmwares = state.uploadedFirmwares || {};

  // Get detected LCD nodes from room registry
  const lcdNodes = [];
  if (state.roomRegistry && state.roomRegistry[room.base_topic]) {
    const registry = state.roomRegistry[room.base_topic];
    for (const [key, node] of Object.entries(registry)) {
      if (node.role === 'lcd' || key.startsWith('lcd:')) {
        const id = parseInt(key.split(':')[1]) || node.node_id || 1;
        lcdNodes.push({ id, label: `LCD ${id}` });
      }
    }
  }
  const lcdOptions = lcdNodes.length > 0
    ? lcdNodes.map(n => `<option value="${n.id}">${n.label}</option>`).join('')
    : `<option value="1">LCD 1</option><option value="2">LCD 2</option><option value="3">LCD 3</option>`;

  // All active OTA statuses (ESP32 sends: received, wifi_connecting, wifi_connected, checking, version_checked, downloading, installing, downloaded, rebooting, busy, failed, skipped, wifi_failed, rejected)
  // Nextion statuses: nextion_started, nextion_progress, nextion_done, nextion_failed, nextion_busy
  const activeStatuses = ['received', 'wifi_connecting', 'wifi_connected', 'checking', 'version_checked', 'downloading', 'installing', 'downloaded', 'rebooting', 'busy', 'failed', 'skipped', 'wifi_failed', 'rejected', 'nextion_started', 'nextion_progress', 'nextion_done', 'nextion_busy'];
  const isOtaRunning = activeStatuses.includes(ota?.status);
  const statusColor = ota?.status === 'success' || ota?.status === 'done' || ota?.status === 'online' || ota?.status === 'wifi_connected' || ota?.status === 'downloaded' || ota?.status === 'nextion_done' ? 'text-green-500'
    : ota?.status === 'failed' || ota?.status === 'wifi_failed' || ota?.status === 'rejected' || ota?.status === 'nextion_failed' ? 'text-red-500'
    : ota?.status === 'rebooting' || ota?.status === 'busy' || ota?.status === 'nextion_busy' ? 'text-orange-500'
    : ota?.status === 'skipped' ? 'text-blue-500'
    : 'text-gray-500';

  // Firmware info
  const gatewayFw = uploadedFirmwares.gateway;
  const lcdFw = uploadedFirmwares.lcd;

  // Status progress percentage
  const progressPct = ota?.message?.match(/(\d+)%/) ? ota.message.match(/(\d+)%/)[1] : '0';

  // Count detected devices
  const gatewayDetected = state.roomRegistry && state.roomRegistry[room.base_topic] &&
    Object.values(state.roomRegistry[room.base_topic]).some(n => n.role === 'gateway');
  const lcdCount = lcdNodes.length;

  return renderShell(
    `
      <!-- Page Header -->
      <div class="mb-4">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 class="text-2xl font-bold text-gray-900">OTA Update</h1>
            <p class="text-sm text-gray-500 mt-1">Update firmware ESP32 dan Nextion over-the-air</p>
          </div>
          <div class="flex items-center gap-3">
            <div class="flex items-center gap-2 text-xs bg-gray-100 rounded px-2 py-1">
              <span class="text-gray-500">Targeting:</span>
              <span class="${gatewayDetected ? 'text-green-600' : 'text-gray-400'}">Gateway</span>
              <span>|</span>
              <span class="${lcdCount > 0 ? 'text-green-600' : 'text-gray-400'}">LCD: ${lcdCount}</span>
            </div>
            <div class="flex items-center gap-2 text-sm">
              <span class="text-gray-500">MQTT:</span>
              <span class="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                state.connection === 'online' ? 'bg-green-100 text-green-800' :
                state.connection === 'error' ? 'bg-red-100 text-red-800' :
                state.connection === 'reconnecting' ? 'bg-yellow-100 text-yellow-800' :
                'bg-gray-100 text-gray-800'
              }">
                ${state.connection === 'online' ? '🟢' :
                  state.connection === 'error' ? '🔴' :
                  state.connection === 'reconnecting' ? '🟡' : '⚪'} ${state.connection || 'offline'}
              </span>
              ${(() => {
                const stats = state.mqttStats || {};
                const age = stats.lastOtaMessageAge;
                if (age !== null && age !== undefined) {
                  const secs = Math.round(age / 1000);
                  const mins = Math.round(secs / 60);
                  const ageStr = mins > 0 ? `${mins}m` : `${secs}s`;
                  return `<span class="text-xs text-gray-400 ml-1" title="Last OTA msg: ${ageStr} ago | ${stats.messagesReceived || 0} msgs total">📨${ageStr}</span>`;
                }
                return '';
              })()}
              ${state.connection !== 'online' ? `
                <button class="btn-secondary text-xs" onclick="reconnectMqtt()" title="Reconnect MQTT">
                  🔄 Reconnect
                </button>
              ` : ''}
            </div>
          </div>
          ${renderRoomTargetSelectorMini()}
        </div>
      </div>

      <!-- Inline OTA Progress Bar (shown when OTA is running) -->
      ${renderOtaProgressInline()}

      <!-- Main Content Grid -->
      <div class="grid grid-cols-1 xl:grid-cols-2 gap-6">

        <!-- ESP32 Firmware Section -->
        <div class="panel">
          <div class="panel-head">
            <div class="flex items-center gap-3">
              <span class="ota-section-icon">${icon("memory")}</span>
              <div>
                <p class="label">ESP32</p>
                <h2 class="text-lg">Firmware Update</h2>
              </div>
            </div>
          </div>

          <div class="space-y-4">
            <!-- Gateway LCD Upload -->
            <div class="ota-upload-card">
              <div class="flex items-center justify-between mb-3">
                <div class="flex items-center gap-2">
                  <span class="font-semibold text-gray-800">Gateway LCD</span>
                </div>
                ${gatewayFw ? `<span class="chip chip-ok">v${gatewayFw.version || '1.0'}</span>` : `<span class="chip chip-neutral text-xs">Belum upload</span>`}
              </div>
              <div class="space-y-2">
                <input type="file" accept=".bin" class="text-xs w-full p-2 border rounded-lg bg-white" id="fw-gateway-file" data-fw-file="gateway">
                <div class="flex gap-2">
                  <input type="text" class="input flex-1 text-xs" placeholder="Version" id="fw-gateway-version" value="${gatewayFw?.version || ''}">
                  <button class="btn-secondary text-xs px-3" type="button" data-upload-fw="gateway">
                    ${icon("upload_file")} Upload
                  </button>
                </div>
                ${gatewayFw ? `
                  <div class="p-3 bg-white rounded-lg border border-green-200">
                    <p class="text-xs text-green-700 font-medium truncate">${gatewayFw.file_name}</p>
                    <code class="text-xs text-green-600 break-all block mt-1 mb-2">${gatewayFw.url}</code>
                    <button class="btn-xs btn-primary w-full" type="button" data-ota-use-url="gateway">
                      ${icon("link")} Gunakan untuk OTA
                    </button>
                  </div>
                ` : ''}
              </div>
            </div>

            <!-- LCD Pure Upload -->
            <div class="ota-upload-card">
              <div class="flex items-center justify-between mb-3">
                <div class="flex items-center gap-2">
                  <span class="font-semibold text-gray-800">LCD (Pure)</span>
                </div>
                ${lcdFw ? `<span class="chip chip-ok">v${lcdFw.version || '1.0'}</span>` : `<span class="chip chip-neutral text-xs">Belum upload</span>`}
              </div>
              <div class="space-y-2">
                <input type="file" accept=".bin" class="text-xs w-full p-2 border rounded-lg bg-white" id="fw-lcd-file" data-fw-file="lcd">
                <div class="flex gap-2">
                  <input type="text" class="input flex-1 text-xs" placeholder="Version" id="fw-lcd-version" value="${lcdFw?.version || ''}">
                  <button class="btn-secondary text-xs px-3" type="button" data-upload-fw="lcd">
                    ${icon("upload_file")} Upload
                  </button>
                </div>
                ${lcdFw ? `
                  <div class="p-3 bg-white rounded-lg border border-green-200">
                    <p class="text-xs text-green-700 font-medium truncate">${lcdFw.file_name}</p>
                    <code class="text-xs text-green-600 break-all block mt-1 mb-2">${lcdFw.url}</code>
                    <button class="btn-xs btn-primary w-full" type="button" data-ota-use-url="lcd">
                      ${icon("link")} Gunakan untuk OTA
                    </button>
                  </div>
                ` : ''}
              </div>
            </div>

            <!-- Start ESP32 OTA Form -->
            <div class="border-t pt-4">
              <h3 class="text-sm font-semibold text-gray-700 mb-3">Mulai Update ESP32</h3>
              <form class="space-y-3" data-esp32-ota-form>
                <label class="field-label">Target Device
                  <select class="input" name="target" data-esp32-target>
                    <option value="gateway">Gateway LCD</option>
                    <option value="lcd">LCD (Pure - Master & Guest)</option>
                  </select>
                </label>
                <label class="field-label">Firmware URL
                  <input class="input" name="firmware_url" placeholder="http://server.local/firmware.bin">
                </label>
                <label class="field-label">Version
                  <input class="input" name="version" placeholder="2026.05.11-1">
                </label>
                <button class="btn-primary w-full" type="submit" ${isOtaRunning ? 'disabled' : ''}>
                  ${icon("system_update_alt")} Update ESP32
                </button>
              </form>
            </div>
          </div>
        </div>

        <!-- Nextion Firmware Section -->
        <div class="panel">
          <div class="panel-head">
            <div class="flex items-center gap-3">
              <span class="ota-section-icon">${icon("monitor")}</span>
              <div>
                <p class="label">Nextion Display</p>
                <h2 class="text-lg">TFT Update</h2>
              </div>
            </div>
          </div>

          <div class="space-y-4">
            <!-- Nextion Gateway LCD Upload -->
            <div class="ota-upload-card">
              <div class="flex items-center justify-between mb-3">
                <div class="flex items-center gap-2">
                  <span class="font-semibold text-gray-800">Gateway LCD</span>
                </div>
                ${uploadedFirmwares.nextion_gateway ? `<span class="chip chip-ok">v${uploadedFirmwares.nextion_gateway.version || '1.0'}</span>` : `<span class="chip chip-neutral text-xs">Belum upload</span>`}
              </div>
              <div class="space-y-2">
                <input type="file" accept=".tft" class="text-xs w-full p-2 border rounded-lg bg-white" data-nextion-file="nextion" data-slot="gateway" id="fw-nextion-gateway-file">
                <div class="flex gap-2">
                  <input type="text" class="input flex-1 text-xs" placeholder="Version" id="fw-nextion-gateway-version" value="${uploadedFirmwares.nextion_gateway?.version || ''}">
                  <button class="btn-secondary text-xs px-3" type="button" data-upload-nextion="gateway">
                    ${icon("upload_file")} Upload
                  </button>
                </div>
                ${uploadedFirmwares.nextion_gateway ? `
                  <div class="p-3 bg-white rounded-lg border border-green-200">
                    <p class="text-xs text-green-700 font-medium truncate">${uploadedFirmwares.nextion_gateway.file_name}</p>
                    <code class="text-xs text-green-600 break-all block mt-1 mb-2">${uploadedFirmwares.nextion_gateway.url}</code>
                    <button class="btn-xs btn-primary w-full" type="button" data-ota-use-url="nextion_gateway">
                      ${icon("link")} Gunakan
                    </button>
                  </div>
                ` : `
                  <p class="text-xs text-gray-400 italic text-center py-2">Belum ada file .tft</p>
                `}
              </div>
            </div>

            <!-- Nextion Pure LCD Upload -->
            <div class="ota-upload-card">
              <div class="flex items-center justify-between mb-3">
                <div class="flex items-center gap-2">
                  <span class="font-semibold text-gray-800">Pure LCD</span>
                </div>
                ${uploadedFirmwares.nextion_pure ? `<span class="chip chip-ok">v${uploadedFirmwares.nextion_pure.version || '1.0'}</span>` : `<span class="chip chip-neutral text-xs">Belum upload</span>`}
              </div>
              <div class="space-y-2">
                <input type="file" accept=".tft" class="text-xs w-full p-2 border rounded-lg bg-white" data-nextion-file="nextion" data-slot="pure" id="fw-nextion-pure-file">
                <div class="flex gap-2">
                  <input type="text" class="input flex-1 text-xs" placeholder="Version" id="fw-nextion-pure-version" value="${uploadedFirmwares.nextion_pure?.version || ''}">
                  <button class="btn-secondary text-xs px-3" type="button" data-upload-nextion="pure">
                    ${icon("upload_file")} Upload
                  </button>
                </div>
                ${uploadedFirmwares.nextion_pure ? `
                  <div class="p-3 bg-white rounded-lg border border-green-200">
                    <p class="text-xs text-green-700 font-medium truncate">${uploadedFirmwares.nextion_pure.file_name}</p>
                    <code class="text-xs text-green-600 break-all block mt-1 mb-2">${uploadedFirmwares.nextion_pure.url}</code>
                    <button class="btn-xs btn-primary w-full" type="button" data-ota-use-url="nextion_pure">
                      ${icon("link")} Gunakan
                    </button>
                  </div>
                ` : `
                  <p class="text-xs text-gray-400 italic text-center py-2">Belum ada file .tft</p>
                `}
              </div>
            </div>

            <!-- Start Nextion OTA Form -->
            <div class="border-t pt-4">
              <h3 class="text-sm font-semibold text-gray-700 mb-3">Mulai Update Nextion</h3>
              <form class="space-y-3" data-nextion-ota-form>
                <div class="grid grid-cols-2 gap-3">
                  <label class="field-label">Target
                    <select class="input" name="target_device">
                      <option value="gateway">Gateway LCD</option>
                      <option value="lcd">Pure LCD</option>
                    </select>
                  </label>
                  <label class="field-label">Slot TFT
                    <select class="input" name="nextion_slot">
                      <option value="gateway">Gateway</option>
                      <option value="pure">Pure</option>
                    </select>
                  </label>
                </div>
                <div class="flex gap-2">
                  <input class="input flex-1 text-xs" name="firmware_url" placeholder="URL TFT...">
                  <button class="btn-primary" type="submit" ${isOtaRunning ? 'disabled' : ''}>
                    ${icon("developer_board")} Update
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>

      </div>

      <!-- Info Section -->
      <section class="panel ota-reference mt-6" aria-label="Informasi firmware">
        <div>
          <h3>ESP32 OTA</h3>
          <ul>
            <li>• File: .bin</li>
            <li>• Target: Gateway LCD / LCD Pure</li>
            <li>• Device harus akses URL firmware</li>
          </ul>
        </div>
        <div>
          <h3>Nextion TFT</h3>
          <ul>
            <li>• File: .tft</li>
            <li>• 2 slot: Gateway & Pure</li>
            <li>• Upload via LCD Pure ESP32</li>
          </ul>
        </div>
        <div>
          <h3>Storage</h3>
          <ul>
            <li>• Firmware di PocketBase</li>
            <li>• Auto-generate download URL</li>
            <li>• Gunakan IP server (bukan localhost)</li>
          </ul>
        </section>
      </div>
    `,
    "OTA Update",
    "Update firmware ESP32 dan Nextion over-the-air ke device pada room target.",
  );
}

function renderRoomTargetSelectorMini() {
  const room = activeRoom();
  if (!room) return '';
  const roomOptions = state.rooms
    .map((item) => `<option value="${item.id}" ${item.id === room.id ? "selected" : ""}>${item.room_name}</option>`)
    .join("");
  return `
    <div class="flex items-center gap-2">
      <label class="text-sm text-gray-600">Room:</label>
      <select class="input py-1 px-2 text-sm min-w-[180px]" data-ota-room-select>${roomOptions}</select>
    </div>
  `;
}

function renderShell(content, title, subtitle) {
  const nav = [
    ["landing", "home", "Home"],
    ["dashboard", "home_max_dots", "Smart Home"],
    ["room-database", "database", "Database Room"],
    ["checklist", "fact_check", "Checklist Harian"],
    ...(isAdmin() ? [["electricity-admin", "bolt", "Electricity DB"]] : []),
    ...(isAdmin() ? [["tus-admin", "edit_note", "Edit Database TUS"]] : []),
    ["ota", "system_update_alt", "OTA Update"],
    ...(isAdmin() ? [["bot", "smart_toy", "Bot Engineering"]] : []),
    ...(isAdmin() ? [["accounts", "manage_accounts", "Accounts"], ["landing-content", "web_asset", "Landing Content"]] : []),
    ["logs", "receipt_long", "Logs"],
  ];

  const online = state.lamps.filter((lamp) => lamp.value > 0).length;
  const assigned = state.lamps.filter((lamp) => lamp.assigned).length;
  const room = activeRoom();

  // Page-specific top bar content
  const pageTopBar = getPageTopBar(state.view, { online, assigned, room, title });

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
              <button class="side-link ${state.view === view ? "active" : ""}" data-view="${view}" ${state.view === view ? 'aria-current="page"' : ""}>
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
            <button class="icon-btn" type="button" data-admin-menu-toggle aria-label="Menu navigasi" aria-controls="mobile-menu" aria-expanded="false">${icon("menu")}</button>
            <button class="icon-btn text-error" data-logout aria-label="Logout">${icon("logout")}</button>
          </div>
        </div>
        <div id="mobile-menu" class="hidden flex-col gap-1 mt-3 pb-2" aria-label="Mobile navigation">
          ${nav
            .map(
              ([view, iconName, label]) => `
              <button class="side-link ${state.view === view ? "active" : ""}" data-view="${view}" ${state.view === view ? 'aria-current="page"' : ""}>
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
function getPageTopBar(view, { online, assigned, room, title }) {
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
      const searchResults = state.rooms.map(r => `
        <button type="button" class="room-search-item px-3 py-2 hover:bg-gray-100 text-sm ${r.id === room?.id ? 'bg-blue-50' : ''}" data-room-id="${escapeHtml(r.id)}">
          <span class="font-medium">${escapeHtml(r.room_name)}</span>
          <span class="text-gray-400 text-xs ml-2">${escapeHtml(r.room_short || r.room_id || r.room_slug || "")}</span>
        </button>
      `).join('');

      return `
        <div class="dashboard-topbar">
          <div class="dashboard-topbar-room">
            <div class="dashboard-room-heading">
              <span class="label">Room aktif</span>
              <strong id="selected-room-name">${escapeHtml(room?.room_short ? `${room.room_short} - ` : "")}${escapeHtml(room?.room_name || "Pilih Ruangan")}</strong>
            </div>
            <div class="relative dashboard-room-search">
              <div class="dashboard-search-field">
                <span class="text-gray-400">${icon("search")}</span>
                <input
                  type="text"
                  id="room-search-input"
                  aria-label="Cari room"
                  placeholder="Cari room..."
                  autocomplete="off"
                >
              </div>
              <div id="room-search-dropdown" class="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg max-h-48 overflow-y-auto z-50 hidden">
                ${searchResults}
              </div>
            </div>
            <div class="dashboard-topbar-actions">
              <button class="btn-action btn-xs" data-sync>${icon("sync")}<span>Sync</span></button>
              ${room ? `<button class="btn-action btn-xs" data-view="settings">${icon("settings")}<span>Settings</span></button>` : ""}
            </div>
          </div>
          <div class="dashboard-topbar-status">
            <div class="flex items-center gap-1">
              ${icon("sensors")}
              <span>Broker</span>
              ${badgeDot}
            </div>
            <div class="hidden xl:flex items-center gap-2">
              <div class="flex items-center gap-1">
                ${icon("lightbulb")}
                <span class="font-semibold">${online}/${state.lamps.length}</span>
              </div>
              <div class="flex items-center gap-1">
                ${icon("link")}
                <span class="font-semibold">${assigned}/${state.lamps.length}</span>
              </div>
            </div>
            ${heartbeatIcon}
            ${room?.aes_key ? `
              <div class="aes-key-display flex items-center gap-1" title="AES Key">
                ${icon("lock")}
                <span class="font-mono text-xs text-gray-600 lg:hidden">${escapeHtml(room.aes_key.substring(0, 8))}...</span>
                <span class="font-mono text-xs text-gray-600 hidden lg:inline">${escapeHtml(room.aes_key)}</span>
              </div>
            ` : ""}
          </div>
        </div>
      `;

    case "settings":
      // Room Settings page - only accessible from Dashboard
      return `
        <div class="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex items-center gap-3">
            <button class="btn-action" data-view="dashboard">${icon("arrow_back")}<span>Back</span></button>
            ${icon("settings")}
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
            ${icon("database")}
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
            ${icon("system_update_alt")}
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
            ${icon("receipt_long")}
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
            ${icon("bolt")}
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
            ${icon("manage_accounts")}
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
            ${icon("web_asset")}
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
            ${icon("edit_note")}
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
            ${icon("dashboard")}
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
  const lampFilter = state.dashboardLampFilter;
  const latestAck = Object.values(state.commandAcks ?? {}).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const roomOptions = state.rooms
    .map((item) => `<option value="${item.id}" ${item.id === room.id ? "selected" : ""}>${item.room_name}</option>`)
    .join("");

  const selectedLamp = state.lamps.find((lamp) => (lamp.alias || lamp.name) === state.selectedMappingLamp) ?? state.lamps[0];
  const mapping = { ...defaultState.mappingDraft, ...(state.mappingDraft ?? {}) };

  return renderShell(
    `
      <div class="smart-home-workspace">
      <section class="smart-home-layout">
        <!-- Live Lamp State + Quick Command in one box -->
        <div class="panel smart-home-lamps">
          <div class="panel-head smart-home-section-head">
            <div><p class="label">Kontrol room</p><h2>Live Lamp State</h2><p class="panel-subtle">Pantau status lampu dan kirim perintah ke room aktif.</p></div>
            <span class="smart-home-summary" data-dashboard-mapping-count>${assigned} / ${state.lamps.length} terpetakan</span>
          </div>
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
                <button class="btn-primary btn-sm" type="button" data-command-lamp-on ${state.lamps.length ? "" : "disabled"}>${icon("toggle_on")}ON</button>
                <button class="btn-secondary btn-sm" type="button" data-command-lamp-off ${state.lamps.length ? "" : "disabled"}>${icon("toggle_off")}OFF</button>
                <button class="btn-secondary btn-sm" type="button" data-command-lamp-dim ${state.lamps.length ? "" : "disabled"}>${icon("tune")}Dim</button>
              </div>
              ${latestAck ? `<span class="ack-inline">${latestAck.stage} ${latestAck.ok === false ? "✗" : "✓"}</span>` : ""}
            </form>
          </div>
          <div class="dashboard-lamp-toolbar">
            <div><strong>Status lampu</strong><p>Filter berdasarkan kondisi saat ini</p></div>
            <div class="dashboard-lamp-filters" role="group" aria-label="Filter status lampu">
              ${[["all", "Semua", state.lamps.length], ["on", "ON", online], ["off", "OFF", state.lamps.length - online]].map(([key, label, count]) => `
                <button type="button" data-dashboard-lamp-filter="${key}" aria-pressed="${key === lampFilter}">${label} <span data-lamp-filter-count>${count}</span></button>
              `).join("")}
            </div>
          </div>
          <div class="status-lamp-grid">
            ${state.lamps
              .map(
                (lamp) => `
                <article class="lamp-status-box ${lamp.value > 0 ? "active" : ""}" title="${escapeHtml(lamp.name)}" ${(lampFilter === "on" && !(lamp.value > 0)) || (lampFilter === "off" && lamp.value > 0) ? "hidden" : ""}>
                  <span class="lamp-dot"></span>
                  <div>
                    <h3>${escapeHtml(lamp.name)}</h3>
                    <p>${escapeHtml(groupLabel(lamp.group))}</p>
                  </div>
                  ${chip(lamp.value > 0 ? "ON" : "OFF", lamp.value > 0 ? "ok" : "neutral")}
                </article>`,
              )
              .join("")}
          </div>
          <p class="dashboard-lamp-empty" data-dashboard-lamp-empty hidden>Tidak ada lampu untuk filter ini.</p>
        </div>

        <!-- Right column -->
        <div class="right-column-stack">
          <!-- Group Zones -->
          <div class="panel">
            <div class="panel-head"><div><p class="label">Kontrol grup</p><h2>Room Zones</h2><p class="panel-subtle">Nyalakan atau matikan lampu per zona.</p></div></div>
            <div class="space-y-2 text-sm">
              ${activeGroups()
                .map(
                  (group, id) => `
                  <div class="group-row">
                    <div><strong>${escapeHtml(group)}</strong><span class="text-muted text-xs ml-2">${state.lamps.filter((lamp) => lamp.group === id).length} lampu</span></div>
                    <div class="flex gap-1">
                      <button class="icon-btn" data-group-off="${id}" aria-label="Matikan ${escapeHtml(group)}">${icon("toggle_off")}</button>
                      <button class="icon-btn primary" data-group-on="${id}" aria-label="Nyalakan ${escapeHtml(group)}">${icon("toggle_on")}</button>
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
                  ${activeGroups().map((group, id) => `<option value="${id}" ${Number(mapping.group ?? 0) === id ? "selected" : ""}>${group}</option>`).join("")}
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
              <div class="gateway-test-actions mt-3 pt-3 border-t border-gray-200">
                <p class="label text-xs mb-2">Gateway Control</p>
                <div class="flex gap-2">
                  <button class="btn-danger flex-1 text-xs" type="button" data-gateway-action="reboot">
                    ${icon("restart_alt")} Reboot
                  </button>
                  <button class="btn-secondary flex-1 text-xs" type="button" data-gateway-action="mapping_inject">
                    ${icon("restore")} Inject Map
                  </button>
                </div>
              </div>
            </div>
          </form>
        </section>

        <!-- Right: Mapping Summary Database -->
        <section class="panel">
          <div class="panel-head"><div><p class="label">Mapping Database</p><h2>Rangkuman Mapping</h2><p class="text-xs text-muted">Data bersumber dari gateway</p></div>
            <button class="btn-secondary" type="button" data-sync-mappings>${icon("sync")}Sync dari Gateway</button>
          </div>
          <div class="mapping-summary-list" data-mapping-summary>
            ${renderMappingSummaryTable(state.lampMappings, state.rooms)}
          </div>
        </section>
      </div>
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
            <label class="field-label">Site ID<input class="input" name="site_id" value="${room.site_id || ""}" placeholder="hotel-a"></label>
            <label class="field-label">Floor ID<input class="input" name="floor_id" value="${room.floor_id || ""}" placeholder="floor-03"></label>
            <label class="field-label">Room ID<input class="input" name="room_id" value="${room.room_id || ""}" placeholder="room-301"></label>
            <label class="field-label">Room Name<input class="input" name="room_name" value="${room.room_name}"></label>
            <label class="field-label">Unit Type
              <select class="input" name="unit_type" data-unit-type-select>
                <option value="" ${room.unit_type ? "" : "selected"}>Pilih tipe unit</option>
                ${["1BR", "2BR", "PENTHOUSE"].map((option) => {
                  const current = String(room.unit_type || "").toUpperCase().replace(/\s+/g, "");
                  return `<option value="${option}" ${current === option ? "selected" : ""}>${option}</option>`;
                }).join("")}
              </select>
            </label>
            <label class="field-label">Lamp Count<input class="input" name="lamp_count" type="number" min="0" max="64" value="${room.lamp_count}"></label>
            <label class="field-label">Group Count<input class="input" name="group_count" type="number" min="0" max="16" value="${room.group_count}"></label>
            <p class="helper-text">Katalog lampu dan grup diambil dari data gateway yang tersimpan di PocketBase.</p>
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
  const landing = landingEditorContent(state.landingContent);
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
          <div class="panel-head"><div><p class="label">Coordination Line</p><h2>Gambar dan keterangan tiap line</h2><p class="panel-subtle">Maksimal 40 kartu. Gambar besar dikompres otomatis saat disimpan.</p></div></div>
          <div class="landing-admin-split mb-6 coordination-section-image-admin">
            <img src="${escapeHtml(landing.teamImage)}" alt="Team engineering">
            <div class="control-form">
              <input type="hidden" name="team_image" value="${escapeHtml(landing.teamImage)}">
              <label class="field-label">Backup Gambar Section<input class="input" type="file" name="team_image_file" accept="image/*"></label>
              <p class="helper-text">Gambar untuk section ini; kartu memakai gambar line masing-masing bila tersedia.</p>
            </div>
          </div>
          <div class="landing-admin-grid" data-team-grid data-team-next="${landing.team.length}">
            ${landing.team.map((member, index) => teamAdminCard(member, index)).join("")}
          </div>
          <p><button class="btn-secondary" type="button" data-team-add>${icon("add")}Tambah kartu</button></p>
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
    "Kelola gambar jadwal dan tim engineering.",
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
      <button class="icon-btn" type="button" data-lamp-step-minus="${scope}" aria-label="Lampu sebelumnya" ${selectedLamp ? "" : "disabled"}>${icon("remove")}</button>
      <div class="lamp-stepper-display">
        <strong>${escapeHtml(selectedLamp?.name ?? "No Lamp")}</strong>
        <span>${selectedLamp ? escapeHtml(groupLabel(selectedLamp.group)) : "-"}</span>
      </div>
      <button class="icon-btn primary" type="button" data-lamp-step-plus="${scope}" aria-label="Lampu berikutnya" ${selectedLamp ? "" : "disabled"}>${icon("add")}</button>
      <input type="hidden" name="lamp" value="${escapeHtml(selectedLamp?.alias || selectedLamp?.name || "")}">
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
  botTicketListUpdatePending = false;
  destroyBotDashboardCharts();
  const app = document.querySelector("#app");
  const activeElement = document.activeElement;
  const preserveTicketSearch =
    state.view === "bot" &&
    activeElement?.matches?.('[data-bot-search-form] input[name="query"]');
  const preserveGroupSearch = state.view === "bot" && activeElement?.matches?.("[data-bot-group-search]");
  const preserveRoomSearch = state.view === "room-database" && activeElement?.matches?.("[data-action='room-search']");
  const ticketSearchValue = preserveTicketSearch ? activeElement.value : state.bot.query;
  if (preserveTicketSearch) state.bot.query = ticketSearchValue;
  const searchSelection = preserveTicketSearch || preserveGroupSearch || preserveRoomSearch
    ? {
        start: activeElement.selectionStart,
        end: activeElement.selectionEnd,
        direction: activeElement.selectionDirection,
      }
    : null;
  if (state.view === "setup") app.innerHTML = renderSetup();
  else if (state.view === "login") app.innerHTML = renderLogin();
  else if (state.view === "register") app.innerHTML = renderRegister();
  else if (state.view === "landing") app.innerHTML = renderLanding();
  else if (state.view === "electricity") app.innerHTML = renderElectricity();
  else if (state.view === "tus-database") app.innerHTML = renderTusDatabase();
  else if (state.view === "bot-inbox") app.innerHTML = renderBotInboxPage({ state, ui: { brandLogo, escapeHtml, icon, chip } });
  else if (!state.loggedIn) app.innerHTML = renderLogin();
  else if (state.view === "tus-admin") app.innerHTML = renderTusAdmin();
  else if (state.view === "bot") app.innerHTML = isAdmin() ? renderBotAdmin() : renderDashboard();
  else if (state.view === "room-database") {
    app.innerHTML = renderRoomDatabase();
  }
  else if (state.view === "electricity-admin") app.innerHTML = renderElectricityAdmin();
  else if (state.view === "checklist") {
    app.innerHTML = renderShell(`<div data-checklist-root></div>`, "Checklist Harian", "Isi checklist harian dan per shift beserta foto bukti.");
  }
  else if (state.view === "settings") app.innerHTML = renderSettings();
  else if (state.view === "ota") app.innerHTML = renderOtaUpdate();
  else if (state.view === "accounts") app.innerHTML = renderAccounts();
  else if (state.view === "landing-content") app.innerHTML = renderLandingContentAdmin();
  else if (state.view === "logs") app.innerHTML = renderLogsPage();
  else app.innerHTML = renderDashboard();

  if (state.view !== "landing") document.querySelector("[data-schedule-zoom-dialog]")?.close();

  // Update heartbeat display after render
  updateHeartbeatDisplay();

  // Update slide dots for landing page
  if (state.view === "landing") {
    updateSlideDots();
  }

  bindEvents();
  updateLampStatusGrid();
  if (state.view === "checklist" && state.loggedIn) {
    mountChecklistPage(document.querySelector("[data-checklist-root]"), {
      apiRequest,
      isAdmin: isAdmin(),
      userName: state.currentUser?.name || state.currentUser?.email || "",
    });
  }
  renderBotDashboardCharts(
    document.querySelector("[data-bot-dashboard-content]"),
    state.bot.stats,
    state.bot.tokenPurchaseSummary,
  );
  updateBotTicketSelectionUI();
  if (preserveTicketSearch) {
    const searchInput = app.querySelector('[data-bot-search-form] input[name="query"]');
    if (searchInput) searchInput.value = ticketSearchValue || "";
    searchInput?.focus({ preventScroll: true });
    if (searchInput && searchSelection?.start != null && searchSelection.end != null) {
      searchInput.setSelectionRange(searchSelection.start, searchSelection.end, searchSelection.direction);
    }
  }
  if (preserveGroupSearch) {
    const searchInput = app.querySelector("[data-bot-group-search]");
    searchInput?.focus({ preventScroll: true });
    if (searchInput && searchSelection?.start != null && searchSelection.end != null) {
      searchInput.setSelectionRange(searchSelection.start, searchSelection.end, searchSelection.direction);
    }
  }
  if (preserveRoomSearch) {
    const searchInput = app.querySelector("[data-action='room-search']");
    searchInput?.focus({ preventScroll: true });
    if (searchInput && searchSelection?.start != null && searchSelection.end != null) {
      searchInput.setSelectionRange(searchSelection.start, searchSelection.end, searchSelection.direction);
    }
  }
}

// Update slide dots based on current slide (18s cycle, 6s per slide)
function updateSlideDots() {
  const dots = document.querySelectorAll(".landing-slide-dots .dot");
  if (!dots.length) return;

  // Calculate current slide based on time
  const totalCycleTime = 18000; // 18 seconds total animation
  const slideTime = 6000; // 6 seconds per slide
  const currentTime = Date.now() % totalCycleTime;
  const currentSlide = Math.floor(currentTime / slideTime);

  dots.forEach((dot, index) => {
    if (index === currentSlide) {
      dot.classList.add("active");
    } else {
      dot.classList.remove("active");
    }
  });
}

document.addEventListener("click", (event) => {
  if (!event.target.closest("#room-search-input") && !event.target.closest("#room-search-dropdown")) {
    document.getElementById("room-search-dropdown")?.classList.add("hidden");
  }
  document.querySelectorAll("[data-searchable-select].open").forEach((container) => {
    container.classList.remove("open");
    const dropdown = container.querySelector("[data-dropdown]");
    if (dropdown) dropdown.hidden = true;
  });
});

function bindEvents() {
  bindScheduleZoom(document);
  document.querySelector("[data-admin-menu-toggle]")?.addEventListener("click", (event) => {
    const menu = document.getElementById("mobile-menu");
    if (!menu) return;
    const expanded = menu.classList.toggle("hidden") === false;
    event.currentTarget.setAttribute("aria-expanded", String(expanded));
  });
  document.querySelectorAll("[data-dashboard-lamp-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      state.dashboardLampFilter = button.dataset.dashboardLampFilter;
      updateLampStatusGrid();
    });
  });
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextView = button.dataset.view;
      const publicViews = ["landing", "electricity", "tus-database", "bot-inbox"];
      if (!publicViews.includes(nextView) && !authToken) {
        navigateTo(state.setupRequired ? "setup" : "login");
      } else {
        navigateTo(nextView);
        const scrollTarget = button.dataset.scroll;
        if (scrollTarget) document.getElementById(scrollTarget)?.scrollIntoView({ behavior: "smooth" });
      }
    });
  });
  document.querySelector("[data-public-nav-toggle]")?.addEventListener("click", () => {
    const menu = document.querySelector("[data-public-nav-menu]");
    if (menu) menu.hidden = !menu.hidden;
  });
  document.querySelectorAll("[data-login]").forEach((button) => {
    button.addEventListener("click", () => {
      authToken = "";
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      state.loggedIn = false;
      state.currentUser = null;
      navigateTo(state.setupRequired ? "setup" : "login");
    });
  });
  const teamGrid = document.querySelector("[data-team-grid]");
  if (teamGrid) {
    document.querySelector("[data-team-add]")?.addEventListener("click", () => {
      if (teamGrid.querySelectorAll("[data-team-card]").length >= MAX_LANDING_TEAM_MEMBERS) {
        window.alert(`Maksimal ${MAX_LANDING_TEAM_MEMBERS} kartu Coordination Line.`);
        return;
      }
      const index = Number(teamGrid.dataset.teamNext || 0);
      teamGrid.dataset.teamNext = String(index + 1);
      teamGrid.insertAdjacentHTML("beforeend", teamAdminCard({ role: "", name: "", text: "", image: "", icon: "person" }, index));
    });
    teamGrid.addEventListener("click", (event) => {
      const button = event.target.closest("[data-team-remove]");
      if (button && window.confirm("Hapus kartu ini? Perubahan tersimpan setelah klik Simpan.")) button.closest("[data-team-card]")?.remove();
    });
  }
  document.querySelectorAll("[data-team-scroll]").forEach((button) => {
    button.addEventListener("click", () => {
      const rail = document.querySelector("[data-team-rail]");
      const direction = Number(button.dataset.teamScroll || 1);
      rail?.scrollBy({ left: direction * Math.round(rail.clientWidth * 0.86), behavior: "smooth" });
    });
  });
  document.querySelector("[data-register-link]")?.addEventListener("click", () => {
    navigateTo("register");
  });
  document.querySelector("[data-login-link]")?.addEventListener("click", () => {
    navigateTo(state.setupRequired ? "setup" : "login");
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
      navigateTo("dashboard");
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
      addLog("auth", "User signed in", result.user.email);
      await syncStateFromBackend({ background: false });
      if (isAdmin()) await loadUsers();
      startBackendPolling();
      navigateTo("dashboard");
    } catch (error) {
      state.authError = humanizeAuthError(error.message);
      if (error.message === "setup_required") state.view = "setup";
      addLog("auth-error", "Login gagal", error.message);
      render();
    }
  });
  document.querySelector("[data-confirm-verification]")?.addEventListener("click", async () => {
    try {
      await apiRequest("/auth/verify-email", {
        method: "POST",
        auth: false,
        body: JSON.stringify({ token: emailVerificationToken }),
      });
      emailVerificationToken = "";
      state.authError = "";
      state.authNotice = "Email berhasil diverifikasi. Silakan login.";
    } catch (error) {
      state.authError = `Verifikasi gagal: ${error.message}`;
    }
    render();
  });
  document.querySelector("[data-resend-verification]")?.addEventListener("click", async () => {
    const form = document.querySelector("[data-login-form]");
    const data = Object.fromEntries(new FormData(form));
    try {
      await apiRequest("/auth/resend-verification", {
        method: "POST",
        auth: false,
        body: JSON.stringify({ identity: data.email, password: data.password }),
      });
      state.authError = "";
      state.authNotice = "Permintaan verifikasi dikirim. Periksa inbox dan spam.";
    } catch (error) {
      state.authNotice = "";
      state.authError = humanizeAuthError(error.message);
    }
    render();
  });
  document.querySelector("[data-register-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.authError = "";
    state.authNotice = "";
    try {
      const result = await apiRequest("/auth/register", {
        method: "POST",
        body: JSON.stringify({ name: data.name, username: data.username, email: data.email, password: data.password }),
      });
      state.authError = "";
      state.currentUser = null;
      state.loggedIn = false;
      addLog("auth", "User registered", result.user.email);
      navigateTo("login");
      state.authNotice = result.verificationRequested
        ? "Registrasi berhasil. Periksa email untuk memverifikasi akun sebelum login."
        : "Akun dibuat, tetapi permintaan email gagal. Gunakan tombol kirim ulang.";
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
    await saveLandingContentFromForm(event.currentTarget);
  });
  document.querySelector("[data-electricity-search]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (state.electricitySearchMode === "token") {
      state.tokenPublic.query = String(data.query || "").trim();
      state.tokenPublic.page = 1;
      loadTokenPublic();
      return;
    }
    if (state.electricitySearchMode === "kwh") {
      currentElectricityPlannerItems();
      state.electricityKwhSorted = false;
      saveState();
      render();
      return;
    }
    state.electricityQuery = String(data.query || "").trim();
    saveState();
    render();
    requestAnimationFrame(() => document.querySelector("#electricity-results")?.scrollIntoView({ block: "start" }));
  });
  document.querySelector("[data-electricity-clear]")?.addEventListener("click", () => {
    state.electricityQuery = "";
    state.electricitySearchDrafts.room = "";
    saveState();
    render();
  });
  document.querySelector("[data-electricity-search-type]")?.addEventListener("change", (event) => {
    state.electricitySearchMode = event.currentTarget.value;
    render();
  });
  document.querySelector("[data-electricity-search] [name=query]")?.addEventListener("input", (event) => {
    state.electricitySearchDrafts[state.electricitySearchMode] = event.currentTarget.value;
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

  // ===== Bot Engineering =====
  document.querySelectorAll("[data-bot-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.bot.tab = button.dataset.botTab || "dashboard";
      if (state.bot.tab === "tickets") state.bot.ticketPage = 1;
      if (state.bot.tab === "tokens") state.bot.tokenPurchasePage = 1;
      saveState();
      render();
      loadBotData({ silent: true });
      if (state.bot.tab === "history") loadTicketHistory({ groups: true });
    });
  });
  document.querySelector("[data-bot-history-refresh]")?.addEventListener("click", () => loadTicketHistory({ groups: true }));
  const ticketHistoryForm = document.querySelector("[data-bot-history-form]");
  ticketHistoryForm?.addEventListener("input", () => {
    state.bot.ticketHistoryDraft = Object.fromEntries(new FormData(ticketHistoryForm));
  });
  ticketHistoryForm?.addEventListener("change", () => {
    state.bot.ticketHistoryDraft = Object.fromEntries(new FormData(ticketHistoryForm));
  });
  ticketHistoryForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitTicketHistory(ticketHistoryForm);
  });
  document.querySelector("[data-bot-history-confirm]")?.addEventListener("click", startTicketHistory);
  document.querySelector("[data-bot-history-cancel]")?.addEventListener("click", () => {
    state.bot.ticketHistoryConfirming = false;
    render();
  });
  document.querySelectorAll("[data-bot-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const action = button.dataset.botAction || "";
      if (!action) return;
      if (action === "reload") {
        loadBotData();
        return;
      }
      if (action === "logout" && !window.confirm("Logout akan menghapus sesi WhatsApp tertaut. Lanjutkan?")) {
        return;
      }
      if (
        action === "reset" &&
        !window.confirm("Sesi WhatsApp tersimpan di server akan dihapus dan pairing baru dimulai. Anda perlu memindai QR lagi. Data ticket tidak dihapus. Lanjutkan?")
      ) {
        return;
      }
      runBotSessionAction(action);
    });
  });
  document.querySelectorAll("[data-bot-status-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      state.bot.statusFilter = button.dataset.botStatusFilter || "";
      state.bot.ticketPage = 1;
      saveState();
      render();
      loadBotData({ silent: true });
    });
  });
  document.querySelectorAll("[data-bot-type-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      state.bot.typeFilter = button.dataset.botTypeFilter || "";
      state.bot.ticketPage = 1;
      saveState();
      render();
      loadBotData({ silent: true });
    });
  });
  document.querySelector("[data-bot-ticket-export]")?.addEventListener("click", (event) => {
    downloadBotTicketsExcel(event.currentTarget);
  });
  const botSearchForm = document.querySelector("[data-bot-search-form]");
  const botSearchInput = botSearchForm?.querySelector('input[name="query"]');
  const updateBotSearch = () => {
    state.bot.query = botSearchInput?.value || "";
    state.bot.ticketPage = 1;
    saveState();
    applyBotTicketFilters();
    if (botSearchDebounceTimer) clearTimeout(botSearchDebounceTimer);
    botSearchDebounceTimer = setTimeout(() => {
      botSearchDebounceTimer = null;
      loadBotData({ silent: true });
    }, 300);
  };
  botSearchInput?.addEventListener("input", updateBotSearch);
  const botTicketList = document.querySelector("[data-bot-ticket-list]");
  botTicketList?.addEventListener("change", (event) => {
    const input = event.target?.closest?.("[data-bot-ticket-select]");
    if (input && botTicketList.contains(input)) {
      toggleBotTicketSelection(input.dataset.botTicketSelect || "", input.checked);
    }
  });
  document.querySelector("[data-bot-ticket-select-visible]")?.addEventListener("change", (event) => {
    selectVisibleBotTickets(event.currentTarget.checked);
  });
  document.querySelector("[data-bot-ticket-delete-selected]")?.addEventListener("click", deleteSelectedBotTickets);
  botTicketList?.addEventListener("focusout", () => {
    requestAnimationFrame(() => {
      const currentList = document.querySelector("[data-bot-ticket-list]");
      if (
        !botTicketListUpdatePending ||
        state.view !== "bot" ||
        !currentList ||
        currentList.contains(document.activeElement)
      ) {
        return;
      }
      const nextPage = createBotPageTemplate();
      updateBotTicketList(currentList, nextPage.querySelector("[data-bot-ticket-list]"));
    });
  });
  botSearchForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    updateBotSearch();
    if (botSearchDebounceTimer) clearTimeout(botSearchDebounceTimer);
    botSearchDebounceTimer = null;
    loadBotData({ silent: true });
  });
  const botTicketPagination = document.querySelector("[data-bot-ticket-pagination]");
  botTicketPagination?.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-bot-ticket-page]");
    if (!button || button.disabled) return;
    state.bot.ticketPage = Math.max(1, Number(button.dataset.botTicketPage) || 1);
    saveState();
    loadBotData({ silent: true });
  });
  document.querySelector("[data-bot-token-purchase-search-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    state.bot.tokenPurchaseQuery = form.querySelector('input[name="query"]')?.value || "";
    state.bot.tokenPurchasePage = 1;
    saveState();
    loadBotData({ silent: true });
  });
  document.querySelector("[data-bot-token-purchase-new]")?.addEventListener("click", () => openBotTokenPurchaseForm());
  document.querySelectorAll("[data-bot-token-purchase-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      const purchase = state.bot.tokenPurchases.find((item) => item.id === button.dataset.botTokenPurchaseEdit);
      if (purchase) openBotTokenPurchaseForm(purchase);
    });
  });
  const tokenPurchaseForm = document.querySelector("[data-bot-token-purchase-form]");
  tokenPurchaseForm?.addEventListener("input", () => readBotTokenPurchaseDraft(tokenPurchaseForm));
  tokenPurchaseForm?.querySelector('[name="photo"]')?.addEventListener("change", (event) => {
    if (state.bot.tokenPurchaseDraft) {
      state.bot.tokenPurchaseDraft.photo = event.currentTarget.files?.[0] || null;
      render();
    }
  });
  tokenPurchaseForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotTokenPurchaseFromForm(event.currentTarget);
  });
  document.querySelector("[data-bot-token-purchase-cancel]")?.addEventListener("click", () => {
    if (state.bot.tokenPurchaseSaving) return;
    state.bot.tokenPurchaseDraft = null;
    render();
  });
  const tokenBalanceForm = document.querySelector("[data-bot-token-balance-form]");
  tokenBalanceForm?.querySelector('input[name="balance"]')?.addEventListener("input", (event) => {
    state.bot.tokenBalanceDraft = event.currentTarget.value;
  });
  tokenBalanceForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotTokenBalanceFromForm(event.currentTarget);
  });
  const alertForm = document.querySelector("[data-bot-token-alert-form]");
  document.querySelector("[data-bot-token-groups-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const tokenSourceGroupId = form.elements.source.value;
    const tokenSaveGroupId = form.elements.target.value;
    button.disabled = true;
    try {
      const result = await apiRequest("/bot/settings", {
        method: "PUT",
        body: JSON.stringify({ settings: { tokenSourceGroupId, tokenSaveGroupId } }),
      });
      state.bot.settings = result.settings;
      state.bot.error = "";
      state.bot.notice = "Pengaturan grup token berhasil disimpan.";
      render();
    } catch (error) {
      window.alert(`Pengaturan grup token gagal disimpan: ${error.message}`);
      button.disabled = false;
    }
  });
  const tokenSendersForm = document.querySelector("[data-bot-token-senders-form]");
  tokenSendersForm?.addEventListener("change", () => {
    state.bot.tokenSenderDraft = [...tokenSendersForm.querySelectorAll('[name="token_sender_ids"]:checked')]
      .map((input) => input.value);
  });
  tokenSendersForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotTokenSenders();
  });
  document.querySelector("[data-bot-token-senders-load]")?.addEventListener("click", () => loadBotContacts());
  alertForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotTokenAlertFromForm(event.currentTarget);
  });
  alertForm?.addEventListener("click", (event) => {
    const addButton = event.target?.closest?.("[data-bot-token-alert-add]");
    const removeButton = event.target?.closest?.("[data-bot-token-alert-remove]");
    const loadButton = event.target?.closest?.("[data-bot-token-alert-load-contacts]");
    if (!addButton && !removeButton && !loadButton) return;
    readBotTokenAlertDraft(alertForm);
    const alert = state.bot.tokenAlert;
    if (addButton && alert) {
      alert.recipients = [
        ...alert.recipients,
        { id: addButton.dataset.botTokenAlertAdd, name: addButton.dataset.name || "" },
      ];
      render();
    } else if (removeButton && alert) {
      alert.recipients = alert.recipients.filter((item) => item.id !== removeButton.dataset.botTokenAlertRemove);
      render();
    } else if (loadButton) {
      loadBotContacts();
    }
  });
  alertForm?.querySelector("[data-bot-token-alert-contact-search]")?.addEventListener("input", (event) => {
    readBotTokenAlertDraft(alertForm);
    state.bot.contactQuery = event.currentTarget.value;
    render();
    const input = document.querySelector("[data-bot-token-alert-contact-search]");
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
  document.querySelector("[data-bot-token-admin-fee-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotTokenAdminFeeFromForm(event.currentTarget);
  });
  document.querySelector("[data-bot-token-balance-topup-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    topUpBotTokenBalanceFromForm(event.currentTarget);
  });
  document.querySelector("[data-bot-token-purchase-pagination]")?.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-bot-token-purchase-page]");
    if (!button || button.disabled) return;
    state.bot.tokenPurchasePage = Math.max(1, Number(button.dataset.botTokenPurchasePage) || 1);
    saveState();
    loadBotData({ silent: true });
  });
  document.querySelector("[data-bot-token-purchase-export]")?.addEventListener("click", (event) => {
    downloadBotTokenPurchasesExcel(event.currentTarget);
  });
  document.querySelector("[data-bot-token-purchase-pdf]")?.addEventListener("click", (event) => {
    downloadBotTokenPurchasesPdf(event.currentTarget);
  });
  botTicketList?.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-bot-ticket-save]");
    if (button && botTicketList.contains(button)) {
      saveBotTicket(button.dataset.botTicketSave || "");
    }
  });
  document.querySelector("[data-bot-settings-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotSettingsFromForm(event.currentTarget);
  });
  document.querySelector("[data-bot-google-nest-scan]")?.addEventListener("click", scanGoogleNestDevices);
  document.querySelector("[data-bot-google-nest-manual-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const ip = String(event.currentTarget.querySelector("[data-bot-google-nest-manual-ip]")?.value || "").trim();
    saveGoogleNestIp(ip);
  });
  document.querySelectorAll("[data-bot-google-nest-use]")?.forEach((button) => {
    button.addEventListener("click", () => saveGoogleNestIp(button.dataset.botGoogleNestUse || ""));
  });
  document.querySelector("[data-bot-google-nest-clear]")?.addEventListener("click", () => saveGoogleNestIp(""));
  document.querySelector("[data-bot-send-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    sendBotMessageFromForm(event.currentTarget);
  });
  document.querySelector("[data-bot-group-search]")?.addEventListener("input", (event) => {
    state.bot.groupQuery = event.currentTarget.value;
    document.querySelectorAll("[data-bot-group-list]").forEach((list) => {
      const rows = [...list.querySelectorAll("[data-bot-group-row]")];
      rows.forEach((row) => {
        row.hidden = !matchesBotGroupSearch(row.querySelector("[data-bot-group-search-text]")?.dataset.botGroupSearchText, state.bot.groupQuery);
      });
      const empty = list.querySelector("[data-bot-group-empty]");
      if (empty) empty.hidden = !rows.length || rows.some((row) => !row.hidden);
    });
  });
  const botGroupsForm = document.querySelector("[data-bot-groups-form]");
  botGroupsForm?.addEventListener("change", () => {
    state.bot.allowedGroupDraft = [...botGroupsForm.querySelectorAll('[name="allowed_group_ids"]:checked')]
      .map((input) => input.value);
  });
  botGroupsForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotGroupAllowlist(event.currentTarget);
  });
  const checklistGroupsForm = document.querySelector("[data-bot-checklist-groups-form]");
  checklistGroupsForm?.addEventListener("change", () => {
    state.bot.checklistGroupDraft = [...checklistGroupsForm.querySelectorAll('[name="checklist_group_ids"]:checked')]
      .map((input) => input.value);
  });
  checklistGroupsForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveBotChecklistGroups(event.currentTarget);
  });
  document.querySelector("[data-bot-groups-refresh]")?.addEventListener("click", () => {
    state.bot.whatsappGroupsFetchedAt = 0;
    state.bot.whatsappGroups = [];
    state.bot.allowedGroupIds = [];
    loadBotData();
  });
  const botScheduleForm = document.querySelector("[data-bot-schedule-form]");
  if (botScheduleForm) {
    updateBotScheduleFormVisibility(botScheduleForm);
    botScheduleForm.addEventListener("change", (event) => {
      if (event.target?.name === "frequency") updateBotScheduleFormVisibility(botScheduleForm);
      if (event.target?.name === "start_at") updateBotScheduleFormVisibility(botScheduleForm);
    });
    botScheduleForm.addEventListener("submit", (event) => {
      event.preventDefault();
      submitBotSchedule(event.currentTarget);
    });
  }
  document.querySelector("[data-bot-schedule-refresh-groups]")?.addEventListener("click", () => {
    state.bot.scheduleGroupsFetchedAt = 0;
    state.bot.scheduleGroups = [];
    loadBotData();
  });
  document.querySelector("[data-bot-schedule-export]")?.addEventListener("click", (event) => {
    downloadBotSchedulesExcel(event.currentTarget);
  });
  document.querySelectorAll("[data-bot-schedule-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      updateBotSchedule(button.dataset.botScheduleToggle || "", button.dataset.active === "true");
    });
  });
  document.querySelectorAll("[data-bot-schedule-delete]").forEach((button) => {
    button.addEventListener("click", () => {
      deleteBotSchedule(button.dataset.botScheduleDelete || "");
    });
  });

  // ===== Bot Inbox (halaman publik Data Masuk) =====
  document.querySelectorAll("[data-bot-inbox-type]").forEach((button) => {
    button.addEventListener("click", () => {
      state.botInbox.type = button.dataset.botInboxType || "";
      state.botInbox.pagination.page = 1;
      saveState();
      loadBotInbox();
    });
  });
  document.querySelectorAll("[data-bot-inbox-status]").forEach((button) => {
    button.addEventListener("click", () => {
      state.botInbox.status = button.dataset.botInboxStatus || "";
      state.botInbox.pagination.page = 1;
      saveState();
      loadBotInbox();
    });
  });
  document.querySelector("[data-bot-inbox-refresh]")?.addEventListener("click", () => loadBotInbox());
  document.querySelector("[data-bot-inbox-type-select]")?.addEventListener("change", (event) => {
    state.botInbox.type = event.currentTarget.value;
    state.botInbox.pagination.page = 1;
    saveState();
    loadBotInbox();
  });
  document.querySelector("[data-bot-inbox-status-select]")?.addEventListener("change", (event) => {
    state.botInbox.status = event.currentTarget.value;
    state.botInbox.pagination.page = 1;
    saveState();
    loadBotInbox();
  });
  document.querySelector("[data-token-public-search-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    state.tokenPublic.query = String(new FormData(event.currentTarget).get("query") || "").trim();
    state.tokenPublic.page = 1;
    saveState();
    loadTokenPublic();
  });
  document.querySelector("[data-token-public-refresh]")?.addEventListener("click", () => loadTokenPublic());
  document.querySelectorAll("[data-token-public-page]").forEach((button) => {
    button.addEventListener("click", () => {
      state.tokenPublic.page = Math.max(1, Number(button.dataset.tokenPublicPage) || 1);
      loadTokenPublic();
    });
  });
  document.querySelector("[data-bot-inbox-search-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    state.botInbox.query = String(data.query || "").trim();
    state.botInbox.pagination.page = 1;
    saveState();
    loadBotInbox();
  });
  document.querySelectorAll("[data-bot-inbox-page]").forEach((button) => {
    button.addEventListener("click", () => {
      state.botInbox.pagination.page = Math.max(1, Number(button.dataset.botInboxPage) || 1);
      loadBotInbox();
    });
  });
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
      materialEdit = "";
      materialFormError = "";
      if (state.tusTab === "material") loadMaterials();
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
  document.querySelector("[data-material-search]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    materialQuery = String(new FormData(event.currentTarget).get("query") || "").trim();
    render();
  });
  document.querySelector("[data-material-clear]")?.addEventListener("click", () => {
    materialQuery = "";
    render();
  });
  document.querySelectorAll("[data-material-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      materialEdit = button.dataset.materialEdit;
      materialFormError = "";
      render();
    });
  });
  document.querySelectorAll("[data-material-delete]").forEach((button) => {
    button.addEventListener("click", () => deleteMaterial(button.dataset.materialDelete));
  });
  document.querySelector("[data-material-cancel]")?.addEventListener("click", () => {
    materialEdit = "";
    materialFormError = "";
    render();
  });
  document.querySelector("[data-material-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    saveMaterialFromForm(event.currentTarget);
  });
  document.querySelector("[data-electricity-admin-search]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    state.electricityAdminQuery = String(new FormData(event.currentTarget).get("query") || "").trim();
    state.electricityAdminPage = 1;
    render();
  });
  document.querySelector("[data-electricity-admin-clear]")?.addEventListener("click", () => {
    state.electricityAdminQuery = "";
    state.electricityAdminPage = 1;
    render();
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
    currentElectricityPlannerItems();
    state.electricityKwhSorted = true;
    saveState();
    render();
  });
  document.querySelector("[data-electricity-kwh-generate]")?.addEventListener("click", () => {
    currentElectricityPlannerItems();
    state.electricityKwhSorted = false;
    saveState();
    render();
  });
  document.querySelector("[data-electricity-kwh-reset]")?.addEventListener("click", () => {
    if (!window.confirm("Kosongkan daftar dan isian KWH yang sedang dikerjakan? Data yang sudah tersimpan tidak akan dihapus.")) return;
    state.electricityKwhInput = "";
    state.electricityKwhSorted = false;
    state.electricityKwhValues = {};
    state.electricitySearchDrafts.kwh = "";
    saveState();
    render();
  });
  document.querySelectorAll("[data-electricity-kwh-value]").forEach((input) => {
    input.addEventListener("input", () => {
      state.electricityKwhValues[input.dataset.electricityKwhValue] = input.value;
    });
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
      stopBackendPolling();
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

  document.querySelector("[data-mapping-room-select]")?.addEventListener("change", (event) => {
    selectProvisioningRoom(event.currentTarget.value);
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
        unit_type: button.dataset.unitType,
        smarthome_status: button.dataset.smarthomeStatus,
        aes_key: button.dataset.aesKey,
      });
    });
  });

  document.querySelector("[data-action='generate-aes-input']")?.addEventListener("click", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    document.getElementById("room-aes-key").value = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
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

  document.querySelector("[data-action='room-search']")?.addEventListener("input", (event) => {
    dbRoomSearchQuery = event.currentTarget.value;
    dbRoomPage = 1;
    render();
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
    const totalPages = Math.ceil(filteredDatabaseRooms().length / dbRoomPageSize);
    if (dbRoomPage < totalPages) { dbRoomPage++; render(); }
  });
  document.querySelector("[data-action='dbroom-last']")?.addEventListener("click", () => {
    dbRoomPage = Math.ceil(filteredDatabaseRooms().length / dbRoomPageSize);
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

  // Lamp Mapping sync handler
  document.querySelector("[data-sync-mappings]")?.addEventListener("click", async () => {
    await syncMappingsFromGateway();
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
    if (room) publish("cmd/gateway/room", { name: room.room_name, base_topic: room.base_topic });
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

  // Firmware Upload Handler (generic for gateway, lcd, nextion)
  document.querySelectorAll("[data-upload-fw]").forEach((button) => {
    button.addEventListener("click", async () => {
      const role = button.getAttribute("data-upload-fw");
      const fileInput = document.querySelector(`[data-fw-file="${role}"]`);
      const versionInput = document.querySelector(`[id="fw-${role}-version"]`);
      const file = fileInput?.files?.[0];

      if (!file) {
        addLog("ota-error", "Pilih file terlebih dahulu", role);
        render();
        return;
      }

      const version = versionInput?.value || file.name.replace(/\.(bin|tft)$/i, "");
      button.disabled = true;
      button.innerHTML = `${icon("hourglass_empty")} Mengupload...`;

      try {
        await uploadFirmwareFile(role, version, file);
        addLog("firmware", "Firmware uploaded", `${role}: ${file.name}`);
        saveState();
        render();
      } catch (error) {
        addLog("firmware-error", "Upload gagal", error.message);
        render();
      }
    });
  });

  // Nextion TFT Upload Handler (with slots)
  document.querySelectorAll("[data-upload-nextion]").forEach((button) => {
    button.addEventListener("click", async () => {
      const slot = button.getAttribute("data-upload-nextion");
      const role = `nextion_${slot}`;
      const fileInput = document.querySelector(`[data-nextion-file="nextion"][data-slot="${slot}"]`);
      const versionInput = document.querySelector(`[id="fw-nextion-${slot}-version"]`);
      const file = fileInput?.files?.[0];

      if (!file) {
        addLog("ota-error", `Pilih file .tft untuk slot ${slot} terlebih dahulu`, "");
        render();
        return;
      }

      const version = versionInput?.value || file.name.replace(/\.tft$/i, "");
      button.disabled = true;
      button.innerHTML = `${icon("hourglass_empty")} Mengupload...`;

      try {
        await uploadFirmwareFile(role, version, file);
        addLog("firmware", `Nextion TFT (${slot}) uploaded`, `${role}: ${file.name}`);
        saveState();
        render();
      } catch (error) {
        addLog("firmware-error", `Upload TFT (${slot}) gagal`, error.message);
        render();
      }
    });
  });

  // ESP32 OTA Form Handler
  document.querySelector("[data-esp32-ota-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));

    if (!data.firmware_url) {
      addLog("ota-error", "URL kosong", "Masukkan URL firmware terlebih dahulu");
      render();
      return;
    }

    let target = data.target;
    // Target by role: "gateway" or "lcd" (no node_id needed, all LCDs will receive)

    publish("cmd/ota/start", {
      target: target,
      version: data.version || "",
      url: data.firmware_url,
    }).then(cmdId => {
      // Track the cmd_id so we can detect OTA completion
      if (cmdId) {
        state.pendingOtaCmdId = cmdId;
        addLog("ota", "OTA cmd_id disimpan", cmdId);
      }
    });
    addLog("ota", "OTA dimulai", `${target} - ${data.firmware_url}`);
    render();
  });

  // Nextion OTA Form Handler
  document.querySelector("[data-nextion-ota-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const targetDevice = data.target_device || 'lcd';
    const nextionSlot = data.nextion_slot || 'gateway';
    const url = data.firmware_url || state.otaUrls?.[`nextion_${nextionSlot}`];

    const expectedSlot = targetDevice === 'gateway' ? 'gateway' : 'pure';
    if (nextionSlot !== expectedSlot) {
      addLog(
        "ota-error",
        "Target dan Slot TFT tidak sesuai",
        `Target ${targetDevice === 'gateway' ? 'Gateway LCD' : 'Pure LCD'} harus menggunakan slot ${expectedSlot}`
      );
      render();
      return;
    }

    if (!url) {
      addLog("ota-error", `URL Nextion (${nextionSlot}) belum ada`, "Upload file .tft terlebih dahulu");
      render();
      return;
    }

    // Target: "gateway" untuk gateway LCD, "lcd" untuk semua Pure LCD (Master & Guest)
    const target = targetDevice;

    publish("cmd/ota/start", {
      target: target,
      module: "nextion",
      nextion: {
        url: url,
        type: nextionSlot,  // "gateway" atau "pure"
      },
    });
    addLog("ota", "Nextion OTA dimulai", `${targetDevice === 'gateway' ? 'Gateway LCD' : 'Pure LCD (Master & Guest)'} - Slot ${nextionSlot}`);
    render();
  });

  // Handler for "Gunakan URL ini" buttons
  document.querySelectorAll("[data-ota-use-url]").forEach((button) => {
    button.addEventListener("click", () => {
      const role = button.getAttribute("data-ota-use-url");
      const fw = state.uploadedFirmwares?.[role];
      if (!fw) {
        addLog("ota-error", "Firmware tidak ditemukan", role);
        return;
      }

      // Check if it's a Nextion slot
      if (role.startsWith('nextion_')) {
        const slot = role.replace('nextion_', '');
        // Update the Nextion OTA form URL input
        const urlInput = document.querySelector("[data-nextion-ota-form] input[name='firmware_url']");
        if (urlInput) {
          urlInput.value = fw.url;
        }
        // Update the Nextion slot select
        const slotSelect = document.querySelector("[data-nextion-ota-form] select[name='nextion_slot']");
        if (slotSelect) {
          slotSelect.value = slot;
        }
        const targetSelect = document.querySelector("[data-nextion-ota-form] select[name='target_device']");
        if (targetSelect) {
          targetSelect.value = slot === 'gateway' ? 'gateway' : 'lcd';
        }
        addLog("ota", "URL Nextion digunakan", `${role}: ${fw.url}`);
      } else {
        // Update the ESP32 firmware URL input
        const urlInput = document.querySelector("[data-esp32-ota-form] input[name='firmware_url']");
        if (urlInput) {
          urlInput.value = fw.url;
        }
        // Update version input
        const versionInput = document.querySelector("[data-esp32-ota-form] input[name='version']");
        if (versionInput) {
          versionInput.value = fw.version || '';
        }
        // Update target dropdown
        const targetSelect = document.querySelector("[data-esp32-target]");
        if (targetSelect) {
          targetSelect.value = role;
        }
        addLog("ota", "URL firmware digunakan", `${role}: ${fw.url}`);
      }
    });
  });

  // Gateway Action Handlers (Reboot & Mapping Inject)
  document.querySelectorAll("[data-gateway-action]").forEach((button) => {
    button.addEventListener("click", async () => {
      const action = button.getAttribute("data-gateway-action");
      const originalContent = button.innerHTML;

      if (action === "reboot") {
        if (!confirm("Reboot Gateway?\n\nGateway akan restart dan tidak dapat diakses sementara.")) {
          return;
        }
        button.disabled = true;
        button.innerHTML = `${icon("hourglass_empty")} Rebooting...`;
        try {
          await publish("cmd/gateway/reboot", {});
          addLog("gateway", "Gateway reboot dikirim", "");
          // Button will be disabled for 10s then re-enable
          setTimeout(() => {
            button.disabled = false;
            button.innerHTML = originalContent;
          }, 10000);
        } catch (error) {
          addLog("gateway-error", "Reboot gagal", error.message);
          button.disabled = false;
          button.innerHTML = originalContent;
        }
      } else if (action === "mapping_inject") {
        button.disabled = true;
        button.innerHTML = `${icon("hourglass_empty")} Injecting...`;
        try {
          // Get mappings for current room only (to reduce payload size)
          const currentRoomId = state.selectedRoomId;
          const currentRoom = state.rooms.find(r => r.id === currentRoomId);
          const allMappings = state.allLampMappings || state.lampMappings || [];

          // Filter to current room only
          const currentMappings = allMappings.filter(m => {
            // Match by room_id or room_name
            const roomMatch = (m.room_id && m.room_id.toLowerCase() === currentRoom?.room_id?.toLowerCase()) ||
                             (m.room_name && m.room_name.toLowerCase() === currentRoom?.room_name?.toLowerCase());
            return roomMatch;
          });

          if (currentMappings.length === 0) {
            addLog("gateway-error", "Tidak ada mapping di room ini", "Pastikan room aktif dan sudah sync mapping");
            button.disabled = false;
            button.innerHTML = originalContent;
            return;
          }
          addLog("gateway", "Mapping inject debug", `Found ${currentMappings.length} mappings for current room`);
          addLog("gateway", "Mapping inject debug", `Room: ${currentRoom?.room_name || 'unknown'}`);
          await publish("cmd/gateway/mapping/inject", { mappings: currentMappings });
          addLog("gateway", "Mapping inject dikirim", `${currentMappings.length} mapping(s) untuk ${currentRoom?.room_name}`);
          setTimeout(() => {
            button.disabled = false;
            button.innerHTML = originalContent;
          }, 5000);
        } catch (error) {
          addLog("gateway-error", "Inject gagal", error.message);
          button.disabled = false;
          button.innerHTML = originalContent;
        }
      }
    });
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
loadTicketSummary();
setInterval(() => {
  if (state.view === "landing" && !document.hidden) loadTicketSummary();
}, 60 * 1000);
loadElectricityRooms();
loadTusDatabase();
loadMaterials();
loadFirmwares();

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

// Initialize browser history for back button navigation
if (!window.history.state) {
  window.history.replaceState({ view: state.view }, "", window.location.href);
}

// Handle browser back/forward button
window.addEventListener("popstate", (event) => {
  if (event.state && event.state.view) {
    state.view = event.state.view;
    state.authError = "";
    state.authNotice = "";
    // Clear login state if going to public views
    if (["landing", "electricity", "tus-database"].includes(state.view)) {
      // Keep current auth state
    }
    saveState();
    render();
    if (state.view === "bot" && isAdmin()) {
      loadBotData();
      startBotPolling();
    } else {
      stopBotPolling();
    }
    if (state.view === "room-database" && authToken && state.loggedIn) loadRoomsFromPocketBase();
  }
});

// Function to navigate with browser history
function navigateTo(view, replace = false) {
  state.view = view;
  state.authError = "";
  state.authNotice = "";
  saveState();
  if (replace) {
    window.history.replaceState({ view }, "", window.location.href);
  } else {
    window.history.pushState({ view }, "", window.location.href);
  }
  render();
  if (view === "bot" && isAdmin()) {
    loadBotData();
    startBotPolling();
  } else {
    stopBotPolling();
  }
  if (view === "bot-inbox") loadBotInbox();
  if (view === "electricity") loadTokenPublic({ silent: true });
  if (view === "room-database" && authToken && state.loggedIn) loadRoomsFromPocketBase();
}

if (authToken) {
  loadCurrentUser().then(() => {
    if (state.view === "room-database" && authToken && state.loggedIn) loadRoomsFromPocketBase();
    if (isAdmin()) {
      loadUsers();
      if (state.view === "bot") {
        loadBotData();
        startBotPolling();
        if (state.bot.tab === "history") loadTicketHistory({ groups: true });
      }
    }
  });
  syncStateFromBackend({ background: false });
  startBackendPolling();
} else {
  checkAuthStatus();
}

if (state.view === "bot-inbox") loadBotInbox();
if (state.view === "electricity") loadTokenPublic({ silent: true });