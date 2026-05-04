import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMqttClient } from './hooks/useMqttClient'
import {
  GATEWAY_LIMITS,
  RF_MODES,
  RF_TARGET_TYPES,
  asPayload,
  clampLevel,
  normalizeBaseTopic,
  normalizeGatewayTopic,
  roomTopicFromName,
  topics,
} from './lib/smartHomeTopics'
import './index.css'

const LAMP_NAMES = [
  'LivTrack',
  'LivCeil',
  'LivWall',
  'LivDine',
  'KitPend',
  'KitCeil',
  'KitWall',
  'BalCeil',
  'BalStor',
  'MBathCeil',
  'MBathWall',
  'MBathBlur',
  'MBedCeil',
  'MBedTrack',
  'MBedWall',
  'MBedHead',
  'GBathCeil',
  'GBathWall',
  'GBathBlur',
  'GBedCeil',
  'GBedTrack',
  'GBedWall',
  'GBedHead',
]

const GROUP_NAMES = ['Living', 'Kitchen', 'Balkon', 'M.Bath', 'M.Bed', 'G.Bath', 'G.Bed']

const ROLE_OPTIONS = [
  { value: 'dimmer', label: 'dimmer' },
  { value: 'relay', label: 'relay' },
]

const TARGET_TYPE_OPTIONS = [
  { value: RF_TARGET_TYPES.lamp, label: 'Lamp' },
  { value: RF_TARGET_TYPES.group, label: 'Group' },
]

const RF_VALUE_OPTIONS = [
  { value: 254, label: 'Toggle' },
  { value: 255, label: 'ON' },
  { value: 0, label: 'OFF' },
]

const RF_MODE_OPTIONS = [
  { value: RF_MODES.gatewayOnly, label: 'Gateway Only' },
  { value: RF_MODES.failoverLocal, label: 'Failover Local' },
]

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || import.meta.env.NEXT_PUBLIC_SUPABASE_URL || 'https://onxgthohaydoknxzbeyj.supabase.co'
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_vhyEtNTCKmCLqvnaXhWp0g_1yHgeogO'
const SUPABASE_ROOM_TABLE = import.meta.env.VITE_SUPABASE_ROOM_TABLE || 'rooms'

const DEFAULT_SETTINGS = {
  brokerUrl: import.meta.env.VITE_MQTT_URL || 'ws://broker.hivemq.com:8000/mqtt',
  baseTopic: import.meta.env.VITE_MQTT_BASE_TOPIC || 'TUS',
  gatewayTopic: import.meta.env.VITE_MQTT_GATEWAY_TOPIC || 'TUS',
  clientId: createClientId(),
  username: '',
  password: '',
  roomName: 'Living Room',
  aesKey: '',
  lampCount: GATEWAY_LIMITS.maxLamps,
  groupCount: GATEWAY_LIMITS.maxGroups,
  lampNames: LAMP_NAMES,
  groupNames: GROUP_NAMES,
}

const appNavItems = [
  { id: 'admin', label: 'Admin Dashboard', icon: '▦' },
  { id: 'schedule', label: 'Schedule', icon: '◷' },
  { id: 'overhandle', label: 'Overhandle', icon: '⚒' },
  { id: 'smart-home', label: 'Smart Home', icon: '⌂' },
]

const workspaceTabs = [
  { id: 'overview', label: 'Monitor' },
  { id: 'control', label: 'Live Control' },
  { id: 'mapping', label: 'Mapping' },
  { id: 'settings', label: 'Room Settings' },
]

function createClientId() {
  const random = Math.random().toString(16).slice(2, 10)
  return `smartdash_${random}`
}

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('smarthome-dashboard-settings') || '{}')
    const merged = { ...DEFAULT_SETTINGS, ...saved, clientId: saved.clientId || DEFAULT_SETTINGS.clientId }
    return normalizeSettings(merged)
  } catch {
    return DEFAULT_SETTINGS
  }
}

function saveSettings(settings) {
  localStorage.setItem('smarthome-dashboard-settings', JSON.stringify(settings))
}

function clampInteger(value, min, max) {
  const number = Number(value)
  if (Number.isNaN(number)) return min
  return Math.min(max, Math.max(min, Math.round(number)))
}

function normalizeNameList(names, prefix, count, defaults = []) {
  const source = Array.isArray(names) ? names : []
  return Array.from({ length: count }, (_, index) => {
    const name = String(source[index] || '').trim()
    const fallback = defaults[index] || `${prefix} ${index + 1}`
    if (!name || name === `${prefix} ${index + 1}`) return fallback
    return name
  })
}

function normalizeSettings(nextSettings) {
  const lampCount = clampInteger(nextSettings.lampCount, 1, GATEWAY_LIMITS.maxLamps)
  const groupCount = clampInteger(nextSettings.groupCount, 1, GATEWAY_LIMITS.maxGroups)
  return {
    ...nextSettings,
    baseTopic: normalizeBaseTopic(nextSettings.baseTopic),
    gatewayTopic: normalizeGatewayTopic(nextSettings.gatewayTopic),
    roomName: String(nextSettings.roomName || '').slice(0, 63),
    aesKey: String(nextSettings.aesKey || '').replace(/[^a-fA-F0-9]/g, '').slice(0, 32).toUpperCase(),
    lampCount,
    groupCount,
    lampNames: normalizeNameList(nextSettings.lampNames, 'Lampu', lampCount, LAMP_NAMES),
    groupNames: normalizeNameList(nextSettings.groupNames, 'Grup', groupCount, GROUP_NAMES),
  }
}

function generateAesKeyHex() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

function getLampName(settings, id) {
  return LAMP_NAMES[id] || settings.lampNames?.[id] || `Lampu ${id + 1}`
}

function getGroupName(settings, id) {
  return GROUP_NAMES[id] || settings.groupNames?.[id] || `Grup ${id + 1}`
}

function describeRfTarget(settings, mapping) {
  if (Number(mapping.targetType) === RF_TARGET_TYPES.group) return getGroupName(settings, mapping.targetId)
  return getLampName(settings, mapping.targetId)
}

