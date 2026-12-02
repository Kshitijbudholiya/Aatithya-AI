import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import axios from 'axios'

// ------------------------------------------------------------------ formatting
export const inr = (n: number, digits = 2) =>
  '₹' + (n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })

export const num = (n: number) => (n ?? 0).toLocaleString('en-IN')

export function dur(sec: number): string {
  if (!sec) return '0s'
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`
}

export function clock(sec: number): string {
  const m = Math.floor(sec / 60)
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
}

export const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return '—'
  const d = parseDate(iso)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}
export const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? `${new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}, ${fmtTime(iso)}` : '—'

export function ago(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

/** Parse "YYYY-MM-DD" as a local date (new Date("YYYY-MM-DD") would be UTC and shift a day in some zones). */
export function parseDate(s: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number)
    return new Date(y, m - 1, d)
  }
  return new Date(s)
}
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const todayIso = () => isoDate(new Date())
export function addDays(iso: string, n: number): string {
  const d = parseDate(iso)
  d.setDate(d.getDate() + n)
  return isoDate(d)
}
export function daysBetween(a: string, b: string): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86400000)
}

export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : s)
export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?'

export const OUTCOME_TONE: Record<string, string> = {
  room_booked: 'teal', table_booked: 'teal', cancelled: 'danger', rescheduled: 'indigo',
  enquiry: '', transferred: 'warn', abandoned: 'rose',
}
export const OUTCOME_LABEL: Record<string, string> = {
  room_booked: 'Room booked', table_booked: 'Table booked', cancelled: 'Cancelled', rescheduled: 'Rescheduled',
  enquiry: 'Enquiry', transferred: 'Transferred', abandoned: 'Abandoned', '': 'Pending',
}

// ------------------------------------------------------------------ hooks
export interface Async<T> {
  data: T | null
  loading: boolean
  error: string
  reload: () => void
  setData: (d: T | null) => void
}

/** Load data when deps change; ignores stale responses. Optional polling interval in ms. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], poll = 0): Async<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const fnRef = useRef(fn)
  fnRef.current = fn
  const key = JSON.stringify(deps)
  const lastKey = useRef('')

  useEffect(() => {
    let live = true
    if (lastKey.current !== key) {
      lastKey.current = key
      setLoading(true) // dependencies changed: show loading; a plain reload/poll refreshes silently
    }
    fnRef.current()
      .then((d) => {
        if (live) {
          setData(d)
          setError('')
        }
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : 'Something went wrong')
      })
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [key, tick])

  useEffect(() => {
    if (!poll) return
    const id = setInterval(() => {
      if (!document.hidden) setTick((t) => t + 1)
    }, poll)
    return () => clearInterval(id)
  }, [poll])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { data, loading, error, reload, setData }
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return v
}

export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

export function errMsg(e: unknown): string {
  if (axios.isAxiosError(e)) {
    const data = e.response?.data
    if (typeof data === 'string' && data && !data.startsWith('<')) return data
    if (data && typeof data === 'object') {
      const first = data.message ?? data.detail ?? data.error ?? Object.values(data)[0]
      const text = Array.isArray(first) ? first[0] : first
      if (typeof text === 'string' && text) return text
    }
    if (!e.response) return 'Cannot reach the server. Check that the backend is running.'
    return e.message || 'Something went wrong'
  }

  return e instanceof Error ? e.message : 'Something went wrong'
}

/** Keeps `data-label` on table cells in sync with their column headers so CSS can show tables as cards on phones. */
export function useTableLabels() {
  useEffect(() => {
    let raf = 0
    const run = () => {
      raf = 0
      document.querySelectorAll('table.t').forEach((t) => {
        const heads = Array.from(t.querySelectorAll('thead th')).map((h) => (h.textContent ?? '').trim())
        if (!heads.length) return
        t.querySelectorAll('tbody tr').forEach((tr) => {
          Array.from(tr.children).forEach((td, i) => {
            const label = heads[i] ?? ''
            if (td.getAttribute('data-label') !== label) td.setAttribute('data-label', label)
          })
        })
      })
    }
    const obs = new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(run) })
    obs.observe(document.body, { childList: true, subtree: true })
    run()
    return () => { obs.disconnect(); if (raf) cancelAnimationFrame(raf) }
  }, [])
}
