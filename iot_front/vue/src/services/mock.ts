import { devices } from '../devices'
import { calendarDay, dateInput, warsawMidnight } from '../format'
import type { AccessRow, Card, HeatReading, HistoryPoint, NewCard, NewUser, Payload, Role, User, Validity } from '../types'
import {
  SocketError,
  type AuthState,
  type Automation,
  type ControlResponse,
  type DataResponse,
  type Envelope,
  type Id,
  type Request,
  type Snapshot,
  type SnapshotDevice,
  type SnapshotEntity,
} from './protocol'

const mockParam = new URLSearchParams(location.search).get('mock')
export const isMock = mockParam !== null

const names: Record<Role, string> = { 1: 'a.nowak', 2: 'j.kowalski', 3: 'admin' }
const hour = 3600000
const day = 24 * hour
const authDurationMs = 15 * 60 * 1000
const iso = (timestamp: number) => new Date(timestamp).toISOString()

const makeCard = (id: number, body: Partial<Pick<NewCard, 'label' | 'valid_from' | 'valid_to'>>): Card => ({
  id, label: body.label || 'karta', is_active: true,
  valid_from: body.valid_from, valid_to: body.valid_to,
})
const users: User[] = ([3, 2, 1] as const).map((role, i) => ({
  id: i + 1, username: names[role], access_level: role, is_active: true,
  cards: role === 1 ? [] : [makeCard(i + 1, role === 2 ? { valid_to: iso(Date.now() + 30 * day) } : {})],
}))
let cardId = 2

function userById(id: number) {
  const user = users.find(item => item.id === id)
  if (!user) throw Error('Nie znaleziono użytkownika')
  return user
}

function cardById(id: number) {
  const card = users.flatMap(user => user.cards).find(item => item.id === id)
  if (!card) throw Error('Nie znaleziono karty')
  return card
}

export const mockApi = {
  async users() { return structuredClone(users) },
  async addUser(body: NewUser) {
    if (users.some(user => user.username === body.username)) throw Error('Login już istnieje')
    users.push({
      id: users.length + 1, username: body.username, access_level: body.access_level,
      is_active: true, cards: body.uid ? [makeCard(++cardId, body)] : [],
    })
  },
  async deactivateUser(id: number) { userById(id).is_active = false },
  async setLevel(id: number, role: Role) { userById(id).access_level = role },
  async addCard(id: number, body: NewCard) { userById(id).cards.push(makeCard(++cardId, body)) },
  async deactivateCard(id: number) { cardById(id).is_active = false },
  async setValidity(id: number, body: Validity) { Object.assign(cardById(id), body) },
}

interface MockServerEvent {
  id: number
  time: string
  entity_id: Id | null
  device_id: Id | null
  user_id: Id | null
  event_type: string
  data: unknown
}

function seededNoise(step: number) {
  const value = Math.sin(step * 12.9898 + 78.233) * 43758.5453
  return value - Math.floor(value)
}

function initialMockState(): { unlocked: boolean; role: Role } {
  const normalized = (mockParam ?? '').trim().toLowerCase()
  if (normalized === '0' || normalized === 'locked' || normalized === 'gate') {
    return { unlocked: false, role: 3 }
  }
  if (normalized === '1' || normalized === 'obserwator') return { unlocked: true, role: 1 }
  if (normalized === '2' || normalized === 'operator') return { unlocked: true, role: 2 }
  return { unlocked: true, role: 3 }
}

