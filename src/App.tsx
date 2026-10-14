import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import type { ComponentType } from 'react'
import { api, getToken, setToken, setUnauthorizedHandler } from './api'
import type { Branch, List, Page, User } from './api'
import { useRoute } from './router'
import { applyTheme, getThemePref } from './theme'
import { AuthCtx, BranchCtx, Icon, Loading, UiProvider, Btn } from './ui'
import { initials, useAsync, useTableLabels } from './util'
import Login from './pages/Login'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Agent = lazy(() => import('./pages/Agent'))
const Calls = lazy(() => import('./pages/Calls'))
const Live = lazy(() => import('./pages/Live'))
const Branches = lazy(() => import('./pages/Branches'))
const Knowledge = lazy(() => import('./pages/Knowledge'))
const RoomReservations = lazy(() => import('./pages/RoomReservations'))
const TableReservations = lazy(() => import('./pages/TableReservations'))
const Health = lazy(() => import('./pages/Health'))
const Users = lazy(() => import('./pages/Users'))
const Settings = lazy(() => import('./pages/Settings'))
const Audit = lazy(() => import('./pages/Audit'))
const Billing = lazy(() => import('./pages/Billing'))

interface RouteDef { path: string; page: Page; label: string; icon: string; group: string; el: ComponentType<{ param?: string }> }
const ROUTES: RouteDef[] = [
  { path: '/', page: 'dashboard', label: 'Dashboard', icon: 'dashboard', group: 'Operations', el: Dashboard },
  { path: '/live', page: 'live', label: 'Live Calls', icon: 'phone', group: 'Operations', el: Live },
  { path: '/calls', page: 'calls', label: 'Call Recordings', icon: 'recordings', group: 'Operations', el: Calls },
  { path: '/room-reservations', page: 'room_res', label: 'Room Reservations', icon: 'bed', group: 'Operations', el: RoomReservations },
  { path: '/table-reservations', page: 'table_res', label: 'Table Reservations', icon: 'utensils', group: 'Operations', el: TableReservations },
  { path: '/agent', page: 'agent', label: 'Agent', icon: 'bot', group: 'Configure', el: Agent },
  { path: '/knowledge-base', page: 'kb', label: 'Knowledge Base', icon: 'book', group: 'Configure', el: Knowledge },
  { path: '/branches', page: 'branches', label: 'Branches', icon: 'building', group: 'Configure', el: Branches },
  { path: '/billing', page: 'billing', label: 'Billing & Usage', icon: 'receipt', group: 'Admin', el: Billing },
  { path: '/health', page: 'health', label: 'Health', icon: 'activity', group: 'Admin', el: Health },
  { path: '/audit', page: 'audit', label: 'Audit Log', icon: 'audit', group: 'Admin', el: Audit },
  { path: '/users', page: 'users', label: 'Users & Roles', icon: 'users', group: 'Admin', el: Users },
  { path: '/settings', page: 'settings', label: 'Settings', icon: 'settings', group: 'Admin', el: Settings },
]

function matchRoute(path: string): { route: RouteDef | null; param?: string } {
  const exact = ROUTES.find((r) => r.path === path)
  if (exact) return { route: exact }
  const m = path.match(/^(\/[^/]+)\/([^/]+)$/)
  if (m) {
    const parent = ROUTES.find((r) => r.path === m[1])
    if (parent) return { route: parent, param: m[2] }
  }
  return { route: null }
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [booting, setBooting] = useState(!!getToken())

  const logout = useCallback(() => {
    setToken('')
    setUser(null)
    window.location.hash = '/'
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null))
    if (!getToken()) return
    api.get<User>('/auth/me').then(setUser).catch(() => setToken('')).finally(() => setBooting(false))
  }, [])

  if (booting) return <Loading />
  return (
    <UiProvider>
      {user ? <Shell user={user} setUser={setUser} logout={logout} /> : <Login onLogin={setUser} />}
    </UiProvider>
  )
}

