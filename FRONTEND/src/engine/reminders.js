import { readJson, writeJson } from './config.js'
import { isNative, AutoBingwa } from './native.js'
import { engineStatus } from './nativeSync.js'
import { getAirtimeBalance } from './balances.js'
export const REMINDERS_KEY = 'ab:reminders'
const DEFAULTS = {
  airtime: { on: false, threshold: '50' },
  tokens: { on: false, threshold: '20' },
  unlimited: { on: false, amount: '1', unit: 'days' },
  accessibility: { on: false },
  mode: 'both',      // both | ring | vibrate
  repeatMin: 30,     // ask again this often while the problem remains
}

// Runs once per phone: switches off alerts saved while they were on by default
function readSaved() {
  const s = readJson(REMINDERS_KEY, {}) || {}
  if (s.optIn) return s
  const n = {
    ...s,
    optIn: true,
    airtime: { ...s.airtime, on: false },
    tokens: { ...s.tokens, on: false },
    unlimited: { ...s.unlimited, on: false },
    accessibility: { ...s.accessibility, on: false },
  }
  writeJson(REMINDERS_KEY, n)
  return n
}

export function loadReminders() {
  const s = readSaved()
  return {
    ...DEFAULTS, ...s,
    airtime: { ...DEFAULTS.airtime, ...s.airtime },
    tokens: { ...DEFAULTS.tokens, ...s.tokens },
    unlimited: { ...DEFAULTS.unlimited, ...s.unlimited },
    accessibility: { ...DEFAULTS.accessibility, ...s.accessibility },
  }
}
export function saveReminders(r) { writeJson(REMINDERS_KEY, r); pushReminders() }

// Copies the settings and the latest airtime balance to the Android service, which does the checking
export async function pushReminders() {
  if (!isNative()) return
  try {
    const airtimeBalance = await readAirtime().catch(() => null)
    await AutoBingwa.saveReminders({ json: JSON.stringify({ ...loadReminders(), airtimeBalance }) })
  } catch (e) { console.error('AB reminders push', e) }
}

// The last airtime balance the app read from *144# (saved by balances.js)
export async function readAirtime() {
  const b = getAirtimeBalance()
  const v = b ? Number(b.value) : NaN
  return Number.isFinite(v) ? v : null
}

export function startReminderWatcher({ busy, onFire }) {
  if (isNative()) return { stop() {}, snooze() {} } // the Android service does the checking on the phone
  const last = {}
  let offCount = 0
  let dead = false

  async function breaches() {
    const r = loadReminders()
    const out = []
    if (r.airtime.on) {
      const a = await readAirtime().catch(() => null)
      if (typeof a === 'number' && !Number.isNaN(a) && a <= Number(r.airtime.threshold || 0)) {
        out.push({ key: 'airtime', title: a <= 0 ? 'Airtime is finished' : 'Airtime is running low',
          text: `Your airtime balance is KES ${a}. Top up so purchases keep going.` })
      }
    }
    if (r.tokens.on && isNative()) {
      const e = await engineStatus().catch(() => null)
      if (e && e.synced && !(e.unlimitedUntil > Date.now()) && Number(e.units) <= Number(r.tokens.threshold || 0)) {
        out.push({ key: 'tokens', title: Number(e.units) <= 0 ? 'Tokens are finished' : 'Tokens are running low',
          text: `You have ${e.units} tokens left. Buy more so payments keep being processed.` })
      }
    }
    if (r.accessibility.on && isNative()) {
      const s = await AutoBingwa.ussdServiceStatus().catch(() => null)
      if (s && s.enabled === false) offCount++
      else offCount = 0
      if (offCount >= 2) { // two readings in a row, so a brief restart does not trigger it
        out.push({ key: 'accessibility', title: 'Accessibility is off',
          text: 'USSD purchases cannot run. Switch the AutoBingwa accessibility service back on.' })
      }
    }
    return out
  }

  async function tick() {
    if (dead) return
    const r = loadReminders()
    const now = Date.now()
    const list = await breaches()
    const keys = list.map((b) => b.key)
    Object.keys(last).forEach((k) => { if (!keys.includes(k)) delete last[k] }) // fixed, so it can ring again next time
    if (busy()) return
    const due = list.find((b) => !last[b.key] || now - last[b.key] >= r.repeatMin * 60000)
    if (due) { last[due.key] = now; onFire(due) }
  }

  const first = setTimeout(tick, 8000)
  const timer = setInterval(tick, 30000)
  return {
    stop() { dead = true; clearTimeout(first); clearInterval(timer) },
    snooze(key, min) { last[key] = Date.now() + min * 60000 - loadReminders().repeatMin * 60000 },
  }
}