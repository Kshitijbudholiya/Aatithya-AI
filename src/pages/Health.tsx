import { useState } from 'react'
import { health_url, server_get_request, server_post_request } from '../services/ServiceConnection'
import type { ServiceHealth } from '../types'
import { C, Sparkline } from '../charts'
import { Badge, Btn, Card, ErrorBox, Field, Loading, Modal, PageHead, StatusBadge, useAuth, useUi } from '../ui'
import { ago, errMsg, fmtDateTime, num, useAsync } from '../util'

interface HealthResp {
  overall: 'up' | 'degraded' | 'down'
  services: ServiceHealth[]
  alerts: { level: string; text: string; service: string }[]
  incidents: { service: string; type: string; start: string; end: string; checks: number; minutes: number }[]
  checked_at: string
}
const KIND_ICON: Record<string, string> = { llm: '🧠', stt: '👂', tts: '🗣️', dialer: '☎️', database: '🗄️', storage: '📦', jobs: '⚙️' }

export default function Health() {
  const { can } = useAuth()
  const { toast } = useUi()
  const q = useAsync(() => server_get_request(health_url) as Promise<HealthResp>, [], 30000)
  const [probing, setProbing] = useState(false)
  const [edit, setEdit] = useState<ServiceHealth | null>(null)
  const r = q.data

  async function probe() {
    setProbing(true)
    try { q.setData((await server_post_request(`${health_url}/probe`)) as HealthResp); toast('Checked all services') } catch (e) { toast(errMsg(e), true) } finally { setProbing(false) }
  }
  const banner = r?.overall === 'up' ? { cls: 'ok', text: 'All systems are working normally.' } : r?.overall === 'down' ? { cls: 'danger', text: 'A service is down. Calls may be failing.' } : { cls: 'warn', text: 'Some services need attention.' }

  return (
    <>
      <PageHead title="Health" sub="Live status, speed and remaining credits for every service the agent depends on">
        {r && <span className="muted">Updated {ago(r.checked_at)} · refreshes every 30 s</span>}
        {can('health', 'edit') && <Btn icon="refresh" busy={probing} onClick={probe}>Run checks now</Btn>}
      </PageHead>
      {q.error && <ErrorBox message={q.error} retry={q.reload} />}
      {q.loading && !r && <Loading />}
      {r && (
        <div className="col gap-lg">
          <div className={`banner ${banner.cls}`}><span className={`dot ${r.overall}`} /><b>{banner.text}</b></div>
          {r.alerts.length > 0 && (
            <Card>
              <div className="card-title" style={{ marginBottom: 8 }}>Needs attention ({r.alerts.length})</div>
              <div className="col" style={{ gap: 6 }}>
                {r.alerts.map((a, i) => <div key={i} className="row"><Badge tone={a.level === 'critical' ? 'danger' : 'warn'}>{a.level === 'critical' ? 'Critical' : 'Warning'}</Badge><span>{a.text}</span></div>)}
              </div>
            </Card>
          )}
          <div className="grid g3">
            {r.services.map((s) => <ServiceCard key={s.key} s={s} canEdit={can('health', 'edit')} onEdit={() => setEdit(s)} />)}
          </div>
          <Card pad={false}>
            <div style={{ padding: '14px 18px 0' }}><div className="card-title">Incidents · last 7 days</div><div className="card-sub">Periods when a service failed or was slower than its limit</div></div>
            <div className="table-wrap"><table className="t"><thead><tr><th>Service</th><th>What happened</th><th>Started</th><th className="r">Duration</th></tr></thead><tbody>
              {r.incidents.map((i, k) => <tr key={k}><td><b>{i.service}</b></td><td><Badge tone={i.type === 'down' ? 'danger' : 'warn'}>{i.type === 'down' ? 'Failed checks' : 'Slow responses'}</Badge></td><td>{fmtDateTime(i.start)}</td><td className="r num">~{i.minutes} min · {i.checks} checks</td></tr>)}
              {!r.incidents.length && <tr><td colSpan={4} className="muted" style={{ textAlign: 'center', padding: 24 }}>No incidents. 🎉</td></tr>}
            </tbody></table></div>
          </Card>
        </div>
      )}
      {edit && <EditService s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload() }} />}
    </>
  )
}

