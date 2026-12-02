import { useCallback, useEffect, useRef, useState } from 'react'
import { refresh_access_token, web_call_url } from '../services/ServiceConnection'
import { Badge, Btn, Card, CardHead, Field, Icon, PageHead, Switch, useBranches } from '../ui'
import { errMsg } from '../util'
import './Test.css'

type Status = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended'
type Speaker = 'agent' | 'caller' | 'tool'
interface Line { id: number; speaker: Speaker; text: string; kind?: string }
interface Source { title: string; category: string; distance: number | null }
interface Metrics {
  stt_ms?: number; rag_ms?: number; filler?: string; filler_ms?: number; llm_ttft_ms?: number
  llm_total_ms?: number; tts_ms?: number; first_audio_ms?: number; interrupted?: boolean; sources?: Source[]
  llm_error?: string; rag_error?: string; filler_error?: string; tuning_disabled?: string; tools_disabled?: string
}

const RATE = 16000
const STATE_LABEL: Record<Status, string> = {
  idle: 'Ready to call', connecting: 'Connecting…', listening: 'Listening', thinking: 'Thinking…', speaking: 'Speaking', ended: 'Call ended',
}

const WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.ratio = sampleRate / options.processorOptions.targetRate
    this.chunk = Math.round(options.processorOptions.targetRate * 0.02)
    this.out = new Int16Array(this.chunk)
    this.n = 0
    this.acc = 0
    this.cnt = 0
    this.phase = 0
    this.sumsq = 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      this.acc += channel[i]
      this.cnt++
      this.phase += 1
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio
        const v = Math.max(-1, Math.min(1, this.acc / this.cnt))
        this.acc = 0
        this.cnt = 0
        this.out[this.n++] = Math.round(v * 32767)
        this.sumsq += v * v
        if (this.n >= this.chunk) {
          const level = Math.sqrt(this.sumsq / this.chunk)
          const pcm = this.out.buffer.slice(0)
          this.port.postMessage({ pcm, level }, [pcm])
          this.n = 0
          this.sumsq = 0
        }
      }
    }
    return true
  }
}
registerProcessor('pcm-capture', PcmCapture)
`

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf)
  let text = ''
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i])
  return btoa(text)
}

const fromBase64 = (text: string) => {
  const raw = atob(text)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

const ms = (v?: number) => (v === undefined ? '—' : `${v} ms`)

export default function Test() {
  const { branches, branch } = useBranches()
  const options = branches.filter((b) => b.status !== 'archived')
  const [branchId, setBranchId] = useState('')
  const [number, setNumber] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [lines, setLines] = useState<Line[]>([])
  const [partial, setPartial] = useState('')
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const [fillers, setFillers] = useState<string[]>([])
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [callerName, setCallerName] = useState('')
  const [muted, setMuted] = useState(false)
  const [level, setLevel] = useState(0)
  const [typed, setTyped] = useState('')

  const ws = useRef<WebSocket | null>(null)
  const ctx = useRef<AudioContext | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const node = useRef<AudioWorkletNode | null>(null)
  const sources = useRef(new Set<AudioBufferSourceNode>())
  const nextTime = useRef(0)
  const marks = useRef<string[]>([])
  const mutedRef = useRef(false)
  const gotReady = useRef(false)
  const lineId = useRef(0)
  const chat = useRef<HTMLDivElement>(null)
  const live = status !== 'idle' && status !== 'ended'

  useEffect(() => {
    if (branchId || !options.length) return
    const preferred = options.find((b) => String(b.id) === branch)
    setBranchId(String((preferred ?? options[0]).id))
  }, [options, branch, branchId])

  useEffect(() => { chat.current?.scrollTo({ top: chat.current.scrollHeight, behavior: 'smooth' }) }, [lines.length, partial])
  useEffect(() => { mutedRef.current = muted }, [muted])

  const send = useCallback((payload: object) => {
    if (ws.current && ws.current.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(payload))
  }, [])

  const stopPlayback = useCallback(() => {
    sources.current.forEach((s) => {
      s.onended = null
      try { s.stop() } catch { /* already stopped */ }
    })
    sources.current.clear()
    marks.current = []
    nextTime.current = 0
  }, [])

  const flushMarks = useCallback(() => {
    marks.current.splice(0).forEach((name) => send({ event: 'mark', mark: { name } }))
    setStatus((s) => (s === 'speaking' ? 'listening' : s))
  }, [send])

  const play = useCallback((payload: string) => {
    const audio = ctx.current
    if (!audio) return
    const bytes = fromBase64(payload)
    const view = new DataView(bytes.buffer)
    const count = Math.floor(bytes.length / 2)
    if (!count) return
    const buffer = audio.createBuffer(1, count, RATE)
    const channel = buffer.getChannelData(0)
    for (let i = 0; i < count; i++) channel[i] = view.getInt16(i * 2, true) / 32768
    const source = audio.createBufferSource()
    source.buffer = buffer
    source.connect(audio.destination)
    const at = Math.max(audio.currentTime + 0.03, nextTime.current)
    source.start(at)
    nextTime.current = at + buffer.duration
    sources.current.add(source)
    source.onended = () => {
      sources.current.delete(source)
      if (sources.current.size === 0) flushMarks()
    }
    setStatus('speaking')
  }, [flushMarks])

  const addLine = useCallback((speaker: Speaker, text: string, kind?: string) => {
    setLines((rows) => {
      const last = rows[rows.length - 1]
      if (speaker === 'agent' && kind === 'sentence' && last && last.speaker === 'agent' && last.kind === 'sentence') {
        return [...rows.slice(0, -1), { ...last, text: `${last.text} ${text}` }]
      }
      return [...rows, { id: ++lineId.current, speaker, text, kind }]
    })
  }, [])

  const teardown = useCallback(() => {
    stopPlayback()
    node.current?.disconnect()
    node.current = null
    stream.current?.getTracks().forEach((t) => t.stop())
    stream.current = null
    if (ctx.current && ctx.current.state !== 'closed') void ctx.current.close()
    ctx.current = null
    setLevel(0)
  }, [stopPlayback])

  const handle = useCallback((m: Record<string, unknown>) => {
    switch (m.event) {
      case 'ready':
        gotReady.current = true
        setInfo(String(m.branch || 'No branch matched'))
        setStatus('listening')
        break
      case 'media':
        play(String((m.media as { payload: string }).payload))
        break
      case 'mark':
        if (sources.current.size === 0) send({ event: 'mark', mark: m.mark })
        else marks.current.push(String((m.mark as { name: string }).name))
        break
      case 'clear':
        stopPlayback()
        setStatus('listening')
        break
      case 'partial':
        setPartial(String(m.text || ''))
        break
      case 'transcript':
        setPartial('')
        addLine('caller', String(m.text || ''))
        break
      case 'state':
        if (m.state === 'thinking') setStatus((s) => (s === 'speaking' ? s : 'thinking'))
        break
      case 'agent_text': {
        const kind = String(m.kind || 'sentence')
        if (kind === 'filler') setFillers((f) => [...f, String(m.text)])
        addLine('agent', String(m.text || ''), kind)
        break
      }
      case 'error':
        setError(String(m.message || 'Something went wrong on the voice server.'))
        break
      case 'tool':
        if (m.name === 'save_caller_name') setCallerName(String((m.result as { name?: string }).name || ''))
        if (m.name === 'decline_details') setCallerName('Anonymous')
        addLine('tool', `${m.name}(${JSON.stringify(m.args)}) → ${JSON.stringify(m.result)}`)
        break
      case 'metrics':
        setMetrics(m as unknown as Metrics)
        break
      case 'ended':
        setInfo(String(m.reason || 'Call ended'))
        break
    }
  }, [play, send, stopPlayback, addLine])

  const hangUp = useCallback(() => {
    send({ event: 'stop' })
    ws.current?.close()
    ws.current = null
    teardown()
    setPartial('')
    setStatus('ended')
  }, [send, teardown])

  const start = async () => {
    if (!branchId) {
      setError('Choose the branch being called.')
      return
    }
    if (number.replace(/\D/g, '').length < 10) {
      setError('Enter the caller phone number, at least 10 digits.')
      return
    }
    setError('')
    gotReady.current = false
    setLines([])
    setMetrics(null)
    setFillers([])
    setPartial('')
    setInfo('')
    setCallerName('')
    setStatus('connecting')
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
        throw new Error('The microphone is only available on https:// or http://localhost. Open the panel from one of those addresses instead of a plain http:// IP address.')
      }
      const media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      stream.current = media
      const audio = new AudioContext()
      ctx.current = audio
      await audio.resume()
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
      await audio.audioWorklet.addModule(url)
      URL.revokeObjectURL(url)
      const capture = new AudioWorkletNode(audio, 'pcm-capture', { processorOptions: { targetRate: RATE } })
      node.current = capture
      const silent = audio.createGain()
      silent.gain.value = 0
      audio.createMediaStreamSource(media).connect(capture)
      capture.connect(silent)
      silent.connect(audio.destination)

      const token = await refresh_access_token()
      const socket = new WebSocket(`${web_call_url}?token=${encodeURIComponent(token)}`)
      ws.current = socket
      capture.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
        setLevel(mutedRef.current ? 0 : Math.min(1, e.data.level * 6))
        if (socket.readyState !== WebSocket.OPEN) return
        const pcm = mutedRef.current ? new ArrayBuffer(e.data.pcm.byteLength) : e.data.pcm
        socket.send(JSON.stringify({ event: 'media', media: { payload: toBase64(pcm) } }))
      }
      socket.onopen = () => {
        socket.send(JSON.stringify({
          event: 'start',
          start: {
            from: number.trim(),
            custom_parameters: { b: branchId },
            media_format: { encoding: 'audio/x-l16', sample_rate: RATE },
          },
        }))
      }
      socket.onmessage = (e) => handle(JSON.parse(e.data as string))
      socket.onerror = () => setError((prev) => prev || 'Could not reach the voice server. Check that the backend is running (daphne / runserver) and that the API address in ServiceConnection.js is reachable.')
      socket.onclose = (e: CloseEvent) => {
        if (ws.current !== socket) return
        ws.current = null
        if (!gotReady.current) {
          const why = e.code === 4401 ? 'The voice server rejected your login. Sign in again and retry.'
            : e.code === 4404 ? 'The voice endpoint was not found on the server (check DIALER_WEB_PATH).'
            : `The connection closed before the call started (code ${e.code}). Check the backend log for the cause.`
          setError((prev) => prev || why)
        }
        teardown()
        setPartial('')
        setStatus('ended')
      }
    } catch (e) {
      teardown()
      ws.current?.close()
      ws.current = null
      setStatus('idle')
      setError(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Microphone access was blocked.' : errMsg(e))
    }
  }

  useEffect(() => () => {
    const socket = ws.current
    ws.current = null
    socket?.close()
    teardown()
  }, [teardown])

  const submitTyped = () => {
    const text = typed.trim()
    if (!text || !live) return
    send({ event: 'text', text })
    setTyped('')
  }

  const lastBranch = options.find((b) => String(b.id) === branchId)

  return (
    <>
      <PageHead title="Test Call" sub="Talk to the concierge from your browser. It runs the same speech, knowledge, LLM and booking pipeline as the phone line." />
      {error && <div className="banner danger" style={{ marginBottom: 16 }}>{error}</div>}
      <div className="test-grid">
        <div className="test-side">
          <Card>
            <CardHead title="Incoming call" sub={live ? `From ${number.trim()} to ${info || lastBranch?.name || ''}` : 'Simulate a customer calling a branch'} right={live ? <Badge tone="ok">Live</Badge> : undefined} />
            <div className="orb-wrap">
              <div className={`orb ${status}`}><Icon name={status === 'ended' ? 'phoneoff' : 'phone'} /></div>
              <div className="orb-state">{STATE_LABEL[status]}</div>
              <div className="meter" aria-hidden="true"><i style={{ width: `${Math.round(level * 100)}%` }} /></div>
              <div className="caption" aria-live="polite">{partial}</div>
            </div>
            {!live && (
              <div className="grid" style={{ marginBottom: 12 }}>
                <Field label="Caller phone number" hint="The call arrives from this number, exactly like a real inbound call.">
                  <input className="input" type="tel" value={number} placeholder="+91 98000 12345" onChange={(e) => setNumber(e.target.value)} />
                </Field>
                <Field label="Branch called">
                  <select className="select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {options.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </Field>
              </div>
            )}
            <div className="row wrap">
              {live ? (
                <>
                  <Btn variant="danger" icon="phoneoff" onClick={hangUp}>End call</Btn>
                  <Switch checked={muted} onChange={setMuted} label="Mute mic" />
                </>
              ) : (
                <Btn variant="primary" icon="phone" onClick={start}>{status === 'ended' ? 'Call again' : 'Place call'}</Btn>
              )}
            </div>
            {live && (
              <div className="row" style={{ marginTop: 12 }}>
                <Icon name="users" />
                <span className="muted">Caller name</span>
                <b>{callerName || 'Not given yet'}</b>
              </div>
            )}
            {live && (
              <div className="typebox" style={{ marginTop: 12 }}>
                <input
                  className="input" value={typed} placeholder="Or type what the caller says"
                  onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submitTyped()}
                />
                <Btn icon="send" onClick={submitTyped} aria-label="Send" />
              </div>
            )}
          </Card>
          <Card>
            <CardHead title="Fillers used" sub="Picked at random, never repeated until every line has been used" />
            {fillers.length ? (
              <ul className="src-list">{fillers.map((f, i) => <li key={i}><span className="muted mono">{i + 1}</span>{f}</li>)}</ul>
            ) : <div className="muted">None yet.</div>}
          </Card>
        </div>
        <div className="test-side">
          <Card>
            <CardHead title="Conversation" sub="Live transcript, including tool calls" />
            <div className="chat test-chat" ref={chat} aria-live="polite">
              {!lines.length && !partial && <div className="muted">The transcript appears here once the call connects.</div>}
              {lines.map((l) => (
                <div key={l.id} className={`msg ${l.speaker}${l.kind === 'filler' ? ' filler' : ''}`}>
                  <div className="who">
                    {l.speaker === 'agent' ? 'Venkat' : l.speaker === 'caller' ? 'Caller' : 'Tool'}
                    {l.kind === 'filler' && <span className="kind">filler</span>}
                  </div>
                  {l.text}
                </div>
              ))}
              {partial && <div className="msg caller" style={{ opacity: 0.6 }}><div className="who">Caller</div>{partial}</div>}
            </div>
          </Card>
          <Card>
            <CardHead title="Last turn" sub="Where the time went" />
            {metrics ? (
              <>
                <div className="chips">
                  <div className="chip"><b>{ms(metrics.stt_ms)}</b><span>Speech to text</span></div>
                  <div className="chip"><b>{ms(metrics.rag_ms)}</b><span>Knowledge</span></div>
                  <div className="chip"><b>{ms(metrics.llm_ttft_ms)}</b><span>LLM first token</span></div>
                  <div className="chip"><b>{ms(metrics.llm_total_ms)}</b><span>LLM total</span></div>
                  <div className="chip"><b>{ms(metrics.tts_ms)}</b><span>Text to speech</span></div>
                  <div className="chip"><b>{ms(metrics.first_audio_ms)}</b><span>First reply audio</span></div>
                </div>
                {metrics.interrupted && <div className="banner warn" style={{ marginTop: 12 }}>The caller interrupted this reply.</div>}
                {(metrics.llm_error || metrics.rag_error || metrics.filler_error) && (
                  <div className="banner danger" style={{ marginTop: 12 }}>
                    {metrics.llm_error && <div>LLM error: {metrics.llm_error}</div>}
                    {metrics.rag_error && <div>Knowledge error: {metrics.rag_error}</div>}
                    {metrics.filler_error && <div>Filler error: {metrics.filler_error}</div>}
                  </div>
                )}
                {!!metrics.sources?.length && (
                  <ul className="src-list">
                    {metrics.sources.map((s, i) => (
                      <li key={i}><Badge>{s.category}</Badge>{s.title}<span className="muted mono">{s.distance === null ? '' : `dist ${s.distance}`}</span></li>
                    ))}
                  </ul>
                )}
              </>
            ) : <div className="muted">Metrics show up after the first reply.</div>}
          </Card>
        </div>
      </div>
    </>
  )
}
