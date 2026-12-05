import { useEffect, useMemo, useState } from 'react'
import { api } from './sitelinkApi.js'
import { setHasStore, saveSitelinkContacts } from './sitelinkDelivery.js'
import { useAuth } from '../auth/AuthContext'

// Sitelink: each user gets autobingwaapp.co.ke/<username>.
// Frontend only. Store details, picked offers and purchases are kept in localStorage for now.
const DOMAIN = 'autobingwaapp.co.ke'
const STORE_KEY = 'ab-sitelink'
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,19}$/
const RESERVED = ['admin', 'api', 'app', 'login', 'signup', 'support', 'help', 'store', 'shop',
  'settings', 'www', 'autobingwa', 'offers', 'privacy', 'terms']

const MODES = [
  { id: 'till', label: 'Till number' },
  { id: 'phone', label: 'M-Pesa number' },
]
const FILTERS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
]
const STATUS = { paid: 'Waiting to send', delivering: 'Sending', failed: 'Not sent', review: 'Check payment' }


function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {} } catch { return {} }
}

// A copy of the store and purchases kept on the phone, so the page opens without internet
function readCache(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {} } catch { return {} }
}
function writeCache(key, patch) {
  try { localStorage.setItem(key, JSON.stringify({ ...readCache(key), ...patch })) } catch { /* storage full */ }
}

function readOffers(prop) {
  let list = prop
  if (!Array.isArray(list)) {
    try { list = JSON.parse(localStorage.getItem('myOffers')) } catch { list = [] }
  }
  return (list || []).map(o => ({
    id: o.id,
    name: o.name || 'Untitled offer',
    category: o.category || 'Data',
    price: Number(o.price ?? o.sellingPrice ?? 0),
    ussd: o.ussd || '',
    enabled: o.enabled !== false,
  }))
}

const initials = (name) =>
  name.split(' ').filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('')

const DAY = 864e5
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const daysAgo = (ts) => Math.round((startOfDay(new Date()) - startOfDay(new Date(ts))) / DAY)
function dayLabel(ts) {
  const n = daysAgo(ts)
  if (n === 0) return 'Today'
  if (n === 1) return 'Yesterday'
  return new Date(ts).toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short' })
}
function inRange(ts, id) {
  const n = daysAgo(ts)
  if (id === 'today') return n === 0
  if (id === 'yesterday') return n === 1
  if (id === '7d') return n >= 0 && n <= 6
  return n >= 0 && n <= 29
}
const timeOf = (ts) => new Date(ts).toLocaleTimeString('en-KE', { hour: 'numeric', minute: '2-digit' })
const kes = (n) => Number(n).toLocaleString('en-KE')

/* ---------- payout helpers ---------- */
function payoutError(mode, raw) {
  const v = raw.replace(/\s+/g, '')
  if (!v) return ''
  if (mode === 'till') return /^\d{5,7}$/.test(v) ? '' : 'A till number has 5 to 7 digits.'
  return /^(07|01)\d{8}$/.test(v) ? '' : 'Enter a number like 0712 345 678.'
}
const payoutValid = (mode, raw) => !!raw.trim() && !payoutError(mode, raw)
function showPayout(p) {
  if (!p) return ''
  return p.mode === 'till'
    ? `Till ${p.number}`
    : `M-Pesa ${p.number.replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3')}`
}

/* ---------- icons ---------- */
function Ic({ children, size = 18 }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      style={{ width: size, height: size, flexShrink: 0 }}>
      {children}
    </svg>
  )
}
// Sidebar icon: a shopping bag. Imported in App.jsx for the Sitelink menu item.
export const SitelinkIcon = ({ size = 26 }) => (
  <Ic size={size}>
    <path d="M5.2 7.5h13.6l1 11.7a1.8 1.8 0 0 1-1.8 2H6a1.8 1.8 0 0 1-1.8-2z" />
    <path d="M9 10.5V6.5a3 3 0 0 1 6 0v4" />
  </Ic>
)
const ReceiptIcon = () => <Ic><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></Ic>
const CopyIcon = () => <Ic size={15}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" /></Ic>
const CheckIcon = ({ size = 15 }) => <Ic size={size}><path d="M5 12.5l4.5 4.5L19 7" /></Ic>
const ShareIcon = () => <Ic size={15}><circle cx="6" cy="12" r="2.5" /><circle cx="17.5" cy="6" r="2.5" /><circle cx="17.5" cy="18" r="2.5" /><path d="M8.2 10.8l7-3.6M8.2 13.2l7 3.6" /></Ic>
const PlusIcon = () => <Ic size={16}><path d="M12 5v14M5 12h14" /></Ic>
const BackIcon = () => <Ic size={20}><path d="M15 5l-7 7 7 7" /></Ic>
const SearchIcon = () => <Ic size={16}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></Ic>

