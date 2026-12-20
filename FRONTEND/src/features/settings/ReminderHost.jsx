import { useEffect, useRef, useState } from 'react'
import { App as CapApp } from '@capacitor/app'
import { isNative, AutoBingwa } from '../../engine/native.js'
import { loadReminders, startReminderWatcher, pushReminders } from '../../engine/reminders.js'

const btn = {
  display: 'block', width: '100%', padding: '17px 0', border: 0, borderRadius: 999, cursor: 'pointer',
  font: 'inherit', fontSize: 17, fontWeight: 700,
}

export default function ReminderHost() {
  const [alert, setAlert] = useState(null)
  const cur = useRef(null)
  const watcher = useRef(null)

  const ring = async (a) => {
    cur.current = a
    setAlert(a)
    if (isNative()) {
      try { await AutoBingwa.alarmStart({ key: a.key, title: a.title, text: a.text, mode: loadReminders().mode }) } catch { /* ignore */ }
    }
  }
  const stop = () => {
    cur.current = null
    setAlert(null)
    if (isNative()) AutoBingwa.alarmStop().catch(() => {})
  }
  const snooze = () => {
    const a = cur.current
    cur.current = null
    setAlert(null)
    if (isNative()) AutoBingwa.alarmSnooze({ key: a ? a.key : '', minutes: 10 }).catch(() => {})
    else if (watcher.current && a) watcher.current.snooze(a.key, 10)
  }

  // The popup follows the phone's alarm, whoever started or stopped it
  useEffect(() => {
    if (!isNative()) return undefined
    let dead = false
    const sync = async () => {
      try {
        const s = await AutoBingwa.alarmState()
        if (dead) return
        if (s.ringing) {
          const a = { key: s.key, title: s.title, text: s.text }
          if (!cur.current || cur.current.key !== a.key) { cur.current = a; setAlert(a) }
        } else if (cur.current) {
          cur.current = null
          setAlert(null)
        }
      } catch { /* ignore */ }
    }
    sync()
    const t = setInterval(sync, 2000)
    let h = null
    CapApp.addListener('resume', sync).then((x) => { h = x }).catch(() => {})
    return () => { dead = true; clearInterval(t); if (h) h.remove() }
  }, [])

  useEffect(() => {
    watcher.current = startReminderWatcher({ busy: () => !!cur.current, onFire: ring })
    const test = () => ring({ key: 'test', title: 'Test reminder', text: 'This is how your alarm will sound.' })
    const push = () => pushReminders()
    window.addEventListener('ab-reminder-test', test)
    window.addEventListener('ab-balances', push)
    push()
    return () => {
      watcher.current.stop()
      window.removeEventListener('ab-reminder-test', test)
      window.removeEventListener('ab-balances', push)
    }
  }, [])

  if (!alert) return null
  return (
    <div role="alertdialog" aria-modal="true" aria-label={alert.title} style={{
      position: 'fixed', inset: 0, zIndex: 9999, display: 'grid', placeItems: 'center',
      background: 'rgba(0,0,0,.78)', padding: 20,
    }}>
      <div style={{
        width: '100%', maxWidth: 380, boxSizing: 'border-box', padding: 24, borderRadius: 24, textAlign: 'center',
        background: 'var(--card-bg, #1c1c1e)', color: 'inherit', border: '1px solid var(--border-color, #333)',
      }}>
        <div style={{ fontSize: 44 }} aria-hidden="true">⏰</div>
        <h2 style={{ margin: '8px 0 6px', fontSize: 21 }}>{alert.title}</h2>
        <p style={{ margin: '0 0 22px', opacity: 0.8, lineHeight: 1.5 }}>{alert.text}</p>
        <button style={{ ...btn, background: '#e5484d', color: '#fff' }} onClick={stop}>Turn off alarm</button>
        {alert.key !== 'test' && (
          <button style={{ ...btn, marginTop: 10, background: 'transparent', color: 'inherit', border: '2px solid var(--border-color, #444)' }}
            onClick={snooze}>
            Snooze 10 min
          </button>
        )}
      </div>
    </div>
  )
}