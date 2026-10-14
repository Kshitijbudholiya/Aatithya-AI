import { useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { useWidth } from './util'

// Colors reference CSS variables so charts follow light/dark themes.
export const C = {
  teal: 'var(--teal)', accent: 'var(--accent)', indigo: 'var(--indigo)', rose: 'var(--rose)',
  slate: 'var(--faint)', ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)',
}
export const SERIES = [C.teal, C.accent, C.indigo, C.rose, C.slate]

export interface Series { key: string; label: string; color: string }
type Row = Record<string, string | number>

function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(v)))
  const f = v / exp
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10
  return nice * exp
}
const compact = (n: number) => (n >= 10000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(Math.round(n * 100) / 100))

interface TipState { x: number; y: number; title: string; lines: { color: string; text: string }[] }
function Tip({ t }: { t: TipState | null }) {
  if (!t) return null
  return (
    <div className="tooltip" style={{ left: t.x, top: t.y }}>
      <b>{t.title}</b>
      {t.lines.map((l, i) => (
        <div key={i}><span style={{ color: l.color }}>●</span> {l.text}</div>
      ))}
    </div>
  )
}

const PAD = { l: 40, r: 12, t: 10, b: 26 }

function axisLabels(n: number, width: number): number[] {
  const max = Math.max(2, Math.floor(width / 70))
  const step = Math.max(1, Math.ceil(n / max))
  const out: number[] = []
  for (let i = 0; i < n; i += step) out.push(i)
  return out
}

export function LineChart({ data, x, series, height = 240, xLabel, yFormat = compact, area = false, tipValue }: {
  data: Row[]; x: string; series: Series[]; height?: number; xLabel?: (v: string) => string; yFormat?: (n: number) => string
  area?: boolean; tipValue?: (n: number, s: Series) => string
}) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const max = niceMax(Math.max(0, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0))))
  const iw = Math.max(10, w - PAD.l - PAD.r)
  const ih = height - PAD.t - PAD.b
  const px = (i: number) => PAD.l + (data.length <= 1 ? iw / 2 : (i / (data.length - 1)) * iw)
  const py = (v: number) => PAD.t + ih - (v / max) * ih
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max)
  const lab = xLabel ?? ((v) => v)

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const rel = (e.clientX - r.left - PAD.l) / iw
    setHover(Math.min(data.length - 1, Math.max(0, Math.round(rel * (data.length - 1)))))
  }
  const hv = hover !== null ? data[hover] : null
  return (
    <div className="chart" ref={ref}>
      {w > 0 && (
        <svg width={w} height={height} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img"
             aria-label={`Line chart of ${series.map((s) => s.label).join(', ')}`}>
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD.l} x2={w - PAD.r} y1={py(t)} y2={py(t)} stroke="var(--line)" strokeDasharray={i ? '3 3' : undefined} />
              <text x={PAD.l - 8} y={py(t) + 4} textAnchor="end">{yFormat(t)}</text>
            </g>
          ))}
          {axisLabels(data.length, iw).map((i) => (
            <text key={i} x={px(i)} y={height - 6} textAnchor="middle">{lab(String(data[i][x]))}</text>
          ))}
          {area && series[0] && data.length > 1 && (
            <path d={`M${px(0)},${py(0)} ` + data.map((d, i) => `L${px(i)},${py(Number(d[series[0].key]) || 0)}`).join(' ') + ` L${px(data.length - 1)},${py(0)} Z`}
                  fill={series[0].color} opacity="0.12" />
          )}
          {series.map((s) => (
            <polyline key={s.key} fill="none" stroke={s.color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round"
                      points={data.map((d, i) => `${px(i)},${py(Number(d[s.key]) || 0)}`).join(' ')} />
          ))}
          {data.length <= 2 && series.map((s) => data.map((d, i) => (
            <circle key={s.key + i} cx={px(i)} cy={py(Number(d[s.key]) || 0)} r="3.5" fill={s.color} />
          )))}
          {hover !== null && hv && (
            <g>
              <line x1={px(hover)} x2={px(hover)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--line-strong)" />
              {series.map((s) => <circle key={s.key} cx={px(hover)} cy={py(Number(hv[s.key]) || 0)} r="4" fill="var(--surface)" stroke={s.color} strokeWidth="2" />)}
            </g>
          )}
        </svg>
      )}
      {hover !== null && hv && (
        <Tip t={{
          x: Math.min(Math.max(px(hover), 70), w - 70), y: PAD.t + 30, title: lab(String(hv[x])),
          lines: series.map((s) => ({ color: s.color, text: `${s.label}: ${tipValue ? tipValue(Number(hv[s.key]) || 0, s) : yFormat(Number(hv[s.key]) || 0)}` })),
        }} />
      )}
    </div>
  )
}