export function createMockSocket(
  receive: (message: Envelope) => void,
  status: (online: boolean) => void,
) {
  const now = Date.now()
  const initial = initialMockState()
  let unlocked = initial.unlocked
  let currentRole: Role = initial.role
  let expiresAt: string | null = unlocked ? iso(now + authDurationMs) : null
  let requestCounter = 0
  let eventCounter = 0
  let subscribed = false
  let tickCount = 0

  const deviceDefs: {
    id: number
    friendly_name: string
    type: string
    model: string
    battery_pct: number | null
    link_quality: number
    ageMs: number
    entities: { key: string; state: unknown; retained?: boolean }[]
  }[] = [
    {
      id: 1, friendly_name: devices.temp, type: 'env_sensor', model: 'NOUS E5',
      battery_pct: 100, link_quality: 127, ageMs: 12000,
      entities: [
        { key: 'temperature', state: 22.4 },
        { key: 'humidity', state: 46 },
      ],
    },
    {
      id: 2, friendly_name: devices.occ, type: 'env_sensor', model: 'Sonoff SNZB-06P',
      battery_pct: null, link_quality: 189, ageMs: 4000,
      entities: [
        { key: 'occupancy', state: true },
        { key: 'illumination', state: 'bright' },
      ],
    },
    {
      id: 3, friendly_name: devices.strip, type: 'binary_output', model: 'NOUS A11Z',
      battery_pct: null, link_quality: 127, ageMs: 8000,
      entities: [
        { key: 'state_l1', state: 'ON', retained: true },
        { key: 'state_l2', state: 'ON', retained: true },
        { key: 'state_l3', state: 'OFF', retained: true },
        { key: 'power', state: 126.4 },
        { key: 'voltage', state: 236 },
        { key: 'current', state: 0.54 },
        { key: 'energy', state: 14.82 },
      ],
    },
    {
      id: 4, friendly_name: devices.bulb, type: 'light', model: 'E27 RGB light bulb',
      battery_pct: null, link_quality: 105, ageMs: 3 * 60000,
      entities: [
        { key: 'state', state: 'ON', retained: true },
        { key: 'brightness', state: 200, retained: true },
        { key: 'color', state: { hex: '#fff4dd' }, retained: true },
      ],
    },
    {
      id: 5, friendly_name: devices.heat, type: 'heat_meter', model: 'własny moduł',
      battery_pct: null, link_quality: 222, ageMs: 2 * 60000,
      entities: [
        { key: 'energia_suma', state: 2415.6 },
        { key: 'energia_dzienna', state: 58.4 },
      ],
    },
    {
      id: 6, friendly_name: devices.alarm, type: 'env_sensor', model: 'Vibration alarm sensor',
      battery_pct: 85, link_quality: 167, ageMs: 5 * 60000,
      entities: [
        { key: 'alarm', state: 'normal' },
        { key: 'battery_state', state: 'high' },
      ],
    },
    {
      id: 7, friendly_name: devices.button, type: 'binary_input', model: 'Sonoff SNZB-01P',
      battery_pct: 100, link_quality: 105, ageMs: 18 * 60000,
      entities: [
        { key: 'action', state: 'single' },
        { key: 'voltage', state: 3000 },
      ],
    },
    {
      id: 8, friendly_name: devices.remote, type: 'binary_input', model: '4 button portable remote control',
      battery_pct: 90, link_quality: 174, ageMs: 42 * 60000,
      entities: [
        { key: 'action', state: '1_single' },
        { key: 'voltage', state: 2900 },
      ],
    },
    {
      id: 9, friendly_name: devices.air, type: 'other', model: 'własny moduł',
      battery_pct: null, link_quality: 131, ageMs: 25000,
      entities: [
        { key: 'analog_input_1', state: 70 },
        { key: 'binary_input_2', state: 'ON' },
      ],
    },
    {
      id: 10, friendly_name: devices.rfid, type: 'rfid_keypad', model: 'własny moduł',
      battery_pct: null, link_quality: 218, ageMs: 10 * 60000,
      entities: [],
    },
  ]

  const today = dateInput(now)
  const dailyHeat: HeatReading[] = Array.from({ length: 90 }, (_, i) => {
    const dayStr = calendarDay(today, -(89 - i))
    return {
      day: dayStr,
      energy_used_kwh: +(55 + 15 * Math.sin(i / 4) + seededNoise(i + 1) * 6).toFixed(2),
    }
  })
  const todayHeat = dailyHeat[dailyHeat.length - 1]?.energy_used_kwh ?? 58.4

  const deviceList: SnapshotDevice[] = deviceDefs.map(def => ({
    id: def.id,
    friendly_name: def.friendly_name,
    type: def.type,
    model: def.model,
    last_seen: iso(now - def.ageMs),
    battery_pct: def.battery_pct,
    link_quality: def.link_quality,
    availability: 'online',
  }))

  let entityCounter = 0
  const entityList: SnapshotEntity[] = deviceDefs.flatMap(def => {
    const seenAt = iso(now - def.ageMs)
    return def.entities.map(entity => ({
      id: ++entityCounter,
      device_id: def.id,
      source_key: entity.key,
      state: def.friendly_name === devices.heat && entity.key === 'energia_dzienna' ? todayHeat : entity.state,
      state_updated_at: seenAt,
      latest_time: seenAt,
      retained: entity.retained ?? false,
    }))
  })

  const automation: Automation = {
    lighting_mode: 'AUTO',
    fan_mode: 'AUTO',
    fan_forced: false,
    alarms: {
      temperature: false,
      humidity: false,
      air: false,
      flood: false,
      vibration: false,
      intrusion: false,
    },
  }

  function findDevice(name: string) {
    return deviceList.find(device => device.friendly_name === name)
  }

  function findEntity(deviceName: string, key: string) {
    const device = findDevice(deviceName)
    if (!device) return undefined
    return entityList.find(entity => entity.device_id === device.id && entity.source_key === key)
  }

  function setEntity(deviceName: string, key: string, value: unknown, timestamp = iso(Date.now())) {
    const device = findDevice(deviceName)
    const entity = findEntity(deviceName, key)
    if (!device || !entity) return
    entity.state = value
    entity.state_updated_at = timestamp
    entity.latest_time = timestamp
    device.last_seen = timestamp
  }

  const rfidId = findDevice(devices.rfid)?.id ?? null
  const bulbId = findDevice(devices.bulb)?.id ?? null
  const buttonId = findDevice(devices.button)?.id ?? null
  const stripId = findDevice(devices.strip)?.id ?? null
  const alarmId = findDevice(devices.alarm)?.id ?? null

  const events: MockServerEvent[] = [
    {
      id: ++eventCounter, time: iso(now - 10 * 60000),
      device_id: rfidId, entity_id: null, user_id: 3,
      event_type: 'granted', data: { source: 'rfid', username: 'admin' },
    },
    {
      id: ++eventCounter, time: iso(now - hour),
      device_id: rfidId, entity_id: null, user_id: 2,
      event_type: 'granted', data: { source: 'rfid', username: 'j.kowalski' },
    },
    {
      id: ++eventCounter, time: iso(now - 2 * hour),
      device_id: bulbId, entity_id: findEntity(devices.bulb, 'state')?.id ?? null, user_id: null,
      event_type: 'state_change', data: { source: 'automatyka', state: 'ON' },
    },
    {
      id: ++eventCounter, time: iso(now - 3 * hour),
      device_id: rfidId, entity_id: null, user_id: null,
      event_type: 'denied', data: { source: 'rfid', reason: 'unknown_card' },
    },
    {
      id: ++eventCounter, time: iso(now - 4 * hour),
      device_id: buttonId, entity_id: findEntity(devices.button, 'action')?.id ?? null, user_id: null,
      event_type: 'button_press', data: { source: 'hid', action: 'single' },
    },
    {
      id: ++eventCounter, time: iso(now - 6 * hour),
      device_id: rfidId, entity_id: null, user_id: 1,
      event_type: 'denied', data: { source: 'rfid', username: 'a.nowak', reason: 'expired' },
    },
  ]

  const accessLog: AccessRow[] = [
    { time: iso(now - 10 * 60000), username: 'admin', granted: true, reason: '', reader: devices.rfid },
    { time: iso(now - hour), username: 'j.kowalski', granted: true, reason: '', reader: devices.rfid },
    { time: iso(now - 3 * hour), username: 'nieznana karta', granted: false, reason: 'unknown_card', reader: devices.rfid },
    { time: iso(now - 6 * hour), username: 'a.nowak', granted: false, reason: 'expired', reader: devices.rfid },
    { time: iso(now - day), username: 'admin', granted: true, reason: '', reader: devices.rfid },
    { time: iso(now - 2 * day), username: 'j.kowalski', granted: true, reason: '', reader: devices.rfid },
    { time: iso(now - 4 * day), username: 'a.nowak', granted: true, reason: '', reader: devices.rfid },
    { time: iso(now - 7 * day), username: 'admin', granted: true, reason: '', reader: devices.rfid },
  ]

  function addEvent(event_type: string, device_id: Id | null, entity_id: Id | null, data: Payload) {
    events.unshift({
      id: ++eventCounter,
      time: iso(Date.now()),
      device_id,
      entity_id,
      user_id: unlocked ? currentRole : null,
      event_type,
      data,
    })
  }

  function envelope(type: string, request_id: string | null): Envelope {
    return { v: 2, timestamp: iso(Date.now()), type, request_id }
  }

  function authState(request_id: string | null): AuthState {
    if (!unlocked) {
      return {
        ...envelope('AUTH_STATE', request_id),
        type: 'AUTH_STATE',
        unlocked: false,
        expires_at: null,
        access_level: null,
        username: null,
      }
    }
    return {
      ...envelope('AUTH_STATE', request_id),
      type: 'AUTH_STATE',
      unlocked: true,
      expires_at: expiresAt,
      access_level: currentRole,
      username: names[currentRole],
    }
  }

  function buildSnapshot(): Snapshot {
    return {
      devices: structuredClone(deviceList),
      entities: structuredClone(entityList),
      access: unlocked
        ? { unlocked: true, username: names[currentRole], expires_at: expiresAt, access_level: currentRole }
        : { unlocked: false, username: null, expires_at: null, access_level: null },
      automation: structuredClone(automation),
      transport: { mqtt: 'connected' },
    }
  }

  function snapshotMessage(request_id: string | null): DataResponse<Snapshot> {
    return { ...envelope('SNAPSHOT', request_id), data: buildSnapshot() }
  }

  function pushSnapshot() {
    if (subscribed && unlocked) receive(snapshotMessage(null))
  }

  function unlockAs(role: Role) {
    unlocked = true
    currentRole = role
    const ts = Date.now()
    expiresAt = iso(ts + authDurationMs)
    const rfid = findDevice(devices.rfid)
    if (rfid) rfid.last_seen = iso(ts)
    const username = names[role]
    addEvent('granted', rfidId, null, { source: 'rfid', username })
    accessLog.unshift({ time: iso(ts), username, granted: true, reason: '', reader: devices.rfid })
    receive(authState(null))
    pushSnapshot()
  }

  function lockSystem() {
    if (!unlocked) return
    unlocked = false
    expiresAt = null
    receive(envelope('SYSTEM_LOCKED', null))
  }

  function updateStripPower(timestamp: string) {
    const l1 = findEntity(devices.strip, 'state_l1')?.state === 'ON' ? 28 : 0
    const l2 = findEntity(devices.strip, 'state_l2')?.state === 'ON' ? 92 : 0
    const l3 = findEntity(devices.strip, 'state_l3')?.state === 'ON' ? 40 : 0
    const base = l1 + l2 + l3
    const jitter = base > 0 ? seededNoise(Math.floor(Date.now() / 3000)) * 10 : 0
    const power = +(base + jitter).toFixed(1)
    setEntity(devices.strip, 'power', power, timestamp)
    setEntity(devices.strip, 'current', +(power / 236).toFixed(2), timestamp)
  }

  function tick() {
    tickCount++
    const ts = Date.now()
    const timestamp = iso(ts)
    const minutes = ts / 60000
    const noise = seededNoise(Math.floor(ts / 3000))
    if (tickCount % 3 === 0) {
      setEntity(devices.temp, 'temperature', +(22.4 + Math.sin(minutes) * 1.2 + noise * 0.3).toFixed(1), timestamp)
      setEntity(devices.temp, 'humidity', Math.round(46 + Math.sin(minutes / 2) * 4), timestamp)
    }
    if (tickCount % 10 === 0) {
      setEntity(devices.air, 'analog_input_1', Math.round(69 + noise * 4), timestamp)
    }
    setEntity(devices.occ, 'occupancy', true, timestamp)
    updateStripPower(timestamp)
    pushSnapshot()
  }

  function generateSeries(entityId: number | string, from?: string, to?: string, hourly = false) {
    const entity = entityList.find(item => String(item.id) === String(entityId))
    if (!entity) throw new SocketError('ENTITY_NOT_REGISTERED')
    const nowMs = Date.now()
    const fromMs = from ? Date.parse(from) : nowMs - day
    const rawToMs = to ? Date.parse(to) : nowMs
    if (!Number.isFinite(fromMs) || !Number.isFinite(rawToMs) || fromMs >= rawToMs) {
      throw new SocketError('INVALID_RANGE')
    }
    const toMs = Math.min(rawToMs, nowMs)
    if (fromMs >= toMs) return []
    const humidity = entity.source_key === 'humidity'
    const base = humidity ? 46 : 22.4
    const amplitude = humidity ? 5 : 1.3
    const count = hourly ? Math.max(2, Math.min(720, Math.round((toMs - fromMs) / hour))) : 60
    const noiseOffset = humidity ? 137 : 0
    return Array.from({ length: count }, (_, i) => {
      const timeMs = count === 1 ? fromMs : fromMs + (toMs - fromMs) * i / (count - 1)
      const phase = humidity ? timeMs / (5 * hour) + 2.4 : timeMs / (4 * hour)
      const drift = humidity ? -0.35 * Math.cos(timeMs / (7 * hour)) : 0.25 * Math.sin(timeMs / (9 * hour))
      const value = +(base + amplitude * (Math.sin(phase) + drift) + (seededNoise(Math.floor(timeMs / 600000) + noiseOffset) - 0.5) * amplitude * 0.4).toFixed(2)
      return { time: iso(timeMs), value }
    })
  }

  function requireUnlocked() {
    if (!unlocked) throw new SocketError('AUTH_REQUIRED')
  }

  function handleRequest(body: Request, request_id: string): Envelope {
    switch (body.action) {
      case 'PING':
        return envelope('PONG', request_id)
      case 'GET_AUTH_STATE':
        return authState(request_id)
      case 'GET_SNAPSHOT':
        requireUnlocked()
        return snapshotMessage(request_id)
      case 'SUBSCRIBE':
        requireUnlocked()
        subscribed = true
        return envelope('SUBSCRIBED', request_id)
      case 'UNSUBSCRIBE':
        subscribed = false
        return envelope('UNSUBSCRIBED', request_id)
      case 'LOCK':
        unlocked = false
        expiresAt = null
        return envelope('SYSTEM_LOCKED', request_id)
      case 'GET_HISTORY': {
        requireUnlocked()
        const points: HistoryPoint[] = generateSeries(body.entity_id, body.from, body.to, false)
        return { ...envelope('HISTORY', request_id), data: points, truncated: false } as DataResponse<HistoryPoint[]>
      }
      case 'GET_HOURLY': {
        requireUnlocked()
        const points = generateSeries(body.entity_id, body.from, body.to, true)
          .map(point => ({ hour: point.time, avg_value: point.value }))
        return { ...envelope('HOURLY', request_id), data: points, truncated: false } as DataResponse<{ hour: string; avg_value: number }[]>
      }
      case 'GET_HEAT':
      case 'GET_DAILY_HEAT': {
        requireUnlocked()
        const fromMs = body.from ? Date.parse(body.from) : -Infinity
        const toMs = body.to ? Date.parse(body.to) : Infinity
        const rows = dailyHeat.filter(row => {
          const ms = Date.parse(warsawMidnight(row.day))
          return ms >= fromMs && ms < toMs
        })
        return { ...envelope('DAILY_HEAT', request_id), data: rows, truncated: false } as DataResponse<HeatReading[]>
      }
      case 'GET_EVENTS': {
        requireUnlocked()
        const limit = body.limit ?? 100
        return {
          ...envelope('EVENTS', request_id),
          data: structuredClone(events.slice(0, limit)),
          truncated: events.length > limit,
        } as DataResponse<MockServerEvent[]>
      }
      case 'GET_ACCESS_LOG': {
        requireUnlocked()
        const fromMs = body.from ? Date.parse(body.from) : -Infinity
        const toMs = body.to ? Date.parse(body.to) : Infinity
        const limit = body.limit ?? 1000
        const filtered = accessLog.filter(row => {
          const ms = Date.parse(row.time)
          return (!body.username || row.username === body.username) && ms >= fromMs && ms < toMs
        })
        return {
          ...envelope('ACCESS_LOG', request_id),
          data: structuredClone(filtered.slice(0, limit)),
          truncated: filtered.length > limit,
        } as DataResponse<AccessRow[]>
      }
      case 'SET_SOCKET': {
        requireUnlocked()
        if (body.socket === 'l2' && body.state === 'OFF' && body.confirm !== 'SERVER_POWER_OFF') {
          throw new SocketError('SERVER_CONFIRMATION_REQUIRED')
        }
        const key = 'state_' + body.socket
        if (body.socket === 'l1') automation.lighting_mode = body.state
        if (body.socket === 'l3') automation.fan_mode = body.state
        window.setTimeout(() => {
          const timestamp = iso(Date.now())
          setEntity(devices.strip, key, body.state, timestamp)
          updateStripPower(timestamp)
          addEvent('state_change', stripId, findEntity(devices.strip, key)?.id ?? null, {
            source: 'ws', action: 'SET_SOCKET', socket: body.socket, state: body.state,
          })
          pushSnapshot()
        }, 250)
        return envelope('COMMAND_QUEUED', request_id)
      }
      case 'SET_LIGHT': {
        requireUnlocked()
        window.setTimeout(() => {
          const timestamp = iso(Date.now())
          if (body.state) setEntity(devices.bulb, 'state', body.state, timestamp)
          if (body.brightness != null) setEntity(devices.bulb, 'brightness', body.brightness, timestamp)
          if (body.hex) setEntity(devices.bulb, 'color', { hex: body.hex.toLowerCase() }, timestamp)
          addEvent('state_change', bulbId, findEntity(devices.bulb, 'state')?.id ?? null, {
            source: 'ws',
            action: 'SET_LIGHT',
            ...(body.state ? { state: body.state } : {}),
            ...(body.brightness != null ? { brightness: body.brightness } : {}),
            ...(body.hex ? { hex: body.hex.toLowerCase() } : {}),
          })
          pushSnapshot()
        }, 250)
        return envelope('COMMAND_QUEUED', request_id)
      }
      case 'SET_LIGHTING_MODE': {
        requireUnlocked()
        automation.lighting_mode = body.mode
        const timestamp = iso(Date.now())
        if (body.mode === 'ON' || body.mode === 'OFF') {
          setEntity(devices.strip, 'state_l1', body.mode, timestamp)
          setEntity(devices.bulb, 'state', body.mode, timestamp)
          updateStripPower(timestamp)
        }
        addEvent('state_change', bulbId, null, { source: 'ws', action: 'SET_LIGHTING_MODE', mode: body.mode })
        window.setTimeout(pushSnapshot, 0)
        return { ...envelope('CONTROL_APPLIED', request_id), automation: structuredClone(automation) } as ControlResponse
      }
      case 'SET_FAN_MODE': {
        requireUnlocked()
        automation.fan_mode = body.mode
        const timestamp = iso(Date.now())
        if (body.mode === 'ON' || body.mode === 'OFF') {
          setEntity(devices.strip, 'state_l3', body.mode, timestamp)
          updateStripPower(timestamp)
        }
        addEvent('state_change', stripId, null, { source: 'ws', action: 'SET_FAN_MODE', mode: body.mode })
        window.setTimeout(pushSnapshot, 0)
        return { ...envelope('CONTROL_APPLIED', request_id), automation: structuredClone(automation) } as ControlResponse
      }
      case 'SCENE': {
        requireUnlocked()
        window.setTimeout(() => {
          const timestamp = iso(Date.now())
          automation.fan_mode = 'AUTO'
          if (body.scene === 'WORK') {
            automation.lighting_mode = 'ON'
            setEntity(devices.strip, 'state_l1', 'ON', timestamp)
            setEntity(devices.bulb, 'state', 'ON', timestamp)
            setEntity(devices.bulb, 'brightness', 200, timestamp)
            setEntity(devices.bulb, 'color', { hex: '#fff4dd' }, timestamp)
          } else if (body.scene === 'NIGHT') {
            automation.lighting_mode = 'OFF'
            setEntity(devices.strip, 'state_l1', 'OFF', timestamp)
            setEntity(devices.bulb, 'state', 'ON', timestamp)
            setEntity(devices.bulb, 'brightness', 40, timestamp)
            setEntity(devices.bulb, 'color', { hex: '#3b82f6' }, timestamp)
          } else {
            automation.lighting_mode = 'OFF'
            setEntity(devices.strip, 'state_l1', 'OFF', timestamp)
            setEntity(devices.bulb, 'state', 'OFF', timestamp)
          }
          updateStripPower(timestamp)
          addEvent('state_change', null, null, { source: 'ws', action: 'SCENE', scene: body.scene })
          pushSnapshot()
        }, 250)
        return envelope('COMMAND_QUEUED', request_id)
      }
      case 'MUTE_ALARM': {
        requireUnlocked()
        for (const key of Object.keys(automation.alarms)) automation.alarms[key] = false
        automation.fan_forced = false
        setEntity(devices.alarm, 'alarm', 'normal')
        addEvent('alarm', alarmId, null, { source: 'ws', action: 'MUTE_ALARM' })
        window.setTimeout(pushSnapshot, 0)
        return { ...envelope('CONTROL_APPLIED', request_id), automation: structuredClone(automation) } as ControlResponse
      }
    }
  }

  function request<T extends Envelope>(body: Request, ...expected: string[]): Promise<T> {
    return new Promise((resolve, reject) => {
      try {
        const response = handleRequest(body, `mock-${++requestCounter}`)
        if (expected.includes(response.type)) resolve(response as T)
        else reject(new SocketError('INVALID_RESPONSE'))
      } catch (error) {
        reject(error instanceof SocketError ? error : new SocketError('UNKNOWN_ERROR'))
      }
    })
  }

  function handleKeydown(event: KeyboardEvent) {
    const tag = (event.target as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === '1') unlockAs(1)
      else if (event.key === '2') unlockAs(2)
      else if (event.key === '3') unlockAs(3)
      else if (event.key === '0') lockSystem()
    } else if (!unlocked && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === '1') unlockAs(1)
      else if (event.key === '2') unlockAs(2)
      else if (event.key === '3') unlockAs(3)
      else if (event.key === 'Enter') unlockAs(currentRole)
    }
  }

  function start() {
    window.addEventListener('keydown', handleKeydown)
    status(true)
    window.setInterval(tick, 2000)
  }

  return { request, start }
}
