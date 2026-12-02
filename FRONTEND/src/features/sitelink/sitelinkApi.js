// Calls the AutoBingwa server as the signed-in app user. Nothing to do with Connect.
import { supabase } from '../../lib/supabase'

const SERVER = 'https://autobingwa-payments-l22u.onrender.com' // same address PortalSync.js uses

async function token() {
  const { data } = await supabase.auth.getSession()
  return data && data.session ? data.session.access_token : ''
}

export async function api(method, path, body) {
  const t = await token()
  if (!t) throw new Error('Sign in first.')
  const ctrl = new AbortController()
  const timeout = setTimeout(() => ctrl.abort(), 20000)
  let r
  try {
    r = await fetch(SERVER + path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
  } catch (e) {
    throw new Error(e && e.name === 'AbortError' ? 'The server took too long. Try again.' : 'No internet connection.')
  } finally {
    clearTimeout(timeout)
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error || 'The server answered ' + r.status)
  return j
}