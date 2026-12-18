import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth.jsx'

export default function Login() {
  const nav = useNavigate()
  const { session, isStaff } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { if (session && isStaff === true) nav('/kitchen', { replace: true }) }, [session, isStaff, nav])

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (error) setError(error.message === 'Invalid login credentials'
      ? 'Wrong email or password.' : 'Could not sign in. Check your connection and try again.')
  }

  return (
    <main className="login-wrap">
      <form className="login" onSubmit={submit}>
        <div className="wordmark">Restro <span>Kitchen</span></div>
        <h1>Staff sign in</h1>
        <label>Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  )
}
