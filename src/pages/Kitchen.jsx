import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth.jsx'
import { clockTime, duration, money } from '../lib/util'

const COLUMNS = [
  { key: 'new', title: 'New', next: 'preparing', nextLabel: 'Start preparing' },
  { key: 'preparing', title: 'Preparing', next: 'ready', nextLabel: 'Mark ready', back: 'new', backLabel: 'Back to new' },
  { key: 'ready', title: 'Ready', back: 'preparing', backLabel: 'Back to preparing' },
]

export default function Kitchen() {
  const { session, isStaff, signOut, recheck } = useAuth()

  if (session === undefined || (session && isStaff === null)) return <Centered>Checking access…</Centered>
  if (!session) return <Navigate to="/kitchen/login" replace />
  if (isStaff === 'error')
    return <Centered>Could not verify your access. <button className="link" onClick={recheck}>Try again</button></Centered>
  if (!isStaff)
    return (
      <Centered>
        <h1>No kitchen access</h1>
        <p>{session.user.email} is not on the kitchen staff list. Ask the owner to add this account.</p>
        <button className="btn-primary" onClick={signOut}>Sign out</button>
      </Centered>
    )
  return <Board email={session.user.email} onSignOut={signOut} />
}

const Centered = ({ children }) => <main className="login-wrap"><div className="login center">{children}</div></main>

const upsert = (list, row) => {
  const i = list.findIndex((o) => o.id === row.id)
  if (i === -1) return [...list, row]
  const copy = list.slice(); copy[i] = row; return copy
}

function Board({ email, onSignOut }) {
  const [orders, setOrders] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [conn, setConn] = useState('connecting')   // connecting | live | offline
  const [syncError, setSyncError] = useState(false)
  const [, setTick] = useState(0)
  const [fresh, setFresh] = useState(() => new Set())
  const [tab, setTab] = useState('new')
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(() => new Set())
  const [sound, setSound] = useState(false)

  const offset = useRef(0)        // server time - device time, so timers ignore a wrong device clock
  const known = useRef(null)
  const audio = useRef(null)
  const soundOn = useRef(false)
  const nowMs = () => Date.now() + offset.current

  // ---- loading: full snapshot from the database (also used after every reconnect) ----
  const load = useCallback(async () => {
    const t0 = Date.now()
    const clock = await supabase.rpc('server_time')
    if (!clock.error && clock.data) offset.current = new Date(clock.data).getTime() - (t0 + Date.now()) / 2
    const { data, error } = await supabase.from('orders').select('*')
      .gt('expires_at', new Date(nowMs()).toISOString())
      .order('created_at', { ascending: true })
    if (error) { setSyncError(true); return }
    setSyncError(false); setOrders(data); setLoaded(true)
  }, [])

  // ---- realtime + safety nets ----
  useEffect(() => {
    load()
    const channel = supabase.channel('kitchen-orders')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (p) => {
        if (p.eventType === 'DELETE') setOrders((o) => o.filter((x) => x.id !== p.old.id))
        else setOrders((o) => upsert(o, p.new))
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') { setConn('live'); load() }       // re-sync after (re)connect
        else if (['CLOSED', 'CHANNEL_ERROR', 'TIMED_OUT'].includes(status)) setConn('offline')
      })
    const poll = setInterval(() => { if (!document.hidden) load() }, 15000)   // fallback if a socket silently dies
    const onVisible = () => { if (!document.hidden) load() }
    const onOnline = () => load()
    const onOffline = () => setConn('offline')
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    const clock = setInterval(() => setTick((n) => n + 1), 1000)
    return () => {
      clearInterval(poll); clearInterval(clock)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      supabase.removeChannel(channel)
    }
  }, [load])

  // ---- highlight + sound for newly arrived orders (from realtime OR from a re-sync) ----
  useEffect(() => {
    if (!loaded) return
    if (known.current) {
      const added = orders.filter((o) => !known.current.has(o.id) && o.status === 'new').map((o) => o.id)
      if (added.length) {
        setFresh((f) => new Set([...f, ...added]))
        setTimeout(() => setFresh((f) => { const n = new Set(f); added.forEach((id) => n.delete(id)); return n }), 15000)
        if (soundOn.current) chime()
      }
    }
    known.current = new Set(orders.map((o) => o.id))
  }, [orders, loaded])

  function toggleSound() {
    if (!audio.current) audio.current = new (window.AudioContext || window.webkitAudioContext)()
    audio.current.resume?.()
    soundOn.current = !soundOn.current
    setSound(soundOn.current)
    if (soundOn.current) chime()
  }
  function chime() {
    const ctx = audio.current; if (!ctx) return
    ;[880, 1175].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * 0.18
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination)
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.3, t + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3); o.start(t); o.stop(t + 0.32)
    })
  }

  // ---- status changes ----
  async function move(order, status) {
    if (busy.has(order.id)) return
    const prev = order.status
    setBusy((b) => new Set(b).add(order.id))
    setOrders((o) => upsert(o, { ...order, status }))              // instant feedback
    const { data, error } = await supabase.from('orders').update({ status }).eq('id', order.id).select('id')
    setBusy((b) => { const n = new Set(b); n.delete(order.id); return n })
    if (error || !data?.length) {
      setOrders((o) => upsert(o, { ...order, status: prev }))
      showToast(error ? 'Could not update the order. Check your connection.' : 'That order has expired or was removed.')
      if (!error) load()
    }
  }
  function showToast(msg) { setToast(msg); setTimeout(() => setToast(''), 4000) }

  const now = nowMs()
  const live = orders.filter((o) => new Date(o.expires_at).getTime() > now)
  const by = (key) => live.filter((o) => o.status === key)
    .sort((a, b) => key === 'ready'
      ? new Date(b.updated_at) - new Date(a.updated_at)
      : new Date(a.created_at) - new Date(b.created_at))

  return (
    <div className="kitchen">
      <header className="k-top">
        <div className="wordmark">Restro <span>Kitchen</span></div>
        <div className="k-tools">
          <span className={`pill ${conn}`} role="status">
            <i />{conn === 'live' ? 'Live' : conn === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
          </span>
          <button className={`btn-ghost ${sound ? 'on' : ''}`} onClick={toggleSound} aria-pressed={sound}>
            {sound ? 'Sound on' : 'Sound off'}
          </button>
          <span className="who">{email}</span>
          <button className="btn-ghost" onClick={onSignOut}>Sign out</button>
        </div>
      </header>

      {(conn === 'offline' || syncError) && (
        <div className="banner" role="alert">
          Connection lost. Orders shown may be out of date — reconnecting automatically.
        </div>
      )}

      <nav className="k-tabs" aria-label="Order status">
        {COLUMNS.map((c) => (
          <button key={c.key} data-s={c.key} className={tab === c.key ? 'active' : ''} onClick={() => setTab(c.key)}>
            {c.title} <b>{by(c.key).length}</b>
          </button>
        ))}
      </nav>

      <main className="k-cols">
        {COLUMNS.map((c) => {
          const list = by(c.key)
          return (
            <section key={c.key} data-s={c.key} className={`k-col ${tab === c.key ? 'active' : ''}`} aria-label={`${c.title} orders`}>
              <h2>{c.title} <b>{list.length}</b></h2>
              {!loaded && <p className="empty">Loading orders…</p>}
              {loaded && list.length === 0 && <p className="empty">{c.key === 'new' ? 'No new orders. New orders appear here by themselves.' : `Nothing ${c.key} right now.`}</p>}
              {list.map((o) => (
                <OrderCard key={o.id} order={o} col={c} now={now} isFresh={fresh.has(o.id)} busy={busy.has(o.id)} onMove={move} />
              ))}
            </section>
          )
        })}
      </main>

      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  )
}

