// AutoBingwa engine: runs inside the app. Pure logic, no screens.
// It does NOT dial. The Android service (EngineCore.java) dials; this file hands work over.
import { loadConfig, isBlacklisted, last9 } from './config.js'
import { pickOffer } from './offerRules.js'
import { wasDeleted } from '../features/home/dataStore.js'
import { resolveMasked } from './unmask.js'
import { firstTimeCustomer } from './autoRepliesStore.js'

// The Sitelink delivery code registers here, so a payment that belongs to a Sitelink order is not dialed a second time
let paymentHook = null
export function setPaymentHook(hook) { paymentHook = hook }

// ---------- Phone numbers ----------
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
  if (!/received/i.test(raw)) return empty

  const afterCode = raw.replace(/^[A-Z0-9]{10}\s+Confirmed/i, '')
  const amt = afterCode.match(/(?:ksh|kes)\.?\s*([\d,]+(?:\.\d{1,2})?)/i)
  if (!amt) return empty

  const account = (raw.match(/Account(?:\s+Number)?\s+(?!balance\b)([A-Za-z0-9#\-]+)/i) || [])[1] || ''
  const seg = (raw.match(/\bfrom\s+(.+?)(?:\s+on\s+\d|\.\s|\.$|$)/i) || [])[1] || ''

  // Paybill: the customer is the Account Number. The payer's own phone is only a fallback.
  const found = findPhone(account) || findPhone(seg)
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

const sameId = (a, b) => String(a) === String(b)

const RENEW_KEY = 'autorenew:schedules'

// ---- Second response for "Recommendation ... submitted successfully" purchases (Bingwa *180# offers only) ----
const PROVISIONAL_SCREEN = /recommendation\s+for\s+\d{9,12}\s+submitted\s+successfully/i
const VERIFY_SMS = [
  /successfully\s+recommended\s+offer\s+to/i,
  /you\s+have\s+successfully\s+recommended\s+.+?\s+to\s+(?:\+?254|0)?[17]\d{8}/i,
  /you\s+have\s+purchased/i,
]
const SORRY_SMS = /we['’]?re\s+sorry,?\s+your\s+transaction\s+could\s+not\s+be\s+completed/i
const UNVERIFIED_AFTER_MS = 10 * 60000
const MATCH_WINDOW_MS = 6 * 3600000
const IS_180 = /^\*180[*#]/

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
    if (lateSms(typeof sms === 'string' ? sms : sms && sms.body)) return null
    const p = parseMpesa(typeof sms === 'string' ? sms : sms.body)
    if (p.code && store.all().some((t) => t.mpesaId === p.code)) return null
    if (p.code && wasDeleted(p.code)) return null
    console.log('AB parsed', JSON.stringify(p))
    if (!p.code || !p.ok) {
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
      return null
    }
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

    const hit = !skipReason && p.phone ? pickOffer(getOffers(), p.amount, new Date(now())) : null
    const offer = hit ? hit.offer : null
    const status = skipReason ? 'Skipped' : !offer ? 'Unmatched' : running ? 'Pending' : 'Paused'

    // Till and Paybill payments only. This must run before the payment is saved below.
    let newClient = false
    if (p.phone && p.type !== 'mpesa') {
      const paidBefore = store.all().some((t) => t.phone && last9(t.phone) === last9(p.phone))
      const firstTime = firstTimeCustomer(p.phone) // always record the number
      newClient = firstTime && !paidBefore && !blacklisted
    }
    const tx = store.add({
      id: `${p.code || 'MSG'}-${now()}`,
      smsAt: (sms && typeof sms === 'object' && Number(sms.time) > 0) ? Number(sms.time) : now(),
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
    if (newClient) emit('newclient', tx)
    pump()
    return tx
  }

  // Only used for the Skipped SiteLink row in quickDial. Native builds every row that gets dialed.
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

  // ---------- Second response for "Recommendation ... submitted successfully" purchases ----------
  const earlyVerify = []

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
      const hit = find('awaiting') || find('unverified')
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
      return true
    }
    return false
  }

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

  function confirm(c) { return Boolean(c && c.text && lateSms(c.text)) }

  // One at a time, oldest first. Hands each Pending row to the native engine. Never dials.
  async function pump() {
    if (working) return
    working = true
    try {
      for (;;) {
        if (held || !bridge.adopt) break
        const next = store.list()
          .filter((t) => t.status === 'Pending' && running && t.engine !== 'native')
          .sort((a, b) => (a.smsAt || a.createdAt) - (b.smsAt || b.createdAt) || a.createdAt - b.createdAt)[0]
        if (!next) break
        let r = null
        try { r = await bridge.adopt(next) } catch (e) { console.error('AB hand over', e) }
        if (r === 'duplicate') {
          store.update(next.id, {
            status: 'Skipped',
            responses: [...(next.responses || []), { input: '-', text: 'The background engine already has this payment.' }],
          })
          continue
        }
        if (r !== 'ok') break // stays Pending, tried again on the next tick
        store.update(next.id, { engine: 'native' })
      }
    } finally { working = false }
  }

  // ---------- Auto renewal ----------
  // The Auto Renew screen saves entries to localStorage. Each one is handed to the service (day 1).
  // The service creates the next days itself. An entry is removed only after the service stored it.
  let arming = false
  async function armRenewals() {
    if (arming || !bridge.createDirect) return
    const list = readRenewals()
    if (!list.length) return
    arming = true
    try {
      const offers = getOffers()
      const done = new Set()
      for (const entry of list) {
        const offer = offers.find((o) => sameId(o.id, entry.offerId))
        if (!offer) {
          if (offers.length === 0) continue
          console.error('AB renewal: offer no longer exists', entry.offerName)
          done.add(entry.id)
          continue
        }
        const total = entry.autoRenew ? Math.max(1, Number(entry.days) || 1) : 1
        const startMs = new Date(entry.startAt).getTime()
        try {
          const r = await bridge.createDirect({
            id: `RN-${entry.id}-d1`, offerId: offer.id, phone: entry.phone, scheduledFor: startMs, source: 'renewal',
            renewal: { id: entry.id, day: 1, of: total, startAtMs: startMs, offerId: offer.id },
          })
          if (r === 'ok' || r === 'duplicate') done.add(entry.id)
        } catch (e) { /* kept, tried again */ }
      }
      if (done.size) writeRenewals(readRenewals().filter((e) => !done.has(e.id)))
    } finally { arming = false }
  }

  function tick() {
    armRenewals()
    // 10 minutes with no success SMS: Unverified
    store
      .list()
      .filter((t) => t.status === 'Completed' && t.verify === 'awaiting' && now() - (t.verifySince || 0) >= UNVERIFIED_AFTER_MS)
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
    // Old app-made Scheduled rows (from before this update) move to the native engine
    store.list()
      .filter((t) => t.status === 'Scheduled' && t.engine !== 'native' && t.scheduledFor && bridge.adopt)
      .forEach((t) => {
        Promise.resolve(bridge.adopt(t)).then((r) => { if (r === 'ok') store.update(t.id, { engine: 'native' }) }).catch(() => {})
      })
    pump()
  }

  // ---------- Quick Dial ----------
  async function quickDial({ offerId, phone, id, name, source, label }) {
    const offer = getOffers().find((o) => sameId(o.id, offerId))
    if (!offer) return { ok: false, status: 'Failed', text: 'That offer no longer exists.' }
    if (!phone) return { ok: false, status: 'Failed', text: 'Enter a valid phone number.' }
    const isSitelink = source === 'sitelink' || String(id || '').startsWith('sl-')
    const sitelinkOff = isSitelink && getConfig().processSitelink === false
    if (!sitelinkOff && !hasToken()) return { ok: false, status: 'Failed', text: 'You have no active token. Buy a token to continue.' }
    if (id && (store.all().some((t) => sameId(t.id, id)) || wasDeleted(id))) {
      return { ok: false, status: 'Duplicate', text: 'This transaction was already received.' }
    }
    const realName = String(name || '').trim()
    const cleanName = realName && !/^m-pesa customer$/i.test(realName) ? realName : ''

    if (sitelinkOff) {
      const reason = 'SiteLink messages are switched off in Settings'
      const skipped = store.add(directTx(offer, phone, {
        tag: 'QD', source: 'sitelink', status: 'Skipped', ...(id ? { id: String(id) } : {}),
        ...(cleanName ? { name: cleanName } : {}), ...(label ? { label: String(label) } : {}),
        responses: [{ input: '-', text: reason }],
      }))
      emit('added', skipped)
      return { ok: false, status: 'Skipped', text: reason }
    }
    if (!running && !isSitelink) return { ok: false, status: 'Failed', text: 'Automation is stopped. Press Start, then try again.' }
    if (!bridge.createDirect) return { ok: false, status: 'Failed', text: 'Dialing only works on the phone.' }

    const txId = id ? String(id) : `QD-${now()}-${Math.random().toString(36).slice(2, 6)}`
    let r
    try {
      r = await bridge.createDirect({ id: txId, offerId: offer.id, phone, name: cleanName, source: source || 'quickdial', label: label ? String(label) : '' })
    } catch (e) {
      return { ok: false, status: 'Failed', text: String(e && e.message ? e.message : e) }
    }
    if (r === 'duplicate') return { ok: false, status: 'Duplicate', text: 'This transaction was already received.' }
    if (r !== 'ok') return { ok: false, status: 'Failed', text: String(r || 'The phone could not start it.').replace(/^error:\s*/, '') }
    if (!running) return { ok: false, status: 'Paused', text: 'Automation is stopped. The order is saved and will wait for Start.' }

    return new Promise((resolve) => {
      const startedAt = now()
      const timer = setInterval(() => {
        const cur = store.all().find((x) => x.id === txId)
        if (!cur || !['Completed', 'Failed', 'Scheduled', 'Skipped'].includes(cur.status)) {
          if (now() - startedAt > 6 * 60000) {
            clearInterval(timer)
            resolve({ ok: false, status: 'Pending', text: 'Still running. Check Recent transactions for the result.' })
          }
          return
        }
        clearInterval(timer)
        const last = (cur.responses || []).slice(-1)[0]
        const lastText = last && last.text ? String(last.text).trim() : ''
        if (cur.status === 'Completed') resolve({ ok: true, status: 'Completed', text: `${offer.name} was sent to ${phone}.` })
        else if (cur.status === 'Scheduled') resolve({ ok: false, status: 'Scheduled', text: 'The purchase failed. It was saved to try again tomorrow.' })
        else {
          const fb = store.all().find((x) => x.fallbackFromId === txId)
          resolve({ ok: false, status: 'Failed', text: (lastText || 'The purchase failed.') + (fb ? ` A fallback plan (${fb.offerName}) was queued.` : '') })
        }
      }, 2000)
    })
  }

  return {
    ingest,
    confirm,
    lateSms,
    markAwaiting,
    pump,
    tick,
    quickDial,
    offers: () => getOffers(),
    hold(on) { held = Boolean(on); if (bridge.hold) bridge.hold(held); if (!held) pump() },
    isBusy: () => working,
    on: onEvent,
    isRunning: () => running,
    start() { running = true; if (bridge.setRunning) bridge.setRunning(true); pump() },
    stop() { running = false; if (bridge.setRunning) bridge.setRunning(false) },
    pausedCount: () => store.list().filter((t) => t.status === 'Paused').length,
    releasePaused(choice) {
      store.list().filter((t) => t.status === 'Paused' && t.engine !== 'native').forEach((t) =>
        store.update(t.id, { status: choice === 'process' ? 'Pending' : 'Skipped' }))
      if (choice === 'process') pump()
    },
    // Works on ANY status. Native re-dials with the offer's current USSD.
    async retry(id) {
      const t = store.all().find((x) => sameId(x.id, id))
      if (!t) return
      if (bridge.retry && (await bridge.retry(id)) === 'ok') return
      if (bridge.adopt) await bridge.adopt({ ...t, status: 'Pending', scheduledFor: null }) // an old row native never had
    },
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
    async reschedule(id, at) {
      const t = store.all().find((x) => sameId(x.id, id))
      const r = bridge.reschedule ? await bridge.reschedule(id, at) : 'missing'
      if (r !== 'ok' && bridge.adopt && t) await bridge.adopt({ ...t, status: 'Scheduled', scheduledFor: at })
    },
    recover() {
      store.list().filter((t) => t.status === 'Processing' && t.engine !== 'native').forEach((t) =>
        store.update(t.id, {
          status: 'Failed',
          responses: [{ input: '-', text: 'The app closed while this was processing. Check your balance, then retry.' }],
        }))
    },
    remove(id) { store.remove(id) },
  }
}