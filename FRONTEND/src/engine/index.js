import {
  askPermissions,
  startSmsBridge,
  
  sendSms,
  isNative,
  AutoBingwa,
  requestNotifications,
  phoneAlert,
  
  saveContact,
  applyUssdSettings,
} from './native.js'

import { loadConfig, savedContactName, last9 } from './config.js'
import { createEngine } from './engine.js'
import { fillTemplate as fillTpl } from './offerRules.js'
import { findAutoReply, fillTemplate as fillReply, firstTimeCustomer } from './autoRepliesStore.js'
import { recordClientPurchase } from './clientsStore.js'
import { addContact } from './contactsStore.js'
import { tokensActive } from './tokens.js'
import { startContactSync } from './contactSync.js'
import {
  loadTransactions,
  addTransaction,
  updateTransaction,
  deleteTransaction,
  chargeToken,
  removeDemoData,
  applyNativeCharges,
  wasDeleted,
  whenSaved,
  txReady,
} from '../features/home/dataStore.js'
import { startNativeSync, ensureNativeOwner } from './nativeSync.js'
import { refreshPhonebook } from './unmask.js'
import { loadUssd } from './ussdSettings.js'
import { healCommissionWeek } from './balances.js'
healCommissionWeek()
function readJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null')
    return v === null ? fallback : v
  } catch (e) {
    return fallback
  }
}
import { deliverReply } from './replyDelivery.js'
// Transactions the background engine is working on are hidden from the app's engine,
// so the two engines can never dial the same payment. A retry or release hands one to the app.
const NATIVE_BUSY = ['Pending', 'Processing', 'Scheduled']
function releaseNative(id) {
  if (!isNative()) return
  const t = loadTransactions().find((x) => x.id === id)
  if (t && t.engine === 'native') AutoBingwa.nativeRelease({ id }).catch(() => {})
}

const store = {
  list: () => loadTransactions().filter((t) => !(t.engine === 'native' && NATIVE_BUSY.includes(t.status))),
  all: () => loadTransactions(),
  add: addTransaction,
  update: (id, patch) => { updateTransaction(id, patch); return loadTransactions().find((t) => t.id === id) },
  remove: (id) => {
    const before = loadTransactions()
    deleteTransaction(id)
    if (!isNative()) return
    const left = new Set(loadTransactions().map((t) => t.id))
    before.filter((t) => !left.has(t.id) && t.engine === 'native')
      .forEach((t) => AutoBingwa.nativeRelease({ id: t.id }).catch(() => {}))
  },
}


// A saved signature is used only when it is complete and switched on (smart plans are always on)

const slotOf = (simName) => (simName === 'SIM 1' ? 0 : 1)
// ---------- Remember which SIM refuses Express ----------

// Browser simulation for testing
const simulatedBridge = {
 

 
  async sendSms({ to, text }) {
    console.log('AB (simulated) SMS to', to, text)
  },
}

// Real Android phone bridge
const realBridge = {
  // Customer messages go out on the reply SIM
  async sendSms({ to, text }) {
    const cfg = loadConfig()
    return sendSms({ to, text, slot: slotOf(cfg.replySim) })
  },

  // The native engine is the only one that dials. The app only hands work over.
  async adopt(tx) {
    const res = await AutoBingwa.nativeAdopt({ json: JSON.stringify(tx) })
    return res && res.result
  },
  setRunning(on) {
    return Promise.resolve(AutoBingwa.setNativeRunning({ on: Boolean(on) })).catch(() => {})
  },
  async createDirect(req) { const r = await AutoBingwa.nativeCreateDirect(req); return r && r.result },
  async retry(id) { const r = await AutoBingwa.nativeRetry({ id }); return r && r.result },
  async reschedule(id, at) { const r = await AutoBingwa.nativeReschedule({ id, at }); return r && r.result },
  hold(on) { return Promise.resolve(AutoBingwa.nativeHold({ on: Boolean(on) })).catch(() => {}) },
}

const bridge = isNative() ? realBridge : simulatedBridge

// Create engine
export const engine = createEngine({
  store,
  bridge,
  getOffers: () => readJson('myOffers', []),
  getMode: () => loadConfig().mode,
  hasToken: tokensActive,
  chargeToken,
})