function OrderCard({ order, col, now, isFresh, busy, onMove }) {
  const age = now - new Date(order.created_at).getTime()
  const left = new Date(order.expires_at).getTime() - now
  const urgency = col.key === 'ready' ? '' : age > 20 * 60000 ? 'late' : age > 10 * 60000 ? 'slow' : ''
  return (
    <article className={`o-card ${isFresh ? 'fresh' : ''}`} data-s={col.key}>
      <div className="o-top">
        <div className="o-code">{order.order_code}</div>
        {col.key === 'new' && <span className="o-new">NEW</span>}
        <div className={`o-age ${urgency}`} title="Time since the order was placed">{duration(age)}</div>
      </div>
      <div className="o-meta">
        <span>Placed {clockTime(order.created_at)}</span>
        {order.table_number ? <span className="o-table">Table {order.table_number}</span> : <span className="o-table none">No table</span>}
      </div>
      <div className="o-cust">
        <strong>{order.customer_name}</strong>
        <a href={`tel:${order.customer_phone.replace(/[^+\d]/g, '')}`}>{order.customer_phone}</a>
      </div>
      <ul className="o-items">
        {order.items.map((i) => (
          <li key={i.id}>
            <span className="q">{i.qty}×</span>
            <span className="n">{i.name}<small>{money(i.unit_price)} each</small></span>
            <span className="p">{money(i.line_total)}</span>
          </li>
        ))}
      </ul>
      {order.instructions && <div className="o-note"><b>Instructions</b>{order.instructions}</div>}
      <div className="o-total"><span>Total</span><strong>{money(order.total)}</strong></div>
      <div className="o-actions">
        {col.next && <button className="btn-status" data-to={col.next} disabled={busy} onClick={() => onMove(order, col.next)}>{col.nextLabel}</button>}
        {col.back && <button className="btn-back" disabled={busy} onClick={() => onMove(order, col.back)}>{col.backLabel}</button>}
      </div>
      <div className="o-expiry">Removed automatically in {duration(left)}</div>
    </article>
  )
}
