// Dials the offers customers paid for on the Sitelink page. Separate from the portal and from Connect.
// Needs only the signed-in app account.
import { App } from '@capacitor/app'
import { engine } from '../../engine/index.js'
import { isNative } from '../../engine/native.js'
import { tokensActive } from '../../engine/tokens.js'
import { parsePhone } from '../quickdial/ussd.js'
import { loadTransactions } from '../home/dataStore.js'
import { api } from './sitelinkApi.js'

const INTERVAL = 10000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let started = false
let working = false
let hasStore = null // null = not checked yet
let checkedAt = 0
let timer = null
let worker = null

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
  try {
  const r = await engine.quickDial({ offerId: job.offerId, phone, id: txId, name: job.name, source: 'sitelink', label: 'Sitelink' })
    if (r.status === 'Duplicate' || r.status === 'Pending') {
      const done = await waitFinal(txId)
      if (done) await report(job, done.ok, done.text)
      return
    }
    await report(job, r.ok, r.text)
  } catch (e) {
    await report(job, false, e && e.message ? e.message : 'The dial failed.')
  }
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
    for (let i = 0; i < 20; i++) {
      // Orders only go out while automation is running and a token is active. Otherwise they wait, already paid.
      if (!engine.isRunning() || !tokensActive()) break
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