export default function Sitelink({ offers: offersProp, onBack, onOpenOffers }) {
  const { user } = useAuth()
  const cacheKey = 'ab-sitelink-cache:' + (user ? user.id : 'anon') // one copy per account
  const [data, setData] = useState(loadSaved)
  const { picked = [] } = data
  const [store, setStore] = useState(() => readCache(cacheKey).store || null)
  const [purchases, setPurchases] = useState(() => readCache(cacheKey).purchases || [])
  const [offline, setOffline] = useState(false)
  const [loaded, setLoaded] = useState(() => Boolean(readCache(cacheKey).store))
  const [loadErr, setLoadErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [syncErr, setSyncErr] = useState('')
  const [nameCheck, setNameCheck] = useState('')
  const [tab, setTab] = useState('store')
  const [editing, setEditing] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [sheetCat, setSheetCat] = useState('All')
  const [copied, setCopied] = useState(false)
  const [query, setQuery] = useState('')
  const [range, setRange] = useState('today')
  const [form, setForm] = useState({ name: '', username: '', tagline: '', phone: '', mode: 'till', number: '' })

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ picked: data.picked || [] })) } catch { /* storage full */ }
  }, [data])

  const offers = useMemo(() => readOffers(offersProp), [offersProp])
  const sellable = offers.filter(o => o.enabled)
  const stock = picked
    .map(id => offers.find(o => String(o.id) === String(id)))
    .filter(Boolean)

      /* ---------- the server holds the store ---------- */
  async function loadMe() {
    try {
      const r = await api('GET', '/sitelink/me')
      setStore(r.store)
      setHasStore(Boolean(r.store))
      writeCache(cacheKey, { store: r.store || null })
      setOffline(false)
      // New phone or reinstall: the server still has the store's offers, so bring the picks back instead of wiping them
      if (r.store && r.offers && r.offers.length) {
        setData(d => (d.picked && d.picked.length ? d : { ...d, picked: r.offers.map(o => o.id) }))
      }
      setEditing(!r.store)
      setLoadErr('')
    } catch (e) {
      // No internet: keep showing the saved store. Only show the error if there is nothing saved.
      if (readCache(cacheKey).store) setOffline(true)
      else setLoadErr(e.message || 'Could not load your store.')
    }
    setLoaded(true)
  }
  async function loadOrders() {
    try {
      const r = await api('GET', '/sitelink/orders?range=30d')
      setPurchases(r.orders || [])
            saveSitelinkContacts(r.orders || [])
      writeCache(cacheKey, { purchases: r.orders || [] })
    } catch (e) { /* keep the last list */ }
  }
   useEffect(() => {
    loadMe()
    window.addEventListener('online', loadMe)
    return () => window.removeEventListener('online', loadMe)
  }, [])

  // Is the username free? (only while creating the store)
  useEffect(() => {
    if (store || !editing) return
    const u = form.username
    if (!u || !USERNAME_RE.test(u) || RESERVED.includes(u)) { setNameCheck(''); return }
    setNameCheck('checking')
    let stale = false
    const t = setTimeout(async () => {
      try {
        const r = await api('GET', '/sitelink/username/' + encodeURIComponent(u))
        if (!stale) setNameCheck(r.available ? 'ok' : (r.error || 'That username is taken.'))
      } catch (e) { if (!stale) setNameCheck('Could not check the username. Check your internet.') }
    }, 500)
    return () => { stale = true; clearTimeout(t) }
  }, [form.username, store, editing])

  // Keep the store's offers on the server the same as the picked offers in the app
  const syncList = stock.filter(o => o.enabled && o.price > 0 && o.ussd)
    .map(o => ({ id: String(o.id), name: o.name, price: o.price, category: o.category, ussd: o.ussd }))
  const syncKey = JSON.stringify(syncList)
  useEffect(() => {
    if (!store || !loaded) return
    if (offline) return // wait until the internet is back
    if (picked.length && !offers.length) return // the app has not loaded its offers yet, so do not wipe the store
    const t = setTimeout(async () => {
      try { await api('PUT', '/sitelink/offers', { offers: syncList }); setSyncErr('') }
      catch (e) { setSyncErr(e.message || 'Could not update the store offers.') }
    }, 800)
    return () => clearTimeout(t)
  }, [store && store.username, loaded, syncKey, offline])

  // Online purchases
  useEffect(() => {
    if (!store) return
    loadOrders()
    const t = setInterval(loadOrders, 20000)
    return () => clearInterval(t)
  }, [store && store.username])
  /* ---------- store details ---------- */
  const uname = form.username
  const unameError = !uname ? ''
    : !USERNAME_RE.test(uname) ? 'Use 3 to 20 characters: letters, numbers, - or _.'
    : RESERVED.includes(uname) ? 'That name is reserved. Try another.' : ''
  const numError = payoutError(form.mode, form.number)
  const phoneError = form.phone.trim() && !/^(07|01)\d{8}$/.test(form.phone.replace(/\s+/g, ''))
    ? 'Enter a number like 0712 345 678, or leave it empty.' : ''
  const nameBad = !store && nameCheck !== '' && nameCheck !== 'ok' && nameCheck !== 'checking'
  const nameOk = store ? true : nameCheck === 'ok'
  const canSave = form.name.trim().length >= 2 && uname && !unameError && nameOk && !phoneError
    && payoutValid(form.mode, form.number) && !busy

  const view = editing ? form : (store || form)
  const shownName = view.name.trim()
  const shownUser = view.username || 'yourname'
  const isOpen = editing ? true : store?.open !== false
  const url = `https://${DOMAIN}/${store?.username || ''}`

  function setField(k, v) { setForm(f => ({ ...f, [k]: v })) }
  function startEdit() {
    setForm({
      name: store.name, username: store.username, tagline: store.tagline || '', phone: store.phone || '',
      mode: store.payout?.mode || 'till', number: store.payout?.number || '',
    })
    setEditing(true)
  }
  async function saveStore(e) {
    e.preventDefault()
    if (!canSave) return
    setBusy(true)
    setNote('')
    const body = {
      name: form.name.trim(), tagline: form.tagline.trim(), phone: form.phone.replace(/\s+/g, ''),
      payout: { mode: form.mode, number: form.number.replace(/\s+/g, '') },
    }
    try {
      if (store) await api('PUT', '/sitelink', body)
      else await api('POST', '/sitelink', { ...body, username: form.username })
      await loadMe()
      setEditing(false)
    } catch (err) { setNote(err.message || 'Could not save your store.') }
    setBusy(false)
  }
  async function toggleOpen() {
    const next = store.open === false
    setNote('')
    try {
      await api('PUT', '/sitelink', { open: next })
      setStore(s => ({ ...s, open: next }))
    } catch (err) { setNote(err.message || 'Could not change the store.') }
  }
  // Retry a failed order, or mark one delivered / not sent yourself
  async function orderAct(id, kind) {
    setNote('')
    try {
      if (kind === 'retry') await api('POST', '/sitelink/orders/' + id + '/retry')
      else await api('POST', '/sitelink/orders/' + id + '/result', { ok: kind === 'done', msg: kind === 'fail' ? 'Marked as not sent by you.' : '' })
      await loadOrders()
    } catch (err) { setNote(err.message || 'Could not update the order.') }
  }

  async function copyLink() {
    try { await navigator.clipboard.writeText(url) } catch {
      const t = document.createElement('textarea')
      t.value = url
      document.body.appendChild(t)
      t.select()
      try { document.execCommand('copy') } catch { /* ignore */ }
      t.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }
  async function shareLink() {
    if (navigator.share) {
      try { await navigator.share({ title: store.name, text: `Buy data bundles from ${store.name}`, url }) } catch { /* cancelled */ }
    } else copyLink()
  }

  /* ---------- offers in the store ---------- */
  const isPicked = (id) => picked.some(p => String(p) === String(id))
  const togglePick = (id) => setData(d => {
    const cur = d.picked || []
    const has = cur.some(p => String(p) === String(id))
    return { ...d, picked: has ? cur.filter(p => String(p) !== String(id)) : [...cur, id] }
  })
  const sheetCats = ['All', ...new Set(sellable.map(o => o.category))]
  const sheetList = sheetCat === 'All' ? sellable : sellable.filter(o => o.category === sheetCat)

  /* ---------- purchases ---------- */
  const list = purchases
  const counts = FILTERS.map(f => ({ ...f, count: list.filter(r => inRange(r.at, f.id)).length }))
  const inPeriod = list.filter(r => inRange(r.at, range))
  const periodTotal = inPeriod.reduce((s, r) => s + Number(r.price || 0), 0)
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, '')
    const rows = list
      .filter(r => inRange(r.at, range))
      .sort((a, b) => b.at - a.at)
      .filter(r => !q || (r.name + r.phone + r.offer).toLowerCase().replace(/\s+/g, '').includes(q))
    const out = []
    rows.forEach(r => {
      const label = dayLabel(r.at)
      let g = out[out.length - 1]
      if (!g || g.label !== label) { g = { label, rows: [] }; out.push(g) }
      g.rows.push(r)
    })
    return out
  }, [list, query, range])
  if (!loaded) return (
    <div className="sl"><style>{CSS}</style><p style={{ color: 'var(--muted)' }}>Loading your store…</p></div>
  )
  if (loadErr) return (
    <div className="sl"><style>{CSS}</style>
      <div className="sl-empty">
        <b>Could not load your store</b>
        <p>{loadErr}</p>
        <button type="button" className="sl-btn primary" onClick={() => { setLoaded(false); loadMe() }}>Try again</button>
      </div>
    </div>
  )
  return (
    <div className="sl">
      <style>{CSS}</style>

      <header className="sl-head">
        {onBack && <button type="button" className="sl-back" onClick={onBack} aria-label="Back"><BackIcon /></button>}
        <div>
          <h1>Sitelink</h1>
          <p>{store && !editing ? `${DOMAIN}/${store.username}` : 'Your own store link for customers'}</p>
        </div>
          </header>

      {note && <p className="sl-note" role="alert">{note}</p>}
      {syncErr && store && <p className="sl-note" role="alert">Your store offers were not updated: {syncErr}</p>}
      {offline && store && <p className="sl-sample">You are offline. Showing your saved store details. They update when you reconnect.</p>}
      <div className="sl-tabs" role="tablist">
        <button type="button" role="tab" className="sl-tab" aria-selected={tab === 'store'} onClick={() => setTab('store')}>
          <SitelinkIcon size={18} /> Online Store
        </button>
        <button type="button" role="tab" className="sl-tab" aria-selected={tab === 'purchases'} onClick={() => setTab('purchases')}>
          <ReceiptIcon /> Online Purchases
          {purchases.length > 0 && <span className="sl-count">{purchases.length}</span>}
        </button>
      </div>

      {tab === 'store' && (
        <>
          {/* Store card. It updates live while the user types their details. */}
          <section className={`sl-hero ${isOpen ? '' : 'paused'}`}>
            <div className="sl-hero-top">
              <span className="sl-mono">{shownName ? shownName[0].toUpperCase() : <SitelinkIcon size={26} />}</span>
              <div className="sl-hero-name">
                <h2>{shownName || 'Your store name'}</h2>
                {view.tagline?.trim() && <p>{view.tagline}</p>}
              </div>
              <span className={`sl-chip-status ${isOpen ? 'live' : ''}`}>{isOpen ? 'Live' : 'Paused'}</span>
            </div>

      <div className="sl-biglink">
  <span>{DOMAIN}/<b className={view.username ? '' : 'ph'}>{shownUser}</b></span>
</div>

            {store && !editing && (
              <div className="sl-hero-actions">
                <button type="button" className="sl-btn primary" onClick={copyLink}>
                  {copied ? <><CheckIcon /> Copied</> : <><CopyIcon /> Copy link</>}
                </button>
                <button type="button" className="sl-btn ghost" onClick={shareLink}><ShareIcon /> Share</button>
              </div>
            )}
          </section>

          {store && !editing && (
            <section className="sl-rows">
              <div className="sl-r">
                <div>
                  <b>{isOpen ? 'Store is live' : 'Store is paused'}</b>
                  <small>{isOpen ? 'Customers can buy from your link.' : 'Customers see your store as closed and cannot buy.'}</small>
                </div>
                <button type="button" role="switch" aria-checked={isOpen} aria-label="Store live"
                  className={`sl-switch ${isOpen ? 'on' : ''}`} onClick={toggleOpen}><i /></button>
              </div>
              <div className="sl-r">
                <div>
                  <b>Payout account</b>
                  <small className={store.payout ? '' : 'warn'}>{store.payout ? showPayout(store.payout) : 'Not set. Add where your sales are paid.'}</small>
                </div>
                <button type="button" className="sl-link-btn" onClick={startEdit}>{store.payout ? 'Change' : 'Add'}</button>
              </div>
              <div className="sl-r">
                <div>
                  <b>Store details</b>
                  <small>Name, username and tagline</small>
                </div>
                <button type="button" className="sl-link-btn" onClick={startEdit}>Edit</button>
              </div>
            </section>
          )}

          {editing && (
            <form className="sl-form" onSubmit={saveStore}>
              <h3>{store ? 'Edit store details' : 'Set up your store'}</h3>
              <p className="sl-sub">Customers will buy data from this link, for their own number or someone else’s.</p>

              <label className="sl-field">Store name
                <input value={form.name} maxLength={40} placeholder="e.g. Mwangi Data Hub"
                  onChange={e => setField('name', e.target.value)} />
              </label>

              <div className="sl-field">
                <label htmlFor="sl-user">Username (your link)</label>
                <div className={`sl-urlbox ${unameError || nameBad ? 'bad' : ''}`}>
                  <span>{DOMAIN}/</span>
                  <input id="sl-user" value={form.username} maxLength={20} placeholder="yourname" disabled={!!store}
                    autoCapitalize="none" autoCorrect="off" spellCheck="false"
                    onChange={e => setField('username', e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))} />
                </div>
                <small className={unameError || nameBad ? 'err' : ''}>
                  {store ? 'Your username cannot be changed.'
                    : unameError
                    || (nameCheck === 'checking' ? 'Checking…' : nameCheck === 'ok' ? 'This username is available.' : nameCheck)
                    || 'Lowercase letters, numbers, - and _. Choose carefully, you cannot change it later.'}
                </small>
              </div>

              <label className="sl-field">Tagline (optional)
                <input value={form.tagline} maxLength={60} placeholder="e.g. Cheap bundles, delivered in seconds"
                  onChange={e => setField('tagline', e.target.value)} />
              </label>
              <label className="sl-field">Contact number (optional)
                <input value={form.phone} inputMode="tel" maxLength={14} placeholder="e.g. 0712 345 678"
                  onChange={e => setField('phone', e.target.value.replace(/[^0-9 ]/g, ''))} />
                <small className={phoneError ? 'err' : ''}>
                  {phoneError || 'Customers can call or WhatsApp you from your store page.'}
                </small>
              </label>
              <div className="sl-field">
                <span>Payout account</span>
                <div className="sl-seg" role="group" aria-label="Payout mode">
                  {MODES.map(m => (
                    <button key={m.id} type="button" aria-pressed={form.mode === m.id}
                      onClick={() => setForm(f => ({ ...f, mode: m.id, number: '' }))}>{m.label}</button>
                  ))}
                </div>
                <input value={form.number} inputMode="numeric" maxLength={form.mode === 'till' ? 7 : 12}
                  aria-label={form.mode === 'till' ? 'Till number' : 'M-Pesa number'}
                  placeholder={form.mode === 'till' ? 'Till number e.g. 5123456' : 'M-Pesa number e.g. 0712 345 678'}
                  onChange={e => setField('number', e.target.value.replace(/[^0-9 ]/g, ''))} />
                <small className={numError ? 'err' : ''}>
                  {numError || 'Your sales are paid out to this account.'}
                </small>
              </div>

              <div className="sl-form-actions">
                <button type="submit" className="sl-btn primary" disabled={!canSave}>
                  {store ? 'Save changes' : 'Create my store'}
                </button>
                {store && <button type="button" className="sl-btn ghost" onClick={() => setEditing(false)}>Cancel</button>}
              </div>
            </form>
          )}

          {store && !editing && (
            <section className="sl-offers">
              <div className="sl-sec-head">
                <h3>Store offers <span>{stock.length}</span></h3>
                <button type="button" className="sl-btn primary small"
                  onClick={() => { setSheetCat('All'); setSheet(true) }}>
                  <PlusIcon /> {stock.length ? 'Edit offers' : 'Add offers'}
                </button>
              </div>

              {stock.length === 0 ? (
                <div className="sl-empty">
                  <b>{sellable.length ? 'Your store has no offers yet' : 'You have no offers to sell yet'}</b>
                  <p>{sellable.length
                    ? 'Pick the offers customers can buy from your link.'
                    : 'Create offers on the Offers page, then come back to add them to your store.'}</p>
                  {sellable.length === 0 && onOpenOffers &&
                    <button type="button" className="sl-btn ghost" onClick={onOpenOffers}>Go to Offers</button>}
                </div>
              ) : (
                <div className="sl-tags">
                  {stock.map(o => (
                    <article className="sl-tag" key={o.id}>
                      <div className="sl-tag-main">
                        <b>{o.name}</b>
                        <div className="sl-tag-foot">
                          <span>{o.category}</span>
                          <button type="button" onClick={() => togglePick(o.id)} aria-label={`Remove ${o.name} from store`}>Remove</button>
                        </div>
                      </div>
                      <div className="sl-tag-price"><small>KES</small><strong>{kes(o.price)}</strong></div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {tab === 'purchases' && (
        <section>
    
          <div className="sl-filters" role="group" aria-label="Period">
            {counts.map(f => (
              <button key={f.id} type="button" className={`sl-fchip ${range === f.id ? 'on' : ''}`}
                aria-pressed={range === f.id} onClick={() => setRange(f.id)}>
                {f.label}<span>{f.count}</span>
              </button>
            ))}
          </div>

          <div className="sl-sum">
            <div><small>Sales</small><strong>{inPeriod.length}</strong></div>
            <div><small>Sales value</small><strong>KES {kes(periodTotal)}</strong></div>
          </div>

          <label className="sl-search">
            <SearchIcon />
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name, phone or offer"
              aria-label="Search purchases" />
          </label>

          {groups.length === 0 ? (
            <div className="sl-empty" style={{ marginTop: 18 }}>
              <b>No purchases found</b>
              <p>{query ? 'Try a different name, phone number or offer.' : 'Nothing in this period. Try a longer one.'}</p>
            </div>
          ) : groups.map(g => (
            <div className="sl-day" key={g.label}>
              <div className="sl-day-head">
                <b>{g.label}</b>
                <span>{g.rows.length} {g.rows.length === 1 ? 'sale' : 'sales'} · KES {kes(g.rows.reduce((s, r) => s + Number(r.price || 0), 0))}</span>
              </div>
              <div className="sl-ledger">
                <div className="sl-cols"><span>Client</span><span>Phone</span><span>Offer</span><span className="r">Time</span></div>
                {g.rows.map(r => (
                  <div className="sl-row" key={r.id}>
                    <div className="sl-who">
                      <span className="sl-av">{initials(r.name)}</span>
                      <span className="sl-who-t"><b>{r.name}</b><small className="sl-ph-m">{r.to ? `${r.phone} → ${r.to}` : r.phone}</small></span>
                    </div>
                    <span className="sl-ph-d">{r.to ? `${r.phone} → ${r.to}` : r.phone}</span>
                    <span className="sl-offer">{r.offer}<em>KES {kes(r.price)}</em>
                      {STATUS[r.status] && <span className={`sl-st ${r.status}`}>{STATUS[r.status]}</span>}
                      {r.status === 'failed' && <button type="button" className="sl-act" onClick={() => orderAct(r.id, 'retry')}>Retry</button>}
                      {['failed', 'delivering', 'review'].includes(r.status) && <button type="button" className="sl-act" onClick={() => orderAct(r.id, 'done')}>Mark delivered</button>}
                      {r.status === 'delivering' && <button type="button" className="sl-act" onClick={() => orderAct(r.id, 'fail')}>Mark not sent</button>}
                    </span>
                    <span className="sl-time">{timeOf(r.at)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {sheet && (
        <div className="sl-scrim" onClick={() => setSheet(false)}>
          <div className="sl-sheet" role="dialog" aria-label="Choose offers" onClick={e => e.stopPropagation()}>
            <div className="sl-sheet-head">
              <div><b>Choose offers for your store</b><small>{picked.length} selected</small></div>
              <button type="button" className="sl-btn primary small" onClick={() => setSheet(false)}>Done</button>
            </div>
            {sellable.length === 0 ? (
              <div className="sl-empty"><b>No enabled offers</b><p>Add or enable offers on the Offers page first.</p></div>
            ) : (
              <>
                <div className="sl-chips">
                  {sheetCats.map(c => (
                    <button key={c} type="button" className={`sl-chip ${sheetCat === c ? 'on' : ''}`} onClick={() => setSheetCat(c)}>{c}</button>
                  ))}
                </div>
                <div className="sl-picklist">
                  {sheetList.map(o => (
                    <label className="sl-pick" key={o.id}>
                      <input type="checkbox" checked={isPicked(o.id)} onChange={() => togglePick(o.id)} />
                      <span className="sl-box"><CheckIcon size={14} /></span>
                      <span className="sl-pick-t"><b>{o.name}</b><small>{o.category}</small></span>
                      <strong>KES {kes(o.price)}</strong>
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const CSS = `
.sl{width:100%;min-width:0;color:var(--text)}
.sl button{font:inherit;cursor:pointer}
.sl-head{display:flex;align-items:center;gap:12px;margin-bottom:16px}
.sl-head h1{margin:0;font-size:18px;font-weight:800;letter-spacing:-.2px}
.sl-head p{margin:3px 0 0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.sl-back{flex:0 0 auto;width:38px;height:38px;display:grid;place-items:center;border:1px solid var(--border);border-radius:11px;background:var(--bg);color:var(--text)}
.sl-back:hover{border-color:var(--primary)}

.sl-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin-bottom:14px;border:1px solid var(--border);border-radius:14px;background:var(--panel)}
.sl-tab{display:flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 6px;border:0;border-radius:10px;background:transparent;color:var(--muted);font-size:12px;font-weight:700;white-space:nowrap}
.sl-tab[aria-selected="true"]{background:linear-gradient(135deg,#0F8F7D,#1DBE9E);color:#fff;box-shadow:0 3px 10px rgba(18,165,143,.35)}
.sl-count{min-width:20px;padding:1px 6px;border-radius:999px;background:var(--panel-hover);color:var(--primary);font-size:10px;font-weight:800}
.sl-tab[aria-selected="true"] .sl-count{background:rgba(255,255,255,.25);color:#fff}

/* store card */
.sl-hero{display:flex;flex-direction:column;gap:12px;padding:14px;border-radius:18px;background:linear-gradient(135deg,#0A6F63 0%,#12A58F 55%,#2BD0AE 100%);color:#fff;box-shadow:0 8px 22px rgba(18,165,143,.28)}
.sl-hero.paused{background:linear-gradient(135deg,#4B5563,#6B7280);box-shadow:none}
.sl-hero-top{display:flex;align-items:center;gap:12px}
.sl-mono{flex:0 0 44px;width:44px;height:44px;display:grid;place-items:center;border-radius:13px;background:#fff;color:#0A6F63;font-size:19px;font-weight:800}
.sl-hero.paused .sl-mono{color:#4B5563}
.sl-hero-name{flex:1;min-width:0}
.sl-hero-name h2{margin:0;font-size:16px;font-weight:800;letter-spacing:-.2px;line-height:1.25;overflow-wrap:anywhere}
.sl-hero-name p{margin:3px 0 0;color:rgba(255,255,255,.85);font-size:12px;line-height:1.4}
.sl-chip-status{flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.2);color:#fff;font-size:10px;font-weight:700}
.sl-chip-status::before{content:"";width:7px;height:7px;border-radius:50%;background:#FFB38A}
.sl-chip-status.live::before{background:#7CFFC4}
.sl-biglink{display:block;padding:9px 12px;border-radius:11px;background:rgba(0,0,0,.2);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sl-biglink span{color:rgba(255,255,255,.8)}
.sl-biglink b{color:#fff;font-size:inherit;font-weight:800;letter-spacing:0}
.sl-biglink b.ph{opacity:.6}
.sl-hero-actions{display:flex;gap:8px}
.sl-hero-actions .sl-btn{flex:1}

/* settings rows */
.sl-rows{margin-top:10px;border:1px solid var(--border);border-radius:14px;background:var(--panel);box-shadow:0 2px 10px rgba(0,0,0,.08)}
.sl-r{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 14px}
.sl-r + .sl-r{border-top:1px solid var(--border)}
.sl-r div{display:flex;flex-direction:column;gap:3px;min-width:0}
.sl-r b{font-size:13px}
.sl-r small{color:var(--muted);font-size:11px;line-height:1.4}
.sl-r small.warn{color:var(--warning)}
.sl-link-btn{flex:0 0 auto;padding:6px 12px;border:0;border-radius:999px;background:var(--panel-hover);color:var(--primary);font-size:12px;font-weight:700}
.sl-switch{position:relative;flex:0 0 42px;width:42px;height:24px;padding:0;border:1px solid var(--border);border-radius:999px;background:var(--panel-hover)}
.sl-switch i{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:var(--muted);transition:transform .18s,background .18s}
.sl-switch.on{background:rgba(60,214,181,.22);border-color:var(--primary)}
.sl-switch.on i{transform:translateX(18px);background:var(--primary)}

/* buttons */
.sl-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:0 14px;border:1px solid transparent;border-radius:11px;font-size:12px;font-weight:700;transition:filter .15s,border-color .15s}
.sl-btn.primary{background:linear-gradient(135deg,#0F8F7D,#1DBE9E);color:#fff}
.sl-btn.primary:hover:not(:disabled){filter:brightness(1.08)}
.sl-btn.ghost{border-color:var(--border);background:var(--panel);color:var(--text)}
.sl-btn.ghost:hover{border-color:var(--primary)}
.sl-btn.small{min-height:34px;padding:0 12px}
.sl-btn:disabled{opacity:.45;cursor:not-allowed}
.sl-hero .sl-btn.primary{background:#fff;color:#0A6F63}
.sl-hero .sl-btn.ghost{background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.4);color:#fff}
/* form */
.sl-form{display:grid;gap:14px;margin-top:14px;padding:18px;border:1px solid var(--border);border-radius:16px;background:var(--bg)}
.sl-form h3{margin:0;font-size:15px;font-weight:800}
.sl-sub{margin:-8px 0 2px;color:var(--muted);font-size:12px;line-height:1.5}
.sl-field{display:flex;flex-direction:column;gap:6px;color:var(--muted);font-size:11px;font-weight:600}
.sl-field input{width:100%;min-width:0;min-height:44px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--panel);color:var(--text);font-size:13px}
.sl-field small{font-size:11px;font-weight:500;line-height:1.4}
.sl-field small.err{color:var(--red)}
.sl-urlbox{display:flex;align-items:center;border:1px solid var(--border);border-radius:10px;background:var(--panel);overflow:hidden}
.sl-urlbox:focus-within{outline:2px solid var(--primary);outline-offset:2px}
.sl-urlbox.bad{border-color:var(--red)}
.sl-urlbox span{padding-left:12px;color:var(--muted);font-size:12px;white-space:nowrap}
.sl-field .sl-urlbox input{flex:1;border:0;background:transparent;padding-left:2px;outline:none}
.sl-seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;border:1px solid var(--border);border-radius:12px;background:var(--panel)}
.sl-seg button{min-height:38px;border:0;border-radius:9px;background:transparent;color:var(--muted);font-size:12px;font-weight:700}
.sl-seg button[aria-pressed="true"]{background:var(--primary);color:#031F1D}
.app.light .sl-seg button[aria-pressed="true"]{color:#fff}
.sl-form-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:4px}

/* offers as price tags */
.sl-offers{margin-top:22px}
.sl-sec-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
.sl-sec-head h3{margin:0;font-size:14px;font-weight:800}
.sl-sec-head h3 span{margin-left:6px;padding:2px 8px;border-radius:999px;background:rgba(60,214,181,.14);color:var(--primary);font-size:11px}
.sl-tags{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.sl-tag{display:flex;align-items:center;gap:10px;min-width:0;padding:10px 12px;border:1px solid var(--border);border-left:4px solid var(--primary);border-radius:12px;background:var(--panel);box-shadow:0 2px 8px rgba(0,0,0,.08)}
.sl-tag-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.sl-tag-main b{font-size:13px;line-height:1.35;overflow-wrap:anywhere}
.sl-tag-foot{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:10px}
.sl-tag-foot span{padding:2px 8px;border-radius:999px;background:var(--panel-hover);font-weight:700}
.sl-tag-foot button{padding:2px 0;border:0;background:transparent;color:var(--red);font-size:10px;font-weight:700}
.sl-tag-price{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-end}
.sl-tag-price small{color:var(--muted);font-size:10px;font-weight:700}
.sl-tag-price strong{color:var(--primary);font-size:20px;font-weight:800;letter-spacing:-.4px;line-height:1.1}
.sl-empty{padding:26px 16px;border:1px dashed var(--border);border-radius:14px;text-align:center}
.sl-empty b{font-size:13px}
.sl-empty p{margin:6px 0 12px;color:var(--muted);font-size:12px;line-height:1.5}
.sl-empty .sl-btn{margin-top:2px}

/* purchases */
.sl-sample{margin:0 0 14px;padding:10px 12px;border:1px dashed var(--border);border-radius:10px;color:var(--muted);font-size:11px;line-height:1.5}
.sl-filters{display:flex;gap:8px;margin-bottom:14px;padding-bottom:2px;overflow-x:auto}
.sl-fchip{flex:0 0 auto;display:inline-flex;align-items:center;gap:7px;padding:8px 13px;border:1px solid var(--border);border-radius:999px;background:var(--bg);color:var(--muted);font-size:11px;font-weight:700;white-space:nowrap}
.sl-fchip span{min-width:18px;padding:1px 6px;border-radius:999px;background:var(--panel-hover);font-size:10px;text-align:center}
.sl-fchip.on{border-color:var(--primary);background:var(--primary);color:#031F1D}
.sl-fchip.on span{background:rgba(3,31,29,.22)}
.app.light .sl-fchip.on{color:#fff}
.sl-sum{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px}
.sl-sum div{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border:1px solid var(--border);border-radius:12px;background:var(--bg)}
.sl-sum small{color:var(--muted);font-size:11px;font-weight:600}
.sl-sum strong{font-size:20px;font-weight:800;letter-spacing:-.3px}
.sl-search{display:flex;align-items:center;gap:9px;margin-bottom:6px;padding:0 12px;border:1px solid var(--border);border-radius:11px;background:var(--bg);color:var(--muted)}
.sl-search:focus-within{border-color:var(--primary)}
.sl-search input{flex:1;min-width:0;min-height:42px;border:0;outline:none;background:transparent;color:var(--text);font-size:13px}
.sl-day{margin-top:18px}
.sl-day-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:8px;padding:0 2px}
.sl-day-head b{font-size:13px}
.sl-day-head span{color:var(--muted);font-size:11px}
.sl-ledger{border:1px solid var(--border);border-radius:14px;background:var(--bg);overflow:hidden}
.sl-cols,.sl-row{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) minmax(0,1.5fr) 76px;gap:12px;align-items:center}
.sl-cols{padding:10px 14px;border-bottom:1px solid var(--border);color:var(--muted);font-size:10px;font-weight:700}
.sl-cols .r{text-align:right}
.sl-row{padding:12px 14px;border-top:1px solid var(--border)}
.sl-cols + .sl-row{border-top:0}
.sl-who{display:flex;align-items:center;gap:10px;min-width:0}
.sl-av{flex:0 0 36px;width:36px;height:36px;display:grid;place-items:center;border-radius:50%;background:rgba(60,214,181,.14);color:var(--primary);font-size:11px;font-weight:800}
.sl-who-t{display:flex;flex-direction:column;gap:3px;min-width:0}
.sl-who-t b{font-size:12px;overflow-wrap:anywhere}
.sl-who-t small,.sl-ph-d{color:var(--muted);font-size:11px}
.sl-ph-m{display:none}
.sl-offer{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0;font-size:12px;font-weight:600}
.sl-offer em{padding:2px 8px;border-radius:999px;background:var(--success-bg);color:var(--green);font-size:10px;font-style:normal;font-weight:700}
.sl-time{text-align:right;color:var(--muted);font-size:11px;white-space:nowrap}

/* offer picker sheet */
.sl-scrim{position:fixed;inset:0;z-index:60;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,5,15,.62)}
.sl-sheet{width:min(100%,560px);max-height:calc(var(--app-h,100vh) * .84);display:flex;flex-direction:column;border:1px solid var(--border);border-bottom:0;border-radius:20px 20px 0 0;background:var(--panel);animation:sl-up .22s ease-out}
.sl-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px 12px}
.sl-sheet-head div{display:flex;flex-direction:column;gap:3px}
.sl-sheet-head b{font-size:14px}
.sl-sheet-head small{color:var(--muted);font-size:11px}
.sl-chips{display:flex;gap:7px;padding:0 18px 12px;overflow-x:auto}
.sl-chip{flex:0 0 auto;padding:7px 12px;border:1px solid var(--border);border-radius:999px;background:var(--bg);color:var(--muted);font-size:11px;font-weight:600}
.sl-chip.on{border-color:var(--primary);background:var(--primary);color:#031F1D}
.app.light .sl-chip.on{color:#fff}
.sl-picklist{overflow-y:auto;padding:0 12px 18px}
.sl-pick{position:relative;display:flex;align-items:center;gap:12px;padding:12px 8px;border-top:1px solid var(--border);cursor:pointer}
.sl-pick input{position:absolute;opacity:0;pointer-events:none}
.sl-box{flex:0 0 24px;width:24px;height:24px;display:grid;place-items:center;border:1.5px solid var(--border);border-radius:8px;color:transparent}
.sl-pick input:checked + .sl-box{border-color:var(--primary);background:var(--primary);color:#031F1D}
.sl-pick input:focus-visible + .sl-box{outline:2px solid var(--primary);outline-offset:2px}
.sl-pick-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.sl-pick-t b{font-size:12px;overflow-wrap:anywhere}
.sl-pick-t small{color:var(--muted);font-size:10px}
.sl-pick strong{font-size:12px;color:var(--primary);white-space:nowrap}
.sl-note{margin:0 0 14px;padding:10px 12px;border:1px solid var(--red);border-radius:10px;color:var(--red);font-size:12px;line-height:1.5}
.sl-st{padding:2px 8px;border-radius:999px;background:var(--panel-hover);color:var(--warning);font-size:10px;font-weight:700}
.sl-st.failed,.sl-st.review{color:var(--red)}
.sl-act{padding:2px 8px;border:1px solid var(--border);border-radius:8px;background:var(--panel);color:var(--primary);font-size:10px;font-weight:700}
@keyframes sl-up{from{transform:translateY(26px);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.sl-sheet{animation:none}.sl-switch i{transition:none}}

@media (max-width:640px){
  .sl-tags{grid-template-columns:minmax(0,1fr)}
  .sl-cols{display:none}
  .sl-row{grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"who time" "offer offer";row-gap:9px}
  .sl-who{grid-area:who}
  .sl-time{grid-area:time}
  .sl-offer{grid-area:offer;padding-left:46px}
  .sl-ph-d{display:none}
  .sl-ph-m{display:block}
}
`