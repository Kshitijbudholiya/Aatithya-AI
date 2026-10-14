import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../api'
import type { User } from '../api'
import { Badge, Btn, Card, ErrorBox, Field, Loading, PageHead, Seg, Switch, Tabs, useAuth, useUi } from '../ui'
import { applyTheme, getThemePref } from '../theme'
import type { ThemePref } from '../theme'
import { errMsg, initials, useAsync } from '../util'

type Tab = 'profile' | 'notifications' | 'organization' | 'policies' | 'integrations' | 'data' | 'appearance'
type Obj = Record<string, string | number | boolean>

export default function Settings() {
  const { user } = useAuth()
  const sup = user.role === 'super_admin'
  const [tab, setTab] = useState<Tab>('profile')
  const tabs: { value: Tab; label: string }[] = [
    { value: 'profile', label: 'My profile' }, { value: 'notifications', label: 'Notifications' },
    ...(sup ? [{ value: 'organization' as Tab, label: 'Organisation' }, { value: 'policies' as Tab, label: 'Booking policies' }, { value: 'integrations' as Tab, label: 'Integrations' }, { value: 'data' as Tab, label: 'Data & retention' }] : []),
    { value: 'appearance', label: 'Appearance' },
  ]
  return (
    <>
      <PageHead title="Settings" sub="Your profile and the preferences that apply across the property group" />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'profile' && <Profile />}
      {tab === 'notifications' && <Section name="notifications" title="Alert preferences" editable={true} render={(f, set) => (
        <div className="col gap-lg">
          <div className="col"><Switch checked={!!f.email_alerts} onChange={(v) => set('email_alerts', v)} label="Email alerts" /><Switch checked={!!f.sms_alerts} onChange={(v) => set('sms_alerts', v)} label="SMS alerts" /><Switch checked={!!f.whatsapp_alerts} onChange={(v) => set('whatsapp_alerts', v)} label="WhatsApp alerts" /></div>
          <div className="col"><div className="label">Send me an alert when…</div><Switch checked={!!f.low_credit_alert} onChange={(v) => set('low_credit_alert', v)} label="A provider's credits run low" /><Switch checked={!!f.outage_alert} onChange={(v) => set('outage_alert', v)} label="A service goes down or slows" /><Switch checked={!!f.daily_digest} onChange={(v) => set('daily_digest', v)} label="Daily summary of calls and bookings" /></div>
          <div className="form-grid"><Field label="Alert email"><input className="input" type="email" value={String(f.alert_email ?? '')} onChange={(e) => set('alert_email', e.target.value)} /></Field><Field label="Slack webhook URL"><input className="input" value={String(f.slack_webhook ?? '')} onChange={(e) => set('slack_webhook', e.target.value)} /></Field></div>
          <div className="hint">Sending alerts requires an email or messaging provider in Integrations. These preferences are saved now and take effect once it is connected.</div>
        </div>)} />}
      {tab === 'organization' && sup && <Section name="organization" title="Organisation" editable render={(f, set) => (
        <div className="form-grid">
          <Field label="Group name"><input className="input" value={String(f.name ?? '')} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="GST number"><input className="input" value={String(f.gst_number ?? '')} onChange={(e) => set('gst_number', e.target.value)} /></Field>
          <Field label="Logo URL"><input className="input" value={String(f.logo_url ?? '')} onChange={(e) => set('logo_url', e.target.value)} /></Field>
          <Field label="Default time zone"><input className="input" value={String(f.timezone ?? '')} onChange={(e) => set('timezone', e.target.value)} /></Field>
          <Field label="Currency"><select className="select" value={String(f.currency)} onChange={(e) => set('currency', e.target.value)}><option>INR</option><option>USD</option><option>EUR</option><option>AED</option><option>GBP</option></select></Field>
          <Field label="Date format"><select className="select" value={String(f.date_format)} onChange={(e) => set('date_format', e.target.value)}><option>DD/MM/YYYY</option><option>MM/DD/YYYY</option><option>YYYY-MM-DD</option></select></Field>
          <Field label="Time format"><select className="select" value={String(f.time_format)} onChange={(e) => set('time_format', e.target.value)}><option value="24h">24-hour</option><option value="12h">12-hour</option></select></Field>
        </div>)} />}
      {tab === 'policies' && sup && <Section name="policies" title="Booking policy defaults" editable render={(f, set) => (
        <div className="form-grid">
          <Field label="Free cancellation until (hours before)"><input className="input" type="number" min={0} value={Number(f.free_cancellation_hours)} onChange={(e) => set('free_cancellation_hours', Number(e.target.value))} /></Field>
          <Field label="Mark table no-show after (minutes late)"><input className="input" type="number" min={0} value={Number(f.no_show_after_minutes)} onChange={(e) => set('no_show_after_minutes', Number(e.target.value))} /></Field>
          <Field label="Default check-in time"><input className="input" type="time" value={String(f.default_check_in)} onChange={(e) => set('default_check_in', e.target.value)} /></Field>
          <Field label="Default check-out time"><input className="input" type="time" value={String(f.default_check_out)} onChange={(e) => set('default_check_out', e.target.value)} /></Field>
          <div className="span2"><Switch checked={!!f.send_confirmation} onChange={(v) => set('send_confirmation', v)} label="Send guests a confirmation after every booking" /></div>
        </div>)} />}
      {tab === 'integrations' && sup && <Section name="integrations" title="API keys" editable render={(f, set) => (
        <div className="col gap-lg">
          <div className="banner info">Keys are encrypted and shown masked. Leave a field unchanged to keep the saved key; type a new value to replace it.</div>
          <div className="form-grid">
            {([['telephony_api_key', 'Telephony / dialer API key'], ['llm_api_key', 'LLM API key'], ['stt_api_key', 'Speech-to-text API key'], ['tts_api_key', 'Text-to-speech API key'], ['sms_api_key', 'SMS API key'], ['whatsapp_token', 'WhatsApp token'], ['smtp_password', 'Email (SMTP) password']] as const).map(([k, label]) => (
              <Field key={k} label={label}><input className="input mono" type="text" autoComplete="off" value={String(f[k] ?? '')} onChange={(e) => set(k, e.target.value)} placeholder="Not set" /></Field>
            ))}
          </div>
        </div>)} />}
      {tab === 'data' && sup && <Section name="retention" title="How long data is kept" editable render={(f, set) => (
        <div className="form-grid">
          <Field label="Call recordings (days)" hint="Audio is deleted automatically after this"><input className="input" type="number" min={7} value={Number(f.recordings_days)} onChange={(e) => set('recordings_days', Number(e.target.value))} /></Field>
          <Field label="Transcripts (days)"><input className="input" type="number" min={7} value={Number(f.transcripts_days)} onChange={(e) => set('transcripts_days', Number(e.target.value))} /></Field>
          <Field label="Audit log (days)"><input className="input" type="number" min={30} value={Number(f.audit_days)} onChange={(e) => set('audit_days', Number(e.target.value))} /></Field>
          <div className="span2 hint">Retention is applied by a scheduled cleanup job. Shorter periods reduce privacy risk; check what your local data-protection law requires.</div>
        </div>)} />}
      {tab === 'appearance' && <Appearance />}
    </>
  )
}

