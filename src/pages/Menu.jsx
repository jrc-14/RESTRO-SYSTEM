import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { money, uuid, PHONE_RE, ORDER_ERRORS } from '../lib/util'

const EMPTY_FORM = { name: '', phone: '', table: '', notes: '' }

export default function Menu() {
  const [menu, setMenu] = useState([])
  const [menuState, setMenuState] = useState('loading') // loading | ready | error
  const [cart, setCart] = useState({})                  // { [itemId]: qty }
  const [form, setForm] = useState(EMPTY_FORM)
  const [errors, setErrors] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [receipt, setReceipt] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const keyRef = useRef(null) // idempotency key for the current order attempt

  async function loadMenu() {
    setMenuState('loading')
    const { data, error } = await supabase.from('menu_items').select('*').order('sort_order')
    if (error) { setMenuState('error'); return }
    setMenu(data); setMenuState('ready')
  }
  useEffect(() => { loadMenu() }, [])

  const categories = useMemo(() => {
    const map = new Map()
    menu.forEach((m) => { if (!map.has(m.category)) map.set(m.category, []); map.get(m.category).push(m) })
    return [...map.entries()]
  }, [menu])

  const lines = useMemo(
    () => menu.filter((m) => cart[m.id]).map((m) => ({ ...m, qty: cart[m.id], line: m.price * cart[m.id] })),
    [menu, cart])
  const count = lines.reduce((n, l) => n + l.qty, 0)
  const total = lines.reduce((n, l) => n + l.line, 0)

  const setQty = (id, qty) => setCart((c) => {
    const next = { ...c }
    if (qty <= 0) delete next[id]; else next[id] = Math.min(20, qty)
    return next
  })
  const setField = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))

  function validate() {
    const e = {}
    if (form.name.trim().length < 2) e.name = 'Enter your name.'
    if (!PHONE_RE.test(form.phone.trim())) e.phone = 'Enter a valid phone number, for example +91 98765 43210.'
    if (form.table.trim().length > 10) e.table = 'At most 10 characters.'
    if (form.notes.trim().length > 500) e.notes = 'At most 500 characters.'
    if (!count) e.cart = 'Add at least one dish.'
    return e
  }

  async function placeOrder(ev) {
    ev.preventDefault()
    if (submitting) return                       // blocks double taps
    const e = validate()
    setErrors(e); setSubmitError('')
    if (Object.keys(e).length) return

    setSubmitting(true)
    if (!keyRef.current) keyRef.current = uuid()
    const { data, error } = await supabase.rpc('place_order', {
      p_idempotency_key: keyRef.current,
      p_customer_name: form.name,
      p_customer_phone: form.phone,
      p_table_number: form.table || null,
      p_instructions: form.notes || null,
      p_items: lines.map((l) => ({ id: l.id, qty: l.qty })),
    })
    setSubmitting(false)

    if (error) {
      // A server rejection means nothing was saved, so the next try gets a fresh key.
      // A network failure may or may not have saved it: keep the key so a retry can't duplicate.
      if (error.code) keyRef.current = null
      setSubmitError(ORDER_ERRORS[error.message] ||
        (error.code ? 'The order could not be placed. Please try again.'
                    : 'No connection. Check your internet and tap Place order again — you will not be charged twice.'))
      return
    }
    keyRef.current = null
    setReceipt(data); setCart({}); setForm(EMPTY_FORM); setSheetOpen(false)
    window.scrollTo({ top: 0 })
  }

  if (receipt) return <Confirmation receipt={receipt} onDone={() => setReceipt(null)} />

  return (
    <div className="shop">
      <header className="topbar">
        <div className="wordmark">Restro</div>
        <p className="tagline">Pick your dishes, tell us your table, and we start cooking.</p>
      </header>

      <main className="shop-grid">
        <section className="menu" aria-label="Menu">
          {menuState === 'loading' && <p className="muted">Loading the menu…</p>}
          {menuState === 'error' && (
            <div className="notice">The menu could not be loaded. <button className="link" onClick={loadMenu}>Try again</button></div>
          )}
          {menuState === 'ready' && categories.length === 0 && <p className="muted">The menu is empty right now.</p>}
          {categories.length > 1 && (
            <nav className="cats" aria-label="Categories">
              {categories.map(([c]) => <a key={c} href={`#cat-${c.replace(/\W+/g, '-')}`}>{c}</a>)}
            </nav>
          )}
          {categories.map(([cat, items]) => (
            <div key={cat} className="category" id={`cat-${cat.replace(/\W+/g, '-')}`}>
              <h2>{cat}</h2>
              {items.map((m) => (
                <article key={m.id} className={`dish ${m.is_available ? '' : 'off'}`}>
                  <div className="dish-body">
                    <div className="dish-head">
                      <h3>{m.name}</h3><span className="leader" aria-hidden="true" /><span className="price">{money(m.price)}</span>
                    </div>
                    {m.description && <p>{m.description}</p>}
                  </div>
                  {!m.is_available ? <span className="sold">Not available</span>
                    : cart[m.id] ? <Stepper qty={cart[m.id]} name={m.name} onChange={(q) => setQty(m.id, q)} />
                    : <button className="btn-add" onClick={() => setQty(m.id, 1)} aria-label={`Add ${m.name}`}>Add</button>}
                </article>
              ))}
            </div>
          ))}
        </section>

        <aside className={`cart ${sheetOpen ? 'open' : ''}`} aria-label="Your order">
          <form onSubmit={placeOrder} noValidate>
            <div className="cart-head">
              <h2>Your order</h2>
              <button type="button" className="link close-sheet" onClick={() => setSheetOpen(false)}>Close</button>
            </div>

            {lines.length === 0 ? <p className="muted">Nothing here yet. Add dishes from the menu.</p> : (
              <ul className="lines">
                {lines.map((l) => (
                  <li key={l.id}>
                    <div className="l-name">{l.name}<small>{money(l.price)} each</small></div>
                    <Stepper qty={l.qty} name={l.name} onChange={(q) => setQty(l.id, q)} small />
                    <div className="l-total">{money(l.line)}</div>
                  </li>
                ))}
              </ul>
            )}
            {errors.cart && <p className="err">{errors.cart}</p>}
            <div className="total"><span>Total</span><strong>{money(total)}</strong></div>

            <Field label="Your name" err={errors.name}>
              <input value={form.name} onChange={setField('name')} autoComplete="name" maxLength={80} />
            </Field>
            <Field label="Phone number" err={errors.phone}>
              <input value={form.phone} onChange={setField('phone')} inputMode="tel" autoComplete="tel" maxLength={20} />
            </Field>
            <Field label="Table number (optional)" err={errors.table}>
              <input value={form.table} onChange={setField('table')} maxLength={10} />
            </Field>
            <Field label="Special instructions (optional)" err={errors.notes}>
              <textarea rows={3} value={form.notes} onChange={setField('notes')} maxLength={500} placeholder="Less spicy, no onion, allergies…" />
            </Field>

            {submitError && <p className="err" role="alert">{submitError}</p>}
            <button className="btn-primary" disabled={submitting} aria-busy={submitting}>
              {submitting ? <><span className="spinner" aria-hidden="true" /> Sending to kitchen…</> : `Place order · ${money(total)}`}
            </button>
          </form>
        </aside>
      </main>

      {count > 0 && !sheetOpen && (
        <button className="cartbar" onClick={() => setSheetOpen(true)}>
          <span>{count} {count === 1 ? 'item' : 'items'}</span><strong>View order · {money(total)}</strong>
        </button>
      )}
    </div>
  )
}

