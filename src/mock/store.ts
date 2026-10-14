// In-memory "database" for the mock server, seeded with generated demo data relative to today.
import { DEFAULT_AGENT, DEFAULT_SETTINGS, RATE, SCENARIOS } from './defaults'
import type { Obj } from './defaults'
import { addDays, atLocal, parseYmd, r4, rng, timeMins, todayStr } from './util'

export interface BranchRec {
  id: number; name: string; region: string; city: string; state: string; address: string; latitude: number | null; longitude: number | null
  timezone: string; phone: string; contact_person: string; kind: string; status: string; opening_time: string; closing_time: string
  languages: string; inbound_numbers: string
}
export interface RoomTypeRec { id: number; branch: number; name: string; rate: number; total_rooms: number; capacity: number; description: string }
export interface TableRec { id: number; branch: number; name: string; seats: number; zone: string; active: boolean }
export interface UserRec {
  id: number; username: string; password: string; email: string; first_name: string; last_name: string; role: string; phone: string
  language: string; timezone: string; branches: number[]; is_active: boolean; last_seen: number | null; joined: number
}
export interface Line { speaker: 'agent' | 'caller' | 'tool'; text: string; t: number }
export interface CallRec {
  id: number; branch: number | null; caller_number: string; caller_name: string; direction: string; started: number; ended: number | null
  duration_sec: number; status: string; state: string; outcome: string; intent: string; language: string; sentiment: number
  avg_latency_ms: number; transcript: Line[]; summary: string; notes: string; tags: string; flagged: boolean; ended_by: string
  end_reason: string; cost: { llm: number; stt: number; tts: number; telephony: number }
}
export interface RoomResRec {
  id: number; branch: number; room_type: number; room_number: string; guest_name: string; phone: string; email: string; check_in: string
  check_out: string; guests: number; status: string; source: string; rate: number; notes: string; call: number | null
  created: number; updated: number
}
export interface TableResRec {
  id: number; branch: number; table: number | null; guest_name: string; phone: string; date: string; time: string; party_size: number
  duration_min: number; status: string; source: string; occasion: string; notes: string; call: number | null; created: number; updated: number
}
export interface KBRec {
  id: number; branch: number | null; category: string; title: string; content: string; tags: string; enabled: boolean; status: string
  updated: number; updated_by: string
}
export interface KBVer { id: number; entry: number; title: string; content: string; created_by: string; created: number }
export interface AgentVer { version: number; data: Obj; created: number; created_by: string; note: string }
export interface HealthSvc {
  key: string; kind: string; name: string; provider: string; status: 'up' | 'degraded' | 'down' | 'unknown'; latency_ms: number
  error_rate: number; credits_remaining: number | null; credits_total: number | null; credits_unit: string
  low_credit_threshold: number; latency_threshold_ms: number; last_checked: number | null; detail: string
  checks: { ts: number; ok: boolean; latency_ms: number }[]
}
export interface AuditRec { id: number; user: string; action: string; target: string; detail: string; branch: number | null; created: number }

export interface Store {
  seq: Record<string, number>
  branches: BranchRec[]; roomTypes: RoomTypeRec[]; tables: TableRec[]; users: UserRec[]; calls: CallRec[]
  roomRes: RoomResRec[]; tableRes: TableResRec[]; kb: KBRec[]; kbVersions: KBVer[]
  agent: { version: number; data: Obj; updated: number; updated_by: string }; agentVersions: AgentVer[]; agentDraft: Obj | null
  settings: Record<string, Obj>; health: HealthSvc[]; audit: AuditRec[]
}

const FIRST = ['Aarav', 'Vivaan', 'Ananya', 'Diya', 'Rohan', 'Priya', 'Kabir', 'Meera', 'Arjun', 'Isha', 'Sameer', 'Neha', 'Rahul', 'Sneha', 'Karan', 'Pooja', 'Aditya', 'Kavya', 'Manish', 'Riya']
const LAST = ['Sharma', 'Mehta', 'Iyer', 'Khan', 'Patel', 'Singh', 'Reddy', 'Nair', 'Gupta', 'Das', 'Joshi', 'Verma']

