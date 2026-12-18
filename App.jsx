import { Routes, Route, Navigate } from 'react-router-dom'
import { configured } from './lib/supabase'
import { AuthProvider } from './lib/auth.jsx'
import Menu from './pages/Menu.jsx'
import Kitchen from './pages/Kitchen.jsx'
import Login from './pages/Login.jsx'

function SetupNotice() {
  return (
    <main className="setup">
      <h1>Connect Supabase to start</h1>
      <p>Create a <code>.env</code> file (copy <code>.env.example</code>) with your project's
        <code> VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>, then restart the dev server.
        Full steps are in <code>README.md</code>.</p>
    </main>
  )
}

export default function App() {
  if (!configured) return <SetupNotice />
  return (
    <AuthProvider>
      <Routes>
        <Route path="/" element={<Menu />} />
        <Route path="/kitchen" element={<Kitchen />} />
        <Route path="/kitchen/login" element={<Login />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  )
}
