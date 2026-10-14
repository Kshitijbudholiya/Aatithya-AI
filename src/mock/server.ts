/* eslint-disable @typescript-eslint/no-explicit-any */
// In-browser mock of the Aatithya AI admin API. Same routes, permissions and response shapes as the Django
// backend, but all data lives in memory (seeded relative to today) and resets when the page is reloaded.
import {
  ACTIONS, AGENT_CHOICES, DEFAULT_AGENT, DEFAULT_SETTINGS, KB_CATEGORIES, OUTCOME_LABELS, PAGES, PERMS, ROLES,
  ROLE_LABELS, SCENARIOS, SECRET_KEYS, SUPER_ONLY,
} from './defaults'
import type { Obj } from './defaults'
import { buildXlsx } from './xlsx'
import type { Cell } from './xlsx'
import { INACTIVE_ROOM, INACTIVE_TABLE, costOf, costTotal, logAudit, nextId, roomFree, seed, tableClash } from './store'
import type { CallRec, RoomResRec, Store, TableResRec, UserRec } from './store'
import { addDays, dateOf, diffDays, has, hhmmss, isoLocal, parseYmd, pct, r1, r2, timeMins, todayStr, weekday } from './util'

export class MockError extends Error {
  status: number
  extra: Obj
  constructor(message: string, status = 400, extra: Obj = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

let db: Store | null = null
const D = (): Store => (db ??= seed())
export function resetMockData() { db = seed() }

const TOKEN_PREFIX = 'mock-token-'
export const tokenFor = (u: UserRec) => TOKEN_PREFIX + u.id

// ---------------------------------------------------------------------------------------------------- helpers

interface Ctx { user: UserRec; q: Record<string, string>; body: Obj; m: string[] }
type Handler = (c: Ctx) => any
const routes: { method: string; re: RegExp; fn: Handler; auth: boolean }[] = []
const route = (method: string, path: string, fn: Handler, auth = true) => {
  routes.push({ method, re: new RegExp('^' + path.replace(/:n/g, '(\\d+)').replace(/:s/g, '([^/]+)') + '$'), fn, auth })
}

const fullName = (u: UserRec) => `${u.first_name} ${u.last_name}`.trim() || u.username
const can = (u: UserRec, page: string, action = 'view') => !!PERMS[u.role]?.[page]?.includes(action)
function need(u: UserRec, page: string, action = 'view') {
  if (!can(u, page, action)) throw new MockError('You do not have permission to do this', 403)
}
const allowedIds = (u: UserRec): number[] | null => (u.role === 'super_admin' ? null : u.branches)
function checkBranch(u: UserRec, id: number) {
  const ids = allowedIds(u)
  if (ids && !ids.includes(id)) throw new MockError('You do not have access to this branch', 403)
}
/** Branch visibility + optional ?branch= filter. */
function scoped<T extends { branch: number | null }>(items: T[], u: UserRec, bp?: string): T[] {
  const ids = allowedIds(u)
  let out = ids ? items.filter((x) => x.branch !== null && ids.includes(x.branch)) : items
  if (bp) {
    const n = Number(bp)
    if (Number.isNaN(n)) throw new MockError('Invalid branch')
    out = out.filter((x) => x.branch === n)
  }
  return out
}
const branchName = (id: number | null) => (id == null ? '' : D().branches.find((b) => b.id === id)?.name ?? '')
const audit = (u: UserRec, action: string, target = '', detail = '', branch: number | null = null) => logAudit(D(), u.username, action, target, detail, branch)

function paginate<T>(q: Record<string, string>, items: T[], ser: (x: T) => any, def = 25) {
  const page = Math.max(1, Number(q.page) || 1)
  const size = Math.min(200, Math.max(1, Number(q.page_size) || def))
  return { results: items.slice((page - 1) * size, page * size).map(ser), count: items.length, page, page_size: size }
}
const listOrAll = <T,>(q: Record<string, string>, items: T[], ser: (x: T) => any) =>
  q.all === '1' ? { results: items.slice(0, 2000).map(ser), count: items.length } : paginate(q, items, ser)

const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseYmd(s).getTime())
const isTime = (s: any) => typeof s === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(s)

// ---------------------------------------------------------------------------------------------------- auth

function userPayload(u: UserRec) {
  return {
    id: u.id, username: u.username, email: u.email, first_name: u.first_name, last_name: u.last_name, name: fullName(u),
    role: u.role, role_label: ROLE_LABELS[u.role], phone: u.phone, language: u.language, timezone: u.timezone,
    branches: [...u.branches], all_branches: u.role === 'super_admin',
    permissions: Object.fromEntries(Object.entries(PERMS[u.role] ?? {}).map(([p, a]) => [p, [...a].sort()])),
  }
}

route('POST', '/auth/login', (c) => {
  const username = String(c.body.username ?? '').trim()
  const u = D().users.find((x) => x.username === username)
  if (!u || !u.is_active || u.password !== String(c.body.password ?? '')) throw new MockError('Invalid username or password', 401)
  u.last_seen = Date.now()
  audit(u, 'auth.login', u.username)
  return { token: tokenFor(u), user: userPayload(u) }
}, false)
route('GET', '/auth/me', (c) => userPayload(c.user))
route('PATCH', '/auth/me', (c) => {
  const u = c.user, d = c.body
  for (const f of ['first_name', 'last_name', 'email', 'phone', 'language', 'timezone'] as const) if (f in d) (u as any)[f] = String(d[f] ?? '')
  audit(u, 'profile.update', u.username)
  return userPayload(u)
})
route('POST', '/auth/password', (c) => {
  if (c.user.password !== (c.body.current_password ?? '')) throw new MockError('Current password is incorrect')
  const n = c.body.new_password ?? ''
  if (n.length < 8) throw new MockError('New password must be at least 8 characters')
  c.user.password = n
  audit(c.user, 'auth.password_change', c.user.username)
  return { ok: true, token: tokenFor(c.user) }
})

// ---------------------------------------------------------------------------------------------------- branches / inventory

const BRANCH_FIELDS = ['name', 'region', 'city', 'state', 'address', 'latitude', 'longitude', 'timezone', 'phone', 'contact_person', 'kind', 'status', 'opening_time', 'closing_time', 'languages', 'inbound_numbers']
function branchDict(b: any) {
  const s = D()
  const rts = s.roomTypes.filter((t) => t.branch === b.id)
  return { ...b, room_types: rts.length, rooms: rts.reduce((n, t) => n + t.total_rooms, 0), tables: s.tables.filter((t) => t.branch === b.id && t.active).length }
}
function applyBranch(b: any, d: Obj) {
  for (const f of BRANCH_FIELDS) if (f in d) {
    let v = d[f]
    if (f === 'latitude' || f === 'longitude') v = v === '' || v === null ? null : Number(v)
    if ((f === 'opening_time' || f === 'closing_time') && v) v = hhmmss(String(v))
    b[f] = v
  }
  if (!String(b.name ?? '').trim()) throw new MockError('name: This field cannot be blank.')
  if (!String(b.city ?? '').trim()) throw new MockError('city: This field cannot be blank.')
  if (!['hotel', 'restaurant', 'both'].includes(b.kind)) throw new MockError('kind: Value is not a valid choice.')
  if (!['active', 'paused', 'archived'].includes(b.status)) throw new MockError('status: Value is not a valid choice.')
}
route('GET', '/branches', (c) => {
  const ids = allowedIds(c.user)
  let items = D().branches.filter((b) => !ids || ids.includes(b.id))
  if (c.q.q) items = items.filter((b) => has(b.name, c.q.q) || has(b.city, c.q.q) || has(b.state, c.q.q))
  items = [...items].sort((a, b) => a.name.localeCompare(b.name))
  return { results: items.map(branchDict), count: items.length }
})
route('POST', '/branches', (c) => {
  if (c.user.role !== 'super_admin') throw new MockError('Only a Super Admin can create branches', 403)
  const b: any = { id: nextId(D(), 'branch'), timezone: 'Asia/Kolkata', kind: 'both', status: 'active', opening_time: '07:00:00', closing_time: '23:00:00', languages: 'English, Hindi', region: '', state: '', address: '', latitude: null, longitude: null, phone: '', contact_person: '', inbound_numbers: '' }
  applyBranch(b, c.body)
  D().branches.push(b)
  audit(c.user, 'branch.create', b.name, '', b.id)
  return branchDict(b)
})
route('GET', '/branches/:n', (c) => { const b = findBranch(c); return branchDict(b) })
function findBranch(c: Ctx) {
  need(c.user, 'branches')
  const b = D().branches.find((x) => x.id === Number(c.m[1]))
  if (!b) throw new MockError('Not found', 404)
  checkBranch(c.user, b.id)
  return b
}
const patchBranch: Handler = (c) => {
  const b = findBranch(c)
  need(c.user, 'branches', 'edit')
  applyBranch(b, c.body)
  audit(c.user, 'branch.update', b.name, Object.keys(c.body).join(', '), b.id)
  return branchDict(b)
}
route('PATCH', '/branches/:n', patchBranch)
route('PUT', '/branches/:n', patchBranch)
route('DELETE', '/branches/:n', (c) => {
  const b = findBranch(c)
  need(c.user, 'branches', 'edit')
  if (c.user.role !== 'super_admin') throw new MockError('Only a Super Admin can delete branches', 403)
  b.status = 'archived'
  audit(c.user, 'branch.archive', b.name, '', b.id)
  return { ok: true, archived: true }
})

// Room types and dining tables share one pattern.
function inventory(path: string, key: 'roomTypes' | 'tables', label: string, fields: string[], validate: (r: any) => void, nums: string[]) {
  const list = (c: Ctx) => {
    let items: any[] = scoped(D()[key] as any[], c.user, c.q.branch)
    if (c.q.branch_id) items = items.filter((x) => String(x.branch) === c.q.branch_id)
    if (c.q.q) items = items.filter((x) => has(x.name, c.q.q))
    items = [...items].sort((a, b) => a.branch - b.branch || a.name.localeCompare(b.name, undefined, { numeric: true }))
    return listOrAll(c.q, items, (x) => x)
  }
  route('GET', path, list)
  route('POST', path, (c) => {
    need(c.user, 'branches', 'edit')
    const rec: any = { id: 0, branch: null }
    assignFields(rec, c.body, fields, nums)
    if (!rec.branch) throw new MockError('branch is required')
    if (!D().branches.some((b) => b.id === rec.branch)) throw new MockError('branch: Branch does not exist')
    checkBranch(c.user, rec.branch)
    validate(rec)
    rec.id = nextId(D(), key === 'roomTypes' ? 'rt' : 'table')
    ;(D()[key] as any[]).push(rec)
    audit(c.user, `${label}.create`, `${label} #${rec.id}`, rec.name, rec.branch)
    return rec
  })
  const find = (c: Ctx) => {
    const rec: any = (D()[key] as any[]).find((x) => x.id === Number(c.m[1]))
    if (!rec) throw new MockError('Not found', 404)
    checkBranch(c.user, rec.branch)
    return rec
  }
  route('GET', path + '/:n', (c) => find(c))
  const patch: Handler = (c) => {
    const rec = find(c)
    need(c.user, 'branches', 'edit')
    const copy = { ...rec }
    assignFields(copy, c.body, fields, nums)
    checkBranch(c.user, copy.branch)
    validate(copy)
    Object.assign(rec, copy)
    audit(c.user, `${label}.update`, `${label} #${rec.id}`, Object.keys(c.body).join(', '), rec.branch)
    return rec
  }
  route('PATCH', path + '/:n', patch)
  route('PUT', path + '/:n', patch)
  route('DELETE', path + '/:n', (c) => {
    const rec = find(c)
    need(c.user, 'branches', 'delete')
    if (key === 'roomTypes' && D().roomRes.some((r) => r.room_type === rec.id)) throw new MockError('This room type has reservations and cannot be deleted', 409)
    audit(c.user, `${label}.delete`, `${label} #${rec.id}`, rec.name, rec.branch)
    D()[key] = (D()[key] as any[]).filter((x) => x.id !== rec.id) as any
    if (key === 'tables') D().tableRes.forEach((r) => { if (r.table === rec.id) r.table = null })
    return { ok: true }
  })
}
function assignFields(rec: any, d: Obj, fields: string[], nums: string[]) {
  for (const f of fields) {
    if (!(f in d)) continue
    let v = d[f]
    if (nums.includes(f)) {
      if (v === '' || v === null || Number.isNaN(Number(v))) throw new MockError(`${f}: Enter a number.`)
      v = Number(v)
    } else if (f === 'branch') v = v ? Number(v) : null
    else if (f === 'active') v = !!v
    else v = v ?? ''
    rec[f] = v
  }
}
inventory('/room-types', 'roomTypes', 'RoomType', ['branch', 'name', 'rate', 'total_rooms', 'capacity', 'description'], (r) => {
  if (!String(r.name ?? '').trim()) throw new MockError('name: This field cannot be blank.')
  if (r.total_rooms < 0 || r.capacity < 0 || r.rate < 0) throw new MockError('Values cannot be negative')
}, ['rate', 'total_rooms', 'capacity'])
inventory('/tables', 'tables', 'Table', ['branch', 'name', 'seats', 'zone', 'active'], (r) => {
  if (!String(r.name ?? '').trim()) throw new MockError('name: This field cannot be blank.')
  if (!['indoor', 'outdoor', 'private'].includes(r.zone)) throw new MockError('zone: Value is not a valid choice.')
  if (r.seats < 1) throw new MockError('seats: Must be at least 1')
}, ['seats'])

// ---------------------------------------------------------------------------------------------------- knowledge base

const kbOut = (e: any) => ({ id: e.id, branch: e.branch, category: e.category, title: e.title, content: e.content, tags: e.tags, enabled: e.enabled, status: e.status, updated_at: isoLocal(e.updated), updated_by: e.updated_by, branch_name: e.branch ? branchName(e.branch) : 'All branches' })
function kbVisible(c: Ctx) {
  const ids = allowedIds(c.user)
  let items = D().kb.filter((e) => !ids || e.branch === null || ids.includes(e.branch))
  if (c.q.branch) items = items.filter((e) => e.branch === Number(c.q.branch) || e.branch === null)
  return items
}
function kbValidate(e: any) {
  if (!String(e.title ?? '').trim()) throw new MockError('title: This field cannot be blank.')
  if (!String(e.content ?? '').trim()) throw new MockError('content: This field cannot be blank.')
  if (!KB_CATEGORIES.includes(e.category)) throw new MockError('category: Value is not a valid choice.')
}
function kbSaved(c: Ctx, e: any) {
  D().kbVersions.push({ id: nextId(D(), 'kbv'), entry: e.id, title: e.title, content: e.content, created_by: c.user.username, created: Date.now() })
  e.status = 'live'
}
route('GET', '/kb', (c) => {
  let items = kbVisible(c)
  if (c.q.q) items = items.filter((e) => has(e.title, c.q.q) || has(e.content, c.q.q) || has(e.tags, c.q.q))
  if (c.q.category) items = items.filter((e) => e.category === c.q.category)
  if (c.q.status) items = items.filter((e) => e.status === c.q.status)
  items = [...items].sort((a, b) => b.updated - a.updated)
  return listOrAll(c.q, items, kbOut)
})
route('POST', '/kb', (c) => {
  need(c.user, 'kb', 'edit')
  const d = c.body
  const branch = d.branch ? Number(d.branch) : null
  if (branch) checkBranch(c.user, branch)
  else if (allowedIds(c.user)) throw new MockError('Only a Super Admin can create group-wide entries', 403)
  const e = { id: nextId(D(), 'kb'), branch, category: d.category ?? 'faq', title: String(d.title ?? ''), content: String(d.content ?? ''), tags: String(d.tags ?? ''), enabled: d.enabled ?? true, status: 'indexing', updated: Date.now(), updated_by: c.user.username }
  kbValidate(e)
  D().kb.push(e)
  kbSaved(c, e)
  audit(c.user, 'KB.create', `KB #${e.id}`, e.title, branch)
  return kbOut(e)
})
route('POST', '/kb/import', (c) => {
  need(c.user, 'kb', 'edit')
  const branch = c.body.branch ? Number(c.body.branch) : null
  if (branch) checkBranch(c.user, branch)
  else if (allowedIds(c.user)) throw new MockError('Only a Super Admin can add group-wide entries', 403)
  let created = 0
  for (const it of (c.body.entries ?? []).slice(0, 500)) {
    if (!it.title || !it.content) continue
    const e = { id: nextId(D(), 'kb'), branch, category: KB_CATEGORIES.includes(it.category) ? it.category : 'faq', title: String(it.title).slice(0, 200), content: String(it.content), tags: String(it.tags ?? '').slice(0, 200), enabled: true, status: 'indexing', updated: Date.now(), updated_by: c.user.username }
    D().kb.push(e)
    kbSaved(c, e)
    created++
  }
  audit(c.user, 'KB.import', `${created} entries`)
  return { created }
})
route('GET', '/kb/unanswered', (c) => {
  need(c.user, 'kb')
  const calls = scoped(D().calls.filter((x) => x.intent === 'unanswered'), c.user, c.q.branch).sort((a, b) => b.started - a.started).slice(0, 50)
  return { results: calls.map((x) => ({ call_id: x.id, question: x.transcript.find((t) => t.speaker === 'caller')?.text ?? x.summary, branch: x.branch, at: isoLocal(x.started) })) }
})
const kbFind = (c: Ctx, action = 'view') => {
  need(c.user, 'kb', action)
  const e = D().kb.find((x) => x.id === Number(c.m[1]))
  if (!e) throw new MockError('Not found', 404)
  if (e.branch) checkBranch(c.user, e.branch)
  return e
}
route('GET', '/kb/:n', (c) => kbOut(kbFind(c)))
const kbPatch: Handler = (c) => {
  const e = kbFind(c, 'edit')
  const d = c.body
  const copy = { ...e }
  for (const f of ['branch', 'category', 'title', 'content', 'tags', 'enabled'] as const) if (f in d) (copy as any)[f] = f === 'branch' ? (d.branch ? Number(d.branch) : null) : f === 'enabled' ? !!d[f] : d[f]
  if (copy.branch) checkBranch(c.user, copy.branch)
  else if (allowedIds(c.user)) throw new MockError('Only a Super Admin can make entries group-wide', 403)
  kbValidate(copy)
  const changedText = copy.title !== e.title || copy.content !== e.content
  Object.assign(e, copy, { updated: Date.now(), updated_by: c.user.username })
  if (changedText || ('title' in d || 'content' in d)) kbSaved(c, e)
  audit(c.user, 'KB.update', `KB #${e.id}`, Object.keys(d).join(', '), e.branch)
  return kbOut(e)
}
route('PATCH', '/kb/:n', kbPatch)
route('PUT', '/kb/:n', kbPatch)
route('DELETE', '/kb/:n', (c) => {
  const e = kbFind(c, 'delete')
  audit(c.user, 'KB.delete', `KB #${e.id}`, e.title, e.branch)
  D().kb = D().kb.filter((x) => x.id !== e.id)
  D().kbVersions = D().kbVersions.filter((v) => v.entry !== e.id)
  return { ok: true }
})
route('GET', '/kb/:n/versions', (c) => {
  const e = kbFind(c)
  return { results: D().kbVersions.filter((v) => v.entry === e.id).sort((a, b) => b.created - a.created || b.id - a.id).slice(0, 30).map((v) => ({ id: v.id, title: v.title, content: v.content, created_by: v.created_by, created_at: isoLocal(v.created) })) }
})
route('POST', '/kb/:n/restore/:n', (c) => {
  const e = kbFind(c, 'edit')
  const v = D().kbVersions.find((x) => x.id === Number(c.m[2]) && x.entry === e.id)
  if (!v) throw new MockError('Not found', 404)
  e.title = v.title; e.content = v.content; e.updated = Date.now(); e.updated_by = c.user.username
  kbSaved(c, e)
  audit(c.user, 'KB.restore', `KB #${e.id}`, `version ${v.id}`)
  return kbOut(e)
})

// ---------------------------------------------------------------------------------------------------- reservations

const roomOut = (r: RoomResRec) => {
  const rt = D().roomTypes.find((t) => t.id === r.room_type)
  return { id: r.id, branch: r.branch, room_type: r.room_type, room_number: r.room_number, guest_name: r.guest_name, phone: r.phone, email: r.email, check_in: r.check_in, check_out: r.check_out, guests: r.guests, status: r.status, source: r.source, rate: r.rate, notes: r.notes, call: r.call, created_at: isoLocal(r.created), branch_name: branchName(r.branch), room_type_name: rt?.name ?? '', nights: diffDays(r.check_in, r.check_out) }
}
const tableOut = (r: TableResRec) => ({ id: r.id, branch: r.branch, table: r.table, guest_name: r.guest_name, phone: r.phone, date: r.date, time: r.time, party_size: r.party_size, duration_min: r.duration_min, status: r.status, source: r.source, occasion: r.occasion, notes: r.notes, call: r.call, created_at: isoLocal(r.created), branch_name: branchName(r.branch), table_name: D().tables.find((t) => t.id === r.table)?.name ?? '' })
const ROOM_STATUS = ['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show']
const TABLE_STATUS = ['pending', 'confirmed', 'arrived', 'completed', 'cancelled', 'no_show']

function roomApply(rec: any, d: Obj) {
  for (const f of ['branch', 'room_type', 'room_number', 'guest_name', 'phone', 'email', 'check_in', 'check_out', 'guests', 'status', 'source', 'rate', 'notes', 'call']) {
    if (!(f in d)) continue
    let v = d[f]
    if (['branch', 'room_type', 'call'].includes(f)) v = v ? Number(v) : null
    else if (['guests', 'rate'].includes(f)) { if (Number.isNaN(Number(v)) || v === '') throw new MockError(`${f}: Enter a number.`); v = Number(v) }
    else v = v ?? ''
    rec[f] = v
  }
}
function roomCheck(c: Ctx, r: any) {
  if (!r.branch) throw new MockError('branch is required')
  checkBranch(c.user, r.branch)
  if (!String(r.guest_name ?? '').trim()) throw new MockError('guest_name: This field cannot be blank.')
  if (!isDate(r.check_in) || !isDate(r.check_out)) throw new MockError('check_in / check_out: Enter valid dates (YYYY-MM-DD).')
  if (!ROOM_STATUS.includes(r.status)) throw new MockError('status: Value is not a valid choice.')
  if (r.guests < 1) throw new MockError('guests: Must be at least 1')
  const rt = D().roomTypes.find((t) => t.id === r.room_type)
  if (!rt) throw new MockError('room_type: This field cannot be null.')
  if (r.check_out <= r.check_in) throw new MockError('Check-out must be after check-in')
  if (rt.branch !== r.branch) throw new MockError('Room type does not belong to this branch')
  if (INACTIVE_ROOM.includes(r.status)) return
  if (roomFree(D(), rt, r.check_in, r.check_out, r.id || null) <= 0) throw new MockError(`No ${rt.name} rooms available for these dates`, 409)
}
route('GET', '/room-reservations', (c) => {
  let items = scoped(D().roomRes, c.user, c.q.branch)
  if (c.q.room_type) items = items.filter((r) => String(r.room_type) === c.q.room_type)
  if (c.q.source) items = items.filter((r) => r.source === c.q.source)
  if (c.q.status) items = items.filter((r) => r.status === c.q.status)
  if (c.q.from) items = items.filter((r) => r.check_out >= c.q.from)
  if (c.q.to) items = items.filter((r) => r.check_in <= c.q.to)
  if (c.q.q) items = items.filter((r) => has(r.guest_name, c.q.q) || has(r.phone, c.q.q) || has(r.room_number, c.q.q))
  items = [...items].sort((a, b) => (a.check_in < b.check_in ? -1 : a.check_in > b.check_in ? 1 : a.id - b.id))
  return listOrAll(c.q, items, roomOut)
})
route('POST', '/room-reservations', (c) => {
  need(c.user, 'room_res', 'edit')
  const rec: any = { id: 0, branch: null, room_type: null, room_number: '', guest_name: '', phone: '', email: '', check_in: '', check_out: '', guests: 1, status: 'confirmed', source: 'ai', rate: 0, notes: '', call: null }
  roomApply(rec, c.body)
  roomCheck(c, rec)
  const now = Date.now()
  rec.id = nextId(D(), 'room'); rec.created = now; rec.updated = now
  D().roomRes.push(rec)
  audit(c.user, 'RoomReservation.create', `RoomReservation #${rec.id}`, rec.guest_name, rec.branch)
  return roomOut(rec)
})
const roomFind = (c: Ctx) => {
  need(c.user, 'room_res')
  const r = D().roomRes.find((x) => x.id === Number(c.m[1]))
  if (!r) throw new MockError('Not found', 404)
  checkBranch(c.user, r.branch)
  return r
}
route('GET', '/room-reservations/:n', (c) => roomOut(roomFind(c)))
const roomPatch: Handler = (c) => {
  const r = roomFind(c)
  need(c.user, 'room_res', 'edit')
  const copy = { ...r }
  roomApply(copy, c.body)
  roomCheck(c, copy)
  Object.assign(r, copy, { updated: Date.now() })
  audit(c.user, 'RoomReservation.update', `RoomReservation #${r.id}`, Object.keys(c.body).join(', '), r.branch)
  return roomOut(r)
}
route('PATCH', '/room-reservations/:n', roomPatch)
route('PUT', '/room-reservations/:n', roomPatch)
route('DELETE', '/room-reservations/:n', (c) => {
  const r = roomFind(c)
  need(c.user, 'room_res', 'delete')
  audit(c.user, 'RoomReservation.delete', `RoomReservation #${r.id}`, r.guest_name, r.branch)
  D().roomRes = D().roomRes.filter((x) => x.id !== r.id)
  return { ok: true }
})
route('GET', '/room-reservations/availability', (c) => {
  need(c.user, 'room_res')
  if (!isDate(c.q.from) || !isDate(c.q.to)) throw new MockError('from and to dates (YYYY-MM-DD) are required')
  if (c.q.to <= c.q.from) throw new MockError('to must be after from')
  const types = scoped(D().roomTypes, c.user, c.q.branch)
  return { results: types.map((rt) => ({ room_type: rt.id, name: rt.name, branch: rt.branch, total: rt.total_rooms, free: roomFree(D(), rt, c.q.from, c.q.to, c.q.exclude ? Number(c.q.exclude) : null), rate: rt.rate })) }
})

function tableApply(rec: any, d: Obj) {
  for (const f of ['branch', 'table', 'guest_name', 'phone', 'date', 'time', 'party_size', 'duration_min', 'status', 'source', 'occasion', 'notes', 'call']) {
    if (!(f in d)) continue
    let v = d[f]
    if (['branch', 'table', 'call'].includes(f)) v = v ? Number(v) : null
    else if (['party_size', 'duration_min'].includes(f)) { if (Number.isNaN(Number(v)) || v === '') throw new MockError(`${f}: Enter a number.`); v = Number(v) }
    else if (f === 'time') v = hhmmss(String(v ?? ''))
    else v = v ?? ''
    rec[f] = v
  }
}
function tableCheck(c: Ctx, r: any) {
  if (!r.branch) throw new MockError('branch is required')
  checkBranch(c.user, r.branch)
  if (!String(r.guest_name ?? '').trim()) throw new MockError('guest_name: This field cannot be blank.')
  if (!isDate(r.date)) throw new MockError('date: Enter a valid date (YYYY-MM-DD).')
  if (!isTime(r.time)) throw new MockError('time: Enter a valid time.')
  if (!TABLE_STATUS.includes(r.status)) throw new MockError('status: Value is not a valid choice.')
  if (r.party_size < 1) throw new MockError('party_size: Must be at least 1')
  if (r.duration_min < 15) throw new MockError('duration_min: Must be at least 15')
  const t = r.table ? D().tables.find((x) => x.id === r.table) : null
  if (r.table && !t) throw new MockError('table: Table does not exist')
  if (t && t.branch !== r.branch) throw new MockError('Table does not belong to this branch')
  if (t && t.seats < r.party_size) throw new MockError(`${t.name} seats ${t.seats}; party is ${r.party_size}`)
  if (INACTIVE_TABLE.includes(r.status) || !t) return
  const o = tableClash(D(), t.id, r.date, r.time, r.duration_min, r.id || null)
  if (o) throw new MockError(`${t.name} is already booked then (${o.guest_name})`, 409)
}
route('GET', '/table-reservations', (c) => {
  let items = scoped(D().tableRes, c.user, c.q.branch)
  if (c.q.table) items = items.filter((r) => String(r.table) === c.q.table)
  if (c.q.source) items = items.filter((r) => r.source === c.q.source)
  if (c.q.status) items = items.filter((r) => r.status === c.q.status)
  if (c.q.from) items = items.filter((r) => r.date >= c.q.from)
  if (c.q.to) items = items.filter((r) => r.date <= c.q.to)
  if (c.q.q) items = items.filter((r) => has(r.guest_name, c.q.q) || has(r.phone, c.q.q) || has(r.occasion, c.q.q))
  items = [...items].sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : a.date + a.time > b.date + b.time ? 1 : a.id - b.id))
  return listOrAll(c.q, items, tableOut)
})
route('POST', '/table-reservations', (c) => {
  need(c.user, 'table_res', 'edit')
  const rec: any = { id: 0, branch: null, table: null, guest_name: '', phone: '', date: '', time: '', party_size: 2, duration_min: 90, status: 'confirmed', source: 'ai', occasion: '', notes: '', call: null }
  tableApply(rec, c.body)
  tableCheck(c, rec)
  const now = Date.now()
  rec.id = nextId(D(), 'tres'); rec.created = now; rec.updated = now
  D().tableRes.push(rec)
  audit(c.user, 'TableReservation.create', `TableReservation #${rec.id}`, rec.guest_name, rec.branch)
  return tableOut(rec)
})
const tableFind = (c: Ctx) => {
  need(c.user, 'table_res')
  const r = D().tableRes.find((x) => x.id === Number(c.m[1]))
  if (!r) throw new MockError('Not found', 404)
  checkBranch(c.user, r.branch)
  return r
}
route('GET', '/table-reservations/:n', (c) => tableOut(tableFind(c)))
const tablePatch: Handler = (c) => {
  const r = tableFind(c)
  need(c.user, 'table_res', 'edit')
  const copy = { ...r }
  tableApply(copy, c.body)
  tableCheck(c, copy)
  Object.assign(r, copy, { updated: Date.now() })
  audit(c.user, 'TableReservation.update', `TableReservation #${r.id}`, Object.keys(c.body).join(', '), r.branch)
  return tableOut(r)
}
route('PATCH', '/table-reservations/:n', tablePatch)
route('PUT', '/table-reservations/:n', tablePatch)
route('DELETE', '/table-reservations/:n', (c) => {
  const r = tableFind(c)
  need(c.user, 'table_res', 'delete')
  audit(c.user, 'TableReservation.delete', `TableReservation #${r.id}`, r.guest_name, r.branch)
  D().tableRes = D().tableRes.filter((x) => x.id !== r.id)
  return { ok: true }
})
route('GET', '/table-reservations/availability', (c) => {
  need(c.user, 'table_res')
  const branch = Number(c.q.branch)
  if (!c.q.branch || !isDate(c.q.date) || !isTime(c.q.time) || Number.isNaN(branch)) throw new MockError('branch, date and time are required')
  checkBranch(c.user, branch)
  const party = Number(c.q.party ?? 1), dur = Number(c.q.duration ?? 90)
  const a = timeMins(c.q.time)
  const busy = new Set<number>()
  for (const r of D().tableRes) {
    if (r.branch !== branch || r.date !== c.q.date || INACTIVE_TABLE.includes(r.status) || !r.table) continue
    if (c.q.exclude && r.id === Number(c.q.exclude)) continue
    if (timeMins(r.time) < a + dur && timeMins(r.time) + r.duration_min > a) busy.add(r.table)
  }
  return { results: D().tables.filter((t) => t.branch === branch && t.active).sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })).map((t) => ({ table: t.id, name: t.name, seats: t.seats, zone: t.zone, free: !busy.has(t.id), fits: t.seats >= party })) }
})
route('POST', '/table-reservations/:n/move', (c) => {
  need(c.user, 'table_res', 'edit')
  const r = tableFind(c)
  const d = c.body
  const date = d.date ?? r.date, time = hhmmss(String(d.time ?? r.time).slice(0, 8)), table = 'table' in d ? (d.table ? Number(d.table) : null) : r.table
  if (!isDate(date) || !isTime(time)) throw new MockError('Invalid date or time')
  if (table) {
    const t = D().tables.find((x) => x.id === table)
    if (!t || t.branch !== r.branch) throw new MockError('Table does not belong to this branch')
    const o = tableClash(D(), table, date, time, r.duration_min, r.id)
    if (o) throw new MockError(`Table is already booked at that time (${o.guest_name})`, 409)
  }
  r.date = date; r.time = time; r.table = table; r.updated = Date.now()
  audit(c.user, 'TableReservation.move', `#${r.id}`, `${date} ${time}`, r.branch)
  return tableOut(r)
})

