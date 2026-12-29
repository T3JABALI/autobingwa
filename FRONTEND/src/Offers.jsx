import { memo, useCallback, useRef, useState } from 'react'
import { applyEdit, checkUssd, normalizeUssd } from './engine/offerRules.js'
import { learnSignature, ussdServiceEnabled, isNative } from './engine/native.js'
import { parseMenu } from './engine/signature.js'
import { loadConfig } from './engine/config.js'
import { confirmDialog } from './features/ui/dialog.js'
import VerifiedBadge from './features/home/VerifiedBadge.jsx'
import FingerprintIcon from './features/home/FingerprintIcon.jsx'
import Icon from './features/ui/Icons.jsx'
import { useBackHandler } from './features/ui/useBack.js'
import { Select, TimeField } from './features/ui/Pickers.jsx'
import FindOffers from './FindOffers.jsx'
import { useStalePlans, updateFromPlan, needsSignature, LearnSheet } from './features/smartplans/OfferAlerts.jsx'
const CATS = ['ALL', 'DATA', 'TUNUKIWA', 'MINUTES', 'SMS']
const PICK = ['DATA', 'MINUTES', 'SMS', 'TUNUKIWA'] // the four categories an offer can be added under
const DEFAULT_NOTIFY = 'Hi {name}, your {offer} has been sent. Thank you for buying!'
const RED = '#e5484d'

// The offer's category: the one picked, otherwise worked out from its name
export const catOf = (o) => {
  if (PICK.includes(o.category)) return o.category
  const s = `${o.name || ''} ${o.category || ''}`.toLowerCase()
  if (/sms/.test(s)) return 'SMS'
  if (/minutes|mins?(\s|$)/.test(s)) return 'MINUTES'
  if (/tunukiwa/.test(s)) return 'TUNUKIWA'
  return 'DATA'
}
// Smart plans show only the first step, e.g. *544#
export const maskUssd = (u) => {
  const m = String(u || '').match(/^\*\d+/)
  return m ? `${m[0]}#` : ''
}
const CAT_PATHS = {
  DATA: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>,
  MINUTES: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />,
  SMS: <><path d="M4 5h16v11H10l-6 4z" /><path d="M8 9.5h8M8 12.5h5" /></>,
  TUNUKIWA: <><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M5 12v8h14v-8" /><path d="M12 8v12" /><path d="M12 8c-2-4-6-3-5 0 .6 1.6 3.6 1 5 0zM12 8c2-4 6-3 5 0-.6 1.6-3.6 1-5 0z" /></>,
}

export function CatIcon({ category, size = 40 }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: size, height: size, borderRadius: size < 40 ? 8 : 12, flexShrink: 0, marginRight: size < 40 ? 0 : 10,
        display: 'grid', placeItems: 'center',
        background: 'var(--muted-bg, #E6EDFF)', color: 'var(--accent-color, #1F5EFF)',
      }}
    >
      <svg viewBox="0 0 24 24" width={Math.round(size * 0.55)} height={Math.round(size * 0.55)} fill="none" stroke="currentColor"
        strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {CAT_PATHS[category] || CAT_PATHS.DATA}
      </svg>
    </span>
  )
}

const isVerified = (o) => Boolean(o.smart || o.signature || (o.sigLearned && o.sigEnabled))
const isLocked = (o) => Boolean(o.smart || o.signature)

// true when another offer already uses this price
const priceTaken = (offers, price, id) =>
  offers.some((o) => o.id !== id && Number(o.price) === Number(price))
// offers whose time window sends customers to this offer outside their hours
const relyingOn = (offers, id) =>
  offers.filter((x) => x.id !== id && x.tw && x.tw.on && String(x.tw.altId) === String(id))
const t12 = (v) => {
  if (!v) return ''
  const [h, m] = v.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}
const defaultWindow = () => ({ on: false, from: '06:00', until: '22:00', altId: '', notify: false, msg: '' })
const blank = () => ({
  id: Date.now(), isNew: true, name: '', category: 'DATA', ussd: '', price: '', safPrice: '',
  payment: 'Till SIM', execSim: 'Default', notifSim: 'SIM 2', type: '',
  autoRetry: false, retryCount: 1, retryPending: false, retryFailed: true, retryConn: false,
  autoReschedule: false, rescheduleTime: '06:00',
  notifyOn: false, notifyMsg: '',
  points: false, enabled: true, tw: defaultWindow(),
})

