import { useEffect, useMemo, useState } from 'react'
import { useBackHandler } from '../ui/useBack.js'
import './sms.css'
import { deviceId, TOKEN_API } from '../../engine/tokenPay.js'
import { loadContacts } from '../../engine/contactsStore.js'
/* ================= Things you may want to change ================= */
const SHARED_SENDER = 'HYBRIX-PRIM'  // shown on screen only; the server decides the real sender
const OWN_SENDER_FEE = 7000
const CONTACT_PHONE = '254797411114' // customers reach you here after paying    // price of a customer's own sender name (KES)
const OPT_OUT_LEN = 10               // must match the server
const MIN_BUY = 100                  // smallest credit purchase
const PACKS = [200, 500, 1000, 5000]
const TIERS = [{ from: MIN_BUY, price: 0.4 }]

/* ================= Backend ================= */
// The server address: same variable the token payments use
const API = TOKEN_API.replace(/\/$/, '')
const getDeviceId = () => deviceId()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function call(path, opts = {}) {
  const { body, ...rest } = opts
  let r
  try {
    r = await fetch(API + path, { ...rest, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  } catch { throw new Error('The connection was lost. If the message was already sent, your credit and history will update shortly. Reopen this page to check before sending again.') }
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.')
  return d
}
async function waitPaid(id) {
  for (let i = 0; i < 40; i++) { // about 2 minutes
    await wait(3000)
    const s = await call(`/sms/buy/status/${id}?deviceId=${encodeURIComponent(getDeviceId())}`)
    if (s.status === 'paid') return
    if (s.status !== 'pending') throw new Error(s.message || (s.status === 'cancelled' ? 'You cancelled the payment.' : 'Payment did not go through.'))
  }
  throw new Error('We have not seen the payment yet. If money was taken, your credit will appear on its own shortly.')
}
const smsApi = {
  wallet: () => call(`/sms/wallet?deviceId=${encodeURIComponent(getDeviceId())}`),
  async pay({ phone, sms }) {
    const r = await call('/sms/buy/start', { method: 'POST', body: { deviceId: getDeviceId(), phone, sms } })
    await waitPaid(r.paymentId)
  },
  async paySender({ phone, names, business }) {
    const r = await call('/sms/sender/start', { method: 'POST', body: { deviceId: getDeviceId(), phone, names, business } })
    await waitPaid(r.paymentId)
  },
  send: ({ text, to }) => call('/sms/send', { method: 'POST', body: { deviceId: getDeviceId(), text, to } }),
}

// Your customer book. Replace the body with a read from your real contacts/clients data.
function loadCustomers() {
  return loadContacts()
    .map((c) => ({ name: c.name || 'Customer', phone: cleanPhone(c.phone) }))
    .filter((c) => c.phone)
}

/* ================= Helpers ================= */
function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback } catch { return fallback }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage full */ }
}
// Fisher-Yates shuffle: returns a new, randomly ordered copy
function shuffle(arr) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
function cleanPhone(raw) {
  const m = String(raw).replace(/\D/g, '').match(/^(?:254|0)?([17]\d{8})$/)
  return m ? '254' + m[1] : null
}
const show = (p) => '0' + p.slice(3)
const rateFor = (n) => { let r = TIERS[0].price; TIERS.forEach((t) => { if (n >= t.from) r = t.price }); return r }
const costFor = (n) => Math.ceil(Math.round(n * rateFor(n) * 100) / 100)
function smsParts(text) {
  if (!text) return 0
  const len = text.length + OPT_OUT_LEN
  const uni = /[^\x00-\x7F]/.test(text)
  const one = uni ? 70 : 160
  const multi = uni ? 67 : 153
  return len <= one ? 1 : Math.ceil(len / multi)
}
const NAME_OK = /^[A-Za-z0-9]{3,11}$/
const MAX_TO = 100000 // must match the server
const when = (t) => new Date(t).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const P = {
  back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M18 6L6 18',
  send: 'M21 3L10 14M21 3l-7 18-4-7-7-4z', check: 'M5 12l5 5L20 6', next: 'M9 6l6 6-6 6',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M17 14.2c2.6.2 4.5 2 4.5 4.8M16 4.2a3 3 0 0 1 0 5.6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  shield: 'M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z',
}
const Ic = ({ d, size = 20 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2.2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
)

function Bubble({ sender, text }) {
  return (
    <div className="sm-bubble">
      <small>{sender}</small>
      <p>{text || 'Your message will appear here as customers see it.'}</p>
      <em>+ short stop-reply line added automatically</em>
    </div>
  )
}
function ContactUs({ business, name }) {
  const msg = name
    ? `Hello, I have paid for the sender name ${name}${business ? ` (${business})` : ''}.`
    : 'Hello, I need help with my own sender name.'
  return (
    <div className="sm-contact">
      <p className="sm-hint center">Paid or need help? Contact us on <b>{show(CONTACT_PHONE)}</b></p>
      <div className="sm-two">
        <a className="sm-btn" href={`tel:+${CONTACT_PHONE}`}>Call</a>
        <a className="sm-btn ghost" target="_blank" rel="noopener noreferrer"
          href={`https://wa.me/${CONTACT_PHONE}?text=${encodeURIComponent(msg)}`}>WhatsApp</a>
      </div>
    </div>
  )
}
function Sheet({ title, onClose, children }) {
  return (
    <div className="sm-back" onClick={onClose}>
      <div className="sm-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="sm-grip" />
        <div className="sm-sheet-head">
          <h3>{title}</h3>
          <button className="sm-round sm" onClick={onClose} aria-label="Close"><Ic d={P.close} size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

/* ================= Buy credit ================= */
function BuySheet({ onClose, onPaid }) {
  const [mode, setMode] = useState('sms')
  const [val, setVal] = useState('500')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const num = Number(val) || 0
  let sms = num
  if (mode === 'kes') {
    sms = Math.floor(num / TIERS[0].price)
    while (sms > 0 && costFor(sms) > num) sms--
  }
  const amount = costFor(sms)
  const p = cleanPhone(phone)
  const ready = sms >= MIN_BUY && p && !busy

  async function pay() {
    setBusy(true); setErr('')
    try {
      await smsApi.pay({ phone: p, sms })
      onPaid(sms)
    } catch (e) { setErr(e.message || 'Payment did not go through.') }
    finally { setBusy(false) }
  }

  return (
    <Sheet title="Top up SMS credit" onClose={onClose}>
      <p className="sm-lead">Buy as much as you need. Each credit delivers one text to one phone.</p>
      <div className="sm-packs">
        {PACKS.map((k) => (
          <button key={k} className={`sm-pack ${mode === 'sms' && num === k ? 'on' : ''}`}
            onClick={() => { setMode('sms'); setVal(String(k)) }}>
            {mode === 'sms' && num === k && <Ic d={P.check} size={15} />} {k.toLocaleString('en-KE')}
          </button>
        ))}
      </div>
      <div className="sm-seg">
        <button className={mode === 'sms' ? 'on' : ''} onClick={() => { setMode('sms'); setVal(String(sms || '')) }}>I know the SMS</button>
        <button className={mode === 'kes' ? 'on' : ''} onClick={() => { setMode('kes'); setVal(String(amount || '')) }}>I know the KES</button>
      </div>
      <label className="sm-field">
        <span>{mode === 'sms' ? 'Number of SMS' : 'Amount to spend (KES)'}</span>
        <input inputMode="numeric" value={val} onChange={(e) => setVal(e.target.value.replace(/\D/g, ''))} />
      </label>
      <p className={`sm-hint ${sms > 0 && sms < MIN_BUY ? 'bad' : ''}`}>Smallest purchase is {MIN_BUY} SMS.</p>
      <div className="sm-total">
        <div><small>You get</small><b>{sms.toLocaleString('en-KE')} SMS</b></div>
        <div><small>You pay</small><b className="g">KES {amount.toLocaleString('en-KE')}</b></div>
        <div><small>Rate</small><b>KES {rateFor(sms).toFixed(2)}</b></div>
      </div>
      {TIERS.length > 1 && (
        <ul className="sm-tiers">
          {TIERS.map((t) => <li key={t.from}><span>From {t.from.toLocaleString('en-KE')} SMS</span><b>KES {t.price.toFixed(2)}</b></li>)}
        </ul>
      )}
      <label className="sm-field">
        <span>M-Pesa number to pay with</span>
        <input inputMode="tel" placeholder="07XXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </label>
      {err && <p className="sm-err">{err}</p>}
      <button className="sm-btn wide" disabled={!ready} onClick={pay}>
        {busy ? 'Check your phone for the M-Pesa prompt…' : `Pay KES ${amount.toLocaleString('en-KE')}`}
      </button>
    
    </Sheet>
  )
}

/* ================= Own sender name ================= */
function SenderSheet({ onClose, onPaid }) {
  const [f, setF] = useState({ n1: '', n2: '', n3: '', biz: '', phone: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const set = (k, v) => setF((s) => ({ ...s, [k]: k.startsWith('n') ? v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11) : v }))

  const okMain = NAME_OK.test(f.n1)
  const okAlt = (!f.n2 || NAME_OK.test(f.n2)) && (!f.n3 || NAME_OK.test(f.n3))
  const p = cleanPhone(f.phone)
  const ready = okMain && okAlt && f.biz.trim().length >= 3 && p && !busy

  async function pay() {
    setBusy(true); setErr('')
    try {
      await smsApi.paySender({ phone: p, names: [f.n1, f.n2, f.n3].filter(Boolean), business: f.biz.trim() })
      onPaid({ name: f.n1, backups: [f.n2, f.n3].filter(Boolean), business: f.biz.trim(), phone: p, status: 'Submitted', at: Date.now() })
    } catch (e) { setErr(e.message || 'Payment did not go through.') }
    finally { setBusy(false) }
  }

  return (
    <Sheet title="Get your own sender name" onClose={onClose}>
      <p className="sm-lead">
        Stop sending as {SHARED_SENDER}. Your customers will see your business name on every promo and receipt.
        The one-time fee is KES {OWN_SENDER_FEE.toLocaleString('en-KE')} and approval usually takes 1 to 2 weeks.
      </p>
      <div className="sm-tagprev">
        <div><small>Today</small><b>{SHARED_SENDER}</b></div>
        <Ic d={P.next} />
        <div><small>After approval</small><b className="g">{f.n1 || 'YOURNAME'}</b></div>
      </div>
      <ul className="sm-rules">
        <li>3 to 11 letters or numbers, no spaces or symbols.</li>
        <li>It should clearly match your business or brand.</li>
        <li>Add up to two backup names in case your first pick is declined.</li>
      </ul>
      <label className="sm-field"><span>Your first choice</span>
        <input value={f.n1} onChange={(e) => set('n1', e.target.value)} placeholder="e.g. AUTOBINGWA" /></label>
      <div className="sm-two">
        <label className="sm-field"><span>Backup 1 (optional)</span>
          <input value={f.n2} onChange={(e) => set('n2', e.target.value)} /></label>
        <label className="sm-field"><span>Backup 2 (optional)</span>
          <input value={f.n3} onChange={(e) => set('n3', e.target.value)} /></label>
      </div>
      <label className="sm-field"><span>Business name, as registered</span>
        <input value={f.biz} onChange={(e) => set('biz', e.target.value)} /></label>
      <label className="sm-field"><span>M-Pesa number to pay with</span>
        <input inputMode="tel" placeholder="07XXXXXXXX" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></label>
      {err && <p className="sm-err">{err}</p>}
      <button className="sm-btn wide" disabled={!ready} onClick={pay}>
        {busy ? 'Check your phone for the M-Pesa prompt…' : `Pay KES ${OWN_SENDER_FEE.toLocaleString('en-KE')}`}
      </button>
            <ContactUs />

    </Sheet>
  )
}

/* ================= The page ================= */
export default function SmsCustomersPage({ onBack }) {
  const [credit, setCredit] = useState(() => Number(read('ab-sms-credit', 0)) || 0)
  const [history, setHistory] = useState(() => read('ab-sms-history', []))
  const [req, setReq] = useState(() => read('ab-sms-sender-req', null))
  const [view, setView] = useState('home') // home | compose | pick
  const [sheet, setSheet] = useState(null) // buy | sender | confirm
  const [note, setNote] = useState('')
  const [text, setText] = useState('')
  const [picked, setPicked] = useState([])
  const [pasted, setPasted] = useState('')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const book = useMemo(loadCustomers, [])
const [order, setOrder] = useState(() => shuffle(book)) // order shown on the Choose customers page
  useEffect(() => write('ab-sms-credit', credit), [credit])
  useEffect(() => write('ab-sms-history', history), [history])
  useEffect(() => write('ab-sms-sender-req', req), [req])
  async function refresh() {
    try {
      const d = await smsApi.wallet()
      setCredit(d.credit); setHistory(d.history); setReq(d.request)
    } catch { /* offline: keep what is on screen */ }
  }
  useEffect(() => { refresh() }, [])
  useEffect(() => {
    if (!note) return undefined
    const t = setTimeout(() => setNote(''), 4500)
    return () => clearTimeout(t)
  }, [note])

  // Phone back button: close the sheet first, then step back through the screens
  useBackHandler(() => {
    if (sheet) { setSheet(null); return }
    if (view === 'pick') { setView('compose'); return }
    if (view === 'compose') { setView('home'); return }
    onBack()
  })

  const sender = req && req.status === 'Approved' ? req.name : SHARED_SENDER
  const recipients = useMemo(() => {
    const set = new Set(picked)
    let bad = 0
    pasted.split(/[\s,;]+/).filter(Boolean).forEach((x) => { const p = cleanPhone(x); if (p) set.add(p); else bad++ })
    return { list: [...set], bad }
  }, [picked, pasted])

  const clean = text.trim()
const parts = smsParts(clean)
const total = parts * recipients.list.length
const short = Math.max(0, total - credit)
const uni = /[^\x00-\x7F]/.test(clean)
const len = clean.length + OPT_OUT_LEN
const limit = parts <= 1 ? (uni ? 70 : 160) : (uni ? 67 : 153) * parts
const left = Math.max(0, limit - len)
const pct = clean ? Math.min(100, (len / limit) * 100) : 0
  const blocker = !text.trim() ? 'Write your message first.'
    : !recipients.list.length ? 'Add at least one customer.'
    : recipients.list.length > MAX_TO ? `Send to at most ${MAX_TO.toLocaleString('en-KE')} customers at a time. Remove ${(recipients.list.length - MAX_TO).toLocaleString('en-KE')}.`
    : short > 0 ? `You need ${short.toLocaleString('en-KE')} more SMS credit.` : ''

  const flash = (m) => setNote(m)

  async function sendNow() {
    setBusy(true); setErr('')
    try {
      const r = await smsApi.send({ text: text.trim(), to: recipients.list })
      setCredit(r.credit)
      if (r.queued) {
        setText(''); setPicked([]); setPasted('')
        setSheet(null); setView('home')
        flash(`Sending to ${r.count.toLocaleString('en-KE')} customers in the background. Your history and credit refunds update when it finishes.`)
        setTimeout(refresh, 90000); setTimeout(refresh, 240000); setTimeout(refresh, 480000)
        return
      }
      setHistory((h) => [{ id: r.id, text: text.trim(), count: r.sent, parts, sender: r.sender, at: Date.now() }, ...h].slice(0, 30))
      setText(''); setPicked([]); setPasted('')
      setSheet(null); setView('home')
      flash(r.failed
        ? `Sent to ${r.sent.toLocaleString('en-KE')} customers. ${r.failed} were refused and their credit was returned.`
        : `Sent to ${r.sent.toLocaleString('en-KE')} customers.`)
    } catch (e) { setErr(e.message || 'Could not send. Please try again.') }
    finally { setBusy(false) }
  }

  const pickedSet = useMemo(() => new Set(picked), [picked])
const shown = useMemo(() => {
  const needle = q.toLowerCase()
  const match = order.filter((c) => (c.name + c.phone).toLowerCase().includes(needle))
  const on = [], off = []
  match.forEach((c) => (pickedSet.has(c.phone) ? on : off).push(c)) // selected first, shuffled order kept
  return [...on, ...off]
}, [order, q, pickedSet])
  const allShown = shown.length > 0 && shown.every((c) => pickedSet.has(c.phone))
  const toggle = (ph) => setPicked((p) => p.includes(ph) ? p.filter((x) => x !== ph) : [...p, ph])
  const toggleAll = () => setPicked((p) => {
  const shownPhones = new Set(shown.map((c) => c.phone))
  return allShown
    ? p.filter((x) => !shownPhones.has(x))
    : [...new Set([...p, ...shownPhones])]
})
  // Quick select: N random customers from the book
  const perCustomer = Math.max(1, parts) // SMS used per customer by the current message
  const creditFits = Math.min(Math.floor(credit / perCustomer), book.length, MAX_TO)
  const allCount = Math.min(book.length, MAX_TO)
  const steps = [...new Set(
    book.length > 100
      ? [100, 500, 1000, 2500, 5000, 10000, 25000, 50000].filter((n) => n < book.length)
      : [Math.ceil(book.length / 4), Math.ceil(book.length / 2)].filter((n) => n > 0 && n < book.length)
  )].slice(0, 6)
  const pickRandom = (n) => {
  const s = shuffle(book)
  setOrder(s)                                  // reshuffle the list on screen
  setPicked(s.slice(0, n).map((c) => c.phone)) // pick N random ones
}
const openPick = () => { setOrder(shuffle(book)); setView('pick') } // fresh shuffle each time the page opens
  const title = view === 'pick' ? 'Choose customers' : view === 'compose' ? 'New message' : 'SMS Customers'
  const goBack = () => (view === 'pick' ? setView('compose') : view === 'compose' ? setView('home') : onBack())

  return (
    <div className="sm-page">
      <header className="sm-head">
        <button className="sm-round" onClick={goBack} aria-label="Back"><Ic d={P.back} /></button>
        <div><h1>{title}</h1>{view === 'home' && <small>Promotions to your customer book</small>}</div>
      </header>

      {note && <p className="sm-note" role="status"><Ic d={P.check} size={16} /> {note}</p>}

      {view === 'home' && (
        <>
          <section className="sm-hero">
            <div className="sm-hero-top">
              <span className="sm-label">SMS credit</span>
              <span className="sm-from"><i />{sender}</span>
            </div>
            <div className="sm-credit"><b>{credit.toLocaleString('en-KE')}</b><span>SMS</span></div>
            <p className="sm-hero-sub">
              {credit > 0 ? `Enough to text ${credit.toLocaleString('en-KE')} customers once.` : 'Top up to start sending promotions.'}
            </p>
            <div className="sm-hero-btns">
              <button className="sm-btn" onClick={() => setView('compose')}><Ic d={P.send} size={18} /> New message</button>
              <button className="sm-btn ghost" onClick={() => setSheet('buy')}><Ic d={P.plus} size={18} /> Top up</button>
            </div>
          </section>

          <section className="sm-card">
            <h3 className="sm-h">How it works</h3>
            <ol className="sm-steps">
              <li><b>Top up your credit</b><span>Pay with M-Pesa. One credit covers one text to one phone.</span></li>
              <li><b>Write and pick your audience</b><span>Choose people from your customer book, or paste numbers.</span></li>
              <li><b>Review, then send</b><span>Messages reach phones within seconds, at any time of the day.</span></li>
            </ol>
          </section>

          {req ? (
            <section className="sm-card">
              <div className="sm-own on">
                <div className="sm-own-ic"><Ic d={P.shield} size={22} /></div>
                <div>
                  <b>Sender name: {req.name}</b>
                  <span>{req.status === 'Approved' ? 'Approved. Your messages now carry your name.' : 'Submitted. Approval takes about 1 to 2 weeks. You keep sending as ' + SHARED_SENDER + ' meanwhile.'}</span>
                </div>
              </div>
              <ContactUs name={req.name} business={req.business} />
            </section>
          ) : (
            <button className="sm-card sm-own" onClick={() => setSheet('sender')}>
              <div className="sm-own-ic"><Ic d={P.shield} size={22} /></div>
              <div>
                <b>Send under your own name</b>
                <span>Replace {SHARED_SENDER} with your brand. One-time KES {OWN_SENDER_FEE.toLocaleString('en-KE')}.</span>
              </div>
              <Ic d={P.next} />
            </button>
          )}

          <section className="sm-card">
            <h3 className="sm-h">Recent messages</h3>
            {history.length === 0 ? (
              <p className="sm-empty">Nothing sent yet. Your campaigns will be listed here.</p>
            ) : (
              <ul className="sm-hist">
                {history.slice(0, 6).map((h) => (
                  <li key={h.id}>
                    <p>{h.text}</p>
                    <small>{h.count.toLocaleString('en-KE')} customers · {(h.count * h.parts).toLocaleString('en-KE')} SMS · {when(h.at)}</small>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {view === 'compose' && (
        <>
          <p className="sm-lead">
            Your promo goes out as <b>{sender}</b>. A short stop-reply line is attached to every text, so it counts toward the length.
          </p>
          <label className="sm-field">
            <span>Your message</span>
            <textarea rows={5} value={text} maxLength={640} onChange={(e) => setText(e.target.value)}
              placeholder="e.g. 1GB for 1 hour is now KES 19. Pay our till and get it in seconds!" />
          </label>
          <div className="sm-meter"><i style={{ width: `${pct}%` }} /></div>
        <p className="sm-count">
  {clean.length} characters · {parts || 0} SMS per customer
  {parts > 0 && ` · ${left} left before it becomes ${parts + 1} SMS`}
  {uni ? ' · special characters shorten each SMS' : ''}
</p>
          <Bubble sender={sender} text={text.trim()} />

          <h3 className="sm-h pad">Who gets it</h3>
          <button
  type="button"
  className="sm-card sm-own"
  onClick={openPick}
  style={{ width: '100%', textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12 }}
>
  <div className="sm-own-ic" style={{ pointerEvents: 'none' }}><Ic d={P.users} size={22} /></div>
  <div style={{ flex: 1, pointerEvents: 'none' }}>
    <b>Choose from your customer book</b>
    <span>{picked.length ? `${picked.length} selected` : 'Tap to select people'}</span>
  </div>
  <span style={{ pointerEvents: 'none' }}><Ic d={P.next} /></span>
</button>
          <label className="sm-field">
            <span>Or paste numbers (spaces, commas or new lines)</span>
            <textarea rows={3} value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="0712345678, 0722000111" />
          </label>
          {recipients.bad > 0 && <p className="sm-hint bad">{recipients.bad} pasted number{recipients.bad > 1 ? 's' : ''} look wrong and will be skipped.</p>}

          <div className="sm-sum">
            <div><span>Customers</span><b>{recipients.list.length.toLocaleString('en-KE')}</b></div>
            <div><span>SMS each</span><b>{parts}</b></div>
            <div><span>Total to spend</span><b>{total.toLocaleString('en-KE')} SMS</b></div>
            <div><span>Your credit</span><b className={short > 0 ? 'r' : 'g'}>{credit.toLocaleString('en-KE')} SMS</b></div>
          </div>

          {blocker && <p className="sm-hint center">{blocker}</p>}
          {short > 0 && <button className="sm-btn ghost wide" onClick={() => setSheet('buy')}><Ic d={P.plus} size={18} /> Top up credit</button>}
          <button className="sm-btn wide" disabled={!!blocker} onClick={() => { setErr(''); setSheet('confirm') }}>Review and send</button>
        </>
      )}

      {view === 'pick' && (
        <>
          {book.length === 0 ? (
            <p className="sm-empty big">
              <b>Your customer book is empty</b>
              Save customers in Contacts or Client Management, or go back and paste numbers directly.
            </p>
          ) : (
            <>
              <h3 className="sm-h">Quick select</h3>
              <div className="sm-packs">
                {creditFits > 0 && (
                  <button className={`sm-pack ${picked.length === creditFits ? 'on' : ''}`} onClick={() => pickRandom(creditFits)}>
                    {picked.length === creditFits && <Ic d={P.check} size={15} />} My credit · {creditFits.toLocaleString('en-KE')}
                  </button>
                )}
                {steps.map((n) => (
                  <button key={n} className={`sm-pack ${picked.length === n ? 'on' : ''}`} onClick={() => pickRandom(n)}>
                    {picked.length === n && <Ic d={P.check} size={15} />} {n.toLocaleString('en-KE')}
                  </button>
                ))}
                <button className={`sm-pack ${picked.length === allCount ? 'on' : ''}`} onClick={() => pickRandom(allCount)}>
                  {picked.length === allCount && <Ic d={P.check} size={15} />} All · {allCount.toLocaleString('en-KE')}
                </button>
              </div>
              <p className={`sm-hint ${creditFits === 0 ? 'bad' : ''}`}>
                {creditFits > 0
                  ? `Your ${credit.toLocaleString('en-KE')} SMS credit covers ${creditFits.toLocaleString('en-KE')} customers at ${perCustomer} SMS each.`
                  : 'You have no SMS credit left to cover customers. Top up first.'}
              </p>
              {picked.length > 0 && <button className="sm-linkbtn" onClick={() => setPicked([])}>Clear all ({picked.length.toLocaleString('en-KE')})</button>}
              <input className="sm-search" placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} />
              <button className="sm-linkbtn" onClick={toggleAll}>{allShown ? 'Clear shown' : `Select all shown (${shown.length})`}</button>
              <ul className="sm-list">
                {shown.map((c) => {
                  const on = pickedSet.has(c.phone)
                  return (
                    <li key={c.phone}>
                      <button className={`sm-person ${on ? 'on' : ''}`} onClick={() => toggle(c.phone)}>
                        <span className="sm-av">{(c.name[0] || '#').toUpperCase()}</span>
                        <span className="sm-pn"><b>{c.name}</b><small>{show(c.phone)}</small></span>
                        <span className="sm-tick">{on && <Ic d={P.check} size={14} />}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          <button className="sm-btn wide" onClick={() => setView('compose')}>Done · {picked.length} selected</button>
        </>
      )}

      {sheet === 'buy' && (
        <BuySheet onClose={() => setSheet(null)}
                  onPaid={(n) => { refresh(); setSheet(null); flash(`${n.toLocaleString('en-KE')} SMS added to your credit.`) }} />
      )}
      {sheet === 'sender' && (
        <SenderSheet onClose={() => setSheet(null)}
          onPaid={(r) => { setReq(r); refresh(); setSheet(null); flash(`Payment received. Contact us on ${show(CONTACT_PHONE)}.`) }} />
      )}
      {sheet === 'confirm' && (
        <Sheet title="Ready to send?" onClose={() => !busy && setSheet(null)}>
          <Bubble sender={sender} text={text.trim()} />
          <div className="sm-sum">
            <div><span>Sending to</span><b>{recipients.list.length.toLocaleString('en-KE')} customers</b></div>
            <div><span>Uses</span><b>{total.toLocaleString('en-KE')} SMS</b></div>
            <div><span>Credit left after</span><b className="g">{(credit - total).toLocaleString('en-KE')} SMS</b></div>
          </div>
          <p className="sm-hint">Sent texts cannot be recalled, so read the message once more.</p>
          {err && <p className="sm-err">{err}</p>}
          <button className="sm-btn wide" disabled={busy} onClick={sendNow}>{busy ? 'Sending…' : 'Send now'}</button>
          <button className="sm-btn ghost wide" disabled={busy} onClick={() => setSheet(null)}>Go back and edit</button>
        </Sheet>
      )}
    </div>
  )
}