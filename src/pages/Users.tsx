import { useEffect, useRef, useState } from 'react'
import { users_url, roles_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { AppUser, Paged } from '../types'
import { Badge, Btn, Card, Empty, ErrorBox, Field, Icon, Loading, Modal, PageHead, Pager, StatusBadge, Tabs, useAuth, useBranches, useUi } from '../ui'
import { ago, cap, errMsg, initials, useAsync, useDebounced } from '../util'

interface RolesResp { results: { key: string; label: string; permissions: Record<string, string[]> }[]; pages: string[]; actions: string[] }
const ROLE_TONE: Record<string, string> = { super_admin: 'accent', manager: 'indigo', front_desk: 'teal', analyst: '' }
const PAGE_LABEL: Record<string, string> = { dashboard: 'Dashboard', agent: 'Agent', calls: 'Call recordings', live: 'Live calls', branches: 'Branches', kb: 'Knowledge base', room_res: 'Room reservations', table_res: 'Table reservations', health: 'Health', users: 'Users', settings: 'Settings', audit: 'Audit log', billing: 'Billing' }
const ACTION_LABEL: Record<string, string> = { view: 'View', edit: 'Edit', delete: 'Delete', export: 'Export', listen: 'Listen', end: 'End calls' }
const PAGE = 15

export default function Users() {
  const { user, can } = useAuth()
  const [tab, setTab] = useState<'users' | 'roles'>('users')
  const [q, setQ] = useState('')
  const [role, setRole] = useState('')
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Partial<AppUser> | null>(null)
  const dq = useDebounced(q)
  const { name } = useBranches()
  const list = useAsync(() => server_get_request(users_url, { q: dq, role, page, page_size: PAGE }) as Promise<Paged<AppUser>>, [dq, role, page])
  const roles = useAsync(() => server_get_request(roles_url) as Promise<RolesResp>, [])
  const first = useRef(true)
  useEffect(() => { if (first.current) { first.current = false; return } setPage(1) }, [dq, role])
  const editable = can('users', 'edit')

  return (
    <>
      <PageHead title="Users & Roles" sub="Who can sign in, what they can do, and which branches they can see">
        {editable && <Btn variant="primary" icon="plus" onClick={() => setEdit({ role: user.role === 'super_admin' ? 'front_desk' : 'front_desk', branches: user.role === 'super_admin' ? [] : user.branches.slice(0, 1), is_active: true })}>Add user</Btn>}
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'users', label: 'People' }, { value: 'roles', label: 'Roles & permissions' }]} />
      {tab === 'users' && (
        <Card pad={false}>
          <div className="row wrap" style={{ padding: 14 }}>
            <div className="row" style={{ position: 'relative', flex: '1 1 240px' }}>
              <span style={{ position: 'absolute', left: 10, color: 'var(--faint)', display: 'flex' }}><Icon name="search" size={16} /></span>
              <input className="input" style={{ paddingLeft: 32 }} placeholder="Search name or email…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />
            </div>
            <select className="select sm" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role"><option value="">All roles</option>{roles.data?.results.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select>
          </div>
          {list.error && <div style={{ padding: '0 14px 14px' }}><ErrorBox message={list.error} retry={list.reload} /></div>}
          <div className="table-wrap"><table className="t"><thead><tr><th>Person</th><th>Role</th><th>Branches</th><th>Status</th><th>Last active</th><th /></tr></thead><tbody>
            {list.data?.results.map((u) => (
              <tr key={u.id}>
                <td><div className="row"><span className="avatar">{initials(u.name)}</span><div><b>{u.name}</b>{u.id === user.id && <span className="muted"> (you)</span>}<div className="muted" style={{ fontSize: 12.5 }}>{u.email}</div></div></div></td>
                <td><Badge tone={ROLE_TONE[u.role]}>{u.role_label}</Badge></td>
                <td>{u.role === 'super_admin' ? <span className="muted">All branches</span> : u.branches.length ? u.branches.map((b) => name(b)).join(', ') : <span className="faint">None assigned</span>}</td>
                <td><StatusBadge status={u.status} /></td>
                <td className="muted">{ago(u.last_login)}</td>
                <td className="r">{editable && <Btn size="sm" variant="ghost" icon="edit" onClick={() => setEdit(u)} aria-label={`Edit ${u.name}`} />}</td>
              </tr>
            ))}
          </tbody></table>
          {list.loading && !list.data && <Loading />}
          {list.data && !list.data.results.length && <Empty title="No users found" />}</div>
          {list.data && <Pager page={page} size={PAGE} count={list.data.count} onPage={setPage} />}
        </Card>
      )}
      {tab === 'roles' && roles.data && <Matrix r={roles.data} />}
      {edit && <UserForm init={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload() }} />}
    </>
  )
}