// The settings an Edit can change, in one clean shape (used to save and to see whether anything changed)
const toPatch = (s, lock) => {
  const p = {
    name: String(s.name || '').trim(),
    ussd: normalizeUssd(s.ussd),
    price: Number(s.price),
    safPrice: Number(s.safPrice) || 0,
    autoRetry: Boolean(s.autoRetry),
    retryCount: Math.min(10, Math.max(1, Number(s.retryCount) || 1)),
    retryPending: Boolean(s.retryPending),
    retryFailed: s.retryFailed !== false,
    autoReschedule: Boolean(s.autoReschedule),
    rescheduleTime: s.rescheduleTime || '06:00',
    notifyOn: Boolean(s.notifyOn),
    notifyMsg: String(s.notifyMsg || '').trim(),
  }
  if (!lock) p.category = catOf(s)
  return p
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch (e) {
    try {
      const t = document.createElement('textarea')
      t.value = text
      t.style.position = 'fixed'
      t.style.opacity = '0'
      document.body.appendChild(t)
      t.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(t)
      return ok
    } catch (e2) {
      return false
    }
  }
}

function Switch({ on, onChange, label, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`of-switch ${on ? 'on' : ''}`}
      onClick={() => onChange(!on)}
    >
      <i />
    </button>
  )
}

