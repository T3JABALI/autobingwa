import { useAuth } from "../auth/AuthContext";
import { useEffect, useRef, useState } from 'react'
import { isNative, AutoBingwa, askPermissions } from '../../engine/native.js'
import { engineStatus, localCounts, syncNow } from '../../engine/nativeSync.js'
import { normalizePhone } from '../../engine/engine.js'
import UssdSettingsPage from './UssdSettingsPage.jsx'
import RemindersPage from './RemindersPage.jsx'
import {
  PROFILE_KEY, CONFIG_KEY, CLIENTS_KEY, readJson, writeJson, loadConfig, savedContactName,
} from '../../engine/config.js'
import { refreshPhonebook } from '../../engine/unmask.js'
// Other pages import these from here, so they stay available
export { loadConfig, savedContactName }
const REMIND_MSG = 'Hi <firstName>, we miss you! Pay to till <till> any time for data, minutes and SMS offers.'
const SENDERS_KEY = 'ab:authorizedSenders'
const MODES = [
  { id: 'Express', label: 'Express Mode', desc: 'Processes USSDs that can be completed in one request' },
  { id: 'Advanced', label: 'Advanced Mode', desc: 'Processes USSDs that require multiple steps to complete' },
]

// ---- Helpers other pages can import ----
export function loadProfile() {
  return { fullName: '', phone: '', business: '', photo: '', ...readJson(PROFILE_KEY, {}) }
}

export function loadMode() {
  return loadConfig().mode
}

export function isPortalOn() {
  return loadConfig().portal
}

// Time-of-day greeting from the device clock, so it follows the timezone.
export function greetingFor(date = new Date()) {
  const h = date.getHours()
  if (h < 12) return 'Good Morning'
  if (h < 17) return 'Good Afternoon'
  return 'Good Evening'
}

export function firstNameOf(fullName) {
  const first = String(fullName || '').trim().split(/\s+/)[0] || ''
  return first ? first[0].toUpperCase() + first.slice(1).toLowerCase() : ''
}

function compressPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('image'))
      img.onload = () => {
        const size = 256
        const side = Math.min(img.width, img.height)
        const sx = (img.width - side) / 2
        const sy = (img.height - side) / 2
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        canvas.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, size, size)
        resolve(canvas.toDataURL('image/jpeg', 0.8))
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

function Switch({ on, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      className={`st-switch ${on ? 'on' : ''}`} onClick={onChange}>
      <span className="st-thumb" />
    </button>
  )
}

