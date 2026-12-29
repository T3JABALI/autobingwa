import { useEffect, useState } from 'react'
import { smartOffers as BUNDLED, GROUPS as BUNDLED_GROUPS } from './smartCatalog.js'
import { loadCatalog, cachedCatalog } from './catalog.js'
import VerifiedBadge from '../home/VerifiedBadge.jsx'
import { CatIcon, catOf, maskUssd } from '../../Offers.jsx'
import { engine } from '../../engine/index.js'

const t12 = (v) => {
  if (!v) return ''
  const [h, m] = v.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}
const noWindow = () => ({ on: false, from: '06:00', until: '22:00', altId: '', notify: false, msg: '' })
const TrayArrow = ({ up = false, size = 22 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {up ? (
      <>
        <path d="M12 15V5" />
        <path d="M7.5 9 12 4.5 16.5 9" />
      </>
    ) : (
      <>
        <path d="M12 5v10" />
        <path d="M7.5 11 12 15.5 16.5 11" />
      </>
    )}
    <path d="M5 19.5h14" />
  </svg>
)
// Compact time like "7PM" or "7:30PM"
const t12s = (v) => {
  if (!v) return ''
  const [h, m] = v.split(':').map(Number)
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h >= 12 ? 'PM' : 'AM'}`
}

const TimerIcon = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 2h4" />
    <path d="M12 14l3-3" />
    <circle cx="12" cy="14" r="8" />
  </svg>
)
export default function SmartPlans({ owned = [], onDownload = () => {} }) {
  const [cat, setCat] = useState(() => cachedCatalog())
  const [loaded, setLoaded] = useState(false)
  const [group, setGroup] = useState(null)
  const [q, setQ] = useState('')
  const [pick, setPick] = useState(null)
  const [price, setPrice] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    let alive = true
    loadCatalog().then((c) => {
      if (!alive) return
      if (c) setCat(c)
      setLoaded(true)
    })
    return () => { alive = false }
  }, [])

  // The server catalog. The bundled list is only used if the server was never reachable.
  const plans = cat ? cat.plans : loaded ? BUNDLED : []
  const groups = cat ? cat.groups : loaded ? BUNDLED_GROUPS : []
  const active = groups.includes(group) ? group : groups[0]

  // One plan can be saved several times at different prices
  const copiesOf = (o) => owned.filter((x) => x.smart && x.sid === o.sid)
  const isOld = (o, m) => {
    if (Number(o.rev || 0) > Number(m.catRev || 0)) return true
    if (o.ussd !== m.ussd) return true
    const a = o.sig && o.sig.learnedAt, b = m.sig && m.sig.learnedAt
    return Boolean(a) && a !== b
  }
  const stale = (o) => copiesOf(o).some((m) => isOld(o, m))
  const list = plans.filter(
    (o) => o.group === active && o.name.toLowerCase().includes(q.toLowerCase())
  )

  const open = (o) => {
    const used = owned.some((x) => Number(x.price) === Number(o.safPrice))
    setPick(o)
    setPrice(used ? '' : String(o.safPrice))
    setErr('')
  }

  const save = () => {
    const p = Number(price)
    if (!p || p <= 0) return setErr('Enter your selling price')
       const clash = owned.find((o) => Number(o.price) === p)
    if (clash) return setErr(`KES ${p} is already used by ${clash.name}. Each offer needs its own price.`)
      onDownload({
      id: Date.now(),
      sid: pick.sid,
      smart: true,
      signature: true, // shows the verified tick and locks the USSD in Offers
      sig: pick.sig || null, // the learned steps from the catalog
      sigLearned: Boolean(pick.sig),
      sigEnabled: true,
      catRev: pick.rev || 0, // lets the app keep this plan up to date by itself
      catTw: pick.tw ? { on: Boolean(pick.tw.on), from: pick.tw.from, until: pick.tw.until } : null,
      category: pick.group.toUpperCase(),
      name: pick.name,
      ussd: pick.ussd,
      steps: pick.steps,
      price: p,
      safPrice: pick.safPrice,
      payment: 'Till SIM',
      execSim: 'Default',
      notifSim: 'SIM 2',
      type: 'Advanced',
      autoRetry: false,
      retryCount: 1,
      retryPending: false,
      retryFailed: true,
      points: false,
      enabled: true,
      tw: pick.tw ? { ...noWindow(), ...pick.tw } : noWindow(),
      updated: new Date().toLocaleString(),
    })
    setPick(null)
  }
  // Replaces the old path with the new one. Keeps the user's price, SIMs and retry settings.
  const update = (o) => {
    copiesOf(o).forEach((m) => {
      const safPrice = m.custom && m.custom.safPrice ? m.safPrice : o.safPrice
      onDownload({
        ...m,
        sig: o.sig || null,
        sigLearned: Boolean(o.sig),
        sigEnabled: true,
        sigAuto: false,
        catRev: o.rev || 0,
        catTw: o.tw ? { on: Boolean(o.tw.on), from: o.tw.from, until: o.tw.until } : null,
        category: o.group.toUpperCase(),
        name: m.custom && m.custom.name ? m.name : o.name,
        ussd: o.ussd,
        steps: o.steps,
        safPrice,
        tw: { ...(m.tw || noWindow()), on: Boolean(o.tw && o.tw.on), ...(o.tw ? { from: o.tw.from, until: o.tw.until } : {}) },
        updated: new Date().toLocaleString(),
      })
      engine.refreshUssd(m.id, o.ussd, safPrice)
    })
  }
  return (
    <div className="sig sp">
      <div className="offers-head">
        <h2>Smart Data Plans</h2>
      </div>

      <div className="chips">
        {groups.map((g) => (
          <button key={g} className={`chip ${active === g ? 'on' : ''}`} onClick={() => setGroup(g)}>
            {g}
          </button>
        ))}
      </div>

      <input className="sig-search" placeholder="Search plans" value={q} onChange={(e) => setQ(e.target.value)} />

      {!loaded && !cat && <div className="empty"><b>Loading plans…</b></div>}
      {(loaded || cat) && groups.length === 0 && (
        <div className="empty">
          <b>No plans yet</b><br />
          New plans appear here as soon as they are ready
        </div>
      )}
      {groups.length > 0 && list.length === 0 && (
        <div className="empty"><b>No plans found</b></div>
      )}

      {list.map((o) => (
        <div key={o.sid} className="sp-row">
          <div className="sp-name">
            <CatIcon size={24} category={catOf({ name: o.name, category: String(o.group || '').toUpperCase() })} />
            <b>{o.name}</b>
            <VerifiedBadge />
            
          </div>
          <div className="sp-price">KES {o.safPrice}</div>
            <div className="sp-meta">
            <code className="sp-ussd">{maskUssd(o.ussd)}</code>
            {o.tw && o.tw.on && (
              <span className="sp-time">
                <span className="sp-hg" aria-hidden="true">⏳</span>
                {t12s(o.tw.from)}–{t12s(o.tw.until)}
              </span>
            )}
          </div>
          {stale(o) ? (
            <button className="icon-btn sp-dl sp-dl-ico sp-dl-upd" onClick={() => update(o)} aria-label={`Update ${o.name}`}>
              <TrayArrow up size={18} />
              <span>Update</span>
            </button>
          ) : (
            <button className="icon-btn sp-dl sp-dl-ico" onClick={() => open(o)} aria-label={`Download ${o.name}`}>
              <TrayArrow />
            </button>
          )}
        
        </div>
      ))}

      {pick && (
        <div className="sheet-back" onClick={() => setPick(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-body">
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CatIcon size={32} category={catOf({ name: pick.name, category: String(pick.group || '').toUpperCase() })} />
                {pick.name} <VerifiedBadge />
              </h3>
              <small className="muted-line">
                {maskUssd(pick.ussd)} · Safaricom price KES {pick.safPrice} (locked)
              </small>
              {pick.tw && pick.tw.on && (
                <small className="muted-line">
                  Only sold between {t12s(pick.tw.from)} and {t12s(pick.tw.until)}. Choose what to sell outside
                  these hours in the offer's time window.
                </small>
              )}
              <label className="field">
                <span>Your selling price (KES)</span>
                <input type="number" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
              </label>
                            {owned.some((o) => Number(o.price) === Number(price)) && (
                <p className="err">
                  KES {price} is already used by {owned.find((o) => Number(o.price) === Number(price)).name}. Choose a different price.
                </p>
              )}
              {err && !owned.some((o) => Number(o.price) === Number(price)) && <p className="err">{err}</p>}
            </div>
            <div className="sheet-bar">
              <button className="btn ghost" onClick={() => setPick(null)}>Cancel</button>
              <button className="btn" onClick={save}>Save to my offers</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}