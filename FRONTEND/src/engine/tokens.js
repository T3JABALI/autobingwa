import { loadWallet } from '../features/home/dataStore.js'
import { supabase } from '../lib/supabase'

const WALLET_KEY = 'tokens:wallet'
const HISTORY_KEY = 'tokens:history'
const DAY = 86400000

// Only these two plans earn the referrer a gift day
const REFERRAL_PLANS = ['d7', 'd30']
const REFQ_KEY = 'ab:refq'
const API = (import.meta.env.VITE_TOKEN_API || '').replace(/\/+$/, '')

// True when there is an unlimited plan running, or at least one limited token left
// The one answer to "what token state is this phone in". The screen and the engine both use it.
// Only ONE state at a time: unlimited wins, then units, otherwise none.
export function tokenStatus(at = Date.now()) {
  const w = loadWallet()
  const until = Number(w.unlimitedUntil) || 0
  const units = Math.max(0, Number(w.units) || 0)
  if (until > at) return { kind: 'unlimited', until, units }
  if (units > 0) return { kind: 'units', units, until: 0 }
  return { kind: 'none', units: 0, until }
}

export const tokensActive = (at = Date.now()) => tokenStatus(at).kind !== 'none'

export function loadHistory() {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch (e) {
    return []
  }
}

// ---------- Referral reports (kept in a small queue so nothing is lost while offline) ----------
function readRefQueue() {
  try {
    const v = JSON.parse(localStorage.getItem(REFQ_KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch (e) {
    return []
  }
}
function writeRefQueue(list) {
  try {
    localStorage.setItem(REFQ_KEY, JSON.stringify(list.slice(-50)))
  } catch (e) {
    console.error('referral queue: could not save', e)
  }
}
const refKey = (i) => i.via + ':' + i.ref

let flushing = false
export async function flushReferralQueue() {
  if (flushing) return
  flushing = true
  let again = false
  try {
    const queue = readRefQueue()
    if (!queue.length) return
    const { data } = await supabase.auth.getSession()
    const token = data && data.session && data.session.access_token
    if (!token) return // not logged in yet: try again later
    const done = new Set()
    for (const item of queue) {
      if (Date.now() - (item.at || 0) > 7 * DAY) { done.add(refKey(item)); continue } // too old, give up
      try {
        const r = await fetch(API + '/referral/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ planId: item.planId, via: item.via, ref: item.ref }),
        })
        if (r.ok) done.add(refKey(item)) // otherwise keep it: server busy or login expired
      } catch (e) {
        // no network: keep it
      }
    }
    // Read the queue again, so a purchase added while we were sending is not erased
    const now = readRefQueue()
    writeRefQueue(now.filter((i) => !done.has(refKey(i))))
    const sent = new Set(queue.map(refKey))
    again = now.some((i) => !sent.has(refKey(i)))
  } catch (e) {
    // offline or login check failed: the queue stays saved and is tried again later
  } finally {
    flushing = false
    if (again) setTimeout(flushReferralQueue, 1000)
  }
}

// plan: { id, label, price, units }  (limited)  or  { id, label, price, days }  (unlimited, runs on time)
// via: 'airtime' | 'mpesa' | 'gift'.  ref: a unique payment reference, so one payment can never be credited twice.
export function grantTokens(plan, via, ref) {
  const history = loadHistory()
  if (ref && history.some((h) => h.ref === ref)) return null // already credited
  const w = loadWallet()
  if (Number(plan.days) > 0) {
    const base = Math.max(Date.now(), Number(w.unlimitedUntil) || 0) // buying again extends the time
    w.unlimitedUntil = base + Number(plan.days) * DAY
  } else {
    w.units = (Number(w.units) || 0) + (Number(plan.units) || 0)
  }
  const entry = { id: 'tk-' + Date.now(), at: Date.now(), label: plan.label, price: plan.price, via, ref: ref || '' }
  try {
    localStorage.setItem(WALLET_KEY, JSON.stringify(w))
    localStorage.setItem(HISTORY_KEY, JSON.stringify([entry, ...history].slice(0, 200)))
  } catch (e) {
    console.error('tokens: could not save', e)
  }
  window.dispatchEvent(new Event('autobingwa-data')) // the Tokens card and Home refresh
  window.dispatchEvent(new Event('ab-tokens')) // lets the engine continue waiting transactions

  // Remember the last plan that was paid for, so Auto renew can buy it again
  if ((via === 'airtime' || via === 'mpesa') && !String(plan.id).startsWith('coupon-')) {
    try {
      localStorage.setItem('tokens:lastPlan', JSON.stringify({
        id: plan.id, label: plan.label, price: plan.price,
        ...(Number(plan.days) > 0 ? { days: Number(plan.days) } : { units: Number(plan.units) || 0 }),
      }))
    } catch (e) { /* ignore */ }
  }

  // A bought Unlimited Weekly or Monthly token earns the referrer a free day (airtime or M-Pesa)
  if ((via === 'airtime' || via === 'mpesa') && REFERRAL_PLANS.includes(plan.id)) {
    writeRefQueue([...readRefQueue(), { planId: plan.id, via, ref: ref || entry.id, at: Date.now() }])
    flushReferralQueue()
  }
  return entry
}

// Send anything that was waiting: shortly after the app opens, and whenever the network comes back
setTimeout(flushReferralQueue, 5000)
if (typeof window !== 'undefined') window.addEventListener('online', flushReferralQueue)