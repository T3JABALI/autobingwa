import { buildSignature, LEARN_PHONE } from './signature.js'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { loadConfig, savedContactName } from './config.js'
import {
  parseCommission, recordCommission, parseAirtimeBalance, setAirtimeBalance,
} from './balances.js'
import { classifyConfirmation } from './confirm.js'
import { splitUssd } from './ussdSteps.js'
import { loadUssd } from './ussdSettings.js'
import { subscribe, loadTransactions, updateTransaction } from '../features/home/dataStore.js'
export const AutoBingwa = registerPlugin('AutoBingwa')
export const isNative = () => Capacitor.isNativePlatform()

const fromMpesa = (sender) => /mpesa/i.test(String(sender || '').replace(/[^a-z]/gi, ''))

// Asks the user to allow SMS, phone and contacts access (only inside the Android app)
export async function askPermissions() {
  if (!isNative()) return null
  const have = await AutoBingwa.checkPermissions()
  if (have.sms === 'granted' && have.phone === 'granted' && have.contacts === 'granted') return have
  return AutoBingwa.requestPermissions()
}
export async function overlayGranted() {
  const r = await safe(() => AutoBingwa.overlayStatus())
  return Boolean(r && r.granted)
}
export const heartbeat = () => safe(() => AutoBingwa.heartbeat())
export const openOverlaySettings = () => safe(() => AutoBingwa.openOverlaySettings())
// Saves a customer to the phone's contacts as "Name Suffix"
export async function saveContact(name, phone) {
  if (!isNative() || !name || !phone) return false
  try {
    await AutoBingwa.saveContact({ name, phone })
    return true
  } catch (e) {
    console.error('AB saveContact', e)
    return false
  }
}

// Saves every recent customer with a full number to the phone's contacts, whichever engine handled the payment.
// A saved one is marked on its transaction (contactSaved), so it is never saved twice.
let savingContacts = false
let askedContacts = false
async function saveNewContacts() {
  if (savingContacts || !isNative()) return
  savingContacts = true
  try {
    const cfg = loadConfig()
    if (!cfg.autoSave) return
    const since = Date.now() - 48 * 3600000 // only recent customers, never the whole history
    const todo = loadTransactions().filter(
      (t) => t && t.phone && !t.blacklisted && !t.contactSaved && (t.createdAt || 0) >= since
    )
    if (!todo.length) return
    if (!askedContacts) {
      askedContacts = true
      await safe(() => askPermissions())
    }
    for (const t of todo) {
      const ok = await saveContact(savedContactName(t.name || t.phone, cfg), t.phone)
      if (ok) updateTransaction(t.id, { contactSaved: true })
    }
  } finally {
    savingContacts = false
  }
}

// The SIMs in the phone: [{ slot: 0, carrier: 'Safaricom' }, ...]
export async function getSims() {
  if (!isNative()) return []
  const res = await AutoBingwa.getSims()
  return res.sims || []
}
// Every contact saved on the phone: [{ name, phone }]
export async function listContacts() {
  if (!isNative()) return []
  const res = await AutoBingwa.listContacts()
  return res.contacts || []
}
// Dials *144# on the chosen SIM (slot 0 = SIM 1, slot 1 = SIM 2) with no popup, and saves the balance
export async function refreshAirtime(slot) {
  if (!isNative()) throw new Error('Airtime can only be checked inside the Android app')
  const simNo = slot === 1 ? 2 : 1
  let res
  try {
    res = await AutoBingwa.runUssd({ code: '*144#', slot })
  } catch (e) {
    console.error('AB airtime dial', e)
    throw new Error(`The phone could not run *144# on SIM ${simNo}: ${e && e.message ? e.message : e}`)
  }
  console.log('AB airtime raw', JSON.stringify(res))
  const shown = String((res && res.text) || '').trim()
  const value = parseAirtimeBalance(shown)
  if (value === null) {
    throw new Error(
      shown
        ? `Could not find the balance in the answer: ${shown}`
        : `*144# was sent on SIM ${simNo} but the app did not receive the answer. Check that this is the Safaricom SIM and that the AutoBingwa accessibility service is on.`
    )
  }
  setAirtimeBalance(value, slot)
  return value
}

