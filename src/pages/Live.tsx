import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { CallDetail } from '../api'
import { Badge, Btn, Card, ErrorBox, Field, Icon, Loading, Modal, PageHead, Empty, Switch, useAuth, useBranches, useUi } from '../ui'
import { clock, dur, errMsg, useAsync } from '../util'
import { Mood } from './Calls'

interface LiveResp { results: CallDetail[]; active: number; capacity: number; can_listen: boolean; can_end: boolean }
const STATE_LABEL: Record<string, string> = { listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', hold: 'Wrapping up' }

export default function Live() {
  const { can, user } = useAuth()
  const { branch } = useBranches()
  const { toast } = useUi()
  const q = useAsync(() => api.get<LiveResp>('/live-calls', { branch }), [branch], 3000)
  const [sel, setSel] = useState<number | null>(null)
  const [listening, setListening] = useState<number | null>(null)
  const [ending, setEnding] = useState<CallDetail | null>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const chat = useRef<HTMLDivElement>(null)

  const calls = q.data?.results ?? []
  const current = calls.find((c) => c.id === sel) ?? calls[0] ?? null
  const lines = current?.transcript.length ?? 0

  useEffect(() => { chat.current?.scrollTo({ top: chat.current.scrollHeight, behavior: 'smooth' }) }, [lines, current?.id])
  // stop listening when the call disappears (it ended)
  useEffect(() => {
    if (listening !== null && q.data && !calls.some((c) => c.id === listening)) {
      audio.current?.pause()
      setListening(null)
      toast('The call you were listening to has ended')
    }
  }, [q.data]) // eslint-disable-line react-hooks/exhaustive-deps

  async function listen(c: CallDetail) {
    if (listening === c.id) { audio.current?.pause(); setListening(null); return }
    try {
      const r = await api.post<{ audio_url: string }>(`/live-calls/${c.id}/listen`)
      if (audio.current) {
        audio.current.src = api.mediaUrl(r.audio_url.replace(/^\/api/, ''))
        audio.current.loop = true
        await audio.current.play().catch(() => toast('Click the page once, then try again (the browser blocked audio).', true))
      }
      setListening(c.id)
    } catch (e) { toast(errMsg(e), true) }
  }
  async function simulate() {
    try { await api.post('/live-calls/simulate', { branch: branch !== 'all' ? Number(branch) : undefined }); q.reload(); toast('Simulated incoming call created') } catch (e) { toast(errMsg(e), true) }
  }

  const cap = q.data?.capacity ?? 20
  const active = q.data?.active ?? 0
  return (
    <>
      <PageHead title="Live Calls" sub="Supervise calls as they happen. Listening is one-way — the caller can't hear you.">
        <div className="card row" style={{ padding: '7px 14px', gap: 10 }}>
          <span className="eq" aria-hidden="true"><i /><i /><i /><i /></span>
          <b className="num">{active}</b><span className="muted">of {cap} lines in use</span>
        </div>
        {(user.role === 'super_admin' || user.role === 'manager') && <Btn icon="plus" onClick={simulate}>Simulate call</Btn>}
      </PageHead>
      {q.error && <ErrorBox message={q.error} retry={q.reload} />}
      {q.loading && !q.data && <Loading />}
      {listening !== null && (
        <div className="banner info" style={{ marginBottom: 14 }}>
          <Icon name="headphones" size={18} /><div className="grow">You are listening to call #{listening}. This is recorded in the audit log.</div>
          <Btn size="sm" onClick={() => { audio.current?.pause(); setListening(null) }}>Stop listening</Btn>
        </div>
      )}
      <audio ref={audio} hidden />
      {q.data && !calls.length && <Card><Empty title="No calls in progress">New calls appear here the moment a guest rings.</Empty></Card>}
      {calls.length > 0 && (
        <div className="grid live-split">
          <div className="col">
            {calls.map((c) => (
              <div key={c.id} className={'live-card' + (current?.id === c.id ? ' sel' : '')} onClick={() => setSel(c.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSel(c.id)}>
                <div className="row">
                  <span className="dot ok" /><b className="grow">{c.caller_number}</b><span className="num muted">{clock(c.duration_sec)}</span>
                </div>
                <div className="row" style={{ marginTop: 6, gap: 8 }}>
                  <span className="muted grow">{c.branch_name}</span>
                  <Badge tone="teal">{STATE_LABEL[c.state] ?? c.state}</Badge>
                </div>
                <div className="muted" style={{ marginTop: 8, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.transcript.length ? `“${c.transcript[c.transcript.length - 1].text}”` : 'Connecting…'}
                </div>
              </div>
            ))}
          </div>
          {current && (
            <Card className="col">
              <div className="row wrap">
                <div className="grow">
                  <h3 style={{ fontFamily: 'var(--display)', fontSize: 20 }}>{current.caller_number}</h3>
                  <div className="muted">{current.branch_name} · <span className="num">{dur(current.duration_sec)}</span> · {current.avg_latency_ms} ms response</div>
                </div>
                <Mood v={current.sentiment} />
                {q.data?.can_listen && <Btn icon="headphones" variant={listening === current.id ? 'primary' : 'default'} onClick={() => listen(current)}>{listening === current.id ? 'Listening…' : 'Listen in'}</Btn>}
                {q.data?.can_end && <Btn icon="phoneoff" variant="danger" onClick={() => setEnding(current)}>End call</Btn>}
              </div>
              <div className="chat" ref={chat} style={{ maxHeight: 440, overflowY: 'auto', paddingRight: 4 }} aria-live="polite">
                {current.transcript.map((l, i) => (
                  <div key={i} className={`msg ${l.speaker}`}>
                    <div className="who">{l.speaker === 'tool' ? 'Agent action' : l.speaker === 'agent' ? 'Aatithya' : 'Caller'}</div>{l.text}
                  </div>
                ))}
                {!current.transcript.length && <p className="muted">Waiting for the conversation to start…</p>}
              </div>
              {!can('live', 'end') && <div className="hint">Your role can listen but not end calls.</div>}
            </Card>
          )}
        </div>
      )}
      {ending && <EndDialog call={ending} onClose={() => setEnding(null)} onDone={() => { setEnding(null); q.reload() }} />}
    </>
  )
}

function EndDialog({ call, onClose, onDone }: { call: CallDetail; onClose: () => void; onDone: () => void }) {
  const { toast } = useUi()
  const [reason, setReason] = useState('')
  const [closing, setClosing] = useState(true)
  const [busy, setBusy] = useState(false)
  async function go() {
    setBusy(true)
    try { await api.post(`/live-calls/${call.id}/end`, { reason, play_closing: closing }); toast('Call ended'); onDone() } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  return (
    <Modal title="End this call?" onClose={onClose} footer={<><Btn onClick={onClose}>Keep call</Btn><Btn variant="danger" icon="phoneoff" busy={busy} disabled={!reason.trim()} onClick={go}>End call now</Btn></>}>
      <div className="col gap-lg">
        <p style={{ margin: 0 }}>The caller <b className="mono">{call.caller_number}</b> will be disconnected after {closing ? 'the agent says goodbye' : 'immediately'}. This cannot be undone.</p>
        <Field label="Reason (required, saved in the audit log)">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Abusive caller, test call, agent loop" autoFocus />
        </Field>
        <Switch checked={closing} onChange={setClosing} label="Let the agent say a polite goodbye first" />
      </div>
    </Modal>
  )
}
