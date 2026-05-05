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
const SUPABASE_ELECTRICAL_TABLE = import.meta.env.VITE_SUPABASE_ELECTRICAL_TABLE || 'electrical_rooms'
const SUPABASE_FIRMWARE_BUCKET = import.meta.env.VITE_SUPABASE_FIRMWARE_BUCKET || 'firmware'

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
  { id: 'ota', label: 'OTA Update', icon: '⇪' },
  { id: 'electrical', label: 'Electrical', icon: '⚡' },
  { id: 'smart-home', label: 'Smart Home', icon: '⌂' },
]

const workspaceTabs = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'control', label: 'Live Control' },
  { id: 'mapping', label: 'Mapping' },
  { id: 'settings', label: 'Room Settings' },
]

const OVERHANDLE_STORAGE_KEY = 'smarthome-dashboard-overhandle-tasks'
const SCHEDULE_IMAGE_STORAGE_KEY = 'smarthome-dashboard-schedule-image'
const AUTH_SESSION_STORAGE_KEY = 'smarthome-dashboard-auth-session'
const ELECTRICAL_STORAGE_KEY = 'smarthome-dashboard-electrical-rooms'

const teamHierarchy = [
  { role: 'Director / Owner', name: 'Executive Oversight', scope: 'Arah bisnis, approval budget, dan standard hotel operation.', photo: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?auto=format&fit=crop&w=600&q=80' },
  { role: 'Chief Engineering', name: 'Engineering Lead', scope: 'Kontrol kualitas instalasi, commissioning, dan kesiapan sistem.', photo: 'https://images.unsplash.com/photo-1581092795360-fd1ca04f0952?auto=format&fit=crop&w=600&q=80' },
  { role: 'Smart Room Supervisor', name: 'Room Automation PIC', scope: 'Koordinasi teknisi, mapping room, AES key, dan topic MQTT.', photo: 'https://images.unsplash.com/photo-1600880292203-757bb62b4baf?auto=format&fit=crop&w=600&q=80' },
  { role: 'Technician Team', name: 'Field Engineering', scope: 'Pairing node, validasi channel, schedule maintenance, dan overhandle.', photo: 'https://images.unsplash.com/photo-1581092160607-ee22621dd758?auto=format&fit=crop&w=600&q=80' },
]

function createClientId() {
  const random = Math.random().toString(16).slice(2, 10)
  return `smartdash_${random}`
}

function createId(prefix = 'item') {
  const random = Math.random().toString(16).slice(2, 10)
  return `${prefix}_${Date.now()}_${random}`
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

function loadOverhandleTasks() {
  try {
    const tasks = JSON.parse(localStorage.getItem(OVERHANDLE_STORAGE_KEY) || '[]')
    return Array.isArray(tasks) ? tasks : []
  } catch {
    return []
  }
}

function saveOverhandleTasks(tasks) {
  localStorage.setItem(OVERHANDLE_STORAGE_KEY, JSON.stringify(tasks))
}

function loadScheduleImage() {
  try {
    return localStorage.getItem(SCHEDULE_IMAGE_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

function saveScheduleImage(imageData) {
  if (imageData) {
    localStorage.setItem(SCHEDULE_IMAGE_STORAGE_KEY, imageData)
  } else {
    localStorage.removeItem(SCHEDULE_IMAGE_STORAGE_KEY)
  }
}

function loadElectricalRows() {
  try {
    const rows = JSON.parse(localStorage.getItem(ELECTRICAL_STORAGE_KEY) || '[]')
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

function saveElectricalRows(rows) {
  localStorage.setItem(ELECTRICAL_STORAGE_KEY, JSON.stringify(rows))
}

function loadAuthSession() {
  try {
    const session = JSON.parse(localStorage.getItem(AUTH_SESSION_STORAGE_KEY) || 'null')
    if (!session?.accessToken || !session?.user?.email) return null
    if (session.expiresAt && Date.now() > session.expiresAt) {
      localStorage.removeItem(AUTH_SESSION_STORAGE_KEY)
      return null
    }
    return session
  } catch {
    return null
  }
}

function saveAuthSession(session) {
  if (session?.accessToken) {
    localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(session))
  } else {
    localStorage.removeItem(AUTH_SESSION_STORAGE_KEY)
  }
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

function normalizeElectricalRow(row) {
  const roomName = row?.room_name || row?.roomName || row?.room || row?.kamar || row?.nama_kamar || ''
  return {
    id: row?.id || createId('electrical'),
    roomName: String(roomName).trim(),
    meterNumber: String(row?.meter_number || row?.meterNumber || row?.nomor_meter || row?.no_meter || row?.meter || row?.code || '').trim(),
    atsPanel: String(row?.ats_panel || row?.atsPanel || row?.posisi_ats || row?.panel_ats || '').trim(),
    kwhPanel: String(row?.kwh_panel || row?.kwhPanel || row?.posisi_kwh || row?.panel_kwh || '').trim(),
    remainingKwh: String(row?.remaining_kwh || row?.remainingKwh || row?.sisa_kwh || row?.kwh_sisa || row?.kwh || '').trim(),
    notes: String(row?.notes || row?.catatan || '').trim(),
    updatedAt: row?.updated_at || row?.updatedAt || row?.created_at || new Date().toISOString(),
  }
}

function electricalPayload(row) {
  return {
    room_name: row.roomName,
    meter_number: row.meterNumber,
    ats_panel: row.atsPanel,
    kwh_panel: row.kwhPanel,
    remaining_kwh: row.remainingKwh,
    notes: row.notes || null,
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

async function supabaseAuthRequest(path, options = {}) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  })

  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (!response.ok) {
    const message = data?.msg || data?.message || data?.error_description || response.statusText
    throw new Error(message)
  }
  return data
}

function encodeStoragePath(path) {
  return String(path || '')
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function sanitizeStorageName(value) {
  return String(value || 'firmware')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '') || 'firmware'
}

async function sha256FileHex(file) {
  if (!globalThis.crypto?.subtle) return ''
  const buffer = await file.arrayBuffer()
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function uploadFirmwareToSupabase({ file, module, roomName, version, accessToken }) {
  const safeRoom = sanitizeStorageName(roomName || 'global')
  const safeVersion = sanitizeStorageName(version || 'dev')
  const safeModule = sanitizeStorageName(module)
  const safeFile = sanitizeStorageName(file.name || `${safeModule}.bin`)
  const objectPath = `${safeRoom}/${safeVersion}/${safeModule}-${Date.now()}-${safeFile}`
  const token = accessToken || SUPABASE_KEY
  const sha256 = await sha256FileHex(file)

  const response = await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_FIRMWARE_BUCKET}/${encodeStoragePath(objectPath)}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': file.type || 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: file,
  })

  const text = await response.text()
  const data = text ? JSON.parse(text) : null
  if (!response.ok) {
    const message = data?.message || data?.error || response.statusText
    throw new Error(message)
  }

  return {
    path: objectPath,
    sha256,
    url: `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_FIRMWARE_BUCKET}/${encodeStoragePath(objectPath)}`,
  }
}

function normalizeAuthSession(data) {
  const accessToken = data?.access_token || data?.session?.access_token || ''
  const expiresIn = data?.expires_in || data?.session?.expires_in || 3600
  const user = data?.user || data?.session?.user || null
  if (!accessToken || !user) return null
  return {
    accessToken,
    refreshToken: data?.refresh_token || data?.session?.refresh_token || '',
    expiresAt: Date.now() + Number(expiresIn) * 1000,
    user: {
      id: user.id,
      email: user.email,
      name: user.user_metadata?.full_name || user.email,
    },
  }
}

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [activePage, setActivePage] = useState('home')
  const [workspacePage, setWorkspacePage] = useState('control')
  const [rooms, setRooms] = useState([])
  const [roomDbStatus, setRoomDbStatus] = useState('')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [overhandleTasks, setOverhandleTasks] = useState(loadOverhandleTasks)
  const [scheduleImage, setScheduleImage] = useState(loadScheduleImage)
  const [authSession, setAuthSession] = useState(loadAuthSession)
  const [electricalRows, setElectricalRows] = useState(loadElectricalRows)
  const [electricalStatus, setElectricalStatus] = useState('')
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

  const loadElectricalRowsFromDb = useCallback(async () => {
    setElectricalStatus('Loading electrical data...')
    try {
      const data = await supabaseRequest(`${SUPABASE_ELECTRICAL_TABLE}?select=*&order=room_name.asc`)
      const rows = (Array.isArray(data) ? data : []).map(normalizeElectricalRow)
      setElectricalRows(rows)
      saveElectricalRows(rows)
      setElectricalStatus('Electrical data loaded')
    } catch (error) {
      setElectricalStatus(`Electrical database belum siap: ${error.message}`)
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
    if (pageId !== 'home' && pageId !== 'login' && pageId !== 'electrical' && !authSession) {
      setActivePage('login')
      setMobileNavOpen(false)
      return
    }
    setActivePage(pageId)
    setMobileNavOpen(false)
  }

  const openAdminArea = (pageId = 'admin') => {
    setActivePage(authSession ? pageId : 'login')
  }

  const handleAuthenticated = (session) => {
    setAuthSession(session)
    saveAuthSession(session)
    setActivePage('admin')
  }

  const handleLogout = () => {
    setAuthSession(null)
    saveAuthSession(null)
    setMobileNavOpen(false)
    setActivePage('home')
  }

  const upsertOverhandleTask = (task) => {
    const normalizedTask = {
      id: task.id || createId('task'),
      title: String(task.title || '').trim(),
      description: String(task.description || '').trim(),
      status: task.status || 'pending',
      updatedAt: new Date().toISOString(),
    }
    if (!normalizedTask.title) return

    setOverhandleTasks((current) => {
      const exists = current.some((item) => item.id === normalizedTask.id)
      const next = exists
        ? current.map((item) => item.id === normalizedTask.id ? normalizedTask : item)
        : [normalizedTask, ...current]
      saveOverhandleTasks(next)
      return next
    })
  }

  const deleteOverhandleTask = (taskId) => {
    setOverhandleTasks((current) => {
      const next = current.filter((task) => task.id !== taskId)
      saveOverhandleTasks(next)
      return next
    })
  }

  const updateScheduleImage = (imageData) => {
    setScheduleImage(imageData)
    saveScheduleImage(imageData)
  }

  const saveRoomSettings = async (roomSettings = settings) => {
    const normalized = normalizeSettings(roomSettings)
    setRoomDbStatus('Saving room...')
    try {
      const payload = roomPayloadFromSettings(normalized)
      const existing = await supabaseRequest(`${SUPABASE_ROOM_TABLE}?select=id&room_name=eq.${encodeURIComponent(normalized.roomName)}&limit=1`)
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
      return true
    } catch (error) {
      setRoomDbStatus(`Save failed: ${error.message}`)
      return false
    }
  }

  const saveCurrentRoom = () => saveRoomSettings(settings)

  const upsertElectricalRow = async (row) => {
    const normalized = normalizeElectricalRow({ ...row, id: row.id || createId('electrical') })
    if (!normalized.roomName) return
    setElectricalRows((current) => {
      const exists = current.some((item) => item.id === normalized.id)
      const next = exists
        ? current.map((item) => item.id === normalized.id ? normalized : item)
        : [normalized, ...current]
      saveElectricalRows(next)
      return next
    })

    try {
      const existing = await supabaseRequest(`${SUPABASE_ELECTRICAL_TABLE}?select=id&room_name=eq.${encodeURIComponent(normalized.roomName)}&limit=1`)
      if (Array.isArray(existing) && existing[0]?.id != null) {
        await supabaseRequest(`${SUPABASE_ELECTRICAL_TABLE}?id=eq.${existing[0].id}`, {
          method: 'PATCH',
          body: JSON.stringify(electricalPayload(normalized)),
        })
      } else {
        await supabaseRequest(SUPABASE_ELECTRICAL_TABLE, {
          method: 'POST',
          body: JSON.stringify(electricalPayload(normalized)),
        })
      }
      setElectricalStatus('Electrical row saved')
    } catch (error) {
      setElectricalStatus(`Tersimpan lokal, Supabase gagal: ${error.message}`)
    }
  }

  const deleteElectricalRow = (rowId) => {
    setElectricalRows((current) => {
      const next = current.filter((row) => row.id !== rowId)
      saveElectricalRows(next)
      return next
    })
  }

  const importElectricalRows = async (rows) => {
    const merged = rows.reduce((acc, row) => {
      const existingIndex = acc.findIndex((item) => item.roomName.toLowerCase() === row.roomName.toLowerCase())
      if (existingIndex >= 0) {
        const existingTime = new Date(acc[existingIndex].updatedAt || 0).getTime()
        const nextTime = new Date(row.updatedAt || 0).getTime()
        if (Number.isNaN(existingTime) || Number.isNaN(nextTime) || nextTime >= existingTime) {
          acc[existingIndex] = { ...acc[existingIndex], ...row, id: acc[existingIndex].id }
        }
      }
      else acc.push(row)
      return acc
    }, [...electricalRows])
    setElectricalRows(merged)
    saveElectricalRows(merged)
    setElectricalStatus(`${rows.length} row CSV diimport ke browser`)
  }

  useEffect(() => {
    loadRooms()
  }, [loadRooms])

  useEffect(() => {
    loadElectricalRowsFromDb()
  }, [loadElectricalRowsFromDb])

  useEffect(() => {
    const dbRoom = rooms.find((room) => room.roomName === settings.roomName || room.baseTopic === settings.baseTopic)
    const dbAesKey = String(dbRoom?.aesKey || '').replace(/[^a-fA-F0-9]/g, '').slice(0, 32).toUpperCase()
    if (!dbAesKey || dbAesKey === settings.aesKey) return

    const hydrated = normalizeSettings({ ...settings, aesKey: dbAesKey })
    setSettings(hydrated)
    saveSettings(hydrated)
  }, [rooms, settings])

  if (activePage === 'home') {
    return (
      <PublicHomePage
        onLogin={() => setActivePage('login')}
        onOpenDashboard={() => openAdminArea('admin')}
        onOpenElectrical={() => setActivePage('electrical')}
        overhandleTasks={overhandleTasks}
        scheduleImage={scheduleImage}
      />
    )
  }

  if (activePage === 'electrical') {
    return (
      <ElectricalPage
        publicMode
        rows={electricalRows}
        status={electricalStatus}
        onHome={() => setActivePage('home')}
        onLogin={() => setActivePage('login')}
        onReload={loadElectricalRowsFromDb}
        onImportRows={importElectricalRows}
        onSaveRow={upsertElectricalRow}
        onDeleteRow={deleteElectricalRow}
      />
    )
  }

  if (activePage === 'login') {
    return (
      <LoginPage
        mqtt={mqtt}
        onHome={() => setActivePage('home')}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  if (!authSession) {
    return (
      <LoginPage
        mqtt={mqtt}
        onHome={() => setActivePage('home')}
        onAuthenticated={handleAuthenticated}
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
              onClick={handleLogout}
              className="flex items-center gap-3 rounded-md px-4 py-3 text-left text-sm text-[#4d4635] transition hover:bg-white hover:text-[#191c1e]"
            >
              <span className="grid h-8 w-8 place-items-center rounded bg-[#e6e8ea] text-[#735c00]">↩</span>
              <span>Logout</span>
            </button>
          </div>
        </aside>

        <section className="min-w-0">
          {activePage === 'smart-home' && <TopBar settings={settings} mqtt={mqtt} />}

          <div className="mx-auto w-full max-w-[1440px] space-y-6 p-4 sm:p-6">
            {activePage === 'admin' && (
              <AdminDashboardPage
                settings={settings}
                mqtt={mqtt}
                rooms={rooms}
                roomDbStatus={roomDbStatus}
                onLoadRooms={loadRooms}
                onSelectRoom={selectRoom}
                onOpenSmartHome={() => setActivePage('smart-home')}
              />
            )}

            {activePage === 'schedule' && <SchedulePage scheduleImage={scheduleImage} onUpdateScheduleImage={updateScheduleImage} />}
            {activePage === 'overhandle' && (
              <OverhandlePage
                tasks={overhandleTasks}
                onSaveTask={upsertOverhandleTask}
                onDeleteTask={deleteOverhandleTask}
              />
            )}
            {activePage === 'ota' && <OtaUpdatePage settings={settings} mqtt={mqtt} authSession={authSession} />}
            {activePage === 'electrical' && (
              <ElectricalPage
                rows={electricalRows}
                status={electricalStatus}
                onHome={() => setActivePage('home')}
                onLogin={() => setActivePage('login')}
                onReload={loadElectricalRowsFromDb}
                onImportRows={importElectricalRows}
                onSaveRow={upsertElectricalRow}
                onDeleteRow={deleteElectricalRow}
              />
            )}

            {activePage === 'smart-home' && (
              <SmartHomeWorkspace
                settings={settings}
                mqtt={mqtt}
                rooms={rooms}
                roomDbStatus={roomDbStatus}
                lampIds={lampIds}
                groupIds={groupIds}
                publishLamp={publishLamp}
                publishGroup={publishGroup}
                workspacePage={workspacePage}
                onWorkspacePage={setWorkspacePage}
                onLoadRooms={loadRooms}
                onSelectRoom={selectRoom}
                onSaveCurrentRoom={saveCurrentRoom}
                onApply={applySettings}
                onSaveRoomSettings={saveRoomSettings}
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

function PublicHomePage({ onLogin, onOpenDashboard, onOpenElectrical, overhandleTasks, scheduleImage }) {
  return (
    <main className="theme-light min-h-screen bg-[#f8fafc] text-slate-900">
      <nav className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center justify-between px-5 sm:px-8">
          <button onClick={onOpenDashboard} className="flex items-center gap-3 text-left">
            <LogoSlot compact />
            <span>
              <span className="block text-lg font-bold text-slate-950">Engineering TUS</span>
              <span className="technical-label block text-[10px] text-slate-500">Management Portal</span>
            </span>
          </button>
          <div className="hidden items-center gap-6 text-sm font-semibold text-slate-500 md:flex">
            <a href="#product" className="hover:text-slate-950">Product</a>
            <a href="#solutions" className="hover:text-slate-950">Operations</a>
            <a href="#schedule" className="hover:text-slate-950">Schedule</a>
            <button type="button" onClick={onOpenElectrical} className="hover:text-slate-950">Electrical</button>
            <a href="#team" className="hover:text-slate-950">Team</a>
          </div>
          <ActionButton onClick={onLogin}>Admin Login</ActionButton>
        </div>
      </nav>

      <section id="product" className="mx-auto grid w-full max-w-[1280px] gap-8 px-5 py-12 sm:px-8 lg:grid-cols-[0.95fr_1.05fr] lg:items-center lg:py-16">
        <div className="space-y-7">
          <p className="technical-label text-xs text-[#735c00]">Technical Utility Systems</p>
          <h1 className="max-w-3xl text-4xl font-bold leading-tight text-slate-950 sm:text-5xl">
            Smart room engineering portal untuk operasional hotel yang rapi dan terukur.
          </h1>
          <p className="max-w-xl text-lg leading-8 text-slate-600">
            Portal engineering untuk mengelola smart room hotel, mulai dari provisioning room, AES key, MQTT topic per kamar, sampai mapping lampu dan node fisik.
          </p>
          <div className="flex flex-wrap gap-3">
            <ActionButton onClick={onLogin}>Masuk Admin</ActionButton>
            <ActionButton variant="ghost" onClick={onOpenDashboard}>Buka Dashboard</ActionButton>
            <ActionButton variant="ghost" onClick={onOpenElectrical}>Electrical Data</ActionButton>
          </div>
          <div className="grid max-w-xl grid-cols-3 divide-x divide-slate-200 rounded-lg border border-slate-200 bg-white">
            {[
              ['200+', 'Room Ready'],
              ['AES', 'Unique Key'],
              ['MQTT', 'Per Room'],
            ].map(([value, label]) => (
              <div key={label} className="p-4">
                <p className="text-2xl font-semibold text-slate-950">{value}</p>
                <p className="technical-label mt-1 text-[10px] text-slate-500">{label}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-2">
          <img
            src="https://images.unsplash.com/photo-1581092921461-eab62e97a780?auto=format&fit=crop&w=1400&q=80"
            alt="Engineering team reviewing smart building controls"
            className="h-[420px] w-full rounded-md object-cover"
          />
        </div>
      </section>

      <section id="solutions" className="border-y border-slate-200 bg-white py-12">
        <div className="mx-auto w-full max-w-[1280px] px-5 sm:px-8">
          <div className="grid gap-6 lg:grid-cols-[0.7fr_1.3fr] lg:items-end">
            <div>
              <p className="technical-label text-xs text-[#735c00]">Operations</p>
              <h2 className="mt-2 text-3xl font-semibold text-slate-950">Satu alur kerja untuk commissioning, kontrol, dan handover.</h2>
            </div>
            <p className="text-sm leading-6 text-slate-500">
              Dashboard dibuat padat untuk teknisi lapangan: room aktif terlihat cepat, data setting tersimpan, dan pekerjaan shift berikutnya tetap terbaca dari landing page.
            </p>
          </div>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {[
              ['Room Provisioning', 'AES unik, topic MQTT per kamar, dan database room tersimpan di Supabase.'],
              ['Smart Home Control', 'Kontrol lampu virtual, grup, pairing saklar kinetik, serta mapping node fisik.'],
              ['Gateway Sync', 'Monitoring state gateway, RF event, dan log MQTT dalam satu area kerja.'],
            ].map(([title, body]) => (
              <article key={title} className="rounded-lg border border-slate-200 bg-slate-50 p-5">
                <p className="technical-label mb-3 text-[10px] text-[#735c00]">Module</p>
                <h3 className="text-xl font-semibold text-slate-950">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-slate-500">{body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="schedule" className="mx-auto w-full max-w-[1280px] px-5 py-12 sm:px-8">
        <div className="grid overflow-hidden rounded-lg border border-slate-200 bg-white lg:grid-cols-[0.75fr_1.25fr]">
          <div className="border-b border-slate-200 bg-slate-50 p-6 lg:border-b-0 lg:border-r">
            <p className="technical-label text-xs text-[#735c00]">Schedule</p>
            <h2 className="mt-3 text-3xl font-semibold text-slate-950">Release & Maintenance Window</h2>
            <p className="mt-3 text-sm leading-6 text-slate-500">Gunakan halaman admin untuk memisahkan pekerjaan harian, overhandle, dan setting smart home tiap room.</p>
          </div>
          <div className="bg-white p-3">
            {scheduleImage ? (
              <img src={scheduleImage} alt="Engineering schedule" className="h-auto w-full rounded object-contain" />
            ) : (
              <div className="grid h-[280px] place-items-center rounded border border-dashed border-slate-300 bg-slate-50 text-sm font-semibold text-slate-500">
                Belum ada gambar schedule.
              </div>
            )}
          </div>
        </div>
      </section>

      <OverhandleSection tasks={overhandleTasks} />
      <TeamHierarchySection />
      <FooterBar />
    </main>
  )
}

function LoginPage({ mqtt, onHome, onAuthenticated }) {
  const [mode, setMode] = useState('signin')
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [remember, setRemember] = useState(true)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }))

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setStatus(mode === 'signup' ? 'Membuat akun admin...' : 'Memverifikasi akun...')
    try {
      const data = mode === 'signup'
        ? await supabaseAuthRequest('signup', {
          method: 'POST',
          body: JSON.stringify({
            email: form.email,
            password: form.password,
            data: { full_name: form.name || form.email },
          }),
        })
        : await supabaseAuthRequest('token?grant_type=password', {
          method: 'POST',
          body: JSON.stringify({ email: form.email, password: form.password }),
        })

      const session = normalizeAuthSession(data)
      if (session) {
        if (!remember) session.expiresAt = Date.now() + 60 * 60 * 1000
        onAuthenticated(session)
        return
      }
      setStatus('Akun berhasil dibuat. Jika email confirmation aktif di Supabase, silakan konfirmasi email lalu Sign In.')
    } catch (error) {
      setStatus(`Auth gagal: ${error.message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="theme-light grid min-h-screen place-items-center bg-slate-50 p-5 text-slate-900">
      <section className="w-full max-w-[440px]">
        <div className="mb-8 text-center">
          <button onClick={onHome} className="mx-auto grid h-16 w-16 place-items-center rounded-lg border border-slate-200 bg-white text-2xl text-[#735c00]">⚒</button>
          <h1 className="mt-5 text-3xl font-semibold text-slate-950">Engineering TUS</h1>
          <p className="mt-2 text-slate-500">Secure Admin Portal</p>
        </div>

        <form className="rounded-lg border border-slate-200 bg-white p-6" onSubmit={submit}>
          <div className="mb-5 grid grid-cols-2 gap-2 rounded border border-slate-200 bg-slate-50 p-1">
            {[
              ['signin', 'Sign In'],
              ['signup', 'Buat Akun'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setMode(value)
                  setStatus('')
                }}
                className={`rounded px-3 py-2 text-sm font-semibold ${mode === value ? 'bg-white text-[#735c00] shadow-sm' : 'text-slate-500'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === 'signup' && (
            <Field label="Admin name">
              <input className="input" value={form.name} onChange={(event) => update('name', event.target.value)} placeholder="Nama admin" autoComplete="name" />
            </Field>
          )}

          <div className={mode === 'signup' ? 'mt-4' : ''}>
            <Field label="Email">
              <input className="input" type="email" value={form.email} onChange={(event) => update('email', event.target.value)} placeholder="admin@company.com" autoComplete="email" required />
            </Field>
          </div>

          <div className="mt-4">
            <Field label="Password">
              <input className="input" type="password" value={form.password} onChange={(event) => update('password', event.target.value)} placeholder="Minimal 6 karakter" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required minLength={6} />
            </Field>
          </div>

          <div className="mt-4 flex items-center justify-between gap-3 text-sm">
            <label className="flex items-center gap-2 text-slate-500">
              <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
              Remember me
            </label>
            <button type="button" onClick={onHome} className="font-semibold text-[#735c00]">Landing page</button>
          </div>

          {status && (
            <p className={`mt-4 rounded border px-3 py-2 text-sm ${status.startsWith('Auth gagal') ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
              {status}
            </p>
          )}

          <button type="submit" disabled={busy} className="mt-5 w-full rounded bg-[#735c00] px-4 py-2 font-semibold text-[#ffffff] transition hover:bg-[#5f4b00] disabled:cursor-not-allowed disabled:opacity-60">
            {busy ? 'Processing...' : mode === 'signup' ? 'Buat Akun Admin' : 'Sign In'}
          </button>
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

function TeamHierarchySection() {
  return (
    <section id="team" className="border-t border-slate-200 bg-slate-50 py-12">
      <div className="mx-auto w-full max-w-[1280px] px-5 sm:px-8">
        <div className="mb-8 grid gap-4 lg:grid-cols-[0.8fr_1.2fr] lg:items-end">
          <div>
            <p className="technical-label text-xs text-[#735c00]">Team Hierarchy</p>
            <h2 className="mt-2 text-3xl font-semibold text-slate-950">Hirarki tim untuk operasional engineering.</h2>
          </div>
          <p className="text-sm leading-6 text-slate-500">
            Struktur ini membantu admin, supervisor, dan teknisi memahami jalur tanggung jawab ketika membuat task overhandle, upload schedule, dan melakukan commissioning smart room.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {teamHierarchy.map((member, index) => (
            <article key={member.role} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <img src={member.photo} alt={member.role} className="h-40 w-full object-cover" />
              <div className="p-5">
              <div className="flex items-center justify-between gap-3">
                <span className="technical-label text-[10px] text-slate-500">Level {index + 1}</span>
                <span className="grid h-8 w-8 place-items-center rounded bg-[#fff8df] text-sm font-bold text-[#735c00]">{index + 1}</span>
              </div>
              <h3 className="mt-4 text-lg font-semibold text-slate-950">{member.role}</h3>
              <p className="mt-1 text-sm font-semibold text-[#735c00]">{member.name}</p>
              <p className="mt-3 text-sm leading-6 text-slate-500">{member.scope}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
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

function getActiveRoomCards(mqtt, rooms) {
  const activeRoomCards = Object.values(mqtt.activeRooms || {})
    .sort((a, b) => String(b.lastSeen || '').localeCompare(String(a.lastSeen || '')))
  return activeRoomCards.map((room) => {
    const savedRoom = rooms.find((item) => item.baseTopic === room.baseTopic || item.roomName === room.roomName)
    return { ...savedRoom, ...room }
  })
}

function AdminDashboardPage({ settings, mqtt, rooms, roomDbStatus, onLoadRooms, onSelectRoom, onOpenSmartHome }) {
  const roomCards = getActiveRoomCards(mqtt, rooms)
  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-3xl font-semibold text-slate-950">Admin Dashboard</h2>
          <p className="mt-1 text-sm text-slate-500">Ringkasan room yang sedang aktif. Modul lain dikelola dari halaman masing-masing.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <span className="inline-flex items-center gap-2 rounded border border-slate-200 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-[0.12em] text-slate-700">
            <span className={`h-2 w-2 rounded-full ${mqtt.status === 'connected' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            {mqtt.status === 'connected' ? 'System Online' : mqtt.status}
          </span>
          <ActionButton onClick={onLoadRooms}>Sync Devices</ActionButton>
        </div>
      </header>

      <ActiveRoomsSection
        settings={settings}
        mqtt={mqtt}
        rooms={rooms}
        roomCards={roomCards}
        roomDbStatus={roomDbStatus}
        onSelectRoom={onSelectRoom}
        action={<ActionButton variant="ghost" onClick={onOpenSmartHome}>Open Smart Home</ActionButton>}
      />
    </div>
  )
}

function ActiveRoomsSection({ settings, mqtt, rooms, roomCards, roomDbStatus, onSelectRoom, action }) {
  return (
    <section>
      <div className="mb-4 flex items-end justify-between border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-2xl font-semibold text-slate-950">Active Rooms</h3>
          <p className="mt-1 text-sm text-slate-500">{roomDbStatus || `${rooms.length} room dari database`}</p>
        </div>
        {action}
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

function StatusChip({ status }) {
  const map = {
    pending: 'bg-amber-50 text-amber-700',
    progress: 'bg-[#fff8df] text-[#735c00]',
    done: 'bg-emerald-50 text-emerald-700',
  }
  const label = {
    pending: 'Pending',
    progress: 'Progress',
    done: 'Done',
  }[status] || status

  return <span className={`rounded px-2 py-1 text-[11px] font-semibold uppercase ${map[status] || 'bg-slate-100 text-slate-600'}`}>{label}</span>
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

async function copyText(value) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    return false
  }
  return false
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })
}

function parseCsvText(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (char === '"' && quoted && next === '"') {
      cell += '"'
      index += 1
    } else if (char === '"') {
      quoted = !quoted
    } else if (char === ',' && !quoted) {
      row.push(cell.trim())
      cell = ''
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && next === '\n') index += 1
      row.push(cell.trim())
      if (row.some(Boolean)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }

  row.push(cell.trim())
  if (row.some(Boolean)) rows.push(row)
  if (rows.length === 0) return []

  const normalizedHeader = rows[0].map((header) => header.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''))
  const headerLooksValid = normalizedHeader.some((header) => ['room', 'room_name', 'kamar', 'nama_kamar', 'nomor_meter', 'meter_number', 'sisa_kwh'].includes(header))
  const headers = headerLooksValid ? normalizedHeader : ['room_name', 'meter_number', 'ats_panel', 'kwh_panel', 'remaining_kwh', 'notes']
  const dataRows = headerLooksValid ? rows.slice(1) : rows

  return dataRows
    .map((values) => {
      const record = {}
      headers.forEach((header, index) => {
        record[header] = values[index] || ''
      })
      return normalizeElectricalRow(record)
    })
    .filter((row) => row.roomName)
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

function SmartHomeWorkspace({
  settings,
  mqtt,
  rooms,
  roomDbStatus,
  lampIds,
  groupIds,
  publishLamp,
  publishGroup,
  workspacePage,
  onWorkspacePage,
  onLoadRooms,
  onSelectRoom,
  onSaveCurrentRoom,
  onApply,
  onSaveRoomSettings,
  onPublishRoomName,
  onProvisionRoomFromDefault,
}) {
  return (
    <div className="space-y-4">
      <header className="flex flex-col gap-3 border-b border-[#d0c5af] pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-2xl font-semibold text-[#191c1e]">Room Smart Home Control</h2>
          <p className="mt-1 text-sm text-[#4d4635]">Live control, mapping, dan room settings dalam satu workspace teknisi.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {workspacePage === 'dashboard' && <ActionButton onClick={() => onWorkspacePage('control')}>Masuk Kontrol Smart Home</ActionButton>}
          <ActionButton variant="ghost" onClick={() => onProvisionRoomFromDefault(settings)}>Setup Room dari TUS</ActionButton>
        </div>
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

      {workspacePage === 'dashboard' && (
        <SmartHomeDashboard
          settings={settings}
          mqtt={mqtt}
          rooms={rooms}
          roomDbStatus={roomDbStatus}
          onLoadRooms={onLoadRooms}
          onSelectRoom={onSelectRoom}
          onSaveCurrentRoom={onSaveCurrentRoom}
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
          onSaveRoomSettings={onSaveRoomSettings}
          onPublishRoomName={onPublishRoomName}
          onProvisionRoomFromDefault={onProvisionRoomFromDefault}
          mqtt={mqtt}
        />
      )}
    </div>
  )
}

function SmartHomeDashboard({ settings, mqtt, rooms, roomDbStatus, onLoadRooms, onSelectRoom, onSaveCurrentRoom, onOpenControl }) {
  const roomCards = getActiveRoomCards(mqtt, rooms)
  const activeLamps = Object.values(mqtt.lampStates).filter((lamp) => lamp.on).length
  const knownLamps = roomCards.reduce((total, room) => total + (room.knownLamps || 0), 0)
  const alertCount = mqtt.lastError ? 1 : 0

  return (
    <div className="space-y-5">
      <section className="grid gap-4 lg:grid-cols-4">
        <Metric label="Network Status" value={mqtt.status === 'connected' ? '99.8%' : 'Standby'} />
        <Metric label="Active Lamps" value={`${activeLamps}/${knownLamps || 0}`} />
        <Metric label="Active Rooms" value={roomCards.length} />
        <Metric label="Critical Alerts" value={alertCount} accent={alertCount > 0} />
      </section>

      <ActiveRoomsSection
        settings={settings}
        mqtt={mqtt}
        rooms={rooms}
        roomCards={roomCards}
        roomDbStatus={roomDbStatus}
        onSelectRoom={onSelectRoom}
        action={<ActionButton onClick={onOpenControl}>Masuk Kontrol</ActionButton>}
      />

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

function SchedulePage({ scheduleImage, onUpdateScheduleImage }) {
  const handleUpload = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    const dataUrl = await readFileAsDataUrl(file)
    onUpdateScheduleImage(dataUrl)
    event.target.value = ''
  }

  return (
    <div className="space-y-5">
      <SectionHeader eyebrow="Schedule" title="Upload Gambar Schedule" description="Halaman ini hanya menyimpan gambar schedule dan menampilkannya di landing page." />
      <section className="glass-card grid gap-4 p-4 lg:grid-cols-[0.7fr_1.3fr]">
        <div className="space-y-3">
          <Field label="Upload image">
            <input className="input" type="file" accept="image/*" onChange={handleUpload} />
          </Field>
          <ActionButton variant="ghost" onClick={() => onUpdateScheduleImage('')}>Hapus Gambar</ActionButton>
          <p className="text-sm leading-6 text-[#4d4635]">
            Gambar disimpan di browser dashboard melalui localStorage, lalu ditampilkan di section Schedule pada landing page.
          </p>
        </div>
        <div className="rounded border border-[#d0c5af] bg-white p-2">
          {scheduleImage ? (
            <img src={scheduleImage} alt="Uploaded schedule" className="max-h-[520px] w-full rounded object-contain" />
          ) : (
            <div className="grid min-h-[320px] place-items-center rounded border border-dashed border-[#d0c5af] bg-[#f2f4f6] text-sm font-semibold text-[#4d4635]">
              Belum ada gambar schedule.
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function OtaUpdatePage({ settings, mqtt, authSession }) {
  const [draft, setDraft] = useState({
    target: 'all',
    version: '1.0.0',
    module: 'all',
    gatewayUrl: '',
    lcdUrl: '',
    dimmerUrl: '',
    relayUrl: '',
    gatewaySha: '',
    lcdSha: '',
    dimmerSha: '',
    relaySha: '',
    notes: '',
  })
  const [status, setStatus] = useState('')
  const [uploadStatus, setUploadStatus] = useState('')
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }))

  const uploadFirmware = async (module, urlKey, shaKey, file) => {
    if (!file) return
    setUploadStatus(`Uploading ${module} firmware ke Supabase Storage...`)
    try {
      const uploaded = await uploadFirmwareToSupabase({
        file,
        module,
        roomName: settings.roomName,
        version: draft.version,
        accessToken: authSession?.accessToken,
      })
      setDraft((current) => ({
        ...current,
        [urlKey]: uploaded.url,
        [shaKey]: uploaded.sha256,
      }))
      setUploadStatus(`${module} uploaded: ${uploaded.path}`)
    } catch (error) {
      setUploadStatus(`Upload ${module} gagal: ${error.message}`)
    }
  }

  const publishOta = () => {
    const firmware = {
      gateway: { url: draft.gatewayUrl, sha256: draft.gatewaySha },
      lcd: { url: draft.lcdUrl, sha256: draft.lcdSha },
      dimmer: { url: draft.dimmerUrl, sha256: draft.dimmerSha },
      relay: { url: draft.relayUrl, sha256: draft.relaySha },
    }
    const payload = {
      cmd: 'ota_start',
      target: draft.target || 'all',
      module: draft.module,
      version: draft.version,
      room: settings.roomName,
      firmware,
      notes: draft.notes,
      requested_at: new Date().toISOString(),
    }
    mqtt.publish(topics.gatewayOtaStart(settings.baseTopic), payload)
    setStatus(`OTA command dikirim ke ${topics.gatewayOtaStart(settings.baseTopic)}`)
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        eyebrow="OTA"
        title="Firmware Update Manager"
        description="Dashboard mengirim manifest OTA ke gateway. Gateway kemudian menjadi coordinator untuk LCD, dimmer, relay, dan reboot dirinya paling akhir."
      />

      <section className="glass-card grid gap-4 p-4 xl:grid-cols-[0.8fr_1.2fr]">
        <div className="space-y-4">
          <Field label="Target node">
            <input className="input" value={draft.target} onChange={(event) => update('target', event.target.value)} placeholder="all / gateway / lcd:1 / dimmer:2 / relay:1" />
          </Field>
          <Field label="Module">
            <select className="input" value={draft.module} onChange={(event) => update('module', event.target.value)}>
              <option value="all">All modules</option>
              <option value="gateway">Gateway only</option>
              <option value="lcd">LCD only</option>
              <option value="dimmer">Dimmer only</option>
              <option value="relay">Relay only</option>
            </select>
          </Field>
          <Field label="Version">
            <input className="input" value={draft.version} onChange={(event) => update('version', event.target.value)} placeholder="1.0.1" />
          </Field>
          <Field label="Release notes">
            <textarea className="input min-h-24 resize-y" value={draft.notes} onChange={(event) => update('notes', event.target.value)} placeholder="Ringkasan perubahan firmware" />
          </Field>
          <InfoCard title="Supabase Bucket" value={SUPABASE_FIRMWARE_BUCKET} description="Bucket harus public agar ESP32 bisa download URL tanpa header Authorization." />
          <ActionButton onClick={publishOta}>Publish OTA Manifest</ActionButton>
          {status && <p className="text-sm font-semibold text-[#735c00]">{status}</p>}
          {uploadStatus && <p className="text-sm font-semibold text-[#735c00]">{uploadStatus}</p>}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {[
            ['gateway', 'Gateway URL', 'gatewayUrl', 'gatewaySha'],
            ['lcd', 'LCD URL', 'lcdUrl', 'lcdSha'],
            ['dimmer', 'Dimmer URL', 'dimmerUrl', 'dimmerSha'],
            ['relay', 'Relay URL', 'relayUrl', 'relaySha'],
          ].map(([module, label, urlKey, shaKey]) => (
            <article key={module} className="rounded-lg border border-slate-200 bg-white p-4">
              <h3 className="technical-label text-xs text-[#735c00]">{module}</h3>
              <div className="mt-3 grid gap-3">
                <Field label="Upload .bin ke Supabase">
                  <input
                    className="input"
                    type="file"
                    accept=".bin,application/octet-stream"
                    onChange={(event) => {
                      uploadFirmware(module, urlKey, shaKey, event.target.files?.[0])
                      event.target.value = ''
                    }}
                  />
                </Field>
                <Field label={label}>
                  <input className="input" value={draft[urlKey]} onChange={(event) => update(urlKey, event.target.value)} placeholder={`https://.../${module}.bin`} />
                </Field>
                <Field label="SHA256">
                  <input className="input font-mono" value={draft[shaKey]} onChange={(event) => update(shaKey, event.target.value)} placeholder="optional tetapi disarankan" />
                </Field>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  )
}

function ElectricalPage({ publicMode = false, rows, status, onHome, onLogin, onReload, onImportRows, onSaveRow, onDeleteRow }) {
  const [draft, setDraft] = useState({ id: '', roomName: '', meterNumber: '', atsPanel: '', kwhPanel: '', remainingKwh: '', notes: '' })
  const [query, setQuery] = useState('')
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }))
  const filteredRows = rows.filter((row) => {
    const haystack = `${row.roomName} ${row.meterNumber} ${row.atsPanel} ${row.kwhPanel}`.toLowerCase()
    return haystack.includes(query.toLowerCase())
  })

  const submit = (event) => {
    event.preventDefault()
    onSaveRow(draft)
    setDraft({ id: '', roomName: '', meterNumber: '', atsPanel: '', kwhPanel: '', remainingKwh: '', notes: '' })
  }

  const importCsv = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    const text = await readFileAsText(file)
    onImportRows(parseCsvText(text))
    event.target.value = ''
  }

  return (
    <main className={`theme-light min-h-screen bg-[#f8fafc] text-slate-900 ${publicMode ? '' : 'space-y-5'}`}>
      {publicMode && (
        <nav className="sticky top-0 z-40 border-b border-slate-200 bg-white/95">
          <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center justify-between px-5 sm:px-8">
            <button type="button" onClick={onHome} className="text-left text-lg font-bold text-slate-950">Engineering TUS</button>
            <div className="flex gap-2">
              <ActionButton variant="ghost" onClick={onHome}>Landing</ActionButton>
              <ActionButton onClick={onLogin}>Admin</ActionButton>
            </div>
          </div>
        </nav>
      )}

      <div className={publicMode ? 'mx-auto w-full max-w-[1280px] space-y-5 px-5 py-8 sm:px-8' : 'space-y-5'}>
        <SectionHeader
          eyebrow="Electrical"
          title="Room Meter & Panel Database"
          description="Data room, nomor meter, posisi panel ATS, posisi panel KWH, dan sisa KWH. Bisa diisi manual atau import CSV."
        />

        <section className="glass-card grid gap-4 p-4 xl:grid-cols-[0.75fr_1.25fr]">
          <form className="space-y-3" onSubmit={submit}>
            <Field label="Room">
              <input className="input" value={draft.roomName} onChange={(event) => update('roomName', event.target.value)} placeholder="Room 101" required />
            </Field>
            <Field label="Nomor meter">
              <input className="input" value={draft.meterNumber} onChange={(event) => update('meterNumber', event.target.value)} placeholder="Nomor meter PLN/KWH" />
            </Field>
            <Field label="Posisi panel ATS">
              <input className="input" value={draft.atsPanel} onChange={(event) => update('atsPanel', event.target.value)} placeholder="Contoh: Panel ATS Lantai 1 / Shaft A" />
            </Field>
            <Field label="Posisi panel KWH">
              <input className="input" value={draft.kwhPanel} onChange={(event) => update('kwhPanel', event.target.value)} placeholder="Contoh: KWH Panel Koridor Utara" />
            </Field>
            <Field label="Sisa KWH">
              <input className="input" value={draft.remainingKwh} onChange={(event) => update('remainingKwh', event.target.value)} placeholder="Contoh: 125.5" />
            </Field>
            <Field label="Catatan">
              <textarea className="input min-h-20 resize-y" value={draft.notes} onChange={(event) => update('notes', event.target.value)} placeholder="Catatan teknisi" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="rounded bg-[#735c00] px-4 py-2 text-sm font-semibold text-white">{draft.id ? 'Update Data' : 'Tambah Data'}</button>
              {draft.id && <ActionButton variant="ghost" onClick={() => setDraft({ id: '', roomName: '', meterNumber: '', atsPanel: '', kwhPanel: '', remainingKwh: '', notes: '' })}>Batal Edit</ActionButton>}
            </div>
          </form>

          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-[1fr_auto_auto]">
              <input className="input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari room, meter, panel..." />
              <label className="rounded border border-[#d0c5af] bg-white px-4 py-2 text-sm font-semibold text-[#191c1e]">
                Import CSV
                <input className="hidden" type="file" accept=".csv,text/csv" onChange={importCsv} />
              </label>
              <ActionButton variant="ghost" onClick={onReload}>Reload DB</ActionButton>
            </div>
            {status && <p className="text-sm font-semibold text-[#735c00]">{status}</p>}
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="overflow-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Room</th>
                      <th className="px-4 py-3">Meter</th>
                      <th className="px-4 py-3">Panel ATS</th>
                      <th className="px-4 py-3">Panel KWH</th>
                      <th className="px-4 py-3">Sisa KWH</th>
                      <th className="px-4 py-3">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRows.map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-3 font-semibold text-slate-950">{row.roomName}</td>
                        <td className="px-4 py-3">{row.meterNumber || '-'}</td>
                        <td className="px-4 py-3">{row.atsPanel || '-'}</td>
                        <td className="px-4 py-3">{row.kwhPanel || '-'}</td>
                        <td className="px-4 py-3 font-semibold text-[#735c00]">{row.remainingKwh || '-'}</td>
                        <td className="px-4 py-3">
                          <div className="flex gap-2">
                            <ActionButton variant="ghost" onClick={() => setDraft(row)}>Edit</ActionButton>
                            <ActionButton variant="danger" onClick={() => onDeleteRow(row.id)}>Delete</ActionButton>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredRows.length === 0 && (
                      <tr>
                        <td colSpan="6" className="px-4 py-8 text-center text-slate-500">Belum ada data electrical.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}

function OverhandlePage({ tasks, onSaveTask, onDeleteTask }) {
  return (
    <div className="space-y-5">
      <SectionHeader eyebrow="Overhandle" title="Engineering Handover Board" description="Daftar kerja teknisi saat pergantian shift atau batch instalasi kamar." />
      <OverhandleCrud tasks={tasks} onSaveTask={onSaveTask} onDeleteTask={onDeleteTask} />
      <OverhandleSection framed tasks={tasks} />
    </div>
  )
}

function OverhandleCrud({ tasks, onSaveTask, onDeleteTask }) {
  const [draft, setDraft] = useState({ id: '', title: '', description: '', status: 'pending' })
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }))
  const submit = (event) => {
    event.preventDefault()
    onSaveTask(draft)
    setDraft({ id: '', title: '', description: '', status: 'pending' })
  }

  return (
    <section className="glass-card grid gap-4 p-4 lg:grid-cols-[0.75fr_1.25fr]">
      <form className="space-y-3" onSubmit={submit}>
        <Field label="Task title">
          <input className="input" value={draft.title} onChange={(event) => update('title', event.target.value)} placeholder="Contoh: Audit mapping Room 101" />
        </Field>
        <Field label="Description">
          <textarea className="input min-h-28 resize-y" value={draft.description} onChange={(event) => update('description', event.target.value)} placeholder="Catatan pekerjaan untuk tim berikutnya" />
        </Field>
        <Field label="Status">
          <div className="grid grid-cols-3 gap-2">
            {[
              ['pending', 'Pending'],
              ['progress', 'Progress'],
              ['done', 'Done'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => update('status', value)}
                className={`rounded border px-3 py-2 text-sm font-semibold ${draft.status === value ? 'border-[#735c00] bg-[#735c00] text-[#ffffff]' : 'border-[#d0c5af] bg-white text-[#4d4635]'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </Field>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="rounded bg-[#735c00] px-4 py-2 text-sm font-semibold text-[#ffffff] transition hover:bg-[#5f4b00]">
            {draft.id ? 'Update Task' : 'Tambah Task'}
          </button>
          {draft.id && <ActionButton variant="ghost" onClick={() => setDraft({ id: '', title: '', description: '', status: 'pending' })}>Batal Edit</ActionButton>}
        </div>
      </form>

      <div className="max-h-[420px] overflow-auto rounded border border-[#d0c5af] bg-white">
        {tasks.length === 0 ? (
          <p className="p-4 text-sm text-[#4d4635]">Belum ada task overhandle.</p>
        ) : (
          tasks.map((task) => (
            <div key={task.id} className="grid gap-2 border-b border-[#eceef0] p-3 last:border-0">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[#191c1e]">{task.title}</p>
                  <p className="mt-1 text-sm text-[#4d4635]">{task.description || '-'}</p>
                </div>
                <StatusChip status={task.status} />
              </div>
              <div className="flex flex-wrap gap-2">
                <ActionButton variant="ghost" onClick={() => setDraft(task)}>Edit</ActionButton>
                <ActionButton variant="danger" onClick={() => onDeleteTask(task.id)}>Delete</ActionButton>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  )
}

function OverhandleSection({ framed = false, tasks = [] }) {
  const columns = [
    ['Pending Handover', tasks.filter((task) => task.status === 'pending')],
    ['In Progress', tasks.filter((task) => task.status === 'progress')],
    ['Completed', tasks.filter((task) => task.status === 'done')],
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
              {tasks.length === 0 && <p className="rounded border border-dashed border-slate-200 bg-white p-4 text-sm text-slate-500">Kosong</p>}
              {tasks.map((task) => (
                <article key={task.id} className="rounded border border-slate-200 bg-white p-4">
                  <h4 className="font-semibold text-slate-950">{task.title}</h4>
                  <p className="mt-2 text-sm leading-6 text-slate-500">{task.description || '-'}</p>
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

function ControlPanel({ settings, mqtt, lampIds, groupIds, publishLamp, publishGroup }) {
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
      <SingleLampControl settings={settings} mqtt={mqtt} lampIds={lampIds} publishLamp={publishLamp} />
      <SingleGroupControl settings={settings} mqtt={mqtt} groupIds={groupIds} publishGroup={publishGroup} />
      <div className="xl:col-span-2">
        <GatewayPairingCard settings={settings} mqtt={mqtt} compact />
      </div>
      <div className="xl:col-span-2">
      <NodeControl settings={settings} mqtt={mqtt} />
      </div>
    </div>
  )
}

function SingleLampControl({ settings, mqtt, lampIds, publishLamp }) {
  const [lampId, setLampId] = useState(lampIds[0] || 0)
  const selectedLampId = clampInteger(lampId, 0, settings.lampCount - 1)
  const state = mqtt.lampStates[selectedLampId]
  const [value, setValue] = useSyncedLevel(state?.value ?? 0)
  const isOn = state?.on ?? value > 0

  useEffect(() => {
    setLampId((current) => clampInteger(current, 0, lampIds.at(-1) ?? 0))
  }, [lampIds])

  const send = (nextValue) => {
    const level = clampLevel(nextValue)
    setValue(level)
    publishLamp(selectedLampId, level)
  }

  return (
    <article className="glass-card p-4">
      <div className="flex flex-col gap-3 border-b border-[#d0c5af] pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="technical-label text-xs text-[#735c00]">Virtual Lamp</p>
          <h3 className="mt-1 text-xl font-semibold text-[#191c1e]">Kontrol Lampu</h3>
          <p className="mt-1 text-xs text-[#4d4635]">Satu panel untuk semua lampu virtual.</p>
        </div>
        <span className={`w-fit rounded-full px-2 py-1 text-[11px] font-semibold ${isOn ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
          {isOn ? 'ON' : 'OFF'}
        </span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-[minmax(220px,0.8fr)_1fr]">
        <StepperSelect
          label="Pilih Lampu"
          value={selectedLampId}
          min={0}
          max={lampIds.at(-1) ?? 0}
          onChange={setLampId}
          options={lampIds.map((id) => ({ value: id, label: getLampName(settings, id) }))}
        />

        <div className="rounded border border-[#d0c5af] bg-[#f2f4f6] p-3">
          <p className="text-xs text-[#4d4635]">Lamp ID {selectedLampId}</p>
          <h4 className="mt-1 text-lg font-semibold text-[#191c1e]">{getLampName(settings, selectedLampId)}</h4>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-[#4d4635]">
            <span>State: <b className="text-[#191c1e]">{isOn ? 'ON' : 'OFF'}</b></span>
            <span>Value: <b className="text-[#191c1e]">{value}/255</b></span>
          </div>
        </div>
      </div>

      <LevelBar value={state?.value ?? value} />

      <div className="mt-3">
        <div className="mb-2 flex justify-between text-xs text-[#4d4635]">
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
        <MiniButton onClick={() => send(0)}>OFF</MiniButton>
        <MiniButton onClick={() => send(128)}>50%</MiniButton>
        <MiniButton onClick={() => send(255)}>ON</MiniButton>
        <MiniButton intent="primary" onClick={() => send(value)}>Kirim</MiniButton>
      </div>
    </article>
  )
}

function SingleGroupControl({ settings, mqtt, groupIds, publishGroup }) {
  const [groupId, setGroupId] = useState(groupIds[0] || 0)
  const selectedGroupId = clampInteger(groupId, 0, settings.groupCount - 1)
  const state = mqtt.groupStates[selectedGroupId]
  const [value, setValue] = useSyncedLevel(state?.value ?? 0)
  const isOn = state?.on ?? value > 0

  useEffect(() => {
    setGroupId((current) => clampInteger(current, 0, groupIds.at(-1) ?? 0))
  }, [groupIds])

  const send = (nextValue) => {
    const level = clampLevel(nextValue)
    setValue(level)
    publishGroup(selectedGroupId, level)
  }

  return (
    <article className="glass-card p-4">
      <div className="flex flex-col gap-3 border-b border-[#d0c5af] pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="technical-label text-xs text-[#735c00]">Group</p>
          <h3 className="mt-1 text-xl font-semibold text-[#191c1e]">Kontrol Grup</h3>
          <p className="mt-1 text-xs text-[#4d4635]">Satu command untuk grup lampu pilihan.</p>
        </div>
        <span className={`w-fit rounded-full px-2 py-1 text-[11px] font-semibold ${isOn ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
          {isOn ? 'ON' : 'OFF'}
        </span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-[minmax(220px,0.8fr)_1fr]">
        <StepperSelect
          label="Pilih Group"
          value={selectedGroupId}
          min={0}
          max={groupIds.at(-1) ?? 0}
          onChange={setGroupId}
          options={groupIds.map((id) => ({ value: id, label: getGroupName(settings, id) }))}
        />

        <div className="rounded border border-[#d0c5af] bg-[#f2f4f6] p-3">
          <p className="text-xs text-[#4d4635]">Group ID {selectedGroupId}</p>
          <h4 className="mt-1 text-lg font-semibold text-[#191c1e]">{getGroupName(settings, selectedGroupId)}</h4>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-[#4d4635]">
            <span>State: <b className="text-[#191c1e]">{isOn ? 'ON' : 'OFF'}</b></span>
            <span>Value: <b className="text-[#191c1e]">{value}/255</b></span>
          </div>
        </div>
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
        <MiniButton onClick={() => send(0)}>OFF</MiniButton>
        <MiniButton onClick={() => send(255)}>ON</MiniButton>
        <MiniButton intent="primary" onClick={() => send(value)}>Set</MiniButton>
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

      <div className="glass-card mt-3 grid gap-3 p-4 lg:grid-cols-[1fr_1.2fr]">
        <div className="grid gap-3 sm:grid-cols-2">
          <OptionStepper label="Role" value={form.role} options={ROLE_OPTIONS} onChange={(value) => update('role', value)} />
          <NumberStepper label="Node ID" value={form.nodeId} min={0} max={255} onChange={(value) => update('nodeId', value)} />
          <NumberStepper label="Channel / Pin" value={form.channel} min={0} max={32} onChange={(value) => update('channel', value)} />
          <NumberStepper label="Value 0-255" value={form.value} min={0} max={255} onChange={(value) => update('value', value)} />
          <Field label="Multi-channel pins" wide>
            <input className="input" value={form.pins} onChange={(event) => update('pins', event.target.value)} placeholder="0,2" />
          </Field>
        </div>

        <div className="grid content-start gap-2 sm:grid-cols-2">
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
    <div className="space-y-4">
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

function GatewayPairingCard({ settings, mqtt, compact = false }) {
  return (
    <section className={`glass-card ${compact ? 'p-4' : 'p-5'}`}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="technical-label text-sm text-sky-700">Gateway Pairing</p>
          <h3 className={`${compact ? 'mt-1 text-xl' : 'mt-2 text-2xl'} font-semibold text-white`}>Mode Pairing Node Baru</h3>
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

function SettingsPanel({ settings, onApply, onSaveRoomSettings, onPublishRoomName, onProvisionRoomFromDefault, mqtt }) {
  const [draft, setDraft] = useState(settings)
  const [settingSection, setSettingSection] = useState('room')
  const [copyStatus, setCopyStatus] = useState('')
  const [saveStatus, setSaveStatus] = useState('')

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
  const persistDraft = async (nextDraft, message = 'Menyimpan room ke Supabase...') => {
    const normalized = normalizeSettings(nextDraft)
    setDraft(normalized)
    onApply(normalized)
    setSaveStatus(message)
    try {
      const saved = await onSaveRoomSettings(normalized)
      setSaveStatus(saved ? 'Room dan AES tersimpan ke Supabase' : 'Room tersimpan lokal, Supabase belum berhasil')
    } catch (error) {
      setSaveStatus(`Gagal menyimpan Supabase: ${error.message}`)
    }
  }

  const generateAesKey = () => {
    const nextDraft = normalizeSettings({ ...draft, aesKey: generateAesKeyHex() })
    persistDraft(nextDraft, 'AES baru dibuat, menyimpan ke Supabase...')
  }
  const copyAesKey = async () => {
    const aesKey = String(draft.aesKey || '').trim()
    if (!aesKey) {
      setCopyStatus('AES kosong')
      return
    }

    const copied = await copyText(aesKey)
    setCopyStatus(copied ? 'AES disalin' : 'Copy gagal')
    window.setTimeout(() => setCopyStatus(''), 1800)
  }
  const pushAesToRoom = () => {
    const aesKey = String(draft.aesKey || '').replace(/[^a-fA-F0-9]/g, '').slice(0, 32).toUpperCase()
    if (aesKey.length !== 32) return
    persistDraft({ ...draft, aesKey }, 'Menyimpan AES sebelum push MQTT...')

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

      <section className="glass-card p-4">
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
              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <input className="input font-mono" maxLength="32" value={draft.aesKey} onChange={(event) => update('aesKey', event.target.value)} placeholder="32 hex chars" />
                <ActionButton variant="ghost" onClick={copyAesKey}>Copy AES</ActionButton>
              </div>
              {copyStatus && <span className="text-xs font-semibold text-[#735c00]">{copyStatus}</span>}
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
          <ActionButton onClick={() => { persistDraft(draft); onPublishRoomName(draft.roomName, draft.gatewayTopic) }}>Simpan & Reconnect</ActionButton>
          <ActionButton variant="ghost" onClick={applyRoomTopic}>Gunakan Topic Nama Room</ActionButton>
          <ActionButton variant="ghost" onClick={() => onProvisionRoomFromDefault(draft)}>Setup Room dari TUS</ActionButton>
          <ActionButton variant="ghost" onClick={generateAesKey}>Generate AES</ActionButton>
          <ActionButton variant="danger" onClick={pushAesToRoom}>Push AES ke Semua Node</ActionButton>
          <ActionButton variant="ghost" onClick={() => onPublishRoomName(draft.roomName, draft.gatewayTopic)}>Kirim Nama Room ke Gateway</ActionButton>
          <ActionButton variant="ghost" onClick={() => onPublishRoomName(draft.roomName, 'home')}>Kirim Room via Legacy</ActionButton>
          <ActionButton variant="ghost" onClick={restoreGatewayLimits}>Set 23 Lamp / 7 Group</ActionButton>
          <ActionButton variant="ghost" onClick={() => mqtt.connect()}>Test Reconnect</ActionButton>
        </div>
        {saveStatus && <p className="mt-3 text-sm font-semibold text-[#735c00]">{saveStatus}</p>}
      </section>

      <section className="glass-card p-4">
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