function Matrix({ r }: { r: RolesResp }) {
  return (
    <Card pad={false}>
      <div className="banner info" style={{ margin: 14 }}>Roles are built in. Anything a role can't do is hidden from them and also blocked on the server. Branch Managers, Front Desk and Analysts only ever see the branches assigned to them.</div>
      <div className="table-wrap"><table className="t keep"><thead><tr><th>Page</th>{r.results.map((x) => <th key={x.key}><Badge tone={ROLE_TONE[x.key]}>{x.label}</Badge></th>)}</tr></thead><tbody>
        {r.pages.map((p) => (
          <tr key={p}><td><b>{PAGE_LABEL[p] ?? cap(p)}</b></td>
            {r.results.map((x) => { const a = x.permissions[p] ?? []; return <td key={x.key}>{a.length ? <span className="row wrap" style={{ gap: 4 }}>{a.map((ac) => <span key={ac} className={'badge ' + (ac === 'view' ? '' : ac === 'delete' || ac === 'end' ? 'danger' : 'teal')}>{ACTION_LABEL[ac] ?? ac}</span>)}</span> : <span className="faint">—</span>}</td> })}
          </tr>
        ))}
      </tbody></table></div>
    </Card>
  )
}

function UserForm({ init, onClose, onSaved }: { init: Partial<AppUser>; onClose: () => void; onSaved: () => void }) {
  const { user } = useAuth()
  const { branches } = useBranches()
  const { toast, confirm } = useUi()
  const [f, setF] = useState<Partial<AppUser> & { password?: string }>(init)
  const [busy, setBusy] = useState(false)
  const isNew = !init.id
  const isSuper = user.role === 'super_admin'
  const self = init.id === user.id
  const roleOptions = isSuper ? ['super_admin', 'manager', 'front_desk', 'analyst'] : ['front_desk', 'analyst']
  const roleLabel: Record<string, string> = { super_admin: 'Super Admin — everything', manager: 'Branch Manager — runs assigned branches', front_desk: 'Front Desk — reservations and live calls', analyst: 'Analyst — read-only reports' }
  const mine = isSuper ? branches : branches.filter((b) => user.branches.includes(b.id))
  const toggle = (id: number) => setF((p) => ({ ...p, branches: p.branches?.includes(id) ? p.branches.filter((x) => x !== id) : [...(p.branches ?? []), id] }))

  async function save() {
    if (isNew && !/^\S+@\S+\.\S+$/.test((f.email ?? '').trim())) { toast('Enter a valid email address', true); return }
    if (isNew && (f.password ?? '').length < 8) { toast('Password must be at least 8 characters', true); return }
    if (f.role !== 'super_admin' && !(f.branches?.length)) { toast('Assign at least one branch', true); return }
    setBusy(true)
    try {
      if (isNew) await server_post_request(`${users_url}/create`, f); else await server_post_request(`${users_url}/${init.id}/update`, f)
      toast(isNew ? 'User created' : 'User updated'); onSaved()
    } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  async function setActive(active: boolean) {
    if (!active && !(await confirm({ title: `Disable ${init.name}?`, body: 'They are signed out and can no longer log in. You can re-enable them later.', confirmLabel: 'Disable', danger: true }))) return
    try { await server_post_request(`${users_url}/${init.id}/update`, { is_active: active }); toast(active ? 'User enabled' : 'User disabled'); onSaved() } catch (e) { toast(errMsg(e), true) }
  }
  return (
    <Modal wide title={isNew ? 'Add user' : `Edit ${init.name}`} onClose={onClose}
           footer={<>
             {!isNew && !self && (init.is_active ? <Btn variant="ghost" onClick={() => setActive(false)}>Disable account</Btn> : <Btn variant="ghost" onClick={() => setActive(true)}>Enable account</Btn>)}
             <span className="grow" /><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} onClick={save}>{isNew ? 'Create user' : 'Save changes'}</Btn>
           </>}>
      <div className="form-grid">
        <Field label="First name"><input className="input" value={f.first_name ?? ''} onChange={(e) => setF({ ...f, first_name: e.target.value })} autoFocus /></Field>
        <Field label="Last name"><input className="input" value={f.last_name ?? ''} onChange={(e) => setF({ ...f, last_name: e.target.value })} /></Field>
        <Field label="Email (used to sign in)">{isNew ? <input className="input" type="email" value={f.email ?? ''} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="off" /> : <input className="input" type="email" value={init.email} disabled />}</Field>
        <Field label="Phone"><input className="input" value={f.phone ?? ''} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label={isNew ? 'Initial password' : 'Reset password'} hint={isNew ? 'At least 8 characters. Ask them to change it after signing in.' : 'Leave blank to keep the current password.'}>
          <input className="input" type="password" autoComplete="new-password" value={f.password ?? ''} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Role" span2>
          <select className="select" disabled={self} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{roleOptions.map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}</select>
          {self && <div className="hint">You can't change your own role.</div>}
        </Field>
        {f.role !== 'super_admin' && (
          <Field label="Branches this person can access" span2>
            <div className="row wrap" style={{ gap: 8 }}>
              {mine.filter((b) => b.status !== 'archived').map((b) => <label key={b.id} className="check badge" style={{ padding: '5px 11px', background: f.branches?.includes(b.id) ? 'var(--accent-soft)' : undefined }}><input type="checkbox" checked={!!f.branches?.includes(b.id)} onChange={() => toggle(b.id)} /> {b.name}</label>)}
            </div>
          </Field>
        )}
      </div>
    </Modal>
  )
}
