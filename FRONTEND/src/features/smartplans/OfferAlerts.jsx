import { useEffect, useMemo, useState } from 'react'
import { loadCatalog, cachedCatalog } from './catalog.js'
import { engine } from '../../engine/index.js'
import { learnSignature, ussdServiceEnabled, isNative } from '../../engine/native.js'
import { loadConfig } from '../../engine/config.js'
import { maskUssd } from '../../Offers.jsx'
const noWindow = () => ({ on: false, from: '06:00', until: '22:00', altId: '', notify: false, msg: '' })

// Same test the Smart Data Plans page uses to show its Update button
function isOld(plan, o) {
  if (Number(plan.rev || 0) > Number(o.catRev || 0)) return true
  if (plan.ussd !== o.ussd) return true
  const a = plan.sig && plan.sig.learnedAt
  const b = o.sig && o.sig.learnedAt
  return Boolean(a) && a !== b
}

export const needsSignature = (o) => !(o.sig && o.sig.complete && o.sigEnabled)

// Map of offer id -> newer catalog plan
export function useStalePlans(offers) {
  const [cat, setCat] = useState(() => cachedCatalog())

  useEffect(() => {
    let alive = true
    const run = () => loadCatalog()
      .then((c) => { if (alive && c) setCat(c) })
      .catch(() => {})
    run()
    const onVisible = () => { if (!document.hidden) run() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return useMemo(() => {
    const map = new Map()
    if (!cat) return map
    for (const o of offers) {
      if (!o.smart || !o.sid) continue
      const plan = cat.plans.find((p) => p.sid === o.sid)
      if (plan && isOld(plan, o)) map.set(o.id, plan)
    }
    return map
  }, [offers, cat])
}

// Takes the new path. Keeps the user's price, SIMs and retry settings.
export function updateFromPlan(o, plan, onSave) {
  const custom = o.custom || {}
  const safPrice = custom.safPrice ? o.safPrice : plan.safPrice
  onSave({
    ...o,
    sig: plan.sig || null,
    sigLearned: Boolean(plan.sig),
    sigEnabled: true,
    sigAuto: false,
    catRev: plan.rev || 0,
    catTw: plan.tw ? { on: Boolean(plan.tw.on), from: plan.tw.from, until: plan.tw.until } : null,
    category: String(plan.group || o.category).toUpperCase(),
    name: custom.name ? o.name : plan.name,
    ussd: plan.ussd,
    steps: plan.steps,
    safPrice,
    tw: { ...(o.tw || noWindow()), on: Boolean(plan.tw && plan.tw.on), ...(plan.tw ? { from: plan.tw.from, until: plan.tw.until } : {}) },
    updated: new Date().toLocaleString(),
  })
  engine.refreshUssd(o.id, plan.ussd, safPrice)
}

// Goes through the offers one by one: learn, save, next
export function LearnSheet({ Sheet, ids, offers, onSave, onFind, onClose }) {
  const [queue] = useState(ids) // fixed when opened, so saving does not reshuffle the steps
  const [i, setI] = useState(0)
  const [res, setRes] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const o = offers.find((x) => x.id === queue[i])
  const good = Boolean(res && res.signature.complete)

  const next = () => { setRes(null); setErr(''); setI((n) => n + 1) }

  async function learn() {
    setErr('')
    setRes(null)
    if (!isNative()) return setErr('Learning only works in the Android app, on a phone with a SIM.')
    setBusy(true)
    try {
      if (!(await ussdServiceEnabled())) throw new Error('Turn on the AutoBingwa accessibility service first.')
      const sim = ['SIM 1', 'SIM 2'].includes(o.execSim) ? o.execSim : loadConfig().bingwaSim
      const r = await learnSignature({ ussd: o.ussd, slot: sim === 'SIM 1' ? 0 : 1 })
      setRes(r)
      if (!r.signature.complete) setErr('Some steps did not match the menu. The path may have changed.')
    } catch (e) {
      setErr(String((e && e.message) || e))
    }
    setBusy(false)
  }

  function save() {
    onSave({ ...o, sig: res.signature, sigLearned: true, sigEnabled: true, updated: new Date().toLocaleString() })
    next()
  }

  if (!o) {
    return (
      <Sheet title="Learn signatures" onClose={onClose}
        footer={<button className="btn" onClick={onClose}>Done</button>}>
        <p className="of-hint">You have gone through all the offers. Any you skipped stay in the alert.</p>
      </Sheet>
    )
  }

  return (
    <Sheet
      title={`Learn signature ${i + 1} of ${queue.length}`}
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button className="btn ghost" disabled={busy} onClick={next}>Skip</button>
          {good
            ? <button className="btn" onClick={save}>Save and next</button>
            : <button className="btn" disabled={busy} onClick={learn}>{busy ? 'Learning…' : 'Learn signature'}</button>}
        </>
      }
    >
      <p className="of-hint"><b>{o.name}</b> · KES {o.price}<br /><code>{o.smart ? maskUssd(o.ussd) : o.ussd}</code></p>
      <p className="of-hint">Nothing is bought. Stop automation first and keep the phone unlocked.</p>
      {good && <p className="of-hint" role="status">All steps were found. Save to continue.</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {err && !o.smart && !busy && (
        <button className="btn ghost" onClick={() => onFind(o)}>Find what your SIM sells</button>
      )}
      {err && o.smart && <p className="of-hint">This is a Smart plan. Skip it for now and tap Update once AutoBingwa publishes the new path.</p>}
      {res && !o.smart && (
        <details>
          <summary>What the phone showed</summary>
          {res.screens.map((s, n) => (
            <pre key={n} style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{`Step ${n + 1}\n${s}`}</pre>
          ))}
        </details>
      )}
    </Sheet>
  )
}