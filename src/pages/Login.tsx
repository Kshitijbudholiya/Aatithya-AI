import { useState } from 'react'
import type { FormEvent } from 'react'
import { api, setToken } from '../api'
import type { User } from '../api'
import { Btn, Field } from '../ui'
import { errMsg } from '../util'

export default function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const demo = [['admin', 'Super Admin', 'All branches, every page'], ['manager', 'Branch Manager', 'Mumbai + Bengaluru'], ['frontdesk', 'Front Desk', 'Mumbai, reservations + live calls'], ['analyst', 'Analyst', 'Read-only reports']]

  async function submit(e: FormEvent, creds?: { username: string; password: string }) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await api.post<{ token: string; user: User }>('/auth/login', creds ?? { username, password })
      setToken(r.token)
      onLogin(r.user)
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-art">
        <div className="brand"><div className="brand-mark">आ</div><div><div className="brand-name">Aatithya AI</div></div></div>
        <div>
          <h1>Every guest call, answered with grace.</h1>
          <p style={{ marginTop: 18 }}>
            Watch calls live, manage reservations across every branch, and tune your voice concierge — all from one control room.
          </p>
        </div>
        <div className="faint" style={{ fontSize: 12 }}>Aatithya (आतिथ्य) — the Sanskrit tradition of treating the guest as a god.</div>
      </div>
      <div className="login-form">
        <form onSubmit={submit} style={{ width: 'min(380px, 100%)' }} className="col gap-lg">
          <div>
            <h2 style={{ fontFamily: 'var(--display)', fontSize: 28 }}>Welcome back</h2>
            <div className="muted">Sign in to the admin panel</div>
          </div>
          {error && <div className="banner danger" role="alert">{error}</div>}
          <Field label="Username"><input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required /></Field>
          <Field label="Password"><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></Field>
          <Btn variant="primary" type="submit" busy={busy}>Sign in</Btn>
          <div className="banner info" style={{ display: 'block' }}>
            <b>Demo mode</b> — no server needed; data is generated in your browser. Try a role (password <span className="mono">admin12345</span>):
            <div className="col" style={{ gap: 6, marginTop: 10 }}>
              {demo.map(([u, label, sub]) => (
                <button key={u} type="button" className="btn" style={{ justifyContent: 'space-between' }} disabled={busy} onClick={(e) => submit(e, { username: u, password: 'admin12345' })}>
                  <span>{label}</span><span className="muted" style={{ fontWeight: 400 }}>{sub}</span>
                </button>
              ))}
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