// ---------------------------------------------------------------------------------------------------- calls

const unmask = (u: UserRec) => u.role === 'super_admin' || u.role === 'manager'
const maskNumber = (n: string) => (n.length < 6 ? n : n.slice(0, 3) + '•'.repeat(n.length - 6) + n.slice(-3))
function callRow(call: CallRec, u: UserRec, detail = false): any {
  const d: any = {
    id: call.id, branch: call.branch, branch_name: branchName(call.branch), caller_number: unmask(u) ? call.caller_number : maskNumber(call.caller_number),
    caller_name: unmask(u) ? call.caller_name : call.caller_name.split(' ')[0] ?? '', direction: call.direction, started_at: isoLocal(call.started),
    ended_at: call.ended ? isoLocal(call.ended) : null, duration_sec: call.duration_sec, status: call.status, state: call.state, outcome: call.outcome,
    intent: call.intent, language: call.language, sentiment: Math.round(call.sentiment * 100) / 100, cost: r2(costTotal(call)), avg_latency_ms: call.avg_latency_ms,
    tags: call.tags, flagged: call.flagged, has_recording: call.status !== 'missed' && (call.duration_sec > 0 || call.status === 'live'), summary: call.summary,
  }
  d.cost = Math.round(costTotal(call) * 10000) / 10000
  if (detail) {
    d.cost_breakdown = { ...call.cost }
    d.transcript = call.transcript
    d.notes = call.notes
    d.ended_by = call.ended_by
    d.end_reason = call.end_reason
    d.reservations = {
      rooms: D().roomRes.filter((r) => r.call === call.id).map((r) => ({ id: r.id, guest_name: r.guest_name, check_in: r.check_in, check_out: r.check_out, status: r.status })),
      tables: D().tableRes.filter((r) => r.call === call.id).map((r) => ({ id: r.id, guest_name: r.guest_name, date: r.date, time: r.time, status: r.status })),
    }
  }
  return d
}
route('GET', '/calls', (c) => {
  need(c.user, 'calls')
  const q = c.q
  let items = scoped(D().calls, c.user, q.branch)
  items = q.status ? items.filter((x) => x.status === q.status) : items.filter((x) => x.status !== 'live')
  if (q.outcome) items = items.filter((x) => x.outcome === q.outcome)
  if (q.from) items = items.filter((x) => dateOf(x.started) >= q.from)
  if (q.to) items = items.filter((x) => dateOf(x.started) <= q.to)
  if (q.flagged === '1') items = items.filter((x) => x.flagged)
  if (q.min_duration) items = items.filter((x) => x.duration_sec >= Number(q.min_duration))
  if (q.sentiment === 'negative') items = items.filter((x) => x.sentiment < -0.2)
  const term = (q.q ?? '').trim()
  if (term) {
    const withTx = (q.transcripts ?? '1') === '1'
    items = items.filter((x) => has(x.caller_number, term) || has(x.summary, term) || has(x.tags, term) || has(x.notes, term)
      || (unmask(c.user) && has(x.caller_name, term)) || (withTx && x.transcript.some((t) => has(t.text, term))))
  }
  items = [...items].sort((a, b) => b.started - a.started)
  return paginate(q, items, (x) => callRow(x, c.user))
})
const callFind = (c: Ctx, live = false) => {
  const call = scoped(D().calls, c.user).find((x) => x.id === Number(c.m[1]) && (!live || x.status === 'live'))
  if (!call) throw new MockError(live ? 'This call is not live (it may have already ended)' : 'Not found', 404)
  return call
}
route('GET', '/calls/:n', (c) => {
  need(c.user, 'calls')
  const call = callFind(c)
  audit(c.user, 'call.view', `call #${call.id}`, '', call.branch)
  return callRow(call, c.user, true)
})
route('PATCH', '/calls/:n', (c) => {
  need(c.user, 'calls')
  const call = callFind(c)
  need(c.user, 'calls', 'edit')
  for (const f of ['notes', 'tags'] as const) if (f in c.body) call[f] = String(c.body[f]).slice(0, 2000)
  if ('flagged' in c.body) call.flagged = !!c.body.flagged
  audit(c.user, 'call.update', `call #${call.id}`, Object.keys(c.body).join(', '), call.branch)
  return callRow(call, c.user, true)
})
route('DELETE', '/calls/:n', (c) => {
  need(c.user, 'calls')
  const call = callFind(c)
  if (!can(c.user, 'calls', 'delete')) throw new MockError('You do not have permission to delete recordings', 403)
  audit(c.user, 'call.delete', `call #${call.id}`, call.caller_number, call.branch)
  D().calls = D().calls.filter((x) => x.id !== call.id)
  D().roomRes.forEach((r) => { if (r.call === call.id) r.call = null })
  D().tableRes.forEach((r) => { if (r.call === call.id) r.call = null })
  return { ok: true }
})

