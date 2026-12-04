import { useState } from 'react'
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning'
import { isNative } from '../../engine/native.js'
import { pairWithConnect, getPairing } from '../connect/pairing.js'

export const MODE_KEY = 'ab-mode'

const MODES = [
  { key: 'solo', title: 'Solo mode', desc: 'This phone receives the M-Pesa messages and delivers the offers by itself.' },
  { key: 'connect', title: 'Use with AB Connect', desc: 'AB Connect reads the payments on another phone, and this phone does the dialing.' },
]

// Accepts a QR holding the plain code, a link with ?code=, or JSON with a "code" field
function readCode(raw) {
  const text = String(raw || '').trim()
  try {
    const j = JSON.parse(text)
    if (j && j.code) return String(j.code).trim()
  } catch (e) { /* not JSON */ }
  const m = text.match(/[?&]code=([^&#]+)/i)
  return m ? decodeURIComponent(m[1]).trim() : text
}

export default function DeviceMode({ onDone, onBack }) {
  const [mode, setMode] = useState('solo')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [typed, setTyped] = useState('')

  function finish(value) {
    try { localStorage.setItem(MODE_KEY, value) } catch (e) { /* ignore */ }
    onDone()
  }

  async function link(code) {
    setBusy(true)
    setMsg('')
    try {
      await pairWithConnect(code)
      finish('connect')
    } catch (e) {
      setMsg(e?.message || 'Pairing failed')
      setBusy(false)
    }
  }

  async function scan() {
    if (!isNative()) { setMsg('Scanning only works on the phone.'); return }
    setBusy(true)
    setMsg('')
    try {
      const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable()
      if (!available) {
        await BarcodeScanner.installGoogleBarcodeScannerModule()
        setMsg('The scanner is being installed. Keep internet on, wait a moment, then tap Scan again.')
        setBusy(false)
        return
      }
      const { barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] })
      const code = readCode(barcodes[0]?.rawValue)
      if (code) await link(code)
      else { setMsg('No QR code found. Try again.'); setBusy(false) }
    } catch (e) {
      if (!/cancel/i.test(e?.message || '')) setMsg('Could not scan: ' + (e?.message || e))
      setBusy(false)
    }
  }

  function next() {
    if (mode === 'connect') { scan(); return }
    if (getPairing()) { setMsg('This phone is already linked to AB Connect. Choose "Use with AB Connect".'); return }
    finish('solo')
  }

  return (
    <div className="dm">
      <style>{`
        .dm { height: 100dvh; box-sizing: border-box; display: flex; flex-direction: column; overflow-y: auto;
          padding: calc(env(safe-area-inset-top, 0px) + 14px) 16px calc(env(safe-area-inset-bottom, 0px) + 14px); }
        .dm-back { align-self: flex-start; border: 0; background: transparent; color: var(--primary);
          font: inherit; font-size: 13px; font-weight: 700; padding: 6px 0; margin-bottom: 18px; }
        .dm h1 { margin: 0 0 6px; font-size: 22px; font-weight: 800; }
        .app .dm-lead { margin: 0 0 18px; font-size: 13px; line-height: 1.5; color: var(--soft, var(--muted)); }
        .dm-opt { display: flex; align-items: center; gap: 14px; width: 100%; text-align: left; padding: 16px;
          margin-bottom: 12px; border-radius: 16px; border: 1.5px solid var(--border); background: var(--panel);
          color: var(--text); font: inherit; cursor: pointer; flex-shrink: 0; }
        .dm-opt.on { border-color: var(--primary); background: var(--panel-hover); }
        .dm-dot { width: 20px; height: 20px; flex-shrink: 0; border-radius: 50%; border: 2px solid var(--muted); }
        .dm-opt.on .dm-dot { border: 6px solid var(--primary); }
        .dm-opt strong { display: block; font-size: 15px; margin-bottom: 4px; }
        .dm-opt small { display: block; font-size: 12px; line-height: 1.45; color: var(--muted); }
        .app .dm-msg { margin: 0 0 10px; font-size: 12px; line-height: 1.45; color: var(--warning); }
        .dm-next { width: 100%; margin-top: 8px; padding: 14px; border: 0; border-radius: 999px;
          background: var(--primary); color: var(--on-primary, var(--bg)); font: inherit; font-size: 15px;
          font-weight: 700; cursor: pointer; flex-shrink: 0; }
        .dm-type { display: flex; gap: 8px; margin-top: 16px; }
        .dm-type input { flex: 1; min-width: 0; padding: 11px 14px; border-radius: 12px;
          border: 1px solid var(--border); background: var(--panel); color: var(--text); font: inherit; font-size: 13px; }
        .dm-type button { padding: 0 18px; border-radius: 12px; border: 1.5px solid var(--primary);
          background: transparent; color: var(--primary); font: inherit; font-size: 13px; font-weight: 700; }
      `}</style>

      <button className="dm-back" disabled={busy} onClick={onBack}>‹ Back</button>
      <h1>How will you use this phone?</h1>
      <p className="dm-lead">Pick one to finish setting up AutoBingwa.</p>

      {MODES.map((m) => (
        <button key={m.key} className={'dm-opt' + (mode === m.key ? ' on' : '')} disabled={busy}
          aria-pressed={mode === m.key} onClick={() => { setMode(m.key); setMsg('') }}>
          <span className="dm-dot" />
          <span><strong>{m.title}</strong><small>{m.desc}</small></span>
        </button>
      ))}

      {msg && <p className="dm-msg">{msg}</p>}

      <button className="dm-next" disabled={busy} onClick={next}>
        {busy ? 'Please wait…' : mode === 'solo' ? 'Continue' : 'Scan QR code'}
      </button>

      {mode === 'connect' && (
        <div className="dm-type">
          <input value={typed} placeholder="Or type the code" autoCapitalize="characters"
            onChange={(e) => setTyped(e.target.value)} />
          <button disabled={busy || !typed.trim()} onClick={() => link(typed.trim())}>Link</button>
        </div>
      )}
    </div>
  )
}