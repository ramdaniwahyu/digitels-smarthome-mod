import { useEffect, useMemo, useState } from 'react'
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
  lampNames: makeDefaultNames('Lampu', GATEWAY_LIMITS.maxLamps),
  groupNames: makeDefaultNames('Grup', GATEWAY_LIMITS.maxGroups),
}

const navItems = [
  { id: 'overview', label: 'Overview', icon: '⌁' },
  { id: 'control', label: 'Control', icon: '◐' },
  { id: 'mapping', label: 'Mapping', icon: '⌗' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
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

function makeDefaultNames(prefix, count) {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`)
}

function normalizeNameList(names, prefix, count) {
  const source = Array.isArray(names) ? names : []
  return Array.from({ length: count }, (_, index) => {
    const name = String(source[index] || '').trim()
    return name || `${prefix} ${index + 1}`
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
    lampNames: normalizeNameList(nextSettings.lampNames, 'Lampu', lampCount),
    groupNames: normalizeNameList(nextSettings.groupNames, 'Grup', groupCount),
  }
}

function generateAesKeyHex() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

function getLampName(settings, id) {
  return settings.lampNames?.[id] || `Lampu ${id + 1}`
}

function getGroupName(settings, id) {
  return settings.groupNames?.[id] || `Grup ${id + 1}`
}

function describeRfTarget(settings, mapping) {
  if (Number(mapping.targetType) === RF_TARGET_TYPES.group) return getGroupName(settings, mapping.targetId)
  return getLampName(settings, mapping.targetId)
}

export default function App() {
  const [settings, setSettings] = useState(loadSettings)
  const [activePage, setActivePage] = useState('overview')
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

  return (
    <main className="theme-light min-h-screen overflow-hidden bg-slate-50 text-slate-900">
      <div className="relative mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-5 sm:px-6 lg:px-8">
        <TopBar settings={settings} mqtt={mqtt} />

        <div className="grid flex-1 grid-cols-1 gap-6 lg:grid-cols-[240px_1fr]">
          <aside className="glass-card h-fit p-3 lg:sticky lg:top-5">
            <div className="px-3 py-3">
              <p className="text-xs uppercase tracking-[0.35em] text-cyan-200/70">Room</p>
              <h1 className="mt-2 text-2xl font-semibold text-white">{settings.roomName || 'Rumah'}</h1>
              <p className="mt-1 text-sm text-slate-400">MQTT SmartHome Gateway</p>
            </div>
            <nav className="mt-3 grid gap-2">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setActivePage(item.id)}
                  className={`flex items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm transition ${activePage === item.id
                    ? 'bg-cyan-400/15 text-cyan-100 shadow-inner shadow-cyan-400/10'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                >
                  <span className="grid h-8 w-8 place-items-center rounded-xl bg-white/5 text-lg">{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
          </aside>

          <section className="min-w-0 space-y-6">
            {activePage === 'overview' && (
              <OverviewPanel
                settings={settings}
                mqtt={mqtt}
                lampIds={lampIds}
                groupIds={groupIds}
                onOpenControl={() => setActivePage('control')}
              />
            )}

            {activePage === 'control' && (
              <ControlPanel
                settings={settings}
                mqtt={mqtt}
                lampIds={lampIds}
                groupIds={groupIds}
                publishLamp={publishLamp}
                publishGroup={publishGroup}
              />
            )}

            {activePage === 'mapping' && (
              <MappingPanel settings={settings} mqtt={mqtt} lampIds={lampIds} groupIds={groupIds} />
            )}

            {activePage === 'settings' && (
              <SettingsPanel
                settings={settings}
                onApply={applySettings}
                onPublishRoomName={publishGatewayRoomName}
                onProvisionRoomFromDefault={provisionRoomFromDefaultTopic}
                mqtt={mqtt}
              />
            )}

            <ActivityLog logs={mqtt.logs} />
          </section>
        </div>
      </div>
    </main>
  )
}

function TopBar({ settings, mqtt }) {
  return (
    <header className="glass-card flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={mqtt.status} />
          <span className="rounded-full border border-white/10 px-3 py-1 text-xs text-slate-300">
            Base topic: <b className="text-cyan-200">{settings.baseTopic}</b>
          </span>
        </div>
        <h2 className="mt-3 text-xl font-semibold sm:text-2xl">Dashboard Monitoring & Command Center</h2>
        {mqtt.lastError && <p className="mt-1 text-sm text-rose-300">{mqtt.lastError}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <ActionButton onClick={mqtt.connect}>Reconnect</ActionButton>
        <ActionButton variant="ghost" onClick={mqtt.disconnect}>Disconnect</ActionButton>
      </div>
    </header>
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

function OverviewPanel({ settings, mqtt, lampIds, groupIds, onOpenControl }) {
  const activeLamps = Object.values(mqtt.lampStates).filter((lamp) => lamp.on).length
  const onlinePercent = lampIds.length ? Math.round((Object.keys(mqtt.lampStates).length / lampIds.length) * 100) : 0

  return (
    <div className="space-y-6">
      <section className="glass-card overflow-hidden p-6">
        <div className="grid gap-6 lg:grid-cols-[1.3fr_0.7fr] lg:items-center">
          <div>
            <p className="text-sm uppercase tracking-[0.3em] text-cyan-200/70">SISTEM KONTROL SMARTHOME BY @WRART</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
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
          <div className="rounded-[2rem] border border-white/10 bg-slate-900/80 p-5 shadow-2xl shadow-cyan-950/40">
            <p className="text-sm text-slate-400">Live snapshot</p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <Metric label="Lamp ON" value={`${activeLamps}/${lampIds.length}`} />
              <Metric label="Groups" value={groupIds.length} />
              <Metric label="State cache" value={`${onlinePercent}%`} />
              <Metric label="Gateway Pair" value={mqtt.gatewayPairing ? 'Active' : 'Idle'} accent={mqtt.gatewayPairing} />
            </div>
            <div className="mt-4 rounded-2xl bg-white/5 p-4">
              <p className="text-xs uppercase tracking-[0.25em] text-slate-500">Last RF Event</p>
              <p className="mt-2 text-lg font-semibold text-white">{mqtt.lastRfEvent?.code || 'Belum ada event'}</p>
            </div>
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
        <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
        <div className="mt-4 grid gap-4 md:grid-cols-3">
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
    <article className="glass-card p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-slate-400">Lamp Virtual</p>
          <h3 className="mt-1 text-2xl font-semibold text-white">{name}</h3>
          <p className="mt-1 text-xs text-slate-400">ID {id}</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${isOn ? 'bg-emerald-400/15 text-emerald-200' : 'bg-slate-500/15 text-slate-300'}`}>
          {isOn ? 'ON' : 'OFF'}
        </span>
      </div>

      <LevelBar value={state?.value ?? value} />

      <div className="mt-5">
        <div className="mb-2 flex justify-between text-sm text-slate-400">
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

      <div className="mt-5 grid grid-cols-4 gap-2">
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
    <article className="glass-card p-5">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-slate-400">Group</p>
          <h3 className="text-xl font-semibold text-white">{name}</h3>
          <p className="mt-1 text-xs text-slate-400">ID {id}</p>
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
      <div className="mt-4 grid grid-cols-3 gap-2">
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
          <Field label="Role">
            <select className="input" value={form.role} onChange={(event) => update('role', event.target.value)}>
              <option value="dimmer">dimmer</option>
              <option value="relay">relay</option>
            </select>
          </Field>
          <Field label="Node ID">
            <input className="input" type="number" value={form.nodeId} onChange={(event) => update('nodeId', event.target.value)} />
          </Field>
          <Field label="Channel / Pin">
            <input className="input" type="number" value={form.channel} onChange={(event) => update('channel', event.target.value)} />
          </Field>
          <Field label="Value 0-255">
            <input className="input" type="number" min="0" max="255" value={form.value} onChange={(event) => update('value', event.target.value)} />
          </Field>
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
            <Field label="Role"><select className="input" value={lampMap.role} onChange={(event) => setLampField('role', event.target.value)}><option>dimmer</option><option>relay</option></select></Field>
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
            <Field label="Target Type">
              <select className="input" value={rfMap.targetType} onChange={(event) => setRfMap((current) => ({ ...current, targetType: Number(event.target.value), targetId: 0 }))}>
                <option value={RF_TARGET_TYPES.lamp}>Lamp</option>
                <option value={RF_TARGET_TYPES.group}>Group</option>
              </select>
            </Field>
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
            <Field label="Value">
              <select className="input" value={rfMap.value} onChange={(event) => setRfField('value', event.target.value)}>
                <option value="254">Toggle</option>
                <option value="255">ON</option>
                <option value="0">OFF</option>
              </select>
            </Field>
            <Field label="Mode">
              <select className="input" value={rfMap.mode} onChange={(event) => setRfField('mode', event.target.value)}>
                <option value={RF_MODES.gatewayOnly}>Gateway Only</option>
                <option value={RF_MODES.failoverLocal}>Failover Local</option>
              </select>
            </Field>
            <Field label="Mirror Role"><select className="input" value={rfMap.mirrorRole} onChange={(event) => setRfField('mirrorRole', event.target.value)}><option>dimmer</option><option>relay</option></select></Field>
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
          <p className="text-sm uppercase tracking-[0.25em] text-cyan-200/70">Gateway Pairing</p>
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

  useEffect(() => setDraft(settings), [settings])

  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }))
  const updateLampName = (id, value) => {
    setDraft((current) => {
      const names = normalizeNameList(current.lampNames, 'Lampu', current.lampCount)
      names[id] = value
      return { ...current, lampNames: names }
    })
  }
  const updateGroupName = (id, value) => {
    setDraft((current) => {
      const names = normalizeNameList(current.groupNames, 'Grup', current.groupCount)
      names[id] = value
      return { ...current, groupNames: names }
    })
  }
  const restoreGatewayLimits = () => {
    setDraft((current) => ({
      ...current,
      lampCount: GATEWAY_LIMITS.maxLamps,
      groupCount: GATEWAY_LIMITS.maxGroups,
      lampNames: normalizeNameList(current.lampNames, 'Lampu', GATEWAY_LIMITS.maxLamps),
      groupNames: normalizeNameList(current.groupNames, 'Grup', GATEWAY_LIMITS.maxGroups),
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

  return (
    <div className="space-y-6">
      <SectionHeader
        eyebrow="Setup"
        title="Koneksi Broker & Preferensi UI"
        description="Perubahan koneksi akan disimpan ke localStorage dan dashboard otomatis reconnect."
      />

      <section className="glass-card p-5">
        <div className="grid gap-4 md:grid-cols-2">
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
          <Field label="Room Name">
            <input className="input" maxLength="63" value={draft.roomName} onChange={(event) => update('roomName', event.target.value)} />
          </Field>
          <Field label="AES Key Room">
            <input className="input font-mono" maxLength="32" value={draft.aesKey} onChange={(event) => update('aesKey', event.target.value)} placeholder="32 hex chars" />
          </Field>
          <Field label={`Jumlah Lamp Virtual (maks ${GATEWAY_LIMITS.maxLamps})`}>
            <input className="input" type="number" min="1" max={GATEWAY_LIMITS.maxLamps} value={draft.lampCount} onChange={(event) => update('lampCount', event.target.value)} />
          </Field>
          <Field label={`Jumlah Group (maks ${GATEWAY_LIMITS.maxGroups})`}>
            <input className="input" type="number" min="1" max={GATEWAY_LIMITS.maxGroups} value={draft.groupCount} onChange={(event) => update('groupCount', event.target.value)} />
          </Field>
        </div>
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
          <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
            <p className="text-sm text-slate-300">Topic produksi</p>
            <p className="mt-2 break-all font-mono text-sm text-cyan-100">{provisionTopic}</p>
            <p className="mt-4 text-sm text-slate-400">
              Gunakan prefix ini untuk Base Topic dan Gateway Topic agar command kamar lain tidak saling bentrok.
            </p>
          </div>
          <div className="rounded-2xl border border-white/10 bg-slate-950/60 p-4">
            <p className="text-sm text-slate-300">Serial command untuk gateway dan semua node di kamar ini</p>
            <pre className="mt-3 overflow-auto whitespace-pre-wrap break-all text-sm text-cyan-100">{provisionCommands.join('\n')}</pre>
          </div>
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-2">
        <article className="glass-card p-5">
          <h3 className="text-xl font-semibold text-white">Nama Lampu</h3>
          <div className="mt-4 grid max-h-96 gap-3 overflow-auto pr-1 sm:grid-cols-2">
            {makeRange(clampInteger(draft.lampCount, 1, GATEWAY_LIMITS.maxLamps)).map((id) => (
              <Field key={id} label={`Lampu ID ${id}`}>
                <input className="input" value={normalizeNameList(draft.lampNames, 'Lampu', draft.lampCount)[id]} onChange={(event) => updateLampName(id, event.target.value)} />
              </Field>
            ))}
          </div>
        </article>

        <article className="glass-card p-5">
          <h3 className="text-xl font-semibold text-white">Nama Group</h3>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {makeRange(clampInteger(draft.groupCount, 1, GATEWAY_LIMITS.maxGroups)).map((id) => (
              <Field key={id} label={`Group ID ${id}`}>
                <input className="input" value={normalizeNameList(draft.groupNames, 'Grup', draft.groupCount)[id]} onChange={(event) => updateGroupName(id, event.target.value)} />
              </Field>
            ))}
          </div>
        </article>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <InfoCard title="Subscribe" value={`${settings.baseTopic}/state/#`} description={`${settings.baseTopic}/event/rf dan ${settings.gatewayTopic}/state/gateway/pair juga aktif.`} />
        <InfoCard title="Gateway Limit" value={`${GATEWAY_LIMITS.maxLamps} lamp / ${GATEWAY_LIMITS.maxGroups} group`} description={`RF route tersedia 0-${GATEWAY_LIMITS.maxRfRoutes - 1}. ID lamp dan group dimulai dari 0 sesuai firmware.`} />
      </section>
    </div>
  )
}

function ActivityLog({ logs }) {
  return (
    <section className="glass-card p-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm uppercase tracking-[0.25em] text-cyan-200/70">MQTT Log</p>
          <h3 className="mt-1 text-xl font-semibold text-white">Traffic Terakhir</h3>
        </div>
        <span className="rounded-full bg-white/5 px-3 py-1 text-xs text-slate-400">{logs.length} log</span>
      </div>

      <div className="mt-4 max-h-80 overflow-auto rounded-2xl border border-white/10 bg-slate-950/60">
        {logs.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">Belum ada traffic MQTT.</p>
        ) : (
          logs.map((log) => <LogRow key={log.id} log={log} />)
        )}
      </div>
    </section>
  )
}

function LogRow({ log }) {
  const tone = {
    in: 'text-emerald-200 bg-emerald-400/10',
    out: 'text-cyan-200 bg-cyan-400/10',
    error: 'text-rose-200 bg-rose-400/10',
    system: 'text-violet-200 bg-violet-400/10',
  }[log.type] || 'text-slate-200 bg-slate-400/10'

  return (
    <div className="grid gap-2 border-b border-white/5 p-3 text-sm last:border-0 md:grid-cols-[80px_80px_1fr]">
      <span className="font-mono text-xs text-slate-500">{log.time}</span>
      <span className={`w-fit rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>{log.type}</span>
      <div className="min-w-0">
        <p className="truncate font-mono text-xs text-slate-300">{log.topic}</p>
        <p className="mt-1 break-words text-slate-400">{log.payload}</p>
      </div>
    </div>
  )
}

function SectionHeader({ eyebrow, title, description }) {
  return (
    <div>
      <p className="text-sm uppercase tracking-[0.28em] text-cyan-200/70">{eyebrow}</p>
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
    <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
      <p className="text-xs uppercase tracking-[0.18em] text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-bold ${accent ? 'text-emerald-200' : 'text-white'}`}>{value}</p>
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

  return (
    <Field label={label}>
      <div className="grid grid-cols-[40px_1fr_40px] gap-2">
        <button type="button" className="step-button" onClick={() => update(numericValue - 1)}>-</button>
        <select className="input" value={numericValue} onChange={(event) => update(event.target.value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
        <button type="button" className="step-button" onClick={() => update(numericValue + 1)}>+</button>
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
      <span className="text-sm font-medium text-slate-300">{label}</span>
      {children}
    </label>
  )
}

function ActionButton({ children, onClick, variant = 'primary' }) {
  const variants = {
    primary: 'bg-cyan-300 text-slate-950 hover:bg-cyan-200 shadow-lg shadow-cyan-950/30',
    ghost: 'border border-white/10 bg-white/5 text-slate-100 hover:bg-white/10',
    danger: 'bg-rose-400/15 text-rose-100 ring-1 ring-rose-300/20 hover:bg-rose-400/25',
  }

  return (
    <button onClick={onClick} className={`rounded-2xl px-4 py-2 text-sm font-semibold transition ${variants[variant]}`}>
      {children}
    </button>
  )
}

function MiniButton({ children, onClick, intent = 'neutral' }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${intent === 'primary'
        ? 'bg-cyan-300 text-slate-950 hover:bg-cyan-200'
        : 'bg-white/5 text-slate-200 hover:bg-white/10'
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
      <div className="h-2 overflow-hidden rounded-full bg-slate-800">
        <div className="h-full rounded-full bg-gradient-to-r from-cyan-300 to-emerald-300" style={{ width: `${percent}%` }} />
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
