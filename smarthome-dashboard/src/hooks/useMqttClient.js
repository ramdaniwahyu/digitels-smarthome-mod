import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import mqtt from 'mqtt'
import { parseSmartHomeMessage, topics } from '../lib/smartHomeTopics'

const MAX_LOGS = 80

export function useMqttClient(settings) {
  const clientRef = useRef(null)
  const [status, setStatus] = useState('idle')
  const [lastError, setLastError] = useState('')
  const [logs, setLogs] = useState([])
  const [lampStates, setLampStates] = useState({})
  const [groupStates, setGroupStates] = useState({})
  const [lampMappings, setLampMappings] = useState({})
  const [rfMappings, setRfMappings] = useState({})
  const [gatewayPairing, setGatewayPairing] = useState(false)
  const [gatewayRoomName, setGatewayRoomName] = useState('')
  const [lastRfEvent, setLastRfEvent] = useState(null)
  const [activeRooms, setActiveRooms] = useState({})

  const subscriptionTopics = useMemo(() => {
    return topics.subscribe(settings.baseTopic, settings.gatewayTopic)
  }, [settings.baseTopic, settings.gatewayTopic])

  const pushLog = useCallback((entry) => {
    setLogs((current) => [
      {
        id: makeId(),
        time: new Date().toLocaleTimeString('id-ID', { hour12: false }),
        ...entry,
      },
      ...current,
    ].slice(0, MAX_LOGS))
  }, [])

  const disconnect = useCallback(() => {
    if (clientRef.current) {
      clientRef.current.end(true)
      clientRef.current = null
      setStatus('disconnected')
      pushLog({ type: 'system', topic: 'MQTT', payload: 'Disconnected' })
    }
  }, [pushLog])

  const connect = useCallback(() => {
    if (!settings.brokerUrl) {
      setLastError('Broker URL belum diisi')
      setStatus('error')
      return
    }

    if (clientRef.current) {
      clientRef.current.end(true)
      clientRef.current = null
    }

    setStatus('connecting')
    setLastError('')
    pushLog({ type: 'system', topic: 'MQTT', payload: `Connecting to ${settings.brokerUrl}` })

    const client = mqtt.connect(settings.brokerUrl, {
      clientId: settings.clientId,
      clean: true,
      reconnectPeriod: 2500,
      connectTimeout: 10000,
      keepalive: 45,
      username: settings.username || undefined,
      password: settings.password || undefined,
    })

    clientRef.current = client

    client.on('connect', () => {
      setStatus('connected')
      setLastError('')
      client.subscribe(subscriptionTopics, { qos: 0 }, (error) => {
        if (error) {
          setLastError(error.message)
          pushLog({ type: 'error', topic: 'SUBSCRIBE', payload: error.message })
          return
        }
        pushLog({ type: 'system', topic: 'SUBSCRIBE', payload: subscriptionTopics.join(', ') })
      })
    })

    client.on('reconnect', () => {
      setStatus('reconnecting')
      pushLog({ type: 'system', topic: 'MQTT', payload: 'Reconnecting...' })
    })

    client.on('close', () => {
      setStatus((current) => current === 'disconnected' ? current : 'offline')
    })

    client.on('offline', () => {
      setStatus('offline')
    })

    client.on('error', (error) => {
      setLastError(error.message)
      setStatus('error')
      pushLog({ type: 'error', topic: 'MQTT', payload: error.message })
    })

    client.on('message', (topic, buffer) => {
      const payload = buffer.toString()
      const parsed = parseSmartHomeMessage(topic, payload, settings.baseTopic, settings.gatewayTopic)
      const digitelsRoom = parseDigitelsRoom(topic, payload)

      pushLog({ type: 'in', topic, payload })

      if (digitelsRoom) {
        setActiveRooms((current) => {
          const previous = current[digitelsRoom.slug] || {}
          const lampStates = { ...(previous.lampStates || {}) }
          if (digitelsRoom.lampId != null) {
            lampStates[digitelsRoom.lampId] = digitelsRoom.lampState
          }
          const knownLamps = Object.keys(lampStates).length
          const activeLamps = Object.values(lampStates).filter((lamp) => lamp?.on).length

          return {
            ...current,
            [digitelsRoom.slug]: {
              ...previous,
              ...digitelsRoom,
              roomName: digitelsRoom.roomName || previous.roomName || roomNameFromSlug(digitelsRoom.slug),
              lampStates,
              knownLamps,
              activeLamps,
              lastSeen: new Date().toISOString(),
              lastTopic: topic,
            },
          }
        })
      }

      if (parsed.kind === 'lamp') {
        setLampStates((current) => ({ ...current, [parsed.id]: parsed.data }))
      }

      if (parsed.kind === 'group') {
        setGroupStates((current) => ({ ...current, [parsed.id]: parsed.data }))
      }

      if (parsed.kind === 'lampMap') {
        setLampMappings((current) => ({ ...current, [parsed.id]: parsed.data }))
      }

      if (parsed.kind === 'rfMap') {
        setRfMappings((current) => ({ ...current, [parsed.id]: parsed.data }))
      }

      if (parsed.kind === 'gatewayPair') {
        setGatewayPairing(parsed.data.active)
      }

      if (parsed.kind === 'roomName') {
        setGatewayRoomName(parsed.data)
      }

      if (parsed.kind === 'rf') {
        setLastRfEvent({ ...parsed.data, updatedAt: new Date().toISOString() })
      }
    })
  }, [pushLog, settings, subscriptionTopics])

  const publish = useCallback((topic, payload = '') => {
    const client = clientRef.current
    const payloadText = typeof payload === 'string' ? payload : JSON.stringify(payload)

    if (!client || !client.connected) {
      pushLog({ type: 'error', topic, payload: 'Publish gagal: MQTT belum connected' })
      return false
    }

    client.publish(topic, payloadText, { qos: 0, retain: false }, (error) => {
      if (error) {
        setLastError(error.message)
        pushLog({ type: 'error', topic, payload: error.message })
        return
      }
      pushLog({ type: 'out', topic, payload: payloadText || '(empty)' })
    })

    return true
  }, [pushLog])

  useEffect(() => {
    connect()
    return () => {
      if (clientRef.current) {
        clientRef.current.end(true)
        clientRef.current = null
      }
    }
  }, [connect])

  return {
    status,
    lastError,
    logs,
    lampStates,
    groupStates,
    lampMappings,
    rfMappings,
    gatewayPairing,
    gatewayRoomName,
    lastRfEvent,
    activeRooms,
    connect,
    disconnect,
    publish,
  }
}

