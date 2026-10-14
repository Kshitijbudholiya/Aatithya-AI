import { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import { Badge, Btn, Card, ErrorBox, Field, Loading, Modal, PageHead, Switch, Tabs, useUi } from '../ui'
import { errMsg, fmtDateTime, useAsync } from '../util'

type Cfg = Record<string, string | number | boolean | string[]>
interface AgentResp {
  published: { version: number; data: Cfg; updated_at: string; updated_by: string }
  draft: Cfg | null
  versions: { version: number; created_at: string; created_by: string; note: string }[]
  choices: Record<string, string[]>
  can_edit: boolean
}
type TabKey = 'model' | 'prompt' | 'voice' | 'rules' | 'escalation' | 'safety' | 'test' | 'versions'

export default function Agent() {
  const { toast, confirm } = useUi()
  const q = useAsync(() => api.get<AgentResp>('/agent'), [])
  const [tab, setTab] = useState<TabKey>('model')
  const [form, setForm] = useState<Cfg | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const r = q.data

  useEffect(() => {
    if (r && !form) setForm(r.draft ?? r.published.data)
  }, [r]) // eslint-disable-line react-hooks/exhaustive-deps

  const changedKeys = useMemo(() => (r && form ? Object.keys(form).filter((k) => JSON.stringify(form[k]) !== JSON.stringify(r.published.data[k])) : []), [r, form])
  const set = (k: string, v: Cfg[string]) => { setForm((f) => ({ ...(f as Cfg), [k]: v })); setDirty(true) }

  async function saveDraft() {
    setBusy(true)
    try { await api.put('/agent/draft', { data: form }); setDirty(false); toast('Draft saved — not live yet'); q.reload() } catch (e) { toast(errMsg(e), true) } finally { setBusy(false) }
  }
  async function discard() {
    if (!(await confirm({ title: 'Discard changes?', body: 'Your draft is deleted and the form returns to the live configuration.', confirmLabel: 'Discard', danger: true }))) return
    try { await api.del('/agent/draft'); setForm(r?.published.data ?? null); setDirty(false); q.reload() } catch (e) { toast(errMsg(e), true) }
  }
  async function rollback(v: number) {
    if (!(await confirm({ title: `Roll back to version ${v}?`, body: 'This publishes that earlier configuration as a new version right away. New calls will use it.', confirmLabel: 'Roll back' }))) return
    try { await api.post(`/agent/rollback/${v}`); toast(`Rolled back to v${v}`); setForm(null); setDirty(false); q.reload() } catch (e) { toast(errMsg(e), true) }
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
  const select = (k: string, label: string, opts: string[], hint?: string) => (
    <Field label={label} hint={hint}><select className="select" disabled={ro} value={str(k)} onChange={(e) => set(k, e.target.value)}>{opts.map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>
  )
  const area = (k: string, label: string, rows: number, hint?: string) => (
    <Field label={label} hint={hint} span2><textarea className="textarea" style={{ minHeight: rows * 22 }} disabled={ro} value={str(k)} onChange={(e) => set(k, e.target.value)} /></Field>
  )
  const sw = (k: string, label: string) => <Switch checked={bool(k)} disabled={ro} onChange={(v) => set(k, v)} label={label} />

  return (
    <>
      <PageHead title="Agent" sub="How the cloud LLM concierge thinks, sounds and behaves. Changes are drafted first, then published.">
        <Badge tone="ok">Live: v{r.published.version}</Badge>
        {(dirty || r.draft || changedKeys.length > 0) && <Badge tone="warn">{changedKeys.length || 'Unpublished'} {changedKeys.length ? `change${changedKeys.length > 1 ? 's' : ''} not live` : 'draft'}</Badge>}
        {!ro && <>
          {(r.draft || dirty) && <Btn variant="ghost" onClick={discard}>Discard draft</Btn>}
          <Btn onClick={saveDraft} busy={busy} disabled={!dirty}>Save draft</Btn>
          <Btn variant="primary" icon="upload" disabled={!changedKeys.length || dirty} onClick={() => setPublishing(true)} title={dirty ? 'Save the draft first' : undefined}>Publish</Btn>
        </>}
      </PageHead>
      {ro && <div className="banner info" style={{ marginBottom: 14 }}>You can view the live configuration but only a Super Admin can change it.</div>}
      <Tabs value={tab} onChange={setTab} tabs={[
        { value: 'model', label: 'Model' }, { value: 'prompt', label: 'Prompt & greeting' }, { value: 'voice', label: 'Voice & language' },
        { value: 'rules', label: 'Booking rules' }, { value: 'escalation', label: 'Escalation' }, { value: 'safety', label: 'Safety & limits' },
        { value: 'test', label: 'Test' }, { value: 'versions', label: `History (${r.versions.length})` },
      ]} />
      <Card>
        {tab === 'model' && <div className="form-grid">
          {select('llm_provider', 'LLM provider', r.choices.llm_provider)}
          {text('llm_model', 'Model', 'Exact model name from your provider')}
          {text('fallback_model', 'Fallback model', 'Used automatically if the main model is slow or failing')}
          {number('max_tokens', 'Max reply length (tokens)', { min: 50, max: 4000 }, 'Shorter replies sound more natural on a phone call')}
          <Field label={`Temperature: ${str('temperature')}`} hint="Lower = consistent and precise. Higher = more varied wording.">
            <input type="range" min={0} max={1.5} step={0.05} disabled={ro} value={Number(form.temperature)} onChange={(e) => set('temperature', Number(e.target.value))} style={{ accentColor: 'var(--accent)' }} />
          </Field>
          <div className="span2 hint">API keys are stored encrypted under Settings → Integrations, never here.</div>
        </div>}
        {tab === 'prompt' && <div className="form-grid">
          {area('system_prompt', 'System prompt', 9, 'Variables: {{hotel_name}}, {{branch}}, {{today}}. Use plain instructions; the knowledge base is added automatically.')}
          {area('greeting', 'Greeting (first thing the caller hears)', 3, 'Use {{branch}} to say the branch name.')}
          {text('closing', 'Closing line')}
          {text('hold_message', 'Hold message', 'Said while the agent looks something up')}
          {text('fallback_phrase', "When it didn't understand", undefined, true)}
        </div>}
        {tab === 'voice' && <div className="form-grid">
          {select('stt_provider', 'Speech-to-text provider', r.choices.stt_provider)}
          {text('stt_language', 'Recognition language', '"auto" detects Hindi/English per call')}
          {select('tts_provider', 'Text-to-speech provider', r.choices.tts_provider)}
          {text('tts_voice', 'Voice')}
          <Field label={`Speaking speed: ${str('tts_speed')}×`}><input type="range" min={0.5} max={2} step={0.05} disabled={ro} value={Number(form.tts_speed)} onChange={(e) => set('tts_speed', Number(e.target.value))} style={{ accentColor: 'var(--accent)' }} /></Field>
          {number('tts_pitch', 'Pitch adjustment', { min: -10, max: 10, step: 1 })}
          <Field label="Languages the agent offers" hint="Comma separated" span2>
            <input className="input" disabled={ro} value={(form.languages as string[]).join(', ')} onChange={(e) => set('languages', e.target.value.split(',').map((s) => s.trim()).filter(Boolean))} /></Field>
        </div>}
        {tab === 'rules' && <div className="col gap-lg">
          <div className="grid g2">{sw('allow_book_room', 'Can book rooms')}{sw('allow_book_table', 'Can book tables')}{sw('allow_cancel', 'Can cancel reservations')}{sw('allow_reschedule', 'Can reschedule reservations')}{sw('allow_take_message', 'Can take messages')}{sw('require_confirmation', 'Always read back details before confirming')}</div>
          <div className="form-grid">
            {number('max_party_size', 'Largest table party the agent may book', { min: 1 }, 'Larger groups are transferred to a human')}
            {number('max_advance_days', 'How far ahead guests can book (days)', { min: 1 })}
            {select('after_hours_behavior', 'Outside opening hours', r.choices.after_hours_behavior)}
          </div>
        </div>}
        {tab === 'escalation' && <div className="form-grid">
          {text('escalation_number', 'Transfer-to-human number', 'Where calls go when the agent hands over. Leave blank to take a message instead.')}
          <div className="col"><div className="label">Hand over when…</div>{sw('escalate_on_request', 'The caller asks for a person')}{sw('escalate_on_misunderstanding', 'The agent repeatedly misunderstands')}{sw('escalate_on_anger', 'The caller sounds upset')}</div>
        </div>}
        {tab === 'safety' && <div className="form-grid">
          {number('max_call_seconds', 'Longest call (seconds)', { min: 30 }, 'The agent wraps up politely at this limit')}
          {number('silence_timeout_sec', 'Hang up after silence (seconds)', { min: 3 })}
          {text('blocked_topics', 'Topics the agent must decline', 'Comma separated', true)}
          <div className="col span2">{sw('redact_pii', 'Remove card and ID numbers from transcripts')}{sw('announce_recording', 'Tell callers the call is recorded')}</div>
        </div>}
        {tab === 'test' && <TestConsole draft={form} />}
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
      {publishing && <PublishDialog changed={changedKeys} before={r.published.data} after={form} onClose={() => setPublishing(false)} onDone={() => { setPublishing(false); setForm(null); setDirty(false); q.reload() }} />}
    </>
  )
}

function PublishDialog({ changed, before, after, onClose, onDone }: { changed: string[]; before: Cfg; after: Cfg; onClose: () => void; onDone: () => void }) {
  const { toast } = useUi()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    try { const r = await api.post<{ version: number }>('/agent/publish', { note, data: after }); toast(`Published v${r.version} — live for new calls`); onDone() } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  const show = (v: Cfg[string]) => { const s = Array.isArray(v) ? v.join(', ') : String(v); return s.length > 90 ? s.slice(0, 90) + '…' : s }
  return (
    <Modal title="Publish changes" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} onClick={go}>Publish now</Btn></>}>
      <div className="col gap-lg">
        <div className="banner warn">Calls that start after publishing use the new settings. Calls in progress are not affected.</div>
        <div className="col" style={{ gap: 6 }}>
          {changed.map((k) => <div key={k} style={{ fontSize: 13 }}><b>{k.replace(/_/g, ' ')}</b><div className="muted"><s>{show(before[k])}</s> → <span style={{ color: 'var(--text)' }}>{show(after[k])}</span></div></div>)}
        </div>
        <Field label="What changed and why (optional)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Warmer greeting for festive season" /></Field>
      </div>
    </Modal>
  )
}

function TestConsole({ draft }: { draft: Cfg }) {
  const [msg, setMsg] = useState('')
  const [log, setLog] = useState<{ who: 'caller' | 'agent'; text: string; note?: string }[]>([{ who: 'agent', text: String(draft.greeting).replace(/{{\s*branch\s*}}/g, 'our hotel') }])
  const [busy, setBusy] = useState(false)
  async function send() {
    if (!msg.trim()) return
    const m = msg
    setMsg(''); setBusy(true)
    setLog((l) => [...l, { who: 'caller', text: m }])
    try {
      const r = await api.post<{ reply: string; retrieved: { title: string }[] }>('/agent/test', { message: m })
      setLog((l) => [...l, { who: 'agent', text: r.reply, note: r.retrieved.length ? `From: ${r.retrieved.map((x) => x.title).join(' · ')}` : 'No matching knowledge base entry' }])
    } catch (e) { setLog((l) => [...l, { who: 'agent', text: errMsg(e) }]) } finally { setBusy(false) }
  }
  return (
    <div className="col">
      <div className="banner info">This console checks what the agent would pull from your knowledge base. Replies are not generated by the live model here, so it never costs credits.</div>
      <div className="chat">
        {log.map((l, i) => <div key={i} className={`msg ${l.who}`}><div className="who">{l.who === 'agent' ? 'Aatithya' : 'You'}</div>{l.text}{l.note && <div className="hint" style={{ marginTop: 4 }}>{l.note}</div>}</div>)}
      </div>
      <div className="row"><input className="input" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="Ask like a guest would…" aria-label="Message" />
        <Btn variant="primary" icon="send" busy={busy} onClick={send}>Send</Btn></div>
    </div>
  )
}
