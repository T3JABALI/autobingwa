import { useEffect, useRef, useState } from 'react'
import { learnSignature, ussdServiceEnabled, isNative } from './engine/native.js'
import { parseMenu } from './engine/signature.js'
import { normalizeUssd } from './engine/offerRules.js'
import { TOKEN_API } from './engine/tokenPay.js'
import { Select } from './features/ui/Pickers.jsx'
import { engine } from './engine/index.js'

const DEFAULT_PATHS = [
  { cat: 'DATA', label: 'Bingwa data', ussd: '*180*5*2*AB*{pick}*1#', hours: '' },
  { cat: 'DATA', label: 'Monthly data', ussd: '*180*5*2*AB*0*{pick}*1#', hours: '' },
  { cat: 'MINUTES', label: 'Minutes', ussd: '*544*8*2*AB*2*2*00*13*8*{pick}*1#', hours: '11pm to 7pm | 20,50' },
  { cat: 'MINUTES', label: 'Minutes', ussd: '*444*#*3*1*AB*{pick}*2*1#', hours: '' },
  { cat: 'MINUTES', label: 'Minutes', ussd: '*544*98*14*7*8*1*1*AB*1*00*98*14*8*{pick}*1*1#', hours: '7pm to 11pm' },
  { cat: 'SMS', label: 'Daily SMS', ussd: '*188*8*{daily}*{pick}*AB*1*2#', hours: '' },
  { cat: 'SMS', label: 'Weekly SMS', ussd: '*188*8*{weekly}*{pick}*AB*1*2#', hours: '' },
]

async function loadPaths() {
  try {
    const r = await fetch(TOKEN_API.replace(/\/$/, '') + '/ussd-paths')
    const d = await r.json()
    if (r.ok && d.paths && d.paths.length) {
      localStorage.setItem('ab-ussd-paths', JSON.stringify(d.paths))
      return d.paths
    }
  } catch (e) { /* offline */ }
  try { return JSON.parse(localStorage.getItem('ab-ussd-paths')) || DEFAULT_PATHS } catch (e) { return DEFAULT_PATHS }
}

const priceIn = (t) => {
  const m = t.match(/(?:k?shs?|kes|@)\s*\.?\s*(\d+)/i) || t.match(/(\d+)\s*(?:bob|\/-|\/=)/i)
  return m ? Number(m[1]) : 0
}

// "11pm to 7pm | 20,50": the hours belong to the Sh20 and Sh50 offers only
const hoursFor = (hours, price) => {
  const [when, only] = String(hours || '').split('|')
  if (only && !(only.match(/\d+/g) || []).includes(String(price))) return ''
  return when.trim()
}

// Is the phone's clock inside "7pm to 11pm"? A path limited to some offers is always read.
const openNow = (hours) => {
  if (String(hours || '').includes('|')) return true
  const m = String(hours || '').match(/(\d{1,2})\s*(am|pm)\s*to\s*(\d{1,2})\s*(am|pm)/i)
  if (!m) return true
  const to24 = (h, ap) => (Number(h) % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0)
  const from = to24(m[1], m[2])
  const until = to24(m[3], m[4])
  const now = new Date().getHours()
  return from < until ? now >= from && now < until : now >= from || now < until
}

