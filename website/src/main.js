import "./styles.css";
import mqtt from "mqtt";
import { pb, pocketBaseConfig } from "./lib/pocketbase.js";

const STORAGE_KEY = "engineeringTus.state.v1";
const DEFAULT_BROKER_URL = "wss://broker.hivemq.com:8884/mqtt";
const groups = ["Living", "Kitchen", "Balkon", "M.Bath", "M.Bed", "G.Bath", "G.Bed"];
const roles = ["dimmer", "relay", "lcd"];
const LAMP_DEFINITIONS = [
  { id: 0, name: "Living Track", group: 0, alias: "LivTrack" },
  { id: 1, name: "Living Ceiling", group: 0, alias: "LivCeil" },
  { id: 2, name: "Living Wall", group: 0, alias: "LivWall" },
  { id: 3, name: "Living Dining", group: 0, alias: "LivDine" },
  { id: 4, name: "Kitchen Pendant", group: 1, alias: "KitPend" },
  { id: 5, name: "Kitchen Ceiling", group: 1, alias: "KitCeil" },
  { id: 6, name: "Kitchen Wall", group: 1, alias: "KitWall" },
  { id: 7, name: "Balkon Ceiling", group: 2, alias: "BalCeil" },
  { id: 8, name: "Balkon Storage", group: 2, alias: "BalStor" },
  { id: 9, name: "Master Bath Ceiling", group: 3, alias: "MBathCeil" },
  { id: 10, name: "Master Bath Wall", group: 3, alias: "MBathWall" },
  { id: 11, name: "Master Bath Blur", group: 3, alias: "MBathBlur" },
  { id: 12, name: "Master Bedroom Ceiling", group: 4, alias: "MBedCeil" },
  { id: 13, name: "Master Bedroom Track", group: 4, alias: "MBedTrack" },
  { id: 14, name: "Master Bedroom Wall", group: 4, alias: "MBedWall" },
  { id: 15, name: "Master Bedroom Head", group: 4, alias: "MBedHead" },
  { id: 16, name: "Guest Bath Ceiling", group: 5, alias: "GBathCeil" },
  { id: 17, name: "Guest Bath Wall", group: 5, alias: "GBathWall" },
  { id: 18, name: "Guest Bath Blur", group: 5, alias: "GBathBlur" },
  { id: 19, name: "Guest Bedroom Ceiling", group: 6, alias: "GBedCeil" },
  { id: 20, name: "Guest Bedroom Track", group: 6, alias: "GBedTrack" },
  { id: 21, name: "Guest Bedroom Wall", group: 6, alias: "GBedWall" },
  { id: 22, name: "Guest Bedroom Head", group: 6, alias: "GBedHead" },
  { id: 23, name: "Living Track Dining", group: 0, alias: "LivTrackDining" },
  { id: 24, name: "Entrance", group: 0, alias: "Entrance" },
  { id: 25, name: "Symphony Living", group: 0, alias: "SymphonyLiving" },
  { id: 26, name: "Symphony Master Bedroom", group: 4, alias: "SymphonyMasterBedroom" },
  { id: 27, name: "Symphony Guest Bedroom", group: 6, alias: "SymphonyGuestBedroom" },
];

const defaultState = {
  view: "dashboard",
  loggedIn: false,
  connection: "offline",
  pbStatus: "local",
  selectedRoomId: "room-101",
  brokerUrl: DEFAULT_BROKER_URL,
  rooms: [
    {
      id: "room-101",
      room_name: "Room 101",
      room_slug: "room-101",
      base_topic: "digitels/room-101",
      gateway_topic: "digitels/room-101/cmd/gateway",
      aes_key: "",
      broker_url: DEFAULT_BROKER_URL,
      lamp_count: LAMP_DEFINITIONS.length,
      group_count: 7,
    },
  ],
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
  pendingMappingLamp: "",
};

let client = null;
let state = loadState();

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
  const secureUrl = url.replace(/^ws:\/\//i, "wss://");
  return secureUrl.includes("broker.hivemq.com:8000") ? secureUrl.replace(":8000", ":8884") : secureUrl;
}

