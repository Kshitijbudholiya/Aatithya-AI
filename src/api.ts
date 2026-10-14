// API client. In this mock build every request is answered in the browser by src/mock (no backend needed).
import { MockError, mockMediaUrl, mockRequest } from './mock/server'
const TOKEN_KEY = 'aatithya.token'

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}
export function setToken(t: string) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* storage unavailable (private mode): session just won't persist */
  }
}

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

type Query = Record<string, string | number | boolean | null | undefined>

export function qs(params?: Query): string {
  if (!params) return ''
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '' || v === 'all') continue
    p.set(k, String(v))
  }
  const s = p.toString()
  return s ? `?${s}` : ''
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

async function request<T>(method: string, path: string, body?: unknown, params?: Query): Promise<T> {
  // Mock mode: there is no backend. Requests are answered by the in-browser mock server (src/mock).
  const flat: Record<string, string> = {}
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined || v === null || v === '' || v === 'all') continue
    flat[k] = String(v)
  }
  try {
    return (await mockRequest(method, path, body, flat, getToken())) as T
  } catch (e) {
    if (e instanceof MockError) {
      if (e.status === 401 && path !== '/auth/login') {
        setToken('')
        onUnauthorized()
        throw new ApiError('Your session has expired. Please sign in again.', 401)
      }
      throw new ApiError(e.message, e.status)
    }
    throw e
  }
}

export const api = {
  get: <T>(path: string, params?: Query) => request<T>('GET', path, undefined, params),
  post: <T>(path: string, body?: unknown, params?: Query) => request<T>('POST', path, body ?? {}, params),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
  /** URL for media elements (<audio>) that cannot send an Authorization header. */
  mediaUrl: (path: string) => mockMediaUrl(path),
  async download(path: string, params: Query, filename: string) {
    const blob = await request<Blob>('GET', path, undefined, params)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  },
}

// ------------------------------------------------------------------ types

export type Page =
  | 'dashboard' | 'agent' | 'calls' | 'live' | 'branches' | 'kb' | 'room_res' | 'table_res'
  | 'health' | 'users' | 'settings' | 'audit' | 'billing'

export interface User {
  id: number
  username: string
  email: string
  first_name: string
  last_name: string
  name: string
  role: string
  role_label: string
  phone: string
  language: string
  timezone: string
  branches: number[]
  all_branches: boolean
  permissions: Record<string, string[]>
}

export interface Branch {
  id: number
  name: string
  region: string
  city: string
  state: string
  address: string
  latitude: number | null
  longitude: number | null
  timezone: string
  phone: string
  contact_person: string
  kind: 'hotel' | 'restaurant' | 'both'
  status: 'active' | 'paused' | 'archived'
  opening_time: string
  closing_time: string
  languages: string
  inbound_numbers: string
  room_types: number
  rooms: number
  tables: number
}

export interface RoomType { id: number; branch: number; name: string; rate: number; total_rooms: number; capacity: number; description: string }
export interface DiningTable { id: number; branch: number; name: string; seats: number; zone: string; active: boolean }

export interface Paged<T> { results: T[]; count: number; page: number; page_size: number }
export interface List<T> { results: T[]; count: number }

export interface RoomReservation {
  id: number; branch: number; branch_name: string; room_type: number; room_type_name: string; room_number: string
  guest_name: string; phone: string; email: string; check_in: string; check_out: string; guests: number; nights: number
  status: string; source: string; rate: number; notes: string; call: number | null; created_at: string
}
export interface TableReservation {
  id: number; branch: number; branch_name: string; table: number | null; table_name: string; guest_name: string; phone: string
  date: string; time: string; party_size: number; duration_min: number; status: string; source: string; occasion: string
  notes: string; call: number | null; created_at: string
}

export interface TranscriptLine { speaker: 'agent' | 'caller' | 'tool'; text: string; t: number }
export interface CallRow {
  id: number; branch: number | null; branch_name: string; caller_number: string; caller_name: string; direction: string
  started_at: string; ended_at: string | null; duration_sec: number; status: string; state: string; outcome: string; intent: string
  language: string; sentiment: number; cost: number; avg_latency_ms: number; tags: string; flagged: boolean
  has_recording: boolean; summary: string
}
export interface CallDetail extends CallRow {
  cost_breakdown: { llm: number; stt: number; tts: number; telephony: number }
  transcript: TranscriptLine[]
  notes: string
  ended_by: string
  end_reason: string
  reservations: {
    rooms: { id: number; guest_name: string; check_in: string; check_out: string; status: string }[]
    tables: { id: number; guest_name: string; date: string; time: string; status: string }[]
  }
}

export interface KBEntry {
  id: number; branch: number | null; branch_name: string; category: string; title: string; content: string; tags: string
  enabled: boolean; status: string; updated_at: string; updated_by: string
}

export interface AppUser {
  id: number; username: string; email: string; first_name: string; last_name: string; name: string; role: string
  role_label: string; phone: string; branches: number[]; is_active: boolean; status: string; last_login: string | null
}

export interface Report {
  range: { start: string; end: string; days: number; previous_start: string; previous_end: string }
  kpis: Record<string, number>
  previous: Record<string, number>
  calls_by_day: { date: string; total: number; answered: number; missed: number }[]
  heatmap: number[][]
  outcomes: { key: string; label: string; count: number }[]
  intents: { intent: string; count: number }[]
  cost_by_day: { date: string; llm: number; stt: number; tts: number; telephony: number }[]
  cost_by_provider: Record<string, number>
  branches: { branch: string; rooms: number; tables: number; cancellations: number; calls: number; cost: number }[]
  occupancy: {
    reference_date: string
    rooms: {
      total: number; occupied: number; vacant: number; pct: number
      by_type: { name: string; total: number; occupied: number }[]
      trend: { date: string; occupied: number; total: number; pct: number }[]
    }
    tables: {
      total: number; booked: number; empty: number; reservations: number; seats_total: number; seats_booked: number
      by_slot: { time: string; booked: number; total: number }[]
    }
  }
}

export interface ServiceHealth {
  key: string; kind: string; name: string; provider: string; status: 'up' | 'degraded' | 'down' | 'unknown'
  latency_ms: number; p50_ms: number; p95_ms: number; error_rate: number; uptime_pct: number | null
  credits_remaining: number | null; credits_total: number | null; credits_unit: string; credits_pct: number | null
  low_credit_threshold: number; latency_threshold_ms: number; last_checked: string | null; detail: string
  history: { ts: string; latency_ms: number; ok: boolean }[]
  alerts: { level: string; text: string }[]
}
