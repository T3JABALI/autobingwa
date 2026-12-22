import { useState } from 'react'
import { loadReminders, saveReminders } from '../../engine/reminders.js'

const MODES = [
  { id: 'both', label: 'Ring and vibrate', desc: 'Soft chime with a heartbeat vibration' },
  { id: 'ring', label: 'Ring only', desc: 'Chime without vibration' },
  { id: 'vibrate', label: 'Vibrate only', desc: 'Silent, vibration only' },
]

function Switch({ on, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      className={`st-switch ${on ? 'on' : ''}`} onClick={onChange}>
      <span className="st-thumb" />
    </button>
  )
}

export default function RemindersPage({ onBack }) {
  const [r, setR] = useState(loadReminders)
  const set = (patch) => { const n = { ...r, ...patch }; setR(n); saveReminders(n) }
  const setItem = (k, patch) => set({ [k]: { ...r[k], ...patch } })
  const digits = (v) => v.replace(/\D/g, '').slice(0, 6)
  const card = { margin: '0 8px 14px' }

  // A plain function (not a component) so the input keeps focus while typing
  const threshold = (k, title, desc, label, hint) => (
    <div className="as-card" style={card}>
      <div className="sx-item" style={{ cursor: 'default', borderBottom: r[k].on ? undefined : 0 }}>
        <span><strong>{title}</strong><small>{desc}</small></span>
        <Switch on={r[k].on} onChange={() => setItem(k, { on: !r[k].on })} label={title} />
      </div>
      {r[k].on && (
        <div className="sx-pad">
          <label className="st-label" htmlFor={`rm-${k}`}>{label}</label>
          <input id={`rm-${k}`} className="st-field" inputMode="numeric" value={r[k].threshold}
            onChange={(e) => setItem(k, { threshold: digits(e.target.value) })} />
          <p className="st-desc" style={{ marginTop: 8 }}>{hint}</p>
        </div>
      )}
    </div>
  )

  return (
    <div className="sx">
      <div className="st-head">
        <button className="st-icon" onClick={onBack} aria-label="Back to settings">
          <svg viewBox="0 0 24 24"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
        </button>
        <h1>Reminders</h1>
      </div>

      <p className="sx-label">Low airtime</p>
      {threshold('airtime', 'Airtime alert', 'Alarm when airtime is almost finished or finished',
        'Alert threshold (KES)', 'Rings when the balance drops to this amount or below. Set 0 to ring only when it is finished.')}

      <p className="sx-label">Low tokens</p>
      {threshold('tokens', 'Token alert', 'Alarm when tokens are almost finished or finished',
        'Alert threshold (tokens)', 'Rings when tokens drop to this number or below. Not used while you have unlimited tokens.')}
      <p className="sx-label">Unlimited plan</p>
      <div className="as-card" style={card}>
        <div className="sx-item" style={{ cursor: 'default', borderBottom: r.unlimited.on ? undefined : 0 }}>
          <span><strong>Unlimited plan alert</strong><small>Alarm when your unlimited plan is about to end, and when it has ended</small></span>
          <Switch on={r.unlimited.on} onChange={() => setItem('unlimited', { on: !r.unlimited.on })} label="Unlimited plan alert" />
        </div>
        {r.unlimited.on && (
          <div className="sx-pad">
            <label className="st-label" htmlFor="rm-unl">Ring when this much time is left</label>
            <input id="rm-unl" className="st-field" inputMode="numeric" value={r.unlimited.amount}
              onChange={(e) => setItem('unlimited', { amount: digits(e.target.value) })} />
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              {[['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days']].map(([id, label]) => (
                <button key={id} className="st-chip" aria-pressed={r.unlimited.unit === id}
                  style={r.unlimited.unit === id ? { borderColor: '#2e9e45', color: '#2e9e45' } : undefined}
                  onClick={() => setItem('unlimited', { unit: id })}>{label}</button>
              ))}
            </div>
            <p className="st-desc" style={{ marginTop: 8 }}>
              Example: 2 Days rings when 2 days are left. It also rings once the plan has ended.
            </p>
          </div>
        )}
      </div>
      <p className="sx-label">Accessibility</p>
      <div className="as-card" style={card}>
        <div className="sx-item" style={{ cursor: 'default', borderBottom: 0 }}>
          <span><strong>Accessibility off alert</strong><small>Alarm when the USSD accessibility service is switched off</small></span>
          <Switch on={r.accessibility.on} onChange={() => setItem('accessibility', { on: !r.accessibility.on })} label="Accessibility alert" />
        </div>
      </div>

      <p className="sx-label">Alarm style</p>
      {MODES.map((m) => (
        <button key={m.id} role="radio" aria-checked={r.mode === m.id}
          className={`sx-item sx-radio ${r.mode === m.id ? 'on' : ''}`} onClick={() => set({ mode: m.id })}>
          <span><strong>{m.label}</strong><small>{m.desc}</small></span>
          <span className="sx-dot" />
        </button>
      ))}

      <p className="sx-label">Ask again every</p>
      <div className="sx-pad" style={{ display: 'flex', gap: 8 }}>
        {[10, 30, 60].map((m) => (
          <button key={m} className="st-chip" aria-pressed={r.repeatMin === m}
            style={r.repeatMin === m ? { borderColor: '#2e9e45', color: '#2e9e45' } : undefined}
            onClick={() => set({ repeatMin: m })}>{m} min</button>
        ))}
      </div>
      <p className="sx-pad st-desc">While the problem remains, the alarm rings again after this time.</p>

      <div className="sx-pad">
        <button className="st-btn" onClick={() => window.dispatchEvent(new CustomEvent('ab-reminder-test'))}>
          Test alarm
        </button>
      </div>
    </div>
  )
}