// Live calls are advanced from wall-clock time, exactly like the real demo backend.
const STATES = ['listening', 'thinking', 'speaking', 'listening', 'speaking']
function liveView(call: CallRec, now: number) {
  const sc = SCENARIOS[call.id % SCENARIOS.length]
  const elapsed = Math.max(0, Math.floor((now - call.started) / 1000))
  const shown = Math.min(sc.lines.length, 1 + Math.floor(elapsed / 6))
  call.transcript = sc.lines.slice(0, shown).map(([speaker, text], i) => ({ speaker: speaker as any, text, t: i * 6 }))
  call.duration_sec = elapsed
  call.state = shown >= sc.lines.length ? 'hold' : STATES[Math.floor(elapsed / 3) % STATES.length]
  call.sentiment = [0.4, 0.2, -0.1][call.id % 3]
  call.intent = sc.intent
  call.cost = costOf(elapsed)
  call.avg_latency_ms = 620 + ((call.id * 37) % 400)
  return call
}
route('GET', '/live-calls', (c) => {
  need(c.user, 'live')
  const now = Date.now()
  const rows = scoped(D().calls.filter((x) => x.status === 'live'), c.user, c.q.branch).sort((a, b) => a.started - b.started).map((x) => {
    const v = liveView(x, now)
    return callRow(v, c.user, true)
  })
  return { results: rows, active: rows.length, capacity: 20, can_listen: can(c.user, 'live', 'listen'), can_end: can(c.user, 'live', 'end') }
})
route('POST', '/live-calls/simulate', (c) => {
  need(c.user, 'live', 'end')
  const ids = allowedIds(c.user)
  const pool = D().branches.filter((b) => b.status === 'active' && (!ids || ids.includes(b.id)))
  const b = c.body.branch ? pool.find((x) => x.id === Number(c.body.branch)) : pool[0]
  if (!b) throw new MockError('No active branch available')
  const n = D().calls.length + 1
  const call: CallRec = { id: nextId(D(), 'call'), branch: b.id, caller_number: `+91 9${String((n * 7919) % 100000000).padStart(8, '0')}`, caller_name: '', direction: 'inbound', started: Date.now(), ended: null, duration_sec: 0, status: 'live', state: 'listening', outcome: '', intent: '', language: 'en', sentiment: 0, avg_latency_ms: 0, transcript: [], summary: '', notes: '', tags: '', flagged: false, ended_by: '', end_reason: '', cost: costOf(0) }
  D().calls.push(call)
  audit(c.user, 'live.simulate', `call #${call.id}`, '', b.id)
  return callRow(liveView(call, Date.now()), c.user)
})
route('POST', '/live-calls/:n/end', (c) => {
  need(c.user, 'live', 'end')
  const call = callFind(c, true)
  const reason = String(c.body.reason ?? '').trim()
  if (!reason) throw new MockError('Please give a reason for ending the call')
  const now = Date.now()
  liveView(call, now)
  if (c.body.play_closing) call.transcript = [...call.transcript, { speaker: 'agent', text: 'Thank you for calling. Goodbye!', t: call.duration_sec }]
  call.status = 'completed'; call.ended = now; call.state = ''; call.outcome = 'abandoned'
  call.ended_by = c.user.username; call.end_reason = reason.slice(0, 200)
  audit(c.user, 'live.end', `call #${call.id}`, reason, call.branch)
  return { ok: true, call: callRow(call, c.user) }
})
route('POST', '/live-calls/:n/listen', (c) => {
  need(c.user, 'live', 'listen')
  const call = callFind(c, true)
  audit(c.user, 'live.listen', `call #${call.id}`, '', call.branch)
  return { stream: 'simulated', audio_url: `/api/calls/${call.id}/audio`, one_way: true }
})