export function BarChart({ data, x, series, height = 240, stacked = false, xLabel, yFormat = compact, tipValue }: {
  data: Row[]; x: string; series: Series[]; height?: number; stacked?: boolean; xLabel?: (v: string) => string
  yFormat?: (n: number) => string; tipValue?: (n: number, s: Series) => string
}) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const totals = data.map((d) => series.reduce((a, s) => a + (Number(d[s.key]) || 0), 0))
  const max = niceMax(stacked ? Math.max(0, ...totals) : Math.max(0, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0))))
  const iw = Math.max(10, w - PAD.l - PAD.r)
  const ih = height - PAD.t - PAD.b
  const band = iw / Math.max(1, data.length)
  const bw = Math.max(2, Math.min(44, band * 0.7))
  const gw = stacked ? bw : bw / series.length
  const py = (v: number) => PAD.t + ih - (v / max) * ih
  const lab = xLabel ?? ((v) => v)
  const hv = hover !== null ? data[hover] : null
  return (
    <div className="chart" ref={ref}>
      {w > 0 && (
        <svg width={w} height={height} onMouseLeave={() => setHover(null)} role="img" aria-label={`Bar chart of ${series.map((s) => s.label).join(', ')}`}>
          {[0, 0.25, 0.5, 0.75, 1].map((f, i) => (
            <g key={i}>
              <line x1={PAD.l} x2={w - PAD.r} y1={py(f * max)} y2={py(f * max)} stroke="var(--line)" strokeDasharray={i ? '3 3' : undefined} />
              <text x={PAD.l - 8} y={py(f * max) + 4} textAnchor="end">{yFormat(f * max)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const cx = PAD.l + band * i + band / 2
            let acc = 0
            return (
              <g key={i} onMouseEnter={() => setHover(i)} opacity={hover === null || hover === i ? 1 : 0.55}>
                <rect x={PAD.l + band * i} y={PAD.t} width={band} height={ih} fill="transparent" />
                {series.map((s, si) => {
                  const v = Number(d[s.key]) || 0
                  if (stacked) {
                    const y1 = py(acc + v), y0 = py(acc)
                    acc += v
                    return <rect key={s.key} x={cx - bw / 2} y={y1} width={bw} height={Math.max(0, y0 - y1)} fill={s.color} rx={si === series.length - 1 ? 3 : 0} />
                  }
                  return <rect key={s.key} x={cx - bw / 2 + si * gw} y={py(v)} width={Math.max(1, gw - 1)} height={Math.max(0, py(0) - py(v))} fill={s.color} rx="2.5" />
                })}
              </g>
            )
          })}
          {axisLabels(data.length, iw).map((i) => (
            <text key={i} x={PAD.l + band * i + band / 2} y={height - 6} textAnchor="middle">{lab(String(data[i][x]))}</text>
          ))}
        </svg>
      )}
      {hover !== null && hv && (
        <Tip t={{
          x: Math.min(Math.max(PAD.l + band * hover + band / 2, 70), w - 70), y: PAD.t + 30, title: lab(String(hv[x])),
          lines: [
            ...series.map((s) => ({ color: s.color, text: `${s.label}: ${tipValue ? tipValue(Number(hv[s.key]) || 0, s) : yFormat(Number(hv[s.key]) || 0)}` })),
            ...(stacked && series.length > 1 ? [{ color: 'transparent', text: `Total: ${yFormat(totals[hover])}` }] : []),
          ],
        }} />
      )}
    </div>
  )
}

/** Horizontal ranked bars as plain markup (accessible, easy to read labels). */
export function HBars({ items, color = C.teal, format = (n: number) => String(n) }: {
  items: { label: string; value: number; color?: string; sub?: string }[]; color?: string; format?: (n: number) => string
}) {
  const max = Math.max(1, ...items.map((i) => i.value))
  return (
    <div className="col" style={{ gap: 9 }}>
      {items.map((i) => (
        <div key={i.label}>
          <div className="row" style={{ marginBottom: 3 }}>
            <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.label}</span>
            {i.sub && <span className="faint" style={{ fontSize: 12 }}>{i.sub}</span>}
            <b className="num">{format(i.value)}</b>
          </div>
          <div className="progress"><i style={{ width: `${(i.value / max) * 100}%`, background: i.color ?? color }} /></div>
        </div>
      ))}
    </div>
  )
}

