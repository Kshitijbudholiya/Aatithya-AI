import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { Branch, Page, User } from './types'
import { cap } from './util'

// ------------------------------------------------------------------ icons
const ICONS: Record<string, string> = {
  dashboard: 'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
  bot: 'M12 2v3 M5 8h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z M9 13v1.5 M15 13v1.5 M9 21v-2 M15 21v-2',
  recordings: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M10 8l6 4-6 4z',
  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.8.7a2 2 0 0 1 1.7 2z',
  phoneoff: 'M10.7 13.3a16 16 0 0 0 3.4 2.6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.9.6 2.8.7a2 2 0 0 1 1.7 2v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 M1 1l22 22 M5.3 5.3A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7',
  building: 'M3 21h18 M5 21V7l7-4 7 4v14 M9 9h1 M14 9h1 M9 13h1 M14 13h1 M10 21v-4h4v4',
  book: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z',
  bed: 'M2 4v16 M2 8h18a2 2 0 0 1 2 2v10 M2 17h20 M6 8v9',
  utensils: 'M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2 M7 2v20 M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3z M21 15v7',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M23 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  receipt: 'M4 2v20l3-2 3 2 3-2 3 2 3-2 1 1V2l-1 1-3-1-3 2-3-2-3 2z M8 8h8 M8 12h8',
  audit: 'M9 2h6a1 1 0 0 1 1 1v2H8V3a1 1 0 0 1 1-1z M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2 M9 12h6 M9 16h4',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.35-4.35',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M17 8l-5-5-5 5 M12 3v12',
  plus: 'M12 5v14 M5 12h14',
  x: 'M18 6L6 18 M6 6l12 12',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  trash: 'M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6',
  check: 'M20 6L9 17l-5-5',
  alert: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z M12 9v4 M12 17h.01',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 1v2 M12 21v2 M4.2 4.2l1.4 1.4 M18.4 18.4l1.4 1.4 M1 12h2 M21 12h2 M4.2 19.8l1.4-1.4 M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  menu: 'M3 12h18 M3 6h18 M3 18h18',
  refresh: 'M23 4v6h-6 M1 20v-6h6 M3.5 9a9 9 0 0 1 14.9-3.4L23 10 M1 14l4.6 4.4A9 9 0 0 0 20.5 15',
  play: 'M6 3l14 9-14 9z',
  headphones: 'M3 18v-6a9 9 0 0 1 18 0v6 M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3z M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z',
  flag: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z M4 22v-7',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2',
  cal: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M16 2v4 M8 2v4 M3 10h18',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5 M12 7v5l4 2',
  send: 'M22 2L11 13 M22 2l-7 20-4-9-9-4z',
  pin: 'M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
  copy: 'M9 9h11v11H9z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
}

export function Icon({ name, size }: { name: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    >
      {(ICONS[name] ?? '').split(' M').map((d, i) => (
        <path key={i} d={i === 0 ? d : 'M' + d} />
      ))}
    </svg>
  )
}

// ------------------------------------------------------------------ app contexts
export interface AuthCtxValue {
  user: User
  can: (page: Page, action?: string) => boolean
  logout: () => void
  refreshUser: () => void
}
export const AuthCtx = createContext<AuthCtxValue | null>(null)
export const useAuth = () => {
  const v = useContext(AuthCtx)
  if (!v) throw new Error('AuthCtx missing')
  return v
}

export interface BranchCtxValue {
  branches: Branch[]
  branch: string // 'all' or a branch id
  setBranch: (b: string) => void
  reload: () => void
  name: (id: number | null | undefined) => string
}
export const BranchCtx = createContext<BranchCtxValue | null>(null)
export const useBranches = () => {
  const v = useContext(BranchCtx)
  if (!v) throw new Error('BranchCtx missing')
  return v
}

// ------------------------------------------------------------------ toast + confirm
interface ToastItem { id: number; text: string; error: boolean }
interface ConfirmOpts { title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean }
interface UiCtxValue {
  toast: (text: string, error?: boolean) => void
  confirm: (o: ConfirmOpts) => Promise<boolean>
}
const UiCtx = createContext<UiCtxValue>({ toast: () => {}, confirm: async () => false })
export const useUi = () => useContext(UiCtx)

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [dlg, setDlg] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null)
  const seq = useRef(0)

  const toast = useCallback((text: string, error = false) => {
    const id = ++seq.current
    setToasts((t) => [...t, { id, text, error }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 6500 : 3500)
  }, [])
  const confirm = useCallback(
    (o: ConfirmOpts) => new Promise<boolean>((resolve) => setDlg({ ...o, resolve })),
    [],
  )
  const value = useMemo(() => ({ toast, confirm }), [toast, confirm])
  const close = (v: boolean) => {
    dlg?.resolve(v)
    setDlg(null)
  }
  return (
    <UiCtx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={'toast' + (t.error ? ' error' : '')}>{t.text}</div>
        ))}
      </div>
      {dlg && (
        <Modal
          title={dlg.title}
          onClose={() => close(false)}
          footer={
            <>
              <Btn onClick={() => close(false)}>Cancel</Btn>
              <Btn variant={dlg.danger ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>
                {dlg.confirmLabel ?? 'Confirm'}
              </Btn>
            </>
          }
        >
          {dlg.body}
        </Modal>
      )}
    </UiCtx.Provider>
  )
}