function normalizeRoomRow(row) {
  const roomName = row?.room_name || row?.name || row?.room || row?.room_number || ''
  const roomTopic = row?.base_topic || row?.topic || (roomName ? roomTopicFromName(roomName) : 'TUS')
  const aesKey = row?.aes_key || row?.aesKey || row?.aes || row?.key_aes || row?.room_aes || ''
  return {
    id: row?.id,
    roomName,
    roomSlug: row?.room_slug || roomTopic.replace(/^digitels\//, ''),
    baseTopic: roomTopic,
    gatewayTopic: row?.gateway_topic || roomTopic,
    aesKey,
    brokerUrl: row?.broker_url || '',
    lampCount: row?.lamp_count,
    groupCount: row?.group_count,
    raw: row,
  }
}

function roomPayloadFromSettings(settings) {
  return {
    room_name: settings.roomName,
    room_slug: roomTopicFromName(settings.roomName).replace(/^digitels\//, ''),
    base_topic: settings.baseTopic,
    gateway_topic: settings.gatewayTopic,
    aes_key: settings.aesKey || null,
    broker_url: settings.brokerUrl,
    lamp_count: settings.lampCount,
    group_count: settings.groupCount,
    updated_at: new Date().toISOString(),
  }
}

async function supabaseRequest(path, options = {}) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(options.headers || {}),
    },
  })

  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (!response.ok) {
    const message = data?.message || data?.hint || response.statusText
    throw new Error(message)
  }
  return data
}

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [activePage, setActivePage] = useState('home')
  const [workspacePage, setWorkspacePage] = useState('settings')
  const [rooms, setRooms] = useState([])
  const [roomDbStatus, setRoomDbStatus] = useState('')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const mqtt = useMqttClient(settings)

  const lampIds = useMemo(() => makeRange(settings.lampCount), [settings.lampCount])
  const groupIds = useMemo(() => makeRange(settings.groupCount), [settings.groupCount])

  const applySettings = (nextSettings) => {
    const normalized = normalizeSettings(nextSettings)
    setSettings(normalized)
    saveSettings(normalized)
  }

  const publishGatewayRoomName = (roomName, gatewayTopic = settings.gatewayTopic) => {
    mqtt.publish(topics.gatewayRoom(gatewayTopic), { name: String(roomName || '').slice(0, 63) })
  }

  const provisionRoomFromDefaultTopic = (nextSettings) => {
    const roomName = String(nextSettings.roomName || '').slice(0, 63)
    const roomTopic = roomTopicFromName(roomName)
    mqtt.publish(topics.gatewayRoom('TUS'), { name: roomName })
    window.setTimeout(() => {
      applySettings({ ...nextSettings, baseTopic: roomTopic, gatewayTopic: roomTopic })
    }, 500)
  }

  const publishLamp = (lampId, value) => {
    mqtt.publish(topics.lampSet(settings.baseTopic, lampId), asPayload(value))
  }

  const publishGroup = (groupId, value) => {
    mqtt.publish(topics.groupSet(settings.baseTopic, groupId), asPayload(value))
  }

  const loadRooms = useCallback(async () => {
    setRoomDbStatus('Loading rooms...')
    try {
      const data = await supabaseRequest(`${SUPABASE_ROOM_TABLE}?select=*&order=room_name.asc`)
      setRooms((Array.isArray(data) ? data : []).map(normalizeRoomRow))
      setRoomDbStatus('Rooms loaded')
    } catch (error) {
      setRoomDbStatus(`Database error: ${error.message}`)
    }
  }, [])

  const selectRoom = (room) => {
    if (!room?.roomName) return
    applySettings({
      ...settings,
      roomName: room.roomName,
      baseTopic: room.baseTopic,
      gatewayTopic: room.gatewayTopic,
      aesKey: room.aesKey || settings.aesKey,
      brokerUrl: room.brokerUrl || settings.brokerUrl,
      lampCount: room.lampCount || settings.lampCount,
      groupCount: room.groupCount || settings.groupCount,
    })
  }

  const goToPage = (pageId) => {
    setActivePage(pageId)
    setMobileNavOpen(false)
  }

  const saveCurrentRoom = async () => {
    setRoomDbStatus('Saving room...')
    try {
      const payload = roomPayloadFromSettings(settings)
      const existing = await supabaseRequest(`${SUPABASE_ROOM_TABLE}?select=id&room_name=eq.${encodeURIComponent(settings.roomName)}&limit=1`)
      if (Array.isArray(existing) && existing[0]?.id != null) {
        await supabaseRequest(`${SUPABASE_ROOM_TABLE}?id=eq.${existing[0].id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        })
      } else {
        await supabaseRequest(SUPABASE_ROOM_TABLE, {
          method: 'POST',
          body: JSON.stringify(payload),
        })
      }
      await loadRooms()
      setRoomDbStatus('Room saved')
    } catch (error) {
      setRoomDbStatus(`Save failed: ${error.message}`)
    }
  }

  useEffect(() => {
    loadRooms()
  }, [loadRooms])

  useEffect(() => {
    const dbRoom = rooms.find((room) => room.roomName === settings.roomName || room.baseTopic === settings.baseTopic)
    const dbAesKey = String(dbRoom?.aesKey || '').replace(/[^a-fA-F0-9]/g, '').slice(0, 32).toUpperCase()
    if (!dbAesKey || dbAesKey === settings.aesKey) return

    const hydrated = normalizeSettings({ ...settings, aesKey: dbAesKey })
    setSettings(hydrated)
    saveSettings(hydrated)
  }, [rooms, settings])

  if (activePage === 'home') {
    return <PublicHomePage onLogin={() => setActivePage('login')} onOpenDashboard={() => setActivePage('admin')} />
  }

  if (activePage === 'login') {
    return (
      <LoginPage
        mqtt={mqtt}
        onHome={() => setActivePage('home')}
        onLogin={() => setActivePage('admin')}
      />
    )
  }

  return (
    <main className="theme-light min-h-screen overflow-hidden bg-[#f7f9fb] text-[#191c1e]">
      <div className="min-h-screen lg:grid lg:grid-cols-[260px_1fr]">
        <div className="sticky top-0 z-40 border-b border-[#d0c5af] bg-white px-4 py-3 lg:hidden">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="grid h-10 w-10 place-items-center rounded border border-[#d0c5af] bg-[#f2f4f6] text-[#735c00]"
              aria-label="Buka navigasi"
            >
              ☰
            </button>
            <select
              className="input h-10 flex-1 py-0"
              value={activePage}
              onChange={(event) => goToPage(event.target.value)}
            >
              {appNavItems.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => goToPage('home')}
              className="rounded border border-[#d0c5af] bg-white px-3 py-2 text-sm font-semibold text-[#735c00]"
            >
              Home
            </button>
          </div>
        </div>

        {mobileNavOpen && (
          <button
            type="button"
            aria-label="Tutup navigasi"
            className="fixed inset-0 z-40 bg-black/20 lg:hidden"
            onClick={() => setMobileNavOpen(false)}
          />
        )}

        <aside className={`tus-sidebar fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[86vw] flex-col border-r border-[#d0c5af] bg-[#f2f4f6] p-4 text-[#191c1e] transition-transform duration-200 lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:w-auto lg:max-w-none lg:translate-x-0 ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full'}`}>
          <div className="mb-6 flex items-center gap-3">
            <LogoSlot compact />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold text-[#191c1e]">Engineering TUS</h1>
              <p className="text-xs text-[#4d4635]">Admin Dashboard</p>
            </div>
          </div>

          <nav className="grid gap-2">
            {appNavItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => goToPage(item.id)}
                  className={`flex items-center gap-3 rounded-md border px-4 py-3 text-left text-sm transition ${activePage === item.id
                    ? 'border-l-4 border-[#735c00] bg-white text-[#735c00] shadow-sm'
                    : 'border-transparent text-[#4d4635] hover:border-[#d0c5af] hover:bg-white hover:text-[#191c1e]'
                    }`}
                >
                  <span className="grid h-8 w-8 place-items-center rounded bg-[#e6e8ea] text-lg text-[#735c00]">{item.icon}</span>
                  <span>{item.label}</span>
                </button>
            ))}
          </nav>

          <ActivityLog logs={mqtt.logs} compact />

          <div className="mt-auto grid gap-2 border-t border-[#d0c5af] pt-4">
            <button
              onClick={() => {
                goToPage('smart-home')
                setWorkspacePage('settings')
              }}
              className="flex items-center gap-3 rounded-md px-4 py-3 text-left text-sm text-[#4d4635] transition hover:bg-white hover:text-[#191c1e]"
            >
              <span className="grid h-8 w-8 place-items-center rounded bg-[#e6e8ea] text-[#735c00]">⚙</span>
              <span>Settings</span>
            </button>
            <button
              onClick={() => goToPage('home')}
              className="flex items-center gap-3 rounded-md px-4 py-3 text-left text-sm text-[#4d4635] transition hover:bg-white hover:text-[#191c1e]"
            >
              <span className="grid h-8 w-8 place-items-center rounded bg-[#e6e8ea] text-[#735c00]">⌂</span>
              <span>Landing Page</span>
            </button>
            <button
              onClick={() => goToPage('login')}
              className="flex items-center gap-3 rounded-md px-4 py-3 text-left text-sm text-[#4d4635] transition hover:bg-white hover:text-[#191c1e]"
            >
              <span className="grid h-8 w-8 place-items-center rounded bg-[#e6e8ea] text-[#735c00]">↩</span>
              <span>Logout</span>
            </button>
          </div>
        </aside>

        <section className="min-w-0">
          <TopBar settings={settings} mqtt={mqtt} />

          <div className="mx-auto w-full max-w-[1440px] space-y-6 p-4 sm:p-6">
            {activePage === 'admin' && (
              <AdminDashboardPage
                settings={settings}
                mqtt={mqtt}
                rooms={rooms}
                roomDbStatus={roomDbStatus}
                onLoadRooms={loadRooms}
                onSelectRoom={selectRoom}
                onSaveCurrentRoom={saveCurrentRoom}
                onOpenSmartHome={() => setActivePage('smart-home')}
              />
            )}

            {activePage === 'schedule' && <SchedulePage />}
            {activePage === 'overhandle' && <OverhandlePage />}

            {activePage === 'smart-home' && (
              <SmartHomeWorkspace
                settings={settings}
                mqtt={mqtt}
                lampIds={lampIds}
                groupIds={groupIds}
                publishLamp={publishLamp}
                publishGroup={publishGroup}
                workspacePage={workspacePage}
                onWorkspacePage={setWorkspacePage}
                onApply={applySettings}
                onPublishRoomName={publishGatewayRoomName}
                onProvisionRoomFromDefault={provisionRoomFromDefaultTopic}
              />
            )}
          </div>
        </section>
      </div>
    </main>
  )
}

function PublicHomePage({ onLogin, onOpenDashboard }) {
  return (
    <main className="theme-light min-h-screen bg-slate-50 text-slate-900">
      <nav className="sticky top-0 z-40 border-b border-slate-200 bg-white/95">
        <div className="mx-auto flex h-16 w-full max-w-[1440px] items-center justify-between px-5 sm:px-10">
          <button onClick={onOpenDashboard} className="text-left text-xl font-bold tracking-tight text-slate-950">Engineering TUS</button>
          <div className="hidden items-center gap-6 text-sm font-medium text-slate-500 md:flex">
            <a href="#product" className="text-orange-600">Product</a>
            <a href="#solutions" className="hover:text-slate-950">Solutions</a>
            <a href="#schedule" className="hover:text-slate-950">Schedule</a>
            <a href="#overhandle" className="hover:text-slate-950">Company</a>
          </div>
          <ActionButton onClick={onLogin}>Sign In</ActionButton>
        </div>
      </nav>

      <section id="product" className="mx-auto grid w-full max-w-[1440px] gap-8 px-5 py-12 sm:px-10 lg:grid-cols-2 lg:items-center lg:py-20">
        <div className="space-y-6">
          <p className="technical-label text-sm text-orange-600">Technical Utility Systems</p>
          <h1 className="max-w-3xl text-5xl font-black leading-tight tracking-tight text-slate-950">
            Humanized Engineering. <span className="text-orange-600">Organized Precision.</span>
          </h1>
          <p className="max-w-xl text-lg leading-8 text-slate-600">
            Portal engineering untuk mengelola smart room hotel, mulai dari provisioning room, AES key, MQTT topic per kamar, sampai mapping lampu dan node fisik.
          </p>
          <div className="flex flex-wrap gap-3">
            <ActionButton onClick={onLogin}>Masuk Admin</ActionButton>
            <ActionButton variant="ghost" onClick={onOpenDashboard}>Buka Dashboard</ActionButton>
          </div>
        </div>
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white p-2">
          <img
            src="https://images.unsplash.com/photo-1581092921461-eab62e97a780?auto=format&fit=crop&w=1400&q=80"
            alt="Engineering team reviewing smart building controls"
            className="h-[420px] w-full rounded-md object-cover"
          />
        </div>
      </section>

      <section id="solutions" className="border-y border-slate-200 bg-white py-12">
        <div className="mx-auto w-full max-w-[1440px] px-5 sm:px-10">
          <div className="mx-auto max-w-2xl text-center">
            <h2 className="text-3xl font-semibold text-slate-950">Leadership Structure</h2>
            <p className="mt-2 text-slate-500">Flow kerja dibuat untuk teknisi, engineering lead, dan operator hotel agar kontrol kamar tetap terstruktur.</p>
          </div>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {[
              ['Room Provisioning', 'AES unik, topic MQTT per kamar, dan database room tersimpan di Supabase.'],
              ['Smart Home Control', 'Kontrol lampu virtual, grup, pairing saklar kinetik, serta mapping node fisik.'],
              ['Gateway Sync', 'Monitoring state gateway, RF event, dan log MQTT dalam satu area kerja.'],
            ].map(([title, body]) => (
              <article key={title} className="rounded-lg border border-slate-200 bg-slate-50 p-5">
                <h3 className="text-xl font-semibold text-slate-950">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-500">{body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="schedule" className="mx-auto w-full max-w-[1440px] px-5 py-12 sm:px-10">
        <div className="grid overflow-hidden rounded-lg border border-slate-200 bg-white lg:grid-cols-[0.75fr_1.25fr]">
          <div className="border-b border-slate-200 bg-slate-50 p-6 lg:border-b-0 lg:border-r">
            <p className="technical-label text-sm text-orange-600">Schedule</p>
            <h2 className="mt-3 text-3xl font-semibold text-slate-950">Release & Maintenance Window</h2>
            <p className="mt-3 text-sm leading-6 text-slate-500">Gunakan halaman admin untuk memisahkan pekerjaan harian, overhandle, dan setting smart home tiap room.</p>
          </div>
          <div className="grid gap-3 p-6 sm:grid-cols-3">
            {['Install Room', 'AES Rotation', 'Mapping Audit'].map((item) => (
              <div key={item} className="rounded border border-slate-200 bg-slate-50 p-4">
                <p className="text-sm font-semibold text-slate-950">{item}</p>
                <p className="mt-2 text-xs text-slate-500">Engineering queue</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <OverhandleSection />
      <FooterBar />
    </main>
  )
}

function LoginPage({ mqtt, onHome, onLogin }) {
  const [remember, setRemember] = useState(true)

  return (
    <main className="theme-light grid min-h-screen place-items-center bg-slate-50 p-5 text-slate-900">
      <section className="w-full max-w-[400px]">
        <div className="mb-8 text-center">
          <button onClick={onHome} className="mx-auto grid h-16 w-16 place-items-center rounded-lg border border-slate-200 bg-white text-2xl text-orange-600">⚒</button>
          <h1 className="mt-5 text-3xl font-semibold text-slate-950">Engineering TUS</h1>
          <p className="mt-2 text-slate-500">Secure Admin Portal</p>
        </div>

        <form
          className="rounded-lg border border-slate-200 bg-white p-6"
          onSubmit={(event) => {
            event.preventDefault()
            onLogin()
          }}
        >
          <Field label="Username">
            <input className="input" placeholder="admin.user" autoComplete="username" />
          </Field>
          <div className="mt-4">
            <Field label="Password">
              <input className="input" type="password" placeholder="••••••••" autoComplete="current-password" />
            </Field>
          </div>
          <div className="mt-4 flex items-center justify-between gap-3 text-sm">
            <label className="flex items-center gap-2 text-slate-500">
              <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
              Remember me
            </label>
            <button type="button" className="font-semibold text-orange-600">Forgot password?</button>
          </div>
          <button type="submit" className="mt-5 w-full rounded bg-orange-500 px-4 py-2 font-semibold text-white transition hover:bg-orange-600">Sign In</button>
        </form>

        <div className="mt-8 text-center">
          <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-1 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
            <span className={`h-2 w-2 rounded-full ${mqtt.status === 'connected' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            {mqtt.status === 'connected' ? 'All Systems Operational' : 'MQTT Standby'}
          </span>
        </div>
      </section>
    </main>
  )
}

function TopBar({ settings, mqtt }) {
  return (
    <header className="glass-card p-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 gap-4">
          <LogoSlot />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge status={mqtt.status} />
              <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-600">
                Base topic: <b className="font-mono text-sky-700">{settings.baseTopic}</b>
              </span>
            </div>
            <h2 className="mt-3 text-xl font-semibold sm:text-2xl">Dashboard Monitoring & Command Center</h2>
            {mqtt.lastError && <p className="mt-1 text-sm text-rose-300">{mqtt.lastError}</p>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton onClick={mqtt.connect}>Reconnect</ActionButton>
          <ActionButton variant="ghost" onClick={mqtt.disconnect}>Disconnect</ActionButton>
        </div>
      </div>
      <DashboardSnapshot settings={settings} mqtt={mqtt} />
    </header>
  )
}

function LogoSlot({ compact = false }) {
  return (
    <div className={`grid shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-center text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400 ${compact ? 'h-10 w-10' : 'h-16 w-16'}`}>
      Logo
    </div>
  )
}

function DashboardSnapshot({ settings, mqtt }) {
  const activeLamps = Object.values(mqtt.lampStates).filter((lamp) => lamp.on).length
  const onlinePercent = settings.lampCount ? Math.round((Object.keys(mqtt.lampStates).length / settings.lampCount) * 100) : 0

  return (
    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <Metric label="Lamp ON" value={`${activeLamps}/${settings.lampCount}`} />
      <Metric label="Groups" value={settings.groupCount} />
      <Metric label="State cache" value={`${onlinePercent}%`} />
      <Metric label="Gateway Pair" value={mqtt.gatewayPairing ? 'Active' : 'Idle'} accent={mqtt.gatewayPairing} />
      <Metric label="Last RF" value={mqtt.lastRfEvent?.code || '-'} />
    </div>
  )
}

function AdminDashboardPage({ settings, mqtt, rooms, roomDbStatus, onLoadRooms, onSelectRoom, onSaveCurrentRoom, onOpenSmartHome }) {
  const activeRoomCards = Object.values(mqtt.activeRooms || {})
    .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')))
  const roomCards = activeRoomCards.map((room) => {
    const savedRoom = rooms.find((item) => item.baseTopic === room.baseTopic || item.roomName === room.roomName)
    return { ...savedRoom, ...room }
  })
  const activeLamps = Object.values(mqtt.lampStates).filter((lamp) => lamp.on).length
  const knownLamps = roomCards.reduce((total, room) => total + (room.knownLamps || 0), 0)
  const alertCount = mqtt.lastError ? 1 : 0

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-3xl font-semibold text-slate-950">Digitels Integration</h2>
          <p className="mt-1 text-sm text-slate-500">Real-time monitoring of connected hotel environments.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <span className="inline-flex items-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-700">
            <span className={`h-2 w-2 rounded-full ${mqtt.status === 'connected' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            {mqtt.status === 'connected' ? 'System Online' : mqtt.status}
          </span>
          <ActionButton onClick={onLoadRooms}>Sync Devices</ActionButton>
        </div>
      </header>

      <section className="grid gap-4 lg:grid-cols-3">
        <Metric label="Network Status" value={mqtt.status === 'connected' ? '99.8%' : 'Standby'} />
        <Metric label="Active Lamps" value={`${activeLamps}/${knownLamps || 0}`} />
        <Metric label="Critical Alerts" value={alertCount} accent={alertCount > 0} />
      </section>

      <section>
        <div className="mb-4 flex items-end justify-between border-b border-slate-200 pb-3">
          <div>
            <h3 className="text-2xl font-semibold text-slate-950">Active Rooms</h3>
            <p className="mt-1 text-sm text-slate-500">{roomDbStatus || `${rooms.length} room dari database`}</p>
          </div>
          <ActionButton variant="ghost" onClick={onOpenSmartHome}>Open Smart Home</ActionButton>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {roomCards.map((room) => {
            const selected = settings.baseTopic === room.baseTopic || settings.roomName === room.roomName
            const hasError = mqtt.status !== 'connected'
            return (
              <button
                key={room.id || room.roomName}
                type="button"
                onClick={() => onSelectRoom(room)}
                className={`relative rounded-lg border bg-white p-4 text-left transition hover:border-orange-400 ${selected ? 'border-orange-400 ring-2 ring-orange-100' : 'border-slate-200'} ${hasError ? 'overflow-hidden' : ''}`}
              >
                {hasError && <span className="absolute bottom-0 left-0 top-0 w-1 bg-rose-500" />}
                <div className={hasError ? 'pl-2' : ''}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h4 className="text-xl font-semibold text-slate-950">{room.roomName}</h4>
                      <p className="mt-1 font-mono text-xs text-slate-500">{room.baseTopic}</p>
                    </div>
                    <span className={`rounded-full px-2 py-1 text-[10px] font-semibold uppercase ${hasError ? 'bg-rose-50 text-rose-700' : selected ? 'bg-orange-50 text-orange-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      {hasError ? 'Check' : selected ? 'Active' : 'Optimal'}
                    </span>
                  </div>
                  <div className="mt-4 space-y-2 text-sm">
                    <RoomMetric label="Lighting" value={`${room.activeLamps || 0} ON`} />
                    <RoomMetric label="Network" value={room.gatewayOnline ? 'Online' : 'Seen'} />
                    <RoomMetric label="Known Lamp" value={room.knownLamps || 0} />
                    <RoomMetric label="AES DB" value={room.aesKey ? 'Saved' : 'Empty'} />
                    <RoomMetric label="Last Seen" value={formatRelativeTime(room.lastSeen)} />
                  </div>
                </div>
              </button>
            )
          })}
          {roomCards.length === 0 && (
            <div className="col-span-full rounded-lg border border-dashed border-[#d0c5af] bg-white p-8 text-center">
              <h4 className="text-xl font-semibold text-[#191c1e]">Belum ada room aktif dari topic digitels</h4>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-[#4d4635]">
                Dashboard sedang subscribe ke <b className="font-mono">digitels/#</b>. Room akan muncul otomatis ketika gateway publish state seperti <b className="font-mono">digitels/&lt;room&gt;/state/gateway/room</b> atau state lampu.
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-[1fr_0.75fr]">
        <SystemLogTable logs={mqtt.logs} />
        <RoomControlPanel
          settings={settings}
          rooms={rooms}
          roomDbStatus={roomDbStatus}
          onLoadRooms={onLoadRooms}
          onSelectRoom={onSelectRoom}
          onSaveCurrentRoom={onSaveCurrentRoom}
        />
      </section>
    </div>
  )
}

function RoomMetric({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-slate-500">{label}</span>
      <span className="font-semibold text-slate-900">{value}</span>
    </div>
  )
}

function formatRelativeTime(value) {
  if (!value) return '-'
  const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000))
  if (seconds < 5) return 'Now'
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.round(minutes / 60)}h`
}

function maskAesKey(value) {
  const key = String(value || '').trim()
  if (!key) return 'Belum tersimpan'
  if (key.length <= 12) return key
  return `${key.slice(0, 8)}...${key.slice(-4)}`
}

function SystemLogTable({ logs }) {
  const rows = logs.slice(0, 5)
  return (
    <article className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex items-end justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
        <h3 className="text-xl font-semibold text-slate-950">System Logs</h3>
        <span className="text-xs font-semibold text-orange-600">{logs.length} MQTT events</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-white">
              <th className="px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Timestamp</th>
              <th className="px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Event</th>
              <th className="px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Topic</th>
              <th className="px-4 py-2 text-right text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan="4" className="px-4 py-6 text-center text-slate-500">Belum ada traffic MQTT.</td>
              </tr>
            ) : rows.map((log) => (
              <tr key={log.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-500">{log.time}</td>
                <td className="px-4 py-3 text-slate-900">{log.payload || log.type}</td>
                <td className="max-w-[280px] truncate px-4 py-3 font-mono text-xs text-slate-500">{log.topic}</td>
                <td className="px-4 py-3 text-right">
                  <span className={`rounded px-2 py-1 text-xs font-semibold ${log.type === 'error' ? 'bg-rose-50 text-rose-700' : log.type === 'in' ? 'bg-emerald-50 text-emerald-700' : 'bg-sky-50 text-sky-700'}`}>
                    {log.type}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  )
}

function SmartHomeWorkspace({ settings, mqtt, lampIds, groupIds, publishLamp, publishGroup, workspacePage, onWorkspacePage, onApply, onPublishRoomName, onProvisionRoomFromDefault }) {
  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-3xl font-semibold text-slate-950">Room Settings</h2>
          <p className="mt-1 text-sm text-slate-500">Configure Digitels Smart Home environment variables.</p>
        </div>
        <ActionButton onClick={() => onProvisionRoomFromDefault(settings)}>Setup Room dari TUS</ActionButton>
      </header>

      <div className="flex flex-wrap gap-2">
        {workspaceTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onWorkspacePage(tab.id)}
            className={`rounded px-4 py-2 text-sm font-semibold transition ${workspacePage === tab.id ? 'bg-[#735c00] text-[#ffffff]' : 'border border-[#d0c5af] bg-white text-[#4d4635] hover:bg-[#f2f4f6]'}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {workspacePage === 'overview' && (
        <OverviewPanel
          settings={settings}
          mqtt={mqtt}
          lampIds={lampIds}
          groupIds={groupIds}
          onOpenControl={() => onWorkspacePage('control')}
        />
      )}
      {workspacePage === 'control' && (
        <ControlPanel
          settings={settings}
          mqtt={mqtt}
          lampIds={lampIds}
          groupIds={groupIds}
          publishLamp={publishLamp}
          publishGroup={publishGroup}
        />
      )}
      {workspacePage === 'mapping' && <MappingPanel settings={settings} mqtt={mqtt} lampIds={lampIds} groupIds={groupIds} />}
      {workspacePage === 'settings' && (
        <SettingsPanel
          settings={settings}
          onApply={onApply}
          onPublishRoomName={onPublishRoomName}
          onProvisionRoomFromDefault={onProvisionRoomFromDefault}
          mqtt={mqtt}
        />
      )}
    </div>
  )
}

function SchedulePage() {
  return (
    <div className="space-y-6">
      <SectionHeader eyebrow="Schedule" title="Release Schedule" description="Track upcoming deployments, maintenance windows, and feature rollouts." />
      <section className="grid gap-4 lg:grid-cols-3">
        {[
          ['Room Install Batch', 'Deploy gateway, LCD, dimmer, and relay package per hotel room.', 'This Week'],
          ['AES Rotation Audit', 'Validate unique AES key per room and MQTT room topic isolation.', 'Next Window'],
          ['Mapping Verification', 'Load memory gateway and verify lamp/group mapping with technician.', 'Daily'],
        ].map(([title, body, badge]) => (
          <article key={title} className="rounded-lg border border-slate-200 bg-white p-5">
            <span className="rounded-full bg-orange-50 px-2 py-1 text-xs font-semibold text-orange-700">{badge}</span>
            <h3 className="mt-4 text-xl font-semibold text-slate-950">{title}</h3>
            <p className="mt-2 text-sm leading-6 text-slate-500">{body}</p>
          </article>
        ))}
      </section>
    </div>
  )
}

function OverhandlePage() {
  return (
    <div className="space-y-6">
      <SectionHeader eyebrow="Overhandle" title="Engineering Handover Board" description="Daftar kerja teknisi saat pergantian shift atau batch instalasi kamar." />
      <OverhandleSection framed />
    </div>
  )
}

function OverhandleSection({ framed = false }) {
  const columns = [
    ['Pending Handover', [['Database room seed', 'Transfer daftar room dan AES generated key ke dashboard.'], ['LCD mapping audit', 'Pastikan LCD bisa load group name, node, pin, dan role.']]],
    ['In Progress', [['Frontend room flow', 'Samakan dashboard, smart home, dan settings dengan flow Stitch.']]],
    ['Completed', [['Legacy topic fallback', 'TUS tetap menjadi default sebelum room topic aktif.']]],
  ]

  return (
    <section id="overhandle" className={`${framed ? '' : 'border-t border-slate-200 bg-white py-12'}`}>
      <div className={framed ? '' : 'mx-auto w-full max-w-[1440px] px-5 sm:px-10'}>
        <div className="mb-5 flex items-center gap-3 border-b border-slate-200 pb-3">
          <span className="text-xl text-orange-600">⚒</span>
          <h2 className="text-2xl font-semibold text-slate-950">Overhandle Tasks</h2>
          <span className="ml-auto rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">Public Board</span>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {columns.map(([title, tasks]) => (
            <div key={title} className="space-y-3">
              <h3 className="technical-label text-xs text-slate-500">{title}</h3>
              {tasks.map(([taskTitle, body]) => (
                <article key={taskTitle} className="rounded border border-slate-200 bg-white p-4">
                  <h4 className="font-semibold text-slate-950">{taskTitle}</h4>
                  <p className="mt-2 text-sm leading-6 text-slate-500">{body}</p>
                </article>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function FooterBar() {
  return (
    <footer className="border-t border-slate-200 bg-white px-5 py-8 text-xs text-slate-500 sm:px-10">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <span>© 2026 Engineering TUS. All rights reserved.</span>
        <div className="flex gap-5">
          <span>Privacy Policy</span>
          <span>Terms of Service</span>
          <span>Contact</span>
        </div>
      </div>
    </footer>
  )
}

function StatusBadge({ status }) {
  const map = {
    connected: 'bg-emerald-400/15 text-emerald-200 ring-emerald-400/30',
    connecting: 'bg-amber-400/15 text-amber-200 ring-amber-400/30',
    reconnecting: 'bg-amber-400/15 text-amber-200 ring-amber-400/30',
    error: 'bg-rose-400/15 text-rose-200 ring-rose-400/30',
    offline: 'bg-slate-400/15 text-slate-200 ring-slate-400/30',
    disconnected: 'bg-slate-400/15 text-slate-200 ring-slate-400/30',
    idle: 'bg-slate-400/15 text-slate-200 ring-slate-400/30',
  }

  return (
    <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ring-1 ${map[status] || map.idle}`}>
      <span className="h-2 w-2 rounded-full bg-current shadow-[0_0_18px_currentColor]" />
      {status.toUpperCase()}
    </span>
  )
}

function RoomControlPanel({ settings, rooms, roomDbStatus, onLoadRooms, onSelectRoom, onSaveCurrentRoom }) {
  const [roomInput, setRoomInput] = useState(settings.roomName)
  const matchingRoom = rooms.find((room) => room.roomName.toLowerCase() === roomInput.trim().toLowerCase())
  const activeRoomFromDb = rooms.find((room) => room.roomName === settings.roomName || room.baseTopic === settings.baseTopic)

  useEffect(() => {
    setRoomInput(settings.roomName)
  }, [settings.roomName])

  const chooseManualRoom = () => {
    const roomName = roomInput.trim()
    if (!roomName) return
    onSelectRoom({
      roomName,
      baseTopic: roomTopicFromName(roomName),
      gatewayTopic: roomTopicFromName(roomName),
      aesKey: matchingRoom?.aesKey || settings.aesKey,
    })
  }

  return (
    <article className="glass-card p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="technical-label text-sm text-sky-700">Room Control</p>
          <h3 className="mt-2 text-xl font-semibold text-white">Pilih Nomor Kamar</h3>
          <p className="mt-1 text-sm text-slate-400">Teknisi dapat memilih kamar dari database atau mengetik manual.</p>
          <p className="mt-2 rounded border border-[#d0c5af] bg-[#fff8df] px-3 py-2 font-mono text-xs text-[#735c00]">
            AES DB: {maskAesKey(activeRoomFromDb?.aesKey || settings.aesKey)}
          </p>
        </div>
        <ActionButton variant="ghost" onClick={onLoadRooms}>Reload</ActionButton>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-[1fr_auto]">
        <input className="input" value={roomInput} onChange={(event) => setRoomInput(event.target.value)} placeholder="Room 101" />
        <ActionButton onClick={chooseManualRoom}>Gunakan Kamar</ActionButton>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <ActionButton variant="ghost" onClick={onSaveCurrentRoom}>Simpan Kamar Aktif</ActionButton>
        <span className="rounded-full bg-slate-100 px-3 py-2 text-xs text-slate-500">{roomDbStatus || `${rooms.length} kamar siap`}</span>
      </div>

      <div className="mt-5 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white">
        {rooms.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">Belum ada kamar dari Supabase.</p>
        ) : (
          rooms.map((room) => (
            <button
              key={room.id || room.roomName}
              type="button"
              onClick={() => onSelectRoom(room)}
              className={`grid w-full gap-1 border-b border-slate-100 px-4 py-3 text-left text-sm transition last:border-0 ${settings.roomName === room.roomName ? 'bg-cyan-50' : 'hover:bg-slate-50'}`}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="font-semibold text-slate-900">{room.roomName}</span>
                <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${room.aesKey ? 'bg-[#fff8df] text-[#735c00]' : 'bg-slate-100 text-slate-500'}`}>
                  {room.aesKey ? 'AES saved' : 'AES empty'}
                </span>
              </span>
              <span className="font-mono text-xs text-slate-500">{room.baseTopic}</span>
              <span className="font-mono text-xs text-[#735c00]">AES {maskAesKey(room.aesKey)}</span>
            </button>
          ))
        )}
      </div>
    </article>
  )
}

function OverviewPanel({ settings, mqtt, lampIds, groupIds, onOpenControl }) {
  return (
    <div className="space-y-6">
      <section className="glass-card overflow-hidden p-6">
        <div>
          <p className="technical-label text-sm text-sky-700">SISTEM KONTROL SMARTHOME BY @WRART</p>
          <h2 className="mt-3 max-w-4xl text-3xl font-bold tracking-tight text-white sm:text-4xl">
            KELOLA SMARTHOME DI DALAM GENGGAMANMU, ANJAY!
          </h2>
          <p className="mt-4 max-w-2xl text-slate-300">
            Dashboard ini di desain untuk kamu para engineer handal, gunakan dengan bijak dan tetap semangat
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <ActionButton onClick={onOpenControl}>Buka Control</ActionButton>
            <ActionButton variant="ghost" onClick={() => mqtt.publish(topics.gatewayPair(settings.gatewayTopic, 'start'), '')}>
              Start Gateway Pairing
            </ActionButton>
          </div>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <InfoCard title="Virtual Lamp" value={`${lampIds.length} lamp`} description={`Publish ke ${settings.baseTopic}/cmd/lamp/{id}/set`} />
        <InfoCard title="Group Control" value={`${groupIds.length} group`} description={`Publish ke ${settings.baseTopic}/cmd/group/{id}/set`} />
        <InfoCard title="Gateway Pairing" value={mqtt.gatewayPairing ? 'Aktif' : 'Standby'} description={`${settings.gatewayTopic}/cmd/gateway/pair/start`} />
      </section>
    </div>
  )
}

function ControlPanel({ settings, mqtt, lampIds, groupIds, publishLamp, publishGroup }) {
  return (
    <div className="space-y-6">
      <section>
        <SectionHeader
          eyebrow="Virtual Lamp"
          title="Kontrol Lampu Virtual"
          description="ON/OFF dan dimming 0-255. State real-time dibaca dari topic state lamp."
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {lampIds.map((id) => (
            <LampCard
              key={id}
              id={id}
              name={getLampName(settings, id)}
              state={mqtt.lampStates[id]}
              onSet={(value) => publishLamp(id, value)}
            />
          ))}
        </div>
      </section>

      <section>
        <SectionHeader
          eyebrow="Group"
          title="Kontrol Grup Lampu"
          description="Kirim satu command untuk semua lampu dalam grup virtual."
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {groupIds.map((id) => (
            <GroupCard key={id} id={id} name={getGroupName(settings, id)} state={mqtt.groupStates[id]} onSet={(value) => publishGroup(id, value)} />
          ))}
        </div>
      </section>

      <NodeControl settings={settings} mqtt={mqtt} />
    </div>
  )
}

function LampCard({ id, name, state, onSet }) {
  const [value, setValue] = useSyncedLevel(state?.value ?? 0)
  const isOn = state?.on ?? value > 0

  return (
    <article className="glass-card p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs text-slate-400">Lamp ID {id}</p>
          <h3 className="mt-1 text-lg font-semibold text-white">{name}</h3>
        </div>
        <span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${isOn ? 'bg-emerald-400/15 text-emerald-200' : 'bg-slate-500/15 text-slate-300'}`}>
          {isOn ? 'ON' : 'OFF'}
        </span>
      </div>

      <LevelBar value={state?.value ?? value} />

      <div className="mt-3">
        <div className="mb-2 flex justify-between text-xs text-slate-400">
          <span>Brightness</span>
          <span>{value}/255</span>
        </div>
        <input
          type="range"
          min="0"
          max="255"
          value={value}
          onChange={(event) => setValue(clampLevel(event.target.value))}
          className="w-full accent-cyan-300"
        />
      </div>

      <div className="mt-3 grid grid-cols-4 gap-2">
        <MiniButton onClick={() => { setValue(0); onSet(0) }}>OFF</MiniButton>
        <MiniButton onClick={() => { setValue(128); onSet(128) }}>50%</MiniButton>
        <MiniButton onClick={() => { setValue(255); onSet(255) }}>ON</MiniButton>
        <MiniButton intent="primary" onClick={() => onSet(value)}>Kirim</MiniButton>
      </div>
    </article>
  )
}

function GroupCard({ id, name, state, onSet }) {
  const [value, setValue] = useSyncedLevel(state?.value ?? 0)
  const isOn = state?.on ?? value > 0

  return (
    <article className="glass-card p-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-slate-400">Group ID {id}</p>
          <h3 className="text-lg font-semibold text-white">{name}</h3>
        </div>
        <span className={`h-3 w-3 rounded-full ${isOn ? 'bg-emerald-300 shadow-[0_0_18px_#6ee7b7]' : 'bg-slate-600'}`} />
      </div>
      <LevelBar value={state?.value ?? value} compact />
      <input
        type="range"
        min="0"
        max="255"
        value={value}
        onChange={(event) => setValue(clampLevel(event.target.value))}
        className="mt-4 w-full accent-violet-300"
      />
      <div className="mt-3 grid grid-cols-3 gap-2">
        <MiniButton onClick={() => { setValue(0); onSet(0) }}>OFF</MiniButton>
        <MiniButton onClick={() => { setValue(255); onSet(255) }}>ON</MiniButton>
        <MiniButton intent="primary" onClick={() => onSet(value)}>Set</MiniButton>
      </div>
    </article>
  )
}

function NodeControl({ settings, mqtt }) {
  const [form, setForm] = useState({
    role: 'dimmer',
    nodeId: 1,
    channel: 0,
    value: 255,
    pins: '0,2',
  })

  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }))
  const base = settings.baseTopic

  const sendNode = (command, channel = form.channel, payload = '') => {
    mqtt.publish(topics.nodeCommand(base, form.role, form.nodeId, command, channel), payload)
  }

  const sendMultiChannel = () => {
    const pins = form.pins
      .split(',')
      .map((pin) => Number(pin.trim()))
      .filter((pin) => !Number.isNaN(pin))

    mqtt.publish(`${normalizeBaseTopic(base)}/cmd/node/${form.role}/${form.nodeId}/set`, {
      p: pins,
      v: clampLevel(form.value),
    })
  }

  return (
    <section>
      <SectionHeader
        eyebrow="Physical Node"
        title="Kontrol Langsung Node Dimmer / Relay"
        description="Gunakan untuk set channel, pairing kinetik per channel, unpair, reboot, dan factory reset node."
      />

      <div className="glass-card mt-4 grid gap-4 p-5 lg:grid-cols-[1fr_1.2fr]">
        <div className="grid gap-4 sm:grid-cols-2">
          <OptionStepper label="Role" value={form.role} options={ROLE_OPTIONS} onChange={(value) => update('role', value)} />
          <NumberStepper label="Node ID" value={form.nodeId} min={0} max={255} onChange={(value) => update('nodeId', value)} />
          <NumberStepper label="Channel / Pin" value={form.channel} min={0} max={32} onChange={(value) => update('channel', value)} />
          <NumberStepper label="Value 0-255" value={form.value} min={0} max={255} onChange={(value) => update('value', value)} />
          <Field label="Multi-channel pins" wide>
            <input className="input" value={form.pins} onChange={(event) => update('pins', event.target.value)} placeholder="0,2" />
          </Field>
        </div>

        <div className="grid content-start gap-3 sm:grid-cols-2">
          <ActionButton onClick={() => sendNode('set', form.channel, asPayload(form.value))}>Set Channel</ActionButton>
          <ActionButton variant="ghost" onClick={sendMultiChannel}>Set Multi Channel JSON</ActionButton>
          <ActionButton variant="ghost" onClick={() => sendNode('pair', form.channel, '')}>Pair Kinetik Channel</ActionButton>
          <ActionButton variant="ghost" onClick={() => sendNode('unpair', form.channel, '')}>Unpair Channel</ActionButton>
          <ActionButton variant="ghost" onClick={() => sendNode('unpair_all', -1, '')}>Unpair All</ActionButton>
          <ActionButton variant="danger" onClick={() => sendNode('reset', -1, '')}>Restart Node</ActionButton>
          <ActionButton variant="danger" onClick={() => sendNode('factory_reset', -1, '')}>Factory Reset</ActionButton>
        </div>
      </div>
    </section>
  )
}

function MappingPanel({ settings, mqtt, lampIds, groupIds }) {
  const [lampMap, setLampMap] = useState({ lampId: 0, role: 'dimmer', node: 1, pin: 0, group: 0 })
  const [rfMap, setRfMap] = useState({
    rfId: 0,
    code: 1234567,
    targetType: RF_TARGET_TYPES.lamp,
    targetId: 0,
    value: 254,
    mode: RF_MODES.gatewayOnly,
    mirrorRole: 'dimmer',
    mirrorNode: 1,
    mirrorPin: 0,
  })

  useEffect(() => {
    setLampMap((current) => ({
      ...current,
      lampId: Math.min(Number(current.lampId) || 0, lampIds.at(-1) ?? 0),
      group: Math.min(Number(current.group) || 0, groupIds.at(-1) ?? 0),
    }))
    setRfMap((current) => {
      const ids = Number(current.targetType) === RF_TARGET_TYPES.group ? groupIds : lampIds
      if (Number(current.targetType) === RF_TARGET_TYPES.scene) return current
      return { ...current, targetId: Math.min(Number(current.targetId) || 0, ids.at(-1) ?? 0) }
    })
  }, [groupIds, lampIds])

  const setLampField = (key, value) => setLampMap((current) => ({ ...current, [key]: value }))
  const setRfField = (key, value) => setRfMap((current) => ({ ...current, [key]: value }))
  const selectedLampId = clampInteger(lampMap.lampId, 0, settings.lampCount - 1)
  const selectedRfId = clampInteger(rfMap.rfId, 0, GATEWAY_LIMITS.maxRfRoutes - 1)
  const selectedLampMemory = mqtt.lampMappings[selectedLampId]
  const selectedRfMemory = mqtt.rfMappings[selectedRfId]

  useEffect(() => {
    if (!selectedLampMemory || Number(selectedLampMemory.lamp) !== selectedLampId) return
    setLampMap((current) => ({
      ...current,
      role: selectedLampMemory.role || current.role,
      node: selectedLampMemory.node,
      pin: selectedLampMemory.pin,
      group: clampInteger(selectedLampMemory.group, 0, settings.groupCount - 1),
    }))
  }, [selectedLampId, selectedLampMemory, settings.groupCount])

  useEffect(() => {
    if (!selectedRfMemory || Number(selectedRfMemory.index) !== selectedRfId) return
    setRfMap((current) => ({
      ...current,
      code: selectedRfMemory.code,
      targetType: selectedRfMemory.targetType || current.targetType,
      targetId: selectedRfMemory.targetId,
      value: selectedRfMemory.value,
      mode: selectedRfMemory.mode || current.mode,
      mirrorRole: selectedRfMemory.mirrorRole || current.mirrorRole,
      mirrorNode: selectedRfMemory.mirrorNode,
      mirrorPin: selectedRfMemory.mirrorPin,
    }))
  }, [selectedRfId, selectedRfMemory])

  const sendLampMap = () => {
    const payload = {
      role: lampMap.role,
      node: Number(lampMap.node),
      pin: Number(lampMap.pin),
      group: clampInteger(lampMap.group, 0, GATEWAY_LIMITS.maxGroups - 1),
    }
    mqtt.publish(topics.lampMapSet(settings.baseTopic, selectedLampId), payload)
  }

  const clearLampMap = () => {
    mqtt.publish(topics.lampMapClear(settings.baseTopic, selectedLampId), '')
  }

  const loadLampMap = () => {
    mqtt.publish(topics.lampMapGet(settings.baseTopic, selectedLampId), '')
  }

  const pairKineticSwitch = () => {
    mqtt.publish(topics.nodeCommand(settings.baseTopic, lampMap.role, lampMap.node, 'pair', lampMap.pin), '')
  }

  const sendRfMap = () => {
    const payload = {
      code: Number(rfMap.code),
      targetType: Number(rfMap.targetType),
      targetId: Number(rfMap.targetId),
      value: Number(rfMap.value),
      mode: Number(rfMap.mode),
      mirrorRole: rfMap.mirrorRole,
      mirrorNode: Number(rfMap.mirrorNode),
      mirrorPin: Number(rfMap.mirrorPin),
    }
    mqtt.publish(topics.rfMapSet(settings.baseTopic, selectedRfId), payload)
  }

  const clearRfMap = () => {
    mqtt.publish(topics.rfMapClear(settings.baseTopic, selectedRfId), '')
  }

  const loadRfMap = () => {
    mqtt.publish(topics.rfMapGet(settings.baseTopic, selectedRfId), '')
  }

  const useLastRfCode = () => {
    if (mqtt.lastRfEvent?.code == null) return
    setRfField('code', mqtt.lastRfEvent.code)
  }

  const targetOptions = Number(rfMap.targetType) === RF_TARGET_TYPES.group ? groupIds : lampIds

  return (
    <div className="space-y-6">
      <SectionHeader
        eyebrow="Mapping"
        title="Mapping Lampu Virtual & RF Kinetik"
        description="Panel ini membuat rute virtual ke node fisik agar UI tetap fleksibel walaupun susunan hardware berubah."
      />

      <section className="grid gap-5 xl:grid-cols-2">
        <article className="glass-card p-5">
          <h3 className="text-xl font-semibold text-white">Map Lampu Virtual</h3>
          <p className="mt-1 text-sm text-slate-400">Pilih nama lampu, cek memori gateway, lalu mapping ke role/node/pin fisik.</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <StepperSelect
              label="Nama Lampu"
              value={selectedLampId}
              min={0}
              max={settings.lampCount - 1}
              onChange={(value) => setLampField('lampId', value)}
              options={lampIds.map((id) => ({ value: id, label: getLampName(settings, id) }))}
            />
            <OptionStepper label="Role" value={lampMap.role} options={ROLE_OPTIONS} onChange={(value) => setLampField('role', value)} />
            <NumberStepper label="Node" value={lampMap.node} min={0} max={255} onChange={(value) => setLampField('node', value)} />
            <NumberStepper label="Pin" value={lampMap.pin} min={0} max={32} onChange={(value) => setLampField('pin', value)} />
            <StepperSelect
              label="Nama Group"
              value={clampInteger(lampMap.group, 0, settings.groupCount - 1)}
              min={0}
              max={settings.groupCount - 1}
              onChange={(value) => setLampField('group', value)}
              options={groupIds.map((id) => ({ value: id, label: getGroupName(settings, id) }))}
            />
          </div>
          <MapStatus
            title={getLampName(settings, selectedLampId)}
            status={selectedLampMemory?.assigned ? 'Sudah dimapping' : selectedLampMemory ? 'Belum dimapping' : 'Belum diload'}
            details={selectedLampMemory?.assigned ? `${selectedLampMemory.role} node ${selectedLampMemory.node}, pin ${selectedLampMemory.pin}, group ${getGroupName(settings, selectedLampMemory.group)}` : 'Tekan Load Memori Gateway untuk membaca mapping lampu ini.'}
          />
          <div className="mt-5 flex flex-wrap gap-2">
            <ActionButton variant="ghost" onClick={loadLampMap}>Load Memori Gateway</ActionButton>
            <ActionButton onClick={sendLampMap}>Simpan Mapping Lamp</ActionButton>
            <ActionButton variant="ghost" onClick={pairKineticSwitch}>Pairing Saklar Kinetik</ActionButton>
            <ActionButton variant="danger" onClick={clearLampMap}>Clear Mapping</ActionButton>
          </div>
        </article>

        <article className="glass-card p-5">
          <h3 className="text-xl font-semibold text-white">Map RF Kinetik Global</h3>
          <p className="mt-1 text-sm text-slate-400">Gunakan Last RF Event dari overview untuk mengambil kode tombol yang baru ditekan.</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <NumberStepper label="Slot RF Mapping" value={selectedRfId} min={0} max={GATEWAY_LIMITS.maxRfRoutes - 1} onChange={(value) => setRfField('rfId', value)} />
            <Field label="Code"><input className="input" type="number" value={rfMap.code} onChange={(event) => setRfField('code', event.target.value)} /></Field>
            <OptionStepper
              label="Target Type"
              value={Number(rfMap.targetType)}
              options={TARGET_TYPE_OPTIONS}
              onChange={(value) => setRfMap((current) => ({ ...current, targetType: Number(value), targetId: 0 }))}
            />
            <StepperSelect
              label={Number(rfMap.targetType) === RF_TARGET_TYPES.group ? 'Target Group' : 'Target Lampu'}
              value={clampInteger(rfMap.targetId, 0, targetOptions.at(-1) ?? 0)}
              min={0}
              max={targetOptions.at(-1) ?? 0}
              onChange={(value) => setRfField('targetId', value)}
              options={targetOptions.map((id) => ({
                value: id,
                label: Number(rfMap.targetType) === RF_TARGET_TYPES.group ? getGroupName(settings, id) : getLampName(settings, id),
              }))}
            />
            <OptionStepper label="Value" value={Number(rfMap.value)} options={RF_VALUE_OPTIONS} onChange={(value) => setRfField('value', value)} />
            <OptionStepper label="Mode" value={Number(rfMap.mode)} options={RF_MODE_OPTIONS} onChange={(value) => setRfField('mode', value)} />
            <OptionStepper label="Mirror Role" value={rfMap.mirrorRole} options={ROLE_OPTIONS} onChange={(value) => setRfField('mirrorRole', value)} />
            <NumberStepper label="Mirror Node" value={rfMap.mirrorNode} min={0} max={255} onChange={(value) => setRfField('mirrorNode', value)} />
            <NumberStepper label="Mirror Pin" value={rfMap.mirrorPin} min={0} max={32} onChange={(value) => setRfField('mirrorPin', value)} />
          </div>
          <MapStatus
            title={`Slot RF ${selectedRfId}`}
            status={selectedRfMemory?.used ? 'Sudah terisi' : selectedRfMemory ? 'Kosong' : 'Belum diload'}
            details={selectedRfMemory?.used ? `Code ${selectedRfMemory.code}, target ${describeRfTarget(settings, selectedRfMemory)}` : 'Tekan Load Memori Gateway untuk membaca slot RF ini.'}
          />
          <div className="mt-5 flex flex-wrap gap-2">
            <ActionButton variant="ghost" onClick={loadRfMap}>Load Memori Gateway</ActionButton>
            <ActionButton onClick={sendRfMap}>Simpan RF Mapping</ActionButton>
            <ActionButton variant="ghost" onClick={useLastRfCode}>Pakai Last RF Code</ActionButton>
            <ActionButton variant="danger" onClick={clearRfMap}>Clear RF Mapping</ActionButton>
          </div>
        </article>
      </section>

      <GatewayPairingCard settings={settings} mqtt={mqtt} />
    </div>
  )
}

function GatewayPairingCard({ settings, mqtt }) {
  return (
    <section className="glass-card p-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="technical-label text-sm text-sky-700">Gateway Pairing</p>
          <h3 className="mt-2 text-2xl font-semibold text-white">Mode Pairing Node Baru</h3>
          <p className="mt-1 text-sm text-slate-400">Status: {mqtt.gatewayPairing ? 'Aktif menerima node baru' : 'Nonaktif'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton onClick={() => mqtt.publish(topics.gatewayPair(settings.gatewayTopic, 'start'), '')}>Start Pairing</ActionButton>
          <ActionButton variant="ghost" onClick={() => mqtt.publish(topics.gatewayPair(settings.gatewayTopic, 'stop'), '')}>Stop Pairing</ActionButton>
        </div>
      </div>
    </section>
  )
}

function SettingsPanel({ settings, onApply, onPublishRoomName, onProvisionRoomFromDefault, mqtt }) {
  const [draft, setDraft] = useState(settings)
  const [settingSection, setSettingSection] = useState('room')

  useEffect(() => setDraft(settings), [settings])

  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }))
  const updateLampName = (id, value) => {
    setDraft((current) => {
      const names = normalizeNameList(current.lampNames, 'Lampu', current.lampCount, LAMP_NAMES)
      names[id] = value
      return { ...current, lampNames: names }
    })
  }
  const updateGroupName = (id, value) => {
    setDraft((current) => {
      const names = normalizeNameList(current.groupNames, 'Grup', current.groupCount, GROUP_NAMES)
      names[id] = value
      return { ...current, groupNames: names }
    })
  }
  const restoreGatewayLimits = () => {
    setDraft((current) => ({
      ...current,
      lampCount: GATEWAY_LIMITS.maxLamps,
      groupCount: GATEWAY_LIMITS.maxGroups,
      lampNames: LAMP_NAMES,
      groupNames: GROUP_NAMES,
    }))
  }
  const applyRoomTopic = () => {
    setDraft((current) => {
      const topicPrefix = roomTopicFromName(current.roomName)
      return { ...current, baseTopic: topicPrefix, gatewayTopic: topicPrefix }
    })
  }
  const generateAesKey = () => update('aesKey', generateAesKeyHex())
  const pushAesToRoom = () => {
    const aesKey = String(draft.aesKey || '').replace(/[^a-fA-F0-9]/g, '').slice(0, 32).toUpperCase()
    if (aesKey.length !== 32) return

    const targetTopics = new Set([
      draft.baseTopic,
      settings.baseTopic,
      roomTopicFromName(draft.roomName),
    ].filter(Boolean))

    targetTopics.forEach((topicPrefix) => {
      mqtt.publish(topics.gatewayAesRotate(topicPrefix), { aes: aesKey })
    })
  }

  const provisionTopic = roomTopicFromName(draft.roomName)
  const provisionCommands = [
    `set room_name ${draft.roomName || 'Room 101'}`,
    `set aes ${draft.aesKey || '<generate-aes-32-hex>'}`,
    'reboot',
  ]

  const settingTabs = [
    { id: 'room', label: 'Room' },
    { id: 'mqtt', label: 'MQTT' },
    { id: 'security', label: 'Security' },
    { id: 'names', label: 'Names' },
    { id: 'limits', label: 'Limits' },
  ]

  return (
    <div className="space-y-6">
      <SectionHeader
        eyebrow="Setup"
        title="Koneksi Broker & Preferensi UI"
        description="Perubahan koneksi akan disimpan ke localStorage dan dashboard otomatis reconnect."
      />

      <section className="glass-card p-5">
        <div className="flex flex-wrap gap-2">
          {settingTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSettingSection(tab.id)}
              className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${settingSection === tab.id ? 'bg-[#735c00] text-[#ffffff]' : 'border border-[#d0c5af] bg-white text-[#4d4635] hover:bg-[#f2f4f6]'}`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {settingSection === 'room' && (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <Field label="Room Name">
              <input className="input" maxLength="63" value={draft.roomName} onChange={(event) => update('roomName', event.target.value)} />
            </Field>
            <Field label="Topic produksi">
              <div className="step-display"><span>{roomTopicFromName(draft.roomName)}</span></div>
            </Field>
          </div>
        )}

        {settingSection === 'mqtt' && (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <Field label="MQTT WebSocket URL" wide>
              <input className="input" value={draft.brokerUrl} onChange={(event) => update('brokerUrl', event.target.value)} placeholder="ws://broker.hivemq.com:8000/mqtt" />
            </Field>
            <Field label="Base Topic">
              <input className="input" value={draft.baseTopic} onChange={(event) => update('baseTopic', event.target.value)} />
            </Field>
            <Field label="Gateway Topic Prefix">
              <input className="input" value={draft.gatewayTopic} onChange={(event) => update('gatewayTopic', event.target.value)} />
            </Field>
            <Field label="Client ID" wide>
              <input className="input" value={draft.clientId} onChange={(event) => update('clientId', event.target.value)} />
            </Field>
            <Field label="Username">
              <input className="input" value={draft.username} onChange={(event) => update('username', event.target.value)} />
            </Field>
            <Field label="Password">
              <input className="input" type="password" value={draft.password} onChange={(event) => update('password', event.target.value)} />
            </Field>
          </div>
        )}

        {settingSection === 'security' && (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <Field label="AES Key Room" wide>
              <input className="input font-mono" maxLength="32" value={draft.aesKey} onChange={(event) => update('aesKey', event.target.value)} placeholder="32 hex chars" />
            </Field>
            <InfoCard title="AES Database" value={draft.aesKey ? maskAesKey(draft.aesKey) : 'Kosong'} description="Nilai ini di-load dari database saat room dipilih, lalu bisa di-generate atau dipush ulang." />
            <InfoCard title="Rotate AES" value={draft.aesKey ? 'Ready' : 'Generate dulu'} description="Push AES akan dikirim ke gateway dan semua node aktif." />
          </div>
        )}

        {settingSection === 'limits' && (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <NumberStepper label={`Jumlah Lamp Virtual (maks ${GATEWAY_LIMITS.maxLamps})`} value={draft.lampCount} min={1} max={GATEWAY_LIMITS.maxLamps} onChange={(value) => update('lampCount', value)} />
            <NumberStepper label={`Jumlah Group (maks ${GATEWAY_LIMITS.maxGroups})`} value={draft.groupCount} min={1} max={GATEWAY_LIMITS.maxGroups} onChange={(value) => update('groupCount', value)} />
          </div>
        )}

        {settingSection === 'names' && (
          <div className="mt-5 grid gap-5 xl:grid-cols-2">
            <article className="rounded-lg border border-slate-200 p-4">
              <h3 className="text-lg font-semibold text-white">Nama Lampu</h3>
              <div className="mt-4 grid max-h-80 gap-3 overflow-auto pr-1 sm:grid-cols-2">
                {makeRange(clampInteger(draft.lampCount, 1, GATEWAY_LIMITS.maxLamps)).map((id) => (
                  <Field key={id} label={`Lampu ID ${id}`}>
                    <input className="input" value={normalizeNameList(draft.lampNames, 'Lampu', draft.lampCount, LAMP_NAMES)[id]} onChange={(event) => updateLampName(id, event.target.value)} />
                  </Field>
                ))}
              </div>
            </article>
            <article className="rounded-lg border border-slate-200 p-4">
              <h3 className="text-lg font-semibold text-white">Nama Group</h3>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {makeRange(clampInteger(draft.groupCount, 1, GATEWAY_LIMITS.maxGroups)).map((id) => (
                  <Field key={id} label={`Group ID ${id}`}>
                    <input className="input" value={normalizeNameList(draft.groupNames, 'Grup', draft.groupCount, GROUP_NAMES)[id]} onChange={(event) => updateGroupName(id, event.target.value)} />
                  </Field>
                ))}
              </div>
            </article>
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-2">
          <ActionButton onClick={() => { onApply(draft); onPublishRoomName(draft.roomName, draft.gatewayTopic) }}>Simpan & Reconnect</ActionButton>
          <ActionButton variant="ghost" onClick={applyRoomTopic}>Gunakan Topic Nama Room</ActionButton>
          <ActionButton variant="ghost" onClick={() => onProvisionRoomFromDefault(draft)}>Setup Room dari TUS</ActionButton>
          <ActionButton variant="ghost" onClick={generateAesKey}>Generate AES</ActionButton>
          <ActionButton variant="danger" onClick={pushAesToRoom}>Push AES ke Semua Node</ActionButton>
          <ActionButton variant="ghost" onClick={() => onPublishRoomName(draft.roomName, draft.gatewayTopic)}>Kirim Nama Room ke Gateway</ActionButton>
          <ActionButton variant="ghost" onClick={() => onPublishRoomName(draft.roomName, 'home')}>Kirim Room via Legacy</ActionButton>
          <ActionButton variant="ghost" onClick={restoreGatewayLimits}>Set 23 Lamp / 7 Group</ActionButton>
          <ActionButton variant="ghost" onClick={() => mqtt.connect()}>Test Reconnect</ActionButton>
        </div>
      </section>

      <section className="glass-card p-5">
        <h3 className="text-xl font-semibold text-white">Provisioning Kamar</h3>
        <div className="mt-4 grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
          <div className="rounded-lg border border-[#d0c5af] bg-white p-4">
            <p className="text-sm text-slate-300">Topic produksi</p>
            <p className="mt-2 break-all font-mono text-sm text-cyan-100">{provisionTopic}</p>
            <p className="mt-4 text-sm text-slate-400">
              Gunakan prefix ini untuk Base Topic dan Gateway Topic agar command kamar lain tidak saling bentrok.
            </p>
          </div>
          <div className="rounded-lg border border-[#d0c5af] bg-[#f2f4f6] p-4">
            <p className="text-sm text-slate-300">Serial command untuk gateway dan semua node di kamar ini</p>
            <pre className="mt-3 overflow-auto whitespace-pre-wrap break-all text-sm text-cyan-100">{provisionCommands.join('\n')}</pre>
          </div>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <InfoCard title="Subscribe" value={`${settings.baseTopic}/state/#`} description={`${settings.baseTopic}/event/rf dan ${settings.gatewayTopic}/state/gateway/pair juga aktif.`} />
        <InfoCard title="Gateway Limit" value={`${GATEWAY_LIMITS.maxLamps} lamp / ${GATEWAY_LIMITS.maxGroups} group`} description={`RF route tersedia 0-${GATEWAY_LIMITS.maxRfRoutes - 1}. ID lamp dan group dimulai dari 0 sesuai firmware.`} />
      </section>
    </div>
  )
}

function ActivityLog({ logs, compact = false }) {
  return (
    <section className={`log-card ${compact ? 'mt-4 p-3' : 'p-5'}`}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="technical-label text-xs text-[#735c00]">MQTT Log</p>
          <h3 className={compact ? 'mt-1 text-sm font-semibold text-white' : 'mt-1 text-xl font-semibold text-white'}>Traffic Terakhir</h3>
        </div>
        <span className="rounded-full border border-[#d0c5af] bg-[#f2f4f6] px-3 py-1 text-xs text-[#4d4635]">{logs.length} log</span>
      </div>

      <div className={`mt-4 overflow-auto rounded-md border border-[#d0c5af] bg-white ${compact ? 'max-h-96' : 'max-h-80'}`}>
        {logs.length === 0 ? (
          <p className="p-4 text-sm text-[#4d4635]">Belum ada traffic MQTT.</p>
        ) : (
          logs.map((log) => <LogRow key={log.id} log={log} compact={compact} />)
        )}
      </div>
    </section>
  )
}

function LogRow({ log, compact = false }) {
  const tone = {
    in: 'text-emerald-700 bg-emerald-50 ring-emerald-200',
    out: 'text-sky-700 bg-sky-50 ring-sky-200',
    error: 'text-rose-700 bg-rose-50 ring-rose-200',
    system: 'text-violet-700 bg-violet-50 ring-violet-200',
  }[log.type] || 'text-slate-700 bg-slate-50 ring-slate-200'

  return (
    <div className={`grid gap-2 border-b border-[#eceef0] p-3 text-sm last:border-0 ${compact ? '' : 'md:grid-cols-[80px_80px_1fr]'}`}>
      <span className="font-mono text-xs text-[#4d4635]">{log.time}</span>
      <span className={`w-fit rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${tone}`}>{log.type}</span>
      <div className="min-w-0">
        <p className="truncate font-mono text-xs font-semibold text-[#191c1e]">{log.topic}</p>
        <p className="mt-1 break-words text-[#4d4635]">{log.payload}</p>
      </div>
    </div>
  )
}

function SectionHeader({ eyebrow, title, description }) {
  return (
    <div>
      <p className="technical-label text-sm text-sky-700">{eyebrow}</p>
      <h2 className="mt-2 text-2xl font-semibold text-white">{title}</h2>
      {description && <p className="mt-1 max-w-3xl text-sm text-slate-400">{description}</p>}
    </div>
  )
}

function InfoCard({ title, value, description }) {
  return (
    <article className="glass-card p-5">
      <p className="text-sm text-slate-400">{title}</p>
      <h3 className="mt-2 break-words text-2xl font-semibold text-white">{value}</h3>
      <p className="mt-2 text-sm text-slate-500">{description}</p>
    </article>
  )
}

function Metric({ label, value, accent }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-xs uppercase tracking-[0.18em] text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-bold ${accent ? 'text-emerald-700' : 'text-slate-950'}`}>{value}</p>
    </div>
  )
}

function NumberStepper({ label, value, min, max, onChange }) {
  const numericValue = clampInteger(value, min, max)
  const update = (nextValue) => onChange(clampInteger(nextValue, min, max))

  return (
    <Field label={label}>
      <div className="grid grid-cols-[40px_1fr_40px] gap-2">
        <button type="button" className="step-button" onClick={() => update(numericValue - 1)}>-</button>
        <input className="input text-center" type="number" min={min} max={max} value={numericValue} onChange={(event) => update(event.target.value)} />
        <button type="button" className="step-button" onClick={() => update(numericValue + 1)}>+</button>
      </div>
    </Field>
  )
}

function StepperSelect({ label, value, min, max, onChange, options }) {
  const numericValue = clampInteger(value, min, max)
  const update = (nextValue) => onChange(clampInteger(nextValue, min, max))
  const selected = options.find((option) => Number(option.value) === numericValue)

  return (
    <Field label={label}>
      <div className="grid grid-cols-[40px_1fr_40px] gap-2">
        <button type="button" className="step-button" onClick={() => update(numericValue - 1)}>-</button>
        <div className="step-display">
          <span>{selected?.label || numericValue}</span>
          <small>ID {numericValue}</small>
        </div>
        <button type="button" className="step-button" onClick={() => update(numericValue + 1)}>+</button>
      </div>
    </Field>
  )
}

function OptionStepper({ label, value, options, onChange }) {
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value))
  const selected = options[selectedIndex] || options[0]
  const update = (direction) => {
    const nextIndex = (selectedIndex + direction + options.length) % options.length
    onChange(options[nextIndex].value)
  }

  return (
    <Field label={label}>
      <div className="grid grid-cols-[40px_1fr_40px] gap-2">
        <button type="button" className="step-button" onClick={() => update(-1)}>-</button>
        <div className="step-display">
          <span>{selected?.label}</span>
        </div>
        <button type="button" className="step-button" onClick={() => update(1)}>+</button>
      </div>
    </Field>
  )
}

function MapStatus({ title, status, details }) {
  const assigned = status.includes('Sudah')
  return (
    <div className="mt-5 rounded-2xl border border-slate-200 bg-white/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-slate-500">Memori Gateway</p>
          <h4 className="mt-1 text-lg font-semibold text-white">{title}</h4>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${assigned ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
          {status}
        </span>
      </div>
      <p className="mt-3 text-sm text-slate-500">{details}</p>
    </div>
  )
}

function Field({ label, children, wide }) {
  return (
    <label className={`grid gap-2 ${wide ? 'sm:col-span-2' : ''}`}>
      <span className="text-sm font-semibold text-slate-600">{label}</span>
      {children}
    </label>
  )
}

function ActionButton({ children, onClick, variant = 'primary' }) {
  const variants = {
    primary: 'bg-[#735c00] text-[#ffffff] hover:bg-[#5f4b00]',
    ghost: 'border border-[#d0c5af] bg-white text-[#191c1e] hover:bg-[#f2f4f6]',
    danger: 'bg-rose-600 text-[#ffffff] hover:bg-rose-700',
  }

  return (
    <button type="button" onClick={onClick} className={`rounded px-4 py-2 text-sm font-semibold transition ${variants[variant]}`}>
      {children}
    </button>
  )
}

function MiniButton({ children, onClick, intent = 'neutral' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${intent === 'primary'
        ? 'bg-[#735c00] text-[#ffffff] hover:bg-[#5f4b00]'
        : 'border border-[#d0c5af] bg-white text-[#191c1e] hover:bg-[#f2f4f6]'
        }`}
    >
      {children}
    </button>
  )
}

function LevelBar({ value, compact = false }) {
  const percent = Math.round((clampLevel(value) / 255) * 100)
  return (
    <div className={compact ? 'mt-4' : 'mt-6'}>
      <div className="h-2 overflow-hidden rounded-full bg-slate-200">
        <div className="h-full rounded-full bg-[#735c00]" style={{ width: `${percent}%` }} />
      </div>
      {!compact && <p className="mt-2 text-right text-xs text-slate-500">{percent}%</p>}
    </div>
  )
}

function useSyncedLevel(externalValue) {
  const [value, setValue] = useState(clampLevel(externalValue))

  useEffect(() => {
    setValue(clampLevel(externalValue))
  }, [externalValue])

  return [value, setValue]
}

function makeRange(count) {
  return Array.from({ length: Math.max(1, Number(count) || 1) }, (_, index) => index)
}
