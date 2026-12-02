import { useState } from 'react'
import { dashboard_url, server_get_request } from '../services/ServiceConnection'
import type { Report } from '../types'
import { BarChart, C, Donut, HBars, Heatmap, LineChart, Ring } from '../charts'
import { Btn, Card, CardHead, ErrorBox, Kpi, Legend, Loading, PageHead, Seg, useAuth, useBranches, useUi } from '../ui'
import { addDays, daysBetween, dur, errMsg, fmtDate, inr, num, parseDate, todayIso, useAsync } from '../util'

type Range = 'today' | '7d' | '30d' | 'custom'
const OUTCOME_COLORS: Record<string, string> = {
  table_booked: C.teal, room_booked: C.indigo, cancelled: C.danger, rescheduled: C.accent, enquiry: C.slate,
  transferred: C.warn, abandoned: C.rose,
}
const shortDate = (v: string) => parseDate(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

export default function Dashboard() {
  const { can } = useAuth()
  const { branch } = useBranches()
  const { toast } = useUi()
  const [range, setRange] = useState<Range>('7d')
  const [from, setFrom] = useState(addDays(todayIso(), -13))
  const [to, setTo] = useState(todayIso())
  const [exporting, setExporting] = useState(false)

  const customInvalid = range === 'custom' && (!from || !to || from > to || daysBetween(from, to) >= 366)
  const params = { range, branch, ...(range === 'custom' ? { from, to } : {}) }
  const q = useAsync(
    () => (customInvalid ? Promise.resolve(null) : server_get_request(dashboard_url, params) as Promise<Report>),
    [range, branch, range === 'custom' ? from : '', range === 'custom' ? to : ''], 60000,
  )
  const r = q.data

  async function exportXlsx() {
    setExporting(true)
    try {
      const start = r?.range.start ?? todayIso()
      const end = r?.range.end ?? todayIso()
      const blob = (await server_get_request(`${dashboard_url}/export`, params, { responseType: 'blob' })) as Blob
      const href = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = href
      a.download = `aatithya-report-${start}-to-${end}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 2000)
      toast('Excel report downloaded')
    } catch (e) {
      toast(errMsg(e), true)
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHead title="Dashboard" sub={r ? `${fmtDate(r.range.start)} – ${fmtDate(r.range.end)} · ${r.range.days} day${r.range.days > 1 ? 's' : ''}` : 'Calls, bookings, costs and occupancy'}>
        <Seg<Range> value={range} onChange={setRange} options={[
          { value: 'today', label: 'Today' }, { value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'custom', label: 'Custom' },
        ]} />
        {range === 'custom' && (
          <div className="row">
            <input className="input sm" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
            <span className="muted">to</span>
            <input className="input sm" type="date" value={to} min={from} max={todayIso()} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          </div>
        )}
        {can('dashboard', 'export') && <Btn icon="download" onClick={exportXlsx} busy={exporting} disabled={!r || customInvalid}>Export to Excel</Btn>}
        <Btn variant="ghost" icon="refresh" onClick={q.reload} aria-label="Refresh" />
      </PageHead>

      {customInvalid && <div className="banner warn" style={{ marginBottom: 16 }}>Choose a start date on or before the end date, within 366 days.</div>}
      {q.error && <ErrorBox message={q.error} retry={q.reload} />}
      {q.loading && !r && <Loading />}
      {r && <Body r={r} />}
    </>
  )
}

function Body({ r }: { r: Report }) {
  const k = r.kpis, p = r.previous
  const single = r.range.days === 1
  const outcomes = r.outcomes.map((o) => ({ label: o.label, value: o.count, color: OUTCOME_COLORS[o.key] ?? C.slate }))
  const occ = r.occupancy
  const answeredPct = k.total_calls ? Math.round((k.answered / k.total_calls) * 100) : 0
  const costSeries = [
    { key: 'llm', label: 'LLM', color: C.indigo }, { key: 'stt', label: 'Speech-to-text', color: C.teal },
    { key: 'tts', label: 'Text-to-speech', color: C.accent }, { key: 'telephony', label: 'Telephony', color: C.rose },
  ]
  return (
    <div className="col gap-lg">
      <div className="grid g4">
        <Kpi label="Total calls" value={num(k.total_calls)} delta={{ cur: k.total_calls, prev: p.total_calls }} accent="var(--teal)"
          sub={<span>{k.answered} answered · {k.missed} missed{k.failed ? ` · ${k.failed} failed` : ''}</span>} />
        <Kpi label="Call cost" value={inr(k.total_cost, 0)} delta={{ cur: k.total_cost, prev: p.total_cost }} goodWhen="down" accent="var(--accent)"
          sub={<span>{inr(k.cost_per_call)} per call</span>} />
        <Kpi label="Room reservations" value={num(k.room_reservations)} delta={{ cur: k.room_reservations, prev: p.room_reservations }} accent="var(--indigo)"
          sub={<span>made in this period</span>} />
        <Kpi label="Table reservations" value={num(k.table_reservations)} delta={{ cur: k.table_reservations, prev: p.table_reservations }} accent="var(--rose)"
          sub={<span>made in this period</span>} />
      </div>
      <div className="grid g4">
        <Kpi label="Cancellations" value={num(k.cancellations)} delta={{ cur: k.cancellations, prev: p.cancellations }} goodWhen="down"
          sub={<span>{k.reschedules} rescheduled</span>} />
        <Kpi label="Handled by AI alone" value={`${k.automation_rate}%`} sub={<span>{k.escalation_rate}% handed to a human</span>} />
        <Kpi label="Cost per AI booking" value={k.cost_per_booking ? inr(k.cost_per_booking) : '—'} sub={<span>{k.ai_bookings} bookings by phone</span>} />
        <Kpi label="Avg call · latency" value={dur(k.avg_duration_sec)} sub={<span>{k.avg_latency_ms} ms response · mood {k.avg_sentiment > 0 ? '+' : ''}{k.avg_sentiment}</span>} />
      </div>

      <div className="grid g-2-1">
        <Card>
          <CardHead title="Calls over time" sub={`${answeredPct}% of calls answered`}
            right={<Legend items={[{ label: 'Total', color: C.teal }, { label: 'Answered', color: C.indigo }, { label: 'Missed', color: C.danger }]} />} />
          {single ? <HBars items={[{ label: 'Total', value: k.total_calls }, { label: 'Answered', value: k.answered, color: C.indigo }, { label: 'Missed', value: k.missed, color: C.danger }]} />
            : <LineChart data={r.calls_by_day} x="date" xLabel={shortDate} area series={[
              { key: 'total', label: 'Total', color: C.teal }, { key: 'answered', label: 'Answered', color: C.indigo }, { key: 'missed', label: 'Missed', color: C.danger },
            ]} />}
        </Card>
        <Card>
          <CardHead title="What callers wanted" sub="Outcome of answered calls" />
          {outcomes.length ? <Donut items={outcomes} center={outcomes.reduce((a, o) => a + o.value, 0)} /> : <p className="muted">No answered calls in this period.</p>}
        </Card>
      </div>

      <div className="grid g2">
        <Card>
          <CardHead title="Cost by day" sub={`${inr(k.total_cost, 0)} total`} right={<Legend items={costSeries.map(({ label, color }) => ({ label, color }))} />} />
          <BarChart data={r.cost_by_day} x="date" xLabel={shortDate} stacked series={costSeries} yFormat={(n) => '₹' + Math.round(n)} tipValue={(n) => inr(n)} />
        </Card>
        <Card>
          <CardHead title="When calls come in" sub="Busiest hours by weekday" />
          <Heatmap matrix={r.heatmap} />
        </Card>
      </div>

      <div className="grid g3">
        <Card>
          <CardHead title="Rooms" sub={`Occupancy on ${fmtDate(occ.reference_date)}`} />
          <div className="row" style={{ gap: 18 }}>
            <Ring value={occ.rooms.occupied} total={occ.rooms.total} label="occupied" color={C.indigo} />
            <div className="col" style={{ gap: 4 }}>
              <div><b className="num" style={{ fontSize: 22 }}>{occ.rooms.occupied}</b> <span className="muted">occupied</span></div>
              <div><b className="num" style={{ fontSize: 22 }}>{occ.rooms.vacant}</b> <span className="muted">vacant</span></div>
              <div className="faint">of {occ.rooms.total} rooms</div>
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            <HBars color={C.indigo} items={occ.rooms.by_type.map((t) => ({ label: t.name, value: t.occupied, sub: `of ${t.total}` }))} />
          </div>
        </Card>
        <Card>
          <CardHead title="Tables" sub={`Bookings on ${fmtDate(occ.reference_date)}`} />
          <div className="row" style={{ gap: 18 }}>
            <Ring value={occ.tables.booked} total={occ.tables.total} label="booked" color={C.teal} />
            <div className="col" style={{ gap: 4 }}>
              <div><b className="num" style={{ fontSize: 22 }}>{occ.tables.booked}</b> <span className="muted">booked</span></div>
              <div><b className="num" style={{ fontSize: 22 }}>{occ.tables.empty}</b> <span className="muted">empty</span></div>
              <div className="faint">{occ.tables.seats_booked} of {occ.tables.seats_total} seats</div>
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <div className="label" style={{ marginBottom: 4 }}>Reservations starting each hour</div>
            <BarChart height={120} data={occ.tables.by_slot} x="time" xLabel={(v) => v.slice(0, 2)} series={[{ key: 'booked', label: 'Bookings', color: C.teal }]} />
          </div>
        </Card>
        <Card>
          <CardHead title="Top intents" sub="What guests ask the agent for" />
          {r.intents.length ? <HBars items={r.intents.map((i) => ({ label: i.intent.replace(/_/g, ' '), value: i.count }))} color={C.accent} /> : <p className="muted">No data yet.</p>}
        </Card>
      </div>

      {!single && (
        <Card>
          <CardHead title="Room occupancy trend" sub="Share of rooms occupied each night" />
          <LineChart data={occ.rooms.trend} x="date" xLabel={shortDate} area height={200} yFormat={(n) => `${Math.round(n)}%`}
            series={[{ key: 'pct', label: 'Occupancy', color: C.indigo }]} tipValue={(n) => `${n}%`} />
        </Card>
      )}

      <Card pad={false}>
        <div style={{ padding: '14px 18px 0' }}><CardHead title="By branch" sub="Calls, bookings and cost per property" /></div>
        <div className="table-wrap">
          <table className="t">
            <thead><tr><th>Branch</th><th className="r">Calls</th><th className="r">Call cost</th><th className="r">Room bookings</th><th className="r">Table bookings</th><th className="r">Cancellations</th></tr></thead>
            <tbody>
              {r.branches.map((b) => (
                <tr key={b.branch}>
                  <td><b>{b.branch}</b></td><td className="r num">{num(b.calls)}</td><td className="r num">{inr(b.cost)}</td>
                  <td className="r num">{b.rooms}</td><td className="r num">{b.tables}</td><td className="r num">{b.cancellations}</td>
                </tr>
              ))}
              {!r.branches.length && <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 24 }}>No activity in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
