// Dials the offers customers paid for on the Sitelink page. Separate from the portal and from Connect.
// Needs only the signed-in app account.
import { App } from '@capacitor/app'
import { engine } from '../../engine/index.js'
import { setPaymentHook } from '../../engine/engine.js'
import { isNative, AutoBingwa } from '../../engine/native.js'
import { tokensActive } from '../../engine/tokens.js'
import { parsePhone } from '../quickdial/ussd.js'
import { loadTransactions } from '../home/dataStore.js'
import { api } from './sitelinkApi.js'
import { loadContacts, writeContacts, newContactId } from '../../engine/contactsStore.js'
import { last9, loadConfig } from '../../engine/config.js'

const INTERVAL = 5000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// The SiteLink messages switch in Settings
const sitelinkOn = () => loadConfig().processSitelink !== false
let started = false
let working = false
let hasStore = null // null = not checked yet
let checkedAt = 0
let timer = null
let worker = null
let contactsAt = 0
let openOrders = [] // orders waiting for a till payment: { id, price, expiresAt }
let pendingClaims = [] // payments seen while the server could not be reached

// Puts the people who bought from the Sitelink store into Contacts > Sitelink Contacts
export function saveSitelinkContacts(orders) {
  try {
    const first = new Map() // last 9 digits -> the buyer's earliest order
    for (const o of orders || []) {
      const phone = parsePhone(String(o.phone || ''))
      if (!phone) continue
      const k = last9(phone)
      const at = Number(o.at) || Date.now()
      const cur = first.get(k)
      if (!cur || at < cur.at) first.set(k, { name: String(o.name || '').trim(), phone, at })
    }
    if (!first.size) return
    const list = loadContacts()
    let changed = false
    first.forEach((b, k) => {
      const c = list.find((x) => last9(x.phone) === k)
      if (!c) {
        list.push({ id: newContactId(), name: b.name || b.phone, phone: b.phone, email: '', source: 'sitelink', createdAt: b.at })
        changed = true
      } else if (c.source === 'local' && (Number(c.createdAt) || 0) >= b.at - 120000) {
        // The app added this customer automatically when their Sitelink purchase went through
        c.source = 'sitelink'
        changed = true
      }
    })
    if (changed) writeContacts(list)
  } catch (e) { console.error('sitelink contacts', e) }
}

// The Sitelink page tells us when the store is created or loaded
export function setHasStore(v) {
  hasStore = Boolean(v)
  checkedAt = Date.now()
  if (hasStore) tick()
}

async function report(job, ok, msg) {
  for (let i = 0; i < 3; i++) {
    try {
      await api('POST', '/sitelink/orders/' + job.id + '/result', { ok: Boolean(ok), msg: String(msg || '').slice(0, 300) })
      return
    } catch (e) { await sleep(2000) }
  }
}

// When the dial is still running, wait for the app's own transaction to finish
async function waitFinal(txId) {
  const end = Date.now() + 5 * 60000
  while (Date.now() < end) {
    const t = loadTransactions().find((x) => String(x.id) === String(txId))
    if (t && t.status === 'Completed') return { ok: true, text: '' }
    if (t && ['Failed', 'Skipped', 'Unmatched'].includes(t.status)) {
      return { ok: false, text: 'The offer was not delivered. Check this transaction in the app.' }
    }
    await sleep(3000)
  }
  return null // still unknown: it stays as "Sending" and the agent decides
}

async function deliver(job) {
  const txId = 'sl-' + job.id
  const phone = parsePhone(String(job.phone || ''))
  if (!phone) return report(job, false, 'The customer number was not valid.')
  if (!tokensActive()) return report(job, false, 'No active token. Buy a token, then tap Retry.')
  try {
    const r = await engine.quickDial({ offerId: job.offerId, phone, id: txId, name: job.name, source: 'sitelink', label: 'Sitelink' })
    if (r.status === 'Duplicate' || r.status === 'Pending') {
      const done = await waitFinal(txId)
      if (done) await report(job, done.ok, done.text)
      return
    }
    if (r.status === 'Paused') return // saved and waiting for Start: do not tell the server it failed
    await report(job, r.ok, r.text)
  } catch (e) {
    await report(job, false, e && e.message ? e.message : 'The dial failed.')
  }
}

async function refreshOpen() {
  try {
    const r = await api('GET', '/sitelink/open')
    openOrders = Array.isArray(r.orders) ? r.orders : []
  } catch (e) { /* keep the last list */ }
}

async function tryClaim(c) {
  const r = await api('POST', '/sitelink/claim', c)
  if (r && r.job) {
    openOrders = openOrders.filter((o) => o.id !== r.job.id)
    deliver(r.job).catch((e) => console.error('sitelink deliver', e && e.message ? e.message : e))
  }
  return r || {}
}