function Section({ name, title, editable, render }: { name: string; title: string; editable: boolean; render: (f: Obj, set: (k: string, v: string | number | boolean) => void) => ReactNode }) {
  const { toast } = useUi()
  const q = useAsync(() => api.get<Obj>(`/settings/${name}`), [name])
  const [f, setF] = useState<Obj | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (q.data) setF(q.data) }, [q.data])
  const dirty = !!q.data && !!f && JSON.stringify(q.data) !== JSON.stringify(f)
  async function save() {
    setBusy(true)
    try { const r = await api.put<Obj>(`/settings/${name}`, f); setF(r); q.setData(r); toast('Settings saved') } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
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
    try { await api.patch('/auth/me', f); refreshUser(); toast('Profile saved') } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
  }
  async function changePw() {
    if (pw.new_password !== pw.confirm) { toast('New passwords do not match', true); return }
    setBusy(true)
    try {
      const r = await api.post<{ token: string }>('/auth/password', { current_password: pw.current_password, new_password: pw.new_password })
      const { setToken } = await import('../api')
      setToken(r.token)
      setPw({ current_password: '', new_password: '', confirm: '' }); toast('Password changed')
    } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
  }
  return (
    <div className="grid g-2-1" style={{ alignItems: 'start' }}>
      <Card className="col gap-lg">
        <div className="row"><span className="avatar" style={{ width: 52, height: 52, fontSize: 18 }}>{initials(user.name)}</span><div><b style={{ fontSize: 16 }}>{user.name}</b><div className="row" style={{ gap: 6 }}><Badge tone="accent">{user.role_label}</Badge><span className="muted">@{user.username}</span></div></div></div>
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
    <Card className="col">
      <div className="card-title">Theme</div>
      <Seg<ThemePref> value={t} onChange={(v) => { setT(v); applyTheme(v) }} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'Match my device' }]} />
      <div className="hint">Saved in this browser only.</div>
    </Card>
  )
}
