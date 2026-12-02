import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { profile_url, change_password_url, settings_url, server_get_request, server_post_request, save_session_user } from '../services/ServiceConnection'
import type { User } from '../types'
import { Badge, Btn, Card, ErrorBox, Field, Loading, PageHead, Seg, Tabs, useAuth, useUi } from '../ui'
import { applyTheme, getThemePref } from '../theme'
import type { ThemePref } from '../theme'
import { errMsg, initials, useAsync } from '../util'

type Tab = 'profile' | 'organization' | 'appearance'
type Obj = Record<string, string | number | boolean>

export default function Settings() {
  const { user } = useAuth()
  const sup = user.role === 'super_admin'
  const [tab, setTab] = useState<Tab>('profile')
  const tabs: { value: Tab; label: string }[] = [
    { value: 'profile', label: 'My profile' },
    ...(sup ? [{ value: 'organization' as Tab, label: 'Organisation' }] : []),
    { value: 'appearance', label: 'Appearance' },
  ]
  return (
    <>
      <PageHead title="Settings" sub="Your profile and the group details the agent uses" />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'profile' && <Profile />}
      {tab === 'organization' && sup && <Section name="organization" title="Organisation" editable render={(f, set) => (
        <div className="col gap-lg">
          <div className="form-grid">
            <Field label="Group name" hint="Used by the agent wherever the prompt or greeting says {{hotel_name}}"><input className="input" value={String(f.name ?? '')} onChange={(e) => set('name', e.target.value)} /></Field>
            <Field label="Time zone" hint="Used by the agent for today's date and booking dates. For example Asia/Kolkata"><input className="input" value={String(f.timezone ?? '')} onChange={(e) => set('timezone', e.target.value)} /></Field>
          </div>
        </div>)} />}
      {tab === 'appearance' && <Appearance />}
    </>
  )
}

function Section({ name, title, editable, render }: { name: string; title: string; editable: boolean; render: (f: Obj, set: (k: string, v: string | number | boolean) => void) => ReactNode }) {
  const { toast } = useUi()
  const q = useAsync(() => server_get_request(`${settings_url}/${name}`) as Promise<Obj>, [name])
  const [f, setF] = useState<Obj | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (q.data) setF(q.data) }, [q.data])
  const dirty = !!q.data && !!f && JSON.stringify(q.data) !== JSON.stringify(f)
  async function save() {
    if (!f) return

    setBusy(true)
    try {
      const r = (await server_post_request(`${settings_url}/${name}`, f)) as Obj
      setF(r)
      q.setData(r)
      toast('Settings saved')
    } catch (e) {
      toast(errMsg(e), true)
    } finally {
      setBusy(false)
    }
  }
  if (q.error) return <ErrorBox message={q.error} retry={q.reload} />
  if (!f) return <Loading />
  return (
    <Card className="col gap-lg">
      <div className="card-title">{title}</div>
      {render(f, (k, v) => setF({ ...f, [k]: v }))}
      {editable && <div className="row"><Btn variant="primary" busy={busy} disabled={!dirty} onClick={save}>Save changes</Btn>{dirty && <span className="muted">Unsaved changes</span>}</div>}
    </Card>
  )
}

function Profile() {
  const { user, refreshUser } = useAuth()
  const { toast } = useUi()
  const [f, setF] = useState({ first_name: user.first_name, last_name: user.last_name, email: user.email, phone: user.phone, language: user.language, timezone: user.timezone })
  const [pw, setPw] = useState({ current_password: '', new_password: '', confirm: '' })
  const [busy, setBusy] = useState(false)
  const dirty = (Object.keys(f) as (keyof typeof f)[]).some((k) => f[k] !== (user as User)[k])

  async function save() {
    setBusy(true)
    try { const res = await server_post_request(profile_url, f); save_session_user(res.user); refreshUser(); toast('Profile saved') } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
  }
  async function changePw() {
    if (pw.new_password !== pw.confirm) { toast('New passwords do not match', true); return }
    setBusy(true)
    try {
      await server_post_request(change_password_url, { current_password: pw.current_password, new_password: pw.new_password })
      setPw({ current_password: '', new_password: '', confirm: '' }); toast('Password changed')
    } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
  }
  return (
    <div className="grid g-2-1" style={{ alignItems: 'start' }}>
      <Card className="col gap-lg">
        <div className="row"><span className="avatar" style={{ width: 52, height: 52, fontSize: 18 }}>{initials(user.name)}</span><div><b style={{ fontSize: 16 }}>{user.name}</b><div className="row" style={{ gap: 6 }}><Badge tone="accent">{user.role_label}</Badge><span className="muted">{user.email}</span></div></div></div>
        <div className="form-grid">
          <Field label="First name"><input className="input" value={f.first_name} onChange={(e) => setF({ ...f, first_name: e.target.value })} /></Field>
          <Field label="Last name"><input className="input" value={f.last_name} onChange={(e) => setF({ ...f, last_name: e.target.value })} /></Field>
          <Field label="Email"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Phone"><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Language"><select className="select" value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}><option value="en">English</option><option value="hi">हिन्दी</option></select></Field>
          <Field label="Time zone"><input className="input" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></Field>
        </div>
        <div><Btn variant="primary" busy={busy} disabled={!dirty} onClick={save}>Save profile</Btn></div>
      </Card>
      <Card className="col">
        <div className="card-title">Change password</div>
        <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field>
        <Field label="New password" hint="At least 8 characters"><input className="input" type="password" autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field>
        <Field label="Confirm new password"><input className="input" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
        <div><Btn busy={busy} disabled={!pw.current_password || pw.new_password.length < 8} onClick={changePw}>Update password</Btn></div>
        <div className="hint">Branches you can access: {user.all_branches ? 'all' : user.branches.length}</div>
      </Card>
    </div>
  )
}

function Appearance() {
  const [t, setT] = useState<ThemePref>(getThemePref())
  return (
    <div className="col gap-lg">
      <Card className="col">
        <div className="card-title">Theme</div>
        <Seg<ThemePref> value={t} onChange={(v) => { setT(v); applyTheme(v) }} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'Match my device' }]} />
        <div className="hint">Saved in this browser only.</div>
      </Card>
    </div>
  )
}
