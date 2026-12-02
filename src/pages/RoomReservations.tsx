import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { room_types_url, room_reservations_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { List, RoomReservation, RoomType } from '../types'
import { Badge, Btn, BranchSelect, Card, Empty, ErrorBox, Field, Loading, Modal, PageHead, Seg, StatusBadge, useAuth, useBranches, useUi } from '../ui'
import { addDays, cap, daysBetween, errMsg, fmtDate, inr, isoDate, parseDate, todayIso, useAsync } from '../util'

type View = 'timeline' | 'month' | 'list'
const STATUSES = ['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show']
const DAYS = 14
const COL = 46

function monthGrid(anchor: string): { start: string; end: string; days: string[] } {
  const d = parseDate(anchor)
  const first = new Date(d.getFullYear(), d.getMonth(), 1)
  const startOffset = (first.getDay() + 6) % 7 // Monday first
  const start = new Date(first); start.setDate(1 - startOffset)
  const days: string[] = []
  for (let i = 0; i < 42; i++) { const x = new Date(start); x.setDate(start.getDate() + i); days.push(isoDate(x)) }
  return { start: days[0], end: days[41], days }
}

export default function RoomReservations() {
  const { can } = useAuth()
  const { branch } = useBranches()
  const [view, setView] = useState<View>('timeline')
  const [anchor, setAnchor] = useState(addDays(todayIso(), -2))
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<Partial<RoomReservation> | null>(null)

  const month = useMemo(() => monthGrid(anchor), [anchor])
  const from = view === 'month' ? month.start : anchor
  const to = view === 'month' ? month.end : addDays(anchor, view === 'list' ? 30 : DAYS - 1)

  const res = useAsync(() => server_get_request(room_reservations_url, { branch, from, to, all: 1 }) as Promise<List<RoomReservation>>, [branch, from, to])
  const types = useAsync(() => server_get_request(room_types_url, { branch, all: 1 }) as Promise<List<RoomType>>, [branch])
  const reload = () => { res.reload(); types.reload() }

  const bookings = (res.data?.results ?? []).filter((r) => (!status || r.status === status) && (!q || `${r.guest_name} ${r.phone} ${r.room_number}`.toLowerCase().includes(q.toLowerCase())))
  const step = view === 'month' ? 0 : view === 'list' ? 30 : 7
  const nav = (dir: -1 | 1) => {
    if (view === 'month') { const d = parseDate(anchor); d.setMonth(d.getMonth() + dir); d.setDate(1); setAnchor(isoDate(d)) } else setAnchor(addDays(anchor, dir * step))
  }
  const goToday = () => setAnchor(view === 'month' ? todayIso() : addDays(todayIso(), -2))
  const title = view === 'month' ? parseDate(anchor).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : `${fmtDate(from)} – ${fmtDate(to)}`
  const create = (date?: string, rt?: RoomType) => {
    const ci = date ?? todayIso()
    setEdit({ check_in: ci, check_out: addDays(ci, 1), room_type: rt?.id, branch: rt?.branch ?? (branch !== 'all' ? Number(branch) : undefined), status: 'confirmed', source: 'staff', guests: 2, rate: rt?.rate ?? 0 })
  }

  return (
    <>
      <PageHead title="Room Reservations" sub="Who is staying when — bookings made by the AI agent are marked ◆">
        <Seg<View> value={view} onChange={setView} options={[{ value: 'timeline', label: 'Timeline' }, { value: 'month', label: 'Month' }, { value: 'list', label: 'List' }]} />
        {can('room_res', 'edit') && <Btn variant="primary" icon="plus" onClick={() => create()}>New booking</Btn>}
      </PageHead>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <Btn icon="left" onClick={() => nav(-1)} aria-label="Previous" />
        <Btn onClick={goToday}>Today</Btn>
        <Btn icon="right" onClick={() => nav(1)} aria-label="Next" />
        <b style={{ fontFamily: 'var(--display)', fontSize: 18, minWidth: 190 }}>{title}</b>
        <input className="input sm" type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} aria-label="Jump to date" />
        <span className="grow" />
        <input className="input sm" placeholder="Search guest or phone…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <select className="select sm" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter"><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select>
      </div>
      {(res.error || types.error) && <ErrorBox message={res.error || types.error} retry={reload} />}
      {res.loading && !res.data && <Loading />}
      {res.data && types.data && view === 'timeline' && <Timeline start={anchor} types={types.data.results} bookings={bookings} onOpen={setEdit} onCreate={create} />}
      {res.data && view === 'month' && <MonthView days={month.days} anchor={anchor} types={types.data?.results ?? []} bookings={bookings} onOpen={setEdit} onCreate={create} />}
      {res.data && view === 'list' && <ListView bookings={bookings} onOpen={setEdit} />}
      <Legend />
      {edit && <RoomForm init={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload() }} />}
    </>
  )
}

