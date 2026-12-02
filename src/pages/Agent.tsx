import { useEffect, useMemo, useState } from 'react'
import { agent_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import { Badge, Btn, Card, ErrorBox, Field, Loading, PageHead, Switch, Tabs, useUi } from '../ui'
import { errMsg, fmtDateTime, useAsync } from '../util'

type Cfg = Record<string, string | number | boolean>
interface AgentResp {
  published: { version: number; data: Cfg; updated_at: string; updated_by: string }
  defaults: Cfg
  versions: { version: number; created_at: string; created_by: string; note: string }[]
  can_edit: boolean
}
type TabKey = 'prompt' | 'rules' | 'limits' | 'versions'

export default function Agent() {
  const { toast, confirm } = useUi()
  const q = useAsync(() => server_get_request(agent_url) as Promise<AgentResp>, [])
  const [tab, setTab] = useState<TabKey>('prompt')
  const [form, setForm] = useState<Cfg | null>(null)
  const [busy, setBusy] = useState(false)
  const r = q.data

  useEffect(() => {
    if (r && !form) setForm(r.published.data)
  }, [r]) // eslint-disable-line react-hooks/exhaustive-deps

  const changedKeys = useMemo(() => (r && form ? Object.keys(form).filter((k) => JSON.stringify(form[k]) !== JSON.stringify(r.published.data[k])) : []), [r, form])
  const set = (k: string, v: Cfg[string]) => setForm((f) => ({ ...(f as Cfg), [k]: v }))

  async function save() {
    setBusy(true)
    try { const res = await server_post_request(`${agent_url}/publish`, { data: form, note: changedKeys.map((k) => k.replace(/_/g, ' ')).join(', ').slice(0, 190) }); toast(`Saved as v${res.version} — used from the next call`); setForm(null); q.reload() } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
  }
  async function reset() {
    if (!r || !(await confirm({ title: 'Discard unsaved changes?', body: 'The form returns to the saved settings.', confirmLabel: 'Discard', danger: true }))) return
    setForm(r.published.data)
  }
  async function rollback(v: number) {
    if (!(await confirm({ title: `Roll back to version ${v}?`, body: 'This saves that earlier configuration as a new version right away. The next call will use it.', confirmLabel: 'Roll back' }))) return
    try { await server_post_request(`${agent_url}/rollback/${v}`); toast(`Rolled back to v${v}`); setForm(null); q.reload() } catch (e) { toast(errMsg(e), true) }
  }

  if (q.error) return <ErrorBox message={q.error} retry={q.reload} />
  if (!r || !form) return <Loading />
  const ro = !r.can_edit
  const str = (k: string) => String(form[k] ?? '')
  const bool = (k: string) => !!form[k]
  const text = (k: string, label: string, hint?: string, span2?: boolean) => (
    <Field label={label} hint={hint} span2={span2}><input className="input" disabled={ro} value={str(k)} onChange={(e) => set(k, e.target.value)} /></Field>
  )
  const number = (k: string, label: string, props: { min?: number; max?: number; step?: number } = {}, hint?: string) => (
    <Field label={label} hint={hint}><input className="input" type="number" disabled={ro} {...props} value={str(k)} onChange={(e) => set(k, e.target.value === '' ? '' : Number(e.target.value))} /></Field>
  )
  const area = (k: string, label: string, rows: number, hint?: string) => (
    <Field label={label} hint={hint} span2><textarea className="textarea" style={{ minHeight: rows * 22 }} disabled={ro} value={str(k)} onChange={(e) => set(k, e.target.value)} /></Field>
  )
  const sw = (k: string, label: string) => <Switch checked={bool(k)} disabled={ro} onChange={(v) => set(k, v)} label={label} />

  return (
    <>
      <PageHead title="Agent" sub="How the concierge sounds and behaves. Saved changes apply from the next call; calls in progress are not affected.">
        <Badge tone="ok">Live: v{r.published.version}</Badge>
        {changedKeys.length > 0 && <Badge tone="warn">{changedKeys.length} unsaved</Badge>}
        {!ro && <>
          {changedKeys.length > 0 && <Btn variant="ghost" onClick={reset}>Discard</Btn>}
          <Btn variant="primary" icon="upload" busy={busy} disabled={!changedKeys.length} onClick={save}>Save changes</Btn>
        </>}
      </PageHead>
      {ro && <div className="banner info" style={{ marginBottom: 14 }}>You can view the live configuration but only a Super Admin can change it.</div>}
      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'prompt', label: 'Prompt & greeting' },
        { value: 'rules', label: 'Booking rules' }, { value: 'limits', label: 'Call limits' },
        { value: 'versions', label: `History (${r.versions.length})` },
      ]} />
      <Card>
        {tab === 'prompt' && <div className="form-grid">
          {area('system_prompt', 'System prompt', 12, 'Variables: {{hotel_name}}, {{branch}}, {{today}}. The call flow, booking rules, limits and knowledge base are added automatically.')}
          {area('greeting', 'Greeting (first thing the caller hears)', 3, 'Use {{branch}} for the branch name and {{hotel_name}} for the group name.')}
          {text('closing', 'Closing line', 'Said before the agent hangs up', true)}
          {text('silence_prompt', 'Line said after a silence', undefined, true)}
          {text('fallback_phrase', "Line said if the agent could not produce a reply", undefined, true)}
        </div>}
        {tab === 'rules' && <div className="col gap-lg">
          <div className="grid g2">{sw('allow_book_room', 'Can book rooms')}{sw('allow_book_table', 'Can book tables')}{sw('allow_cancel', 'Can cancel reservations')}{sw('require_confirmation', 'Always read back details before confirming')}</div>
          <div className="form-grid">
            {number('max_party_size', 'Largest table party the agent may book', { min: 1 }, 'Larger groups are not booked by phone')}
            {number('max_advance_days', 'How far ahead guests can book (days)', { min: 1 })}
          </div>
        </div>}
        {tab === 'limits' && <div className="form-grid">
          {number('max_call_seconds', 'Longest call (seconds)', { min: 30 }, 'The agent says the closing line and hangs up at this limit')}
          {number('silence_timeout_sec', 'Prompt the caller after silence (seconds)', { min: 3 })}
          {text('blocked_topics', 'Topics the agent must decline', 'Comma separated', true)}
        </div>}
        {tab === 'versions' && (
          <div className="col">
            {r.versions.map((v) => (
              <div key={v.version} className="row card card-pad" style={{ boxShadow: 'none' }}>
                <Badge tone={v.version === r.published.version ? 'ok' : ''}>v{v.version}</Badge>
                <div className="grow"><div>{v.note || <span className="muted">No note</span>}</div><div className="muted" style={{ fontSize: 12.5 }}>{fmtDateTime(v.created_at)} · {v.created_by}</div></div>
                {v.version === r.published.version ? <Badge tone="ok">Live</Badge> : !ro && <Btn size="sm" onClick={() => rollback(v.version)}>Roll back</Btn>}
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  )
}
