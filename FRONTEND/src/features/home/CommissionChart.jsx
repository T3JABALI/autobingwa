import { useEffect, useRef, useState } from 'react'

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Fixed medium canvas. A narrow phone shrinks the whole picture evenly, so it never looks squeezed.
// To make the chart taller or shorter, change H only.
const MIN_W = 320 // on a phone narrower than this, the whole chart shrinks evenly instead of squeezing
const H = 160

// Always 5 values on the Y axis: 0 and four equal steps up
// Always 5 values on the Y axis: 0 and four equal steps up.
// The top sits close above the highest value, so the curve uses the graph's height.
function scale(max) {
  if (!(max > 0)) return { top: 40, step: 10 }
  const rough = max / 4
  const mag = Math.pow(10, Math.floor(Math.log10(rough)))
  let step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10].map((m) => m * mag).find((s) => s >= rough)
  step = Math.max(1, step) // never finer than KES 1
  return { top: step * 4, step }
}

const short = (v) =>
  v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : Number.isInteger(v) ? String(v) : String(+v.toFixed(1))
const val = (v) => Math.max(0, Number(v) || 0)
// Full number up to 10,000, then 10k, 10.1k and so on
const label = (v) => (v >= 10000 ? short(v) : v.toLocaleString('en-KE', { maximumFractionDigits: 1 }))
const curve = (pts) =>
  pts.reduce((d, [px, py], i) => {
    if (i === 0) return `M${px},${py}`
    const [qx, qy] = pts[i - 1]
    const mx = (qx + px) / 2
    return `${d} C${mx},${qy} ${mx},${py} ${px},${py}`
  }, '')

