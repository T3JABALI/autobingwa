import { registerPlugin } from '@capacitor/core'
import { supabase } from './supabase'
import { loadRows, loadCustomerRows, putCustomers, clearTx, clearCustomers, settled } from '../features/home/txDb'

const AutoBingwa = registerPlugin('AutoBingwa')
const PHONE_KEY = 'ab_phone_id'
const OWNER_KEY = 'ab_data_owner'
const TX_OWNER_KEY = 'ab_tx_owner' // whose transactions are on this phone
const LOCAL_ONLY = /^sb-|supabase|session|auth|secret|device|^ab:(user|role)$|^ab_(phone_id|data_owner|tx_owner)$/i

async function rpc(fn, args, ms = 60000) {
  const { data, error } = await supabase.rpc(fn, args).abortSignal(AbortSignal.timeout(ms))
  if (error) throw new Error(/abort|timeout|fetch/i.test(error.message)
    ? 'Network is too slow or offline. Try again.' : error.message)
  return data
}

function phoneId() {
  let id = localStorage.getItem(PHONE_KEY)
  if (!id) { id = crypto.randomUUID(); localStorage.setItem(PHONE_KEY, id) }
  return id
}

const sharedKeys = () => Object.keys(localStorage).filter((k) => !LOCAL_ONLY.test(k))

async function collect() {
  await settled()
  return {
    settings: Object.fromEntries(sharedKeys().map((k) => [k, localStorage.getItem(k)])),
    customers: await loadCustomerRows(),
    native: await AutoBingwa.moveExport(),
  }
}

const send = (data, logout) => rpc('save_state', { p_phone: phoneId(), p_data: data, p_logout: logout })

// Clears settings and customers. Transactions stay on this phone.
async function wipe() {
  await clearCustomers()
  sharedKeys().forEach((k) => localStorage.removeItem(k))
  localStorage.removeItem(OWNER_KEY)
  await AutoBingwa.moveImport({ chargesTotal: 0, dialed: '|' })
}

export async function claimPhone(userId) {
  const owner = localStorage.getItem(OWNER_KEY)
  const mine = owner === userId
  let data
  try {
    data = await rpc('claim_phone', { p_phone: phoneId() }, 15000)
  } catch (e) {
    if (mine && !/another phone/i.test(e.message)) return // no internet: carry on
    throw e
  }

  // A different account must never see the last one's transactions
  const txOwner = localStorage.getItem(TX_OWNER_KEY) || owner
  if (txOwner && txOwner !== userId) await clearTx()
  localStorage.setItem(TX_OWNER_KEY, userId)

  if (owner && !mine && !data) await wipe()

  if (!mine && data) {
    await wipe()
    Object.entries(data.settings).forEach(([k, v]) => localStorage.setItem(k, v))
    await putCustomers(data.customers)
    await AutoBingwa.moveImport(data.native)
    localStorage.setItem(OWNER_KEY, userId)
    window.location.reload()
    return new Promise(() => {}) // wait for the reload
  }
  localStorage.setItem(OWNER_KEY, userId)
  collect().then((d) => send(d, false)).catch(() => {}) // don't make login wait
}

export function startAutoBackup() {
  const run = () => collect().then((d) => send(d, false)).catch(() => {})
  const t = setInterval(run, 120000)
  document.addEventListener('visibilitychange', run)
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', run) }
}

export async function phoneLogout() {
  const open = (await loadRows()).filter((r) => ['Pending', 'Processing', 'Scheduled', 'Paused'].includes(r.status))
  if (open.length) throw new Error(`Finish or cancel ${open.length} open transaction(s) first.`)
  await send(await collect(), true)
  await AutoBingwa.signOutPhone()
  await wipe()
}

export async function rejectPhone(message) {
  sessionStorage.setItem('ab_auth_error', message)
  await supabase.auth.signOut({ scope: 'local' })
}