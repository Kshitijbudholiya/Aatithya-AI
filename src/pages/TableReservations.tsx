import { useEffect, useState } from 'react'
import type { DragEvent } from 'react'
import { Link } from 'react-router-dom'
import { dining_tables_url, table_reservations_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { DiningTable, List, TableReservation } from '../types'
import { Badge, Btn, Card, Empty, ErrorBox, Field, Loading, Modal, PageHead, Seg, StatusBadge, useAuth, useBranches, useUi } from '../ui'
import { addDays, cap, errMsg, fmtDate, isoDate, parseDate, todayIso, useAsync } from '../util'

type View = 'day' | 'week' | 'list'
const STATUSES = ['pending', 'confirmed', 'arrived', 'completed', 'cancelled', 'no_show']
const START_MIN = 11 * 60
const END_MIN = 23 * 60 + 30
const STEP = 30
const SLOTS = (END_MIN - START_MIN) / STEP + 1
const ROW_H = 30
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const live = (r: TableReservation) => !['cancelled', 'no_show'].includes(r.status)

export default function TableReservations() {
  const { can } = useAuth()
  const { branch, branches } = useBranches()
  const restaurants = branches.filter((b) => b.kind !== 'hotel' && b.status !== 'archived')
  const [bid, setBid] = useState<string>(branch !== 'all' && restaurants.some((b) => String(b.id) === branch) ? branch : String(restaurants[0]?.id ?? ''))
  const [view, setView] = useState<View>('day')
  const [date, setDate] = useState(todayIso())
  const [edit, setEdit] = useState<Partial<TableReservation> | null>(null)
  const { toast } = useUi()

  useEffect(() => { if (branch !== 'all' && restaurants.some((b) => String(b.id) === branch)) setBid(branch) }, [branch]) // eslint-disable-line react-hooks/exhaustive-deps
  const weekStart = (() => { const d = parseDate(date); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDate(d) })()
  const from = view === 'week' ? weekStart : date
  const to = view === 'week' ? addDays(weekStart, 6) : view === 'list' ? addDays(date, 6) : date

  const tables = useAsync(() => (bid ? server_get_request(dining_tables_url, { branch: bid, all: 1 }) as Promise<List<DiningTable>> : Promise.resolve(null)), [bid])
  const res = useAsync(() => (bid ? server_get_request(table_reservations_url, { branch: bid, from, to, all: 1 }) as Promise<List<TableReservation>> : Promise.resolve(null)), [bid, from, to], 30000)
  const reload = () => { res.reload(); tables.reload() }
  const rows = res.data?.results ?? []
  const active = (tables.data?.results ?? []).filter((t) => t.active).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))

  const shift = (dir: -1 | 1) => setDate(addDays(date, dir * (view === 'week' ? 7 : 1)))
  const create = (patch: Partial<TableReservation> = {}) => setEdit({ branch: Number(bid), date, time: '20:00:00', party_size: 2, duration_min: 90, status: 'confirmed', source: 'staff', ...patch })
  const move = async (id: number, body: { date?: string; time?: string; table?: number | null }) => {
    try { await server_post_request(`${table_reservations_url}/${id}/move`, body); toast('Reservation moved'); reload() } catch (e) { toast(errMsg(e), true) }
  }
  const title = view === 'week' ? `${fmtDate(weekStart)} – ${fmtDate(addDays(weekStart, 6))}` : view === 'list' ? `${fmtDate(date)} + 6 days` : parseDate(date).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

  if (!restaurants.length && branches.length) return <><PageHead title="Table Reservations" /><Card><Empty title="No restaurant branches">Add a branch of type “Restaurant” or “Hotel + Restaurant” with tables first.</Empty></Card></>

  return (
    <>
      <PageHead title="Table Reservations" sub="Restaurant bookings by table and time. Drag a booking to move it.">
        <select className="select sm" value={bid} onChange={(e) => setBid(e.target.value)} aria-label="Restaurant">{restaurants.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <Seg<View> value={view} onChange={setView} options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'list', label: 'List' }]} />
        {can('table_res', 'edit') && <Btn variant="primary" icon="plus" onClick={() => create()}>New booking</Btn>}
      </PageHead>
      <div className="row wrap" style={{ marginBottom: 14 }}>
        <Btn icon="left" onClick={() => shift(-1)} aria-label="Previous" /><Btn onClick={() => setDate(todayIso())}>Today</Btn><Btn icon="right" onClick={() => shift(1)} aria-label="Next" />
        <b style={{ fontFamily: 'var(--display)', fontSize: 18 }}>{title}</b>
        <input className="input sm" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Jump to date" />
      </div>
      {(res.error || tables.error) && <ErrorBox message={res.error || tables.error} retry={reload} />}
      {(res.loading && !res.data) && <Loading />}
      {res.data && tables.data && view === 'day' && <DayGrid date={date} tables={active} rows={rows} onOpen={setEdit} onCreate={(time, table) => create({ time: time + ':00', table })} onMove={move} canEdit={can('table_res', 'edit')} />}
      {res.data && view === 'week' && <Week start={weekStart} rows={rows} seats={active.reduce((a, t) => a + t.seats, 0)} onDay={(d) => { setDate(d); setView('day') }} onOpen={setEdit} />}
      {res.data && view === 'list' && <ListView rows={rows} onOpen={setEdit} />}
      <div className="row wrap" style={{ marginTop: 12, gap: 16, fontSize: 12.5 }}>
        {[['var(--teal)', 'Confirmed'], ['var(--warn)', 'Pending'], ['var(--indigo)', 'Arrived'], ['var(--faint)', 'Completed / cancelled']].map(([c, l]) => <span key={l}><i style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: c, marginRight: 6, verticalAlign: -2 }} />{l}</span>)}
      </div>
      {edit && <TableForm init={edit} tables={active} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload() }} />}
    </>
  )
}