function Legend() {
  return (
    <div className="row wrap" style={{ marginTop: 12, gap: 16, fontSize: 12.5 }}>
      {[['var(--teal)', 'Confirmed'], ['var(--warn)', 'Pending'], ['var(--indigo)', 'Checked in'], ['var(--faint)', 'Checked out / cancelled']].map(([c, l]) => <span key={l}><i style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: c, marginRight: 6, verticalAlign: -2 }} />{l}</span>)}
      <span className="muted">◆ booked by the AI agent</span>
    </div>
  )
}

function Timeline({ start, types, bookings, onOpen, onCreate }: { start: string; types: RoomType[]; bookings: RoomReservation[]; onOpen: (r: RoomReservation) => void; onCreate: (d: string, t: RoomType) => void }) {
  const days = Array.from({ length: DAYS }, (_, i) => addDays(start, i))
  const today = todayIso()
  const showBranch = new Set(types.map((t) => t.branch)).size > 1
  const { name } = useBranches()
  const active = (r: RoomReservation) => !['cancelled', 'no_show'].includes(r.status)

  // lane assignment: each room type gets as many rows as simultaneous bookings (like a hotel chart)
  const rows = types.map((t) => {
    const mine = bookings.filter((b) => b.room_type === t.id).sort((a, b) => a.check_in.localeCompare(b.check_in))
    const laneEnd: string[] = []
    const placed = mine.map((b) => {
      let lane = laneEnd.findIndex((end) => end <= b.check_in)
      if (lane === -1) { lane = laneEnd.length; laneEnd.push(b.check_out) } else laneEnd[lane] = b.check_out
      return { b, lane }
    })
    return { t, placed, lanes: Math.max(1, laneEnd.length) }
  })
  const occupied = days.map((d) => bookings.filter((b) => active(b) && b.status !== 'checked_out' && b.check_in <= d && b.check_out > d).length)
  const totalRooms = types.reduce((a, t) => a + t.total_rooms, 0)

  let r = 2
  const cells: ReactNode[] = []
  const gridCols = `var(--tl-label) repeat(${DAYS}, minmax(${COL}px, 1fr))`
  for (const row of rows) {
    const r0 = r
    cells.push(
      <div key={'l' + row.t.id} className="tl-label" style={{ gridRow: `${r0} / span ${row.lanes}`, gridColumn: 1 }}>
        <span>{row.t.name}</span>
        <span className="muted" style={{ fontSize: 11.5, fontWeight: 400 }}>{showBranch ? name(row.t.branch) + ' · ' : ''}{row.t.total_rooms} rooms · {inr(row.t.rate, 0)}</span>
      </div>,
    )
    for (let l = 0; l < row.lanes; l++)
      days.forEach((d, i) => {
        const dow = parseDate(d).getDay()
        cells.push(<div key={`c${row.t.id}-${l}-${i}`} className={'tl-cell' + (d === today ? ' today' : dow === 0 || dow === 6 ? ' we' : '')} style={{ gridRow: r0 + l, gridColumn: i + 2, height: 28 }} onClick={() => onCreate(d, row.t)} />)
      })
    for (const { b, lane } of row.placed) {
      const s = Math.max(0, daysBetween(start, b.check_in))
      const e = Math.min(DAYS, daysBetween(start, b.check_out))
      if (e <= 0 || s >= DAYS) continue
      cells.push(
        <button key={'b' + b.id} className={`tl-bar ${b.status}${b.source === 'ai' ? ' ai' : ''}`} style={{ gridRow: r0 + lane, gridColumn: `${s + 2} / ${e + 2}` }}
                onClick={() => onOpen(b)} title={`${b.guest_name} · ${fmtDate(b.check_in)} → ${fmtDate(b.check_out)} · ${cap(b.status)}`}>
          {b.guest_name}
        </button>,
      )
    }
    r += row.lanes
  }
  return (
    <div className="timeline">
      <div className="tl-grid" style={{ gridTemplateColumns: gridCols }}>
        <div className="tl-head" style={{ gridRow: 1, gridColumn: 1, textAlign: 'left', paddingLeft: 12, position: 'sticky', left: 0, zIndex: 5 }}>Room type</div>
        {days.map((d, i) => {
          const dt = parseDate(d)
          const dow = dt.getDay()
          return <div key={d} className={'tl-head' + (d === today ? ' today' : dow === 0 || dow === 6 ? ' we' : '')} style={{ gridRow: 1, gridColumn: i + 2 }}>
            {dt.toLocaleDateString('en-IN', { weekday: 'short' })}<br /><b>{dt.getDate()}</b> {dt.toLocaleDateString('en-IN', { month: 'short' })}
          </div>
        })}
        {cells}
        <div className="tl-label" style={{ gridRow: r, gridColumn: 1, background: 'var(--surface-2)' }}><span>Occupied rooms</span><span className="muted" style={{ fontSize: 11.5, fontWeight: 400 }}>of {totalRooms}</span></div>
        {occupied.map((n, i) => (
          <div key={i} className="tl-cell" style={{ gridRow: r, gridColumn: i + 2, background: 'var(--surface-2)', display: 'grid', placeItems: 'center', cursor: 'default', fontSize: 12, fontWeight: 650, color: totalRooms && n / totalRooms > 0.9 ? 'var(--danger)' : 'var(--text)' }}
               title={`${n} of ${totalRooms} rooms occupied (${totalRooms ? Math.round((n / totalRooms) * 100) : 0}%)`}>{n}</div>
        ))}
      </div>
      {!types.length && <Empty title="No room types">Add room types to a branch first (Branches → Rooms & tables).</Empty>}
    </div>
  )
}