// ------------------------------------------------------------------ primitives
type BtnVariant = 'default' | 'primary' | 'danger' | 'ghost'
interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant
  size?: 'sm' | 'md'
  icon?: string
  busy?: boolean
}
export function Btn({ variant = 'default', size = 'md', icon, busy, children, className = '', ...rest }: BtnProps) {
  const cls = ['btn', variant !== 'default' ? variant : '', size === 'sm' ? 'sm' : '', !children ? 'icon' : '', className]
    .filter(Boolean).join(' ')
  return (
    <button type="button" {...rest} className={cls} disabled={rest.disabled || busy}>
      {busy ? <span className="spinner" style={{ width: 14, height: 14 }} /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  )
}

export function Card({ children, className = '', pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <section className={`card ${pad ? 'card-pad' : ''} ${className}`}>{children}</section>
}

export function CardHead({ title, sub, right }: { title: string; sub?: string; right?: ReactNode }) {
  return (
    <div className="row wrap" style={{ marginBottom: 12 }}>
      <div className="grow">
        <div className="card-title">{title}</div>
        {sub && <div className="card-sub">{sub}</div>}
      </div>
      {right}
    </div>
  )
}

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="grow">
        <h1 className="page-title">{title}</h1>
        {sub && <div className="page-sub">{sub}</div>}
      </div>
      <div className="row wrap">{children}</div>
    </div>
  )
}

export function Badge({ tone = '', children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>
}

const STATUS_TONE: Record<string, string> = {
  confirmed: 'teal', pending: 'warn', checked_in: 'indigo', arrived: 'indigo', checked_out: '', completed: '',
  cancelled: 'danger', no_show: 'danger', active: 'ok', paused: 'warn', archived: '', disabled: 'danger', invited: 'warn',
  up: 'ok', degraded: 'warn', down: 'danger', unknown: '', live: 'ok', missed: 'danger', failed: 'danger', indexing: 'warn',
  ai: 'accent', staff: 'indigo', web: 'teal',
}
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? ''}>{cap(status)}</Badge>
}

export function Field({ label, hint, children, span2 }: { label: string; hint?: string; children: ReactNode; span2?: boolean }) {
  return (
    <div className={'field' + (span2 ? ' span2' : '')}>
      <label>{label}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  )
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <label className="row" style={{ cursor: disabled ? 'not-allowed' : 'pointer' }}>
      <span className="switch">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <i />
      </span>
      {label && <span>{label}</span>}
    </label>
  )
}

export function Seg<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="seg" role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)} role="tab" aria-selected={o.value === value}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: string }[] }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} type="button" className={t.value === value ? 'on' : ''} onClick={() => onChange(t.value)} role="tab" aria-selected={t.value === value}>
          {t.label}
        </button>
      ))}
    </div>
  )
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="loading" role="status"><span className="spinner" /> <span className="sr">{label}</span></div>
}

export function ErrorBox({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="banner danger" role="alert">
      <Icon name="alert" size={18} />
      <div className="grow">{message}</div>
      {retry && <Btn size="sm" onClick={retry}>Retry</Btn>}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><b>{title}</b>{children}</div>
}

export function Pager({ page, size, count, onPage }: { page: number; size: number; count: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(count / size))
  const from = count ? (page - 1) * size + 1 : 0
  const to = Math.min(count, page * size)
  return (
    <div className="pager">
      <span className="num">{from}–{to} of {count.toLocaleString('en-IN')}</span>
      <span className="right row">
        <Btn size="sm" icon="left" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page" />
        <span className="num">Page {page} / {pages}</span>
        <Btn size="sm" icon="right" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page" />
      </span>
    </div>
  )
}

export function Kpi({ label, value, sub, delta, goodWhen = 'up', accent }: {
  label: string; value: ReactNode; sub?: ReactNode; delta?: { cur: number; prev: number } | null; goodWhen?: 'up' | 'down'; accent?: string
}) {
  let d: ReactNode = null
  if (delta) {
    const diff = delta.cur - delta.prev
    const pct = delta.prev ? (diff / delta.prev) * 100 : null
    const dir = diff === 0 ? 'flat' : diff > 0 ? 'up' : 'down'
    const good = diff === 0 ? 'flat' : (diff > 0) === (goodWhen === 'up') ? 'up' : 'down'
    d = (
      <span className={`delta ${good}`} title="Compared with the previous period of the same length">
        {dir === 'up' ? '▲' : dir === 'down' ? '▼' : '–'} {pct === null ? (diff ? 'new' : '0%') : `${Math.abs(pct).toFixed(0)}%`}
      </span>
    )
  }
  return (
    <div className="card kpi" style={accent ? { borderTop: `3px solid ${accent}` } : undefined}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num">{value}</div>
      <div className="kpi-sub">{d}{sub}</div>
    </div>
  )
}

export function Modal({ title, children, footer, onClose, wide }: { title: string; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean }) {
  useEscape(onClose)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3 className="grow">{title}</h3>
          <Btn variant="ghost" icon="x" onClick={onClose} aria-label="Close" />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Drawer({ title, children, onClose, actions }: { title: ReactNode; children: ReactNode; onClose: () => void; actions?: ReactNode }) {
  useEscape(onClose)
  return (
    <>
      <div className="drawer-overlay" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="grow"><h3>{title}</h3></div>
          {actions}
          <Btn variant="ghost" icon="x" onClick={onClose} aria-label="Close" />
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  )
}

function useEscape(fn: () => void) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && ref.current()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])
}

export function BranchSelect({ value, onChange, allowAll = false, disabled, className = 'select' }: {
  value: string | number; onChange: (v: string) => void; allowAll?: boolean; disabled?: boolean; className?: string
}) {
  const { branches } = useBranches()
  return (
    <select className={className} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {allowAll && <option value="all">All branches</option>}
      {!allowAll && !value && <option value="">Select branch…</option>}
      {branches.filter((b) => b.status !== 'archived').map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  )
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="legend">
      {items.map((i) => <span key={i.label}><i style={{ background: i.color }} />{i.label}</span>)}
    </div>
  )
}
