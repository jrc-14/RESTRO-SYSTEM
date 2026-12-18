const currency = import.meta.env.VITE_CURRENCY || 'INR'
const fmt = new Intl.NumberFormat(import.meta.env.VITE_LOCALE || undefined, {
  style: 'currency', currency, maximumFractionDigits: 2,
})
export const money = (n) => fmt.format(Number(n) || 0)

// Same rule the database enforces.
export const PHONE_RE = /^\+?[0-9][0-9 -]{5,18}[0-9]$/

export const uuid = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })

export const clockTime = (iso) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const p2 = (n) => String(n).padStart(2, '0')
// 07:42 for under an hour, 3h 05m beyond that
export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return h > 0 ? `${h}h ${p2(m)}m` : `${p2(m)}:${p2(sec)}`
}

export const ORDER_ERRORS = {
  invalid_name: 'Enter your name (2–80 characters).',
  invalid_phone: 'Enter a valid phone number, for example +91 98765 43210.',
  invalid_table: 'Table number can be at most 10 characters.',
  invalid_instructions: 'Special instructions can be at most 500 characters.',
  invalid_items: 'One of the dishes in your cart is no longer available. Remove it and try again.',
  rate_limited: 'Too many orders from this phone number. Please wait a few minutes.',
  invalid_request: 'Something went wrong with the request. Please try again.',
}
