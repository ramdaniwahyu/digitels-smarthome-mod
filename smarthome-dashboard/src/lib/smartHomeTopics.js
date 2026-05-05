export const clampLevel = (value) => {
  const number = Number(value)
  if (Number.isNaN(number)) return 0
  return Math.min(255, Math.max(0, Math.round(number)))
}

export const GATEWAY_LIMITS = {
  maxLamps: 23,
  maxGroups: 7,
  maxRfRoutes: 32,
}

export const RF_TARGET_TYPES = {
  lamp: 1,
  group: 2,
  scene: 3,
}

export const RF_MODES = {
  gatewayOnly: 1,
  failoverLocal: 2,
}

export const normalizeBaseTopic = (topic = 'TUS') => topic.trim().replace(/^\/+|\/+$/g, '') || 'TUS'
export const normalizeGatewayTopic = (topic = 'TUS') => topic.trim().replace(/^\/+|\/+$/g, '') || 'TUS'

export const slugifyTopicToken = (value = 'room') => {
  const slug = String(value || 'room')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')

  return slug || 'room'
}

export const roomTopicFromName = (roomName = 'room') => `digitels/${slugifyTopicToken(roomName)}`

export const asPayload = (value) => String(clampLevel(value))

export const topics = {
  subscribe(baseTopic, gatewayTopic = 'TUS') {
    const base = normalizeBaseTopic(baseTopic)
    const gateway = normalizeGatewayTopic(gatewayTopic)
    return Array.from(new Set([
      `${base}/state/#`,
      `${base}/event/rf`,
      `${gateway}/state/gateway/pair`,
      `${gateway}/state/gateway/room`,
      `${base}/state/map/#`,
      'digitels/#',
    ]))
  },

  lampSet(baseTopic, lampId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/lamp/${lampId}/set`
  },

  groupSet(baseTopic, groupId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/group/${groupId}/set`
  },

  nodeCommand(baseTopic, role, nodeId, command, channel = -1) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/node/${role}/${nodeId}/${command}/${channel}`
  },

  lampMapSet(baseTopic, lampId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/map/lamp/${lampId}/set`
  },

  lampMapClear(baseTopic, lampId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/map/lamp/${lampId}/clear`
  },

  lampMapGet(baseTopic, lampId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/map/lamp/${lampId}/get`
  },

  rfMapSet(baseTopic, rfId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/map/rf/${rfId}/set`
  },

  rfMapClear(baseTopic, rfId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/map/rf/${rfId}/clear`
  },

  rfMapGet(baseTopic, rfId) {
    return `${normalizeBaseTopic(baseTopic)}/cmd/map/rf/${rfId}/get`
  },

  gatewayPair(gatewayTopic = 'TUS', action = 'start') {
    return `${normalizeGatewayTopic(gatewayTopic)}/cmd/gateway/pair/${action}`
  },

  gatewayRoom(gatewayTopic = 'TUS') {
    return `${normalizeGatewayTopic(gatewayTopic)}/cmd/gateway/room`
  },

  gatewayAesRotate(baseTopic = 'TUS') {
    return `${normalizeBaseTopic(baseTopic)}/cmd/gateway/aes/rotate`
  },

  gatewayOtaStart(baseTopic = 'TUS') {
    return `${normalizeBaseTopic(baseTopic)}/cmd/ota/start`
  },
}

export function parseSmartHomeMessage(topic, payloadText, baseTopic = 'TUS', gatewayTopic = 'home') {
  const base = normalizeBaseTopic(baseTopic)
  const gateway = normalizeGatewayTopic(gatewayTopic)
  const parsed = safeJson(payloadText)

  if (topic.startsWith(`${base}/state/lamp/`)) {
    const id = Number(topic.split('/').at(-1))
    return {
      kind: 'lamp',
      id,
      data: normalizePowerState(parsed, { idKey: 'lamp', fallbackId: id }),
    }
  }

  if (topic.startsWith(`${base}/state/group/`)) {
    const id = Number(topic.split('/').at(-1))
    return {
      kind: 'group',
      id,
      data: normalizePowerState(parsed, { idKey: 'group', fallbackId: id }),
    }
  }

  if (topic === `${base}/event/rf`) {
    return {
      kind: 'rf',
      data: typeof parsed === 'object' && parsed !== null ? parsed : { code: payloadText },
    }
  }

  if (topic.startsWith(`${base}/state/map/lamp/`)) {
    const id = Number(topic.split('/').at(-1))
    return {
      kind: 'lampMap',
      id,
      data: normalizeLampMap(parsed, id),
    }
  }

  if (topic.startsWith(`${base}/state/map/rf/`)) {
    const id = Number(topic.split('/').at(-1))
    return {
      kind: 'rfMap',
      id,
      data: normalizeRfMap(parsed, id),
    }
  }

  if (topic === `${gateway}/state/gateway/pair`) {
    const active = parsed?.active === 1 || parsed?.active === true || payloadText === '1'
    return {
      kind: 'gatewayPair',
      data: { active },
    }
  }

  if (topic === `${gateway}/state/gateway/room`) {
    return {
      kind: 'roomName',
      data: normalizeRoomName(parsed, payloadText),
    }
  }

  return { kind: 'raw', data: parsed ?? payloadText }
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function normalizePowerState(payload, options) {
  const value = clampLevel(payload?.value ?? payload?.v ?? 0)
  return {
    [options.idKey]: payload?.[options.idKey] ?? options.fallbackId,
    value,
    on: payload?.on ?? value > 0,
    updatedAt: new Date().toISOString(),
    raw: payload,
  }
}

function normalizeRoomName(payload, payloadText) {
  if (typeof payload === 'string') return payload
  if (payload && typeof payload === 'object') {
    return payload.name ?? payload.room ?? payload.room_name ?? payload.value ?? payloadText
  }
  return payloadText
}

function normalizeLampMap(payload, fallbackId) {
  const data = payload && typeof payload === 'object' ? payload : {}
  return {
    lamp: data.lamp ?? fallbackId,
    assigned: data.assigned === true || data.assigned === 1,
    role: data.role ?? '',
    node: data.node ?? 0,
    pin: data.pin ?? 0,
    group: data.group ?? 0,
    state: data.state ?? 0,
    updatedAt: new Date().toISOString(),
    raw: payload,
  }
}

function normalizeRfMap(payload, fallbackId) {
  const data = payload && typeof payload === 'object' ? payload : {}
  return {
    index: data.index ?? fallbackId,
    used: data.used === true || data.used === 1,
    code: data.code ?? 0,
    targetType: data.targetType ?? RF_TARGET_TYPES.lamp,
    targetId: data.targetId ?? 0,
    value: data.value ?? 254,
    mode: data.mode ?? RF_MODES.gatewayOnly,
    mirrorRole: data.mirrorRole ?? '',
    mirrorNode: data.mirrorNode ?? 0,
    mirrorPin: data.mirrorPin ?? 0,
    updatedAt: new Date().toISOString(),
    raw: payload,
  }
}