function Field({ label, err, children }) {
  return <label className={`field ${err ? 'bad' : ''}`}><span>{label}</span>{children}{err && <em className="err">{err}</em>}</label>
}

function Stepper({ qty, name, onChange, small }) {
  return (
    <div className={`stepper ${small ? 'small' : ''}`} role="group" aria-label={`Quantity of ${name}`}>
      <button type="button" onClick={() => onChange(qty - 1)} aria-label={`Remove one ${name}`}>−</button>
      <output>{qty}</output>
      <button type="button" onClick={() => onChange(qty + 1)} disabled={qty >= 20} aria-label={`Add one ${name}`}>+</button>
    </div>
  )
}

function Confirmation({ receipt, onDone }) {
  return (
    <main className="confirm">
      <div className="wordmark">Restro</div>
      <h1>Order sent to the kitchen</h1>
      <p className="muted">Show this order ID to the staff if you need anything.</p>
      <div className="code" aria-label="Order ID">{receipt.order_code}</div>
      <ul className="lines">
        {receipt.items.map((i) => (
          <li key={i.id}><div className="l-name">{i.qty} × {i.name}</div><div className="l-total">{money(i.line_total)}</div></li>
        ))}
      </ul>
      <div className="total"><span>Total</span><strong>{money(receipt.total)}</strong></div>
      <button className="btn-primary" onClick={onDone}>Order more</button>
    </main>
  )
}