export function Donut({ items, center, size = 170 }: { items: { label: string; value: number; color: string }[]; center?: ReactNode; size?: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const total = items.reduce((a, i) => a + i.value, 0)
  const r = size / 2 - 14
  const circ = 2 * Math.PI * r
  let off = 0
  return (
    <div className="row wrap" style={{ gap: 18 }}>
      <div style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
        <svg width={size} height={size} role="img" aria-label="Donut chart">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth="20" />
          {total > 0 && items.map((it, i) => {
            const len = (it.value / total) * circ
            const el = (
              <circle key={it.label} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={it.color}
                      strokeWidth={hover === i ? 24 : 20} strokeDasharray={`${Math.max(0, len - 1.5)} ${circ}`}
                      strokeDashoffset={-off} transform={`rotate(-90 ${size / 2} ${size / 2})`}
                      onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} style={{ transition: 'stroke-width .12s' }} />
            )
            off += len
            return el
          })}
        </svg>
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center', pointerEvents: 'none' }}>
          <div>
            <div className="num" style={{ fontFamily: 'var(--display)', fontSize: 26, fontWeight: 600 }}>
              {hover !== null ? items[hover].value : center ?? total}
            </div>
            <div className="muted" style={{ fontSize: 11 }}>{hover !== null ? items[hover].label : 'total'}</div>
          </div>
        </div>
      </div>
      <div className="col grow" style={{ gap: 6, minWidth: 'min(210px, 100%)' }}>
        {items.map((it, i) => (
          <div key={it.label} className="row" style={{ fontSize: 13, opacity: hover === null || hover === i ? 1 : 0.5 }}
               onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <span className="dot" style={{ background: it.color }} />
            <span className="grow" style={{ whiteSpace: 'nowrap' }}>{it.label}</span>
            <b className="num">{it.value}</b>
            <span className="faint num" style={{ width: 40, textAlign: 'right' }}>{total ? Math.round((it.value / total) * 100) : 0}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Ring({ value, total, label, color = C.teal, size = 112 }: { value: number; total: number; label: string; color?: string; size?: number }) {
  const r = size / 2 - 9
  const circ = 2 * Math.PI * r
  const frac = total ? Math.min(1, value / total) : 0
  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg width={size} height={size} role="img" aria-label={`${label}: ${value} of ${total}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth="10" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round"
                strokeDasharray={`${frac * circ} ${circ}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center' }}>
        <div>
          <div className="num" style={{ fontFamily: 'var(--display)', fontSize: 22, fontWeight: 600 }}>{Math.round(frac * 100)}%</div>
          <div className="muted" style={{ fontSize: 10.5 }}>{label}</div>
        </div>
      </div>
    </div>
  )
}

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export function Heatmap({ matrix }: { matrix: number[][] }) {
  const max = Math.max(1, ...matrix.flat())
  return (
    <div>
      <div className="heat" role="img" aria-label="Calls by weekday and hour">
        <span />
        {Array.from({ length: 24 }, (_, h) => <span key={h} style={{ textAlign: 'center' }}>{h % 3 === 0 ? h : ''}</span>)}
        {matrix.map((row, d) => (
          <FragmentRow key={d} label={DOW[d]} row={row} max={max} day={DOW[d]} />
        ))}
      </div>
      <div className="row" style={{ marginTop: 10, fontSize: 11.5 }}>
        <span className="muted">Fewer</span>
        {[0.1, 0.3, 0.5, 0.75, 1].map((f) => <span key={f} style={{ width: 22, height: 10, borderRadius: 3, background: `color-mix(in srgb, var(--accent) ${f * 100}%, var(--surface-2))` }} />)}
        <span className="muted">More calls</span>
        <span className="right faint">Hour of day (24h)</span>
      </div>
    </div>
  )
}
function FragmentRow({ label, row, max, day }: { label: string; row: number[]; max: number; day: string }) {
  return (
    <>
      <span className="lab">{label}</span>
      {row.map((v, h) => (
        <span key={h} className="cell" title={`${day} ${String(h).padStart(2, '0')}:00 — ${v} calls`}
              style={v ? { background: `color-mix(in srgb, var(--accent) ${Math.max(12, (v / max) * 100)}%, var(--surface-2))` } : undefined} />
      ))}
    </>
  )
}

export function Sparkline({ values, color = C.teal, width = 140, height = 34, bad }: { values: number[]; color?: string; width?: number; height?: number; bad?: boolean[] }) {
  if (values.length < 2) return <svg width={width} height={height} />
  const max = Math.max(...values), min = Math.min(...values)
  const span = max - min || 1
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (width - 4) + 2, height - 3 - ((v - min) / span) * (height - 8)])
  return (
    <svg width={width} height={height} role="img" aria-label="Latency trend">
      <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
      {bad?.map((b, i) => b && <circle key={i} cx={pts[i][0]} cy={pts[i][1]} r="2.6" fill="var(--danger)" />)}
    </svg>
  )
}