function Sheet({ title, onClose, children, footer }) {
  // Back closes the sheet. SignatureSheet passes a no-op while learning, so back cannot interrupt a dial.
  useBackHandler(() => { onClose() })
  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-body">
          <h3>{title}</h3>
          {children}
        </div>
        <div className="sheet-bar">{footer}</div>
      </div>
    </div>
  )
}
const OfferCard = memo(function OfferCard({ o, menuOpen, menuDir, onToggle, onMenu, onCloseMenu, onSheet, onCopy, onRemove, stale, onUpdate }) {
  const win = Boolean(o.tw && o.tw.on)
  return (
    <div className={`of-card ${o.enabled ? '' : 'off'}`}>
      <div className="of-top">
             <div className="of-title">
          <CatIcon category={catOf(o)} />
          <b>{o.name}</b>
          {isVerified(o) && <VerifiedBadge />}
        </div>
        <Switch on={o.enabled} onChange={() => onToggle(o)} label={`Turn ${o.name} ${o.enabled ? 'off' : 'on'}`} />
      </div>

      <div className="of-mid">
        <span className="of-price">KES {o.price}</span>
        <code className="of-ussd">{o.smart ? maskUssd(o.ussd) : o.ussd}</code>
      </div>

      {stale && (
        <button className="of-alert" onClick={() => onUpdate([o.id])}>
          {stale.ussd !== o.ussd ? 'USSD code changed. Tap to update' : 'Plan updated. Tap to update'}
        </button>
      )}

      <div className="of-bottom">
        <button className={`of-win ${win ? 'glow' : ''}`} aria-label="Time window" onClick={() => onSheet('window', o)}>
          <span className="of-ico"><Icon name="timer" size={20} /></span>
          {win && <small>{t12(o.tw.from)} to {t12(o.tw.until)}</small>}
        </button>

        <div className="of-menuwrap">
          <button
            className="of-dots"
            aria-label={`More actions for ${o.name}`}
            onClick={(e) => onMenu(o.id, e.currentTarget.getBoundingClientRect().top > window.innerHeight / 2 ? 'up' : 'down')}
          >⋮</button>
          {menuOpen && (
            <>
              <button className="of-scrim" aria-label="Close menu" onClick={onCloseMenu} />
              <div className={`of-pop ${menuDir || 'down'}`}>
                <button onClick={() => onSheet('settings', o)}><span><Icon name="gear" /></span> Settings</button>
                <button onClick={() => onSheet('edit', o)}><span><Icon name="edit" /></span> Edit</button>
                {!o.smart && <button onClick={() => onCopy(o)}><span><Icon name="copy" /></span> Copy USSD</button>}
                <button onClick={() => onSheet('window', o)}><span><Icon name="timer" /></span> Time Window</button>
                <button onClick={() => onSheet('signature', o)}><span><FingerprintIcon size={18} /></span> Signature</button>
                <button onClick={() => onSheet('reply', o)}><span><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg></span> Auto Reply</button>
                <button className="danger" onClick={() => onRemove(o)}><span><Icon name="trash" /></span> Delete</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
})

export default function Offers({ offers = [], onSave = () => {}, onDelete = () => {} }) {
  const [cat, setCat] = useState('ALL')
  const [menu, setMenu] = useState(false)
  const [cardMenu, setCardMenu] = useState(null)
  const [menuDir, setMenuDir] = useState('down')
  const [sheet, setSheet] = useState(null)
  const [note, setNote] = useState('')
  const fileRef = useRef(null)

  const shown = cat === 'ALL' ? offers : offers.filter((o) => catOf(o) === cat)
  const enabledCount = offers.filter((o) => o.enabled).length
  const stale = useStalePlans(offers)
  const unlearnt = offers.filter((o) => !stale.has(o.id) && needsSignature(o))

  // Always the latest props, so the handlers below can stay the same between renders (keeps the cards from re-drawing)
  const live = useRef({})
  live.current = { onSave, onDelete, offers }

  const flash = useCallback((m) => {
    setNote(m)
    setTimeout(() => setNote(''), 3000)
  }, [])
  const save = (o) => {
    onSave(o)
    setSheet(null)
    flash('Saved')
  }
  const toggle = useCallback(async (o) => {
    if (o.enabled) {
      const deps = relyingOn(live.current.offers, o.id)
      if (deps.length) {
        const ok = await confirmDialog(
          `${deps.map((d) => d.name).join(', ')} uses ${o.name} outside its time window. If you switch ${o.name} off, that time window will be switched off and ${deps.length > 1 ? 'those offers' : 'that offer'} will sell at all hours.`,
          { title: 'Switch off offer?', confirmLabel: 'Switch off', danger: true }
        )
        if (!ok) return
        // Same rule as delete: a window cannot rely on an offer that is off
        deps.forEach((d) => live.current.onSave({ ...d, tw: { ...d.tw, on: false, altId: '' } }))
      }
    }
    live.current.onSave({ ...o, enabled: !o.enabled })
  }, [flash])
  const openMenu = useCallback((id, dir) => {
    setMenuDir(dir)
    setCardMenu((c) => (c === id ? null : id))
  }, [])
  const closeMenu = useCallback(() => setCardMenu(null), [])
  // Back closes an open ⋮ menu first. Sheets handle their own back (see Sheet).
  useBackHandler(() => {
    if (cardMenu) { setCardMenu(null); return }
    if (menu) { setMenu(false); return }
    return false
  }, Boolean(cardMenu || menu))
  const openSheet = useCallback((type, o) => {
    setCardMenu(null)
    setSheet({ type, offer: o })
  }, [])
  const copyUssd = useCallback(async (o) => {
    setCardMenu(null)
    flash((await copyText(o.ussd)) ? 'USSD copied' : 'Could not copy the USSD')
  }, [flash])
  const remove = useCallback(async (o) => {
    setCardMenu(null)
    const deps = relyingOn(live.current.offers, o.id)
    const warn = deps.length
      ? `${o.name} will be removed for good. ${deps.map((d) => d.name).join(', ')} uses it outside its time window, so the time window will be switched off and ${deps.length > 1 ? 'those offers' : 'that offer'} will sell at all hours.`
      : `${o.name} will be removed for good.`
    if (await confirmDialog(warn, { title: 'Delete offer?', confirmLabel: 'Delete', danger: true })) {
      // Switch off the window on every offer that used this one as its alternative
      deps.forEach((d) => live.current.onSave({ ...d, tw: { ...d.tw, on: false, altId: '' } }))
      live.current.onDelete(o.id)
      flash('Offer deleted')
    }
  }, [flash])

  live.current.stale = stale
  const updatePlans = useCallback((ids) => {
    ids.forEach((id) => {
      const o = live.current.offers.find((x) => x.id === id)
      const plan = live.current.stale.get(id)
      if (o && plan) updateFromPlan(o, plan, live.current.onSave)
    })
    flash('Updated')
  }, [flash])

  function exportOffers() {
    const blob = new Blob([JSON.stringify(offers, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'autobingwa-offers.json'
    a.click()
    URL.revokeObjectURL(url)
    flash(`Exported ${offers.length} offers`)
  }

  function importOffers(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result))
        const list = (Array.isArray(data) ? data : data.offers) || []
        // skip bad offers and any offer whose price is already used
        const seen = [...offers]
        const ok = []
        for (const o of list) {
          if (!o || !o.name || checkUssd(o.ussd) || priceTaken(seen, o.price, o.id)) continue
          ok.push(o)
          seen.push(o)
        }
        // a window with no enabled alternative is switched off instead of imported broken
        const final = [...offers, ...ok]
        const cleaned = ok.map((o) =>
          o.tw && o.tw.on && !final.some((x) => x.id !== o.id && String(x.id) === String(o.tw.altId) && x.enabled)
            ? { ...o, tw: { ...o.tw, on: false, altId: '' } }
            : o)
        cleaned.forEach((o, i) => onSave({ ...o, execSim: 'Default', id: o.id || Date.now() + i }))
        flash(`Imported ${ok.length} of ${list.length} offers`)
      } catch (err) {
        flash('That file could not be read')
      }
    }
    reader.readAsText(file)
  }

  return (
    <div className="of">
      <div className="of-head">
        <h2>Offers</h2>
        <span className="of-count">{enabledCount}/{offers.length}</span>
        <div className="of-menuwrap">
          <button className="of-dots" aria-label="Import or export offers" onClick={() => setMenu(!menu)}>⋮</button>
          {menu && (
            <>
              <button className="of-scrim" aria-label="Close menu" onClick={() => setMenu(false)} />
              <div className="of-pop">
                <button onClick={() => { setMenu(false); fileRef.current && fileRef.current.click() }}>
                  <span>📥</span> Import offers
                </button>
                <button onClick={() => { setMenu(false); exportOffers() }}>
                  <span>📤</span> Export offers
                </button>
              </div>
            </>
          )}
        </div>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importOffers} />
      </div>

      <div className="of-cats" role="tablist">
        {CATS.map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={cat === c}
            className={`of-cat ${cat === c ? 'on' : ''}`}
            onClick={() => setCat(c)}
          >
            {c}
          </button>
        ))}
      </div>

      {note && <p className="of-note" role="status">{note}</p>}

      {stale.size > 0 && (
        <button className="of-alert" onClick={() => updatePlans([...stale.keys()])}>
          {[...stale].some(([id, p]) => offers.find((o) => o.id === id)?.ussd !== p.ussd)
            ? 'USSD codes have changed' : 'Plan updates are ready'} ({stale.size}). Tap to update
        </button>
      )}
      {unlearnt.length > 0 && (
        <button className="of-alert" onClick={() => setSheet({ type: 'learn', ids: unlearnt.map((o) => o.id) })}>
          {unlearnt.length} {unlearnt.length === 1 ? 'offer has' : 'offers have'} no saved signature. Tap to learn
        </button>
      )}

      {shown.length === 0 && (
        <div className="empty">
          <b>No offers here</b><br />
          Download plans from Smart Data Plans or tap + to add one
        </div>
      )}

      {shown.map((o) => (
        <OfferCard
          key={o.id}
          o={o}
          menuOpen={cardMenu === o.id}
          menuDir={cardMenu === o.id ? menuDir : ''}
          onToggle={toggle}
          onMenu={openMenu}
          onCloseMenu={closeMenu}
          onSheet={openSheet}
          onCopy={copyUssd}
          onRemove={remove}
          stale={stale.get(o.id)}
          onUpdate={updatePlans}
        />
      ))}

      <button className="fab" aria-label="Add offer" onClick={() => setSheet({ type: 'choose' })}>
        <span className="fab-plus">+</span>
        <span>ADD OFFER</span>
      </button>
      {sheet && sheet.type === 'choose' && (
        <Sheet title="Add offer" onClose={() => setSheet(null)}
          footer={<button className="btn ghost" onClick={() => setSheet(null)}>Cancel</button>}>
          <button className="btn" onClick={() => setSheet({ type: 'edit', offer: blank() })}>Add new offer</button>
          <button className="btn ghost" onClick={() => setSheet({ type: 'find' })}>Find what your SIM sells</button>
        </Sheet>
      )}
      {sheet && sheet.type === 'find' && (
        <FindOffers Sheet={Sheet} blank={blank} offers={offers} replace={sheet.offer} onSave={onSave} onClose={() => setSheet(null)} />
      )}
      {sheet && sheet.type === 'learn' && (
        <LearnSheet Sheet={Sheet} ids={sheet.ids} offers={offers} onSave={onSave}
          onFind={(o) => setSheet({ type: 'find', offer: o })} onClose={() => setSheet(null)} />
      )}
      {sheet && sheet.type === 'edit' && (
        <EditSheet start={sheet.offer} offers={offers} onClose={() => setSheet(null)} onSave={save} />
      )}
      {sheet && sheet.type === 'settings' && (
        <SettingsSheet start={sheet.offer} onClose={() => setSheet(null)} onSave={save} />
      )}
      {sheet && sheet.type === 'window' && (
        <WindowSheet start={sheet.offer} offers={offers} onClose={() => setSheet(null)} onSave={save} />
      )}
      {sheet && sheet.type === 'reply' && (
        <OfferReplySheet start={sheet.offer} onClose={() => setSheet(null)} onSave={save} />
      )}
      {sheet && sheet.type === 'signature' && (
        <SignatureSheet start={sheet.offer} onClose={() => setSheet(null)} onSave={save} />
      )}
    </div>
  )
}

