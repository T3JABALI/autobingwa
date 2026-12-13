// AutoBingwa engine: runs inside the app. Pure logic, no screens.
// It talks to the phone through a "bridge" (real one comes from the Android plugin later)
// and to saved data through a "store".
import { loadConfig, isBlacklisted, last9 } from './config.js'
import { classifyScreen } from './confirm.js'
import { pickOffer, nextDayAt, fillTemplate, inWindow } from './offerRules.js'
import { findFallback, fallbackDelayMinutes } from './fallbackStore.js'
import { wasDeleted } from '../features/home/dataStore.js'
import { loadUssd } from './ussdSettings.js'
import { resolveMasked } from './unmask.js'
// The Sitelink delivery code registers here, so a payment that belongs to a Sitelink order is not dialed a second time
let paymentHook = null
export function setPaymentHook(hook) { paymentHook = hook }
// ---------- Phone numbers ----------
// Reads a Kenyan number written any common way:
// 0797411114, +254797411114, 254797411114, 0117818996, 07 97411114, 0797-411-114, 0797***114
const CANDIDATE_RE = /\+?\d[\d\s\-*]{7,15}[\d*]/g

export function normalizePhone(token) {
  const t = String(token || '').replace(/[\s\-().]/g, '')
  const masked = t.includes('*')
  const s = t.replace(/^\+/, '')
  let local = ''
  if (/^254[17][\d*]{8}$/.test(s)) local = '0' + s.slice(3)
  else if (/^0[17][\d*]{8}$/.test(s)) local = s
  else if (/^[17][\d*]{8}$/.test(s)) local = '0' + s
  return local ? { phone: local, masked } : null
}

function findPhone(text) {
  for (const c of String(text || '').match(CANDIDATE_RE) || []) {
    const n = normalizePhone(c)
    if (n) return n
  }
  return null
}

// ---------- M-Pesa SMS parsing ----------
// type: 'mpesa' (personal "You have received"), 'paybill' (has an account number), 'till' (everything else)
function detectType(raw, account) {
  if (/you have received/i.test(raw)) return 'mpesa'
  if (account) return 'paybill'
  return 'till'
}

