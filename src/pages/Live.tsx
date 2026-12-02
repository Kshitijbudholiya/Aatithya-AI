import { useEffect, useRef, useState } from 'react'
import { listen_call_url, live_url, refresh_access_token, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { CallDetail } from '../types'
import { Badge, Btn, Card, ErrorBox, Field, Icon, Loading, Modal, PageHead, Empty, Switch, useAuth, useBranches, useUi } from '../ui'
import { clock, dur, errMsg, useAsync } from '../util'
import { Mood } from './Calls'

interface LiveResp { results: CallDetail[]; active: number; capacity: number; can_listen: boolean; can_end: boolean }
const STATE_LABEL: Record<string, string> = { ringing: 'Ringing', active: 'In conversation', on_hold: 'Wrapping up', transferring: 'Transferring' }

const b64 = (text: string) => {
  const raw = atob(text)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

export default function Live() {
  const { can } = useAuth()
  const { branch } = useBranches()
  const { toast } = useUi()
  const q = useAsync(() => server_get_request(live_url, { branch }) as Promise<LiveResp>, [branch], 3000)
  const [sel, setSel] = useState<number | null>(null)
  const [listening, setListening] = useState<number | null>(null)
  const [ending, setEnding] = useState<CallDetail | null>(null)
  const sock = useRef<WebSocket | null>(null)
  const actx = useRef<AudioContext | null>(null)
  const cursor = useRef({ caller: 0, agent: 0 })
  const agentSrc = useRef(new Set<AudioBufferSourceNode>())
  const chat = useRef<HTMLDivElement>(null)

  const calls = q.data?.results ?? []
  const current = calls.find((c) => c.id === sel) ?? calls[0] ?? null
  const lines = current?.transcript.length ?? 0

  useEffect(() => { chat.current?.scrollTo({ top: chat.current.scrollHeight, behavior: 'smooth' }) }, [lines, current?.id])
  // stop listening when the call disappears (it ended)
  useEffect(() => {
    if (listening !== null && q.data && !calls.some((c) => c.id === listening)) {
      stopListening()
      toast('The call you were listening to has ended')
    }
  }, [q.data]) // eslint-disable-line react-hooks/exhaustive-deps

  function stopListening() {
    const socket = sock.current
    sock.current = null
    socket?.close()
    agentSrc.current.clear()
    if (actx.current && actx.current.state !== 'closed') void actx.current.close()
    actx.current = null
    setListening(null)
  }

  function playChunk(m: { who: 'caller' | 'agent'; rate: number; payload: string }) {
    const ctx = actx.current
    if (!ctx) return
    const bytes = b64(m.payload)
    const view = new DataView(bytes.buffer)
    const count = Math.floor(bytes.length / 2)
    if (!count) return
    const buffer = ctx.createBuffer(1, count, m.rate)
    const ch = buffer.getChannelData(0)
    for (let i = 0; i < count; i++) ch[i] = view.getInt16(i * 2, true) / 32768
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(ctx.destination)
    const at = Math.max(ctx.currentTime + 0.12, cursor.current[m.who])
    src.start(at)
    cursor.current[m.who] = at + buffer.duration
    if (m.who === 'agent') {
      agentSrc.current.add(src)
      src.onended = () => agentSrc.current.delete(src)
    }
  }

  async function listen(c: CallDetail) {
    if (listening === c.id) { stopListening(); return }
    stopListening()
    try {
      await server_post_request(`${live_url}/${c.id}/listen`)
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AC()
      await ctx.resume()
      actx.current = ctx
      cursor.current = { caller: 0, agent: 0 }
      const token = await refresh_access_token()
      const socket = new WebSocket(`${listen_call_url}?token=${encodeURIComponent(token)}&call=${c.id}`)
      sock.current = socket
      socket.onmessage = (e) => {
        const m = JSON.parse(e.data as string)
        if (m.event === 'audio') playChunk(m)
        else if (m.event === 'clear') {
          agentSrc.current.forEach((s) => { try { s.stop() } catch { /* already stopped */ } })
          agentSrc.current.clear()
          cursor.current.agent = 0
        }
      }
      socket.onclose = (e) => {
        if (sock.current !== socket) return
        stopListening()
        toast(e.code === 4401 ? 'Could not start listening (not allowed, or the call has ended).' : 'Listening stopped.', e.code === 4401)
      }
      setListening(c.id)
    } catch (e) { stopListening(); toast(errMsg(e), true) }
  }
  useEffect(() => () => { sock.current?.close() }, [])
  const cap = q.data?.capacity ?? 20
  const active = q.data?.active ?? 0
  return (
    <>
      <PageHead title="Live Calls" sub="Supervise calls as they happen. Listening is one-way — the caller can't hear you.">
        <div className="card row" style={{ padding: '7px 14px', gap: 10 }}>
          <span className="eq" aria-hidden="true"><i /><i /><i /><i /></span>
          <b className="num">{active}</b><span className="muted">of {cap} lines in use</span>
        </div>
      </PageHead>
      {q.error && <ErrorBox message={q.error} retry={q.reload} />}
      {q.loading && !q.data && <Loading />}
      {listening !== null && (
        <div className="banner info" style={{ marginBottom: 14 }}>
          <Icon name="headphones" size={18} /><div className="grow">You are listening to call #{listening}. This is recorded in the audit log.</div>
          <Btn size="sm" onClick={stopListening}>Stop listening</Btn>
        </div>
      )}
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
    try { await server_post_request(`${live_url}/${call.id}/end`, { reason, play_closing: closing }); toast('Call ended'); onDone() } catch (e) { toast(errMsg(e), true); setBusy(false) }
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