function normalizeBrokerState(nextState) {
  const lamps = mergeLampState(nextState.lamps);
  return {
    ...nextState,
    brokerUrl: normalizeBrokerUrl(nextState.brokerUrl),
    rooms: nextState.rooms.map((room) => ({
      ...room,
      broker_url: normalizeBrokerUrl(room.broker_url),
      lamp_count: Math.max(Number(room.lamp_count ?? 0), lamps.length),
    })),
    lamps,
    selectedCommandLamp: nextState.selectedCommandLamp ?? lamps[0]?.alias ?? "",
    selectedMappingLamp: nextState.selectedMappingLamp ?? lamps[0]?.alias ?? "",
  };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, logs: state.logs.slice(0, 50) }));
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
        assigned: Boolean(item.assigned ?? current.assigned ?? false),
        value: Number(item.state ?? item.value ?? current.value ?? 0),
        role: current.role ?? "dimmer",
        node: Number(current.node ?? Math.floor(id / 4) + 1),
        pin: Number(current.pin ?? id % 4),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.id - b.id);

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
  return state.rooms.find((room) => room.id === state.selectedRoomId) ?? state.rooms[0];
}

function topic(path, room = activeRoom()) {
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

function publish(path, payload = "") {
  const fullTopic = path.startsWith("TUS/") ? path : topic(path);
  addLog("publish", fullTopic, payload);
  if (client?.connected) {
    client.publish(fullTopic, typeof payload === "string" ? payload : JSON.stringify(payload));
  }
  render();
}

function setLamp(id, value) {
  const selected = state.lamps.find((lamp) => lamp.id === id);
  const lampTopicKey = selected?.alias || selected?.name || String(id);
  state.lamps = state.lamps.map((lamp) => (lamp.id === id ? { ...lamp, value } : lamp));
  publish(`cmd/lamp/${lampTopicKey}/set`, String(value));
}

function setGroup(groupId, value) {
  state.lamps = state.lamps.map((lamp) => (lamp.group === groupId ? { ...lamp, value } : lamp));
  publish(`cmd/group/${groupId}/set`, String(value));
}

function generateAes() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const aes = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  const room = activeRoom();
  state.rooms = state.rooms.map((item) => (item.id === room.id ? { ...item, aes_key: aes } : item));
  saveState();
  render();
}