function EditSheet({ start, offers, onClose, onSave }) {
  const [f, setF] = useState(() => ({
    ...start,
    category: catOf(start),
    notifyOn: Boolean(start.notifyOn),
    notifyMsg: start.notifyMsg || '',
  }))
  const [err, setErr] = useState('')
  const lock = isLocked(start)
  const ussdLocked = Boolean(start.smart) && !start.isNew // smart plan USSD comes from the admin
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }))

  // Live check: another offer already uses the price being typed
  const typedPrice = Number(f.price)
  const dupeOffer = typedPrice > 0
    ? offers.find((o) => o.id !== start.id && Number(o.price) === typedPrice)
    : null

  function turnNotify(on) {
    setF((p) => ({ ...p, notifyOn: on, notifyMsg: on && !p.notifyMsg ? DEFAULT_NOTIFY : p.notifyMsg }))
  }

  function save() {
    const patch = toPatch(f, false)
    if (ussdLocked) patch.ussd = normalizeUssd(start.ussd)
    if (!patch.name) return setErr('Enter the offer name')
    const bad = checkUssd(patch.ussd)
    if (bad) return setErr(bad)
    if (!patch.price || patch.price <= 0) return setErr('Enter the amount')
    if (priceTaken(offers, patch.price, start.id)) {
      const other = offers.find((o) => o.id !== start.id && Number(o.price) === Number(patch.price))
      return setErr(`KES ${patch.price} is already used by ${other.name}. Each offer needs its own price.`)
    }
    if (patch.notifyOn && !patch.notifyMsg) return setErr('Write the SMS message for the customer')
    const stamp = new Date().toLocaleString()

    if (start.isNew) {
      const { isNew, ...rest } = f
      return onSave({ ...rest, ...patch, updated: stamp })
    }
    // Nothing changed: just close, so the signature is not switched off for no reason
    const was = toPatch(start, false)
    if (JSON.stringify(patch) === JSON.stringify(was)) return onClose()
    // Smart plans: save the edit directly. The signature is never touched.
    // 'custom' remembers which fields you changed, so a catalog update does not overwrite them.
    if (start.smart) {
      const custom = { ...(start.custom || {}) }
      for (const k of ['name', 'safPrice']) if (patch[k] !== was[k]) custom[k] = true
      return onSave({ ...start, ...patch, custom, updated: stamp })
    }
    // A manual offer's signature is switched off, so it is learnt again.
    onSave({ ...applyEdit(start, patch), updated: stamp })
  }

  return (
    <Sheet
      title={start.isNew ? 'Add offer' : 'Edit offer'}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save}>Save</button>
        </>
      }
    >
      {lock && <p className="of-hint">This is a verified Smart plan. You can change everything here except its USSD code and signature, which come from AutoBingwa.</p>}
      {!lock && !start.isNew && start.sigLearned && (
        <p className="of-hint">Saving a change switches this offer's signature off. You will need to learn it again.</p>
      )}

      <label className="field"><span>Offer name</span>
        <input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="1GB 1HR" />
      </label>

      <div className="field"><span>Category</span>
        <Select title="Category" value={f.category} onChange={(v) => set('category', v)}
          options={PICK.map((c) => ({ value: c, label: c.charAt(0) + c.slice(1).toLowerCase() }))} />
      </div>

      <label className="field"><span>USSD code</span>
        <input
          value={ussdLocked ? maskUssd(f.ussd) : f.ussd}
          onChange={(e) => set('ussd', e.target.value)}
          placeholder="*180*5*2*AB*1*1#"
          readOnly={ussdLocked}
          disabled={ussdLocked}
          style={ussdLocked ? { opacity: 0.6 } : undefined}
        />
        <small>
          {ussdLocked
            ? 'This USSD path was learned by the admin and cannot be edited.'
            : 'Use AB where the customer phone number goes.'}
        </small>
      </label>

      <div className="two">
        <label className="field"><span>Amount (KES)</span>
          <input type="number" inputMode="decimal" value={f.price} onChange={(e) => set('price', e.target.value)} />
        </label>
        <label className="field"><span>Safaricom price (KES)</span>
          <input type="number" inputMode="decimal" value={f.safPrice} onChange={(e) => set('safPrice', e.target.value)} />
        </label>
      </div>
      {dupeOffer && (
        <p role="alert" style={{ color: RED, fontWeight: 700, fontSize: 14, margin: '-4px 0 12px' }}>
          KES {typedPrice} is already used by {dupeOffer.name}. Each offer needs its own price.
        </p>
      )}

      <div className="switch-row">
        <div><b>Auto reschedule to the next day</b><small>If a purchase fails, save it for tomorrow and try again then</small></div>
        <Switch on={Boolean(f.autoReschedule)} onChange={(v) => set('autoReschedule', v)} label="Auto reschedule next day" />
      </div>
      {f.autoReschedule && (
        <div className="field"><span>Time the next day</span>
          <TimeField title="Time the next day" value={f.rescheduleTime || '06:00'} onChange={(v) => set('rescheduleTime', v)} />
        </div>
      )}

      <div className="switch-row">
        <div><b>Notify the customer</b><small>Send an SMS after this offer is bought</small></div>
        <Switch on={Boolean(f.notifyOn)} onChange={turnNotify} label="Notify the customer" />
      </div>
      {f.notifyOn && (
        <label className="field"><span>SMS message</span>
          <textarea className="of-area" rows="3" value={f.notifyMsg} onChange={(e) => set('notifyMsg', e.target.value)} />
          <small>You can use {'{name}'}, {'{offer}'}, {'{amount}'} and {'{phone}'}.</small>
        </label>
      )}

      {err && <p className="err" role="alert" style={{ color: RED, fontWeight: 700 }}>{err}</p>}
    </Sheet>
  )
}

