// Small helpers shared by the mock server: seeded RNG, local-date maths, ISO formatting.

export function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const choice = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]
  const choices = <T,>(xs: readonly T[], w: readonly number[]): T => {
    const total = w.reduce((s, n) => s + n, 0)
    let r = next() * total
    for (let i = 0; i < xs.length; i++) {
      r -= w[i]
      if (r <= 0) return xs[i]
    }
    return xs[xs.length - 1]
  }
  const gauss = (mu: number, sigma: number) => {
    const u = Math.max(next(), 1e-9), v = next()
    return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  }
  const shuffle = <T,>(xs: T[]) => {
    for (let i = xs.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [xs[i], xs[j]] = [xs[j], xs[i]]
    }
    return xs
  }
  return { next, int, choice, choices, gauss, shuffle }
}

const p2 = (n: number) => String(n).padStart(2, '0')

/** YYYY-MM-DD in the browser's local time. */
export const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
export const parseYmd = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}
export const addDays = (s: string, n: number) => {
  const d = parseYmd(s)
  d.setDate(d.getDate() + n)
  return ymd(d)
}
export const diffDays = (a: string, b: string) => Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 86400000)
export const todayStr = () => ymd(new Date())
export const dateOf = (ms: number) => ymd(new Date(ms))
/** Monday = 0, like Python's weekday(). */
export const weekday = (ms: number) => (new Date(ms).getDay() + 6) % 7
export const atLocal = (date: string, h: number, m = 0, s = 0) => {
  const d = parseYmd(date)
  d.setHours(h, m, s, 0)
  return d.getTime()
}

/** ISO string with the local offset, e.g. 2026-10-12T18:40:00+05:30 (matches what the real API returns). */
export function isoLocal(ms: number): string {
  const d = new Date(ms)
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const a = Math.abs(off)
  return `${ymd(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}${sign}${p2(Math.floor(a / 60))}:${p2(a % 60)}`
}

export const r1 = (n: number) => Math.round(n * 10) / 10
export const r2 = (n: number) => Math.round(n * 100) / 100
export const r4 = (n: number) => Math.round(n * 10000) / 10000
export const pct = (a: number, b: number) => (b ? r1((100 * a) / b) : 0)
export const hhmmss = (t: string) => (t.length === 5 ? t + ':00' : t)
export const timeMins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
export const has = (hay: string, needle: string) => hay.toLowerCase().includes(needle.toLowerCase())
