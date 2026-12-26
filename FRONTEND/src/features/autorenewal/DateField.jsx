import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useBackHandler } from '../ui/useBack.js'

const pad = (n) => String(n).padStart(2, '0')
const value = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`

function Calendar({ selected, min, onPick, onClose }) {
  const [view, setView] = useState(() => {
    const d = new Date(`${selected}T00:00`)
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  useBackHandler(() => { onClose() })
  const y = view.getFullYear()
  const m = view.getMonth()
  const blanks = (view.getDay() + 6) % 7
  const count = new Date(y, m + 1, 0).getDate()
  const move = (n) => setView(new Date(y, m + n, 1))

  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-body">
          <div className="dp-head">
            <button type="button" onClick={() => move(-1)} aria-label="Previous month">‹</button>
            <h3>{view.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h3>
            <button type="button" onClick={() => move(1)} aria-label="Next month">›</button>
          </div>
          <div className="dp-grid">
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <small key={i}>{d}</small>)}
            {Array.from({ length: blanks }, (_, i) => <span key={`b${i}`} />)}
            {Array.from({ length: count }, (_, i) => {
              const v = value(y, m, i + 1)
              return (
                <button type="button" key={v} disabled={v < min}
                  className={v === selected ? 'on' : ''}
                  onClick={() => { onPick(v); onClose() }}>
                  {i + 1}
                </button>
              )
            })}
          </div>
        </div>
        <div className="sheet-bar">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  )
}

export default function DateField({ value: selected, min, onChange }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="pk-trigger" onClick={() => setOpen(true)}>
        {new Date(`${selected}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
      </button>
      {open && createPortal(
        <Calendar selected={selected} min={min} onPick={onChange} onClose={() => setOpen(false)} />,
        document.querySelector('.app') || document.body
      )}
    </>
  )
}