function SettingsSheet({ start, onClose, onSave }) {
  const [s, setS] = useState(() => ({
    type: start.type === 'Express' ? 'Express' : 'Advanced',
    execSim: ['Default', 'SIM 1', 'SIM 2'].includes(start.execSim) ? start.execSim : 'Default',
    retryConn: Boolean(start.retryConn),
    retryFailed: Boolean(start.autoRetry) && start.retryFailed !== false,
    retryPending: Boolean(start.autoRetry) && Boolean(start.retryPending),
    retryCount: Math.min(10, Math.max(1, Number(start.retryCount) || 1)),
  }))
  const set = (k, v) => setS((p) => ({ ...p, [k]: v }))
  const anyRetry = s.retryConn || s.retryFailed || s.retryPending

  // Saved directly (not through applyEdit), so changing settings never switches a signature off
  function save() {
    onSave({
      ...start,
      type: s.type,
      execSim: s.execSim,
      retryConn: s.retryConn,
      retryFailed: s.retryFailed,
      retryPending: s.retryPending,
      retryCount: s.retryCount,
      autoRetry: anyRetry,
      updated: new Date().toLocaleString(),
    })
  }

  return (
    <Sheet
      title="Offer settings"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save}>Save</button>
        </>
      }
    >
      <p className="of-hint"><b>{start.name}</b> · KES {start.price}</p>

      <div className="switch-row">
        <div><b>Advanced mode</b><small>Types each menu step, one by one</small></div>
        <Switch on={s.type === 'Advanced'} onChange={(v) => set('type', v ? 'Advanced' : 'Express')} label="Advanced mode" />
      </div>
      <div className="switch-row">
        <div><b>Express mode</b><small>Sends the whole code in one dial</small></div>
        <Switch on={s.type === 'Express'} onChange={(v) => set('type', v ? 'Express' : 'Advanced')} label="Express mode" />
      </div>

      <div className="field">
        <span><Icon name="sim" size={14} /> SIM card</span>
        <Select title="SIM card" value={s.execSim} onChange={(v) => set('execSim', v)}
          options={['Default', 'SIM 1', 'SIM 2']} />
      </div>

      <div className="switch-row">
        <div><b>Retry connection problem</b><small>Try again after a connection problem or an invalid MMI code. May sell twice if the first attempt already went through.</small></div>
        <Switch on={s.retryConn} onChange={(v) => set('retryConn', v)} label="Connection problem retry" />
      </div>
      <div className="switch-row">
        <div><b>Retry on failed</b><small>Try again when the purchase fails</small></div>
        <Switch on={s.retryFailed} onChange={(v) => set('retryFailed', v)} label="Retry on failed" />
      </div>
      <div className="switch-row">
        <div><b>Retry on pending</b><small>Try again when the purchase stays pending with no final answer. May sell twice if the first attempt already went through.</small></div>
        <Switch on={s.retryPending} onChange={(v) => set('retryPending', v)} label="Retry on pending" />
      </div>

      {anyRetry && (
        <div className="two">
          <div className="field"><span>Number of retries</span>
            <Select title="Number of retries" value={s.retryCount} onChange={(v) => set('retryCount', Number(v))}
              options={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]} />
          </div>
        </div>
      )}
    </Sheet>
  )
}