// Walks one path and returns the packages on its menu
async function scanPath(path, slot, stopped) {
  const read = async (code) => {
    // the final "1" is a placeholder: the learner never sends the last step
    const res = await learnSignature({ ussd: code + '*1#', slot })
    return parseMenu(res.screens[res.screens.length - 1] || '')
  }
  const segs = path.ussd.replace(/#$/, '').split('*').slice(1)
  const at = segs.indexOf('{pick}')
  if (at < 0) throw new Error('Path has no {pick}')
  let code = ''
  for (const s of segs.slice(0, at)) {
    const word = (s.match(/^\{(.+)\}$/) || [])[1]
    if (!word) { code += '*' + s; continue }
    const hit = (await read(code)).find((o) => o.text.toLowerCase().includes(word.toLowerCase()))
    if (!hit) throw new Error(`"${word}" was not on the menu`)
    code += '*' + hit.n
  }
  const rest = segs.slice(at + 1).map((s) => '*' + s).join('')
  const found = []
  for (let page = 0; page < 3 && !stopped(); page++) {
    const menu = await read(code)
    let more = null
    for (const o of menu) {
      const text = o.text.trim()
      if (/^(more|next)/i.test(text)) more = o.n
      else if (!['0', '00'].includes(String(o.n)) && !/^(back|home|main menu|exit)/i.test(text)) {
        found.push({
          key: path.ussd + code + o.n, cat: path.cat, label: path.label,
          hours: hoursFor(path.hours, priceIn(text)),
          name: text, safPrice: priceIn(text), ussd: normalizeUssd(`${code}*${o.n}${rest}#`),
        })
      }
    }
    if (more === null) break
    code += '*' + more
  }
  return found
}

export default function FindOffers({ Sheet, blank, offers, replace, onSave, onClose }) {
  const [paths, setPaths] = useState(DEFAULT_PATHS)
  const [cat, setCat] = useState(['MINUTES', 'SMS'].includes(replace?.category) ? replace.category : 'DATA')
  const [sim, setSim] = useState(replace?.execSim === 'SIM 2' ? 'SIM 2' : 'SIM 1')
  const [found, setFound] = useState([])
  const [prices, setPrices] = useState({}) // key -> price, present only when ticked
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [later, setLater] = useState([]) // paths that are closed at this hour
  const stop = useRef(false)

  useEffect(() => { loadPaths().then(setPaths) }, [])

  const slot = sim === 'SIM 1' ? 0 : 1
  const list = found.filter((f) => f.cat === cat)
  const ticked = found.filter((f) => f.key in prices)
  const owned = (f) => offers.find((o) => o.id !== replace?.id && normalizeUssd(o.ussd) === f.ussd)

  async function applyToOffer() {
    const f = ticked[0]
    setErr('')
    try { await ready() } catch (e) { return setErr(e.message) }
    setBusy(`Learning signature: ${f.name}`)
    let sig = null
    try { sig = (await learnSignature({ ussd: f.ussd, slot })).signature } catch (e) { /* stays in the learn alert */ }
    const safPrice = f.safPrice || replace.safPrice
    onSave({
      ...replace, ussd: f.ussd, safPrice, sig, sigLearned: Boolean(sig),
      sigEnabled: Boolean(sig && sig.complete), updated: new Date().toLocaleString(),
    })
    engine.refreshUssd(replace.id, f.ussd, safPrice)
    setBusy('')
    onClose()
  }

  async function ready() {
    if (!isNative()) throw new Error('This only works in the Android app, on a phone with a SIM.')
    if (!(await ussdServiceEnabled())) throw new Error('Turn on the AutoBingwa accessibility service first.')
  }

  async function scan() {
    setErr('')
    setLater([])
    stop.current = false
    try {
      await ready()
      const mine = paths.filter((p) => p.cat === cat)
      const todo = mine.filter((p) => openNow(p.hours))
      const closed = mine.filter((p) => !openNow(p.hours))
      setLater(closed.map((p) => ({ cat, text: `Some ${p.label.toLowerCase()} offers run from ${p.hours} only. Come back at that time to find them.` })))
      const failed = []
      let all = []
      for (let i = 0; i < todo.length && !stop.current; i++) {
        setBusy(`Reading ${todo[i].label} menu (${i + 1} of ${todo.length})…`)
        try {
          all = all.concat(await scanPath(todo[i], slot, () => stop.current))
        } catch (e) {
          failed.push(`${todo[i].label}: ${e.message || e}`)
        }
      }
      setFound((old) => [...old.filter((f) => f.cat !== cat), ...all])
      setErr(failed.join('. ') || (all.length || closed.length ? '' : 'No offers were found.'))
    } catch (e) {
      setErr(e.message || String(e))
    }
    setBusy('')
  }

  const tick = (f) => setPrices((p) => {
    if (replace) return f.key in p ? {} : { [f.key]: '' }
    const n = { ...p }
    if (f.key in n) delete n[f.key]
    else n[f.key] = String(f.safPrice || '')
    return n
  })

  async function saveAll() {
    setErr('')
    const used = new Set(offers.map((o) => Number(o.price)))
    for (const f of ticked) {
      const p = Number(prices[f.key])
      if (!(p > 0)) return setErr(`Enter your price for ${f.name}`)
      if (used.has(p)) return setErr(`KES ${p} is used twice. Each offer needs its own price.`)
      used.add(p)
    }
    stop.current = false
    try { await ready() } catch (e) { return setErr(e.message) }
    const base = Date.now()
    for (let i = 0; i < ticked.length && !stop.current; i++) {
      const f = ticked[i]
      setBusy(`Learning signature ${i + 1} of ${ticked.length}: ${f.name}`)
      let sig = null
      try {
        const res = await learnSignature({ ussd: f.ussd, slot })
        sig = res.signature
      } catch (e) { /* saved without a signature; learn it later from the menu */ }
      const { isNew, ...empty } = blank()
      onSave({
        ...empty, id: base + i, name: f.name, category: f.cat, ussd: f.ussd,
        price: Number(prices[f.key]), safPrice: f.safPrice, type: 'Advanced', execSim: sim,
        sig, sigLearned: Boolean(sig), sigEnabled: Boolean(sig && sig.complete),
        updated: new Date().toLocaleString(),
      })
      setPrices((p) => { const n = { ...p }; delete n[f.key]; return n })
    }
    setBusy('')
    if (!stop.current) onClose()
  }

  return (
    <Sheet
      title={replace ? `New path for ${replace.name}` : 'What your SIM sells'}
      onClose={busy ? () => {} : onClose}
      footer={busy ? (
        <button className="btn ghost" onClick={() => { stop.current = true; setBusy('Stopping after this step…') }}>Stop</button>
      ) : (
        <>
          <button className="btn ghost" onClick={onClose}>Close</button>
          <button className="btn" disabled={!ticked.length} onClick={replace ? applyToOffer : saveAll}>
            {replace ? 'Use this path' : `Save ${ticked.length} offers`}
          </button>
        </>
      )}
    >
      <p className="of-hint">Nothing is bought. Stop automation first and keep the phone unlocked.</p>
      <div className="of-cats" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        {['DATA', 'MINUTES', 'SMS'].map((c) => (
          <button key={c} className={`of-cat ${cat === c ? 'on' : ''}`} disabled={Boolean(busy)} onClick={() => setCat(c)}>{c}</button>
        ))}
      </div>
      <div className="field"><span>SIM that sells</span>
        <Select title="SIM card" value={sim} onChange={setSim} options={['SIM 1', 'SIM 2']} />
      </div>
      <button className="btn" onClick={scan} disabled={Boolean(busy)}>{list.length ? 'Read it again' : 'Read my menu'}</button>
      {busy && <p className="of-hint" role="status">{busy}</p>}
      {later.filter((l) => l.cat === cat).map((l) => <p key={l.text} className="of-hint">{l.text}</p>)}
      {err && <p className="err" role="alert">{err}</p>}

      {list.map((f) => {
        const have = owned(f)
        const on = f.key in prices
        return (
          <div key={f.key} className={`of-card ${on ? '' : 'off'}`}>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <input type="checkbox" checked={on} disabled={Boolean(busy || have)} onChange={() => tick(f)} />
              <span>
                <b>{f.name}</b><br />
                <small>{f.label}{f.hours && ` · ${f.hours}`}{f.safPrice > 0 && ` · Safaricom KES ${f.safPrice}`}</small>
                {have && <><br /><small>You sell this already: {have.name}</small></>}
              </span>
            </label>
            {on && !replace && (
              <label className="field"><span>Your price (KES)</span>
                <input type="number" inputMode="decimal" value={prices[f.key]} disabled={Boolean(busy)}
                  onChange={(e) => setPrices((p) => ({ ...p, [f.key]: e.target.value }))} />
              </label>
            )}
          </div>
        )
      })}
    </Sheet>
  )
}