// Sends an SMS from the chosen SIM (slot 0 = SIM 1, slot 1 = SIM 2)
export async function sendSms({ to, text, slot = 0 }) {
  if (!isNative()) throw new Error('SMS can only be sent inside the Android app')
  return AutoBingwa.sendSms({ to, text, slot })
}

// Runs an offer's full USSD path. Returns { status, ok, responses }.
// express = true: the whole code goes out in one request, no dialog
export async function runFlow({
  ussd, phone, slot = 0, express = true, sig = null, stepTimeoutMs = 20000, keyDelayMs = 80, totalTimeoutMs = 90000,
}) {
  if (!isNative()) throw new Error('USSD can only run inside the Android app')
  const s = splitUssd(ussd, phone)
  if (!s) throw new Error('This offer has no USSD code')
   const u = loadUssd()
  await applyUssdSettings(u) // the USSD Settings page decides the timings
  const res = await AutoBingwa.runUssdFlow({
    first: s.first, steps: s.steps, slot, express, sig: sig || undefined,
    stepTimeoutMs: u.advancedTimeoutSec * 1000,
    keyDelayMs: u.keyInputDelayMs,
    totalTimeoutMs: express ? u.expressTimeoutSec * 1000 : totalTimeoutMs,
  })
  console.log('AB flow', JSON.stringify(res))
  return { status: res.status, ok: res.status === 'complete', responses: res.responses || [], message: res.message }
}

// Learns an offer's signature. Dials every step EXCEPT the last one (the purchase), so nothing is bought.
// Returns { signature, screens } so the window can show what was found on each step.
export async function learnSignature({ ussd, slot = 0 }) {
  if (!isNative()) throw new Error('Learning only works inside the Android app')
  const s = splitUssd(ussd, LEARN_PHONE)
  if (!s || !s.steps || !s.steps.length) throw new Error('This USSD has no steps to learn')
  const all = s.steps.map(String)
  const res = await AutoBingwa.runUssdFlow({
    first: s.first, steps: all.slice(0, -1), slot, express: false, learn: true,
    stepTimeoutMs: 20000, keyDelayMs: 80, totalTimeoutMs: 90000,
  })
  // "Dialing *444# on SIM 2" is a progress message, not a menu
  const screens = (res.responses || []).map((r) => r.text).filter((t) => !/^\s*dialing\s+\*/i.test(t))
  console.log('AB learn', JSON.stringify(res))
  if (res.status && res.status !== 'complete') {
    throw new Error(res.message || `Learning stopped (${res.status}). ${screens[screens.length - 1] || ''}`)
  }
  if (screens.length < all.length) {
    throw new Error(res.message || `The menu ended early at step ${screens.length}: ${screens[screens.length - 1] || 'no screen'}`)
  }
  return { signature: buildSignature(screens, all), screens }
}

export async function ussdServiceEnabled() {
  if (!isNative()) return false
  return Boolean((await AutoBingwa.ussdServiceStatus()).enabled)
}

export const openAccessibilitySettings = () => AutoBingwa.openAccessibilitySettings()