function WindowSheet({ start, offers, onClose, onSave }) {
  const alternatives = offers.filter((x) => x.id !== start.id && x.enabled)
  const isAlt = (id) => alternatives.some((x) => String(x.id) === String(id))
  const [w, setW] = useState(() => {
    const base = { ...defaultWindow(), ...(start.tw || {}) }
    // an alternative that was deleted or switched off no longer counts
    return isAlt(base.altId) ? base : { ...base, altId: '' }
  })
  const [err, setErr] = useState('')
  const set = (k, v) => setW((p) => ({ ...p, [k]: v }))

  const altOk = isAlt(w.altId)
  const canSave = !w.on || Boolean(w.from && w.until && w.from !== w.until && altOk)

  function save() {
    if (w.on) {
      if (!w.from || !w.until) return setErr('Choose the start and end time')
      if (w.from === w.until) return setErr('The start and end time cannot be the same')
      if (!altOk) return setErr('Choose the offer to sell outside this window. It is required.')
    }
    const alt = altOk ? alternatives.find((x) => String(x.id) === String(w.altId)) : null
    onSave({ ...start, tw: { ...w, altId: alt ? alt.id : '' }, updated: new Date().toLocaleString() })
  }

  return (
    <Sheet
      title="Time window"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save} disabled={!canSave}>Save</button>
        </>
      }
    >
      <p className="of-hint"><b>{start.name}</b> · KES {start.price}</p>

      <div className="switch-row">
        <div><b>Restrict to a time window</b><small>Only sell this offer between the hours below</small></div>
        <Switch on={w.on} onChange={(v) => set('on', v)} label="Restrict to a time window" />
      </div>

      {w.on && (
        <>
          <div className="two">
            <div className="field"><span>Available from</span>
              <TimeField title="Available from" value={w.from} onChange={(v) => set('from', v)} />
            </div>
            <div className="field"><span>Available until</span>
              <TimeField title="Available until" value={w.until} onChange={(v) => set('until', v)} />
            </div>
          </div>

          <div className="field"><span>Alternative offer outside this window (required)</span>
            <Select
              title="Alternative offer"
              value={altOk ? w.altId : ''}
              onChange={(v) => set('altId', v)}
              placeholder="Choose an offer"
              options={[
                { value: '', label: 'Choose an offer' },
                ...alternatives.map((x) => ({ value: x.id, label: `${x.name} · KES ${x.price}` })),
              ]}
            />
            {alternatives.length === 0 && <small>Add or enable another offer first.</small>}
            {!altOk && alternatives.length > 0 && <small style={{ color: RED }}>Pick an offer to continue.</small>}
          </div>

          <div className="switch-row">
            <div><b>Notify the customer</b><small>Send an SMS when the alternative offer is used</small></div>
            <Switch on={w.notify} onChange={(v) => set('notify', v)} label="Notify the customer" />
          </div>
          {w.notify && (
            <label className="field"><span>SMS message</span>
              <textarea
                className="of-area"
                rows="3"
                value={w.msg}
                onChange={(e) => set('msg', e.target.value)}
                placeholder="This offer is not available now, so we sent you an alternative."
              />
            </label>
          )}
        </>
      )}

      {err && <p className="err">{err}</p>}
    </Sheet>
  )
}

