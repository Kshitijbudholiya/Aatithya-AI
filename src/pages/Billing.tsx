import { useState } from 'react'
import { billing_url, server_get_request } from '../services/ServiceConnection'
import { BarChart, C, Donut, HBars } from '../charts'
import { Card, CardHead, ErrorBox, Kpi, Legend, Loading, PageHead, Seg, useBranches } from '../ui'
import { addDays, fmtDate, inr, parseDate, todayIso, useAsync } from '../util'

interface Resp {
  range: { start: string; end: string }
  total: number
  by_provider: Record<string, number>
  by_day: { date: string; llm: number; stt: number; tts: number; telephony: number }[]
  by_branch: { branch: string; cost: number; calls: number; minutes: number }[]
  month_to_date: number
  forecast_month: number
  cost_per_call: number
  cost_per_booking: number
}
type Range = '7d' | '30d' | 'custom'
const PROVIDERS = [['llm', 'LLM', C.indigo], ['stt', 'Speech-to-text', C.teal], ['tts', 'Text-to-speech', C.accent], ['telephony', 'Telephony', C.rose]] as const

export default function Billing() {
  const { branch } = useBranches()
  const [range, setRange] = useState<Range>('30d')
  const [from, setFrom] = useState(addDays(todayIso(), -29))
  const [to, setTo] = useState(todayIso())
  const bad = range === 'custom' && (from > to)
  const q = useAsync(() => (bad ? Promise.resolve(null) : (server_get_request(billing_url, { branch, range, ...(range === 'custom' ? { from, to } : {}) }) as Promise<Resp>)), [branch, range, from, to])
  const r = q.data
  return (
    <>
      <PageHead title="Billing & Usage" sub="What the voice agent costs, by provider, branch and day. Figures are estimates from call usage.">
        <Seg<Range> value={range} onChange={setRange} options={[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'custom', label: 'Custom' }]} />
        {range === 'custom' && <div className="row"><input className="input sm" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From" /><span className="muted">to</span><input className="input sm" type="date" value={to} min={from} max={todayIso()} onChange={(e) => setTo(e.target.value)} aria-label="To" /></div>}
      </PageHead>
      {q.error && <ErrorBox message={q.error} retry={q.reload} />}
      {q.loading && !r && <Loading />}
      {r && (
        <div className="col gap-lg">
          <div className="grid g4">
            <Kpi label="Spend in period" value={inr(r.total, 0)} sub={<span>{fmtDate(r.range.start)} – {fmtDate(r.range.end)}</span>} accent="var(--accent)" />
            <Kpi label="This month so far" value={inr(r.month_to_date, 0)} sub={<span>forecast {inr(r.forecast_month, 0)}</span>} />
            <Kpi label="Cost per call" value={inr(r.cost_per_call)} />
            <Kpi label="Cost per AI booking" value={r.cost_per_booking ? inr(r.cost_per_booking) : '—'} />
          </div>
          <div className="grid g-2-1">
            <Card><CardHead title="Daily spend" right={<Legend items={PROVIDERS.map(([, l, c]) => ({ label: l, color: c }))} />} />
              <BarChart data={r.by_day} x="date" stacked xLabel={(v) => parseDate(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} yFormat={(n) => '₹' + Math.round(n)} tipValue={(n) => inr(n)} series={PROVIDERS.map(([key, label, color]) => ({ key, label, color }))} /></Card>
            <Card><CardHead title="By provider" /><Donut size={150} center={inr(r.total, 0)} items={PROVIDERS.map(([k, l, c]) => ({ label: l, value: Math.round(r.by_provider[k] ?? 0), color: c }))} /></Card>
          </div>
          <Card><CardHead title="By branch" sub="Spend and call minutes" />
            <HBars color={C.accent} format={(n) => inr(n, 0)} items={r.by_branch.sort((a, b) => b.cost - a.cost).map((b) => ({ label: b.branch, value: b.cost, sub: `${b.calls} calls · ${Math.round(b.minutes)} min` }))} /></Card>
        </div>
      )}
    </>
  )
}
