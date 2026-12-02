import { useState } from 'react'
import { branches_url, room_types_url, dining_tables_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { Branch, DiningTable, List, RoomType } from '../types'
import { Badge, Btn, Card, Empty, ErrorBox, Field, Icon, Loading, Modal, PageHead, Seg, StatusBadge, Tabs, useAuth, useBranches, useUi } from '../ui'
import { cap, errMsg, inr, useAsync } from '../util'

const BLANK: Partial<Branch> = {
  name: '', region: '', city: '', state: '', address: '', phone: '', contact_person: '', kind: 'both', status: 'active',
  opening_time: '07:00', closing_time: '23:00', languages: 'English, Hindi', inbound_numbers: '', timezone: 'Asia/Kolkata',
  latitude: null, longitude: null,
}
const KIND: Record<string, string> = { hotel: 'Hotel', restaurant: 'Restaurant', both: 'Hotel + Restaurant' }

export default function Branches() {
  const { can, user } = useAuth()
  const { reload } = useBranches()
  const [q, setQ] = useState('')
  const [group, setGroup] = useState<'region' | 'none'>('region')
  const [edit, setEdit] = useState<Partial<Branch> | null>(null)
  const list = useAsync(() => server_get_request(branches_url) as Promise<List<Branch>>, [])
  const all = list.data?.results ?? []
  const rows = all.filter((b) => !q || `${b.name} ${b.city} ${b.state}`.toLowerCase().includes(q.toLowerCase()))
  const groups = group === 'region'
    ? [...new Set(rows.map((b) => b.region || 'Other'))].sort().map((g) => ({ name: g, items: rows.filter((b) => (b.region || 'Other') === g) }))
    : [{ name: '', items: rows }]
  const done = () => { setEdit(null); list.reload(); reload() }

  return (
    <>
      <PageHead title="Branches" sub="Hotels and restaurants across cities — each with its own inventory, hours and phone numbers">
        <input className="input sm" style={{ width: 200 }} placeholder="Search branches…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search branches" />
        <Seg value={group} onChange={setGroup} options={[{ value: 'region', label: 'By region' }, { value: 'none', label: 'All' }]} />
        {user.role === 'super_admin' && <Btn variant="primary" icon="plus" onClick={() => setEdit({ ...BLANK })}>Add branch</Btn>}
      </PageHead>
      {list.error && <ErrorBox message={list.error} retry={list.reload} />}
      {list.loading && !list.data && <Loading />}
      {list.data && !rows.length && <Card><Empty title="No branches found" /></Card>}
      <div className="col gap-lg">
        {groups.map((g) => (
          <div key={g.name}>
            {g.name && <div className="label" style={{ margin: '0 0 8px', textTransform: 'uppercase', letterSpacing: '.08em' }}>{g.name} · {g.items.length}</div>}
            <div className="grid g3">
              {g.items.map((b) => (
                <Card key={b.id} className="col" >
                  <div className="row">
                    <div className="grow"><h3 style={{ fontFamily: 'var(--display)', fontSize: 18 }}>{b.name}</h3>
                      <div className="muted"><Icon name="pin" size={13} /> {b.city}{b.state && `, ${b.state}`}</div></div>
                    <StatusBadge status={b.status} />
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <Badge tone="indigo">{KIND[b.kind]}</Badge>
                    {b.kind !== 'restaurant' && <Badge>{b.rooms} rooms</Badge>}
                    {b.kind !== 'hotel' && <Badge>{b.tables} tables</Badge>}
                    <Badge>{b.opening_time.slice(0, 5)}–{b.closing_time.slice(0, 5)}</Badge>
                  </div>
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {b.contact_person && <div>Contact: {b.contact_person}</div>}
                    <div className="mono">{b.inbound_numbers || b.phone || 'No phone number routed'}</div>
                  </div>
                  <div className="row"><Btn size="sm" icon="edit" className="right" onClick={() => setEdit(b)}>{can('branches', 'edit') ? 'Manage' : 'View'}</Btn></div>
                </Card>
              ))}
            </div>
          </div>
        ))}
      </div>
      {edit && <BranchEditor branch={edit} onClose={() => setEdit(null)} onSaved={done} />}
    </>
  )
}

function BranchEditor({ branch, onClose, onSaved }: { branch: Partial<Branch>; onClose: () => void; onSaved: () => void }) {
  const { can, user } = useAuth()
  const { toast, confirm } = useUi()
  const [tab, setTab] = useState<'profile' | 'inventory' | 'phones'>('profile')
  const [f, setF] = useState<Partial<Branch>>(branch)
  const [busy, setBusy] = useState(false)
  const isNew = !branch.id
  const editable = can('branches', 'edit')
  const set = <K extends keyof Branch>(k: K, v: Branch[K] | null) => setF((p) => ({ ...p, [k]: v }))

  async function save() {
    if (!f.name?.trim() || !f.city?.trim()) { toast('Name and city are required', true); return }
    setBusy(true)
    try {
      const body = { ...f, latitude: f.latitude === null || (f.latitude as unknown) === '' ? null : Number(f.latitude), longitude: f.longitude === null || (f.longitude as unknown) === '' ? null : Number(f.longitude) }
      if (isNew) await server_post_request(`${branches_url}/create`, body)
      else await server_post_request(`${branches_url}/${branch.id}/update`, body)
      toast(isNew ? 'Branch added' : 'Branch saved')
      onSaved()
    } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  async function archive() {
    if (!(await confirm({ title: `Archive ${branch.name}?`, body: 'The branch stops taking calls and disappears from filters. History is kept.', confirmLabel: 'Archive', danger: true }))) return
    try { await server_post_request(`${branches_url}/${branch.id}/archive`); toast('Branch archived'); onSaved() } catch (e) { toast(errMsg(e), true) }
  }

  return (
    <Modal wide title={isNew ? 'Add branch' : branch.name ?? 'Branch'} onClose={onClose}
           footer={<>
             {!isNew && user.role === 'super_admin' && branch.status !== 'archived' && <Btn variant="ghost" icon="trash" onClick={archive} className="danger-text">Archive</Btn>}
             <span className="grow" />
             <Btn onClick={onClose}>{editable ? 'Cancel' : 'Close'}</Btn>
             {editable && tab !== 'inventory' && <Btn variant="primary" busy={busy} onClick={save}>{isNew ? 'Create branch' : 'Save changes'}</Btn>}
           </>}>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'profile', label: 'Profile' }, { value: 'inventory', label: 'Rooms & tables' }, { value: 'phones', label: 'Phone & agent' }]} />
      {tab === 'profile' && (
        <div className="form-grid">
          <Field label="Branch name"><input className="input" disabled={!editable} value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="Type">
            <select className="select" disabled={!editable} value={f.kind} onChange={(e) => set('kind', e.target.value as Branch['kind'])}>
              <option value="hotel">Hotel</option><option value="restaurant">Restaurant</option><option value="both">Hotel + Restaurant</option></select></Field>
          <Field label="City"><input className="input" disabled={!editable} value={f.city ?? ''} onChange={(e) => set('city', e.target.value)} /></Field>
          <Field label="State"><input className="input" disabled={!editable} value={f.state ?? ''} onChange={(e) => set('state', e.target.value)} /></Field>
          <Field label="Region" hint="Used to group branches, e.g. North, South"><input className="input" disabled={!editable} value={f.region ?? ''} onChange={(e) => set('region', e.target.value)} /></Field>
          <Field label="Status">
            <select className="select" disabled={!editable} value={f.status} onChange={(e) => set('status', e.target.value as Branch['status'])}>
              <option value="active">Active</option><option value="paused">Paused (agent stops taking bookings)</option><option value="archived">Archived</option></select></Field>
          <Field label="Address" span2><textarea className="textarea" style={{ minHeight: 60 }} disabled={!editable} value={f.address ?? ''} onChange={(e) => set('address', e.target.value)} /></Field>
          <Field label="Latitude"><input className="input" type="number" step="any" disabled={!editable} value={f.latitude ?? ''} onChange={(e) => set('latitude', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Longitude"><input className="input" type="number" step="any" disabled={!editable} value={f.longitude ?? ''} onChange={(e) => set('longitude', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          <Field label="Opens"><input className="input" type="time" disabled={!editable} value={(f.opening_time ?? '').slice(0, 5)} onChange={(e) => set('opening_time', e.target.value)} /></Field>
          <Field label="Closes"><input className="input" type="time" disabled={!editable} value={(f.closing_time ?? '').slice(0, 5)} onChange={(e) => set('closing_time', e.target.value)} /></Field>
          <Field label="Contact person"><input className="input" disabled={!editable} value={f.contact_person ?? ''} onChange={(e) => set('contact_person', e.target.value)} /></Field>
          <Field label="Time zone"><input className="input" disabled={!editable} value={f.timezone ?? ''} onChange={(e) => set('timezone', e.target.value)} /></Field>
        </div>
      )}
      {tab === 'phones' && (
        <div className="form-grid">
          <Field label="Front desk phone"><input className="input" disabled={!editable} value={f.phone ?? ''} onChange={(e) => set('phone', e.target.value)} /></Field>
          <Field label="Languages the agent speaks here"><input className="input" disabled={!editable} value={f.languages ?? ''} onChange={(e) => set('languages', e.target.value)} /></Field>
          <Field span2 label="Inbound numbers routed to this branch" hint="Comma separated. Calls to these numbers are answered by the agent as this branch.">
            <input className="input mono" disabled={!editable} value={f.inbound_numbers ?? ''} onChange={(e) => set('inbound_numbers', e.target.value)} placeholder="+91 22 4000 1000, +91 22 4000 1001" /></Field>
          <div className="span2 banner info">The agent's personality, voice and rules are shared across the group and set on the Agent page; the greeting can use <span className="mono">{'{{branch}}'}</span> to say this branch's name.</div>
        </div>
      )}
      {tab === 'inventory' && (isNew ? <p className="muted">Save the branch first, then add its rooms and tables.</p> : <Inventory branch={branch as Branch} editable={editable} />)}
    </Modal>
  )
}

function Inventory({ branch, editable }: { branch: Branch; editable: boolean }) {
  const { toast, confirm } = useUi()
  const types = useAsync(() => server_get_request(room_types_url, { branch: branch.id, all: 1 }) as Promise<List<RoomType>>, [branch.id])
  const tables = useAsync(() => server_get_request(dining_tables_url, { branch: branch.id, all: 1 }) as Promise<List<DiningTable>>, [branch.id])
  const [rt, setRt] = useState<Partial<RoomType> | null>(null)
  const [tb, setTb] = useState<Partial<DiningTable> | null>(null)

  async function saveRt() {
    try {
      const body = { ...rt, branch: branch.id }
      if (rt?.id) await server_post_request(`${room_types_url}/${rt.id}/update`, body); else await server_post_request(`${room_types_url}/create`, body)
      setRt(null); types.reload(); toast('Room type saved')
    } catch (e) { toast(errMsg(e), true) }
  }
  async function saveTb() {
    try {
      const body = { ...tb, branch: branch.id }
      if (tb?.id) await server_post_request(`${dining_tables_url}/${tb.id}/update`, body); else await server_post_request(`${dining_tables_url}/create`, body)
      setTb(null); tables.reload(); toast('Table saved')
    } catch (e) { toast(errMsg(e), true) }
  }
  async function del(kind: 'room-types' | 'tables', id: number, label: string) {
    if (!(await confirm({ title: `Delete ${label}?`, body: kind === 'room-types' ? 'Room types with reservations cannot be deleted.' : 'Existing reservations keep their details but lose the table assignment.', confirmLabel: 'Delete', danger: true }))) return
    try { await server_post_request(`${kind === 'tables' ? dining_tables_url : room_types_url}/${id}/delete`); (kind === 'tables' ? tables : types).reload(); toast('Deleted') } catch (e) { toast('Could not delete: ' + errMsg(e), true) }
  }

  return (
    <div className="col gap-lg">
      {branch.kind !== 'restaurant' && (
        <div>
          <div className="row" style={{ marginBottom: 8 }}><b className="grow">Room types</b>{editable && <Btn size="sm" icon="plus" onClick={() => setRt({ name: '', rate: 0, total_rooms: 1, capacity: 2 })}>Add room type</Btn>}</div>
          <div className="card table-wrap"><table className="t"><thead><tr><th>Name</th><th className="r">Rate / night</th><th className="r">Rooms</th><th className="r">Sleeps</th><th /></tr></thead><tbody>
            {types.data?.results.map((t) => (
              <tr key={t.id}><td><b>{t.name}</b></td><td className="r num">{inr(t.rate, 0)}</td><td className="r num">{t.total_rooms}</td><td className="r num">{t.capacity}</td>
                <td className="r">{editable && <><Btn size="sm" variant="ghost" icon="edit" onClick={() => setRt(t)} aria-label="Edit" /><Btn size="sm" variant="ghost" icon="trash" onClick={() => del('room-types', t.id, t.name)} aria-label="Delete" /></>}</td></tr>
            ))}
            {types.data && !types.data.results.length && <tr><td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 18 }}>No room types yet.</td></tr>}
          </tbody></table></div>
        </div>
      )}
      {branch.kind !== 'hotel' && (
        <div>
          <div className="row" style={{ marginBottom: 8 }}><b className="grow">Restaurant tables</b>{editable && <Btn size="sm" icon="plus" onClick={() => setTb({ name: '', seats: 2, zone: 'indoor', active: true })}>Add table</Btn>}</div>
          <div className="card table-wrap"><table className="t"><thead><tr><th>Table</th><th className="r">Seats</th><th>Zone</th><th>Status</th><th /></tr></thead><tbody>
            {tables.data?.results.map((t) => (
              <tr key={t.id}><td><b>{t.name}</b></td><td className="r num">{t.seats}</td><td>{cap(t.zone)}</td><td>{t.active ? <Badge tone="ok">In service</Badge> : <Badge>Out of service</Badge>}</td>
                <td className="r">{editable && <><Btn size="sm" variant="ghost" icon="edit" onClick={() => setTb(t)} aria-label="Edit" /><Btn size="sm" variant="ghost" icon="trash" onClick={() => del('tables', t.id, t.name)} aria-label="Delete" /></>}</td></tr>
            ))}
            {tables.data && !tables.data.results.length && <tr><td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 18 }}>No tables yet.</td></tr>}
          </tbody></table></div>
        </div>
      )}
      {rt && (
        <Modal title={rt.id ? 'Edit room type' : 'New room type'} onClose={() => setRt(null)} footer={<><Btn onClick={() => setRt(null)}>Cancel</Btn><Btn variant="primary" onClick={saveRt}>Save</Btn></>}>
          <div className="form-grid">
            <Field label="Name" span2><input className="input" value={rt.name ?? ''} onChange={(e) => setRt({ ...rt, name: e.target.value })} autoFocus /></Field>
            <Field label="Rate per night (₹)"><input className="input" type="number" min={0} value={rt.rate ?? 0} onChange={(e) => setRt({ ...rt, rate: Number(e.target.value) })} /></Field>
            <Field label="Number of rooms"><input className="input" type="number" min={1} value={rt.total_rooms ?? 1} onChange={(e) => setRt({ ...rt, total_rooms: Number(e.target.value) })} /></Field>
            <Field label="Sleeps (max guests)"><input className="input" type="number" min={1} value={rt.capacity ?? 2} onChange={(e) => setRt({ ...rt, capacity: Number(e.target.value) })} /></Field>
            <Field label="Description" span2><textarea className="textarea" style={{ minHeight: 60 }} value={rt.description ?? ''} onChange={(e) => setRt({ ...rt, description: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {tb && (
        <Modal title={tb.id ? 'Edit table' : 'New table'} onClose={() => setTb(null)} footer={<><Btn onClick={() => setTb(null)}>Cancel</Btn><Btn variant="primary" onClick={saveTb}>Save</Btn></>}>
          <div className="form-grid">
            <Field label="Table name"><input className="input" value={tb.name ?? ''} onChange={(e) => setTb({ ...tb, name: e.target.value })} autoFocus /></Field>
            <Field label="Seats"><input className="input" type="number" min={1} value={tb.seats ?? 2} onChange={(e) => setTb({ ...tb, seats: Number(e.target.value) })} /></Field>
            <Field label="Zone"><select className="select" value={tb.zone} onChange={(e) => setTb({ ...tb, zone: e.target.value })}><option value="indoor">Indoor</option><option value="outdoor">Outdoor</option><option value="private">Private</option></select></Field>
            <Field label="In service"><label className="check"><input type="checkbox" checked={tb.active ?? true} onChange={(e) => setTb({ ...tb, active: e.target.checked })} /> Available for booking</label></Field>
          </div>
        </Modal>
      )}
    </div>
  )
}