const OFFER_REPLIES = [
  ['success', 'Successful Transaction', 'Hi <firstName>, your <offerName> has been sent. Thank you!'],
  ['recommended', 'Offer Already Purchased Today', 'Hi <firstName>, you have already bought this offer today.'],
  ['failed', 'Failed Transaction', 'Hi <firstName>, your <offerName> request failed. We are looking into it.'],
  ['unavailable', 'Unavailable Offer', 'Hi <firstName>, this offer is not available right now. Please contact us.'],
  ['paused', 'App Paused', 'Hi <firstName>, there is a delay. You will get your offer soon.'],
  ['newclient', 'New Client', 'Hi <firstName>, welcome and thank you for buying from us!'],
  ['blacklisted', 'Blacklisted Customer', 'Hi <firstName>, there is an issue with your account. Please contact us.'],
]

function OfferReplySheet({ start, onClose, onSave }) {
  const [r, setR] = useState(() => Object.fromEntries(OFFER_REPLIES.map(([id]) =>
    [id, { on: false, message: '', ...((start.replies || {})[id] || {}) }])))
  const [tw, setTw] = useState(() => ({ ...defaultWindow(), ...(start.tw || {}) }))
  const [err, setErr] = useState('')
  const set = (id, patch) => setR((p) => ({ ...p, [id]: { ...p[id], ...patch } }))

  function save() {
    const empty = OFFER_REPLIES.find(([id]) => r[id].on && !r[id].message.trim())
    if (empty) return setErr(`Write the message for ${empty[1]}`)
    if (tw.on && tw.notify && !tw.msg.trim()) return setErr('Write the Time window message')
    onSave({ ...start, replies: r, tw, updated: new Date().toLocaleString() })
  }

  return (
    <Sheet
      title="Auto Reply"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={save}>Save</button>
        </>
      }
    >
      <p className="of-hint"><b>{start.name}</b> · KES {start.price}<br />
        You can use {'<firstName>, <surname>, <mpesaCode>, <amount>, <offerName>, <offerPrice>'}.</p>

      <div className="switch-row">
        <div><b>Time window</b><small>{tw.on ? 'Sent when the alternative offer is bought instead' : 'Turn on Time Window for this offer first'}</small></div>
        <Switch on={Boolean(tw.on && tw.notify)} disabled={!tw.on} label="Time window reply"
          onChange={(v) => setTw((p) => ({ ...p, notify: v, msg: p.msg || 'Hi {name}, that offer is not available now, so we sent you {offer} instead.' }))} />
      </div>
      {tw.on && tw.notify && (
        <label className="field"><span>Time window message</span>
          <textarea className="of-area" rows="3" value={tw.msg} onChange={(e) => setTw((p) => ({ ...p, msg: e.target.value }))} />
          <small>Here use {'{name}, {offer}, {amount} and {phone}'}.</small>
        </label>
      )}

      {OFFER_REPLIES.map(([id, title, sample]) => (
        <div key={id}>
          <div className="switch-row">
            <div><b>{title}</b></div>
            <Switch on={r[id].on} label={title}
              onChange={(v) => set(id, { on: v, message: r[id].message || sample })} />
          </div>
          {r[id].on && (
            <label className="field"><span>Message</span>
              <textarea className="of-area" rows="3" value={r[id].message} onChange={(e) => set(id, { message: e.target.value })} />
            </label>
          )}
        </div>
      ))}

      {err && <p className="err" role="alert">{err}</p>}
    </Sheet>
  )
}