// Sends each buyer's name and number to the admin Contacts page (queued while offline)
startContactSync(engine)
startNativeSync()
ensureNativeOwner()
refreshPhonebook(true)
setInterval(() => refreshPhonebook(), 120000)
if (isNative()) Promise.resolve(applyUssdSettings(loadUssd())).catch(() => {})
removeDemoData() // one-time: clears the old sample transactions
engine.recover()

// A bought token releases anything that was waiting for one
window.addEventListener('ab-tokens', () => engine.pump())

// Real-time phone notifications
engine.on((event, tx) => {
  if (!tx) return

  if (event === 'processing') {
    phoneAlert(
      'processing',
      'Processing',
      `KES ${tx.amount} · ${tx.phone}`
    )
  } else if (event === 'completed') {
    phoneAlert('idle', '', '')
  } else if (event === 'failed') {
    // A backup plan was queued for this one, so it is not a lost sale. No failure alert.
    if (loadTransactions().some((t) => t.fallbackFromId === tx.id)) {
      phoneAlert('idle', '', '')
      return
    }
    const last = (tx.responses || []).slice(-1)[0]

    phoneAlert(
      'failed',
      `Failed: KES ${tx.amount} · ${tx.phone}`,
      (last && last.text) || 'The transaction failed'
    )
  }
})

// ---------- Auto replies ----------
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase())

function replyVars(tx) {
  const words = String(tx.name || '').trim().split(/\s+/).filter(Boolean).map(titleCase)
  return {
    firstName: words[0] || 'Customer',
    surname: words.length > 1 ? words[words.length - 1] : '',
    mpesaCode: tx.mpesaId || '',
    amount: tx.amount,
    offerName: tx.offerName,
    offerPrice: tx.cost,
  }
}

// The offer's own reply for this trigger, if it has one switched on
function offerReply(tx, trigger) {
  const offers = readJson('myOffers', [])
  const offer = offers.find((o) => String(o.id) === String(tx.offerId))
    || offers.find((o) => Number(o.price) === Number(tx.amount))
  const r = offer && offer.replies && offer.replies[trigger]
  return r && r.on && r.message ? r : null
}

// Sends the saved reply for this trigger, once per transaction, on the reply SIM
function sendAutoReply(tx, trigger) {
  try {
    if (!tx || !tx.phone || tx.messageType === 'direct') return // Quick Dial and renewals are not customer payments
    const cur = loadTransactions().find((t) => t.id === tx.id) || tx
    const sent = cur.repliesSent || []
    if (sent.includes(trigger)) return
    // A fallback with "notify client" already sends its own message
    if (cur.isFallback && cur.fallbackNotify && trigger === 'success') return
    const rule = offerReply(cur, trigger) || findAutoReply(trigger, cur.amount)
    if (!rule) return
    const text = fillReply(rule.message, replyVars(cur))
    updateTransaction(cur.id, { repliesSent: [...sent, trigger] })
    const log = (input) => {
      const now = loadTransactions().find((t) => t.id === cur.id)
      if (now) updateTransaction(cur.id, { responses: [...(now.responses || []), { input, text }] })
    }
    Promise.resolve()
      .then(() => deliverReply({ to: cur.phone, text, sendViaSim: (to, msg) => bridge.sendSms({ to, text: msg }) }))
      .then(log)
      .catch((err) => { console.error('AB auto reply', err); log('Auto reply failed') })
  } catch (e) {
    console.error('AB auto reply', e)
  }
}

// Welcomes a customer paying the Till or Paybill for the first time
function welcomeNewClient(tx) {
  if (!tx.phone || tx.messageType === 'direct' || tx.messageType === 'mpesa') return
  const id = last9(tx.phone)
  const paidBefore = loadTransactions().some((t) => t.id !== tx.id && t.phone && last9(t.phone) === id)
  const firstTime = firstTimeCustomer(tx.phone) // always record the number
  if (firstTime && !paidBefore && !tx.blacklisted) sendAutoReply(tx, 'newclient')
}