// ---- Setup helpers, keep-alive and phone notifications ----
const safe = async (fn) => {
  if (!isNative()) return null
  try { return await fn() } catch (e) { console.error('AB native', e); return null }
}
export const openAppInfo = () => safe(() => AutoBingwa.openAppInfo())
export const applyUssdSettings = (u) => safe(() => AutoBingwa.setUssdSettings(u || loadUssd()))
export const deviceInfo = () => safe(() => AutoBingwa.deviceInfo())
export async function batteryExempt() {
  const r = await safe(() => AutoBingwa.batteryStatus())
  return Boolean(r && r.exempt)
}
export const requestBatteryExemption = () => safe(() => AutoBingwa.requestBatteryExemption())
export const requestNotifications = () => safe(() => AutoBingwa.requestNotifications())
export const setKeepAlive = (on) => safe(() => (on ? AutoBingwa.startKeepAlive() : AutoBingwa.stopKeepAlive()))
export const phoneAlert = (kind, title, text) => safe(() => AutoBingwa.phoneAlert({ kind, title, text }))
export async function restrictedStatus() {
  const r = await safe(() => AutoBingwa.restrictedStatus())
  return Boolean(r && r.blocked)
}

// Other accessibility apps that can click or close the USSD dialog.
// Returns { apps: [{ package, label }], ours: boolean }. Empty until the Java side adds accessibilityConflicts.
export async function accessibilityConflicts() {
  const r = await safe(() => AutoBingwa.accessibilityConflicts())
  return r || { apps: [], ours: false }
}

// Every saved SMS is handed on, then marked as done
export function startSmsBridge(engine) {
  if (!isNative()) return
  applyUssdSettings()
    // Customers are saved to the contacts whichever engine handled the payment
  saveNewContacts()
  subscribe(saveNewContacts)
  setInterval(saveNewContacts, 20000)

  let busy = false
  let again = false
  const failures = new Map()

  async function drainOnce() {
    const { items } = await AutoBingwa.peekSms()
    if (!items.length) return
    // If this fails the pass stops and tries again in 5 seconds. Never guess who owns a payment.
    const own = await AutoBingwa.nativeOwner()
        const cloud = await safe(() => AutoBingwa.cloudStatus())
    const isReader = Boolean(cloud && cloud.role === 'reader')
    const done = []
    for (const m of items) {
      try {
        console.log('AB sms from', m.sender)
        const total = parseCommission(m.body)
        const isPayment = /^[A-Z0-9]{10}\s+Confirmed/i.test(String(m.body).trim())
        const conf = isPayment ? null : classifyConfirmation(m.body)
        if (total !== null) {
          const added = recordCommission(m.id, total, m.time)
          console.log('AB commission', total, added ? 'saved' : 'already saved')
        }
        if (conf) {
          const used = engine.confirm({ ...conf, text: m.body })
          console.log('AB confirmation', conf.status, used ? 'used' : 'no transaction waiting')
        } else if (!isPayment && total === null && engine.lateSms(m.body)) {
          console.log('AB second response used')
        } else if (total === null && fromMpesa(m.sender)) {
          if (isReader) console.log('AB reader phone: payment goes to the cloud, not dialed here')
          else if (own.owner && m.time >= own.since) console.log('AB the background engine owns this payment')
          else engine.ingest({ body: m.body, time: m.time })
        }
        done.push(m.id)
      } catch (err) {
        // Not acknowledged, so it comes back on the next pass.
        // After 3 failures give up, so one bad message cannot block the rest.
        const n = (failures.get(m.id) || 0) + 1
        failures.set(m.id, n)
        console.error('AB ingest failed', n, err)
        if (n >= 60) done.push(m.id)
      }
    }
    if (done.length) await AutoBingwa.ackSms({ ids: done })
  }

  // If a signal arrives while a pass is running, run again afterwards instead of dropping it
  async function drain() {
    if (busy) { again = true; return }
    busy = true
    try {
      do {
        again = false
        await drainOnce()
      } while (again)
    } catch (e) {
      console.error('SMS bridge', e)
    } finally {
      busy = false
    }
  }

  const catchUp = () => safe(() => AutoBingwa.scanInbox())
  AutoBingwa.addListener('smsStored', drain)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { catchUp(); drain(); saveNewContacts() }
  })
  setInterval(drain, 5000) // safety net in case a signal is ever missed
  catchUp()
  drain()
}