export function parseMpesa(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim()
  const code = (raw.match(/^([A-Z0-9]{10})\s+Confirmed/i) || [])[1]
  const empty = {
    code: code ? code.toUpperCase() : '', amount: 0, phone: '', name: '',
    account: '', type: 'till', masked: false, ok: false, raw,
  }
  if (!code) return empty
  if (!/received/i.test(raw)) return empty // sent, withdrawn, paid, balance messages

  // Search only AFTER the code: codes like UKSH4495A0 contain "KSH4495"
  const afterCode = raw.replace(/^[A-Z0-9]{10}\s+Confirmed/i, '')
  const amt = afterCode.match(/(?:ksh|kes)\.?\s*([\d,]+(?:\.\d{1,2})?)/i) // the first amount is the payment
  if (!amt) return empty

  const account = (raw.match(/Account(?:\s+Number)?\s+(?!balance\b)([A-Za-z0-9#\-]+)/i) || [])[1] || ''
  const seg = (raw.match(/\bfrom\s+(.+?)(?:\s+on\s+\d|\.\s|\.$|$)/i) || [])[1] || ''

  const found = findPhone(seg) || findPhone(account)
  const masked = Boolean(found && found.masked)
  const name = seg
    .replace(CANDIDATE_RE, '')
    .replace(/Account(?:\s+Number)?\s+\S+/i, '')
    .replace(/\s+/g, ' ')
    .trim()

  return {
    code: code.toUpperCase(),
    amount: Number(amt[1].replace(/,/g, '')),
    phone: found && !masked ? found.phone : '',
    name,
    account,
    type: detectType(raw, account),
    masked,
    maskedPhone: masked ? found.phone : '',
    ok: true,
    raw,
  }
}

export const fillPhone = (ussd, phone) => String(ussd).replace(/\bAB\b/gi, phone)

const firstName = (name) => {
  const w = String(name || '').trim().split(/\s+/)[0] || ''
  return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''
}
const sameId = (a, b) => String(a) === String(b)

const HOUR = 3600000
const RENEW_GRACE_HOURS = 6 // a renewal missed by more than this is skipped, not bought late
const RENEW_KEY = 'autorenew:schedules'
const FB_LABEL = { recommended: 'Already recommended', failed: 'Purchase failed' }
// Final USSD screens that prove the purchase (Talkmore and similar offers send no SMS)
const SUCCESS_SCREEN = /successfully\s+(purchased|bought|subscribed|activated|recommended)/i
const FAIL_SCREEN = /not\s+successful|unsuccessful|not\s+been\s+successful|failed/i
// A connection problem or invalid MMI code: the dial itself failed, nothing was bought
const CONN_SCREEN = /connection\s+problem|invalid\s+mmi|mmi\s+code|network\s+(error|unavailable)/i

// ---- Second response for "Recommendation ... submitted successfully" purchases (Bingwa *180# offers only) ----
// 1st response (USSD screen): the purchase is Completed, but only an SMS below proves it.
const PROVISIONAL_SCREEN = /recommendation\s+for\s+\d{9,12}\s+submitted\s+successfully/i
// 2nd response (SMS) that proves the purchase. Each one names the customer's number.
// ONLY these decide Verified. Add the key words of any other *180 offer's success SMS to this list.
const VERIFY_SMS = [
  /successfully\s+recommended\s+offer\s+to/i,
  /you\s+have\s+successfully\s+recommended\s+.+?\s+to\s+(?:\+?254|0)?[17]\d{8}/i, // "...recommended Sh20=250MB,24hr to 0700194989. You will not earn commission..."
  /you\s+have\s+purchased/i, // "Thank you for choosing Safaricom. You have purchased a gift bundle of 250 MBs for 07..."
]
// This SMS has no number in it, so it is never matched to one purchase. It only counts as a warning.
const SORRY_SMS = /we['’]?re\s+sorry,?\s+your\s+transaction\s+could\s+not\s+be\s+completed/i
const UNVERIFIED_AFTER_MS = 10 * 60000 // wait this long before a purchase can become Unverified
const MATCH_WINDOW_MS = 6 * 3600000 // a success SMS only matches purchases from the last 6 hours
const IS_180 = /^\*180[*#]/ // only offers whose USSD starts with *180
const PENDING_MAX_TRIES = 2 // retries after "sent, no answer". Each one risks a double purchase, so keep it small
const RUN_LIMIT_MS = 5 * 60000 // one USSD run may never hold the queue longer than this
// Per-offer settings win; Default / blank falls back to the app-wide setting
const modeOf = (offer, fallback) => (offer && (offer.type === 'Express' || offer.type === 'Advanced') ? offer.type : fallback)
const slotOf = (offer) => (offer && offer.execSim === 'SIM 1' ? 0 : offer && offer.execSim === 'SIM 2' ? 1 : null)

function readRenewals() {
  try {
    const v = JSON.parse(localStorage.getItem(RENEW_KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch (e) {
    return []
  }
}
function writeRenewals(list) {
  try {
    localStorage.setItem(RENEW_KEY, JSON.stringify(list))
  } catch (e) {
    console.error('renewals: could not save', e)
  }
}

// ---------- Engine ----------
export function createEngine({
  store, bridge, getOffers, getMode = () => 'Express', getConfig = loadConfig, now = () => Date.now(),
  hasToken = () => true,
  chargeToken = () => {},
}) {
  let running = false
  let working = false
  let held = false // true while a token payment is using the phone's USSD and airtime
  const manual = new Set() // Quick Dial transactions: they run even when automation is stopped
  const listeners = new Set()
  const emit = (event, tx) => listeners.forEach((fn) => fn(event, tx))
  const onEvent = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }

  const typeEnabled = (type) => {
    const cfg = getConfig()
    if (type === 'mpesa') return cfg.processMpesa !== false
    if (type === 'paybill') return cfg.processPaybill !== false
    return cfg.processTill !== false
  }

  // Every M-Pesa SMS lands here. Nothing is dropped.
  function ingest(sms) {
    // A late reply about a purchase that is waiting for its confirmation SMS is not a payment
    if (lateSms(typeof sms === 'string' ? sms : sms && sms.body)) return null
    const p = parseMpesa(typeof sms === 'string' ? sms : sms.body)
    if (p.code && store.list().some((t) => t.mpesaId === p.code)) return null // same SMS delivered twice
    if (p.code && wasDeleted(p.code)) return null // the user deleted this payment
    console.log('AB parsed', JSON.stringify(p))
    if (!p.code || !p.ok) {
      // A payment that was received but could not be read: show it, so it is never lost silently
      if (p.code && /received/i.test(p.raw)) {
        const bad = store.add({
          id: `${p.code}-${now()}`,
          smsAt: (sms && typeof sms === 'object' && Number(sms.time) > 0) ? Number(sms.time) : now(),
          mpesaId: p.code, name: '', phone: '', account: '', messageType: 'till', blacklisted: false,
          amount: 0, rawMessage: p.raw, status: 'Unmatched', offerId: null, fallbackOf: null,
          offerName: 'Could not read this message', ussd: '', verified: false, cost: 0,
          attempts: 0, responses: [], createdAt: now(),
        })
        emit('added', bad)
        return bad
      }
      return null // not a payment received, so it is not a transaction
    }
        // A payment to the till may belong to a Sitelink order: ask the server first, then carry on as usual if it does not
    if (paymentHook && p.type === 'till' && !(sms && typeof sms === 'object' && sms.sitelinkChecked) && paymentHook.maybe(p.amount)) {
      const again = () => ingest({ ...(typeof sms === 'string' ? { body: sms } : sms), sitelinkChecked: true })
      Promise.resolve(paymentHook.claim({ amount: p.amount, phone: p.phone || p.maskedPhone, receipt: p.code, name: p.name }))
        .then((r) => { if (!r || !r.handled) again() })
        .catch(again)
      return null
    }
    let unmaskNote = ''
    if (p.masked && !p.phone && getConfig().unmaskPhones) {
      const u = resolveMasked(p.maskedPhone, p.name, getConfig().saveSuffix)
      if (u.phone) {
        p.phone = u.phone
        unmaskNote = `Number unmasked from saved contact ${u.name}: ${p.maskedPhone} -> ${u.phone}`
      } else {
        unmaskNote = `Hidden number ${p.maskedPhone} was not unmasked: ${u.reason}`
      }
    }
    const blacklisted = Boolean(p.phone && isBlacklisted(p.phone))
    let skipReason = ''
    if (!typeEnabled(p.type)) skipReason = 'This message type is switched off in Settings'
    else if (blacklisted) skipReason = 'Customer is blacklisted'

    // Time windows: outside its hours, the offer's alternative is used instead
    const hit = !skipReason && p.phone ? pickOffer(getOffers(), p.amount, new Date(now())) : null
    const offer = hit ? hit.offer : null
    const status = skipReason ? 'Skipped' : !offer ? 'Unmatched' : running ? 'Pending' : 'Paused'
    const tx = store.add({
      id: `${p.code || 'MSG'}-${now()}`,
            smsAt: (sms && typeof sms === 'object' && Number(sms.time) > 0) ? Number(sms.time) : now(), // when the SMS arrived: this decides the queue order
      mpesaId: p.code,
      name: p.name,
      phone: p.phone,
      account: p.account,
      messageType: p.type,
      blacklisted,
      amount: p.amount,
      rawMessage: p.raw,
      status,
      offerId: offer ? offer.id : null,
      fallbackOf: hit && hit.primary ? hit.primary.id : null,
            offerName: skipReason || (offer ? offer.name : p.phone ? 'No matching offer' : p.masked ? 'Hidden number, not found in contacts' : 'No customer number in message'),
      ussd: offer ? fillPhone(offer.ussd, p.phone) : '',
      verified: Boolean(offer && (offer.smart || offer.signature || offer.sigEnabled)),
      cost: offer ? Number(offer.safPrice) || 0 : 0,
      attempts: 0,
      responses: unmaskNote ? [{ input: '-', text: unmaskNote }] : [],
      createdAt: now(),
    })
    emit('added', tx)
    pump()
    return tx
  }

  // A transaction for one specific offer (Quick Dial, auto renewal, fallback).
  // fixedOffer: the engine must NOT pick the offer by payment amount.
  function directTx(offer, phone, extra = {}) {
    return {
      id: `${extra.tag || 'DIR'}-${now()}-${Math.random().toString(36).slice(2, 6)}`,
      mpesaId: '', name: '', phone, account: '', messageType: 'direct', blacklisted: false,
      amount: Number(offer.price) || 0,
      rawMessage: '',
      status: running ? 'Pending' : 'Paused',
      offerId: offer.id,
      fallbackOf: null,
      fixedOffer: true,
      offerName: offer.name,
      ussd: fillPhone(offer.ussd, phone),
      verified: Boolean(offer.smart || offer.signature || offer.sigEnabled),
      cost: Number(offer.safPrice) || 0,
      attempts: 0,
      responses: [],
      createdAt: now(),
      ...extra,
    }
  }

  // strict: only an SMS that NAMES this customer's number may be accepted
  let waiter = null
  function arm(tx, strict = false) {
    waiter = { phone: tx.phone, got: null, wake: null, strict }
    return waiter
  }

  // A late success SMS cancels a backup that is still waiting out its delay
  function cancelPendingFallback(c) {
    if (!c || c.status !== 'success' || !c.phone) return false
    const n = normalizePhone(c.phone)
    if (!n) return false
    const fb = store.list().find((t) => t.fallbackPending && t.status === 'Scheduled' && t.phone === n.phone)
    if (!fb) return false
    store.update(fb.id, {
      status: 'Skipped',
      fallbackPending: false,
      scheduledFor: null,
      responses: [
        ...(fb.responses || []),
        ...(c.text ? [{ input: 'SMS', text: c.text }] : []),
        { input: '-', text: 'Fallback cancelled: the original purchase was confirmed.' },
      ],
    })
    if (fb.fallbackTrigger === 'failed' && fb.fallbackFromId) store.update(fb.fallbackFromId, { status: 'Completed' })
    pump()
    return true
   
  }
  // ---------- Second response for "Recommendation ... submitted successfully" purchases ----------
  // Verified   : a success SMS that names the customer's number (matched by number, never by order).
  // Unverified : 15 minutes with no such SMS AND a "We're sorry" SMS arrived while the purchase was waiting.
  // Otherwise the purchase stays in "Awaiting commission".
  const earlyVerify = [] // success SMS that arrived a moment before their purchase was marked "awaiting"

  function lateSms(body) {
    const text = String(body || '').replace(/\s+/g, ' ').trim()
    if (!text) return false

    if (VERIFY_SMS.some((re) => re.test(text))) {
      const phones = (text.match(CANDIDATE_RE) || [])
        .map(normalizePhone)
        .filter((n) => n && !n.masked)
        .map((n) => last9(n.phone))
      if (!phones.length) return false
      const byOldest = (a, b) => (a.verifySince || 0) - (b.verifySince || 0)
      const find = (state) =>
        store
          .list()
          .filter((t) => t.verify === state && now() - (t.verifySince || 0) < MATCH_WINDOW_MS && phones.includes(last9(t.phone)))
          .sort(byOldest)[0]
      const hit = find('awaiting') || find('unverified') // a late success SMS can still correct an Unverified one
      if (!hit) {
        earlyVerify.push({ at: now(), text, phones })
        while (earlyVerify.length > 20) earlyVerify.shift()
        return false
      }
      const done = store.update(hit.id, {
        verify: 'verified',
        verifiedAt: now(),
        responses: [...(hit.responses || []), { input: 'SMS', text }],
      })
      emit('verified', done)
      return true
    }

    // "We're sorry": only the NEWEST purchase still waiting for its confirmation turns Unverified at once.
    // (The 10-minute rule in tick() still applies on its own to all of them.)
    if (SORRY_SMS.test(text)) {
      const newest = store
        .list()
        .filter((t) => t.verify === 'awaiting' && now() - (t.verifySince || 0) < UNVERIFIED_AFTER_MS)
        .sort((a, b) => (b.verifySince || 0) - (a.verifySince || 0))[0]
      if (newest) {
        const done = store.update(newest.id, {
          verify: 'unverified',
          verifiedAt: now(),
          sorryAt: now(),
          responses: [
            ...(newest.responses || []),
            { input: 'SMS', text },
            { input: '-', text: 'A "We\'re sorry, your transaction could not be completed" SMS arrived while waiting. Marked Unverified.' },
          ],
        })
        emit('unverified', done)
      }
      return true // never handed on to the purchase that is being dialled right now
    }
    return false
  }

  // A success SMS can arrive a second before the purchase is saved as "awaiting". Check for one.
  function applyEarly(tx) {
    const i = earlyVerify.findIndex(
      (e) =>
        now() - e.at < 30 * 60000 &&
        e.at >= (tx.verifySince || 0) - 2 * 60000 &&
        e.phones.includes(last9(tx.phone))
    )
    if (i < 0) return
    const [e] = earlyVerify.splice(i, 1)
    lateSms(e.text)
  }
    // Purchases the background engine finished get the same "awaiting commission" state
  function markAwaiting(id) {
    const t = store.list().find((x) => x.id === id)
    if (!t || t.status !== 'Completed' || t.verify) return
    if (!IS_180.test(String(t.ussd || '').replace(/\s+/g, ''))) return
    if (!(t.responses || []).some((r) => PROVISIONAL_SCREEN.test(String(r.text || '')))) return
    const done = store.update(id, { verify: 'awaiting', verifySince: t.completedAt || now(), sorryAt: null })
    applyEarly(done)
  }
   function confirm(c) {
    // Success SMS for a purchase that is waiting for its second response are handled first
    if (c && c.text && lateSms(c.text)) return true
    const w = waiter
    if (w) {
      let mine = true
      let numbered = false // true when the SMS itself names THIS customer's number
      if (c.phone && w.phone) {
        const n = normalizePhone(c.phone)
        if (n && n.phone !== w.phone) mine = false // a reply about another customer
        else if (n) numbered = true
      }
      // A "Thank you for choosing Safaricom" SMS has no phone field, so check the number inside the text
      if (mine && !c.phone && c.text && w.phone) {
        const named = (String(c.text).match(CANDIDATE_RE) || [])
          .map(normalizePhone)
          .filter((n) => n && !n.masked)
        if (named.length && !named.some((n) => last9(n.phone) === last9(w.phone))) mine = false
        else if (named.length) numbered = true
      }
      // Strict: an SMS that does not name this customer's number is ignored
      if (mine && w.strict && !numbered) mine = false
      if (mine) {
        w.got = { ...c, numbered }
        if (w.wake) w.wake()
        return true
      }
    }
    return cancelPendingFallback(c)
  }

  async function awaitConfirm(w, ms) {
    if (!w.got) await new Promise((res) => { w.wake = res; setTimeout(res, ms) })
    waiter = null
    return w.got
  }

  // SMS to the customer after a purchase. Never delays the queue, and a failure never fails the transaction.
  function notifyCustomer(tx, offer, primary) {
    if (!bridge.sendSms || !tx.phone) return
    const vars = {
      name: firstName(tx.name), phone: tx.phone, offer: offer.name, amount: tx.amount, price: tx.amount,
    }
    const texts = []
    if (tx.isFallback && tx.fallbackNotify) {
      texts.push(
        fillTemplate(
          'Hi {name}, {first} could not be given, so we sent you {offer} instead. Thank you for buying!',
          { ...vars, first: tx.fallbackFromName || 'your offer' }
        ).replace(/^Hi ,/, 'Hi,')
      )
    } else if (offer.notifyOn && offer.notifyMsg) {
      texts.push(fillTemplate(offer.notifyMsg, vars))
    }
    if (primary && primary.tw && primary.tw.notify && primary.tw.msg) texts.push(fillTemplate(primary.tw.msg, vars))
    texts.forEach((text) => {
      const log = (input) => {
        const cur = store.list().find((t) => t.id === tx.id)
        if (cur) store.update(tx.id, { responses: [...(cur.responses || []), { input, text }] })
      }
      Promise.resolve()
        .then(() => bridge.sendSms({ to: tx.phone, text }))
        .then(() => log('SMS sent'))
        .catch((err) => { console.error('AB notify', err); log('SMS failed') })
    })
  }

  // Creates the backup transaction for a failed one. Returns null when there is no usable mapping.
  function startFallback(tx, offer, trigger) {
    const m = findFallback(offer.id, trigger)
    if (!m) return null
    const chain = tx.fallbackChain || [offer.id]
    if (chain.some((id) => sameId(id, m.fallbackId))) return null // never loop A -> B -> A
    const target = getOffers().find((o) => sameId(o.id, m.fallbackId) && o.enabled !== false)
    if (!target) return null
    const depth = (tx.fallbackDepth || 0) + 1
    // "Already recommended" is final: Safaricom said the customer has the offer, so there is nothing to wait for
    const delayMin = trigger === 'recommended' ? 0 : fallbackDelayMinutes()
    const wait = delayMin > 0
    const note = `Fallback for ${offer.name}: ${FB_LABEL[trigger]}`
    const fb = store.add({
      id: `${tx.mpesaId || 'FB'}-FB${depth}-${now()}`,
            smsAt: tx.smsAt || tx.createdAt,
      mpesaId: tx.mpesaId,
      name: tx.name,
      phone: tx.phone,
      account: tx.account,
      messageType: tx.messageType,
      blacklisted: false,
      amount: tx.amount,
      rawMessage: tx.rawMessage,
      status: wait ? 'Scheduled' : running ? 'Pending' : 'Paused',
      scheduledFor: wait ? now() + delayMin * 60000 : null,
      offerId: target.id,
      fallbackOf: null,
      fixedOffer: true,
      offerName: target.name,
      ussd: fillPhone(target.ussd, tx.phone),
      verified: Boolean(target.smart || target.signature || target.sigEnabled),
      cost: Number(target.safPrice) || 0,
      attempts: 0,
      responses: [{ input: '-', text: note }],
      createdAt: now(),
      isFallback: true,
      fallbackDepth: depth,
      fallbackChain: [...chain, target.id],
      fallbackNote: note,
      fallbackTrigger: trigger,
      fallbackFromId: tx.id,
      fallbackFromName: offer.name,
      fallbackNotify: Boolean(m.notify),
      fallbackPending: wait,
    })
    return { fb, wait, delayMin, target }
  }

  // Runs ONE transaction to its final state (retrying first if the offer allows)
  async function process(startTx) {
    let tx = startTx
    let offer = getOffers().find((o) => sameId(o.id, tx.offerId))
    store.update(tx.id, { status: 'Processing', startedAt: now(), verify: null, verifySince: null, sorryAt: null })
    emit('processing', tx)

    const fail = (text) => {
      const done = store.update(tx.id, {
        status: 'Failed', completedAt: now(), responses: [{ input: '-', text }],
      })
      emit('failed', done)
    }
    if (!offer) return fail('The offer was deleted.')
    // Always dial the offer's CURRENT USSD, never the copy saved on the transaction
    const freshUssd = fillPhone(offer.ussd, tx.phone)
    if (tx.ussd !== freshUssd) {
      tx = { ...tx, ussd: freshUssd, cost: Number(offer.safPrice) || 0 }
      store.update(tx.id, { ussd: freshUssd, cost: tx.cost })
    }
    const useOffer = (next) => {
      offer = next
      tx = {
        ...tx,
        offerId: offer.id,
        offerName: offer.name,
        ussd: fillPhone(offer.ussd, tx.phone),
        cost: Number(offer.safPrice) || 0,
      }
      store.update(tx.id, { offerId: tx.offerId, offerName: tx.offerName, ussd: tx.ussd, cost: tx.cost })
    }

    let primary = null
    if (tx.fixedOffer) {
      // Quick Dial, renewal or fallback: the offer is fixed. Only its own time window applies.
      if (offer.tw && offer.tw.on && !inWindow(offer.tw, new Date(now()))) {
        const alt = offer.tw.altId
          ? getOffers().find((o) => sameId(o.id, offer.tw.altId) && o.enabled !== false)
          : null
        if (!alt || !inWindow(alt.tw, new Date(now()))) {
          return fail('This offer is outside its time window and has no alternative offer.')
        }
        primary = offer
        useOffer(alt)
      }
    } else if ((offer.tw && offer.tw.on) || (tx.fallbackOf !== null && tx.fallbackOf !== undefined)) {
      // Re-check the time window just before dialing (a payment can wait in the queue past closing time)
      const hit = pickOffer(getOffers(), tx.amount, new Date(now()))
      if (!hit) return fail('This offer is outside its time window and has no alternative offer.')
      if (!sameId(hit.offer.id, offer.id)) {
        useOffer(hit.offer)
        tx = { ...tx, fallbackOf: hit.primary ? hit.primary.id : null }
        store.update(tx.id, { fallbackOf: tx.fallbackOf })
      }
      primary = hit.primary
    }

    const cfg = getConfig()
    const maxRetries = offer.autoRetry ? Math.max(0, Number(offer.retryCount) || 0) : (loadUssd().autoRetry ? 1 : 0)
    const retryFailed = offer.retryFailed !== false
    const retryPending = Boolean(offer.retryPending)
    const retryConn = Boolean(offer.retryConn)
    const mode = modeOf(offer, getMode())
    const slot = slotOf(offer)
    const retryMs = (Number(cfg.retryAfterSec) || 15) * 1000
    const confirmMs = (Number(cfg.confirmWaitSec) || 45) * 1000
    const graceMs = (Number(cfg.pendingWaitSec) || 150) * 1000 // keep listening for the SMS this long before dialing again
    let pendingTries = 0
    let afterPending = false // true once an attempt ended with an unknown result
    let attempt = 0
    let result
    let ok = false
    let rs = []
    let alreadyRec = false
    let kind = 'failed' // ok | failed (nothing bought) | pending (may have sold) | stop (retrying cannot help)
    for (;;) {
      attempt += 1
      const w = arm(tx)
      try {
        result = await Promise.race([
          bridge.runUssd({ ussd: tx.ussd, phone: tx.phone, mode, offer, slot }),
          new Promise((resolve) => setTimeout(() => resolve({
            ok: false, status: 'no_reply', responses: [],
            message: 'The phone did not answer in time and the request was cut off. Check the customer before retrying.',
          }), RUN_LIMIT_MS)),
        ])
      } catch (err) {
        result = { ok: false, status: 'error', responses: [{ input: '-', text: String(err && err.message ? err.message : err) }] }
      }
      rs = result.responses || []
      if (result.message && result.status !== 'complete') rs = [...rs, { input: '-', text: result.message }]

      // 1) The final USSD screen usually says Successful / Failed / Already recommended
      const lastText = rs.length ? rs[rs.length - 1].text : ''
      // A "connection problem" screen after the last step proves nothing: the purchase may have gone through.
      // A success SMS that already arrived always wins. Otherwise wait for the SMS instead of calling it failed.
      const connAfterSend = Boolean(result.ok) && CONN_SCREEN.test(lastText)
      if (connAfterSend || result.status === 'no_reply') {
        w.strict = true
        if (w.got && !w.got.numbered) w.got = null // one that slipped in before: drop it
      }
      let conf = w.got && w.got.status === 'success'
        ? w.got
        : (connAfterSend ? null : classifyScreen(lastText))
      if (!conf && SUCCESS_SCREEN.test(lastText) && !FAIL_SCREEN.test(lastText)) {
        conf = { status: 'success', text: '' } // the screen itself confirmed the purchase
      }
      // 2) Otherwise Safaricom's SMS decides (also when the last step was sent but no screen came back)
      if (!conf && (result.ok || result.status === 'no_reply')) conf = await awaitConfirm(w, connAfterSend ? Math.min(confirmMs, 10000) : confirmMs)
      else waiter = null

       // Completed ONLY when Safaricom's screen or SMS says so. A finished dialog proves nothing.
      ok = false
      alreadyRec = Boolean(conf && conf.reason === 'Already recommended')
      if (conf) {
        ok = conf.status === 'success'
        if (conf.text) rs = [...rs, { input: 'SMS', text: conf.text }]
        kind = ok ? 'ok' : conf.reason ? 'stop' : 'failed' // already recommended: retrying cannot help
      } else if (result.status === 'sig_mismatch' || result.status === 'wrong_path' || /accessibility/i.test(String(result.message))) {
        kind = 'stop' // nothing was bought, but retrying cannot work until it is fixed
      } else if (connAfterSend) {
        kind = 'conn' // connection problem after the last step: may have sold
        rs = [...rs, { input: '-', text: 'Connection problem after the purchase was sent. Check the customer before retrying.' }]
      } else if (result.status === 'no_reply' || result.ok) {
        kind = 'pending'
        rs = [...rs, {
          input: '-',
          text: result.status === 'no_reply'
            ? 'The last step was sent but no reply came back. Check the customer before retrying.'
            : 'No success message or SMS came back. Check the customer before retrying.',
        }]
        // Auto retry on pending: first keep listening for the SMS, so a purchase that went through is never dialed twice
        if (retryPending && pendingTries < PENDING_MAX_TRIES && attempt <= maxRetries) {
          rs = [...rs, { input: '-', text: `Waiting up to ${Math.round(graceMs / 1000)}s for the confirmation SMS before trying again.` }]
          store.update(tx.id, { attempts: attempt, responses: rs })
          const late = await awaitConfirm(arm(tx, true), graceMs)
          if (late) {
            if (late.text) rs = [...rs, { input: 'SMS', text: late.text }]
            ok = late.status === 'success'
            alreadyRec = Boolean(late.reason === 'Already recommended')
            kind = ok ? 'ok' : late.reason ? 'stop' : 'failed'
          }
        }
      } else {
        kind = 'failed'
      }

      // "Already recommended" on a retry that followed an unknown result: the first attempt DID sell
      if (alreadyRec && afterPending && /already\s+been\s+recommended/i.test(rs.map((r) => r.text).join(' '))) {
        ok = true
        alreadyRec = false
        kind = 'ok'
        rs = [...rs, { input: '-', text: 'Safaricom says the customer already has this offer, so the earlier attempt sold. Marked Completed. No second purchase was made.' }]
      }
      // A connection problem / invalid MMI code is its own retry switch
      const connProblem = kind === 'failed' &&
        CONN_SCREEN.test(`${rs.map((r) => r.text).join(' ')} ${result.message || ''}`)

      store.update(tx.id, { attempts: attempt, responses: rs })
      const again =
        (kind === 'failed' && (connProblem ? retryConn : retryFailed)) ||
        (kind === 'pending' && retryPending && pendingTries < PENDING_MAX_TRIES) ||
        (kind === 'conn' && retryConn)
      if (kind === 'ok' || !again || attempt > maxRetries) break
      if (kind === 'pending' || kind === 'conn') {
        if (kind === 'pending') pendingTries += 1
        afterPending = true
        store.update(tx.id, {
          responses: [...rs, { input: '-', text: `${kind === 'conn' ? 'Retry connection problem' : 'Retry pending'} is on, so the app is trying again. The first attempt may already have sold.` }],
        })
      }
      const gap = kind === 'pending' ? 0 : retryMs
      await new Promise((r) => setTimeout(r, gap))
    }
    if (kind === 'conn') kind = 'pending' // still unknown after the last try: the owner must check, no backup offer

    chargeToken() // the app dialed: one token, whatever the outcome

    // Fallback: only after a DEFINITE failure (all retries used) or "already recommended".
    // A timeout or no reply may have sold, so it never triggers a backup.
    if (!ok) {
      const trigger = alreadyRec ? 'recommended' : kind === 'failed' ? 'failed' : null
      if (trigger) {
        const started = startFallback(tx, offer, trigger)
        if (started) {
          const text = started.wait
            ? `Fallback queued: ${started.target.name} in ${started.delayMin} min, unless a success SMS arrives first.`
            : `Fallback started: ${started.target.name}.`
          const done = store.update(tx.id, {
            status: 'Failed', completedAt: now(), hasFallback: true, responses: [...rs, { input: '-', text }],
          })
          emit('failed', done)
          emit('fallback', started.fb)
          return
        }
      }
    }

    // Failed for real (nothing bought) and the offer asks for the next day: save it as Scheduled, once
    if (!ok && kind === 'failed' && offer.autoReschedule && !tx.autoRescheduled) {
      const sched = store.update(tx.id, {
        status: 'Scheduled',
        scheduledFor: nextDayAt(offer.rescheduleTime || '06:00', now()),
        autoRescheduled: true,
        completedAt: null,
      })
      emit('scheduled', sched)
      return
    }

    // Only *180 offers: "Recommendation ... submitted successfully" is just the first response.
    // The purchase is Completed now and waits in "Awaiting commission" for its success SMS.
    const provisional =
      ok &&
      IS_180.test(String(tx.ussd || '').replace(/\s+/g, '')) &&
      rs.some((r) => PROVISIONAL_SCREEN.test(String(r.text || '')))
    const done = store.update(tx.id, {
      status: ok ? 'Completed' : 'Failed',
      completedAt: now(),
      ...(provisional ? { verify: 'awaiting', verifySince: now(), sorryAt: null } : {}),
    })
    emit(ok ? 'completed' : 'failed', done)
    if (provisional) applyEarly(done)
    if (ok) notifyCustomer({ ...tx, ...(done || {}) }, offer, primary)
  }

  // One at a time, oldest first. A new SMS never interrupts the one in progress.
  async function pump(force = false) {
    if (working) return
    working = true
    try {
      for (;;) {
        // No token or a payment in progress: nothing new starts. Waiting transactions stay Pending.
        if (held || !hasToken()) break
        const all = store.list()
        // A fallback still waiting out its delay holds the whole queue: finish this customer first
        const fbWaiting = all.some((t) => t.isFallback && t.fallbackPending && t.status === 'Scheduled')
        const next = all
          .filter((t) => t.status === 'Pending'
            && running
            && (!fbWaiting || t.isFallback))
          // first come, first served: by the time the payment SMS arrived. A backup (fallback) keeps its original customer's place.
          .sort((a, b) => (a.smsAt || a.createdAt) - (b.smsAt || b.createdAt) || a.createdAt - b.createdAt)[0]
        if (!next) break
        await process(next)
        manual.delete(next.id)
        // a short breather so the phone releases the USSD session before the next one
        const gap = Number(loadUssd().betweenMs)
        await new Promise((r) => setTimeout(r, gap))
      }
    } finally {
      working = false
    }
  }

  // ---------- Auto renewal ----------
  // The Auto Renew screen saves entries to localStorage. Each one becomes a Scheduled transaction (day 1).
  // When a day's transaction comes due, the next day's one is created, until the last day.
  function armRenewals() {
    const list = readRenewals()
    if (!list.length) return
    const offers = getOffers()
    const keep = []
    list.forEach((entry) => {
      const offer = offers.find((o) => sameId(o.id, entry.offerId))
      if (!offer) {
        if (offers.length === 0) keep.push(entry) // offers not loaded yet, try again next tick
        else console.error('AB renewal: offer no longer exists', entry.offerName)
        return
      }
      const total = entry.autoRenew ? Math.max(1, Number(entry.days) || 1) : 1
      store.add(directTx(offer, entry.phone, {
        tag: 'RN',
        status: 'Scheduled',
        scheduledFor: new Date(entry.startAt).getTime(),
        renewal: { id: entry.id, day: 1, of: total, startAt: entry.startAt, offerId: offer.id },
        responses: [{ input: '-', text: `Auto renewal, day 1 of ${total}` }],
      }))
    })
    writeRenewals(keep)
  }

  function spawnNextRenewal(t) {
    const r = t.renewal
    if (!r || r.day >= r.of) return
    const offer = getOffers().find((o) => sameId(o.id, r.offerId))
    if (!offer) return
    const at = new Date(r.startAt)
    at.setDate(at.getDate() + r.day) // same clock time, one day later per step
    store.add(directTx(offer, t.phone, {
      tag: 'RN',
      status: 'Scheduled',
      scheduledFor: at.getTime(),
      renewal: { ...r, day: r.day + 1 },
      responses: [{ input: '-', text: `Auto renewal, day ${r.day + 1} of ${r.of}` }],
    }))
  }

  // Scheduled transactions whose time has come become Pending (or Paused if automation is off)
  function tick() {
    armRenewals()
    // 10 minutes with no success SMS: Unverified
    store
      .list()
      .filter((t) => t.verify === 'awaiting' && now() - (t.verifySince || 0) >= UNVERIFIED_AFTER_MS)
      .forEach((t) => {
        const done = store.update(t.id, {
          verify: 'unverified',
          verifiedAt: now(),
          responses: [
            ...(t.responses || []),
            { input: '-', text: 'No confirmation SMS came within 10 minutes. Marked Unverified.' },
          ],
        })
        emit('unverified', done)
      })
    for (let pass = 0; pass < 400; pass++) {
      const due = store
        .list()
        .filter((t) => t.status === 'Scheduled' && t.scheduledFor && t.scheduledFor <= now())
      if (!due.length) break
      due.forEach((t) => {
        if (t.renewal && !t.renewalNext) {
          store.update(t.id, { renewalNext: true })
          spawnNextRenewal(t)
        }
        const late = t.renewal && now() - t.scheduledFor > RENEW_GRACE_HOURS * HOUR
        store.update(
          t.id,
          late
            ? {
                status: 'Skipped',
                scheduledFor: null,
                responses: [...(t.responses || []), { input: '-', text: 'Missed: the app was not running at the renewal time.' }],
              }
            : { status: running ? 'Pending' : 'Paused', scheduledFor: null, fallbackPending: false }
        )
      })
    }
    pump()
  }

  // ---------- Quick Dial ----------
  // Same path as a customer payment. Resolves with { ok, status, text } when the result is known.
  // id (optional): the portal's transaction id, so the portal and the app show ONE transaction.
  function quickDial({ offerId, phone, id, name, source, label }) {
    const offer = getOffers().find((o) => sameId(o.id, offerId))
    if (!offer) return Promise.resolve({ ok: false, status: 'Failed', text: 'That offer no longer exists.' })
    if (!phone) return Promise.resolve({ ok: false, status: 'Failed', text: 'Enter a valid phone number.' })

    // The SiteLink messages switch in Settings
    const sitelinkOff =
      (source === 'sitelink' || String(id || '').startsWith('sl-')) &&
      getConfig().processSitelink === false

    if (!sitelinkOff && !hasToken()) return Promise.resolve({ ok: false, status: 'Failed', text: 'You have no active token. Buy a token to continue.' })

    // The portal may send the same command again on the next sync. Never dial twice for one id.
    if (id && (store.list().some((t) => sameId(t.id, id)) || wasDeleted(id))) {
      return Promise.resolve({ ok: false, status: 'Duplicate', text: 'This transaction was already received.' })
    }

    const extra = { tag: 'QD', status: 'Pending', source: source || 'quickdial', responses: [] }
    if (id) extra.id = String(id) // only when given, so a missing id never wipes the generated one
    // Sitelink orders are saved as "M-Pesa customer" until the real payer name is connected.
    // Never store that placeholder as a name: it would end up in Clients and Contacts.
    const realName = String(name || '').trim()
    if (realName && !/^m-pesa customer$/i.test(realName)) extra.name = realName
    if (label) extra.label = String(label)

    // Switched off: keep the order in the list as Skipped, so a paid order is never lost. Nothing is dialed.
    if (sitelinkOff) {
      const reason = 'SiteLink messages are switched off in Settings'
      const skipped = store.add(directTx(offer, phone, {
        ...extra,
        source: 'sitelink',
        status: 'Skipped',
        responses: [{ input: '-', text: reason }],
      }))
      emit('added', skipped)
      return Promise.resolve({ ok: false, status: 'Skipped', text: reason })
    }
    // Automation is stopped: nothing dials until Start is pressed
    if (!running) {
      const isSitelink = source === 'sitelink' || String(id || '').startsWith('sl-')
      if (!isSitelink) {
        return Promise.resolve({ ok: false, status: 'Failed', text: 'Automation is stopped. Press Start, then try again.' })
      }
      // A paid Sitelink order is never thrown away: it is saved and waits for Start
      const parked = store.add(directTx(offer, phone, {
        ...extra,
        source: 'sitelink',
        status: 'Paused',
        responses: [{ input: '-', text: 'Automation was stopped, so this paid order is waiting. Start automation to dial it.' }],
      }))
      emit('added', parked)
      return Promise.resolve({ ok: false, status: 'Paused', text: 'Automation is stopped. The order is saved and will wait for Start.' })
    }
    const tx = store.add(directTx(offer, phone, extra))
    manual.add(tx.id)

    const result = new Promise((resolve) => {
      let timer = null
      const off = onEvent((ev, t) => {
        if (!t || t.id !== tx.id || !['completed', 'failed', 'scheduled'].includes(ev)) return
        clearTimeout(timer)
        off()
        const cur = store.list().find((x) => x.id === tx.id) || t
        const last = (cur.responses || []).slice(-1)[0]
        const lastText = last && last.text ? String(last.text).trim() : ''
        if (ev === 'completed') {
          resolve({ ok: true, status: 'Completed', text: `${offer.name} was sent to ${phone}.` })
        } else if (ev === 'scheduled') {
          resolve({ ok: false, status: 'Scheduled', text: 'The purchase failed. It was saved to try again tomorrow.' })
        } else {
          const fb = store.list().find((x) => x.fallbackFromId === tx.id)
          resolve({
            ok: false,
            status: 'Failed',
            text: (lastText || 'The purchase failed.') + (fb ? ` A fallback plan (${fb.offerName}) was queued.` : ''),
          })
        }
      })
      timer = setTimeout(() => {
        off()
        resolve({ ok: false, status: 'Pending', text: 'Still running. Check Recent transactions for the result.' })
      }, 6 * 60000)
    })
    pump()
    return result
  }
  return {
     ingest,
    confirm,
      lateSms,
    markAwaiting,
    pump,
    tick,
    quickDial,
    offers: () => getOffers(), // lets the portal sync list the offers for Quick Dial
    hold(on) { held = Boolean(on); if (!held) pump() },
    isBusy: () => working,
    on: onEvent,
    isRunning: () => running,
    start() { running = true; pump() },
    stop() { running = false }, // the one in progress finishes, nothing new starts
    pausedCount: () => store.list().filter((t) => t.status === 'Paused').length,
    // After Start, the app asks the user, then calls this with 'process' or 'skip'
    releasePaused(choice) {
      store.list().filter((t) => t.status === 'Paused' && t.engine !== 'native').forEach((t) =>
        store.update(t.id, { status: choice === 'process' ? 'Pending' : 'Skipped' }))
      if (choice === 'process') pump()
    },
    // Works on ANY status, whatever the last result was
    retry(id) { store.update(id, { status: 'Pending', scheduledFor: null }); pump() },
     // Updates the saved USSD on an offer's Failed payments. Status is not changed and nothing is dialed.
    refreshUssd(offerId, ussd, safPrice) {
      let n = 0
      store.list()
        .filter((t) => t.status === 'Failed' && sameId(t.offerId, offerId))
        .forEach((t) => {
          const u = fillPhone(ussd, t.phone)
          if (t.ussd !== u) {
            store.update(t.id, { ussd: u, cost: Number(safPrice) || 0 })
            n++
          }
        })
      return n
    },

    reschedule(id, at) { store.update(id, { status: 'Scheduled', scheduledFor: at }) },
    // If the app was closed mid-dial, mark it Failed so it is checked before retrying (avoids a double purchase)
    recover() {
      store.list().filter((t) => t.status === 'Processing').forEach((t) =>
        store.update(t.id, {
          status: 'Failed',
          responses: [{ input: '-', text: 'The app closed while this was processing. Check your balance, then retry.' }],
        }))
    },
    remove(id) { store.remove(id) },
  }
}