// Balances: airtime balance, airtime used per day, and commission (this week and per day).
// Everything is stored on the phone. Each day is keyed by the device date, so "today" restarts at midnight.
const COMM_KEY = 'ab:commission:snaps'
const USED_KEY = 'ab:airtime:used'
const BAL_KEY = 'ab:airtime:balance'
const ADJ_KEY = 'ab:commission:adjust'
function read(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null')
    return v === null ? fallback : v
  } catch (e) {
    return fallback
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch (e) {
    console.error('Could not save ' + key, e)
    return false
  }
}

// Tells open screens to redraw
function changed() {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('ab-balances'))
  } catch (e) {
    // nothing to do
  }
}

const toNumber = (s) => Number(String(s).replace(/,/g, ''))
const round2 = (n) => Math.round(n * 100) / 100

export function dayKey(ts = Date.now()) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function startOfDay(ts = Date.now()) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// The chart runs Sun to Sat, so a week starts on Sunday at midnight
export function startOfWeek(ts = Date.now()) {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - d.getDay())
  return d.getTime()
}

// ---------- Airtime balance (read from *144#) ----------
export function parseAirtimeBalance(text) {
  const t = String(text || '')
  // "Airtime Bal: 4081.00KSH." (amount first), or "Airtime balance is Ksh 1,250" (currency first)
  let m = t.match(/bal(?:ance)?[^0-9]{0,20}([\d,]+(?:\.\d+)?)\s*(?:ksh|kes)/i)
  if (!m) m = t.match(/(?:airtime|balance|bal)[^0-9]{0,40}(?:ksh|kes)\.?\s*([\d,]+(?:\.\d+)?)/i)
  if (!m) m = t.match(/([\d,]+(?:\.\d+)?)\s*(?:ksh|kes)/i)
  if (!m) m = t.match(/(?:ksh|kes)\.?\s*([\d,]+(?:\.\d+)?)/i)
  return m ? toNumber(m[1]) : null
}

export function setAirtimeBalance(value, slot, time = Date.now()) {
  write(BAL_KEY, { value: Number(value), slot, t: time })
  changed()
}

export function getAirtimeBalance() {
  return read(BAL_KEY, null)
}

// ---------- Airtime used (adds up every completed transaction, per day) ----------
export function addAirtimeUsed(amount, time = Date.now()) {
  const a = Number(amount) || 0
  if (a <= 0) return
  const ledger = read(USED_KEY, {})
  const k = dayKey(time)
  ledger[k] = round2((ledger[k] || 0) + a)
  const keys = Object.keys(ledger).sort()
  while (keys.length > 60) delete ledger[keys.shift()]
  write(USED_KEY, ledger)
  changed()
}

export function airtimeUsedToday(now = Date.now()) {
  return read(USED_KEY, {})[dayKey(now)] || 0
}

// ---------- Commission ----------
// Safaricom's message says: "... Total commission this week is Ksh.61.00"
export function parseCommission(text) {
  const m = String(text || '').match(/total\s+commission\s+this\s+week\s+is\s+(?:ksh|kes)\.?\s*([\d,]+(?:\.\d+)?)/i)
  return m ? toNumber(m[1]) : null
}

// Keeps every message of the current week. Older days are squeezed to one message per day
// (that day's last total), which gives the same daily values in almost no space. No limit on days.
function compact(snaps, now) {
  const ws = startOfWeek(now)
  const olderDays = new Map()
  const thisWeek = []
  for (const s of snaps) {
    if (s.t >= ws) thisWeek.push(s)
    else olderDays.set(dayKey(s.t), s)
  }
  return [...olderDays.values(), ...thisWeek]
}

// A repeated message is ignored.
export function recordCommission(id, total, time = Date.now()) {
  const snaps = read(COMM_KEY, [])
  if (snaps.some((s) => s.id === id)) return false
  snaps.push({ id, t: Number(time) || Date.now(), total: Number(total) })
  snaps.sort((a, b) => a.t - b.t)
  write(COMM_KEY, compact(snaps, Date.now()))
  changed()
  return true
}

export function commissionThisWeek(now = Date.now()) {
  const snaps = read(COMM_KEY, [])
  const last = snaps[snaps.length - 1]
  return last && last.t >= startOfWeek(now) ? last.total : 0
}

// Seven values, Sun to Sat. A day's value is how much the weekly total grew that day.
// Days that have not happened yet are null, so the chart stops at today.
export function commissionByDay(now = Date.now()) {
  const snaps = read(COMM_KEY, [])
  const ws = startOfWeek(now)
  const today = new Date(now).getDay()
  const values = [0, 0, 0, 0, 0, 0, 0]

  // Weekday (0-6) of the first message ever stored. If it was in an earlier week, start at Sunday (0).
  const firstT = snaps.length ? snaps[0].t : null
  const startIdx = firstT !== null && firstT >= ws ? new Date(firstT).getDay() : 0

  let prev = null
  for (const s of snaps) {
    let delta
    if (!prev) delta = 0                                              // first message: the tally starts here, earlier earnings are not counted
    else if (startOfWeek(prev.t) !== startOfWeek(s.t)) delta = new Date(s.t).getDay() === 0 ? s.total : 0  // a new week began
    else if (s.total >= prev.total) delta = s.total - prev.total  // normal growth
    else if (dayKey(s.t) > dayKey(prev.t)) delta = s.total        // total fell on a later day: week reset
    else continue                                                 // total fell on the same day: stale message, ignore it
    prev = s
    if (s.t >= ws && s.t < ws + 7 * 86400000) values[new Date(s.t).getDay()] += delta
  }
  const adj = read(ADJ_KEY, {})
  for (let i = 0; i < 7; i++) {
    const d = new Date(ws)
    d.setDate(d.getDate() + i)
    values[i] += Number(adj[dayKey(d.getTime())]) || 0
  }
  return { values: values.map((v, i) => (i < startIdx || i > today ? null : round2(v))), today }
}
// One-time repair: gives the week's missing commission back to the day it was lost on
// One-time cleanup: removes the old "healing" amounts that put the whole week's total on one day
export function healCommissionWeek(now = Date.now()) {
  const ws = startOfWeek(now)
  const flag = 'ab:commission:unhealed:' + dayKey(ws)
  try {
    if (localStorage.getItem(flag)) return
    const adj = read(ADJ_KEY, {})
    let touched = false
    for (let i = 0; i < 7; i++) {
      const d = new Date(ws)
      d.setDate(d.getDate() + i)
      const k = dayKey(d.getTime())
      if (adj[k]) { delete adj[k]; touched = true }
    }
    if (touched) write(ADJ_KEY, adj)
    localStorage.setItem(flag, '1')
    changed()
  } catch (e) {
    console.error('heal commission', e)
  }
}