// What happens after a transaction changes: client records, contacts, auto replies.
// Used for the app's own transactions and for ones imported from the background engine.
function onTxEvent(event, tx) {
  try {
    if (!tx) return

    if (event === 'added') {
      welcomeNewClient(tx)
      if (tx.status === 'Skipped' && tx.blacklisted) sendAutoReply(tx, 'blacklisted')
      else if (tx.status === 'Unmatched' && tx.phone) sendAutoReply(tx, 'unavailable')
      else if (tx.status === 'Paused') sendAutoReply(tx, 'paused')
      return
    }

    if (event === 'completed') {
      // Every completed purchase feeds Clients and Contacts
      recordClientPurchase(tx.phone, tx.amount, tx.name)
      addContact(tx.phone, tx.name ? titleCase(tx.name) : '', tx.source === 'sitelink' ? 'sitelink' : 'local')
      sendAutoReply(tx, 'success')
      return
    }

    if (event === 'failed') {
      // The customer is about to get a backup plan, so no failure message
      if (tx.hasFallback) return
      if (loadTransactions().some((t) => t.fallbackFromId === tx.id)) return
      const text = (tx.responses || []).map((r) => r.text).join(' ')
      if (/already\s+been\s+recommended/i.test(text)) return sendAutoReply(tx, 'recommended')
      // Unknown result (the plan may have sold): never tell the customer it failed
      if (/no reply came back|no success message|check the customer before retrying/i.test(text)) return
      sendAutoReply(tx, 'failed')
    }
  } catch (e) {
    console.error('AB listener', e)
  }
}
engine.on(onTxEvent)

// ---------- Background engine: bring its results into the app ----------
// SMS to the customer after a purchase the background engine made (the offer's own message and the time-window message)
function notifyNative(tx) {
  try {
    const cur = loadTransactions().find((t) => t.id === tx.id)
    if (!cur || cur.notifySent || !cur.phone) return
    const offers = readJson('myOffers', [])
    const offer = offers.find((o) => String(o.id) === String(cur.offerId))
    if (!offer) return
    const first = String(cur.name || '').trim().split(/\s+/)[0] || ''
    const vars = {
      name: first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : '',
      phone: cur.phone, offer: offer.name, amount: cur.amount, price: cur.amount,
    }
    const texts = []
    if (cur.isFallback && cur.fallbackNotify) {
      texts.push(
        fillTpl('Hi {name}, {first} could not be given, so we sent you {offer} instead. Thank you for buying!',
          { ...vars, first: cur.fallbackFromName || 'your offer' }).replace(/^Hi ,/, 'Hi,')
      )
    } else if (offer.notifyOn && offer.notifyMsg) texts.push(fillTpl(offer.notifyMsg, vars))
    const primary = cur.fallbackOf != null ? offers.find((o) => String(o.id) === String(cur.fallbackOf)) : null
    if (primary && primary.tw && primary.tw.notify && primary.tw.msg) texts.push(fillTpl(primary.tw.msg, vars))
    if (!texts.length) return
    updateTransaction(cur.id, { notifySent: true })
    texts.forEach((text) => {
      const log = (input) => {
        const now = loadTransactions().find((t) => t.id === cur.id)
        if (now) updateTransaction(cur.id, { responses: [...(now.responses || []), { input, text }] })
      }
      Promise.resolve()
        .then(() => bridge.sendSms({ to: cur.phone, text }))
        .then(() => log('SMS sent'))
        .catch((err) => { console.error('AB notify', err); log('SMS failed') })
    })
  } catch (e) {
    console.error('AB notify native', e)
  }
}

function fireFinished(status, tx) {
  if (status === 'Completed') {
    onTxEvent('completed', tx)
    notifyNative(tx)
  } else if (status === 'Failed') {
    onTxEvent('failed', tx)
  }
}

let importing = false
let resynced = false
// Copies the background engine's transactions into the app, applies the tokens it used,
// and fires the same follow-ups as for the app's own transactions. Safe to call any time.
let lastNativeSig = ''

