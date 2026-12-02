import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import type { ComponentType } from 'react'
import { Link, matchPath, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { branches_url, live_url, server_get_request, set_session_expired_handler, has_session, get_session_user, clear_session } from './services/ServiceConnection'
import type { Branch, List, Page, User } from './types'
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
const Test = lazy(() => import('./pages/Test'))

interface RouteDef { path: string; page: Page; label: string; icon: string; group: string; el: ComponentType }
const ROUTES: RouteDef[] = [
  { path: '/', page: 'dashboard', label: 'Dashboard', icon: 'dashboard', group: 'Operations', el: Dashboard },
  { path: '/live', page: 'live', label: 'Live Calls', icon: 'phone', group: 'Operations', el: Live },
  { path: '/calls/:id?', page: 'calls', label: 'Call Recordings', icon: 'recordings', group: 'Operations', el: Calls },
  { path: '/room-reservations', page: 'room_res', label: 'Room Reservations', icon: 'bed', group: 'Operations', el: RoomReservations },
  { path: '/table-reservations', page: 'table_res', label: 'Table Reservations', icon: 'utensils', group: 'Operations', el: TableReservations },
  { path: '/agent', page: 'agent', label: 'Agent', icon: 'bot', group: 'Configure', el: Agent },
  { path: '/test', page: 'agent', label: 'Test Call', icon: 'phone', group: 'Configure', el: Test },
  { path: '/knowledge-base', page: 'kb', label: 'Knowledge Base', icon: 'book', group: 'Configure', el: Knowledge },
  { path: '/branches', page: 'branches', label: 'Branches', icon: 'building', group: 'Configure', el: Branches },
  { path: '/billing', page: 'billing', label: 'Billing & Usage', icon: 'receipt', group: 'Admin', el: Billing },
  { path: '/health', page: 'health', label: 'Health', icon: 'activity', group: 'Admin', el: Health },
  { path: '/audit', page: 'audit', label: 'Audit Log', icon: 'audit', group: 'Admin', el: Audit },
  { path: '/users', page: 'users', label: 'Users & Roles', icon: 'users', group: 'Admin', el: Users },
  { path: '/settings', page: 'settings', label: 'Settings', icon: 'settings', group: 'Admin', el: Settings },
]

/** The menu entry a URL belongs to, e.g. "/calls/12" -> Call Recordings. */
const matchRoute = (pathname: string): RouteDef | null => ROUTES.find((r) => matchPath({ path: r.path, end: true }, pathname)) ?? null

/** The link target of a route: "/calls/:id?" -> "/calls". */
const linkTo = (r: RouteDef) => r.path.replace(/\/:id\?$/, '')

function Blocked({ title, children }: { title: string; children: string }) {
  return (
    <div className="card card-pad" style={{ textAlign: 'center', padding: 48 }}>
      <h2 style={{ fontFamily: 'var(--display)', fontSize: 24 }}>{title}</h2>
      <p className="muted">{children}</p>
      <Link to="/">Back to the dashboard</Link>
    </div>
  )
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [booting, setBooting] = useState(has_session())

  const navigate = useNavigate()
  const logout = useCallback(() => {
    clear_session()
    setUser(null)
    navigate('/')
  }, [navigate])

  useEffect(() => {
    set_session_expired_handler(() => {
      setUser(null)
      navigate('/')
    })
  }, [navigate])

  useEffect(() => {
    if (!has_session()) return
    const stored = get_session_user()
    if (stored) setUser(stored)
    else clear_session()
    setBooting(false)
  }, [])

  if (booting) return <Loading />
  return (
    <UiProvider>
      {user ? <Shell user={user} setUser={setUser} logout={logout} /> : <Login onLogin={setUser} />}
    </UiProvider>
  )
}

function Shell({ user, setUser, logout }: { user: User; setUser: (u: User) => void; logout: () => void }) {
  const { pathname } = useLocation()
  useTableLabels()
  const [navOpen, setNavOpen] = useState(false)
  const [branch, setBranchState] = useState<string>(() => {
    try { return localStorage.getItem('aatithya.branch') || 'all' } catch { return 'all' }
  })
  const branchesQ = useAsync(() => server_get_request(branches_url) as Promise<List<Branch>>, [])

  const can = useCallback(
    (page: Page, action = 'view') => {
      const permissions = user.permissions

      if (Array.isArray(permissions)) {
        return permissions.includes(`${page}.${action}`)
      }

      if (permissions && typeof permissions === 'object') {
        const actions = permissions[page]

        if (Array.isArray(actions)) {
          return actions.includes(action)
        }
      }

      return false
    },
    [user.permissions],
  )

  const liveQ = useAsync(
    () => (
      can('live')
        ? server_get_request(live_url) as Promise<{ active: number }>
        : Promise.resolve({ active: 0 })
    ),
    [user.id, can],
    20000,
  )

  const auth = useMemo(() => ({
    user, can, logout,
    refreshUser: () => { const stored = get_session_user(); if (stored) setUser(stored) },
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

  const route = matchRoute(pathname)
  const visible = ROUTES.filter((r) => can(r.page))
  const groups = [...new Set(visible.map((r) => r.group))]
  const [theme, setTheme] = useState(getThemePref())
  const dark = document.documentElement.dataset.theme === 'dark'

  useEffect(() => { setNavOpen(false) }, [pathname])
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
                  <NavLink key={r.path} to={linkTo(r)} end={r.path === '/'} onClick={() => setNavOpen(false)} className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}>
                    <Icon name={r.icon} /> {r.label}
                    {r.page === 'live' && (liveQ.data?.active ?? 0) > 0 && <span className="live-dot" title={`${liveQ.data?.active} live`} />}
                  </NavLink>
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
              <Link to="/settings" className="row" style={{ color: 'inherit', textDecoration: 'none' }}>
                <span className="avatar">{initials(user.name)}</span>
                <span style={{ lineHeight: 1.2 }} className="hide-sm">
                  <b>{user.name}</b><br /><span className="muted" style={{ fontSize: 12 }}>{user.role_label}</span>
                </span>
              </Link>
              <Btn variant="ghost" icon="logout" onClick={logout} aria-label="Sign out" title="Sign out" />
            </header>
            <main className="content">
              {branchesQ.error && <div className="banner danger" style={{ marginBottom: 16 }}>{branchesQ.error}</div>}
              <Suspense fallback={<Loading />}>
                <Routes>
                  {ROUTES.map((r) => (
                    <Route
                      key={r.path}
                      path={r.path}
                      element={can(r.page) ? <r.el key={effective} /> : <Blocked title="No access">Your role does not include this page.</Blocked>}
                    />
                  ))}
                  <Route path="*" element={<Blocked title="Page not found">That page does not exist.</Blocked>} />
                </Routes>
              </Suspense>
            </main>
          </div>
        </div>
      </BranchCtx.Provider>
    </AuthCtx.Provider>
  )
}
