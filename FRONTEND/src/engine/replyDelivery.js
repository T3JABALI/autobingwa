import { TOKEN_API, deviceId } from './tokenPay.js'
import { getReplySettings } from './autoRepliesStore.js'

const headers = { 'Content-Type': 'application/json' }

// Credit, sender name and replies sent today (for the settings card)
export async function fetchReplyWallet() {
  const r = await fetch(`${TOKEN_API}/sms/wallet?deviceId=${encodeURIComponent(deviceId())}`)
  if (!r.ok) throw new Error('wallet')
  return r.json()
}

async function sendFromCredit(to, text) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 10000)
  try {
    const r = await fetch(TOKEN_API + '/sms/reply', {
      method: 'POST', headers, signal: ctl.signal,
      body: JSON.stringify({ deviceId: deviceId(), to, text }),
    })
    return r.ok
  } catch (e) {
    return false // offline or timed out
  } finally { clearTimeout(timer) }
}

// sendViaSim(to, text) is the function your engine already uses to send a reply from the SIM.
// Returns 'sim', 'credit', 'sim-fallback' or 'skipped'.
export async function deliverReply({ to, text, sendViaSim }) {
  const { via, fallback } = getReplySettings()
  if (via === 'credit') {
    if (await sendFromCredit(to, text)) return 'Auto reply sent (SMS credit)'
    if (fallback !== 'sim') return 'Auto reply not sent'
  }
  await sendViaSim(to, text)
  return 'Auto reply sent'
}