export const INACTIVE_ROOM = ['cancelled', 'no_show', 'checked_out']
export const INACTIVE_TABLE = ['cancelled', 'no_show', 'completed']

export function nextId(s: Store, key: string) {
  s.seq[key] = (s.seq[key] ?? 0) + 1
  return s.seq[key]
}

export function costOf(seconds: number) {
  return {
    llm: r4(RATE.llm * seconds), stt: r4(RATE.stt * seconds), tts: r4(RATE.tts * seconds), telephony: r4(RATE.telephony * seconds),
  }
}
export const costTotal = (c: CallRec) => c.cost.llm + c.cost.stt + c.cost.tts + c.cost.telephony

/** Minimum free rooms of a type across [start, end). */
export function roomFree(s: Store, rt: RoomTypeRec, start: string, end: string, exclude?: number | null) {
  const res = s.roomRes.filter((r) => r.room_type === rt.id && r.check_in < end && r.check_out > start && !INACTIVE_ROOM.includes(r.status) && r.id !== exclude)
  let worst = rt.total_rooms
  for (let d = start; d < end; d = addDays(d, 1)) {
    const used = res.filter((r) => r.check_in <= d && r.check_out > d).length
    worst = Math.min(worst, rt.total_rooms - used)
  }
  return worst
}

export function tableClash(s: Store, tableId: number, date: string, time: string, dur: number, exclude?: number | null) {
  const a = timeMins(time)
  return s.tableRes.find((o) => o.table === tableId && o.date === date && o.id !== exclude && !INACTIVE_TABLE.includes(o.status)
    && timeMins(o.time) < a + dur && timeMins(o.time) + o.duration_min > a)
}

export function logAudit(s: Store, user: string, action: string, target = '', detail = '', branch: number | null = null, at = Date.now()) {
  s.audit.push({ id: nextId(s, 'audit'), user, action, target: String(target).slice(0, 200), detail: String(detail).slice(0, 2000), branch, created: at })
}