export async function importNative() {
  if (!isNative() || importing) return 0
  importing = true
  let changed = 0
  try {
        await txReady // don't import until the saved list has loaded
       if (!resynced) { await AutoBingwa.nativeResync(); resynced = true }
        const st = await Promise.race([
      AutoBingwa.nativeState(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('native state timed out')), 20000)),
    ])
    applyNativeCharges(st.chargesTotal)
    const list = (st.transactions || []).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    // Nothing new or changed since the last check: do no work at all
    const sig = list.map((t) => `${t.id}:${t.rev || 0}`).join('|')
    if (sig === lastNativeSig) return 0
    const byId = new Map(loadTransactions().map((t) => [t.id, t]))
    for (const nt of list) {
      const local = byId.get(nt.id)
      if (!local && (wasDeleted(nt.id) || wasDeleted(nt.mpesaId))) continue // the user deleted it
      if (!local) {
        addTransaction({ ...nt })
        changed++
                if (nt.recovered) continue
        const added = loadTransactions().find((t) => t.id === nt.id)
        onTxEvent('added', added)
        const cfg = loadConfig()
        if (cfg.autoSave && nt.phone && !nt.blacklisted) saveContact(savedContactName(nt.name || nt.phone, cfg), nt.phone)
        if (nt.status === 'Completed') engine.markAwaiting(nt.id)
        fireFinished(nt.status, added)
        continue
      }
      // The app took this one over (a retry, a release, a due schedule), or the copy is already current
      if (local.engine === 'js' || (Number(local.rev) || 0) >= (Number(nt.rev) || 0)) continue
      updateTransaction(nt.id, nt)
      if (nt.status === 'Completed') engine.markAwaiting(nt.id)
      changed++
      if (local.status !== nt.status) fireFinished(nt.status, loadTransactions().find((t) => t.id === nt.id))
    }
    // Tell the background engine which finished transactions are now safely saved,
    // so it never throws away one the app has not saved yet
    const savedById = new Map(loadTransactions().map((t) => [t.id, t]))
    const items = []
    for (const nt of list) {
      const rev = Number(nt.rev) || 1
      if (Number(nt.appRev) >= rev) continue // already acknowledged
      const mine = savedById.get(nt.id)
      const safe = mine
        ? mine.engine === 'js' || (Number(mine.rev) || 0) >= rev
        : wasDeleted(nt.id) || wasDeleted(nt.mpesaId)
      if (safe) items.push({ id: nt.id, rev })
    }
    let acked = true
    if (items.length) {
      try {
        await Promise.race([
          whenSaved(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('save timed out')), 20000)),
        ])
        await Promise.race([
          AutoBingwa.nativeAck({ items }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('native ack timed out')), 20000)),
        ])
      } catch (e) {
        acked = false
        console.error('AB native ack', e)
      }
    }
    if (acked) lastNativeSig = sig
  } catch (e) {
    console.error('AB import native', e)
  } finally {
    importing = false
  }
  return changed
}

const importTimer = setInterval(importNative, 3000)   // backup check
setTimeout(importNative, 1500)
const onShow = () => { if (!document.hidden) importNative() }
document.addEventListener('visibilitychange', onShow)

// Show a result as soon as the Java engine reports a change
let soon = null
function onNativeChange() {
  clearTimeout(soon)
  soon = setTimeout(() => {
    if (importing) return onNativeChange()   // busy: try again shortly
    importNative()
  }, 150)
}
if (isNative()) AutoBingwa.addListener('nativeChanged', onNativeChange)

// Starts scheduled transactions every 30 seconds
const timer = setInterval(() => engine.tick(), 30000)

// Also right after the app opens and each time it comes back to the foreground,
// so renewals and delayed fallbacks are picked up straight away
setTimeout(() => engine.tick(), 2000)
const onVisible = () => {
  if (!document.hidden) engine.tick()
}
document.addEventListener('visibilitychange', onVisible)

// Reads the SMS inbox for payments the live receiver may have missed (a phone's battery manager can block it)
function scanInbox() {
  if (isNative()) Promise.resolve(AutoBingwa.scanInbox()).catch(() => {})
}
setTimeout(scanInbox, 3000)
const scanTimer = setInterval(scanInbox, 60000)
const onScan = () => { if (!document.hidden) scanInbox() }
document.addEventListener('visibilitychange', onScan)

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    clearInterval(scanTimer)
    clearInterval(timer)
    clearInterval(importTimer)
    document.removeEventListener('visibilitychange', onVisible)
    document.removeEventListener('visibilitychange', onShow)
    document.removeEventListener('visibilitychange', onScan)
  })
}
// Testing helper (development only)
if (import.meta.env.DEV) {
  window.fakeSms = (
    amount = 19,
    phone = '0712345678',
    name = 'TEST CUSTOMER'
  ) => {
    const code = (
      'TST' + Math.random().toString(36).slice(2, 9).toUpperCase()
    ).padEnd(10, 'X')

    return engine.ingest(
      `${code} Confirmed. on 28/10/26 at 10:00 AM Ksh${amount}.00 received from 254${phone.slice(1)} ${name}. New M-PESA balance is Ksh1,000.00.`
    )
  }
}

// Initialize permissions and SMS listener
askPermissions()
  .then(() => requestNotifications())
  .then(() => startSmsBridge(engine))
  .catch((e) => console.error(e))