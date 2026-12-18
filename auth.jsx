import { createContext, useContext, useEffect, useState, useCallback } from 'react'
import { supabase } from './supabase'

const Ctx = createContext(null)
export const useAuth = () => useContext(Ctx)

// session: undefined = loading, null = signed out
// isStaff: null = checking, true/false, 'error' = could not check (network)
export function AuthProvider({ children }) {
  const [session, setSession] = useState(undefined)
  const [isStaff, setIsStaff] = useState(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session ?? null))
    const { data } = supabase.auth.onAuthStateChange((_evt, s) => setSession(s ?? null))
    return () => data.subscription.unsubscribe()
  }, [])

  const uid = session?.user?.id
  useEffect(() => {
    if (session === undefined) return
    if (!uid) { setIsStaff(false); return }
    let cancelled = false
    setIsStaff(null)
    supabase.from('staff').select('user_id').eq('user_id', uid).maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return
        setIsStaff(error ? 'error' : Boolean(data))
      })
    return () => { cancelled = true }
  }, [uid, session === undefined, attempt]) // eslint-disable-line

  const signOut = useCallback(() => supabase.auth.signOut(), [])
  const recheck = useCallback(() => setAttempt((n) => n + 1), [])

  return <Ctx.Provider value={{ session, isStaff, signOut, recheck }}>{children}</Ctx.Provider>
}