// ---------------------------------------------------------------------------------------------------- audio (placeholder tone)

const wavCache = new Map<number, string>()
function toneWavUrl(seconds: number) {
  const sec = Math.max(1, Math.min(Math.floor(seconds), 20))
  const hit = wavCache.get(sec)
  if (hit) return hit
  const rate = 8000, n = sec * rate
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const freq = 220 + 40 * Math.sin(t * 1.3) + 60 * (Math.floor(t * 2) % 3)
    const env = 0.5 * (0.5 + 0.5 * Math.sin(t * 3.1)) * (Math.min(1, t * 4) * Math.min(1, (sec - t) * 4))
    v.setInt16(44 + i * 2, Math.round(9000 * env * Math.sin(2 * Math.PI * freq * t)), true)
  }
  const url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
  wavCache.set(sec, url)
  return url
}
export function mockMediaUrl(path: string): string {
  const m = /^\/calls\/(\d+)\/audio/.exec(path)
  const call = m ? D().calls.find((x) => x.id === Number(m[1])) : null
  return toneWavUrl(call?.duration_sec || 8)
}

// ---------------------------------------------------------------------------------------------------- dashboard

const MAX_DAYS = 366
function parseRange(q: Record<string, string>): [string, string] {
  const today = todayStr()
  const r = q.range ?? '7d'
  if (r === 'today') return [today, today]
  if (r === '7d') return [addDays(today, -6), today]
  if (r === '30d') return [addDays(today, -29), today]
  if (r === 'custom') {
    if (!isDate(q.from) || !isDate(q.to)) throw new MockError('Custom range needs from and to dates (YYYY-MM-DD)')
    if (q.to < q.from) throw new MockError('The end date must be on or after the start date')
    if (diffDays(q.from, q.to) >= MAX_DAYS) throw new MockError(`Custom range cannot exceed ${MAX_DAYS} days`)
    return [q.from, q.to]
  }
  throw new MockError('range must be today, 7d, 30d or custom')
}
const daysBetween = (a: string, b: string) => Array.from({ length: diffDays(a, b) + 1 }, (_, i) => addDays(a, i))
const inRange = (d: string, a: string, b: string) => d >= a && d <= b
const countBy = <T,>(xs: T[], key: (x: T) => string) => {
  const m = new Map<string, number>()
  for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

function buildReport(u: UserRec, q: Record<string, string>, start: string, end: string) {
  const s = D()
  const calls = scoped(s.calls, u, q.branch).filter((x) => inRange(dateOf(x.started), start, end))
  const rooms = scoped(s.roomRes, u, q.branch)
  const tables = scoped(s.tableRes, u, q.branch)
  const roomsCreated = rooms.filter((r) => inRange(dateOf(r.created), start, end))
  const tablesCreated = tables.filter((r) => inRange(dateOf(r.created), start, end))
  const cancelledIn = <T extends { status: string; updated: number }>(xs: T[], a: string, b: string) => xs.filter((r) => r.status === 'cancelled' && inRange(dateOf(r.updated), a, b))
  const roomCancel = cancelledIn(rooms, start, end), tableCancel = cancelledIn(tables, start, end)

  const done = calls.filter((x) => x.status !== 'live')
  const answered = done.filter((x) => x.status === 'completed')
  const cost = calls.reduce((n, x) => n + costTotal(x), 0)
  const bookings = calls.filter((x) => x.outcome === 'room_booked' || x.outcome === 'table_booked').length
  const transferred = answered.filter((x) => x.outcome === 'transferred').length
  const lat = answered.map((x) => x.avg_latency_ms).filter(Boolean)
  const sent = answered.map((x) => x.sentiment)
  const kpis = {
    total_calls: calls.length, answered: answered.length, missed: done.filter((x) => x.status === 'missed').length, failed: done.filter((x) => x.status === 'failed').length,
    avg_duration_sec: answered.length ? Math.round(answered.reduce((n, x) => n + x.duration_sec, 0) / answered.length) : 0,
    total_cost: r2(cost), cost_per_call: calls.length ? r2(cost / calls.length) : 0, cost_per_booking: bookings ? r2(cost / bookings) : 0,
    room_reservations: roomsCreated.length, table_reservations: tablesCreated.length, cancellations: roomCancel.length + tableCancel.length,
    reschedules: calls.filter((x) => x.outcome === 'rescheduled').length, automation_rate: pct(answered.length - transferred, answered.length),
    escalation_rate: pct(transferred, answered.length), avg_latency_ms: lat.length ? Math.round(lat.reduce((n, x) => n + x, 0) / lat.length) : 0,
    avg_sentiment: sent.length ? r2(sent.reduce((n, x) => n + x, 0) / sent.length) : 0, ai_bookings: bookings,
  }

  const days = daysBetween(start, end)
  const byDay = new Map(days.map((d) => [d, { date: d, total: 0, answered: 0, missed: 0 }]))
  const costDay = new Map(days.map((d) => [d, { date: d, llm: 0, stt: 0, tts: 0, telephony: 0 }]))
  const heat = Array.from({ length: 7 }, () => new Array(24).fill(0))
  const outcomes: string[] = [], intents: string[] = []
  for (const x of calls) {
    const d = dateOf(x.started)
    const row = byDay.get(d)!
    row.total++
    if (x.status === 'completed') row.answered++
    else if (x.status === 'missed') row.missed++
    heat[weekday(x.started)][new Date(x.started).getHours()]++
    const cd = costDay.get(d)!
    cd.llm += x.cost.llm; cd.stt += x.cost.stt; cd.tts += x.cost.tts; cd.telephony += x.cost.telephony
    if (x.status === 'completed') outcomes.push(x.outcome || 'enquiry')
    if (x.intent) intents.push(x.intent)
  }
  for (const cd of costDay.values()) { cd.llm = r2(cd.llm); cd.stt = r2(cd.stt); cd.tts = r2(cd.tts); cd.telephony = r2(cd.telephony) }

  const per = new Map<string, { rooms: number; tables: number; cancellations: number; calls: number; cost: number }>()
  const pb = (id: number | null) => { const n = branchName(id); if (!per.has(n)) per.set(n, { rooms: 0, tables: 0, cancellations: 0, calls: 0, cost: 0 }); return per.get(n)! }
  roomsCreated.forEach((r) => { pb(r.branch).rooms++ })
  tablesCreated.forEach((r) => { pb(r.branch).tables++ })
  calls.forEach((x) => { if (x.branch) { const p = pb(x.branch); p.calls++; p.cost = r2(p.cost + costTotal(x)) } })
  roomCancel.forEach((r) => { pb(r.branch).cancellations++ })
  tableCancel.forEach((r) => { pb(r.branch).cancellations++ })

  // Occupancy
  const types = scoped(s.roomTypes, u, q.branch)
  const totalRooms = types.reduce((n, t) => n + t.total_rooms, 0)
  const stays = rooms.filter((r) => r.check_in <= end && r.check_out > start && !INACTIVE_ROOM.includes(r.status))
  const trend = days.map((d) => { const used = stays.filter((r) => r.check_in <= d && d < r.check_out).length; return { date: d, occupied: used, total: totalRooms, pct: pct(used, totalRooms) } })
  let ref = end < todayStr() ? end : todayStr()
  if (ref < start) ref = start
  const usedToday = stays.filter((r) => r.check_in <= ref && ref < r.check_out).length
  const allBranches = !q.branch
  const byType = types.map((t) => ({ name: allBranches ? `${branchName(t.branch)} · ${t.name}` : t.name, total: t.total_rooms, occupied: stays.filter((r) => r.room_type === t.id && r.check_in <= ref && ref < r.check_out).length }))
  const tbls = scoped(s.tables.filter((t) => t.active), u, q.branch)
  const dayRes = tables.filter((r) => r.date === ref && !INACTIVE_TABLE.includes(r.status))
  const booked = new Set(dayRes.filter((r) => r.table).map((r) => r.table as number))
  const tIds = new Set(tbls.map((t) => t.id))
  const bookedCount = [...booked].filter((id) => tIds.has(id)).length
  const slots = Array.from({ length: 12 }, (_, i) => {
    const hour = 11 + i
    const n = dayRes.filter((r) => { const m = timeMins(r.time); return (m <= hour * 60 && hour * 60 < m + r.duration_min) || Math.floor(m / 60) === hour }).length
    return { time: `${String(hour).padStart(2, '0')}:00`, booked: Math.min(n, tbls.length), total: tbls.length }
  })

  const span = diffDays(start, end) + 1
  const pstart = addDays(start, -span), pend = addDays(start, -1)
  const prevCalls = scoped(s.calls, u, q.branch).filter((x) => inRange(dateOf(x.started), pstart, pend))
  const previous = {
    total_calls: prevCalls.length, total_cost: r2(prevCalls.reduce((n, x) => n + costTotal(x), 0)),
    room_reservations: rooms.filter((r) => inRange(dateOf(r.created), pstart, pend)).length,
    table_reservations: tables.filter((r) => inRange(dateOf(r.created), pstart, pend)).length,
    cancellations: cancelledIn(rooms, pstart, pend).length + cancelledIn(tables, pstart, pend).length,
  }
  const sum = (k: 'llm' | 'stt' | 'tts' | 'telephony') => r2(calls.reduce((n, x) => n + x.cost[k], 0))
  return {
    range: { start, end, days: span, previous_start: pstart, previous_end: pend },
    kpis, previous, calls_by_day: [...byDay.values()], heatmap: heat,
    outcomes: countBy(outcomes, (x) => x).map(([key, count]) => ({ key, label: OUTCOME_LABELS[key] ?? key, count })),
    intents: countBy(intents, (x) => x).slice(0, 8).map(([intent, count]) => ({ intent, count })),
    cost_by_day: [...costDay.values()], cost_by_provider: { llm: sum('llm'), stt: sum('stt'), tts: sum('tts'), telephony: sum('telephony') },
    branches: [...per.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([branch, v]) => ({ branch, ...v })),
    occupancy: {
      reference_date: ref,
      rooms: { total: totalRooms, occupied: usedToday, vacant: Math.max(0, totalRooms - usedToday), pct: pct(usedToday, totalRooms), by_type: byType, trend },
      tables: { total: tbls.length, booked: bookedCount, empty: Math.max(0, tbls.length - bookedCount), reservations: dayRes.length, seats_total: tbls.reduce((n, t) => n + t.seats, 0), seats_booked: dayRes.reduce((n, r) => n + r.party_size, 0), by_slot: slots },
    },
    _calls: calls, _rooms: roomsCreated, _tables: tablesCreated,
  }
}
const strip = (rep: ReturnType<typeof buildReport>) => { const { _calls, _rooms, _tables, ...rest } = rep; void _calls; void _rooms; void _tables; return rest }
route('GET', '/dashboard/summary', (c) => { need(c.user, 'dashboard'); const [a, b] = parseRange(c.q); return strip(buildReport(c.user, c.q, a, b)) })
route('GET', '/billing/summary', (c) => {
  need(c.user, 'billing')
  const [a, b] = parseRange(c.q)
  const rep = buildReport(c.user, c.q, a, b)
  const by = new Map<string, { cost: number; calls: number; minutes: number }>()
  for (const x of rep._calls) {
    const n = x.branch ? branchName(x.branch) : 'Unassigned'
    const e = by.get(n) ?? { cost: 0, calls: 0, minutes: 0 }
    e.cost = r2(e.cost + costTotal(x)); e.calls++; e.minutes = r1(e.minutes + x.duration_sec / 60)
    by.set(n, e)
  }
  const today = todayStr()
  const monthStart = today.slice(0, 8) + '01'
  const mtd = scoped(D().calls, c.user, c.q.branch).filter((x) => inRange(dateOf(x.started), monthStart, today)).reduce((n, x) => n + costTotal(x), 0)
  const daysIn = diffDays(monthStart, today) + 1
  const dim = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0).getDate()
  return { range: rep.range, total: rep.kpis.total_cost, by_provider: rep.cost_by_provider, by_day: rep.cost_by_day, by_branch: [...by.entries()].map(([branch, v]) => ({ branch, ...v })), month_to_date: r2(mtd), forecast_month: daysIn ? r2((mtd / daysIn) * dim) : 0, cost_per_call: rep.kpis.cost_per_call, cost_per_booking: rep.kpis.cost_per_booking }
})
route('GET', '/dashboard/export', (c) => {
  need(c.user, 'dashboard', 'export')
  const [start, end] = parseRange(c.q)
  const rep = buildReport(c.user, c.q, start, end)
  const k = rep.kpis as Record<string, number>, prev = rep.previous as Record<string, number>
  const bname = c.q.branch ? branchName(Number(c.q.branch)) || 'All branches' : 'All branches'
  const occ = rep.occupancy
  const fmtTs = (ms: number) => { const d = new Date(ms); return `${dateOf(ms)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  const summary: Cell[][] = [['Report period', `${start} to ${end}`, ''], ['Branch', bname, ''], ['Generated', fmtTs(Date.now()), ''], ['', '', '']]
  for (const [label, key] of [['Total calls', 'total_calls'], ['Answered calls', 'answered'], ['Missed calls', 'missed'], ['Failed calls', 'failed'], ['Average call duration (sec)', 'avg_duration_sec'], ['Total call cost (INR)', 'total_cost'], ['Cost per call (INR)', 'cost_per_call'], ['Cost per AI booking (INR)', 'cost_per_booking'], ['Room reservations made', 'room_reservations'], ['Table reservations made', 'table_reservations'], ['Cancellations', 'cancellations'], ['Reschedules', 'reschedules'], ['Handled without a human (%)', 'automation_rate'], ['Escalated to a human (%)', 'escalation_rate'], ['Average latency (ms)', 'avg_latency_ms'], ['Average sentiment (-1 to 1)', 'avg_sentiment']] as const) {
    summary.push([label, k[key], prev[key] ?? ''])
  }
  summary.push(['', '', ''], [`Rooms occupied on ${occ.reference_date}`, `${occ.rooms.occupied} of ${occ.rooms.total}`, ''], [`Tables booked on ${occ.reference_date}`, `${occ.tables.booked} of ${occ.tables.total}`, ''])
  const blob = buildXlsx([
    { name: 'Summary', headers: ['Metric', 'This period', `Previous period (${rep.range.previous_start} to ${rep.range.previous_end})`], rows: summary, widths: [38, 28, 40] },
    { name: 'Calls by day', headers: ['Date', 'Total', 'Answered', 'Missed'], rows: rep.calls_by_day.map((d) => [d.date, d.total, d.answered, d.missed]) },
    { name: 'Costs by day', headers: ['Date', 'LLM', 'STT', 'TTS', 'Telephony', 'Total'], rows: rep.cost_by_day.map((d) => [d.date, d.llm, d.stt, d.tts, d.telephony, r2(d.llm + d.stt + d.tts + d.telephony)]) },
    { name: 'Branches', headers: ['Branch', 'Calls', 'Cost (INR)', 'Room reservations', 'Table reservations', 'Cancellations'], rows: rep.branches.map((b) => [b.branch, b.calls, b.cost, b.rooms, b.tables, b.cancellations]) },
    { name: 'Occupancy', headers: ['Date', 'Rooms occupied', 'Total rooms', 'Occupancy %'], rows: occ.rooms.trend.map((d) => [d.date, d.occupied, d.total, d.pct]) },
    { name: 'Calls', headers: ['ID', 'Started', 'Branch', 'Caller', 'Status', 'Outcome', 'Intent', 'Duration (sec)', 'Cost (INR)', 'Latency (ms)', 'Sentiment'], rows: [...rep._calls].sort((a, b) => a.started - b.started).map((x) => [x.id, fmtTs(x.started), branchName(x.branch), x.caller_number, x.status, OUTCOME_LABELS[x.outcome] ?? x.outcome, x.intent, x.duration_sec, r2(costTotal(x)), x.avg_latency_ms, r2(x.sentiment)]) },
    { name: 'Room reservations', headers: ['ID', 'Created', 'Branch', 'Guest', 'Room type', 'Check-in', 'Check-out', 'Guests', 'Status', 'Source', 'Rate (INR)'], rows: rep._rooms.map((r) => [r.id, fmtTs(r.created), branchName(r.branch), r.guest_name, D().roomTypes.find((t) => t.id === r.room_type)?.name ?? '', r.check_in, r.check_out, r.guests, r.status, r.source, r.rate]) },
    { name: 'Table reservations', headers: ['ID', 'Created', 'Branch', 'Guest', 'Date', 'Time', 'Party', 'Table', 'Status', 'Source'], rows: rep._tables.map((r) => [r.id, fmtTs(r.created), branchName(r.branch), r.guest_name, r.date, r.time.slice(0, 5), r.party_size, D().tables.find((t) => t.id === r.table)?.name ?? '', r.status, r.source]) },
  ])
  audit(c.user, 'dashboard.export', `${start} to ${end}`, bname)
  return blob
})

// ---------------------------------------------------------------------------------------------------- health

const BASE_LAT: Record<string, number> = { llm: 780, stt: 190, tts: 240, dialer: 90, database: 2, storage: 3, jobs: 5 }
const gauss = (mu: number, sd: number) => mu + sd * Math.sqrt(-2 * Math.log(Math.max(Math.random(), 1e-9))) * Math.cos(2 * Math.PI * Math.random())
const percentile = (vals: number[], p: number) => { if (!vals.length) return 0; const v = [...vals].sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.round((p / 100) * (v.length - 1)))] }
function svcDict(svc: Store['health'][number]) {
  const since = Date.now() - 24 * 3600000
  const checks = svc.checks.filter((x) => x.ts >= since)
  const lat = checks.filter((x) => x.ok).map((x) => x.latency_ms)
  const pc = svc.credits_total && svc.credits_remaining !== null ? r1((100 * svc.credits_remaining) / svc.credits_total) : null
  const alerts: { level: string; text: string }[] = []
  if (svc.status === 'down' || svc.status === 'degraded') alerts.push({ level: svc.status === 'down' ? 'critical' : 'warning', text: `${svc.name} is ${svc.status}` })
  if (svc.latency_ms > svc.latency_threshold_ms) alerts.push({ level: 'warning', text: `${svc.name} latency ${svc.latency_ms} ms is above ${svc.latency_threshold_ms} ms` })
  if (pc !== null && pc < svc.low_credit_threshold) alerts.push({ level: pc < svc.low_credit_threshold / 2 ? 'critical' : 'warning', text: `${svc.name} credits low: ${pc}% remaining` })
  const step = Math.max(1, Math.floor(checks.length / 48))
  return {
    key: svc.key, kind: svc.kind, name: svc.name, provider: svc.provider, status: svc.status, latency_ms: svc.latency_ms, p50_ms: percentile(lat, 50), p95_ms: percentile(lat, 95),
    error_rate: svc.error_rate, uptime_pct: checks.length ? r2((100 * checks.filter((x) => x.ok).length) / checks.length) : null,
    credits_remaining: svc.credits_remaining, credits_total: svc.credits_total, credits_unit: svc.credits_unit, credits_pct: pc, low_credit_threshold: svc.low_credit_threshold,
    latency_threshold_ms: svc.latency_threshold_ms, last_checked: svc.last_checked ? isoLocal(svc.last_checked) : null, detail: svc.detail,
    history: checks.filter((_, i) => i % step === 0).map((x) => ({ ts: isoLocal(x.ts), latency_ms: x.latency_ms, ok: x.ok })), alerts,
  }
}
function incidents() {
  const since = Date.now() - 7 * 86400000
  const out: { service: string; start: number; end: number; checks: number; kind: string }[] = []
  for (const svc of D().health) {
    let run: (typeof out)[number] | null = null
    for (const x of svc.checks.filter((c) => c.ts >= since)) {
      const bad = !x.ok || x.latency_ms > svc.latency_threshold_ms
      if (bad && !run) run = { service: svc.name, start: x.ts, end: x.ts, checks: 1, kind: x.ok ? 'slow' : 'down' }
      else if (bad && run) { run.end = x.ts; run.checks++; if (!x.ok) run.kind = 'down' }
      else if (run) { out.push(run); run = null }
    }
    if (run) out.push(run)
  }
  return out.sort((a, b) => b.start - a.start).slice(0, 20).map((r) => ({ service: r.service, type: r.kind, start: isoLocal(r.start), end: isoLocal(r.end), checks: r.checks, minutes: Math.max(1, Math.floor((r.end - r.start) / 60000)) }))
}
function healthPayload() {
  const services = D().health.map(svcDict)
  const alerts = services.flatMap((s) => s.alerts.map((a) => ({ ...a, service: s.name })))
  const overall = services.some((s) => s.status === 'down') ? 'down' : services.some((s) => s.status === 'degraded' || s.status === 'unknown') ? 'degraded' : 'up'
  return { overall, services, alerts, incidents: incidents(), checked_at: new Date().toISOString() }
}
route('GET', '/health', (c) => { need(c.user, 'health'); return healthPayload() })
route('POST', '/health/probe', (c) => {
  need(c.user, 'health', 'edit')
  const now = Date.now()
  for (const svc of D().health) {
    const base = BASE_LAT[svc.kind] ?? 100
    const lat = Math.max(1, Math.round(gauss(base, base * 0.18)))
    const ok = Math.random() > 0.01
    svc.checks.push({ ts: now, ok, latency_ms: lat })
    svc.checks = svc.checks.filter((x) => x.ts >= now - 8 * 86400000)
    const recent = svc.checks.slice(-10)
    const errs = recent.filter((x) => !x.ok).length
    svc.latency_ms = lat; svc.last_checked = now; svc.error_rate = recent.length ? r1((100 * errs) / recent.length) : 0
    svc.status = !ok ? (errs >= 3 ? 'down' : 'degraded') : lat > svc.latency_threshold_ms ? 'degraded' : 'up'
  }
  audit(c.user, 'health.probe', 'all services')
  return healthPayload()
})
route('PATCH', '/health/:s', (c) => {
  need(c.user, 'health', 'edit')
  const svc = D().health.find((x) => x.key === c.m[1])
  if (!svc) throw new MockError('Not found', 404)
  const d = c.body
  for (const [f, cast] of [['provider', String], ['credits_remaining', Number], ['credits_total', Number], ['credits_unit', String], ['low_credit_threshold', Number], ['latency_threshold_ms', Number]] as const) {
    if (!(f in d)) continue
    const raw = d[f]
    if (cast === String) (svc as any)[f] = String(raw ?? '')
    else if (raw === '' || raw === null) (svc as any)[f] = null
    else { const n = Number(raw); if (Number.isNaN(n)) throw new MockError(`${f} is invalid`); (svc as any)[f] = n }
  }
  if (svc.credits_total !== null && svc.credits_remaining !== null && svc.credits_remaining > svc.credits_total) svc.credits_total = svc.credits_remaining
  audit(c.user, 'health.update', svc.name, Object.keys(d).join(', '))
  return svcDict(svc)
})

// ---------------------------------------------------------------------------------------------------- users, roles, audit, settings

function userRow(u: UserRec) {
  let status = u.is_active ? 'active' : 'disabled'
  if (u.is_active && !u.last_seen) status = 'invited'
  return { id: u.id, username: u.username, email: u.email, first_name: u.first_name, last_name: u.last_name, name: fullName(u), role: u.role, role_label: ROLE_LABELS[u.role], phone: u.phone, branches: [...u.branches], is_active: u.is_active, status, last_login: u.last_seen ? isoLocal(u.last_seen) : null, date_joined: isoLocal(u.joined) }
}
function managerLimits(me: UserRec, role: string, branchIds: number[]) {
  if (me.role === 'super_admin') return
  if (role !== 'front_desk' && role !== 'analyst') throw new MockError('You can only assign the Front Desk or Analyst role', 403)
  if (!branchIds.length || !branchIds.every((b) => me.branches.includes(b))) throw new MockError('You can only assign branches you manage', 403)
}
function visibleUsers(me: UserRec) {
  const all = [...D().users].sort((a, b) => a.username.localeCompare(b.username))
  if (me.role === 'super_admin') return all
  return all.filter((u) => u.id === me.id || (u.role !== 'super_admin' && u.branches.some((b) => me.branches.includes(b))))
}
route('GET', '/users', (c) => {
  need(c.user, 'users')
  let items = visibleUsers(c.user)
  const q = (c.q.q ?? '').trim()
  if (q) items = items.filter((u) => has(u.username, q) || has(u.email, q) || has(u.first_name, q) || has(u.last_name, q))
  if (c.q.role) items = items.filter((u) => u.role === c.q.role)
  return paginate(c.q, items, userRow)
})
route('POST', '/users', (c) => {
  need(c.user, 'users', 'edit')
  const d = c.body
  const username = String(d.username ?? '').trim()
  if (!/^[\w.@+-]{3,150}$/.test(username)) throw new MockError('Username must be 3+ characters (letters, digits, . @ + - _)')
  if (D().users.some((u) => u.username.toLowerCase() === username.toLowerCase())) throw new MockError('That username is already taken')
  const role = d.role ?? 'front_desk'
  if (!ROLE_LABELS[role]) throw new MockError('Unknown role')
  const branchIds = (d.branches ?? []).map(Number)
  managerLimits(c.user, role, branchIds)
  if ((d.password ?? '').length < 8) throw new MockError('Password must be at least 8 characters')
  const u: UserRec = { id: nextId(D(), 'user'), username, password: d.password, email: d.email ?? '', first_name: d.first_name ?? '', last_name: d.last_name ?? '', role, phone: d.phone ?? '', language: 'en', timezone: 'Asia/Kolkata', branches: branchIds.filter((b: number) => D().branches.some((x) => x.id === b)), is_active: true, last_seen: null, joined: Date.now() }
  D().users.push(u)
  audit(c.user, 'user.create', username, `role=${role}`)
  return userRow(u)
})
const userFind = (c: Ctx) => {
  need(c.user, 'users')
  const u = visibleUsers(c.user).find((x) => x.id === Number(c.m[1]))
  if (!u) throw new MockError('Not found', 404)
  return u
}
route('GET', '/users/:n', (c) => userRow(userFind(c)))
route('DELETE', '/users/:n', (c) => {
  const u = userFind(c)
  need(c.user, 'users', 'edit')
  if (u.id === c.user.id) throw new MockError('You cannot disable your own account')
  u.is_active = false
  audit(c.user, 'user.disable', u.username)
  return { ok: true }
})
route('PATCH', '/users/:n', (c) => {
  const u = userFind(c)
  need(c.user, 'users', 'edit')
  const d = c.body
  const self = u.id === c.user.id
  if (self && (d.is_active === false || ('role' in d && d.role !== u.role))) throw new MockError('You cannot change your own role or disable yourself')
  const role = d.role ?? u.role
  if (!ROLE_LABELS[role]) throw new MockError('Unknown role')
  const branchIds = 'branches' in d ? d.branches.map(Number) : [...u.branches]
  if (!self || c.user.role === 'super_admin') managerLimits(c.user, role, branchIds)
  if (u.role === 'super_admin' && role !== 'super_admin' && !D().users.some((x) => x.id !== u.id && x.role === 'super_admin' && x.is_active)) throw new MockError('There must be at least one active Super Admin')
  for (const f of ['first_name', 'last_name', 'email', 'phone'] as const) if (f in d) u[f] = d[f] ?? ''
  if ('is_active' in d) u.is_active = !!d.is_active
  if (d.password) { if (d.password.length < 8) throw new MockError('Password must be at least 8 characters'); u.password = d.password }
  u.role = role
  if ('branches' in d) u.branches = branchIds.filter((b: number) => D().branches.some((x) => x.id === b))
  audit(c.user, 'user.update', u.username, Object.keys(d).filter((k) => k !== 'password').join(', ') + (d.password ? ' password' : ''))
  return userRow(u)
})
route('GET', '/roles', (c) => {
  need(c.user, 'users')
  return { results: ROLES.map(([key, label]) => ({ key, label, permissions: Object.fromEntries(PAGES.map((p) => [p, [...(PERMS[key][p] ?? [])].sort()])) })), pages: PAGES, actions: ACTIONS }
})
route('GET', '/audit', (c) => {
  need(c.user, 'audit')
  const ids = allowedIds(c.user)
  let items = D().audit.filter((a) => !ids || (a.branch !== null && ids.includes(a.branch)) || a.user === c.user.username)
  const q = (c.q.q ?? '').trim()
  if (q) items = items.filter((a) => has(a.action, q) || has(a.target, q) || has(a.user, q) || has(a.detail, q))
  if (c.q.user) items = items.filter((a) => a.user === c.q.user)
  if (c.q.from) items = items.filter((a) => dateOf(a.created) >= c.q.from)
  if (c.q.to) items = items.filter((a) => dateOf(a.created) <= c.q.to)
  items = [...items].sort((a, b) => b.created - a.created || b.id - a.id)
  return paginate(c.q, items, (a) => ({ id: a.id, user: a.user, action: a.action, target: a.target, detail: a.detail, branch: branchName(a.branch), created_at: isoLocal(a.created) }), 50)
})

const mask = (v: string) => (v && v.length > 4 ? '•'.repeat(8) + v.slice(-4) : '•'.repeat(v.length))
route('GET', '/settings/:s', (c) => settings(c))
route('PUT', '/settings/:s', (c) => settings(c))
function settings(c: Ctx) {
  need(c.user, 'settings')
  const key = c.m[1]
  if (!(key in DEFAULT_SETTINGS)) throw new MockError('Unknown settings section', 404)
  const sup = c.user.role === 'super_admin'
  if (SUPER_ONLY.has(key) && !sup && c.q.__m === 'PUT') throw new MockError('Only a Super Admin can change this', 403)
  if (key === 'integrations' && !sup) throw new MockError('Only a Super Admin can view integrations', 403)
  const current = { ...structuredClone(DEFAULT_SETTINGS[key]), ...(D().settings[key] ?? {}) }
  if (c.q.__m === 'PUT') {
    for (const k of Object.keys(DEFAULT_SETTINGS[key])) {
      if (!(k in c.body)) continue
      const v = c.body[k]
      if (SECRET_KEYS.has(key) && typeof v === 'string' && v.startsWith('•')) continue
      current[k] = v
    }
    D().settings[key] = current
    audit(c.user, `settings.${key}`, key, Object.keys(c.body).filter((k) => k in DEFAULT_SETTINGS[key]).join(', '))
  }
  if (SECRET_KEYS.has(key)) return Object.fromEntries(Object.entries(current).map(([k, v]) => [k, typeof v === 'string' ? mask(v) : v]))
  return current
}

// ---------------------------------------------------------------------------------------------------- agent

function cleanAgent(data: Obj) {
  const out = structuredClone(DEFAULT_AGENT)
  for (const [k, def] of Object.entries(DEFAULT_AGENT)) {
    if (!(k in data)) continue
    let v = data[k]
    if (typeof def === 'boolean') v = !!v
    else if (typeof def === 'number') {
      const n = Number(v)
      if (v === '' || Number.isNaN(n)) throw new MockError(`${k} must be a number`)
      v = Number.isInteger(def) ? Math.trunc(n) : n
    } else if (Array.isArray(def)) v = Array.isArray(v) ? v.map(String) : String(v).split(',').map((x) => x.trim()).filter(Boolean)
    else v = String(v ?? '')
    if (k in AGENT_CHOICES && !AGENT_CHOICES[k].includes(v) && k !== 'llm_provider') throw new MockError(`${k} must be one of ${AGENT_CHOICES[k].join(', ')}`)
    out[k] = v
  }
  if (out.temperature < 0 || out.temperature > 1.5) throw new MockError('temperature must be between 0 and 1.5')
  if (out.max_tokens < 50 || out.max_tokens > 4000) throw new MockError('max_tokens must be between 50 and 4000')
  if (out.tts_speed < 0.5 || out.tts_speed > 2) throw new MockError('tts_speed must be between 0.5 and 2')
  if (out.max_call_seconds < 30) throw new MockError('max_call_seconds must be at least 30')
  if (!String(out.system_prompt).trim()) throw new MockError('System prompt cannot be empty')
  return out
}
route('GET', '/agent', (c) => {
  need(c.user, 'agent')
  const a = D().agent
  return {
    published: { version: a.version, data: a.data, updated_at: isoLocal(a.updated), updated_by: a.updated_by }, draft: D().agentDraft,
    versions: [...D().agentVersions].sort((x, y) => y.version - x.version).slice(0, 30).map((v) => ({ version: v.version, created_at: isoLocal(v.created), created_by: v.created_by, note: v.note })),
    choices: AGENT_CHOICES, can_edit: can(c.user, 'agent', 'edit'),
  }
})
route('PUT', '/agent/draft', (c) => { need(c.user, 'agent', 'edit'); const data = cleanAgent(c.body.data ?? {}); D().agentDraft = data; return { ok: true, draft: data } })
route('DELETE', '/agent/draft', (c) => { need(c.user, 'agent', 'edit'); D().agentDraft = null; return { ok: true } })
route('POST', '/agent/publish', (c) => {
  need(c.user, 'agent', 'edit')
  const src = c.body.data ?? D().agentDraft
  if (!src) throw new MockError('There is no draft to publish')
  const data = cleanAgent(src)
  const a = D().agent
  a.version++; a.data = data; a.updated = Date.now(); a.updated_by = c.user.username
  D().agentVersions.push({ version: a.version, data, created: Date.now(), created_by: c.user.username, note: String(c.body.note ?? '').slice(0, 200) })
  D().agentDraft = null
  audit(c.user, 'agent.publish', `v${a.version}`, c.body.note ?? '')
  return { version: a.version }
})
route('POST', '/agent/rollback/:n', (c) => {
  need(c.user, 'agent', 'edit')
  const v = D().agentVersions.find((x) => x.version === Number(c.m[1]))
  if (!v) throw new MockError('Version not found', 404)
  const a = D().agent
  a.version++; a.data = structuredClone(v.data); a.updated = Date.now(); a.updated_by = c.user.username
  D().agentVersions.push({ version: a.version, data: structuredClone(v.data), created: Date.now(), created_by: c.user.username, note: `Rollback to v${v.version}` })
  audit(c.user, 'agent.rollback', `v${v.version}`, `new version v${a.version}`)
  return { version: a.version }
})
route('GET', '/agent/versions/:n', (c) => {
  need(c.user, 'agent')
  const v = D().agentVersions.find((x) => x.version === Number(c.m[1]))
  if (!v) throw new MockError('Version not found', 404)
  return { version: v.version, data: v.data, created_at: isoLocal(v.created), created_by: v.created_by }
})
const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'do', 'you', 'have', 'what', 'when', 'how', 'can', 'i', 'to', 'of', 'at', 'for', 'and', 'in', 'your', 'me', 'my', 'it', 'there'])
route('POST', '/agent/test', (c) => {
  need(c.user, 'agent')
  const msg = String(c.body.message ?? '').trim()
  if (!msg) throw new MockError('Type a message to test')
  const branch = c.body.branch ? Number(c.body.branch) : null
  if (branch) checkBranch(c.user, branch)
  const words = new Set((msg.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w) && w.length > 2))
  const ids = allowedIds(c.user)
  const pool = D().kb.filter((e) => e.enabled && (branch ? e.branch === branch || e.branch === null : !ids || e.branch === null || ids.includes(e.branch)))
  const scored = pool.map((e) => {
    const text = `${e.title} ${e.content} ${e.tags}`.toLowerCase()
    const hits = [...words].filter((w) => text.includes(w)).length
    return { e, score: hits ? hits + ([...words].some((w) => e.title.toLowerCase().includes(w)) ? 2 : 0) : 0 }
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 3)
  const cfg = D().agent.data
  return { reply: scored.length ? scored[0].e.content : cfg.fallback_phrase + ' I can also transfer you to our team.', simulated: true, retrieved: scored.map((x) => ({ id: x.e.id, title: x.e.title, score: x.score, category: x.e.category })), greeting: cfg.greeting }
})

// ---------------------------------------------------------------------------------------------------- dispatcher

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function mockRequest(method: string, path: string, body: unknown, params: Record<string, string>, token: string): Promise<any> {
  await sleep(40 + Math.random() * 90)
  for (const r of routes) {
    if (r.method !== method) continue
    const m = r.re.exec(path)
    if (!m) continue
    let user: UserRec | undefined
    if (r.auth) {
      user = token.startsWith(TOKEN_PREFIX) ? D().users.find((u) => u.id === Number(token.slice(TOKEN_PREFIX.length)) && u.is_active) : undefined
      if (!user) throw new MockError('Authentication required', 401)
    }
    // PUT/PATCH on settings share one handler; pass the method through the query bag.
    const out = r.fn({ user: user as UserRec, q: { ...params, __m: method }, body: structuredClone((body as Obj) ?? {}), m })
    return out instanceof Blob ? out : structuredClone(out)
  }
  // Same path, different method?
  if (routes.some((r) => r.re.test(path))) throw new MockError('Method not allowed', 405)
  throw new MockError('Not found', 404)
}