function updateRoomFromForm() {
  const form = document.querySelector("[data-room-form]");
  const data = Object.fromEntries(new FormData(form));
  const slug = roomSlug(data.room_name);
  const room = {
    ...activeRoom(),
    room_name: data.room_name,
    room_slug: slug,
    base_topic: `digitels/${slug}`,
    gateway_topic: `digitels/${slug}/cmd/gateway`,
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
}

async function saveRoomToPocketBase() {
  const room = activeRoom();
  try {
    state.pbStatus = "syncing";
    render();
    const payload = {
      room_name: room.room_name,
      room_slug: room.room_slug,
      base_topic: room.base_topic,
      gateway_topic: room.gateway_topic,
      aes_key: room.aes_key,
      broker_url: room.broker_url,
      lamp_count: room.lamp_count,
      group_count: room.group_count,
    };
    const existing = await pb.collection("rooms").getFirstListItem(`room_name="${room.room_name}"`).catch(() => null);
    if (existing) {
      await pb.collection("rooms").update(existing.id, payload);
    } else {
      await pb.collection("rooms").create(payload);
    }
    state.pbStatus = "synced";
    addLog("pocketbase", "Room saved to PocketBase", room.room_name);
  } catch (error) {
    state.pbStatus = "local";
    addLog("error", "PocketBase save failed", error.message);
  }
  saveState();
  render();
}

async function loadRoomsFromPocketBase() {
  try {
    state.pbStatus = "syncing";
    render();
    const records = await pb.collection("rooms").getFullList({ sort: "room_name" });
    if (records.length) {
      state.rooms = records.map((record) => ({
        id: record.id,
        room_name: record.room_name,
        room_slug: record.room_slug,
        base_topic: record.base_topic,
        gateway_topic: record.gateway_topic,
        aes_key: record.aes_key,
        broker_url: record.broker_url,
        lamp_count: record.lamp_count ?? LAMP_DEFINITIONS.length,
        group_count: record.group_count ?? 7,
      }));
      state.selectedRoomId = state.rooms[0].id;
    }
    state.pbStatus = "synced";
    addLog("pocketbase", "Rooms loaded from PocketBase", `${records.length} rooms`);
  } catch (error) {
    state.pbStatus = "local";
    addLog("error", "PocketBase load failed", error.message);
  }
  saveState();
  render();
}

function connectMqtt() {
  if (client?.connected) {
    client.end(true);
    state.connection = "offline";
    addLog("mqtt", "Disconnected");
    render();
    return;
  }

  state.connection = "connecting";
  render();
  client = mqtt.connect(activeRoom().broker_url || state.brokerUrl, {
    clientId: `engineeringTus-${Math.random().toString(16).slice(2)}`,
    reconnectPeriod: 2000,
    connectTimeout: 8000,
  });

  client.on("connect", () => {
    state.connection = "online";
    const base = activeRoom().base_topic;
    client.subscribe(`${base}/state/#`);
    client.subscribe(`${base}/event/#`);
    client.publish(`${base}/cmd/gateway/lamp_catalog/get`, "");
    addLog("mqtt", "Connected and subscribed", `${base}/state/#`);
    render();
  });

  client.on("message", (incomingTopic, message) => {
    const payload = message.toString();
    addLog("subscribe", incomingTopic, payload);
    const lampMatch = incomingTopic.match(/state\/lamp\/(\d+)/);
    const groupMatch = incomingTopic.match(/state\/group\/(\d+)/);
    const mapMatch = incomingTopic.match(/state\/map\/lamp\/(\d+)/);
    try {
      const data = JSON.parse(payload);
      if (incomingTopic.endsWith("/state/lamp/catalog") && Array.isArray(data.lamps)) {
        applyGatewayLampCatalog(data.lamps);
        saveState();
        render();
        return;
      }
      if (lampMatch) {
        state.lamps = state.lamps.map((lamp) =>
          lamp.id === Number(lampMatch[1])
            ? { ...lamp, name: data.name ?? lamp.name, alias: data.alias ?? lamp.alias, value: Number(data.value ?? lamp.value) }
            : lamp,
        );
      }
      if (groupMatch) {
        state.lamps = state.lamps.map((lamp) =>
          lamp.group === Number(groupMatch[1]) ? { ...lamp, value: Number(data.value ?? lamp.value) } : lamp,
        );
      }
      if (mapMatch) {
        const mapLampId = Number(mapMatch[1]);
        state.lamps = state.lamps.map((lamp) =>
          lamp.id === mapLampId
            ? {
                ...lamp,
                name: data.name ?? lamp.name,
                alias: data.alias ?? lamp.alias,
                assigned: Boolean(data.assigned),
                role: data.role ?? lamp.role,
                node: Number(data.node ?? lamp.node),
                pin: Number(data.pin ?? lamp.pin),
                group: Number(data.group ?? lamp.group),
                value: Number(data.state ?? lamp.value),
              }
            : lamp,
        );
        const mappedLamp = state.lamps.find((lamp) => lamp.id === mapLampId);
        const pendingLamp = state.pendingMappingLamp ? findLampByKey(state.pendingMappingLamp) : null;
        if (mappedLamp && (!pendingLamp || pendingLamp.id === mappedLamp.id)) {
          state.selectedMappingLamp = mappedLamp.alias || mappedLamp.name;
          state.pendingMappingLamp = "";
        }
      }
    } catch {
      // MQTT payloads can be plain strings for commands and diagnostics.
    }
    saveState();
    render();
  });

  client.on("error", (error) => {
    state.connection = "error";
    addLog("error", "MQTT error", error.message);
    render();
  });

  client.on("close", () => {
    if (state.connection !== "error") state.connection = "offline";
    render();
  });
}

function icon(name, fill = false) {
  return `<span class="material-symbols-outlined ${fill ? "icon-fill" : ""}">${name}</span>`;
}

function chip(label, tone = "neutral") {
  return `<span class="chip chip-${tone}">${label}</span>`;
}

function renderLanding() {
  return `
    <main class="min-h-screen bg-surface text-on-surface font-body">
      <nav class="sticky top-0 z-40 border-b border-outline-variant bg-surface-container-lowest">
        <div class="mx-auto flex h-16 max-w-container-max items-center justify-between px-6 lg:px-10">
          <button class="font-display text-xl font-bold" data-view="landing">engineeringTus</button>
          <div class="hidden items-center gap-8 md:flex">
            <button class="nav-link active" data-view="landing">Product</button>
            <button class="nav-link" data-view="dashboard">Smart Home</button>
            <button class="nav-link" data-view="settings">Room Settings</button>
          </div>
          <button class="btn-primary" data-login>Sign In</button>
        </div>
      </nav>
      <section class="mx-auto grid max-w-container-max grid-cols-1 items-center gap-8 px-6 py-16 lg:grid-cols-2 lg:px-10 lg:py-20">
        <div class="space-y-8">
          <h1 class="font-display text-5xl font-bold leading-tight tracking-tight">Humanized Engineering.<br><span class="text-primary">Organized Precision.</span></h1>
          <p class="max-w-xl text-lg leading-8 text-on-surface-variant">Portal operasional untuk smart room, provisioning perangkat, mapping node, dan monitoring MQTT engineeringTus.</p>
          <div class="flex flex-wrap gap-4">
            <button class="btn-primary px-6 py-3" data-view="dashboard">Buka Dashboard</button>
            <button class="btn-secondary px-6 py-3" data-view="settings">Konfigurasi Room</button>
          </div>
        </div>
        <div class="hero-panel">
          <div class="hero-grid">
            ${["Gateway", "Lamp Control", "RF Mapping", "Node Pairing", "AES Rotation", "MQTT Monitor"].map((item) => `<div>${icon("hub")}<span>${item}</span></div>`).join("")}
          </div>
        </div>
      </section>
    </main>
  `;
}

function renderLogin() {
  return `
    <main class="grid min-h-screen place-items-center bg-surface px-6 font-body">
      <section class="w-full max-w-md rounded-lg border border-outline-variant bg-surface-container-lowest p-8">
        <div class="mb-8">
          <p class="label">Admin Access</p>
          <h1 class="mt-2 font-display text-3xl font-bold">engineeringTus</h1>
        </div>
        <form data-login-form class="space-y-4">
          <label class="field-label">Email<input name="email" type="email" value="admin@engineeringtus.local" class="input"></label>
          <label class="field-label">Password<input name="password" type="password" value="admin" class="input"></label>
          <button class="btn-primary w-full py-3" type="submit">Masuk Dashboard</button>
        </form>
      </section>
    </main>
  `;
}

function renderShell(content, title, subtitle) {
  const nav = [
    ["landing", "home", "Home"],
    ["dashboard", "home_max_dots", "Smart Home"],
    ["settings", "settings", "Room Settings"],
    ["mapping", "conversion_path", "Mapping"],
    ["logs", "receipt_long", "Logs"],
  ];
  return `
    <main class="min-h-screen bg-surface text-on-surface font-body lg:flex">
      <aside class="sidebar-template">
        <div class="mb-8 flex items-center gap-3">
          <div class="brand-avatar">eT</div>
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
            <p class="label">Database</p>
            <strong>PocketBase</strong>
            <code>${pocketBaseConfig.url}</code>
            ${chip(state.pbStatus, state.pbStatus === "synced" ? "ok" : "warn")}
          </div>
          <button class="side-link mt-3" data-logout>${icon("logout")}<span>Logout</span></button>
        </div>
      </aside>
      <nav class="mobile-nav-template">
        <div class="mobile-brand-row">
          <button class="mobile-brand" data-view="dashboard">
            <span class="brand-avatar">eT</span>
            <span>
              <strong>engineeringTus</strong>
              <small>Admin Dashboard</small>
            </span>
          </button>
          <button class="icon-btn" data-logout aria-label="Logout">${icon("logout")}</button>
        </div>
        <div class="mobile-tab-row" aria-label="Mobile navigation">
          ${nav
            .map(
              ([view, iconName, label]) => `
              <button class="mobile-tab ${state.view === view ? "active" : ""}" data-view="${view}">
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
              ${chip(state.connection, state.connection === "online" ? "ok" : state.connection === "error" ? "bad" : "warn")}
              <button class="btn-secondary" data-load-pb>${icon("cloud_download")}Load PB</button>
              <button class="btn-primary" data-connect-mqtt>${icon(state.connection === "online" ? "power_settings_new" : "lan")} ${state.connection === "online" ? "Disconnect" : "Connect MQTT"}</button>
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
  const online = state.lamps.filter((lamp) => lamp.value > 0).length;
  const assigned = state.lamps.filter((lamp) => lamp.assigned).length;
  return renderShell(
    `
      <section class="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-4">
        ${metricCard("Room", room.room_name, room.base_topic, "meeting_room")}
        ${metricCard("Lamp Active", `${online}/${state.lamps.length}`, "Virtual lamp state", "lightbulb")}
        ${metricCard("Mapped", `${assigned}/${state.lamps.length}`, "Gateway route map", "account_tree")}
        ${metricCard("Broker", state.connection, room.broker_url, "settings_input_antenna")}
      </section>
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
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
          <div class="panel-head"><div><p class="label">Provisioning</p><h2>AES And Room Setup</h2></div></div>
          <div class="grid gap-3">
            <button class="btn-secondary justify-center" data-generate-aes>${icon("key")}Generate AES</button>
            <button class="btn-primary justify-center" data-push-aes>${icon("vpn_key")}Push AES ke Semua Node</button>
            <button class="btn-secondary justify-center" data-setup-room>${icon("home_work")}Setup Room dari TUS</button>
          </div>
        </div>
        <div class="panel xl:col-span-7">
          <div class="panel-head"><div><p class="label">MQTT Monitor</p><h2>Live Events</h2></div><button class="btn-secondary" data-clear-logs>Clear</button></div>
          ${renderLogList(8)}
        </div>
      </section>
    `,
    "Smart Home",
    "Dashboard aktif untuk lamp, group, MQTT, provisioning, dan monitoring state.",
  );
}

function renderSettings() {
  const room = activeRoom();
  return renderShell(
    `
      <form class="grid grid-cols-1 gap-6 xl:grid-cols-12" data-room-form>
        <section class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Room</p><h2>Identity</h2></div></div>
          <div class="space-y-4">
            <label class="field-label">Room Name<input class="input" name="room_name" value="${room.room_name}"></label>
            <label class="field-label">Lamp Count<input class="input" name="lamp_count" type="number" min="1" max="64" value="${room.lamp_count}"></label>
            <label class="field-label">Group Count<input class="input" name="group_count" type="number" min="1" max="16" value="${room.group_count}"></label>
          </div>
        </section>
        <section class="panel xl:col-span-4">
          <div class="panel-head"><div><p class="label">Security</p><h2>AES Key</h2></div><button class="btn-secondary" type="button" data-generate-aes>${icon("refresh")}Generate</button></div>
          <label class="field-label">AES 128-bit<input class="input font-mono" name="aes_key" value="${room.aes_key}" placeholder="32 HEX characters"></label>
          <button class="btn-primary mt-4 w-full justify-center" type="button" data-push-aes>${icon("vpn_key")}Push AES</button>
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
            <button class="btn-primary" type="submit">${icon("save")}Save Local</button>
            <button class="btn-secondary" type="button" data-save-pb>${icon("cloud_upload")}Save PocketBase</button>
            <button class="btn-secondary" type="button" data-load-pb>${icon("cloud_download")}Load PocketBase</button>
            <button class="btn-secondary" type="button" data-setup-room>${icon("home_work")}Setup Room dari TUS</button>
          </div>
        </section>
      </form>
    `,
    "Room Settings",
    "Konfigurasi room, base topic, broker, AES, dan sinkronisasi PocketBase.",
  );
}

function renderMappingLegacy() {
  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div class="panel">
          <div class="panel-head"><div><p class="label">Lamp Mapping</p><h2>Virtual To Physical</h2></div></div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Lamp</th><th>Role</th><th>Node</th><th>Pin</th><th>Group</th><th></th></tr></thead>
              <tbody>
                ${state.lamps
                  .map(
                    (lamp) => `
                    <tr>
                      <td>Lamp ${lamp.id}</td>
                      <td><select data-map-role="${lamp.id}">${roles.map((role) => `<option ${lamp.role === role ? "selected" : ""}>${role}</option>`).join("")}</select></td>
                      <td><input type="number" value="${lamp.node}" data-map-node="${lamp.id}"></td>
                      <td><input type="number" value="${lamp.pin}" data-map-pin="${lamp.id}"></td>
                      <td><select data-map-group="${lamp.id}">${groups.map((group, id) => `<option value="${id}" ${lamp.group === id ? "selected" : ""}>${group}</option>`).join("")}</select></td>
                      <td><button class="btn-secondary" data-save-map="${lamp.id}">Save</button></td>
                    </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><div><p class="label">RF Mapping</p><h2>Kinetic Switch Slots</h2></div></div>
          <div class="space-y-3">
            ${state.rf
              .map(
                (item) => `
                <div class="group-row">
                  <div><strong>Slot ${item.slot}</strong><p>Target ${item.targetId} · Mode ${item.mode}</p></div>
                  <button class="btn-secondary" data-rf-save="${item.slot}">${icon("settings_remote")}Publish</button>
                </div>`,
              )
              .join("")}
          </div>
        </div>
      </section>
    `,
    "Mapping",
    "Mapping lamp virtual, node fisik, group, dan RF kinetic switch.",
  );
}

function renderMapping() {
  const selectedLamp = state.lamps.find((lamp) => (lamp.alias || lamp.name) === state.selectedMappingLamp) ?? state.lamps[0];
  return renderShell(
    `
      <section class="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div class="panel xl:col-span-6">
          <div class="panel-head"><div><p class="label">Lamp Mapping</p><h2>Virtual To Physical</h2></div></div>
          <form class="control-form" data-lamp-map-form>
            <label class="field-label">Nama Lampu
              ${lampStepper("mapping", selectedLamp?.alias || selectedLamp?.name)}
            </label>
            <label class="field-label">Role Node<select class="input" name="role">${roles.map((role) => `<option ${selectedLamp?.role === role ? "selected" : ""}>${role}</option>`).join("")}</select></label>
            ${numberStepper("ID Node", "node", selectedLamp?.node ?? 1, 0, 255)}
            ${numberStepper("Channel Node", "pin", selectedLamp?.pin ?? 0, 0, 64)}
            <label class="field-label">Group Lampu
              <select class="input" name="group">
                ${groups.map((group, id) => `<option value="${id}" ${Number(selectedLamp?.group ?? 0) === id ? "selected" : ""}>${group}</option>`).join("")}
              </select>
            </label>
            <div class="form-actions">
              <button class="btn-primary" type="submit">${icon("save")}Simpan Mapping</button>
              <button class="btn-secondary" type="button" data-get-map>${icon("download")}Load Mapping</button>
              <button class="btn-secondary" type="button" data-clear-map>${icon("delete")}Hapus Mapping</button>
            </div>
          </form>
        </div>
        <div class="panel xl:col-span-6">
          <div class="panel-head"><div><p class="label">RF Mapping</p><h2>Kinetic Switch Slots</h2></div></div>
          <form class="control-form" data-rf-map-form>
            ${numberStepper("RF Slot", "slot", 0, 0, 31)}
            ${numberStepper("RF Code", "code", 1234567, 0, 999999999)}
            <label class="field-label">Target Type<select class="input" name="targetType"><option value="1">Lamp</option><option value="2">Group</option><option value="3">Scene</option></select></label>
            <label class="field-label">Target Lamp
              <select class="input" name="targetLamp">
                ${state.lamps.map((lamp) => `<option value="${lamp.alias || lamp.name}">${lamp.name}</option>`).join("")}
              </select>
            </label>
            <label class="field-label">Target Group
              <select class="input" name="targetGroup">
                ${groups.map((group, id) => `<option value="${id}">${group}</option>`).join("")}
              </select>
            </label>
            ${numberStepper("Value", "value", 254, 0, 255)}
            ${numberStepper("Mode", "mode", 1, 1, 2)}
            <label class="field-label">Mirror Role<select class="input" name="mirrorRole">${roles.slice(0, 2).map((role) => `<option>${role}</option>`).join("")}</select></label>
            ${numberStepper("Mirror Node", "mirrorNode", 1, 0, 255)}
            ${numberStepper("Mirror Channel", "mirrorPin", 0, 0, 64)}
            <div class="form-actions">
              <button class="btn-primary" type="submit">${icon("settings_remote")}Publish RF Map</button>
              <button class="btn-secondary" type="button" data-rf-get>${icon("download")}Load RF</button>
              <button class="btn-secondary" type="button" data-rf-clear>${icon("delete")}Clear RF</button>
            </div>
          </form>
        </div>
        <div class="panel xl:col-span-12">
          <div class="panel-head"><div><p class="label">Live Control</p><h2>Direct Node Channel</h2></div></div>
          <form class="grid grid-cols-1 gap-6 xl:grid-cols-2" data-live-control-form>
            <section class="control-form compact-form">
              <label class="field-label">Node Role<select class="input" name="role">${roles.slice(0, 2).map((role) => `<option>${role}</option>`).join("")}</select></label>
              ${numberStepper("ID Node", "node", 1, 0, 255)}
              ${numberStepper("Channel Node", "channel", 0, 0, 64)}
              <div class="form-actions">
                <button class="btn-primary" type="button" data-channel-on>${icon("toggle_on")}Channel ON</button>
                <button class="btn-secondary" type="button" data-channel-off>${icon("toggle_off")}Channel OFF</button>
              </div>
            </section>
            <section class="control-form compact-form">
              <label class="field-label">Multi Channel
                <div class="multi-stepper">
                  <button class="icon-btn" type="button" data-multi-remove>${icon("remove")}</button>
                  <input class="input" name="multiChannels" value="0,2" readonly>
                  <button class="icon-btn primary" type="button" data-multi-add>${icon("add")}</button>
                </div>
              </label>
              <div class="helper-text">Tombol plus menambah channel berikutnya, tombol minus menghapus channel terakhir.</div>
              <div class="form-actions">
                <button class="btn-primary" type="button" data-multi-on>${icon("toggle_on")}Multi ON</button>
                <button class="btn-secondary" type="button" data-multi-off>${icon("toggle_off")}Multi OFF</button>
              </div>
            </section>
          </form>
        </div>
      </section>
    `,
    "Mapping",
    "Mapping lamp, RF kinetic switch, dan live control channel langsung tanpa tabel berulang.",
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

function publishLiveChannel(value) {
  const form = document.querySelector("[data-live-control-form]");
  const data = Object.fromEntries(new FormData(form));
  publish(`cmd/node/${data.role}/${Number(data.node)}/set/${Number(data.channel)}`, String(value));
}

function publishLiveMultiChannel(value) {
  const form = document.querySelector("[data-live-control-form]");
  const data = Object.fromEntries(new FormData(form));
  const channels = parseMultiChannels(data.multiChannels);
  publish(`cmd/node/${data.role}/${Number(data.node)}/set`, { p: channels, v: value });
}

function parseMultiChannels(value) {
  return String(value)
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isInteger(item) && item >= 0);
}

function updateMultiChannels(direction) {
  const input = document.querySelector("[data-live-control-form] [name='multiChannels']");
  const channels = parseMultiChannels(input.value);
  if (direction > 0) {
    channels.push(channels.length ? Math.max(...channels) + 1 : 0);
  } else {
    channels.pop();
  }
  input.value = channels.join(",");
}

function renderLogsPage() {
  return renderShell(
    `<section class="panel"><div class="panel-head"><div><p class="label">Telemetry</p><h2>MQTT And System Logs</h2></div><button class="btn-secondary" data-clear-logs>Clear</button></div>${renderLogList(60)}</section>`,
    "Logs",
    "Riwayat publish, subscribe, PocketBase, dan error runtime.",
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

function render() {
  const app = document.querySelector("#app");
  if (state.view === "login") app.innerHTML = renderLogin();
  else if (state.view === "landing") app.innerHTML = renderLanding();
  else if (!state.loggedIn) app.innerHTML = renderLogin();
  else if (state.view === "settings") app.innerHTML = renderSettings();
  else if (state.view === "mapping") app.innerHTML = renderMapping();
  else if (state.view === "logs") app.innerHTML = renderLogsPage();
  else app.innerHTML = renderDashboard();
  bindEvents();
}

function bindEvents() {
  document.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      state.view = button.dataset.view;
      if (state.view !== "landing") state.loggedIn = true;
      saveState();
      render();
    });
  });
  document.querySelector("[data-login]")?.addEventListener("click", () => {
    state.view = "login";
    render();
  });
  document.querySelector("[data-login-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    state.loggedIn = true;
    state.view = "dashboard";
    addLog("auth", "Admin signed in");
    saveState();
    render();
  });
  document.querySelector("[data-logout]")?.addEventListener("click", () => {
    state.loggedIn = false;
    state.view = "login";
    saveState();
    render();
  });
  document.querySelector("[data-connect-mqtt]")?.addEventListener("click", connectMqtt);
  document.querySelector("[data-load-pb]")?.addEventListener("click", loadRoomsFromPocketBase);
  document.querySelector("[data-save-pb]")?.addEventListener("click", saveRoomToPocketBase);
  document.querySelector("[data-generate-aes]")?.addEventListener("click", generateAes);
  document.querySelector("[data-clear-logs]")?.addEventListener("click", () => {
    state.logs = [];
    saveState();
    render();
  });
  document.querySelector("[data-room-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    updateRoomFromForm();
  });
  document.querySelector("[data-push-aes]")?.addEventListener("click", () => publish("cmd/gateway/aes/rotate", { aes: activeRoom().aes_key }));
  document.querySelector("[data-setup-room]")?.addEventListener("click", () => publish("TUS/cmd/gateway/room", { name: activeRoom().room_name }));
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
    });
  });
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
    publish(`cmd/map/lamp/${lampKey}/set`, mapped);
  });
  document.querySelector("[data-get-map]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-map-form]");
    const lampKey = resolveLampKey(form.elements.lamp.value);
    state.pendingMappingLamp = form.elements.lamp.value;
    saveState();
    publish(`cmd/map/lamp/${lampKey}/get`);
  });
  document.querySelector("[data-clear-map]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-lamp-map-form]");
    publish(`cmd/map/lamp/${resolveLampKey(form.elements.lamp.value)}/clear`);
  });
  document.querySelector("[data-rf-map-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const targetType = Number(data.targetType);
    const targetLamp = findLampByKey(data.targetLamp);
    const payload = {
      code: Number(data.code),
      targetType,
      targetId: targetType === 2 ? Number(data.targetGroup) : Number(targetLamp?.id ?? 0),
      value: Number(data.value),
      mode: Number(data.mode),
      mirrorRole: data.mirrorRole,
      mirrorNode: Number(data.mirrorNode),
      mirrorPin: Number(data.mirrorPin),
    };
    publish(`cmd/map/rf/${Number(data.slot)}/set`, payload);
  });
  document.querySelector("[data-rf-get]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-rf-map-form]");
    publish(`cmd/map/rf/${Number(form.elements.slot.value)}/get`);
  });
  document.querySelector("[data-rf-clear]")?.addEventListener("click", () => {
    const form = document.querySelector("[data-rf-map-form]");
    publish(`cmd/map/rf/${Number(form.elements.slot.value)}/clear`);
  });
  document.querySelector("[data-channel-on]")?.addEventListener("click", () => publishLiveChannel(255));
  document.querySelector("[data-channel-off]")?.addEventListener("click", () => publishLiveChannel(0));
  document.querySelector("[data-multi-on]")?.addEventListener("click", () => publishLiveMultiChannel(255));
  document.querySelector("[data-multi-off]")?.addEventListener("click", () => publishLiveMultiChannel(0));
  document.querySelector("[data-multi-add]")?.addEventListener("click", () => updateMultiChannels(1));
  document.querySelector("[data-multi-remove]")?.addEventListener("click", () => updateMultiChannels(-1));
  document.querySelectorAll("[data-save-map]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = Number(button.dataset.saveMap);
      const mapped = {
        role: document.querySelector(`[data-map-role="${id}"]`).value,
        node: Number(document.querySelector(`[data-map-node="${id}"]`).value),
        pin: Number(document.querySelector(`[data-map-pin="${id}"]`).value),
        group: Number(document.querySelector(`[data-map-group="${id}"]`).value),
      };
      state.lamps = state.lamps.map((lamp) => (lamp.id === id ? { ...lamp, ...mapped, assigned: true } : lamp));
      publish(`cmd/map/lamp/${id}/set`, mapped);
    });
  });
  document.querySelectorAll("[data-rf-save]").forEach((button) => {
    button.addEventListener("click", () => {
      const rf = state.rf.find((item) => item.slot === Number(button.dataset.rfSave));
      publish(`cmd/map/rf/${rf.slot}/set`, rf);
    });
  });
}

render();