function SignatureSheet({ start, onClose, onSave }) {
  const smart = Boolean(start.smart)
  const saved = start.sig && start.sig.steps ? start.sig : null
  const locked = smart && Boolean(saved) && !start.sigAuto // a built-in signature cannot be changed. One the app learned itself can be learned again.
  const [learned, setLearned] = useState(null) // { signature, screens } from this session
  const [enable, setEnable] = useState(smart ? true : Boolean(start.sigEnabled))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const sig = learned ? learned.signature : saved

  async function learn() {
    setErr('')
    setMsg('')
    const bad = checkUssd(start.ussd)
    if (bad) return setErr(bad)
    if (!isNative()) return setErr('Learning only works in the Android app, on a phone with a SIM.')
    setBusy(true)
    try {
      if (!(await ussdServiceEnabled())) throw new Error('Turn on the AutoBingwa accessibility service first.')
      const slot = loadConfig().bingwaSim === 'SIM 1' ? 0 : 1
      const res = await learnSignature({ ussd: start.ussd, slot })
      setLearned(res)
      setEnable(res.signature.complete)
    } catch (e) {
      setErr(String(e && e.message ? e.message : e))
    } finally {
      setBusy(false)
    }
  }

  const canSave = !locked && !busy && (
    (learned && learned.signature.complete) ||
    (!learned && saved && saved.complete && enable !== Boolean(start.sigEnabled))
  )

  function save() {
    onSave({
      ...start,
      sig,
      sigLearned: true,
      sigEnabled: smart ? true : enable,
      updated: new Date().toLocaleString(),
    })
  }



  const rows = sig
    ? sig.steps.map((s, i) => {
        if (s.kind === 'input') return { ok: true, text: "Types the customer's phone number" }
        if (s.kind === 'literal') {
          return s.unmatched
            ? { ok: false, text: `Option ${s.value} was not found on the screen` }
            : { ok: true, text: `Types ${s.value}` }
        }
        const raw = learned ? (parseMenu(learned.screens[i]).find((o) => o.n === s.hint) || {}).text : ''
        return { ok: true, text: `Picks "${raw || s.label}" (option ${s.hint} today)` }
      })
    : []

  return (
    <Sheet
      title="Signature"
      onClose={busy ? () => {} : onClose}
      footer={
        locked ? (
          <button className="btn" onClick={onClose}>Close</button>
        ) : (
          <>
            <button className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn" onClick={save} disabled={!canSave}>Save signature</button>
          </>
        )
      }
    >
      <p className="of-hint">
        The signature remembers what each step of this offer should contain, so it still buys the right plan if Safaricom reorders the menu.
      </p>
      <p className="of-hint"><b>{start.name}</b> · <code>{smart ? maskUssd(start.ussd) : start.ussd}</code></p>

      {locked ? (
        <p className="of-hint"><VerifiedBadge /> This is a verified Smart plan. Its signature is built in and locked.</p>
      ) : (
        <>
          {smart && !saved && (
            <p className="of-hint">
              This plan has no saved signature yet. Learn it once here.
            </p>
          )}
          <div className="switch-row">
            <div>
              <b>Enable signature</b>
              <small>{sig && sig.complete ? 'Turn on to use the saved steps' : 'Learn the steps first, then enable'}</small>
            </div>
            <Switch on={enable} onChange={setEnable} label="Enable signature" disabled={busy || !sig || !sig.complete} />
          </div>
          <button className="btn ghost of-learn" onClick={learn} disabled={busy}>
            {busy ? 'Learning…' : sig ? 'Learn again' : 'Learn signature'}
          </button>
          <p className="of-hint">
            {busy
              ? 'Dialing the steps with the test number 0700000000. This can take up to 90 seconds. Keep the phone unlocked.'
              : 'Learning dials every step with the test number 0700000000 and stops before the last step, so nothing is bought. Stop automation first so a customer payment does not wait behind it.'}
          </p>
        </>
      )}
      {smart && learned && learned.signature.complete && (
        <p className="of-hint">Signature learned. Tap Save signature to keep it.</p>
      )}
      {smart && learned && !learned.signature.complete && (
        <p className="of-hint">Some steps could not be matched, so this signature cannot be saved. Try learning again.</p>
      )}

      {sig && !smart && (
        <>
          <b>{learned ? 'Steps found' : 'Saved steps'}</b>
          <ol className="of-steps">
            {rows.map((r, i) => <li key={i}>{r.ok ? '' : '⚠ '}{r.text}</li>)}
          </ol>
          {learned && sig.complete && (
            <p className="of-hint">The last step is the purchase. It was not sent.</p>
          )}
          {learned && !sig.complete && (
            <p className="of-hint">
              Some steps could not be matched, so this signature cannot be saved. Check the USSD code, then learn again.
            </p>
          )}
        </>
      )}

      {learned && !smart && (
        <details>
          <summary>What the phone showed at each step</summary>
          {learned.screens.map((s, i) => (
            <pre key={i} style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: '6px 0' }}>{`Step ${i + 1}\n${s}`}</pre>
          ))}
        </details>
      )}

  

      {msg && <p className="of-hint">{msg}</p>}
      {err && <p className="err">{err}</p>}
    </Sheet>
  )
}
