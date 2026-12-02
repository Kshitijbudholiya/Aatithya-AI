// Shapes of the data the admin panel works with.
export type Page =
  | 'dashboard' | 'agent' | 'calls' | 'live' | 'branches' | 'kb' | 'room_res' | 'table_res'
  | 'health' | 'users' | 'settings' | 'audit' | 'billing'

export interface User {
  id: number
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
  permissions: string[] | Record<string, string[]>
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
  id: number; email: string; first_name: string; last_name: string; name: string; role: string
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