function MonthView({ days, anchor, types, bookings, onOpen, onCreate }: { days: string[]; anchor: string; types: RoomType[]; bookings: RoomReservation[]; onOpen: (r: RoomReservation) => void; onCreate: (d: string) => void }) {
  const today = todayIso()
  const m = parseDate(anchor).getMonth()
  const totalRooms = types.reduce((a, t) => a + t.total_rooms, 0)
  return (
    <div className="card" style={{ overflow: 'hidden' }}>
      <div className="cal-month">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="cal-dow">{d}</div>)}
        {days.map((d) => {
          const dt = parseDate(d)
          const arriving = bookings.filter((b) => b.check_in === d && !['cancelled', 'no_show'].includes(b.status))
          const inHouse = bookings.filter((b) => !['cancelled', 'no_show', 'checked_out'].includes(b.status) && b.check_in <= d && b.check_out > d).length
          return (
            <div key={d} className={'cal-day' + (dt.getMonth() !== m ? ' out' : '') + (d === today ? ' today' : '')} onClick={() => onCreate(d)}>
              <div className="row"><span className="cal-date">{dt.getDate()}</span><span className="right muted num" style={{ fontSize: 11 }} title="Rooms occupied">{inHouse}{totalRooms ? `/${totalRooms}` : ''}</span></div>
              {arriving.slice(0, 3).map((b) => <button key={b.id} className={`cal-chip ${b.status}`} onClick={(e) => { e.stopPropagation(); onOpen(b) }}>{b.source === 'ai' ? '◆ ' : ''}{b.guest_name} · {b.nights}n</button>)}
              {arriving.length > 3 && <span className="muted" style={{ fontSize: 11 }}>+{arriving.length - 3} more arriving</span>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ListView({ bookings, onOpen }: { bookings: RoomReservation[]; onOpen: (r: RoomReservation) => void }) {
  return (
    <Card pad={false}>
      <div className="table-wrap"><table className="t"><thead><tr><th>Guest</th><th>Branch · room</th><th>Check-in</th><th>Check-out</th><th className="r">Guests</th><th>Status</th><th>Source</th><th className="r">Rate</th></tr></thead><tbody>
        {bookings.map((b) => (
          <tr key={b.id} className="click" onClick={() => onOpen(b)}>
            <td><b>{b.guest_name}</b><div className="muted mono">{b.phone}</div></td><td>{b.branch_name}<div className="muted">{b.room_type_name}{b.room_number && ` · #${b.room_number}`}</div></td>
            <td>{fmtDate(b.check_in)}</td><td>{fmtDate(b.check_out)} <span className="muted">({b.nights}n)</span></td><td className="r num">{b.guests}</td><td><StatusBadge status={b.status} /></td><td><StatusBadge status={b.source} /></td><td className="r num">{inr(b.rate, 0)}</td>
          </tr>
        ))}
      </tbody></table>
      {!bookings.length && <Empty title="No bookings in this period" />}
      </div>
    </Card>
  )
}

function RoomForm({ init, onClose, onSaved }: { init: Partial<RoomReservation>; onClose: () => void; onSaved: () => void }) {
  const { can } = useAuth()
  const { toast, confirm } = useUi()
  const [f, setF] = useState<Partial<RoomReservation>>(init)
  const [busy, setBusy] = useState(false)
  const types = useAsync(() => server_get_request(room_types_url, { branch: f.branch, all: 1 }) as Promise<List<RoomType>>, [f.branch])
  const ok = f.branch && f.room_type && f.check_in && f.check_out && f.check_out > f.check_in
  const avail = useAsync(() => (ok ? server_get_request(`${room_reservations_url}/availability`, { branch: f.branch, from: f.check_in, to: f.check_out, exclude: f.id }) as Promise<{ results: { room_type: number; free: number; total: number }[] }> : Promise.resolve(null)),
    [f.branch, f.room_type, f.check_in, f.check_out, f.id])
  const free = avail.data?.results.find((a) => a.room_type === f.room_type)
  const editable = can('room_res', 'edit')
  const set = <K extends keyof RoomReservation>(k: K, v: RoomReservation[K] | undefined) => setF((p) => ({ ...p, [k]: v }))
  const nights = f.check_in && f.check_out ? Math.max(0, daysBetween(f.check_in, f.check_out)) : 0

  useEffect(() => {
    if (f.branch && types.data && f.room_type && !types.data.results.some((t) => t.id === f.room_type)) set('room_type', undefined)
  }, [types.data]) // eslint-disable-line react-hooks/exhaustive-deps

  async function save(patch: Partial<RoomReservation> = {}) {
    const body = { ...f, ...patch }
    if (!body.guest_name?.trim()) { toast('Guest name is required', true); return }
    setBusy(true)
    try {
      if (body.id) await server_post_request(`${room_reservations_url}/${body.id}/update`, body); else await server_post_request(`${room_reservations_url}/create`, body)
      toast(body.id ? 'Booking updated' : 'Booking created'); onSaved()
    } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  async function cancel() {
    if (await confirm({ title: 'Cancel this booking?', body: `${f.guest_name}'s stay will be marked cancelled and the room is released.`, confirmLabel: 'Cancel booking', danger: true })) save({ status: 'cancelled' })
  }
  async function remove() {
    if (!(await confirm({ title: 'Delete this booking?', body: 'Use Cancel instead if you want to keep it in reports. Deleting removes it permanently.', confirmLabel: 'Delete', danger: true }))) return
    try { await server_post_request(`${room_reservations_url}/${f.id}/delete`); toast('Booking deleted'); onSaved() } catch (e) { toast(errMsg(e), true) }
  }

  return (
    <Modal wide title={f.id ? `Booking · ${init.guest_name}` : 'New room booking'} onClose={onClose}
           footer={<>
             {f.id && can('room_res', 'delete') && <Btn variant="ghost" icon="trash" onClick={remove}>Delete</Btn>}
             {f.id && editable && !['cancelled', 'checked_out'].includes(f.status ?? '') && <Btn variant="ghost" onClick={cancel}>Cancel booking</Btn>}
             <span className="grow" />
             {f.id && editable && f.status === 'confirmed' && <Btn onClick={() => save({ status: 'checked_in' })}>Check in</Btn>}
             {f.id && editable && f.status === 'checked_in' && <Btn onClick={() => save({ status: 'checked_out' })}>Check out</Btn>}
             <Btn onClick={onClose}>Close</Btn>
             {editable && <Btn variant="primary" busy={busy} onClick={() => save()}>{f.id ? 'Save changes' : 'Create booking'}</Btn>}
           </>}>
      <div className="form-grid">
        <Field label="Guest name"><input className="input" disabled={!editable} value={f.guest_name ?? ''} onChange={(e) => set('guest_name', e.target.value)} autoFocus /></Field>
        <Field label="Phone"><input className="input" disabled={!editable} value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Field>
        <Field label="Branch"><BranchSelect value={f.branch ?? ''} disabled={!editable || !!f.id} onChange={(v) => { set('branch', Number(v)); set('room_type', undefined) }} /></Field>
        <Field label="Room type">
          <select className="select" disabled={!editable || !f.branch} value={f.room_type ?? ''} onChange={(e) => { const t = types.data?.results.find((x) => x.id === Number(e.target.value)); set('room_type', Number(e.target.value)); if (t && !f.id) set('rate', t.rate) }}>
            <option value="">Select…</option>{types.data?.results.map((t) => <option key={t.id} value={t.id}>{t.name} · {inr(t.rate, 0)}</option>)}
          </select>
        </Field>
        <Field label="Check-in"><input className="input" type="date" disabled={!editable} value={f.check_in ?? ''} onChange={(e) => { set('check_in', e.target.value); if (f.check_out && e.target.value >= f.check_out) set('check_out', addDays(e.target.value, 1)) }} /></Field>
        <Field label={`Check-out${nights ? ` · ${nights} night${nights > 1 ? 's' : ''}` : ''}`}><input className="input" type="date" disabled={!editable} min={f.check_in ? addDays(f.check_in, 1) : undefined} value={f.check_out ?? ''} onChange={(e) => set('check_out', e.target.value)} /></Field>
        {ok && free && <div className={'banner span2 ' + (free.free > 0 ? 'ok' : 'danger')}>{free.free > 0 ? `${free.free} of ${free.total} rooms free for these dates` : 'No rooms of this type are free for these dates'}</div>}
        <Field label="Guests"><input className="input" type="number" min={1} disabled={!editable} value={f.guests ?? 1} onChange={(e) => set('guests', Number(e.target.value))} /></Field>
        <Field label="Rate per night (₹)"><input className="input" type="number" min={0} disabled={!editable} value={f.rate ?? 0} onChange={(e) => set('rate', Number(e.target.value))} /></Field>
        <Field label="Status"><select className="select" disabled={!editable} value={f.status} onChange={(e) => set('status', e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select></Field>
        <Field label="Room number (when assigned)"><input className="input" disabled={!editable} value={f.room_number ?? ''} onChange={(e) => set('room_number', e.target.value)} /></Field>
        <Field label="Email"><input className="input" type="email" disabled={!editable} value={f.email ?? ''} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Booked via"><select className="select" disabled={!editable} value={f.source} onChange={(e) => set('source', e.target.value)}><option value="ai">AI agent</option><option value="staff">Staff</option><option value="web">Website</option></select></Field>
        <Field label="Special requests" span2><textarea className="textarea" style={{ minHeight: 60 }} disabled={!editable} value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value)} /></Field>
        {f.call && <div className="span2"><Badge tone="accent">Booked by phone</Badge> <Link to={`/calls/${f.call}`}>Listen to the call →</Link></div>}
      </div>
    </Modal>
  )
}