// Called by the engine for EVERY payment message to the till, before it does anything with it.
// { handled: true } means it belongs to a Sitelink order: the engine must not process it again.
// Instant yes/no for the engine: does any open order have this amount?
export function sitelinkMaybe(amount) {
  if (!hasStore || !sitelinkOn()) return false
  const amt = Math.round(Number(amount))
  const now = Date.now()
  return amt > 0 && openOrders.some((o) => o.price === amt && o.expiresAt + 120000 > now)
}
export async function sitelinkClaim({ amount, phone, receipt, name }) {
  try {
    if (!sitelinkOn() || !hasStore) return { handled: false }
    const amt = Math.round(Number(amount))
    const now = Date.now()
    // Quick answer for ordinary customers: no open order has this amount
    if (!(amt > 0) || !openOrders.some((o) => o.price === amt && o.expiresAt + 120000 > now)) return { handled: false }
    const c = { amount: amt, phone: String(phone || ''), receipt: String(receipt || ''), name: String(name || '') }
    for (let i = 0; i < 3; i++) {
      try {
        const r = await tryClaim(c)
        return { handled: Boolean(r.match || r.duplicate) }
      } catch (e) { await sleep(1500) }
    }
    pendingClaims.push({ ...c, at: now }) // likely a Sitelink order, but the server was unreachable: retry later, do not dial it twice
    return { handled: true }
  } catch (e) {
    return { handled: false }
  }
}
// Gives the background service its own key, so it can claim Sitelink payments while the web view sleeps
let keySent = false
async function ensureNativeKey() {
  if (keySent || !isNative()) return
  try {
    const me = await api('GET', '/sitelink/me')
    if (!me.store) return
    // Each phone has its own id, so its key never replaces another phone's key
    let deviceId = localStorage.getItem('sl-device-id')
    if (!deviceId) {
      deviceId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
      localStorage.setItem('sl-device-id', deviceId)
    }
    const r = await api('POST', '/sitelink/devicekey', { deviceId })
    await AutoBingwa.saveSitelinkKey({ key: r.key })
    keySent = true
  } catch (e) { /* an older build or offline: tried again on the next tick */ }
}
async function tick() {
  if (working) return
  working = true
  try {
    if (hasStore !== true && Date.now() - checkedAt > (hasStore === null ? 0 : 300000)) {
      checkedAt = Date.now()
      try {
        const r = await api('GET', '/sitelink/me')
        hasStore = Boolean(r.store)
      } catch (e) { return } // not signed in yet, or offline: try again next tick
    }
    if (!hasStore) return
        await ensureNativeKey()
    await refreshOpen()
    for (const c of pendingClaims.splice(0)) {
      if (Date.now() - c.at > 30 * 60000) continue
      try { await tryClaim(c) } catch (e) { pendingClaims.push(c) }
    }
    // Every 5 minutes, save the store's customers into Contacts (works on any page)
    if (Date.now() - contactsAt > 1800000) {
      contactsAt = Date.now()
      try {
        const r = await api('GET', '/sitelink/orders?range=30d')
        saveSitelinkContacts(r.orders || [])
      } catch (e) { /* offline: try again in 5 minutes */ }
    }
    for (let i = 0; i < 20; i++) {
      // Orders only go out while the SiteLink switch is on, automation is running and a token is active.
      // Otherwise they wait, already paid.
      if (!sitelinkOn() || !engine.isRunning() || !tokensActive()) break
      const { jobs } = await api('GET', '/sitelink/queue')
      if (!jobs || !jobs.length) break
      for (const job of jobs) await deliver(job)
    }
  } catch (e) {
    console.error('sitelink delivery', e && e.message ? e.message : e)
  } finally {
    working = false
  }
}

export function startSitelinkDelivery() {
  if (started) return
  started = true
    setPaymentHook({ maybe: sitelinkMaybe, claim: sitelinkClaim })
  const kick = () => { tick() }
  // A Worker's timer is throttled less than the page's when the screen is off (same trick as PortalSync)
  try {
    const src = 'let t;onmessage=e=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(0),e.data)}'
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
    worker.onmessage = kick
    worker.onerror = () => {
      if (worker) { worker.terminate(); worker = null }
      if (!timer) timer = setInterval(kick, INTERVAL)
    }
    worker.postMessage(INTERVAL)
  } catch (e) {
    timer = setInterval(kick, INTERVAL)
  }
  window.addEventListener('online', kick)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick() })
  if (isNative()) App.addListener('appStateChange', (s) => { if (s.isActive) kick() }).catch(() => {})
  kick()
}