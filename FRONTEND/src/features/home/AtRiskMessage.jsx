import { useEffect, useMemo, useState } from 'react'
import { deviceId, TOKEN_API } from '../../engine/tokenPay.js'

const DAY = 86400000
const OPT_OUT_LEN = 10 // same as the SMS page and the server
const SIM_MAX = 50     // numbers one "own SIM" message can hold
const API = TOKEN_API.replace(/\/$/, '')

const cleanPhone = (raw) => {
  const m = String(raw).replace(/\D/g, '').match(/^(?:254|0)?([17]\d{8})$/)
  return m ? '254' + m[1] : null
}
function smsParts(text) {
  if (!text) return 0
  const len = text.length + OPT_OUT_LEN
  const uni = /[^\x00-\x7F]/.test(text)
  const one = uni ? 70 : 160
  const multi = uni ? 67 : 153
  return len <= one ? 1 : Math.ceil(len / multi)
}
async function call(path, body) {
  let r
  try {
    r = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch { throw new Error('The connection was lost. If the message was already sent, check your SMS credit before sending again.') }
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.')
  return d
}

export default function AtRiskMessage({ rows, now }) {
  const [open, setOpen] = useState(false)
  const [sel, setSel] = useState('all')
  const [method, setMethod] = useState('credit') // credit | sim
  const [text, setText] = useState('')
  const [credit, setCredit] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const days = (c) => Math.floor((now - c.last) / DAY)
  const withPhone = useMemo(() => rows.filter((c) => cleanPhone(c.phone)), [rows])

  // Categories follow the size of the list: a short list only gets "All"
  const groups = useMemo(() => {
    const g = [['all', 'All', withPhone]]
    if (withPhone.length >= 6) {
      g.push(['d14', 'Quiet 8 to 14 days', withPhone.filter((c) => days(c) >= 8 && days(c) <= 14)])
      g.push(['d30', 'Quiet 15 to 30 days', withPhone.filter((c) => days(c) > 14 && days(c) <= 30)])
      g.push(['old', 'Over 30 days', withPhone.filter((c) => days(c) > 30)])
      if (withPhone.length >= 20) g.push(['top', 'Top 10 spenders', [...withPhone].sort((a, b) => b.total - a.total).slice(0, 10)])
    }
    return g.filter(([k, , list]) => k === 'all' || list.length > 0)
  }, [withPhone, now])

  const chosen = (groups.find((g) => g[0] === sel) || groups[0])[2]
  const numbers = [...new Set(chosen.map((c) => cleanPhone(c.phone)))]
  const clean = text.trim()
  const parts = smsParts(clean)
  const need = parts * numbers.length
  const short = credit === null ? 0 : Math.max(0, need - credit)

  useEffect(() => {
    if (!open || method !== 'credit') return
    call(`/sms/wallet?deviceId=${encodeURIComponent(deviceId())}`).then((d) => setCredit(d.credit)).catch(() => {})
  }, [open, method])

  const blocker = !numbers.length ? 'No customers with a phone number here.'
    : !clean ? 'Write your message first.'
    : method === 'sim' && numbers.length > SIM_MAX ? `Your own SIM can message ${SIM_MAX} people at a time. Pick a smaller group, or use SMS credit.`
    : method === 'credit' && short > 0 ? `You need ${short.toLocaleString('en-KE')} more SMS credit.` : ''

  async function send() {
    setErr(''); setMsg('')
    if (method === 'sim') {
      const to = numbers.map((p) => '+' + p).join(',')
      window.location.href = `sms:${to}?body=${encodeURIComponent(clean)}`
      return
    }
    setBusy(true)
    try {
      const r = await call('/sms/send', { deviceId: deviceId(), text: clean, to: numbers })
      setCredit(r.credit)
      setMsg(r.queued
        ? `Sending to ${r.count.toLocaleString('en-KE')} customers in the background.`
        : `Sent to ${r.sent.toLocaleString('en-KE')} customers.${r.failed ? ` ${r.failed} were refused and their credit was returned.` : ''}`)
      setText('')
    } catch (e) { setErr(e.message) }
    finally { setBusy(false) }
  }

  if (!rows.length) return null
  if (!open) {
    return <button className="cu-msg-open" onClick={() => setOpen(true)}>Message these customers</button>
  }

  return (
    <div className="cu-msg">
      <h3 className="cu-msg-title">Message customers</h3>

      <p className="cu-msg-label">Who</p>
      <div className="cu-msg-chips">
        {groups.map(([k, label, list]) => (
          <button key={k} className={`cu-msg-chip ${sel === k ? 'on' : ''}`} onClick={() => setSel(k)}>
            {label} <em>{list.length.toLocaleString('en-KE')}</em>
          </button>
        ))}
      </div>
      {rows.length > withPhone.length && (
        <p className="cu-msg-note">{rows.length - withPhone.length} without a saved number are left out.</p>
      )}

      <p className="cu-msg-label">Send with</p>
      <div className="cu-msg-seg">
        <button className={method === 'credit' ? 'on' : ''} onClick={() => setMethod('credit')}>SMS credit</button>
        <button className={method === 'sim' ? 'on' : ''} onClick={() => setMethod('sim')}>My own SIM</button>
      </div>

      <textarea
        className="cu-msg-area" rows={4} value={text} maxLength={640}
        onChange={(e) => setText(e.target.value)}
        placeholder="e.g. We miss you! Buy 1GB today for KES 19."
      />

      {method === 'credit' ? (
        <p className={`cu-msg-info ${short > 0 ? 'bad' : ''}`}>
          {numbers.length.toLocaleString('en-KE')} customers × {parts || 0} SMS = {need.toLocaleString('en-KE')} SMS
          {credit !== null && ` · your credit ${credit.toLocaleString('en-KE')}`}
        </p>
      ) : (
        <p className="cu-msg-info">
          This opens your messaging app with the numbers and text filled in. You press send there, and your SIM's airtime or bundle is used.
        </p>
      )}

      {blocker && <p className="cu-msg-err">{blocker}</p>}
      {err && <p className="cu-msg-err">{err}</p>}
      {msg && <p className="cu-msg-ok">{msg}</p>}

      <button className="cu-msg-btn" disabled={!!blocker || busy} onClick={send}>
        {busy ? 'Sending…' : method === 'sim' ? 'Open messages' : `Send to ${numbers.length.toLocaleString('en-KE')}`}
      </button>
      <button className="cu-msg-btn ghost" onClick={() => setOpen(false)}>Close</button>
    </div>
  )
}