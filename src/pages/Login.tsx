import { useState } from "react";
import type { FormEvent } from "react";
import type { User } from "../types";
import { Btn, Field } from "../ui";
import { errMsg } from "../util";
import { login_url, server_post_request, save_session } from '../services/ServiceConnection'

export default function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await server_post_request(login_url, { email: email.trim(), password });
      save_session(res);
      onLogin(res.user as User);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-art">
        <div className="brand">
          <div className="brand-mark">आ</div>
          <div>
            <div className="brand-name">Aatithya AI</div>
          </div>
        </div>
        <div>
          <h1>Every guest call, answered with grace.</h1>
          <p style={{ marginTop: 18 }}>
            Watch calls live, manage reservations across every branch, and tune
            your voice concierge — all from one control room.
          </p>
        </div>
        <div className="faint" style={{ fontSize: 12 }}>
          Aatithya (आतिथ्य) — the Sanskrit tradition of treating the guest as a
          god.
        </div>
      </div>
      <div className="login-form">
        <form
          onSubmit={submit}
          style={{ width: "min(380px, 100%)" }}
          className="col gap-lg"
        >
          <div>
            <h2 style={{ fontFamily: "var(--display)", fontSize: 28 }}>
              Welcome back
            </h2>
            <div className="muted">Sign in to the admin panel</div>
          </div>
          {error && (
            <div className="banner danger" role="alert">
              {error}
            </div>
          )}
          <Field label="Email">
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              autoFocus
              required
            />
          </Field>
          <Field label="Password">
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </Field>
          <Btn variant="primary" type="submit" busy={busy}>
            Sign in
          </Btn>
        </form>
      </div>
    </div>
  );
}
