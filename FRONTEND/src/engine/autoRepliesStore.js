const KEY = 'autoreplies:list'

function readReplies() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(v) ? v : []
  } catch (e) {
    return []
  }
}

// <firstName>, <amount> ... are filled in. Unknown <words> are left as they are.
export function fillTemplate(text, data = {}) {
  return String(text || '').replace(/<(\w+)>/g, (m, k) => (data[k] !== undefined ? data[k] : m))
}

// trigger: success | recommended | failed | unavailable | paused | blacklisted
// A reply set for the exact amount wins over one for any amount.
export function findAutoReply(trigger, amount) {
  const list = readReplies().filter((r) => r.enabled && r.trigger === trigger)
  return (
    list.find((r) => Array.isArray(r.amounts) && r.amounts.includes(Number(amount))) ||
    list.find((r) => !r.amounts || !r.amounts.length) ||
    null
  )
}
const SET_KEY = 'autoreplies:settings'
// via: 'sim' | 'credit'     fallback (when credit cannot send): 'sim' | 'none'
export function getReplySettings() {
  try {
    const v = JSON.parse(localStorage.getItem(SET_KEY) || 'null')
    return { via: v && v.via === 'credit' ? 'credit' : 'sim', fallback: v && v.fallback === 'none' ? 'none' : 'sim' }
  } catch (e) { return { via: 'sim', fallback: 'sim' } }
}
export function saveReplySettings(s) {
  try { localStorage.setItem(SET_KEY, JSON.stringify(s)) } catch (e) { /* storage full */ }
}
const SEEN_KEY = 'autoreplies:seen'

// True only the first time this number pays. Call it for every payment, even when the reply is off.
export function firstTimeCustomer(phone) {
  const raw = String(phone || '')
  const id = raw.replace(/\D/g, '').slice(-9)
  if (raw.includes('*') || id.length < 9) return false // hidden or incomplete number
  try {
    const seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]')
    if (seen.includes(id)) return false
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, id]))
    return true
  } catch (e) {
    return false
  }
}