function DayGrid({ date, tables, rows, onOpen, onCreate, onMove, canEdit }: {
  date: string; tables: DiningTable[]; rows: TableReservation[]; canEdit: boolean
  onOpen: (r: TableReservation) => void; onCreate: (time: string, table: number) => void; onMove: (id: number, b: { date?: string; time?: string; table?: number | null }) => void
}) {
  const [over, setOver] = useState('')
  const unassigned = rows.filter((r) => !r.table && live(r))
  const cols = [...tables.map((t) => ({ id: t.id as number | null, label: t.name, sub: `${t.seats} seats · ${t.zone}` })), ...(unassigned.length ? [{ id: null, label: 'No table', sub: 'Assign one' }] : [])]
  const covers = rows.filter(live).reduce((a, r) => a + r.party_size, 0)
  const seats = tables.reduce((a, t) => a + t.seats, 0)
  const lunch = rows.filter((r) => live(r) && mins(r.time) < 16 * 60).reduce((a, r) => a + r.party_size, 0)
  const nowMin = date === todayIso() ? new Date().getHours() * 60 + new Date().getMinutes() : -1

  const drop = (e: DragEvent, table: number | null, minute: number) => {
    e.preventDefault(); setOver('')
    const id = Number(e.dataTransfer.getData('text/plain'))
    if (id) onMove(id, { date, time: hhmm(minute), table })
  }
  return (
    <>
      <div className="grid g4" style={{ marginBottom: 14 }}>
        <Card><div className="kpi-label">Bookings</div><div className="kpi-value num">{rows.filter(live).length}</div></Card>
        <Card><div className="kpi-label">Guests expected</div><div className="kpi-value num">{covers}</div><div className="kpi-sub">{lunch} lunch · {covers - lunch} dinner</div></Card>
        <Card><div className="kpi-label">Seat capacity</div><div className="kpi-value num">{seats}</div><div className="kpi-sub">{tables.length} tables in service</div></Card>
        <Card><div className="kpi-label">Cancelled / no-show</div><div className="kpi-value num">{rows.filter((r) => !live(r)).length}</div></Card>
      </div>
      <div className="timeline" style={{ maxHeight: '70vh', overflow: 'auto' }}>
        <div className="tbl-day" style={{ gridTemplateColumns: `64px repeat(${cols.length}, minmax(112px, 1fr))` }}>
          <div className="tl-head" style={{ gridRow: 1, gridColumn: 1, left: 0, zIndex: 6, position: 'sticky' }}>Time</div>
          {cols.map((c, i) => <div key={String(c.id)} className="tl-head" style={{ gridRow: 1, gridColumn: i + 2 }}><b>{c.label}</b><br /><span style={{ fontSize: 10.5 }}>{c.sub}</span></div>)}
          {Array.from({ length: SLOTS }, (_, s) => {
            const m = START_MIN + s * STEP
            return (
              <div key={s} style={{ display: 'contents' }}>
                <div className="tbl-time" style={{ gridRow: s + 2, gridColumn: 1, height: ROW_H, background: nowMin >= m && nowMin < m + STEP ? 'var(--accent-soft)' : undefined }}>{m % 60 === 0 ? <b>{hhmm(m)}</b> : hhmm(m)}</div>
                {cols.map((c, i) => {
                  const k = `${c.id}-${m}`
                  return <div key={k} className={'tbl-slot' + (m % 60 === 0 ? ' h' : '') + (over === k ? ' over' : '')} style={{ gridRow: s + 2, gridColumn: i + 2, height: ROW_H }}
                              onClick={() => canEdit && c.id !== null && onCreate(hhmm(m), c.id)}
                              onDragOver={(e) => { if (canEdit) { e.preventDefault(); setOver(k) } }} onDragLeave={() => setOver('')} onDrop={(e) => canEdit && drop(e, c.id, m)} />
                })}
              </div>
            )
          })}
          {rows.map((r) => {
            const ci = cols.findIndex((c) => c.id === r.table)
            if (ci < 0) return null
            const s = Math.max(0, Math.floor((mins(r.time) - START_MIN) / STEP))
            const span = Math.max(1, Math.round(r.duration_min / STEP))
            if (s >= SLOTS) return null
            return (
              <button key={r.id} className={`tbl-block ${r.status}`} draggable={canEdit && live(r)} onDragStart={(e) => e.dataTransfer.setData('text/plain', String(r.id))}
                      style={{ gridRow: `${s + 2} / span ${Math.min(span, SLOTS - s)}`, gridColumn: ci + 2 }} onClick={() => onOpen(r)}
                      title={`${r.guest_name} · ${r.party_size} guests · ${r.time.slice(0, 5)} · ${cap(r.status)}`}>
                <b>{r.source === 'ai' ? '◆ ' : ''}{r.guest_name}</b>{r.time.slice(0, 5)} · {r.party_size} guests{r.occasion && ` · ${r.occasion}`}
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

function Week({ start, rows, seats, onDay, onOpen }: { start: string; rows: TableReservation[]; seats: number; onDay: (d: string) => void; onOpen: (r: TableReservation) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i))
  return (
    <div className="grid" style={{ gridTemplateColumns: 'repeat(7, minmax(140px, 1fr))', overflowX: 'auto' }}>
      {days.map((d) => {
        const mine = rows.filter((r) => r.date === d).sort((a, b) => a.time.localeCompare(b.time))
        const covers = mine.filter(live).reduce((a, r) => a + r.party_size, 0)
        return (
          <Card key={d} className="col" pad={false}>
            <div className="row" style={{ padding: '10px 12px', background: d === todayIso() ? 'var(--accent-soft)' : 'var(--surface-2)', borderRadius: '12px 12px 0 0', cursor: 'pointer' }} onClick={() => onDay(d)}>
              <b>{parseDate(d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</b>
              <span className="right muted num" style={{ fontSize: 12 }} title="Guests expected">{covers} guests</span>
            </div>
            <div className="col" style={{ padding: 8, gap: 4 }}>
              {mine.map((r) => <button key={r.id} className={`cal-chip ${r.status}`} onClick={() => onOpen(r)}>{r.time.slice(0, 5)} · {r.guest_name} ({r.party_size})</button>)}
              {!mine.length && <span className="faint" style={{ fontSize: 12 }}>No bookings</span>}
              {seats > 0 && covers > 0 && <div className="progress" style={{ marginTop: 4 }} title={`${covers} guests vs ${seats} seats`}><i style={{ width: `${Math.min(100, (covers / (seats * 2)) * 100)}%` }} /></div>}
            </div>
          </Card>
        )
      })}
    </div>
  )
}

function ListView({ rows, onOpen }: { rows: TableReservation[]; onOpen: (r: TableReservation) => void }) {
  return (
    <Card pad={false}>
      <div className="table-wrap"><table className="t"><thead><tr><th>Date</th><th>Time</th><th>Guest</th><th className="r">Party</th><th>Table</th><th>Status</th><th>Source</th></tr></thead><tbody>
        {rows.map((r) => <tr key={r.id} className="click" onClick={() => onOpen(r)}>
          <td>{fmtDate(r.date)}</td><td className="num">{r.time.slice(0, 5)}</td><td><b>{r.guest_name}</b><div className="muted mono">{r.phone}</div></td><td className="r num">{r.party_size}</td><td>{r.table_name || <span className="muted">—</span>}</td><td><StatusBadge status={r.status} /></td><td><StatusBadge status={r.source} /></td></tr>)}
      </tbody></table>
      {!rows.length && <Empty title="No bookings in this period" />}</div>
    </Card>
  )
}

function TableForm({ init, tables, onClose, onSaved }: { init: Partial<TableReservation>; tables: DiningTable[]; onClose: () => void; onSaved: () => void }) {
  const { can } = useAuth()
  const { toast, confirm } = useUi()
  const [f, setF] = useState<Partial<TableReservation>>(init)
  const [busy, setBusy] = useState(false)
  const editable = can('table_res', 'edit')
  const set = <K extends keyof TableReservation>(k: K, v: TableReservation[K] | null | undefined) => setF((p) => ({ ...p, [k]: v as never }))
  const avail = useAsync(() => (f.branch && f.date && f.time ? server_get_request(`${table_reservations_url}/availability`, { branch: f.branch, date: f.date, time: f.time.slice(0, 5), party: f.party_size, duration: f.duration_min, exclude: f.id }) as Promise<{ results: { table: number; name: string; seats: number; free: boolean; fits: boolean }[] }> : Promise.resolve(null)),
    [f.branch, f.date, f.time, f.party_size, f.duration_min, f.id])
  const suggestions = avail.data?.results.filter((a) => a.free && a.fits) ?? []
  const chosen = avail.data?.results.find((a) => a.table === f.table)

  async function save(patch: Partial<TableReservation> = {}) {
    const body = { ...f, ...patch }
    if (!body.guest_name?.trim()) { toast('Guest name is required', true); return }
    setBusy(true)
    try {
      if (body.id) await server_post_request(`${table_reservations_url}/${body.id}/update`, body); else await server_post_request(`${table_reservations_url}/create`, body)
      toast(body.id ? 'Booking updated' : 'Booking created'); onSaved()
    } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  async function cancel() {
    if (await confirm({ title: 'Cancel this booking?', body: `${f.guest_name}'s table at ${f.time?.slice(0, 5)} is released.`, confirmLabel: 'Cancel booking', danger: true })) save({ status: 'cancelled' })
  }
  async function remove() {
    if (!(await confirm({ title: 'Delete this booking?', body: 'Use Cancel to keep it in reports.', confirmLabel: 'Delete', danger: true }))) return
    try { await server_post_request(`${table_reservations_url}/${f.id}/delete`); toast('Deleted'); onSaved() } catch (e) { toast(errMsg(e), true) }
  }
  return (
    <Modal wide title={f.id ? `Booking · ${init.guest_name}` : 'New table booking'} onClose={onClose}
           footer={<>
             {f.id && can('table_res', 'delete') && <Btn variant="ghost" icon="trash" onClick={remove}>Delete</Btn>}
             {f.id && editable && !['cancelled', 'completed', 'no_show'].includes(f.status ?? '') && <Btn variant="ghost" onClick={cancel}>Cancel booking</Btn>}
             <span className="grow" />
             {f.id && editable && f.status === 'confirmed' && <><Btn onClick={() => save({ status: 'no_show' })}>No-show</Btn><Btn onClick={() => save({ status: 'arrived' })}>Mark arrived</Btn></>}
             {f.id && editable && f.status === 'arrived' && <Btn onClick={() => save({ status: 'completed' })}>Complete</Btn>}
             <Btn onClick={onClose}>Close</Btn>
             {editable && <Btn variant="primary" busy={busy} onClick={() => save()}>{f.id ? 'Save changes' : 'Create booking'}</Btn>}
           </>}>
      <div className="form-grid">
        <Field label="Guest name"><input className="input" disabled={!editable} value={f.guest_name ?? ''} onChange={(e) => set('guest_name', e.target.value)} autoFocus /></Field>
        <Field label="Phone"><input className="input" disabled={!editable} value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Field>
        <Field label="Date"><input className="input" type="date" disabled={!editable} value={f.date ?? ''} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label="Time"><input className="input" type="time" step={900} disabled={!editable} value={(f.time ?? '').slice(0, 5)} onChange={(e) => set('time', e.target.value + ':00')} /></Field>
        <Field label="Party size"><input className="input" type="number" min={1} disabled={!editable} value={f.party_size ?? 2} onChange={(e) => set('party_size', Number(e.target.value))} /></Field>
        <Field label="Length (minutes)"><input className="input" type="number" min={30} step={15} disabled={!editable} value={f.duration_min ?? 90} onChange={(e) => set('duration_min', Number(e.target.value))} /></Field>
        <Field label="Table" span2 hint={avail.data ? (suggestions.length ? `${suggestions.length} suitable table${suggestions.length > 1 ? 's' : ''} free at this time` : 'No suitable table is free at this time') : undefined}>
          <select className="select" disabled={!editable} value={f.table ?? ''} onChange={(e) => set('table', e.target.value ? Number(e.target.value) : null)}>
            <option value="">Assign later</option>
            {tables.map((t) => { const a = avail.data?.results.find((x) => x.table === t.id); return <option key={t.id} value={t.id}>{t.name} · {t.seats} seats · {t.zone}{a ? (!a.fits ? ' · too small' : !a.free ? ' · busy' : ' · free') : ''}</option> })}
          </select>
        </Field>
        {chosen && (!chosen.free || !chosen.fits) && <div className="banner danger span2">{!chosen.fits ? `${chosen.name} seats only ${chosen.seats}.` : `${chosen.name} is already booked at this time.`}</div>}
        {!f.table && suggestions.length > 0 && editable && <div className="span2 row wrap"><span className="muted">Suggested:</span>{suggestions.slice(0, 5).map((s) => <Btn key={s.table} size="sm" onClick={() => set('table', s.table)}>{s.name} ({s.seats})</Btn>)}</div>}
        <Field label="Status"><select className="select" disabled={!editable} value={f.status} onChange={(e) => set('status', e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select></Field>
        <Field label="Occasion"><input className="input" disabled={!editable} value={f.occasion ?? ''} onChange={(e) => set('occasion', e.target.value)} placeholder="Birthday, anniversary…" /></Field>
        <Field label="Booked via"><select className="select" disabled={!editable} value={f.source} onChange={(e) => set('source', e.target.value)}><option value="ai">AI agent</option><option value="staff">Staff</option><option value="web">Website</option></select></Field>
        <Field label="Notes" span2><textarea className="textarea" style={{ minHeight: 56 }} disabled={!editable} value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value)} /></Field>
        {f.call && <div className="span2"><Badge tone="accent">Booked by phone</Badge> <Link to={`/calls/${f.call}`}>Listen to the call →</Link></div>}
      </div>
    </Modal>
  )
}
