// Calls the AutoBingwa server as the signed-in app user. Nothing to do with Connect.
import { supabase } from '../../lib/supabase'

const SERVER = 'https://autobingwa-payments-l22u.onrender.com' // same address PortalSync.js uses

const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))])

async function token() {
  try {
    const { data } = await withTimeout(supabase.auth.getSession(), 8000)
    return data && data.session ? data.session.access_token : ''
  } catch (e) {
    throw new Error('Could not check your sign-in. Check your internet.')
  }
}

export async function api(method, path, body) {
  const t = await token()
  if (!t) throw new Error('Sign in first.')
  const ctrl = new AbortController()
  const timeout = setTimeout(() => ctrl.abort(), 20000)
  let r, j
  try {
    r = await fetch(SERVER + path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
    // Read the body before the timer is cleared, so a stalled download is cut off too
    j = await r.json().catch((e) => {
      if (e && e.name === 'AbortError') throw e
      return {}
    })
  } catch (e) {
    throw new Error(e && e.name === 'AbortError' ? 'The server took too long. Try again.' : 'No internet connection.')
  } finally {
    clearTimeout(timeout)
  }
  if (!r.ok) throw new Error(j.error || 'The server answered ' + r.status)
  return j
}