function Shell({ user, setUser, logout }: { user: User; setUser: (u: User) => void; logout: () => void }) {
  const path = useRoute()
  useTableLabels()
  const [navOpen, setNavOpen] = useState(false)
  const [branch, setBranchState] = useState<string>(() => {
    try { return localStorage.getItem('aatithya.branch') || 'all' } catch { return 'all' }
  })
  const branchesQ = useAsync(() => api.get<List<Branch>>('/branches'), [])
  const liveQ = useAsync(
    () => (user.permissions.live?.includes('view') ? api.get<{ active: number }>('/live-calls') : Promise.resolve({ active: 0 })),
    [user.id], 20000,
  )

  const can = useCallback((page: Page, action = 'view') => !!user.permissions[page]?.includes(action), [user])
  const auth = useMemo(() => ({
    user, can, logout,
    refreshUser: () => { api.get<User>('/auth/me').then(setUser).catch(() => {}) },
  }), [user, can, logout, setUser])

  const branches = branchesQ.data?.results ?? []
  const effective = branch !== 'all' && !branches.some((b) => String(b.id) === branch) && branches.length ? 'all' : branch
  const bctx = useMemo(() => ({
    branches, branch: effective,
    setBranch: (b: string) => {
      setBranchState(b)
      try { localStorage.setItem('aatithya.branch', b) } catch { /* ignore */ }
    },
    reload: branchesQ.reload,
    name: (id: number | null | undefined) => branches.find((b) => b.id === id)?.name ?? '—',
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [branches, effective, branchesQ.reload])

  const { route, param } = matchRoute(path)
  const visible = ROUTES.filter((r) => can(r.page))
  const groups = [...new Set(visible.map((r) => r.group))]
  const allowed = route && can(route.page)
  const [theme, setTheme] = useState(getThemePref())
  const dark = document.documentElement.dataset.theme === 'dark'

  useEffect(() => { setNavOpen(false) }, [path])
  useEffect(() => {
    if (!navOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navOpen])
  useEffect(() => {
    document.title = (route ? route.label + ' · ' : '') + 'Aatithya AI'
  }, [route])

  const toggleTheme = () => {
    const next = dark ? 'light' : 'dark'
    applyTheme(next)
    setTheme(next)
  }
  void theme

  return (
    <AuthCtx.Provider value={auth}>
      <BranchCtx.Provider value={bctx}>
        <div className="shell">
          {navOpen && <div className="nav-backdrop" onClick={() => setNavOpen(false)} aria-hidden="true" />}
          <nav className={'sidebar' + (navOpen ? ' open' : '')} aria-label="Main">
            <div className="brand">
              <div className="brand-mark">आ</div>
              <div><div className="brand-name">Aatithya AI</div><div className="brand-sub">Voice concierge</div></div>
              <button type="button" className="nav-close" onClick={() => setNavOpen(false)} aria-label="Close menu"><Icon name="x" size={18} /></button>
            </div>
            {groups.map((g) => (
              <div key={g}>
                <div className="nav-group">{g}</div>
                {visible.filter((r) => r.group === g).map((r) => (
                  <a key={r.path} href={`#${r.path}`} onClick={() => setNavOpen(false)} className={'nav-link' + (route?.path === r.path ? ' active' : '')}>
                    <Icon name={r.icon} /> {r.label}
                    {r.page === 'live' && (liveQ.data?.active ?? 0) > 0 && <span className="live-dot" title={`${liveQ.data?.active} live`} />}
                  </a>
                ))}
              </div>
            ))}
          </nav>
          <div className="main">
            <header className="topbar">
              <Btn className="menu-btn" variant="ghost" icon="menu" onClick={() => setNavOpen((o) => !o)} aria-label="Menu" />
              {branches.length > 1 || user.all_branches ? (
                <div className="row" style={{ gap: 8 }}>
                  <Icon name="building" size={16} />
                  <select className="select sm" value={effective} onChange={(e) => bctx.setBranch(e.target.value)} aria-label="Branch filter">
                    <option value="all">{user.all_branches ? 'All branches' : 'All my branches'}</option>
                    {branches.filter((b) => b.status !== 'archived').map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
              ) : <span className="muted">{branches[0]?.name}</span>}
              <span className="grow" />
              <Btn variant="ghost" icon={dark ? 'sun' : 'moon'} onClick={toggleTheme} aria-label="Toggle dark mode" />
              <a href="#/settings" className="row" style={{ color: 'inherit', textDecoration: 'none' }}>
                <span className="avatar">{initials(user.name)}</span>
                <span style={{ lineHeight: 1.2 }} className="hide-sm">
                  <b>{user.name}</b><br /><span className="muted" style={{ fontSize: 12 }}>{user.role_label}</span>
                </span>
              </a>
              <Btn variant="ghost" icon="logout" onClick={logout} aria-label="Sign out" title="Sign out" />
            </header>
            <main className="content">
              <div className="banner info" style={{ marginBottom: 16, fontSize: 13 }}>Demo mode — sample data generated in your browser; changes reset when you reload. No backend is connected.</div>
              {branchesQ.error && <div className="banner danger" style={{ marginBottom: 16 }}>{branchesQ.error}</div>}
              <Suspense fallback={<Loading />}>
                {route && allowed ? <route.el key={route.path + effective} param={param} /> : (
                  <div className="card card-pad" style={{ textAlign: 'center', padding: 48 }}>
                    <h2 style={{ fontFamily: 'var(--display)', fontSize: 24 }}>{route ? 'No access' : 'Page not found'}</h2>
                    <p className="muted">{route ? 'Your role does not include this page.' : 'That page does not exist.'}</p>
                    <a href="#/">Back to the dashboard</a>
                  </div>
                )}
              </Suspense>
            </main>
          </div>
        </div>
      </BranchCtx.Provider>
    </AuthCtx.Provider>
  )
}