function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function parseDigitelsRoom(topic, payloadText) {
  const match = topic.match(/^digitels\/([^/]+)\//)
  if (!match) return null

  const slug = match[1]
  const parsed = safeJson(payloadText)
  const roomTopic = `digitels/${slug}`
  const base = {
    slug,
    baseTopic: roomTopic,
    gatewayTopic: roomTopic,
  }

  if (topic === `${roomTopic}/state/gateway/room`) {
    return {
      ...base,
      roomName: normalizeRoomName(parsed, payloadText) || roomNameFromSlug(slug),
      gatewayOnline: true,
    }
  }

  const lampMatch = topic.match(/^digitels\/[^/]+\/state\/lamp\/(\d+)$/)
  if (lampMatch) {
    const lampId = Number(lampMatch[1])
    const value = clampLevel(parsed?.value ?? parsed?.v ?? 0)
    return {
      ...base,
      lampId,
      lampState: {
        value,
        on: parsed?.on ?? value > 0,
      },
      gatewayOnline: true,
    }
  }

  return {
    ...base,
    gatewayOnline: topic.includes('/state/gateway/') || topic.includes('/state/'),
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function normalizeRoomName(payload, payloadText) {
  if (typeof payload === 'string') return payload
  if (payload && typeof payload === 'object') {
    return payload.name ?? payload.room ?? payload.room_name ?? payload.value ?? payloadText
  }
  return payloadText
}

function roomNameFromSlug(slug) {
  return String(slug || 'room')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function clampLevel(value) {
  const number = Number(value)
  if (Number.isNaN(number)) return 0
  return Math.min(255, Math.max(0, Math.round(number)))
}