// series: [{ values: number[], color: '#22E07A', fill?: boolean }]
// upto: last index that has real data (later points are not drawn)
export function GlowChart({ series = [], labels = [], upto = -1, from = 0, highlight = -1, showValues = false, uid = 'g', hidden = false, unit = 'KES', height: H = 160 }) {
  const box = useRef(null)
  const [width, setWidth] = useState(MIN_W)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0].contentRect.width)
      if (w > 0) setWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const W = Math.max(MIN_W, width)
  const n = labels.length
  const lastIdx = Math.min(upto, n - 1)
  let max = 0
  series.forEach((s) => {
    for (let i = from; i <= lastIdx; i++) max = Math.max(max, val(s.values[i]))
  })
  const { top, step } = scale(max)
  const ticks = [0, 1, 2, 3, 4].map((i) => i * step)

  const padL = 34
  const padR = 10
  const padT = 16
  const padB = 24
  const inset = 16
  const left = padL
  const right = W - padR
  const cw = right - left
  const ch = H - padT - padB
  const x = (i) => left + inset + (n > 1 ? ((cw - 2 * inset) * i) / (n - 1) : (cw - 2 * inset) / 2)
  const y = (v) => padT + ch - (v / top) * ch
  const base = y(0)
  const txt = { fontFamily: 'inherit', fontSize: 8 }
  const axis = { stroke: 'var(--soft)', strokeWidth: 1.2, opacity: 0.75 }

  return (
       <div ref={box} style={{ width: '100%', flex: '0 0 auto' }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ display: 'block', width: '100%', height: 'auto' }}
        role="img"
        aria-label="Chart"
      >
        <defs>
          <filter id={`${uid}-glow`} filterUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
            <feGaussianBlur stdDeviation="3.5" />
          </filter>
          {series.map((s, k) => (
            <linearGradient key={k} id={`${uid}-f${k}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={{ stopColor: s.color, stopOpacity: 0.62 }} />
              <stop offset="1" style={{ stopColor: s.color, stopOpacity: 0.04 }} />
            </linearGradient>
          ))}
        </defs>

        <text x={left - 5} y="9" textAnchor="end" style={{ ...txt, fill: 'var(--soft)', fontSize: 7.5 }}>{unit}</text>

        {/* Dotted lines start at the Y axis and cut the graph into 4 equal spaces */}
        {ticks.map((t, i) => (
          <g key={i}>
            {i > 0 && (
              <line x1={left} x2={right} y1={y(t)} y2={y(t)} style={{ stroke: 'var(--border)', strokeWidth: 1, strokeDasharray: '3 4' }} />
            )}
            <text x={left - 5} y={y(t) + 2.8} textAnchor="end" style={{ ...txt, fill: 'var(--soft)' }}>
              {hidden ? '•••' : short(t)}
            </text>
          </g>
        ))}

        {/* The two lines that define the graph */}
        <line x1={left} x2={left} y1={padT} y2={base} style={axis} />
        <line x1={left} x2={right} y1={base} y2={base} style={axis} />

        {series.map((s, k) => {
          const pts = []
          for (let i = from; i <= lastIdx; i++) pts.push([x(i), y(val(s.values[i]))])
          if (!pts.length) return null
          const line = curve(pts)
          const area = pts.length > 1 ? `${line} L${pts[pts.length - 1][0]},${base} L${pts[0][0]},${base} Z` : ''
          return (
            <g key={k}>
              {s.fill && area && <path d={area} style={{ fill: `url(#${uid}-f${k})` }} />}
              {s.fill && pts.length === 1 && (
                <rect x={pts[0][0] - 1.5} y={pts[0][1]} width="3" height={Math.max(0, base - pts[0][1])} rx="1.5" style={{ fill: `url(#${uid}-f${k})` }} />
              )}
              {pts.length > 1 && (
                <path d={line} filter={`url(#${uid}-glow)`} style={{ fill: 'none', stroke: s.color, strokeWidth: 7, opacity: 0.55, strokeLinecap: 'round' }} />
              )}
              {pts.length > 1 && (
                <path d={line} style={{ fill: 'none', stroke: s.color, strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' }} />
              )}
  {pts.map(([px, py], j) => (
  <g key={j}>
    <circle cx={px} cy={py} r="7" style={{ fill: s.color, opacity: 0.22 }} />
    <circle cx={px} cy={py} r="3.2" style={{ fill: 'var(--bg)', stroke: s.color, strokeWidth: 1.8 }} />
    {showValues && !hidden && k === series.length - 1 && val(s.values[from + j]) > 0 && (
      <text x={px} y={Math.max(9, py - 9)} textAnchor="middle" style={{ ...txt, fill: 'var(--text)', fontWeight: 700 }}>
        {label(val(s.values[from + j]))}
      </text>
    )}
  </g>
))}
            </g>
          )
        })}

        {labels.map((d, i) => (
          <text
            key={d}
            x={x(i)}
            y={H - 7}
            textAnchor="middle"
            style={{ ...txt, fontSize: 7.5, fill: i === highlight ? 'var(--primary)' : 'var(--soft)', fontWeight: i === highlight ? 700 : 400 }}
          >
            {d}
          </text>
        ))}
      </svg>
    </div>
  )
}

const two = (n) => String(n).padStart(2, '0')

// "Sun - 06", "Mon - 07" ... for the week that today is in, Sunday first
function weekLabels() {
  const now = new Date()
  return WEEKDAYS.map((d, i) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() + i)
    return `${d} - ${two(day.getDate())}`
  })
}

// The Home screen chart: daily commissions, Sunday to Saturday
export default function CommissionChart({ values = [], todayIndex = -1, hidden = false }) {
  const last = todayIndex >= 0 ? Math.min(todayIndex, values.length - 1) : values.length - 1
  // First day that has a real value (earlier days are null, before the person started using the app)
  const first = values.findIndex((v) => v !== null && v !== undefined)
  const from = first < 0 ? 0 : first
  return (
    <GlowChart
      uid="hm"
      labels={weekLabels()}
      upto={last}
      from={from}
      highlight={todayIndex}
      showValues
      hidden={hidden}
      series={[{ values, color: 'var(--primary)', fill: true }]}
    />
  )
}