export default function SettingsPage({ onBack, onProfileChange, onModeChange, light = false, onToggleTheme }) {
  const { user, logout } = useAuth()
  const [screen, setScreen] = useState('main')
  const [profile, setProfile] = useState(loadProfile)
  const [config, setConfig] = useState(loadConfig)
  const [form, setForm] = useState(profile)
  const [blocked, setBlocked] = useState([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const galleryRef = useRef(null)
  const cameraRef = useRef(null)
  const remindRef = useRef(null)
  const [eng, setEng] = useState(null)
  const [engBusy, setEngBusy] = useState(false)

  const [senders, setSenders] = useState(() => readJson(SENDERS_KEY, []))
  const [addingSender, setAddingSender] = useState(false)
  const [senderForm, setSenderForm] = useState({ number: '', label: '' })
  const [senderErr, setSenderErr] = useState('')
  async function loadEngine(force) {
    if (!isNative()) return
    setEngBusy(true)
    try {
      if (force) await syncNow(true)
      setEng(await engineStatus())
   
    } finally {
      setEngBusy(false)
    }
  }
  
  useEffect(() => { if (screen === 'main') loadEngine(true) }, [screen])
  function updateConfig(patch) {
    const next = { ...config, ...patch }
    setConfig(next)
    writeJson(CONFIG_KEY, next)
    syncNow() // send the new switches to the background service straight away
  }
  // One SIM runs payments, USSD, airtime balance and commission. One SIM sends replies.
  function chooseSim(field, sim) {
    if (field === 'bingwaSim') {
      updateConfig({ bingwaSim: sim, receiveSims: [sim], ussdSims: [sim] })
      setNotice(`${sim} will receive payments, run USSDs and read airtime and commission`)
    } else {
      updateConfig({ replySim: sim, replySims: [sim] })
      setNotice(`${sim} will send auto-replies`)
    }
  }
  async function toggleUnmask() {
    const on = !config.unmaskPhones
    updateConfig({ unmaskPhones: on })
    if (on && isNative()) {
      try {
        await askPermissions() // the Contacts permission is needed to search the phonebook
        await refreshPhonebook(true)
      } catch (e) {
        console.error('AB unmask setup', e)
      }
    }
  }
  async function toggleAutoSave() {
  const on = !config.autoSave
  updateConfig({ autoSave: on })
  if (on && isNative()) {
    try { await askPermissions() } catch (e) { console.error('AB autosave', e) }
  }
}
  function chooseMode(id) {
    updateConfig({ mode: id })
    if (onModeChange) onModeChange(id)
    setNotice(`${id} Mode selected`)
  }

  function openEdit() {
    setForm(profile)
    setError('')
    setNotice('')
    setScreen('edit')
  }

  async function pickPhoto(e) {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) return setError('Choose an image file')
    try {
      const photo = await compressPhoto(file)
      setForm((f) => ({ ...f, photo }))
      setError('')
    } catch (err) {
      setError('Could not read that photo. Try another one.')
    }
  }

  function saveProfile() {
    const fullName = form.fullName.trim()
    if (!fullName) return setError('Enter your full name')
    let phone = ''
    if (form.phone.trim()) {
      const n = normalizePhone(form.phone)
      if (!n || n.masked) return setError('Enter a valid phone number, e.g. 0712345678')
      phone = n.phone
    }
    const next = { fullName, phone, business: form.business.trim(), photo: form.photo }
    if (!writeJson(PROFILE_KEY, next)) return setError('Could not save. The photo may be too large.')
    setProfile(next)
    if (onProfileChange) onProfileChange(next)
    setNotice('Profile saved')
    setScreen('main')
  }

  function openBlacklist() {
    setBlocked(readJson(CLIENTS_KEY, []).filter((c) => c.blacklisted))
    setNotice('')
    setScreen('blacklist')
  }

  function unblock(client) {
    const all = readJson(CLIENTS_KEY, []).map((c) => (c.id === client.id ? { ...c, blacklisted: false } : c))
    writeJson(CLIENTS_KEY, all)
    setBlocked(all.filter((c) => c.blacklisted))
    setNotice(`${client.name} unblocked`)
  }
  function saveSenders(next) {
    setSenders(next)
    writeJson(SENDERS_KEY, next)
    syncNow() // send the new list to the background service straight away
  }
  function addSender() {
    const n = normalizePhone(senderForm.number)
    if (!n || n.masked) return setSenderErr('Enter a valid number, for example 0712345678.')
    if (senders.some((s) => s.number === n.phone)) return setSenderErr('That number is already in the list.')
    saveSenders([
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, number: n.phone, label: senderForm.label.trim() },
      ...senders,
    ])
    setSenderForm({ number: '', label: '' })
    setSenderErr('')
    setAddingSender(false)
  }
  function removeSender(id) {
    saveSenders(senders.filter((s) => s.id !== id))
  }
  function openSenders() {
    setNotice('')
    setSenderErr('')
    setAddingSender(false)
    setScreen('senders')
  }
  const blockedCount = readJson(CLIENTS_KEY, []).filter((c) => c.blacklisted).length
  const suffix = config.saveSuffix.trim()
  const displayName = profile.fullName || 'Add your name'

  const simPicker = (title, desc, field) => (
    <>
      <h3 className="st-sub">{title}</h3>
      {desc && <p className="st-desc">{desc}</p>}
      <div role="radiogroup" aria-label={title}>
        {['SIM 1', 'SIM 2'].map((sim) => (
          <button key={sim} role="radio" aria-checked={config[field] === sim}
            className={`st-radio ${config[field] === sim ? 'on' : ''}`} onClick={() => chooseSim(field, sim)}>
            <span className="st-dot" />
            <span><strong>{sim}</strong></span>
          </button>
        ))}
      </div>
    </>
  )

  const toggleRow = (label, field) => (
    <div className="st-row">
      <span className="st-row-label">{label}</span>
      <Switch on={config[field]} onChange={() => updateConfig({ [field]: !config[field] })} label={label} />
    </div>
  )
  const Chevron = () => (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  )
  const SignOutIcon = () => (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  )
  const simRows = (field) => ['SIM 1', 'SIM 2'].map((sim) => (
    <div className="sx-item" key={sim}>
      <strong>{sim}</strong>
      <Switch on={config[field] === sim} onChange={() => chooseSim(field, sim)} label={sim} />
    </div>
  ))
  const sxToggle = (label, desc, field) => (
    <div className="sx-item">
      <span><strong>{label}</strong>{desc && <small>{desc}</small>}</span>
      <Switch on={config[field]} onChange={() => updateConfig({ [field]: !config[field] })} label={label} />
    </div>
  )
  const engLine = () => {
    if (!isNative()) return 'The background service only exists in the Android app.'
    if (!eng) return 'Checking the background service...'
    if (!eng.synced) return 'The service has not received your settings yet. Tap Check now.'
    const mine = localCounts()
    const same = mine.offers === eng.offers && mine.blacklist === eng.blacklist
      && mine.fallbackMappings === eng.fallbackMappings && mine.units === eng.units
    const at = new Date(eng.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const tokens = eng.unlimitedUntil > Date.now() ? 'unlimited tokens' : `${eng.units} tokens`
    return `${same ? '✓ Matches the app' : '⚠ Does not match the app'}. Service copy: ${eng.offers} offers (${eng.offersEnabled} on), ${tokens}, ${eng.blacklist} blacklisted, ${eng.fallbackMappings} fallback plans, ${eng.mode || 'no'} mode. Updated ${at}.`
  }
  return (
    <div className="st-page">
      <style>{`
        .st-page {
          --st-accent: var(--accent-color, #1F5EFF);
          --st-card: var(--card-bg, #FFFFFF);
          --st-border: var(--border-color, #D5DDF0);
          --st-soft: var(--muted-text, #4A5568);
          --st-hover: var(--muted-bg, #E6EDFF);
          --st-on: var(--on-primary, #FFFFFF);
          --st-bad: var(--danger, #D32F2F);
          width: 100%; box-sizing: border-box; padding: 4px 4px 40px;
        }
        .st-inner { max-width: 560px; margin: 0 auto; }
        .st-head { display: flex; align-items: center; gap: 8px; margin-bottom: 18px; }
        .st-head h1 { margin: 0; font-size: 22px; font-weight: 700; }
        .st-icon {
          width: 44px; height: 44px; border: 0; border-radius: 50%; background: transparent;
          color: inherit; cursor: pointer; display: grid; place-items: center; flex-shrink: 0;
        }
        .st-icon:hover { background: var(--st-hover); }
        .st-icon svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
        .st-icon:focus-visible, .st-btn:focus-visible, .st-switch:focus-visible, .st-link:focus-visible,
        .st-radio:focus-visible, .st-chip:focus-visible { outline: 2px solid var(--st-accent); outline-offset: 3px; }
        .st-profile { display: flex; align-items: center; gap: 16px; padding-bottom: 20px; border-bottom: 1px solid var(--st-border); }
        .st-avatar {
          width: 76px; height: 76px; border-radius: 50%; background: var(--st-hover); color: var(--st-soft);
          display: grid; place-items: center; overflow: hidden; flex-shrink: 0;
        }
        .st-avatar img { width: 100%; height: 100%; object-fit: cover; }
        .st-avatar svg { width: 44px; height: 44px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
        .st-who { flex: 1; min-width: 0; }
        .st-who strong { display: block; font-size: 19px; overflow-wrap: anywhere; }
        .st-who span { display: block; color: var(--st-soft); font-size: 14px; margin-top: 3px; overflow-wrap: anywhere; }
        .st-section { margin: 30px 0 6px; font-size: 22px; font-weight: 800; color: var(--st-accent); }
        .st-sub { margin: 20px 0 4px; font-size: 16px; font-weight: 600; }
        .st-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 14px 0; }
        .st-row-label { display: flex; align-items: center; gap: 12px; font-weight: 600; font-size: 16px; }
        .st-switch {
          width: 56px; height: 32px; padding: 0; border-radius: 999px; cursor: pointer; position: relative; flex-shrink: 0;
          border: 2px solid var(--st-border); background: var(--st-hover); transition: background 160ms ease, border-color 160ms ease;
        }
        .st-thumb {
          position: absolute; top: 4px; left: 4px; width: 20px; height: 20px; border-radius: 50%;
          background: var(--st-soft); transition: transform 160ms ease, background 160ms ease;
        }
        .st-switch.on { background: var(--st-accent); border-color: var(--st-accent); }
        .st-switch.on .st-thumb { transform: translateX(24px); background: var(--st-on); }
        @media (prefers-reduced-motion: reduce) { .st-switch, .st-thumb { transition: none; } }
        .st-note { margin: 0 0 14px; padding: 12px 14px; border-radius: 10px; background: var(--st-hover); font-size: 14px; }
        .st-desc { margin: -4px 0 0; color: var(--st-soft); font-size: 14px; line-height: 1.5; }
        .st-link {
          display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; padding: 14px 0;
          border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: 8px;
        }
        .st-link strong { display: block; font-size: 16px; }
        .st-link span.d { display: block; margin-top: 4px; color: var(--st-soft); font-size: 14px; }
        .st-link svg { width: 24px; height: 24px; flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
        .st-field {
          width: 100%; box-sizing: border-box; margin-top: 8px; padding: 15px; border: 2px solid var(--st-border);
          border-radius: 12px; background: transparent; color: inherit; font: inherit; font-size: 16px; outline: none;
        }
        .st-field:focus { border-color: var(--st-accent); }
        .st-label { display: block; margin-top: 18px; font-weight: 600; font-size: 14px; }
        .st-preview { margin: 10px 0 0; padding: 12px 14px; border-radius: 10px; background: var(--st-hover); font-size: 14px; }
        .st-radio {
          display: flex; align-items: flex-start; gap: 16px; width: 100%; padding: 14px 4px; border: 0;
          background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; border-radius: 10px;
        }
        .st-dot {
          width: 26px; height: 26px; border-radius: 50%; border: 3px solid var(--st-border); flex-shrink: 0; margin-top: 2px;
          display: grid; place-items: center;
        }
        .st-radio.on .st-dot { border-color: var(--st-accent); }
        .st-radio.on .st-dot::after { content: ''; width: 12px; height: 12px; border-radius: 50%; background: var(--st-accent); }
        .st-radio strong { display: block; font-size: 17px; }
        .st-radio span.d { display: block; margin-top: 4px; color: var(--st-soft); font-size: 14px; line-height: 1.5; }
        .st-btn {
          display: block; width: 100%; margin-top: 22px; padding: 19px 0; border: 0; border-radius: 999px;
          background: var(--st-accent); color: var(--st-on); font: inherit; font-size: 17px; font-weight: 700; cursor: pointer;
        }
        .st-btn:hover { filter: brightness(1.08); }
        .st-btn.ghost { background: transparent; color: inherit; border: 2px solid var(--st-border); margin-top: 12px; }
        .st-err { color: var(--st-bad); font-weight: 600; font-size: 14px; margin: 14px 0 0; }
        .st-photo { display: flex; flex-direction: column; align-items: center; gap: 12px; margin: 8px 0 8px; }
        .st-photo .st-avatar { width: 110px; height: 110px; }
        .st-chips { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
        .st-chip {
          padding: 10px 16px; border: 2px solid var(--st-border); border-radius: 999px; background: transparent;
          color: inherit; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
        }
        .st-block { display: flex; align-items: center; gap: 12px; padding: 14px; border: 1px solid var(--st-border); border-radius: 14px; background: var(--st-card); margin-top: 10px; }
        .st-block-info { flex: 1; min-width: 0; }
        .st-block-info strong { display: block; overflow-wrap: anywhere; }
        .st-block-info span { color: var(--st-soft); font-size: 14px; }
        .st-empty { text-align: center; color: var(--st-soft); padding: 30px 12px; }
        .st-inner { max-width: none; }
.sx { margin: 0 -4px; }
.sx-label { margin: 0; padding: 26px 16px 8px; font-size: 13px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: #2e9e45; }
.sx-item { display: flex; align-items: center; justify-content: space-between; gap: 14px; width: 100%; box-sizing: border-box; padding: 18px 16px; border: 0; border-bottom: 1px solid var(--st-border); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.sx-item strong { display: block; font-size: 17px; font-weight: 600; }
.sx-item small { display: block; margin-top: 4px; color: var(--st-soft); font-size: 13px; }
.sx-pad { padding: 4px 16px 14px; }
.sx-danger { justify-content: flex-start; gap: 12px; color: #e5484d; }
.sx-danger strong { color: #e5484d !important; }
.sx-danger svg { flex-shrink: 0; color: #e5484d; }
.sx-dot { width: 24px; height: 24px; border-radius: 50%; border: 3px solid var(--st-border); flex-shrink: 0; display: grid; place-items: center; }
.sx-radio.on .sx-dot { border-color: #2e9e45; }
.sx-radio.on .sx-dot::after { content: ''; width: 11px; height: 11px; border-radius: 50%; background: #2e9e45; }
.st-switch.on { background: #2e8b3d; border-color: #2e8b3d; }
.pf { padding: 0 2px; }
.pf-head { display: flex; align-items: center; gap: 8px; padding: 2px 0 10px; border-bottom: 1px solid var(--st-border); margin-bottom: 12px; }
.pf-head h1 { margin: 0; font-size: 18px; font-weight: 700; line-height: 1.2; }
.app .pf p { color: var(--st-soft) !important; margin: 2px 0 0; font-size: 12px; line-height: 1.3; }
.pf-card { border: 1px solid var(--st-border); border-radius: 18px; background: var(--st-card); overflow: hidden; }
.pf-card-head { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--st-border); }
.pf-card-head h2 { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.2; }
.pf-tile { width: 48px; height: 48px; border-radius: 14px; background: var(--st-hover); color: var(--st-accent); display: grid; place-items: center; overflow: hidden; flex-shrink: 0; }
.pf-tile img { width: 100%; height: 100%; object-fit: cover; }
.pf-tile svg { width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
.pf-body { padding: 12px 14px 14px; }
.pf-chips { display: flex; gap: 6px; margin-bottom: 14px; }
.pf-chips .st-chip { padding: 6px 12px; font-size: 12px; }
.pf-field { position: relative; margin-bottom: 14px; }
.app .pf-field label { position: absolute; top: -8px; left: 12px; padding: 0 6px; background: var(--st-card); color: var(--st-soft) !important; font-size: 11px; font-weight: 600; line-height: 1.2; z-index: 1; }
.app .pf-input { display: block; width: 100%; box-sizing: border-box; padding: 12px 14px; border: 1.5px solid var(--st-border) !important; border-radius: 12px; background: transparent !important; color: var(--st-text, inherit) !important; font: inherit; font-size: 14px; outline: none; }
.app .pf-input:focus { border-color: var(--st-accent) !important; }
.app .pf-input:disabled { color: var(--st-soft) !important; -webkit-text-fill-color: var(--st-soft); opacity: 1; }
.app .pf p.pf-help { margin: -8px 0 14px 2px; font-size: 11px; }
.app .pf p.pf-err { margin: 0; font-size: 12px; }
.pf-actions { display: grid; grid-template-columns: 1fr 1.4fr; gap: 10px; margin-top: 12px; }
.pf-actions .st-btn, .pf-actions .st-btn.ghost { margin: 0; padding: 13px 0; font-size: 14px; }
.as-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 8px 4px 12px; }
.as-label { margin: 0; font-size: 13px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: #2e9e45; }
.as-desc { margin: 4px 0 0; font-size: 13px; line-height: 1.4; color: var(--st-soft); }
.as-add { width: 44px; height: 44px; border: 0; border-radius: 50%; background: transparent; color: #2e9e45; cursor: pointer; display: grid; place-items: center; flex-shrink: 0; }
.as-add svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; }
.as-card { border: 1px solid var(--st-border); border-radius: 24px; background: var(--st-card); overflow: hidden; margin-bottom: 14px; }
.as-form { padding: 6px 18px 18px; }
.as-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px; padding: 44px 20px; }
.as-empty svg { width: 64px; height: 64px; fill: var(--st-border); stroke: none; margin-bottom: 6px; }
.as-empty strong { font-size: 17px; font-weight: 600; }
.as-empty span { font-size: 14px; color: var(--st-soft); }
.as-row { display: flex; align-items: center; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--st-border); }
.as-row:last-child { border-bottom: 0; }
      `}</style>

      <div className="st-inner">
        {screen === 'main' && (
          <div className="sx">
            {notice && <p className="st-note" role="status">{notice}</p>}

            <p className="sx-label">Account</p>
            <button className="sx-item" onClick={openEdit}>
              <span>
                <strong>Profile</strong>
                <small>{displayName}{profile.business ? ` · ${profile.business}` : ''}</small>
              </span>
              <Chevron />
            </button>
            <button className="sx-item" onClick={() => { setNotice(''); setScreen('ussd') }}>
              <span><strong>USSD Settings</strong><small>How Express and Advanced mode dial</small></span>
              <Chevron />
            </button>
            <p className="sx-label">Appearance</p>
            <div className="sx-item">
              <strong>Light mode</strong>
              <Switch on={light} onChange={() => onToggleTheme && onToggleTheme()} label="Light mode" />
            </div>
            <p className="sx-label">Processing mode</p>
            {MODES.map((m) => (
              <button key={m.id} role="radio" aria-checked={config.mode === m.id}
                className={`sx-item sx-radio ${config.mode === m.id ? 'on' : ''}`} onClick={() => chooseMode(m.id)}>
                <span><strong>{m.label}</strong><small>{m.desc}</small></span>
                <span className="sx-dot" />
              </button>
            ))}
            <p className="sx-label">USSD SIM</p>
            {simRows('bingwaSim')}

            <p className="sx-label">Auto-replies SIM</p>
            {simRows('replySim')}

            <p className="sx-label">Message processing</p>
            {sxToggle('M-Pesa messages', '', 'processMpesa')}
            {sxToggle('Till messages', '', 'processTill')}
            {sxToggle('Paybill messages', '', 'processPaybill')}
            {sxToggle('SiteLink messages', '', 'processSitelink')}
            <p className="sx-label">Reminders</p>
            <button className="sx-item" onClick={() => { setNotice(''); setScreen('reminders') }}>
              <span><strong>Reminders</strong><small>Alarms for low airtime, low tokens and accessibility off</small></span>
              <Chevron />
            </button>
            <p className="sx-label">AutoBot</p>
            <button className="sx-item" onClick={() => { setNotice(''); setScreen('autobot') }}>
              <span><strong>AutoBot</strong><small>Automatic actions for your customers</small></span>
              <Chevron />
            </button>
            <p className="sx-label">My customers</p>
            <div className="sx-item">
  <span><strong>Auto-save contacts</strong><small>Saved to your phone after each payment</small></span>
  <Switch on={Boolean(config.autoSave)} onChange={toggleAutoSave} label="Auto-save contacts" />
</div>
            {config.autoSave && (
              <div className="sx-pad">
                <label className="st-label" htmlFor="st-suffix">Common ending for saved names</label>
                <input id="st-suffix" className="st-field" value={config.saveSuffix} maxLength={30}
                  placeholder="e.g. AutoBingwa"
                  onChange={(e) => updateConfig({ saveSuffix: e.target.value })} />
                <p className="st-preview">Saved as: <strong>John Doe{suffix ? ` ${suffix}` : ''}</strong></p>
              </div>
            )}
            <div className="sx-item">
              <span>
                <strong>Unmask phone numbers</strong>
                <small>Find hidden M-Pesa numbers in your saved contacts and past customers</small>
              </span>
              <Switch on={Boolean(config.unmaskPhones)} onChange={toggleUnmask} label="Unmask phone numbers" />
            </div>
            {config.unmaskPhones && !config.processMpesa && (
              <p className="sx-pad st-desc">Also switch on "M-Pesa messages" under Message processing, or hidden-number payments will not be processed.</p>
            )}
                        <button className="sx-item" onClick={openSenders}>
              <span><strong>Authorized senders</strong><small>Also process these numbers</small></span>
              <Chevron />
            </button>
            <button className="sx-item" onClick={openBlacklist}>
              <span><strong>Blacklist ({blockedCount})</strong><small>Not processed and not saved to contacts</small></span>
              <Chevron />
            </button>

            <p className="sx-label">Portal</p>
            <div className="sx-item">
              <span><strong>AutoBingwa Portal</strong><small>View and manage transactions remotely</small></span>
              <Switch on={config.portal} label="AutoBingwa Portal"
                onChange={() => { updateConfig({ portal: !config.portal }); window.dispatchEvent(new Event('ab-connect')) }} />
            </div>
            {!config.portal && (
              <p className="sx-pad st-desc">Switch this on first. The portal will not work while it is off.</p>
            )}

  
            <p className="sx-label">Background engine</p>
            <p className="sx-pad st-desc">{engLine()}</p>
            {isNative() && (
              <div className="sx-pad">
                <button className="st-chip" disabled={engBusy} onClick={() => loadEngine(true)}>
                  {engBusy ? 'Checking...' : 'Check now'}
                </button>
              </div>
            )}
            <p className="sx-label">Session</p>
            {user && user.email && <p className="sx-pad st-desc">Signed in as {user.email}</p>}
            <button className="sx-item sx-danger" onClick={logout} style={{ color: '#e5484d' }}>
              <SignOutIcon />
              <strong style={{ color: '#e5484d' }}>Sign out</strong>
            </button>
          </div>
        )}
        {screen === 'ussd' && <UssdSettingsPage onBack={() => setScreen('main')} />}
                    {screen === 'reminders' && <RemindersPage onBack={() => setScreen('main')} />}
                  {screen === 'senders' && (
          <div className="as">
            <div className="st-head">
              <button className="st-icon" onClick={() => setScreen('main')} aria-label="Back to settings">
                <svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
              </button>
              <h1>Authorized senders</h1>
            </div>

            <div className="as-top">
              <div>
                <p className="as-label">Allowed senders</p>
                <p className="as-desc">Numbers this app accepts relay SMS from (e.g. AutoBingwa Connect). {senders.length} {senders.length === 1 ? 'number' : 'numbers'}.</p>
              </div>
              <button className="as-add" aria-label="Add a number"
                onClick={() => { setAddingSender(!addingSender); setSenderErr('') }}>
                <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
              </button>
            </div>

            {addingSender && (
              <div className="as-card as-form">
                <label className="st-label" htmlFor="as-number">Phone number</label>
                <input id="as-number" className="st-field" type="tel" inputMode="tel" placeholder="e.g. 0712345678"
                  value={senderForm.number} onChange={(e) => setSenderForm({ ...senderForm, number: e.target.value })} />
                <label className="st-label" htmlFor="as-label">Name (optional)</label>
                <input id="as-label" className="st-field" placeholder="e.g. AutoBingwa Connect phone" maxLength={30}
                  value={senderForm.label} onChange={(e) => setSenderForm({ ...senderForm, label: e.target.value })} />
                {senderErr && <p className="st-err" role="alert">{senderErr}</p>}
                <div className="pf-actions">
                  <button className="st-btn ghost" onClick={() => { setAddingSender(false); setSenderErr('') }}>Cancel</button>
                  <button className="st-btn" onClick={addSender}>Add number</button>
                </div>
              </div>
            )}

            <div className="as-card">
              {senders.length === 0 ? (
                <div className="as-empty">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5l8-3z" /></svg>
                  <strong>No allowed senders added</strong>
                  <span>Only standard M-Pesa messages are processed.</span>
                </div>
              ) : (
                senders.map((s) => (
                  <div className="as-row" key={s.id}>
                    <div className="st-block-info">
                      <strong>{s.number}</strong>
                      {s.label && <span>{s.label}</span>}
                    </div>
                    <button className="st-chip" onClick={() => removeSender(s.id)}>Remove</button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        {screen === 'autobot' && (
          <div className="sx">
            <div className="st-head">
              <button className="st-icon" onClick={() => setScreen('main')} aria-label="Back to settings">
                <svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
              </button>
              <h1>AutoBot</h1>
            </div>
            <p className="sx-label">Inactive customer line</p>
            {sxToggle('Top up and retry', 'Sends KES 5 airtime to an inactive line, then retries the purchase once', 'botTopUp')}
            <p className="sx-pad st-desc">The KES 5 comes from your airtime.</p>
            <p className="sx-label">Dormant customers</p>
            {sxToggle('Send reminder', 'One SMS to a customer who has stopped buying', 'botRemind')}
            <div className="sx-pad">
              <label className="st-label" htmlFor="bot-days">Days without a purchase</label>
              <input id="bot-days" className="st-field" type="number" min="1" inputMode="numeric"
                value={config.botRemindDays ?? 5} onChange={(e) => updateConfig({ botRemindDays: e.target.value })} />
              <label className="st-label" htmlFor="bot-till">Till number</label>
              <input id="bot-till" className="st-field" inputMode="numeric" value={config.botTill || ''}
                onChange={(e) => updateConfig({ botTill: e.target.value })} />
              <label className="st-label" htmlFor="bot-msg">Reminder message</label>
              <p className="st-desc">Tap a placeholder to add it to your message.</p>
              <div className="st-chips" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
                {['<firstName>', '<surname>', '<till>', '<days>'].map((tag) => (
                  <button key={tag} type="button" className="st-chip" onClick={() => {
                    const text = config.botRemindMsg ?? REMIND_MSG
                    const el = remindRef.current
                    const at = el ? el.selectionStart : text.length
                    const end = el ? el.selectionEnd : text.length
                    updateConfig({ botRemindMsg: text.slice(0, at) + tag + text.slice(end) })
                  }}>{tag}</button>
                ))}
              </div>
              <textarea id="bot-msg" ref={remindRef} className="st-field" rows="4"
                value={config.botRemindMsg ?? REMIND_MSG}
                onChange={(e) => updateConfig({ botRemindMsg: e.target.value })} />
              {!config.botTill && <p className="st-err">Enter your till number, or remove &lt;till&gt; from the message.</p>}
            </div>
          </div>
        )}
        {screen === 'edit' && (
          <div className="pf">
            <div className="pf-head">
              <button className="st-icon" onClick={() => setScreen('main')} aria-label="Back to settings">
                <svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
              </button>
              <div>
                <h1>Profile</h1>
                <p>Manage your account settings</p>
              </div>
            </div>

            <div className="pf-card">
              <div className="pf-card-head">
                <div className="pf-tile">
                  {form.photo ? (
                    <img src={form.photo} alt="Profile preview" />
                  ) : (
                    <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" /></svg>
                  )}
                </div>
                <div>
                  <h2>Personal information</h2>
                  <p>Update your profile details</p>
                </div>
              </div>

              <div className="pf-body">
                <div className="pf-chips">
                  <button className="st-chip" onClick={() => galleryRef.current && galleryRef.current.click()}>Gallery</button>
                  <button className="st-chip" onClick={() => cameraRef.current && cameraRef.current.click()}>Camera</button>
                  {form.photo && (
                    <button className="st-chip" onClick={() => setForm({ ...form, photo: '' })}>Remove</button>
                  )}
                </div>
                <input ref={galleryRef} type="file" accept="image/*" hidden onChange={pickPhoto} />
                <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={pickPhoto} />

                <div className="pf-field">
                  <label htmlFor="pf-email">Email</label>
                  <input id="pf-email" className="pf-input" type="email" value={(user && user.email) || ''} disabled readOnly />
                </div>
                <p className="pf-help">Email cannot be changed</p>

                <div className="pf-field">
                  <label htmlFor="pf-name">Full name</label>
                  <input id="pf-name" className="pf-input" value={form.fullName} placeholder="e.g. John Doe Bingwa"
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
                </div>

                <div className="pf-field">
                  <label htmlFor="pf-phone">Phone number</label>
                  <input id="pf-phone" className="pf-input" type="tel" inputMode="tel" value={form.phone}
                    placeholder="e.g. 0712345678"
                    onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </div>

                <div className="pf-field">
                  <label htmlFor="pf-biz">Business name (optional)</label>
                  <input id="pf-biz" className="pf-input" value={form.business} placeholder="e.g. AutoBingwa Enterprise"
                    onChange={(e) => setForm({ ...form, business: e.target.value })} />
                </div>

                {error && <p className="st-err pf-err" role="alert">{error}</p>}
              </div>
            </div>

            <div className="pf-actions">
              <button className="st-btn ghost" onClick={() => setScreen('main')}>Cancel</button>
              <button className="st-btn" onClick={saveProfile}>Save profile</button>
            </div>
          </div>
        )}

        {screen === 'blacklist' && (
          <>
            <div className="st-head">
              <button className="st-icon" onClick={() => setScreen('main')} aria-label="Back to settings">
                <svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
              </button>
              <h1>BlackList ({blocked.length})</h1>
            </div>
            <p className="st-desc">Blacklisted customers are not processed and not saved to contacts.</p>
            {notice && <p className="st-note" role="status" style={{ marginTop: 14 }}>{notice}</p>}
            {blocked.length === 0 ? (
              <p className="st-empty">No blocked contacts. Block a client from the Clients page and they will appear here.</p>
            ) : (
              blocked.map((c) => (
                <div className="st-block" key={c.id}>
                  <div className="st-block-info">
                    <strong>{c.name}</strong>
                    <span>{c.phone}</span>
                  </div>
                  <button className="st-chip" onClick={() => unblock(c)}>Unblock</button>
                </div>
              ))
            )}
          </>
        )}
      </div>
    </div>
  )
}