export function seed(): Store {
  const R = rng(42)
  const now = Date.now()
  const today = todayStr()
  const days = 45
  const s: Store = {
    seq: {}, branches: [], roomTypes: [], tables: [], users: [], calls: [], roomRes: [], tableRes: [], kb: [], kbVersions: [],
    agent: { version: 1, data: structuredClone(DEFAULT_AGENT), updated: now - 20 * 86400000, updated_by: 'system' },
    agentVersions: [{ version: 1, data: structuredClone(DEFAULT_AGENT), created: now - 20 * 86400000, created_by: 'system', note: 'Initial configuration' }],
    agentDraft: null, settings: {}, health: [], audit: [],
  }
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) s.settings[k] = structuredClone(v)

  // ---- branches, inventory
  const B = [
    { name: 'Aatithya Grand Mumbai', region: 'West', city: 'Mumbai', state: 'Maharashtra', kind: 'both', address: 'Marine Drive, Mumbai', latitude: 18.944, longitude: 72.823, phone: '+91 22 4000 1000', contact_person: 'Sunita Rao', inbound_numbers: '+91 22 4000 1000, +91 22 4000 1001' },
    { name: 'Aatithya Palace Jaipur', region: 'North', city: 'Jaipur', state: 'Rajasthan', kind: 'hotel', address: 'Civil Lines, Jaipur', latitude: 26.912, longitude: 75.787, phone: '+91 141 400 2000', contact_person: 'Harsh Rathore', inbound_numbers: '+91 141 400 2000' },
    { name: 'Aatithya Spice Bengaluru', region: 'South', city: 'Bengaluru', state: 'Karnataka', kind: 'restaurant', address: 'Indiranagar, Bengaluru', latitude: 12.978, longitude: 77.64, phone: '+91 80 4000 3000', contact_person: 'Lakshmi Gowda', inbound_numbers: '+91 80 4000 3000' },
  ]
  for (const b of B) {
    s.branches.push({ id: nextId(s, 'branch'), timezone: 'Asia/Kolkata', status: 'active', opening_time: '07:00:00', closing_time: '23:00:00', languages: 'English, Hindi', ...b })
  }
  const rtDefs: Record<string, [string, number, number, number][]> = {
    'Aatithya Grand Mumbai': [['Deluxe', 6500, 24, 2], ['Premium Suite', 11500, 8, 3], ['Sea View', 9000, 12, 2]],
    'Aatithya Palace Jaipur': [['Heritage Room', 7200, 20, 2], ['Royal Suite', 15000, 6, 4]],
  }
  const tableCount: Record<string, number> = { 'Aatithya Grand Mumbai': 12, 'Aatithya Spice Bengaluru': 14 }
  for (const b of s.branches) {
    for (const [name, rate, total, cap] of rtDefs[b.name] ?? []) {
      s.roomTypes.push({ id: nextId(s, 'rt'), branch: b.id, name, rate, total_rooms: total, capacity: cap, description: '' })
    }
    for (let i = 0; i < (tableCount[b.name] ?? 0); i++) {
      s.tables.push({ id: nextId(s, 'table'), branch: b.id, name: `T${i + 1}`, seats: [2, 2, 4, 4, 4, 6, 8][i % 7], zone: ['indoor', 'indoor', 'outdoor', 'private'][i % 4], active: true })
    }
  }

  // ---- users
  const mk = (username: string, role: string, first: string, last: string, branches: number[], seen: number | null) =>
    s.users.push({ id: nextId(s, 'user'), username, password: 'admin12345', email: `${username}@aatithya.example`, first_name: first, last_name: last, role, phone: '', language: 'en', timezone: 'Asia/Kolkata', branches, is_active: true, last_seen: seen, joined: now - 60 * 86400000 })
  mk('admin', 'super_admin', 'Kshitij', 'Budholiya', [], now - 3600000)
  mk('manager', 'manager', 'Sunita', 'Rao', [1, 3], now - 5 * 3600000)
  mk('frontdesk', 'front_desk', 'Ravi', 'Kumar', [1], now - 26 * 3600000)
  mk('analyst', 'analyst', 'Tara', 'Menon', [1, 2, 3], now - 3 * 86400000)

  // ---- knowledge base
  const KB: [string, string | null, string, string, string][] = [
    ['faq', null, 'Check-in and check-out times', 'Check-in is from 2 PM and check-out is until 11 AM. Early check-in and late check-out are available on request, subject to availability.', 'timing, check-in'],
    ['policy', null, 'Cancellation policy', 'Rooms can be cancelled free of charge up to 24 hours before check-in. Later cancellations are charged one night. Table reservations can be cancelled any time before the booking.', 'cancel, refund'],
    ['amenity', null, 'Wi-Fi and parking', 'Complimentary high-speed Wi-Fi is available throughout the property. Valet parking is free for hotel guests and ₹200 for restaurant guests.', 'wifi, parking'],
    ['faq', null, 'Pets', 'Small pets are welcome in ground floor rooms for a one-time charge of ₹1,000. Please inform us in advance.', 'pets'],
    ['menu', 'Aatithya Spice Bengaluru', 'Dinner menu highlights', 'Our dinner menu features Malabar fish curry, Kerala parotta, Chettinad chicken, vegetable biryani, and a tasting thali. Vegetarian and vegan options are marked on the menu. Dinner is served from 7 PM to 11 PM.', 'menu, dinner, vegetarian'],
    ['amenity', 'Aatithya Grand Mumbai', 'Rooftop pool and spa', 'The rooftop pool is open 6 AM to 10 PM. The spa is open 10 AM to 9 PM; bookings can be made at the front desk.', 'pool, spa'],
    ['directions', 'Aatithya Palace Jaipur', 'Airport transfer and directions', 'The hotel is 12 km from Jaipur airport, about 25 minutes by road. We provide airport pickup for ₹900 each way; please share your flight details 24 hours in advance.', 'airport, pickup, directions'],
    ['offer', null, 'Weekend brunch offer', 'Sunday brunch is ₹1,499 per person with unlimited soft drinks. Children under 6 eat free. Booking is recommended.', 'brunch, offer, sunday'],
    ['room', 'Aatithya Grand Mumbai', 'Sea View room', 'Sea View rooms are 38 sqm with a king bed, a private balcony facing the Arabian Sea, and a rain shower. Maximum two adults and one child.', 'sea view, balcony'],
  ]
  KB.forEach(([category, bname, title, content, tags], i) => {
    const id = nextId(s, 'kb')
    const at = now - (30 - i * 2) * 86400000
    s.kb.push({ id, branch: s.branches.find((b) => b.name === bname)?.id ?? null, category, title, content, tags, enabled: true, status: 'live', updated: at, updated_by: 'admin' })
    s.kbVersions.push({ id: nextId(s, 'kbv'), entry: id, title, content, created_by: 'admin', created: at })
  })

  // ---- room reservations
  const phone = () => `+91 9${R.int(10 ** 8, 10 ** 9 - 1)}`
  const person = () => `${R.choice(FIRST)} ${R.choice(LAST)}`
  const pushRoom = (r: Omit<RoomResRec, 'id'>) => { const rec = { id: nextId(s, 'room'), ...r }; s.roomRes.push(rec); return rec }
  for (const b of s.branches) {
    for (const rt of s.roomTypes.filter((t) => t.branch === b.id)) {
      for (let i = 0; i < Math.floor(rt.total_rooms * 4.5); i++) {
        const ci = addDays(today, R.int(-days, 30))
        const nights = R.choice([1, 1, 2, 2, 3, 4])
        const co = addDays(ci, nights)
        let status = 'confirmed'
        if (co <= today) status = R.choices(['checked_out', 'cancelled', 'no_show'], [85, 10, 5])
        else if (ci <= today) status = 'checked_in'
        else if (R.next() < 0.1) status = 'cancelled'
        if (!INACTIVE_ROOM.includes(status) && roomFree(s, rt, ci, co) <= 0) continue
        const created = Math.min(now, now - R.int(0, 20) * 86400000 - R.int(0, 20) * 3600000)
        pushRoom({ branch: b.id, room_type: rt.id, room_number: '', guest_name: person(), phone: phone(), email: '', check_in: ci, check_out: co, guests: R.int(1, rt.capacity), status, source: R.choices(['ai', 'staff', 'web'], [60, 30, 10]), rate: rt.rate, notes: '', call: null, created, updated: Math.min(now, created + R.int(1, 48) * 3600000) })
      }
    }
  }

  // ---- table reservations
  for (const b of s.branches) {
    const tables = s.tables.filter((t) => t.branch === b.id)
    if (!tables.length) continue
    for (let d = -days; d < 8; d++) {
      const date = addDays(today, d)
      const n = R.int(6, 14)
      for (let k = 0; k < n; k++) {
        const hour = R.choice([12, 13, 14, 19, 20, 20, 21, 21, 22])
        const time = `${String(hour < 22 ? hour : 21).padStart(2, '0')}:${R.choice(['00', '30'])}:00`
        const party = R.choice([2, 2, 2, 3, 4, 4, 5, 6])
        const fit = R.shuffle(tables.filter((t) => t.seats >= party))
        const table = fit.find((t) => !tableClash(s, t.id, date, time, 90)) ?? null
        let status = 'confirmed'
        if (date < today) status = R.choices(['completed', 'cancelled', 'no_show'], [82, 12, 6])
        else if (date === today) status = R.choice(['confirmed', 'confirmed', 'arrived', 'cancelled'])
        else if (R.next() < 0.08) status = 'cancelled'
        if (!table && !['cancelled', 'no_show'].includes(status)) continue
        const created = Math.min(now, atLocal(date, 9) - R.int(0, 3) * 86400000)
        s.tableRes.push({ id: nextId(s, 'tres'), branch: b.id, table: table?.id ?? null, guest_name: person(), phone: phone(), date, time, party_size: party, duration_min: 90, status, source: R.choices(['ai', 'staff', 'web'], [65, 30, 5]), occasion: R.choice(['', '', '', 'Birthday', 'Anniversary', 'Business']), notes: '', call: null, created, updated: Math.min(now, created + R.int(1, 30) * 3600000) })
      }
    }
  }

  // ---- calls
  const outcomes = ['table_booked', 'room_booked', 'cancelled', 'rescheduled', 'enquiry', 'transferred', 'abandoned']
  const weights = [26, 20, 8, 7, 24, 6, 9]
  const intents: Record<string, string> = { table_booked: 'table_booking', room_booked: 'room_booking', cancelled: 'cancellation', rescheduled: 'reschedule', enquiry: 'faq', transferred: 'escalation', abandoned: 'abandoned' }
  const OT: Record<string, string> = { table_booked: 'Table booking', room_booked: 'Room booking', cancelled: 'Cancellation', rescheduled: 'Reschedule', enquiry: 'Enquiry', transferred: 'Transferred to human', abandoned: 'Caller hung up' }
  const hours = Array.from({ length: 16 }, (_, i) => i + 8)
  const hw = [2, 3, 4, 5, 5, 5, 4, 4, 5, 7, 9, 9, 7, 5, 3, 2]
  for (let d = days; d >= 0; d--) {
    const date = addDays(today, -d)
    const wd = (parseYmd(date).getDay() + 6) % 7
    const volume = R.int(18, 40) + (wd >= 4 ? 8 : 0)
    const n = d ? volume : Math.floor(volume / 3)
    for (let k = 0; k < n; k++) {
      const b = R.choices(s.branches, [45, 25, 30])
      const hour = R.choices(hours, hw)
      const started = atLocal(date, hour, R.int(0, 59), R.int(0, 59))
      if (started > now) continue
      const roll = R.next()
      const status = roll < 0.04 ? 'missed' : roll < 0.06 ? 'failed' : 'completed'
      let outcome = status === 'completed' ? R.choices(outcomes, weights) : ''
      if (outcome === 'table_booked' && b.kind === 'hotel') outcome = 'room_booked'
      if (outcome === 'room_booked' && b.kind === 'restaurant') outcome = 'table_booked'
      let dur = status === 'missed' ? 0 : status === 'failed' ? R.int(8, 40) : Math.round(R.gauss(105, 45))
      dur = Math.max(status === 'missed' ? 0 : 6, dur)
      const sc = SCENARIOS.find((x) => x.outcome === outcome) ?? SCENARIOS[0]
      const step = Math.max(3, Math.floor(dur / Math.max(1, sc.lines.length)))
      let transcript: Line[] = status === 'completed' ? sc.lines.map(([sp, text], i) => ({ speaker: sp as Line['speaker'], text, t: i * step })) : []
      if (outcome === 'enquiry') {
        transcript = [
          { speaker: 'agent', text: 'Namaste! How may I help you today?', t: 0 },
          { speaker: 'caller', text: 'What time is check-in and do you allow pets?', t: 5 },
          { speaker: 'tool', text: "kb_search('check-in time') → Check-in is from 2 PM", t: 9 },
          { speaker: 'agent', text: 'Check-in is from 2 PM. Small pets are welcome in ground floor rooms for a one-time charge.', t: 11 },
          { speaker: 'caller', text: 'Great, thank you.', t: 20 },
        ]
      }
      let intent = intents[outcome] ?? ''
      if (outcome === 'enquiry' && R.next() < 0.12) {
        intent = 'unanswered'
        transcript = [
          { speaker: 'agent', text: 'Namaste! How may I help you today?', t: 0 },
          { speaker: 'caller', text: R.choice(['Do you have a wedding hall for 300 guests?', 'Is there a gym open at 4 AM?', 'Can you arrange a helicopter transfer?']), t: 6 },
          { speaker: 'agent', text: "I'm sorry, I don't have that information. I can transfer you to our team.", t: 10 },
        ]
      }
      s.calls.push({
        id: nextId(s, 'call'), branch: b.id, caller_number: `+91 9${R.int(10 ** 8, 10 ** 9 - 1)}`, caller_name: R.next() < 0.6 ? person() : '', direction: 'inbound',
        started, ended: started + dur * 1000, duration_sec: dur, status, state: '', outcome, intent, language: R.choices(['en', 'hi', 'mr', 'kn'], [60, 30, 5, 5]),
        sentiment: Math.round(Math.max(-1, Math.min(1, R.gauss(0.25, 0.4))) * 100) / 100, avg_latency_ms: Math.max(200, Math.round(R.gauss(780, 160))),
        transcript, summary: transcript.length ? `${OT[outcome] ?? 'Call'} — ${sc.lines[1][1]}` : '', notes: '', tags: '', flagged: R.next() < 0.03,
        ended_by: '', end_reason: '', cost: costOf(dur),
      })
    }
  }
  // Link some reservations to AI calls.
  const roomCalls = s.calls.filter((c) => c.outcome === 'room_booked').slice(-80)
  s.roomRes.filter((r) => r.source === 'ai').slice(0, 80).forEach((r, i) => { if (roomCalls[i]) r.call = roomCalls[i].id })
  const tableCalls = s.calls.filter((c) => c.outcome === 'table_booked').slice(-200)
  s.tableRes.filter((r) => r.source === 'ai').slice(0, 200).forEach((r, i) => { if (tableCalls[i]) r.call = tableCalls[i].id })

  // Live calls
  s.branches.forEach((b, i) => {
    s.calls.push({ id: nextId(s, 'call'), branch: b.id, caller_number: `+91 98${R.int(10 ** 7, 10 ** 8 - 1)}`, caller_name: '', direction: 'inbound', started: now - (10 + i * 17) * 1000, ended: null, duration_sec: 0, status: 'live', state: 'listening', outcome: '', intent: '', language: 'en', sentiment: 0, avg_latency_ms: 0, transcript: [], summary: '', notes: '', tags: '', flagged: false, ended_by: '', end_reason: '', cost: costOf(0) })
  })

  // ---- service health with 24h history
  const services: [string, string, string, string, number, number, number | null, number | null, string][] = [
    ['llm', 'llm', 'LLM', 'Anthropic', 780, 1500, 50, 8, 'USD credits'],
    ['stt', 'stt', 'Speech-to-text', 'Deepgram', 190, 600, 100, 62, 'USD credits'],
    ['tts', 'tts', 'Text-to-speech', 'ElevenLabs', 240, 700, 500000, 70000, 'characters'],
    ['dialer', 'dialer', 'Dialer / Telephony', 'Exotel', 90, 400, 5000, 3100, 'INR balance'],
    ['database', 'database', 'Database', 'In-memory demo store', 2, 100, null, null, ''],
    ['storage', 'storage', 'Recording storage', 'Demo storage', 3, 500, 100, 64, 'GB free'],
    ['jobs', 'jobs', 'Background jobs', 'Inline', 5, 1000, null, null, ''],
  ]
  for (const [key, kind, name, provider, base, thr, total, rem, unit] of services) {
    const checks: HealthSvc['checks'] = []
    for (let i = 0; i < 96; i++) {
      const ok = !(key === 'tts' && i >= 30 && i <= 32) && !(key === 'llm' && i === 60)
      const lat = Math.round(Math.abs(R.gauss(base, base * 0.2))) + (key === 'llm' && i >= 58 && i <= 61 ? thr : 0)
      checks.push({ ts: now - 15 * 60000 * (96 - i), ok, latency_ms: lat })
    }
    s.health.push({ key, kind, name, provider, status: 'up', latency_ms: base, error_rate: 0, credits_remaining: rem, credits_total: total, credits_unit: unit, low_credit_threshold: 15, latency_threshold_ms: thr, last_checked: now, detail: ['llm', 'stt', 'tts', 'dialer'].includes(kind) ? 'Simulated probe (demo mode)' : 'Demo store', checks })
  }
  // The LLM balance is a bit low, so the alert banner has something to show.
  s.health[0].low_credit_threshold = 20

  // ---- a little audit history
  const acts: [string, string, string, number | null][] = [
    ['admin', 'auth.login', 'admin', null], ['manager', 'auth.login', 'manager', null], ['admin', 'branch.update', 'Aatithya Grand Mumbai', 1],
    ['admin', 'agent.publish', 'v1', null], ['manager', 'KB.create', 'KB #10', 1], ['frontdesk', 'RoomReservation.create', 'RoomReservation #5', 1],
    ['admin', 'user.create', 'frontdesk', null], ['manager', 'call.view', 'call #12', 1], ['admin', 'dashboard.export', 'last 7 days', null],
    ['frontdesk', 'live.listen', 'call #3', 1], ['admin', 'settings.organization', 'organization', null], ['manager', 'TableReservation.move', '#42', 3],
  ]
  acts.forEach(([u, a, t, b], i) => logAudit(s, u, a, t, '', b, now - (acts.length - i) * 5 * 3600000))
  return s
}