function ServiceCard({ s, canEdit, onEdit }: { s: ServiceHealth; canEdit: boolean; onEdit: () => void }) {
  const pct = s.credits_pct
  const tone = pct === null ? '' : pct < s.low_credit_threshold / 2 ? 'danger' : pct < s.low_credit_threshold ? 'warn' : ''
  const slow = s.latency_ms > s.latency_threshold_ms
  const vals = s.history.map((h) => h.latency_ms)
  return (
    <Card className="col">
      <div className="row">
        <span style={{ fontSize: 22 }} aria-hidden="true">{KIND_ICON[s.kind] ?? '•'}</span>
        <div className="grow"><b>{s.name}</b><div className="muted" style={{ fontSize: 12.5 }}>{s.provider}</div></div>
        <StatusBadge status={s.status} />
      </div>
      <div className="row" style={{ gap: 20 }}>
        <div><div className="kpi-label">Latency now</div><div className="num" style={{ fontFamily: 'var(--display)', fontSize: 26, color: slow ? 'var(--danger)' : undefined }}>{s.latency_ms}<span className="muted" style={{ fontSize: 13 }}> ms</span></div></div>
        <div className="grow" style={{ minWidth: 0 }}><Sparkline values={vals} width={150} height={40} color={slow ? C.danger : C.teal} bad={s.history.map((h) => !h.ok)} /><div className="faint" style={{ fontSize: 11 }}>last 24 h</div></div>
      </div>
      <dl className="kv" style={{ gridTemplateColumns: 'auto 1fr', fontSize: 13 }}>
        <dt>Typical (p50 / p95)</dt><dd className="num">{s.p50_ms} / {s.p95_ms} ms</dd>
        <dt>Errors (recent)</dt><dd className="num">{s.error_rate}%</dd>
        <dt>Uptime (24 h)</dt><dd className="num">{s.uptime_pct === null ? '—' : `${s.uptime_pct}%`}</dd>
      </dl>
      {s.credits_total !== null && s.credits_remaining !== null ? (
        <div>
          <div className="row" style={{ marginBottom: 4 }}><span className="muted">Credits left</span><b className="num right">{num(s.credits_remaining)} <span className="muted" style={{ fontWeight: 400 }}>of {num(s.credits_total)} {s.credits_unit}</span></b></div>
          <div className={`progress ${tone}`}><i style={{ width: `${Math.max(2, pct ?? 0)}%` }} /></div>
        </div>
      ) : <div className="muted" style={{ fontSize: 12.5 }}>No credit balance tracked.</div>}
      <div className="hint">{s.detail} · checked {ago(s.last_checked)}</div>
      {canEdit && <Btn size="sm" icon="edit" onClick={onEdit}>Credits & limits</Btn>}
    </Card>
  )
}

function EditService({ s, onClose, onSaved }: { s: ServiceHealth; onClose: () => void; onSaved: () => void }) {
  const { toast } = useUi()
  const [f, setF] = useState({ provider: s.provider, credits_remaining: s.credits_remaining ?? '', credits_total: s.credits_total ?? '', credits_unit: s.credits_unit, low_credit_threshold: s.low_credit_threshold, latency_threshold_ms: s.latency_threshold_ms })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try { await server_post_request(`${health_url}/${s.key}/update`, f); toast('Saved'); onSaved() } catch (e) { toast(errMsg(e), true); setBusy(false) }
  }
  return (
    <Modal title={`${s.name} · credits & alert limits`} onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} onClick={save}>Save</Btn></>}>
      <div className="form-grid">
        <Field label="Provider"><input className="input" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })} /></Field>
        <Field label="Credit unit"><input className="input" value={f.credits_unit} onChange={(e) => setF({ ...f, credits_unit: e.target.value })} placeholder="USD credits, characters, INR…" /></Field>
        <Field label="Credits remaining" hint="Providers without a balance API are tracked by entering the figure from their dashboard"><input className="input" type="number" value={f.credits_remaining} onChange={(e) => setF({ ...f, credits_remaining: e.target.value })} /></Field>
        <Field label="Last top-up / total"><input className="input" type="number" value={f.credits_total} onChange={(e) => setF({ ...f, credits_total: e.target.value })} /></Field>
        <Field label="Warn when credits fall below (%)"><input className="input" type="number" min={1} max={90} value={f.low_credit_threshold} onChange={(e) => setF({ ...f, low_credit_threshold: Number(e.target.value) })} /></Field>
        <Field label="Warn when latency exceeds (ms)"><input className="input" type="number" min={50} value={f.latency_threshold_ms} onChange={(e) => setF({ ...f, latency_threshold_ms: Number(e.target.value) })} /></Field>
      </div>
    </Modal>
  )
}
