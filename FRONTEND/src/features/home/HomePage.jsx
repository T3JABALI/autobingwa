
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning'
import UssdSetup from './UssdSetup.jsx'
import {
  subscribe, loadTransactions, loadAirtime, loadWallet, deleteTransactions, loadRemovedRows,

  updateTransaction, deleteTransaction,
} from './dataStore.js'
import { CSS } from './homeStyles.js'
import { confirmDialog } from '../ui/dialog.js'
import CommissionChart, { GlowChart, WEEKDAYS } from './CommissionChart.jsx'
import { Icon } from './HomeParts.jsx'
import VerifiedBadge from './VerifiedBadge.jsx'
import { engine } from '../../engine/index.js'
import { isNative, getSims, refreshAirtime, sendSms, AutoBingwa } from '../../engine/native.js'
import { loadConfig, last9, isBlacklisted } from '../../engine/config.js'
import { loadClients, saveClients, CLIENTS_EVENT } from '../../engine/clientsStore.js'
import { commissionByDay, commissionThisWeek, getAirtimeBalance } from '../../engine/balances.js'
import { useBackHandler } from '../ui/useBack.js'
import { tokenStatus } from '../../engine/tokens.js'
import { pairWithConnect, useLink } from '../connect/pairing.js'
import { todayTotals } from './totals.js'
// The card reads the balance the *144# check saved; the old store is only a fallback
const readAirtime = () => {
  const b = getAirtimeBalance()
  return b && Number.isFinite(Number(b.value)) ? Number(b.value) : loadAirtime()
}

const DAY = 86400000
const FILTERS = ['All', 'Completed', 'Pending', 'Scheduled', 'Failed']
const ALL_FILTERS = ['All', 'Completed', 'Pending', 'Scheduled', 'Failed', 'Unmatched', 'Awaiting commission', 'Unverified', 'Paused', 'Skipped']
const RANGES = [['All', 'All'], ['Today', 'Today'], ['Yesterday', 'Yesterday'], ['7d', '7 Days'], ['30d', '30 Days']]
const SHORT = { Completed: 'Success', Scheduled: 'Sched.', 'Awaiting commission': 'Awaiting' }
const TONE = { Completed: 'ok', Pending: 'warn', Processing: 'warn', Scheduled: 'info', Failed: 'bad', Unmatched: 'bad', Paused: 'warn', Skipped: 'warn', 'Awaiting commission': 'warn', Unverified: 'bad' }

// The label a transaction is shown with. Awaiting commission and Unverified are *180 purchases
// whose first response came but whose confirmation SMS has not (see engine.js).
const stateOf = (t) =>
  t.status === 'Completed' && t.verify === 'awaiting'
    ? 'Awaiting commission'
    : t.status === 'Completed' && t.verify === 'unverified'
      ? 'Unverified'
      : t.status

// The label shown beside a transaction that did not come from a customer payment
const tagOf = (t) =>
  t.blacklisted
    ? '🚫 BLACKLISTED'
    : t.isFallback
      ? (t.fallbackDepth || 1) > 1 ? '(FB)' : '(FALLBACK)'
      : t.renewal
        ? `(RENEWAL ${t.renewal.day}/${t.renewal.of})`
        : t.source === 'sitelink' || String(t.id).startsWith('sl-')
          ? '(SITELINK)'
          : t.source === 'quickdial'
            ? '(QUICK DIAL)'
            : ''

// Row, bottom bar and chart styling now live in abExtras.css. This keeps only the small leftovers.
const HOME_EXTRA = `
  .hm-note { position: static !important; margin: 0 0 6px !important; z-index: auto !important; }
  .hm-s-all .hm-head { position: static !important; display: flex; align-items: center; gap: 12px; margin: 4px 0 10px; }
  .hm-s-all .hm-search { position: static !important; display: block; width: 100%; box-sizing: border-box; margin: 0 0 10px; }
  .hm-s-all .hm-chips {
    display: flex !important; flex-wrap: nowrap !important; overflow-x: auto !important;
    gap: 8px; margin: 0 -4px 14px !important; padding: 0 4px 6px;
    scrollbar-width: none; -webkit-overflow-scrolling: touch;
  }
  .hm-s-all .hm-chips::-webkit-scrollbar { display: none; }
  .hm-s-all .hm-chip { flex: 0 0 auto !important; white-space: nowrap; }
  .hm-s-all .hm-head h2 { margin: 0; }
  .hm-s-all .hm-list { display: flex; flex-direction: column; gap: 10px; }
  .hm-s-home .hm-bigbtn.holding { filter: brightness(1.3); }
   .hm-fab { overflow: visible !important; }
.hm-fab svg.hm-fab-ring { position: absolute !important; top: -8px !important; left: -8px !important; width: calc(100% + 16px) !important; height: calc(100% + 16px) !important; margin: 0 !important; transform: rotate(-90deg); pointer-events: none; }
.hm-fab svg.hm-fab-ring circle { fill: none !important; stroke-width: 6 !important; }
.hm-fab svg.hm-fab-ring .track { stroke: rgba(34, 197, 94, 0.25) !important; }
.hm-fab svg.hm-fab-ring .bar { stroke: #22c55e !important; stroke-linecap: round; stroke-dasharray: 100; stroke-dashoffset: 100; animation-name: hm-fab-fill; animation-timing-function: linear; animation-fill-mode: forwards; }
@keyframes hm-fab-fill { to { stroke-dashoffset: 0; } }
  .hm-sec-acts { display: flex; align-items: center; gap: 6px; }
  .hm-fb { margin-left: 8px; font-size: 12px; font-weight: 800; letter-spacing: 0.04em; color: var(--primary); white-space: nowrap; }
  .hm-fbnote { margin: 0 0 12px; padding: 10px 12px; border-radius: 10px; font-size: 14px; border: 1px solid var(--border); }
  .hm-fbnote b { color: var(--primary); }
  .hm-modal-back {
    position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; padding: 20px;
    background: rgba(0, 0, 0, 0.6);
  }
  .hm-modal {
    width: 100%; max-width: 380px; padding: 22px 18px; border-radius: 20px;
    background: var(--bg); color: var(--text); border: 1px solid var(--border);
  }
  .hm-modal h3 { margin: 0 0 6px; font-size: 19px; }
  .hm-modal p { margin: 0 0 16px; font-size: 14px; color: var(--soft); }
  .hm-simbtn {
    display: block; width: 100%; margin-top: 10px; padding: 16px; border-radius: 14px; cursor: pointer;
    border: 2px solid var(--primary); background: transparent; color: var(--text); font: inherit;
    font-size: 17px; font-weight: 700; text-align: left;
  }
  .hm-simbtn small { display: block; margin-top: 3px; font-size: 13px; font-weight: 400; color: var(--soft); }
  .hm-simbtn:disabled { opacity: 0.4; cursor: not-allowed; }
  .hm-modal .hm-cancel {
    display: block; width: 100%; margin-top: 14px; padding: 12px; border: 0; background: transparent;
    color: var(--soft); font: inherit; font-size: 15px; cursor: pointer;
  }
  .hm-row { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
  .hm-row.sel { outline: 2px solid var(--primary); outline-offset: -2px; }
  .hm-selbar {
    position: fixed; top: 0; left: 0; right: 0; z-index: 60;
    padding: calc(env(safe-area-inset-top, 0px) + 8px) 12px 10px;
    background: var(--bg); border-bottom: 1px solid var(--border); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
  }
  .hm-selbar-top { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .hm-selbar-top b { flex: 1; font-size: 16px; }
  .hm-selx { display: grid; place-items: center; width: 38px; height: 38px; border: 0; border-radius: 50%; background: transparent; color: var(--text); cursor: pointer; }
  .hm-selacts { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
  .hm-selact {
    display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 8px 2px;
    border: 1px solid var(--border); border-radius: 12px; background: transparent; color: var(--text);
    font: inherit; font-size: 11px; cursor: pointer;
  }
  .hm-selact.del { color: #e5484d; }
  .hm-actions2 { display: grid !important; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 8px; }
  .hm-actions2 .hm-act { flex-direction: column; gap: 4px; padding: 10px 4px; font-size: 12px; text-align: center; }
  .hm-ta {
    width: 100%; box-sizing: border-box; padding: 12px; border-radius: 12px; border: 1px solid var(--border);
    background: transparent; color: var(--text); font: inherit; font-size: 15px; resize: vertical;
  }
  .hm-qk { display: flex; flex-direction: column; gap: 6px; margin: 10px 0 4px; }
  .hm-qk button {
    padding: 8px 10px; border-radius: 10px; border: 1px dashed var(--border); background: transparent;
    color: var(--soft); font: inherit; font-size: 12px; text-align: left; cursor: pointer;
  }
  .hm-simbtn.hm-center { text-align: center; }
  .hm-modal .hm-scroll { max-height: 50vh; overflow-y: auto; }

  /* Status colours. Rows: the word itself is coloured. Detail screen: solid pill with white text. */
  .hm-row-end .st[data-status="Completed"]  { color: #22c55e !important; }
  .hm-row-end .st[data-status="Failed"]     { color: #ef4444 !important; }
  .hm-row-end .st[data-status="Pending"]    { color: #f59e0b !important; }
  .hm-row-end .st[data-status="Processing"] { color: #a855f7 !important; }
  .hm-row-end .st[data-status="Scheduled"]  { color: #06b6d4 !important; }
  .hm-row-end .st[data-status="Unmatched"]  { color: #8b5cf6 !important; }
  .hm-row-end .st[data-status="Paused"]     { color: #f97316 !important; }
  .hm-row-end .st[data-status="Skipped"]    { color: #94a3b8 !important; }

  .hm-status[data-status="Completed"]  { background: #16a34a !important; color: #fff !important; }
  .hm-status[data-status="Failed"]     { background: #dc2626 !important; color: #fff !important; }
  .hm-status[data-status="Pending"]    { background: #d97706 !important; color: #fff !important; }
  .hm-status[data-status="Processing"] { background: #9333ea !important; color: #fff !important; }
  .hm-status[data-status="Scheduled"]  { background: #0891b2 !important; color: #fff !important; }
  .hm-status[data-status="Unmatched"]  { background: #7c3aed !important; color: #fff !important; }
  .hm-status[data-status="Paused"]     { background: #ea580c !important; color: #fff !important; }
  .hm-status[data-status="Skipped"]    { background: #64748b !important; color: #fff !important; }

  /* Awaiting commission and Unverified */
  .hm-row-end .st { white-space: nowrap; }
  .hm-row-end .st[data-status="Awaiting commission"] { color: #2563eb !important; }
  .hm-row-end .st[data-status="Unverified"]          { color: #f43f5e !important; }
  .hm-status[data-status="Awaiting commission"] { background: #2563eb !important; color: #fff !important; }
  .hm-status[data-status="Unverified"]          { background: #e11d48 !important; color: #fff !important; }

  /* Verification chip above the action icons */
  .hm-page .hm-vf { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: auto; padding: 7px 12px; border-radius: 999px; border: 1px solid var(--border); font-size: 13px; font-weight: 800; }
  .hm-page .hm-vf + .hm-actions { margin-top: 0 !important; }
  .hm-vf svg { width: 20px; height: 20px; flex-shrink: 0; }
  .hm-vf-verified { color: #1d9bf0; background: rgba(29, 155, 240, 0.12); border-color: rgba(29, 155, 240, 0.45); }
  .hm-vf-awaiting { color: #2563eb; background: rgba(37, 99, 235, 0.12); border-color: rgba(37, 99, 235, 0.45); }
  .hm-vf-unverified { color: #f43f5e; background: rgba(244, 63, 94, 0.12); border-color: rgba(244, 63, 94, 0.45); }
  
  /* Detail screen: chip and actions sit at the bottom, icons medium */
  .hm-s-detail { display: flex; flex-direction: column; min-height: calc(100dvh - 110px); }
  .hm-s-detail .hm-bottom {
    margin-top: auto; padding-top: 20px; padding-bottom: 12px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .hm-s-detail .hm-bottom .hm-vf { margin-top: 0; padding: 6px 12px; font-size: 12.5px; }
  .hm-s-detail .hm-bottom .hm-actions,
  .hm-s-detail .hm-bottom .hm-actions2 { margin-top: 0 !important; }
  .hm-s-detail .hm-act { padding: 9px 4px; font-size: 12px; gap: 4px; }
  .hm-s-detail .hm-act svg { width: 17px !important; height: 17px !important; }
     /* Keep the menu bar, and start these screens below it */
  .hm-page.hm-s-detail, .hm-page.hm-s-reschedule {
    padding-top: 64px !important;
  }
  .hm-page.hm-s-all {
    padding-top: 6px !important;
  }
  .hm-page.hm-s-detail .hm-actions, .hm-page.hm-s-detail .hm-actions2 {
    display: grid !important; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 8px;
  }
  .hm-page.hm-s-detail .hm-actions .hm-act {
    flex-direction: column; gap: 4px; padding: 10px 4px; font-size: 12px; line-height: 1.15; text-align: center;
  }
.hm-s-detail .hm-vf svg { width: 17px !important; height: 17px !important; }
  .hm-s-home .hm-bigbtn.linked { background: #16a34a !important; border-color: #16a34a !important; color: #fff !important; }

  /* Transactions page: swipe rows */
  .hm-chiprow { position: relative; margin: 0 0 10px; }
  .hm-page.hm-s-all > .hm-chiprow { position: relative !important; }
  .hm-chiprow .hm-chips { margin: 0 !important; padding: 2px 2px 6px !important; }
  .hm-more {
    position: absolute; top: 0; bottom: 6px; width: 46px; border: 0; z-index: 2; pointer-events: none;
    display: flex; align-items: center; color: var(--primary); font-size: 32px; font-weight: 800; line-height: 1;
  }
  .hm-more.r { right: 0; justify-content: flex-end; padding-right: 6px; background: linear-gradient(to right, transparent, var(--bg) 60%); }
  .hm-more.l { left: 0; justify-content: flex-start; padding-left: 6px; background: linear-gradient(to left, transparent, var(--bg) 60%); }
  .hm-more.r span { animation: hmNudge 1.4s ease-in-out infinite; }
  @keyframes hmNudge { 0%, 100% { transform: translateX(0); } 50% { transform: translateX(5px); } }
  .hm-page.hm-s-all .hm-cats .hm-chips { gap: 4px !important; }
  .hm-page.hm-s-all .hm-cats .hm-chip {
    flex: 0 0 calc((100% - 20px) / 6) !important; min-width: 0 !important; min-height: 44px !important;
    padding: 4px 2px !important; border-radius: 14px !important;
    display: flex !important; flex-direction: column !important; align-items: center !important; justify-content: center !important;
    gap: 1px; font-size: 10.5px !important; font-weight: 700 !important; line-height: 1.15 !important;
  }
  .hm-page.hm-s-all .hm-cats .hm-cl { white-space: nowrap; }
  .hm-page.hm-s-all .hm-cats .hm-cn { font-size: 12px; font-weight: 800; opacity: 0.85; }

  .hm-page.hm-s-all .hm-times .hm-chips { gap: 4px !important; overflow-x: hidden !important; }
  .hm-page.hm-s-all .hm-times .hm-chip {
    flex: 1 1 0 !important; min-width: 0 !important; min-height: 36px !important;
    padding: 6px 2px !important; font-size: 12px !important; font-weight: 600 !important;
    text-align: center; white-space: nowrap;
  }
  .hm-bal.tok.expired .hm-exp-title { font-size: 20px; font-weight: 800; color: #fff !important; line-height: 1.1; }
  .hm-bal.tok .hm-bal-val { padding-right: 0 !important; }

  /* Daily commissions: give the chart enough height so it is not squeezed */
  .hm-page.hm-s-home > section:nth-of-type(3) { flex: 0 0 auto !important; min-height: 0 !important; max-height: none !important; }
  .hm-page .hm-card.hm-chart { flex: 0 0 auto !important; height: auto !important; min-height: 0 !important; max-height: none !important; overflow: visible !important; padding: 8px 4px !important; display: flex !important; flex-direction: column !important; }
  .app.dark .hm-page .hm-card.hm-chart { background: #171c19 !important; border-color: #2a322e !important; }

  /* Top bar: the Advanced Mode button no longer takes space from the name. It sits slightly lower, above the eye icon. */
  .topbar .topbar-actions {
    position: relative !important; flex: 0 0 0 !important;
    width: 0 !important; min-width: 0 !important; overflow: visible !important;
  }
  .topbar .mode-stack {
    position: absolute !important; right: 0 !important; top: 50% !important;
    transform: translateY(calc(-50% + 14px)) !important; white-space: nowrap;
  }
      .hm-qrbtn {
    background: var(--primary) !important; color: var(--bg) !important;
    width: 42px !important; height: 42px !important; border-radius: 12px !important;
    display: grid !important; place-items: center !important;
  }
  .hm-qrbtn svg { width: 24px !important; height: 24px !important; stroke-width: 2.4; }

  html.ab-scanning, body.ab-scanning { background: transparent !important; }
  body.ab-scanning { visibility: hidden; }
  .ab-scan { visibility: visible; position: fixed; inset: 0; z-index: 99999; display: flex; flex-direction: column; background: transparent; }
  .ab-scan-bar, .ab-scan-hint, .ab-scan-foot { position: relative; z-index: 2; color: #fff; text-align: center; }
  .ab-scan-bar {
    display: flex; align-items: center; justify-content: space-between; background: #1b6b2a;
    padding: calc(env(safe-area-inset-top, 0px) + 14px) 16px 14px; font-size: 18px; font-weight: 700;
  }
  .ab-scan-bar button { border: 0; background: transparent; color: #fff; font: inherit; font-size: 17px; padding: 8px 4px; cursor: pointer; }
  .ab-scan-hint { background: rgba(0, 0, 0, 0.8); padding: 12px; font-size: 15px; font-weight: 600; }
  .ab-scan-foot { background: rgba(0, 0, 0, 0.85); padding: 18px 12px calc(env(safe-area-inset-bottom, 0px) + 18px); font-size: 15px; }
  .ab-scan-mid { flex: 1; display: grid; place-items: center; }
  .ab-scan-frame { position: relative; width: min(70vw, 320px); aspect-ratio: 1; box-shadow: 0 0 0 100vmax rgba(0, 0, 0, 0.55); }
  .ab-scan-frame i { position: absolute; width: 34px; height: 34px; border: 0 solid #fff; }
  .ab-scan-frame i.tl { top: -3px; left: -3px; border-top-width: 6px; border-left-width: 6px; }
  .ab-scan-frame i.tr { top: -3px; right: -3px; border-top-width: 6px; border-right-width: 6px; }
  .ab-scan-frame i.bl { bottom: -3px; left: -3px; border-bottom-width: 6px; border-left-width: 6px; }
  .ab-scan-frame i.br { bottom: -3px; right: -3px; border-bottom-width: 6px; border-right-width: 6px; }
  .topbar .greeting { flex: 1 1 auto !important; min-width: 0 !important; }
  .topbar .greet-line { flex-wrap: wrap !important; }
  .topbar .greet-name {
    white-space: normal !important; overflow: visible !important;
    text-overflow: clip !important; max-width: none !important; overflow-wrap: anywhere;
  }
 
  .topbar .greet-name { overflow-wrap: normal !important; word-break: normal !important; }

  /* Dark mode: scanner looks like the eye */
   .app.dark .hm-qrbtn { background: transparent !important; color: inherit !important; }

  /* Scanner and eye: a small row above the cards, never on top of them */
  .hm-s-home .hm-sec-head-acts { display: flex !important; justify-content: flex-end; margin: 0 0 6px !important; height: auto !important; min-height: 0 !important; }
  .hm-s-home .hm-sec-acts { position: static !important; display: flex; align-items: center; gap: 8px; }
  .hm-s-home .hm-sec-acts .hm-icon { width: 36px !important; height: 36px !important; }
  .hm-s-home .hm-qrbtn { width: 36px !important; height: 36px !important; }
  .hm-s-home .hm-qrbtn svg { width: 20px !important; height: 20px !important; }
  /* Overview cards: short, wide rectangles with small numbers */
  .app .hm-page.hm-s-home .hm-stats { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; gap: 6px !important; }
  .app .hm-page.hm-s-home .hm-stats .hm-stat {
    height: auto !important; min-height: 0 !important; max-height: 48px !important;
    padding: 5px 2px !important; gap: 0 !important; border-radius: 10px !important;
    display: flex !important; flex-direction: column !important; align-items: center !important; justify-content: center !important;
  }
  .app .hm-page.hm-s-home .hm-stats .hm-stat-n { font-size: 17px !important; line-height: 1.1 !important; }
  .app .hm-page.hm-s-home .hm-stats .hm-stat-l { font-size: 10.5px !important; line-height: 1.15 !important; white-space: nowrap !important; }

`

const pad = (n) => String(n).padStart(2, '0')
const money = (n) =>
  Number(n || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const startOfDay = (ts) => {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const fmtDate = (ts) => {
  const d = new Date(ts)
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)}`
}
const fmtTime = (ts) => {
  const d = new Date(ts)
  const h = d.getHours()
  return `${h % 12 || 12}:${pad(d.getMinutes())} ${h >= 12 ? 'PM' : 'AM'}`
}
const toDateValue = (ts) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const toTimeValue = (ts) => {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
// The time shown beside the status on the detail screen
const execAt = (t) =>
  t.status === 'Completed' && t.completedAt
    ? t.completedAt
    : t.status === 'Scheduled' && t.scheduledFor
      ? t.scheduledFor
      : t.createdAt

function ago(ts, now) {
  const mins = Math.max(0, Math.floor((now - ts) / 60000))
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase()
}

function unlimitedLeft(until, now) {
  const ms = until - now
  if (ms <= 0) return ''
  const d = Math.floor(ms / DAY)
  const h = Math.floor((ms % DAY) / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  if (d >= 1) return `${d}D ${h}Hrs`        // 19D 14Hrs
  if (h >= 1) return `${h}Hrs ${m}Min`      // 12Hrs 40Min
  return `${m}Min`                          // under an hour: 40Min
}
// Line icons for the new actions (same style as the copy icon)
const ICONS = {
  retry: <><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></>,
  trash: <><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M6 6l1 14h10l1-14" /></>,
  message: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  ban: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l3 3 5-6" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>,
  swap: <><path d="M7 7h12l-3-3" /><path d="M17 17H5l3 3" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  all: <><path d="M4 7l2 2 3-3" /><path d="M4 17l2 2 3-3" /><path d="M13 8h7M13 18h7" /></>,
    xcircle: <><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></>,
      qr: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20h1" /></>,
}
const Ic = ({ name, size = 20 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {ICONS[name]}
  </svg>
)
const BlueTick = ({ size = 20 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} role="img" aria-label="Verified">
    <path d="M12 2l2.6 2 3.2-.2 1 3 2.7 1.8-1 3.1 1 3.1-2.7 1.8-1 3-3.2-.2L12 22l-2.6-2-3.2.2-1-3L2.5 15.4l1-3.1-1-3.1L5.2 7.4l1-3 3.2.2z" fill="#1d9bf0" />
    <path d="M8.5 12.2l2.4 2.4 4.6-4.9" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
const QUICK = [
  'Hi {name}, your plan is being processed. Thank you for your patience.',
  'Hi {name}, sorry, we could not give that plan. Please contact us.',
  'Hi {name}, thank you for buying. Enjoy your plan!',
]
const firstName = (name) => {
  const w = String(name || '').trim().split(/\s+/)[0] || ''
  return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : 'Customer'
}
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase())
const readOffers = () => {
  try {
    const v = JSON.parse(localStorage.getItem('myOffers') || '[]')
    return Array.isArray(v) ? v : []
  } catch (e) {
    return []
  }
}
// A row of chips that scrolls sideways and shows an arrow while there is more to see
function ChipRow({ className = '', children }) {
  const ref = useRef(null)
  const [left, setLeft] = useState(false)
  const [right, setRight] = useState(false)
  const check = () => {
    const el = ref.current
    if (!el) return
    setLeft(el.scrollLeft > 4)
    setRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }
  useEffect(() => {
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [children])
  const nudge = (dir) => {
    const el = ref.current
    if (!el) return
    try { el.scrollBy({ left: dir * 180, behavior: 'smooth' }) } catch (e) { el.scrollLeft += dir * 180 }
  }
  return (
    <div className={`hm-chiprow ${className}`}>
      {left && <span className="hm-more l" aria-hidden="true"><span>‹</span></span>}
      <div className="hm-chips" role="tablist" ref={ref} onScroll={check}>{children}</div>
      {right && <span className="hm-more r" aria-hidden="true"><span>›</span></span>}
    </div>
  )
}
const FILTER_LABEL = { Completed: 'Successful', 'Awaiting commission': 'Awaiting Commission' }

// A row that scrolls sideways and fades at the edge when there is more to see
function TxScroll({ children }) {
  const ref = useRef(null)
  const [left, setLeft] = useState(false)
  const [right, setRight] = useState(false)
  const check = () => {
    const el = ref.current
    if (!el) return
    setLeft(el.scrollLeft > 4)
    setRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }
  useEffect(() => {
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [children])
  return (
    <div className={`tx-scroll ${left ? 'fl' : ''} ${right ? 'fr' : ''}`}>
      <div className="tx-scroll-in" role="tablist" ref={ref} onScroll={check}>{children}</div>
    </div>
  )
}

// Living star: glows, floats, blinks and smiles. The fill level is the success rate.
function SuccessRing({ pct, hidden, sad }) {
  const p = pct == null ? 0 : Math.max(0, Math.min(100, pct))
  const top = 14, bottom = 97.2
  const fillY = bottom - (p / 100) * (bottom - top)
  const STAR = 'M60 14 L71.17 44.63 L103.75 45.79 L78.07 65.87 L87.04 97.21 L60 79 L32.96 97.21 L41.93 65.87 L16.25 45.79 L48.83 44.63 Z'
  const sleepy = pct == null && !sad
  const big = !sad && !sleepy && p >= 70

  const depth = sleepy ? 3 : p >= 70 ? 12 : p >= 40 ? 8 : 5
  const smile = sad ? 'M51 70 Q60 61 69 70' : `M51 63 Q60 ${63 + depth} 69 63`
  const open = `M51 63 Q60 ${63 + depth * 2} 69 63 Z`
  const spark = (x, y, s, d) => (
    <path
      className="tx-spark"
      style={{ animationDelay: `${d}s` }}
      transform={`translate(${x} ${y}) scale(${s})`}
      d="M0 -5 Q0.9 -0.9 5 0 Q0.9 0.9 0 5 Q-0.9 0.9 -5 0 Q-0.9 -0.9 0 -5 Z"
    />
  )
  return (
    <div className={`tx-star ${sad ? 'sad lit' : p > 0 ? 'lit' : ''} ${sleepy ? 'sleepy' : ''}`} role="img" aria-label={pct == null ? 'No success rate yet' : `${pct}% success`}>
      <svg viewBox="2 2 116 106">
        <defs>
          <clipPath id="txStarClip"><path d={STAR} /></clipPath>
        </defs>

        <g className="tx-sparks">
          {spark(12, 22, 1, 0)}
          {spark(108, 30, 0.8, 0.7)}
          {spark(104, 92, 1.1, 1.4)}
          {spark(18, 88, 0.7, 2.1)}
        </g>

        <g className="tx-body">
          <path className="tx-star-base" d={STAR} />
          <g clipPath="url(#txStarClip)">
            <rect className="tx-star-fill" x="0" y={fillY} width="120" height={120 - fillY} />
            <path className="tx-star-shine" d="M60 14 L71.17 44.63 L60 50 Z" />
          </g>
          <path className="tx-star-edge" d={STAR} />

          <g className="tx-face">
            <circle className="tx-cheek" cx="42" cy="62" r="4.2" />
            <circle className="tx-cheek" cx="78" cy="62" r="4.2" />

                {sleepy ? (
              <>
                <path className="tx-eye-closed" d="M44 53 Q50 57 56 53" />
                <path className="tx-eye-closed" d="M64 53 Q70 57 76 53" />
              </>
            ) : (
              <>
                <g className="tx-eye">
                  <ellipse className="tx-sclera" cx="50" cy="53" rx="5" ry="5.8" />
                  <g className="tx-look">
                    <circle className="tx-pupil" cx="50" cy="54" r="2.9" />
                    <circle className="tx-glint" cx="51.1" cy="52.6" r="1" />
                  </g>
                </g>
                <g className="tx-eye">
                  <ellipse className="tx-sclera" cx="70" cy="53" rx="5" ry="5.8" />
                  <g className="tx-look">
                    <circle className="tx-pupil" cx="70" cy="54" r="2.9" />
                    <circle className="tx-glint" cx="71.1" cy="52.6" r="1" />
                  </g>
                </g>
              </>
            )}
            {sad && (
              <>
                <path className="tx-eye-closed" d="M44 46 L55 43" />
                <path className="tx-eye-closed" d="M65 43 L76 46" />
                <path className="tx-tear" d="M45 60 Q41 66 45 68 Q49 66 45 60 Z" />
              </>
            )}
            {big ? (
              <>
                <path className="tx-mouth-under" d={open} />
                <path className="tx-mouth-open" d={open} />
              </>
            ) : (
              <>
                <path className="tx-mouth-under" d={smile} fill="none" />
                <path className="tx-mouth" d={smile} />
              </>
            )}
          </g>
        </g>
      </svg>
      <div className="tx-star-txt">
        <b>{hidden ? '••' : pct == null ? '—' : `${pct}%`}</b>
        <span>Success</span>
      </div>
    </div>
  )
}
export default function HomePage({
  onOpenTokens,
  automationRunning = false,
  onToggleAutomation,
  onOpenAnalytics,
  onOpenQuickDial,
  onScreenChange,
}) {
  const [txs, setTxs] = useState(loadTransactions)
  const [airtime, setAirtime] = useState(readAirtime)
  const [wallet, setWallet] = useState(loadWallet)
  const [now, setNow] = useState(Date.now())
  const [hide, setHide] = useState(false)
  const [filter, setFilter] = useState('All')
  const [query, setQuery] = useState('')
    const [range, setRange] = useState('All')
      const [limit, setLimit] = useState(200)
  const [view, setView] = useState({ name: 'home', id: null, from: 'home' })
  const [spin, setSpin] = useState(false)
    const [scanning, setScanning] = useState(false)
  const scanListener = useRef(null)
  const listBox = useRef(null) // the filter chips: the transaction list starts right below them
  const [fit, setFit] = useState(5) // how many recent transactions fit above the automation button
    const link = useLink()
  const [simPick, setSimPick] = useState(null)
   // Home chart: 0 = commission, 1 = money received vs airtime used
  const [chart, setChart] = useState(() => {
    try { return localStorage.getItem('ab-home-chart') === '1' ? 1 : 0 } catch (e) { return 0 }
  })
  const swipeRef = useRef(null)
  const pickChart = (i) => {
    setChart(i)
    try { localStorage.setItem('ab-home-chart', String(i)) } catch (e) { /* ignore */ }
  }
  const showChart = (i) => {
    const el = swipeRef.current
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' })
    pickChart(i)
  }
  const onSwipe = () => {
    const el = swipeRef.current
    if (!el || !el.clientWidth) return
    // change only when a chart has fully settled, so the button does not flicker
    const pos = el.scrollLeft / el.clientWidth
    const i = Math.round(pos)
    if (Math.abs(pos - i) < 0.05 && i !== chart) pickChart(i)
  }
  const [notice, setNoticeRaw] = useState('')
  const noticeTimer = useRef(null)
  // Only real problems show, and only for a few seconds. "Copied", "Retrying" and balances stay silent.
  const setNotice = (msg) => {
    clearTimeout(noticeTimer.current)
    if (msg && /could not|can only|cannot|failed|error|press and hold/i.test(msg)) {
      setNoticeRaw(msg)
      noticeTimer.current = setTimeout(() => setNoticeRaw(''), 3500)
    } else {
      setNoticeRaw('')
    }
  }
  const [open, setOpen] = useState({})
  const [when, setWhen] = useState({ date: '', time: '' })
  const [error, setError] = useState('')
  const [sel, setSel] = useState([]) // ids of the selected transactions
  const [msgTo, setMsgTo] = useState(null) // transactions a message is going to
  const [msgText, setMsgText] = useState('')
  const [msgBusy, setMsgBusy] = useState(false)
  const [recoFor, setRecoFor] = useState(null) // transaction we are recommending another plan for
  const [copied, setCopied] = useState(false)
  const pressTimer = useRef(null)
  const pressed = useRef(false)
  useEffect(() => () => clearTimeout(pressTimer.current), [])

  // Start / Stop only works after holding for 3 seconds, never on a tap
  const HOLD_MS = 3000
  const holdTimer = useRef(null)
  const fired = useRef(false)
  const [holding, setHolding] = useState(false)

  const buzz = (pattern) => {
    try { if (navigator.vibrate) navigator.vibrate(pattern) } catch (e) { /* no vibration */ }
  }
  const buzzWhenOn = useRef(false)

  const startHold = () => {
    clearTimeout(holdTimer.current)
    fired.current = false
    buzzWhenOn.current = false
    setHolding(true)
    holdTimer.current = setTimeout(() => {
      fired.current = true
      setHolding(false)
      if (automationRunning) buzz(60)          // stopping: one short buzz
      else buzzWhenOn.current = true           // starting: buzz once it is really on
      if (onToggleAutomation) onToggleAutomation()
    }, HOLD_MS)
  }

  // Double buzz after automation has turned on
  useEffect(() => {
    if (automationRunning && buzzWhenOn.current) {
      buzzWhenOn.current = false
      buzz([150, 100, 250])
    }
  }, [automationRunning])
  // Letting go early cancels, and the ring disappears
  const endHold = (showHint) => {
    clearTimeout(holdTimer.current)
    setHolding(false)
    if (showHint && !fired.current) setNotice('Press and hold the button for 3 seconds')
  }
  useEffect(() => () => clearTimeout(holdTimer.current), [])

  useEffect(() => {
    const sync = () => {
      setTxs(loadTransactions())
      setAirtime(readAirtime())
      setWallet(loadWallet())
      setNow(Date.now())
    }
    const off = subscribe(sync)
    // New commission messages, balance checks and client changes tell the screen to redraw
    window.addEventListener('ab-balances', sync)
    window.addEventListener(CLIENTS_EVENT, sync)
    const tick = setInterval(() => setNow(Date.now()), 60000)
    return () => {
      off()
      window.removeEventListener('ab-balances', sync)
      window.removeEventListener(CLIENTS_EVENT, sync)
      clearInterval(tick)
    }
  }, [])

  // ---- Numbers shown on the dashboard ----
  const todayStart = startOfDay(now)
  // An original that has a fallback is hidden: only the fallback shows.
  // If a success SMS cancelled the fallback, the original (now Completed) shows instead.
const visible = useMemo(() => {
  const hidden = new Set()
  const byId = new Map(txs.map((t) => [t.id, t]))
  txs.forEach((t) => {
    if (!t.isFallback || !t.fallbackFromId) return
    if (t.status === 'Skipped') {
      const orig = byId.get(t.fallbackFromId)
      if (orig && orig.status === 'Completed') hidden.add(t.id)
    } else {
      hidden.add(t.fallbackFromId)
    }
  })
  return txs.filter((t) => !hidden.has(t.id))
}, [txs])
   // The date buttons (All, Today, Yesterday, 7 Days, 30 Days)
  const inRange = (t) =>
    range === 'All' ? true
      : range === 'Today' ? t.createdAt >= todayStart
        : range === 'Yesterday' ? t.createdAt >= todayStart - DAY && t.createdAt < todayStart
          : range === '7d' ? t.createdAt >= todayStart - 6 * DAY
            : t.createdAt >= todayStart - 29 * DAY
  const inPeriod = useMemo(
    () => [...visible, ...loadRemovedRows().filter((t) => !(t.hasFallback && t.status === 'Failed'))].filter(inRange),
    [visible, range, todayStart]
  )
  const summary = {
    total: inPeriod.length,
    failed: inPeriod.filter((t) => t.status === 'Failed').length,
    pending: inPeriod.filter((t) => t.status === 'Pending' || t.status === 'Processing').length,
  }
  const successTxs = inPeriod.filter((t) => t.status === 'Completed' && t.verify !== 'unverified')
  const soldTotal = successTxs.reduce((s, t) => s + (Number(t.amount) || 0), 0)
  const successPct = summary.total ? Math.round((successTxs.length / summary.total) * 100) : null
  const dayStart = range === 'Yesterday' ? todayStart - DAY : todayStart
  const failedInDay = visible.filter((t) => t.status === 'Failed' && t.createdAt >= dayStart && t.createdAt < dayStart + DAY).length
  const starSad = visible.length === 0 || failedInDay > 20
  const statRows = useMemo(() => {
    const live = new Set(txs.map((t) => t.id))
    return [...txs, ...loadRemovedRows().filter((t) => !live.has(t.id))]
  }, [txs])
  const totals = useMemo(() => todayTotals(statRows, now), [statRows, todayStart])
  const counts = { Completed: totals.completed, Pending: totals.pending, Scheduled: totals.scheduled, Failed: totals.failed }
  
  // Commission comes from the Safaricom messages: "Total commission this week is Ksh..."
  const commission = commissionByDay(now)
  const values = commission.values // keep null: days before the first day of use, and days not reached yet
  const todayIndex = commission.today
  const weekTotal = commissionThisWeek(now)
  // Money received and airtime used, Sunday to Saturday (same rules as Analytics)
  const week = useMemo(() => {
    const start = new Date(todayStart)
    start.setDate(start.getDate() - start.getDay())
    const end = new Date(start)
    end.setDate(end.getDate() + 7)
    const moneyIn = Array(7).fill(0)
    const airOut = Array(7).fill(0)
    statRows.forEach((t) => {
      const at = t.completedAt || t.createdAt
      if (t.status !== 'Completed' || !at || at < start.getTime() || at >= end.getTime()) return
      const i = new Date(at).getDay()
      moneyIn[i] += Number(t.amount) || 0
      airOut[i] += Number(t.cost) || 0
    })
    const total = (a) => a.reduce((s, v) => s + v, 0)
    return { moneyIn, airOut, money: total(moneyIn), air: total(airOut) }
  }, [statRows, todayStart])
  const airtimeUsed = week.airOut[new Date(now).getDay()]
  const tokens = tokenStatus(now)
  const unlimitedActive = tokens.kind === 'unlimited'
  const tokensOut = tokens.kind === 'none'
  const mask = (text) => (hide ? '••••••' : text)
const maskPhone = (p) => (hide ? '••• ••• •••' : p)
  // A transaction belongs to a chip by status, or by date for Today
  const inFilter = (t, f) =>
    f === 'All'
      ? true
      : f === 'Today'
        ? t.createdAt >= todayStart
        : f === 'Pending'
          ? t.status === 'Pending' || t.status === 'Processing'
          : f === 'Completed'
            ? t.status === 'Completed' && t.verify !== 'unverified'
            : f === 'Awaiting commission'
              ? t.status === 'Completed' && t.verify === 'awaiting'
              : f === 'Unverified'
                ? t.status === 'Completed' && t.verify === 'unverified'
                : t.status === f
  const matches = (t) => inFilter(t, filter)

  const countFor = (f) => visible.filter((t) => inRange(t) && inFilter(t, f)).length
 const sorted = useMemo(() => [...visible].sort((a, b) => b.createdAt - a.createdAt), [visible])
const recent = useMemo(
  () => sorted.filter((t) => t.createdAt >= todayStart).filter(matches).slice(0, 100),
  [sorted, filter, todayStart]
)
  // Full list page: category + search (name, phone, M-Pesa message/ID, offer)
  const q = query.trim().toLowerCase()
 const allList = useMemo(() => sorted.filter((t) => {
  if (!matches(t) || !inRange(t)) return false
  if (!q) return true
  return [t.name, t.phone, t.mpesaId, t.rawMessage, t.offerName].some((v) =>
    String(v || '').toLowerCase().includes(q)
  )
}), [sorted, filter, range, q, todayStart])

  const tx = view.id ? txs.find((t) => t.id === view.id) : null
  const screen = tx ? view.name : view.name === 'all' ? 'all' : 'home'
const chipCounts = useMemo(() => {
  const c = {}
  ALL_FILTERS.forEach((f) => { c[f] = 0 })
  if (screen !== 'all') return c
  visible.forEach((t) => {
    if (!inRange(t)) return
    ALL_FILTERS.forEach((f) => { if (inFilter(t, f)) c[f]++ })
  })
  return c
}, [visible, range, todayStart, screen])
   // Coming back to Home: show the chart chosen last
  useEffect(() => {
    const el = swipeRef.current
    if (screen === 'home' && el) el.scrollLeft = chart * el.clientWidth
  }, [screen])
// Show 4 to 6 transactions, depending on how much room the screen has
  useEffect(() => {
    if (screen !== 'home') return undefined
    const measure = () => {
      const box = listBox.current
      if (!box) return
      const main = document.querySelector('.main')
      const top = box.getBoundingClientRect().bottom + 8 + (main ? main.scrollTop : 0) + window.scrollY
      const first = document.querySelector('.hm-s-home .tx-card')
      const pitch = (first ? first.getBoundingClientRect().height : 64) + 10
      const room = window.innerHeight - top - 180 // automation button + bottom bar
      setFit(Math.max(4, Math.min(6, Math.floor(room / pitch))))
    }
    measure()
    const t = setTimeout(measure, 300)
    window.addEventListener('resize', measure)
    return () => { clearTimeout(t); window.removeEventListener('resize', measure) }
  }, [screen, txs.length === 0, filter])

  // Tell the app which screen is open (so the top bar hides), and start each screen at the top
  useEffect(() => {
    if (onScreenChange) onScreenChange(screen)
    try {
      window.scrollTo(0, 0)
      const m = document.querySelector('.main')
      if (m) m.scrollTo(0, 0)
    } catch (e) { /* nothing to scroll */ }
  }, [screen])
  useEffect(() => () => { if (onScreenChange) onScreenChange('home') }, [])

  // ---- Actions ----
  // The refresh icon asks which SIM to check
  async function openSimPicker() {
    setNotice('')
    if (!isNative()) {
      setNotice('Airtime can only be checked inside the Android app')
      return
    }
    let found = null
    try {
      found = await getSims()
    } catch (e) {
      console.error('AB getSims', e)
    }
    setSimPick(
      [0, 1].map((slot) => {
        const s = found ? found.find((x) => x.slot === slot) : null
        return { slot, carrier: s ? s.carrier : '', present: found ? Boolean(s) : true }
      })
    )
  }

  async function checkAirtime(slot) {
    setSimPick(null)
    setSpin(true)
    setNotice(`Checking airtime on SIM ${slot + 1}...`)
    try {
      const value = await refreshAirtime(slot)
      setAirtime(readAirtime())
      setNotice(`Airtime balance on SIM ${slot + 1}: KES ${money(value)}`)
    } catch (e) {
      setNotice(`Could not check airtime: ${e && e.message ? e.message : e}`)
    } finally {
      setSpin(false)
    }
  }
  // Reads the QR code shown in the Connect portal and links this phone to it
  const PAIR_QR = /^autobingwa(?:-connect)?:\/\/pair\?code=([A-Za-z0-9_-]{6,64})$/

  // The one place that talks to the Connect server. Returns { ok, message }.
  async function linkWithConnect(code) {
    try {
      await pairWithConnect(code)
      return { ok: true }
    } catch (e) {
      return { ok: false, message: e && e.message ? e.message : 'Pairing failed' }
    }
  }

  async function stopScan() {
    try {
      if (scanListener.current) {
        await scanListener.current.remove()
        scanListener.current = null
      }
    } catch (e) { /* ignore */ }
    try { await BarcodeScanner.stopScan() } catch (e) { /* not running */ }
    document.documentElement.classList.remove('ab-scanning')
    document.body.classList.remove('ab-scanning')
    setScanning(false)
  }

  async function scanQr() {
    setNotice('')
    if (!isNative()) return setNotice('Scanning can only be done inside the Android app')
    try {
      const { supported } = await BarcodeScanner.isSupported()
      if (!supported) return setNotice('Could not scan: this phone does not support the scanner')
      const perm = await BarcodeScanner.requestPermissions()
      if (perm.camera !== 'granted' && perm.camera !== 'limited') {
        return setNotice('Could not scan: allow the camera for AutoBingwa first')
      }

      let handled = false
      setScanning(true)
      document.documentElement.classList.add('ab-scanning')
      document.body.classList.add('ab-scanning')
      scanListener.current = await BarcodeScanner.addListener('barcodesScanned', async (ev) => {
        if (handled) return
        const first = ev && ev.barcodes && ev.barcodes[0]
        const m = PAIR_QR.exec(String((first && first.rawValue) || '').trim())
        if (!m) return // not a Connect code: keep scanning
        handled = true
        await stopScan()
        if (!(await confirmDialog('Link this phone to your Connect account?', { title: 'Link with Connect', confirmLabel: 'Link' }))) return
        const r = await linkWithConnect(m[1])
        if (r.ok) {
          // setNotice hides good news, so this one goes straight to the banner
          clearTimeout(noticeTimer.current)
          setNoticeRaw('Connected. This phone is now linked with Connect.')
          noticeTimer.current = setTimeout(() => setNoticeRaw(''), 4000)
        } else {
          setNotice(`Could not link: ${r.message}`)
        }
      })
      await BarcodeScanner.startScan({ formats: [BarcodeFormat.QrCode] })
    } catch (e) {
      await stopScan()
      const msg = String((e && e.message) || e)
      if (/cancel/i.test(msg)) return
      console.error('AB qr scan', e)
      setNotice(`Could not scan: ${msg}`)
    }
  }
  function openDetail(id, from = 'home') {
    setOpen({})
    setNotice('')
    setView({ name: 'detail', id, from })
  }

  function goBack() {
    if (view.name === 'all') setFilter('All')
    setView({ name: view.from === 'all' ? 'all' : 'home', id: null, from: 'home' })
  }

  function openAll() {
    setRange('All')
    setNotice('')
    setQuery('')
    setView({ name: 'all', id: null, from: 'home' })
  }

  // Overview cards: open the full list already filtered (Pending, Scheduled, Failed)
  function openList(f) {
    setFilter(f)
    openAll()
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('Copied')
    } catch (e) {
      setNotice('Could not copy. Select the text and copy it by hand.')
    }
  }

  function retry(t) {
    setNotice('Retrying. Please wait...')
    engine.retry(t.id)
  }

  function openReschedule(t) {
    const soon = Date.now() + 5 * 60000
    setWhen({ date: toDateValue(soon), time: toTimeValue(soon) })
    setError('')
    setView({ ...view, name: 'reschedule', id: t.id })
  }

  function confirmReschedule() {
    const at = new Date(`${when.date}T${when.time}`)
    if (!when.date || !when.time || Number.isNaN(at.getTime())) return setError('Choose a date and time')
    if (at.getTime() <= Date.now()) return setError('Choose a time in the future')
    updateTransaction(view.id, { status: 'Scheduled', scheduledFor: at.getTime() })
    setNotice(`Rescheduled for ${fmtDate(at.getTime())} at ${fmtTime(at.getTime())}`)
    setView({ ...view, name: 'detail' })
  }
  // Marks it successful by hand and clears the Awaiting commission / Unverified chip
  async function markCompleted(t) {
    if (!(await confirmDialog('Do this only if the customer already got their plan.', { title: 'Mark as completed?', confirmLabel: 'Complete' }))) return
    completeTx(t)
    updateTransaction(t.id, { verify: null })
    setNotice('')
  }
    const release = (t) => {
    try { if (isNative() && t.engine === 'native') AutoBingwa.nativeRelease({ id: t.id }).catch(() => {}) } catch (e) { /* ignore */ }
  }
    const releaseGone = (before) => {
    const left = new Set(loadTransactions().map((t) => t.id))
    before.filter((t) => !left.has(t.id)).forEach(release)
  }
  async function remove(t) {
    if (!(await confirmDialog('This transaction will be removed for good.', { title: 'Delete transaction?', confirmLabel: 'Delete', danger: true }))) return
    const before = loadTransactions()
    deleteTransaction(t.id)
    releaseGone(before)
    setNotice('Transaction deleted')
    goBack()
  }
    // The Autobingwa Connect page's button sends the person here to scan
  const scanRef = useRef(null)
  scanRef.current = scanQr
  useEffect(() => {
    try {
      if (sessionStorage.getItem('ab-scan-pair')) {
        sessionStorage.removeItem('ab-scan-pair')
        setTimeout(() => { if (scanRef.current) scanRef.current() }, 300)
      }
    } catch (e) { /* ignore */ }
  }, [])
  // ---- Selecting several transactions ----
const selTxs = useMemo(() => {
  const m = new Map(txs.map((t) => [t.id, t]))
  return sel.map((id) => m.get(id)).filter(Boolean)
}, [sel, txs])
const selSet = useMemo(() => new Set(sel), [sel])
  const shown = screen === 'all' ? allList : recent
  const clearSel = () => setSel([])
  const toggleSel = (id) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  useEffect(() => { setSel([]) }, [screen])
    useEffect(() => { setLimit(200) }, [screen, filter, range, query])
  // Phone back button: close the top layer first (pop-ups, selection), then step back one screen
  useBackHandler(() => {
        if (scanning) { stopScan(); return }
    if (msgTo) { if (!msgBusy) setMsgTo(null); return }
    if (recoFor) { setRecoFor(null); return }
    if (simPick) { setSimPick(null); return }
    if (sel.length) { clearSel(); return }
    if (screen === 'reschedule') { setView({ ...view, name: 'detail' }); return }
    if (screen === 'detail' || screen === 'all') { goBack(); return }
    return false // on the Home screen itself, let App decide
  }, Boolean(scanning || msgTo || recoFor || simPick || sel.length || screen !== 'home'))
  // A long press (half a second) selects a row. After that, a tap adds or removes rows.
  const rowDown = (id) => {
    pressed.current = false
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => {
      pressed.current = true
      try { if (navigator.vibrate) navigator.vibrate(40) } catch (e) { /* no vibration */ }
      setSel((s) => (s.includes(id) ? s : [...s, id]))
    }, 500)
  }
  const rowUp = () => clearTimeout(pressTimer.current)
  const rowTap = (t, from) => {
    if (pressed.current) { pressed.current = false; return }
    if (sel.length) toggleSel(t.id)
    else openDetail(t.id, from)
  }

  // Only marks the transaction as successful. It does not dial USSD or send the success SMS.
  function completeTx(t) {
    try { if (isNative() && t.engine === 'native') AutoBingwa.nativeRelease({ id: t.id }).catch(() => {}) } catch (e) { /* ignore */ }
    updateTransaction(t.id, { status: 'Completed', engine: 'js', scheduledFor: null, completedAt: Date.now() })
  }

  function bulkRetry() {
    const go = selTxs.filter((t) => (t.status !== 'Completed' || t.verify === 'unverified') && t.status !== 'Processing')
    go.forEach((t) => engine.retry(t.id))
    if (go.length < selTxs.length) setNotice(`${selTxs.length - go.length} could not be retried because they are completed or still running`)
    clearSel()
  }

  async function bulkComplete() {
    const go = selTxs.filter((t) => t.status !== 'Completed')
    if (!go.length) return clearSel()
    if (!(await confirmDialog(`Mark ${go.length} as completed? Do this only if the customers already got their plans.`, { title: 'Mark as completed?', confirmLabel: 'Complete' }))) return
    go.forEach(completeTx)
    clearSel()
  }

  async function bulkDelete() {
    const n = selTxs.length
    if (!(await confirmDialog(`${n} transaction${n === 1 ? '' : 's'} will be removed for good.`, { title: `Delete ${n}?`, confirmLabel: 'Delete', danger: true }))) return
    const before = loadTransactions()
    deleteTransactions(selTxs.map((t) => t.id))
    releaseGone(before)
    clearSel()
  }

  // Marks each number as blacklisted in the clients list, which isBlacklisted() in engine/config.js reads.
  // A client that already exists (same last 9 digits) is flagged. A new one gets the same fields
  // that recordClientPurchase creates. saveClients also fires the ab-clients event.
  function addToBlacklist(phones) {
    try {
      const list = loadClients()
      phones.forEach((p) => {
        const key = last9(p)
        if (key.length < 9) return
        const c = list.find((x) => last9(x.phone) === key)
        if (c) {
          c.blacklisted = true
        } else {
          const t = txs.find((x) => last9(x.phone) === key)
          const at = (t && t.createdAt) || Date.now()
          list.push({
            id: Date.now() + Math.random(),
            name: t && t.name ? titleCase(t.name) : p,
            phone: p,
            createdAt: at,
            lastActive: at,
            totalSpent: 0,
            purchases: 0,
            blacklisted: true,
            days: [],
          })
        }
      })
      saveClients(list)
      return true
    } catch (e) {
      console.error('AB blacklist', e)
      return false
    }
  }

  async function blacklist(list) {
    const phones = [...new Set(list.map((t) => t.phone).filter(Boolean))]
    if (!phones.length) return setNotice('Cannot blacklist: no phone number saved')
    const who = phones.length === 1 ? phones[0] : `${phones.length} numbers`
    if (!(await confirmDialog(`${who} will be blacklisted, so their payments will not be processed.`, { title: 'Blacklist?', confirmLabel: 'Blacklist', danger: true }))) return
    if (!addToBlacklist(phones)) return setNotice('Could not blacklist: the list could not be saved')
    clearSel()
  }

  function openMessage(list) {
    const to = list.filter((t) => t.phone)
    if (!to.length) return setNotice('Cannot message: no phone number saved')
    setMsgText('')
    setMsgTo(to)
  }

  async function sendMessages() {
    const text = msgText.trim()
    if (!text || !msgTo) return
    if (!isNative()) {
      setMsgTo(null)
      return setNotice('Messages can only be sent inside the Android app')
    }
    setMsgBusy(true)
    const slot = loadConfig().replySim === 'SIM 1' ? 0 : 1 // same reply SIM as the automatic messages
    let failed = 0
    for (const t of msgTo) {
      const body = text.replace(/\{name\}/gi, firstName(t.name))
      try {
        await sendSms({ to: t.phone, text: body, slot })
        const cur = loadTransactions().find((x) => x.id === t.id)
        if (cur) updateTransaction(t.id, { responses: [...(cur.responses || []), { input: 'SMS sent', text: body }] })
      } catch (e) {
        failed += 1
        console.error('AB manual sms', e)
      }
    }
    const total = msgTo.length
    setMsgBusy(false)
    setMsgTo(null)
    if (failed) setNotice(`Could not send ${failed} of ${total} messages`)
    else clearSel()
  }

  // Sends a different plan to the same customer (runs like a Quick Dial)
  const recoOffers = recoFor
    ? readOffers().filter((o) => o.enabled !== false && String(o.id) !== String(recoFor.offerId))
    : []
  async function pickReco(o) {
    const t = recoFor
    setRecoFor(null)
    if (!(await confirmDialog(`Send ${o.name} (KES ${o.price}) to ${t.phone}?`, { title: 'Recommend this plan?', confirmLabel: 'Send' }))) return
    engine.quickDial({ offerId: o.id, phone: t.phone }).then((r) => {
      if (r && !r.ok && r.status === 'Failed') setNotice(`Could not send the alternative plan: ${r.text}`)
    })
    goBack()
  }

  async function copySummary(t) {
    const text = [
      `Name: ${t.name || '-'}`, `Phone: ${t.phone || '-'}`, `Plan: ${t.offerName}`, `Amount: KES ${t.amount}`,
      `Status: ${t.status}`, `M-Pesa ID: ${t.mpesaId || '-'}`, `Date: ${fmtDate(t.createdAt)} ${fmtTime(t.createdAt)}`,
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (e) {
      setNotice('Could not copy. Select the text and copy it by hand.')
    }
  }
  const toggle = (key) => setOpen((o) => ({ ...o, [key]: !o[key] }))

  const responseText = (t) =>
    t.responses && t.responses.length
      ? t.responses.map((r, i) => `--- Screen ${i + 1} (input: ${r.input}) ---\n${r.text}`).join('\n\n')
      : 'No response recorded yet.'

  // One transaction row, used on Home and on the full list. Long press selects it.

  // Card used on the Transactions page
    const txCard = (t, from = 'all') => {
    const on = selSet.has(t.id)
    const st = stateOf(t)
    return (
      <button
        key={t.id}
        data-status={st}
        className={`tx-card ${on ? 'sel' : ''}`}
        onClick={() => rowTap(t, from)}
        onPointerDown={() => rowDown(t.id)}
        onPointerUp={rowUp}
        onPointerLeave={rowUp}
        onPointerCancel={rowUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="tx-av">{on ? <Ic name="check" size={20} /> : initials(t.name || t.phone)}</span>
        <span className="tx-main">
          <span className="tx-name">
            <span className="tx-nm">{t.name || maskPhone(t.phone)}</span>
            {t.verified !== false && <VerifiedBadge />}
          </span>
          <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span className="tx-sub">{maskPhone(t.phone)}</span>
              <span className="tx-offer">{t.offerName}</span>
            </span>
                      {t.cloudJobId && (
              <span style={{ flexShrink: 0, padding: '2px 8px', borderRadius: 999, border: '1px solid #2563eb', color: '#2563eb', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>
                AB Connect
              </span>
            )}
          </span>
          {from !== 'home' && (
  <span className="tx-meta">{t.mpesaId ? `${t.mpesaId} · ` : ''}{fmtDate(t.createdAt)} {fmtTime(t.createdAt)}</span>
)}
          {tagOf(t) && <span className="tx-tag">{tagOf(t)}</span>}
        </span>
        <span className="tx-end">
          <b className="tx-amt">KES {t.amount}</b>
          <span className="tx-pill">{st === 'Completed' ? 'Success' : st === 'Awaiting commission' ? 'Awaiting Commission' : st}</span>
          <span className="tx-ago">{ago(t.createdAt, now)}</span>
        </span>
      </button>
    )
  }
  // Compact info card with a copy icon (tap the text to expand)
  const info = (title, text, copyText, key, lines) => (
    <div className="hm-ic">
      <div className="hm-ic-head">
        <span>{title}</span>
        <button className="hm-ic-copy" onClick={() => copy(copyText)} aria-label={`Copy ${title}`}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15V6a2 2 0 0 1 2-2h9" />
          </svg>
        </button>
      </div>
      <div
        className={`hm-ic-text ${open[key] ? 'open' : ''}`}
        style={open[key] ? undefined : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: lines }}
        onClick={() => toggle(key)}
        role="button"
        tabIndex={0}
      >
        {text}
      </div>
    </div>
  )

  const chipsFor = (list, withCount) => (
    <div className="hm-chips" role="tablist" ref={listBox}>
      {list.map((f) => (
        <button
          key={f}
          role="tab"
          aria-selected={filter === f}
          className={`hm-chip ${filter === f ? 'on' : ''}`}
          onClick={() => setFilter(f)}
        >
          {withCount ? `${f} (${countFor(f)})` : f}
        </button>
      ))}
    </div>
  )

  return (
    <div className={`hm-page hm-s-${screen}`}>
      <style>{CSS}</style>
      <style>{HOME_EXTRA}</style>
      <UssdSetup />
   

      {notice && <p className="hm-note" role="status">{notice}</p>}
            {scanning && createPortal(
        <div className="ab-scan" role="dialog" aria-label="Scan QR code">
          <div className="ab-scan-bar">
            <span>Scan QR Code</span>
            <button onClick={stopScan}>Cancel</button>
          </div>
          <div className="ab-scan-hint">Scanning... Point at the Connect QR code</div>
          <div className="ab-scan-mid">
            <div className="ab-scan-frame"><i className="tl" /><i className="tr" /><i className="bl" /><i className="br" /></div>
          </div>
          <div className="ab-scan-foot">Align the QR code inside the square</div>
        </div>,
        document.body
      )}
      {selTxs.length > 0 && (screen === 'home' || screen === 'all') && (
        <div className="hm-selbar" role="toolbar" aria-label="Actions for the selected transactions">
          <div className="hm-selbar-top">
            <button className="hm-selx" onClick={clearSel} aria-label="Cancel selection"><Ic name="close" /></button>
            <b>{selTxs.length} selected</b>
            <button className="hm-selx" onClick={() => setSel(shown.map((t) => t.id))} aria-label="Select all"><Ic name="all" /></button>
          </div>
          <div className="hm-selacts">
            <button className="hm-selact" onClick={bulkRetry}><Ic name="retry" /><span>Retry</span></button>
            <button className="hm-selact" onClick={() => openMessage(selTxs)}><Ic name="message" /><span>Message</span></button>
            <button className="hm-selact" onClick={() => blacklist(selTxs)}><Ic name="ban" /><span>Blacklist</span></button>
            <button className="hm-selact" onClick={bulkComplete}><Ic name="check" /><span>Complete</span></button>
            <button className="hm-selact del" onClick={bulkDelete}><Ic name="trash" /><span>Delete</span></button>
          </div>
        </div>
      )}

      {msgTo && (
        <div className="hm-modal-back" onClick={() => !msgBusy && setMsgTo(null)}>
          <div className="hm-modal" role="dialog" aria-label="Send message" onClick={(e) => e.stopPropagation()}>
            <h3>Send message</h3>
            <p>
              {msgTo.length === 1 ? `To ${msgTo[0].name || msgTo[0].phone} (${msgTo[0].phone}).` : `To ${msgTo.length} customers.`}
              {' '}Type {'{name}'} to put in the customer's first name.
            </p>
            <textarea className="hm-ta" rows={4} value={msgText} onChange={(e) => setMsgText(e.target.value)} placeholder="Type your message" />
            <div className="hm-qk">
              {QUICK.map((q) => <button key={q} type="button" onClick={() => setMsgText(q)}>{q}</button>)}
            </div>
            <button className="hm-simbtn hm-center" disabled={msgBusy || !msgText.trim()} onClick={sendMessages}>
              {msgBusy ? 'Sending…' : 'Send'}
            </button>
            <button className="hm-cancel" disabled={msgBusy} onClick={() => setMsgTo(null)}>Cancel</button>
          </div>
        </div>
      )}

      {recoFor && (
        <div className="hm-modal-back" onClick={() => setRecoFor(null)}>
          <div className="hm-modal" role="dialog" aria-label="Recommend another plan" onClick={(e) => e.stopPropagation()}>
            <h3>Recommend another plan</h3>
            <p>Pick the plan to send to {recoFor.phone} instead of {recoFor.offerName}.</p>
            <div className="hm-scroll">
              {recoOffers.length === 0 ? (
                <p>No other enabled offers. Add some in Offers.</p>
              ) : (
                recoOffers.map((o) => (
                  <button key={o.id} className="hm-simbtn" onClick={() => pickReco(o)}>
                    {o.name}
                    <small>KES {o.price}{o.category ? ` · ${o.category}` : ''}</small>
                  </button>
                ))
              )}
            </div>
            <button className="hm-cancel" onClick={() => setRecoFor(null)}>Cancel</button>
          </div>
        </div>
      )}
      {simPick && (
        <div className="hm-modal-back" onClick={() => setSimPick(null)}>
          <div className="hm-modal" role="dialog" aria-label="Choose a SIM" onClick={(e) => e.stopPropagation()}>
            <h3>Check airtime on which SIM?</h3>
            <p>The app dials *144# on the SIM you choose and shows the real balance.</p>
            {simPick.map((s) => (
              <button key={s.slot} className="hm-simbtn" disabled={!s.present} onClick={() => checkAirtime(s.slot)}>
                SIM {s.slot + 1}
                <small>{s.present ? s.carrier || 'Ready' : 'No SIM found'}</small>
              </button>
            ))}
            <button className="hm-cancel" onClick={() => setSimPick(null)}>Cancel</button>
          </div>
        </div>
      )}

      {screen === 'home' && (
        <>
          <section>
            <div className="hm-sec-head hm-sec-head-acts">
              <span className="hm-sec-acts">
                <button className="hm-icon hm-qrbtn" onClick={scanQr} aria-label="Scan QR code to link with Connect" title="Scan QR code">
                  <Ic name="qr" size={22} />
                </button>
                <button
                  className="hm-icon"
                  onClick={() => setHide(!hide)}
                  aria-pressed={hide}
                  aria-label={hide ? 'Show values' : 'Hide values'}
                  title={hide ? 'Show values' : 'Hide values'}
                >
                  <Icon name={hide ? 'eyeOff' : 'eye'} />
                </button>
              </span>
            </div>

            <div className="hm-bals">
              <div className="hm-bal air">
                <button
                  className={`hm-icon ${spin ? 'hm-spin' : ''}`}
                  onClick={openSimPicker}
                  disabled={spin}
                  aria-label="Refresh airtime balance"
                  title="Refresh balance"
                >
                  <Icon name="refresh" />
                </button>
                <span className="hm-bal-val">{hide ? '••••••' : <><small className="hm-cur">KES</small>{money(airtime)}</>}</span>
                <span className="hm-bal-label">Airtime balance</span>
              </div>

              <button className="hm-bal used" onClick={onOpenAnalytics} aria-label="Open analytics">
                <span className="hm-bal-val">{hide ? '••••••' : <><small className="hm-cur">KES</small>{money(airtimeUsed)}</>}</span>
                <span className="hm-bal-label">Airtime used</span>
              </button>
{tokensOut ? (
  <button className="hm-bal tok expired" onClick={onOpenTokens} aria-label="Subscription expired. Open tokens">
    <span className="hm-exp-title">Expired</span>
    <span className="hm-exp-sub">Subscription</span>
  </button>
) : (
  <button className="hm-bal tok" onClick={onOpenTokens} aria-label="Open tokens">
    {unlimitedActive ? (
      <>
        <span className="hm-bal-val">{mask(unlimitedLeft(wallet.unlimitedUntil, now))}</span>
        <span className="hm-bal-label">∞ Unlimited</span>
      </>
    ) : (
      <>
        <span className="hm-bal-val">{mask(`${Number(wallet.units).toLocaleString('en-KE')} units`)}</span>
        <span className="hm-bal-label">Tokens</span>
        <span className="hm-bal-sub" style={{ whiteSpace: 'normal', overflow: 'visible', textOverflow: 'clip' }}>
          Tap to top up
        </span>
      </>
    )}
  </button>
)}

            </div>
          </section>

          <section>
            <div className="hm-sec-head"><h2>Overview</h2></div>
            <div className="hm-stats">
              <div className="hm-stat"><span className="hm-stat-n hm-ok">{mask(counts.Completed)}</span><span className="hm-stat-l">Successful</span></div>
              <button className="hm-stat" onClick={() => openList('Pending')}><span className="hm-stat-n hm-warn">{mask(counts.Pending)}</span><span className="hm-stat-l">Pending</span></button>
              <button className="hm-stat" onClick={() => openList('Scheduled')}><span className="hm-stat-n hm-info-c">{mask(counts.Scheduled)}</span><span className="hm-stat-l">Scheduled</span></button>
              <button className="hm-stat" onClick={() => openList('Failed')}><span className="hm-stat-n hm-bad">{mask(counts.Failed)}</span><span className="hm-stat-l">Failed</span></button>
            </div>
          </section>

          <section>
            <div className="hm-sec-head hm-chead">
              <div className="hm-chead-l">
                <h2>{chart === 0 ? 'Daily commissions' : 'Money vs Airtime'}</h2>
                <button
                  type="button"
                  className="hm-cswitch"
                  onClick={() => showChart(chart === 0 ? 1 : 0)}
                  aria-label={chart === 0 ? 'Show the airtime chart' : 'Show the commission chart'}
                >
                  {chart === 0 ? 'Commission' : 'Airtime'} <span aria-hidden="true">⇄</span>
                </button>
              </div>
              <span className="hm-total">
                This week: <b>{mask(`KES ${money(chart === 0 ? weekTotal : week.air)}`)}</b>
              </span>
            </div>
            <div className="hm-card hm-chart">
              <div className="hm-swipe" ref={swipeRef} onScroll={onSwipe}>
                <div className="hm-slide">
                  <CommissionChart values={values} todayIndex={todayIndex} total={weekTotal} hidden={hide} />
                </div>
                <div className="hm-slide">
                  <div className="hm-mva">
                    <div className="hm-mva-legend">
<span><i className="in" />Money received <b>{mask(`KES ${money(week.moneyIn[new Date(now).getDay()])}`)}</b></span>
<span><i className="out" />Airtime used <b>{mask(`KES ${money(airtimeUsed)}`)}</b></span>
                    </div>
                    <div className="hm-mva-chart">
<GlowChart
  uid="home-mva"
  showValues
  hidden={hide}
  height={141}
                        labels={WEEKDAYS}
                        upto={new Date(now).getDay()}
                        highlight={new Date(now).getDay()}
                        series={[
                          { values: week.moneyIn, color: 'var(--primary)', fill: true },
                          { values: week.airOut, color: 'var(--warning)' },
                        ]}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section>
            <button className="hm-linkhead" onClick={openAll} aria-label="Open all transactions">
              <h2>Recent transactions</h2>
              <span className="hm-arrow" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M3 9h9V4l10 8-10 8v-5H3z" /></svg>
              </span>
            </button>
            {chipsFor(FILTERS)}

            {recent.length === 0 ? (
              <div className="hm-card hm-empty">
                {txs.length === 0 ? (
                  <p>No transactions yet. They appear here automatically after each purchase.</p>
                ) : filter === 'All' ? (
                  <p>No transactions today yet. Tap the arrow to see older ones.</p>
                ) : (
                  <p>No {filter.toLowerCase()} transactions today.</p>
                )}
              </div>
            ) : (
              <div className="tx-list">{recent.map((t) => txCard(t, 'home'))}</div>
            )}
          </section>
 {onOpenQuickDial && (
  <button className="hm-callfab" onClick={onOpenQuickDial} aria-label="Open Quick Dial" title="Quick Dial">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02z" />
    </svg>
  </button>
)}
{onToggleAutomation && (
  <button
    className={`hm-fab ${automationRunning ? 'stop' : 'start'} ${holding ? 'holding' : ''}`}
    onPointerDown={startHold}
    onPointerUp={() => endHold(true)}
    onPointerLeave={() => endHold(false)}
    onPointerCancel={() => endHold(false)}
    onContextMenu={(e) => e.preventDefault()}
    aria-label={automationRunning ? 'Hold to stop automation' : 'Hold to start automation'}
    style={{ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'none' }}
  >
    {holding && (
      <svg className="hm-fab-ring" viewBox="0 0 100 100" aria-hidden="true">
        <circle className="track" cx="50" cy="50" r="46" />
        <circle className="bar" cx="50" cy="50" r="46" pathLength="100" style={{ animationDuration: `${HOLD_MS}ms` }} />
      </svg>
    )}
    {automationRunning && link.paired && link.live && <i className="hm-fab-dot" />}
    <svg viewBox="0 0 24 24" aria-hidden="true">
      {automationRunning ? <rect x="6" y="6" width="12" height="12" rx="2" /> : <path d="M8 5v14l11-7z" />}
    </svg>
    <span>{automationRunning ? 'Stop' : 'Start'}</span>
  </button>
)}
        </>
      )}

       {screen === 'all' && (
        <>
          <div className="tx-head">
            <button className="tx-back" onClick={goBack} aria-label="Back to home">
              <Icon name="back" />
            </button>
            <div>
              <h2>Transactions</h2>
              <small>{allList.length} matching</small>
            </div>
          </div>

          <div className="tx-range" role="tablist">
            {RANGES.map(([k, label]) => (
              <button key={k} role="tab" aria-selected={range === k}
                className={`tx-rchip ${range === k ? 'on' : ''}`} onClick={() => setRange(k)}>
                {label}
              </button>
            ))}
          </div>

               <div className="tx-sum">
            <div className="tx-sum-l">
              <span className="tx-sum-label">
                {range === 'All' ? 'All time' : RANGES.find(([k]) => k === range)[1]} transactions
              </span>
              <div className="tx-sum-amt"><small>Ksh</small><b>{mask(Math.round(soldTotal).toLocaleString('en-KE'))}</b></div>
              <div className="tx-sum-counts">
                <button className="tx-count all" onClick={() => setFilter('All')}><i />All <b>{mask(summary.total)}</b></button>
                <button className="tx-count failed" onClick={() => setFilter('Failed')}><i />Failed <b>{mask(summary.failed)}</b></button>
                <button className="tx-count pending" onClick={() => setFilter('Pending')}><i />Pending <b>{mask(summary.pending)}</b></button>
              </div>
            </div>
            <SuccessRing pct={successPct} hidden={hide} sad={starSad} />
          </div>

          <div className="tx-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <input
              type="search"
              placeholder="Search M-Pesa ID, phone or name"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search transactions"
            />
          </div>

          <TxScroll>
            {ALL_FILTERS.map((f) => (
              <button key={f} role="tab" aria-selected={filter === f} data-status={f}
                className={`tx-fchip ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>
                <i className="tx-dot" />
                <span>{FILTER_LABEL[f] || f}</span>
                <em>{chipCounts[f]}</em>
              </button>
            ))}
          </TxScroll>

          {allList.length === 0 ? (
            <div className="tx-empty">
              <span style={{ fontSize: 40 }}>🧾</span>
              <b>{txs.length === 0 ? 'No transactions yet' : 'No transactions match'}</b>
              <span>{txs.length === 0 ? 'Your transaction history will appear here' : 'Try another filter or search'}</span>
            </div>
          ) : (
            <div className="tx-list">
              {allList.slice(0, limit).map((t) => txCard(t))}
              {allList.length > limit && (
                <button className="tx-more" onClick={() => setLimit(limit + 200)}>
                  Show more ({allList.length - limit} left)
                </button>
              )}
            </div>
          )}
        </>
      )}
      {screen === 'detail' && tx && (
        <>
          <div className="hm-head">
            <button className="hm-icon" onClick={goBack} aria-label="Back">
              <Icon name="back" />
            </button>
            <h2>Transaction</h2>
          </div>

          <div className="hm-statusrow">
            <span data-status={stateOf(tx)} className={`hm-status ${TONE[stateOf(tx)]}`}>{stateOf(tx)}</span>
            <span className="hm-datetime">
              <span><Icon name="calendar" />{fmtDate(execAt(tx))}</span>
              <span><Icon name="clock" />{fmtTime(execAt(tx))}</span>
            </span>
          </div>

          <div className="hm-money">
            <span className="hm-amount">KES {tx.amount}</span>
            <span className="hm-offer">{tx.offerName}</span>
          </div>

          <p className="hm-fbnote">Airtime cost saved: <b>KES {Number(tx.cost) || 0}</b></p>

          {tagOf(tx) && (
            <p className="hm-fbnote">
              <b>{tagOf(tx)}</b>{' '}
              {tx.fallbackNote ||
                (tx.renewal
                  ? `Auto renewal, day ${tx.renewal.day} of ${tx.renewal.of}`
                  : tx.blacklisted
                    ? 'This customer is blacklisted, so the payment was not processed.'
                    : tagOf(tx) === '(SITELINK)'
                      ? 'Bought online from your Sitelink store'
                      : 'Started from Quick Dial')}
            </p>
          )}

          {tx.isFallback && tx.fallbackFromId && txs.some((x) => x.id === tx.fallbackFromId) && (
            <button className="hm-btn ghost" onClick={() => openDetail(tx.fallbackFromId, view.from)}>
              View the original attempt
            </button>
          )}
          {info('M-Pesa message', tx.rawMessage || 'No message saved.', tx.rawMessage || '', 'raw', 4)}
          <div className="hm-ic-grid">
            {info('Phone number', tx.phone || 'No phone number saved.', tx.phone || '', 'phone', 1)}
            {info('USSD', tx.ussd || 'No USSD saved.', tx.ussd || '', 'ussd', 3)}
          </div>
          {info('USSD response', responseText(tx), responseText(tx), 'resp', 3)}
          <div className="hm-bottom">
          {tx.verify && tx.status === 'Completed' && (
            <div className={`hm-vf hm-vf-${tx.verify}`} role="status">
              {tx.verify === 'verified' && <><BlueTick size={20} /><span>Verified</span></>}
              {tx.verify === 'awaiting' && <><Icon name="clock" /><span>Awaiting commission</span></>}
              {tx.verify === 'unverified' && <><Ic name="xcircle" size={20} /><span>Unverified</span></>}
            </div>
          )}
          <div className="hm-actions">
            <button className="hm-act" onClick={() => retry(tx)} disabled={tx.status === 'Processing'}>
              <Icon name="retry" /> Retry
            </button>
                        {(tx.status !== 'Completed' || tx.verify === 'awaiting' || tx.verify === 'unverified') && (
              <button className="hm-act" onClick={() => markCompleted(tx)} disabled={tx.status === 'Processing'}>
                <Ic name="check" /> Mark Completed
              </button>
            )}
            <button className="hm-act" onClick={() => openReschedule(tx)} disabled={tx.status === 'Processing'}>
              <Icon name="clock" /> Reschedule
            </button>
            <button className="hm-act del" onClick={() => remove(tx)}>
              <Icon name="trash" /> Delete
            </button>
          </div>
          <div className="hm-actions hm-actions2">
            <button className="hm-act" onClick={() => openMessage([tx])} disabled={!tx.phone}>
              <Ic name="message" /> Message
            </button>
            <button className="hm-act" onClick={() => blacklist([tx])} disabled={!tx.phone || tx.blacklisted || isBlacklisted(tx.phone)}>
              <Ic name="ban" /> Blacklist
            </button>
            <button className="hm-act" onClick={() => copySummary(tx)}>
              <Ic name="copy" /> {copied ? 'Copied' : 'Copy'}
            </button>
              <button className="hm-act" onClick={() => setRecoFor(tx)} disabled={!tx.phone}>
              <Ic name="swap" /> Recommend plan
            </button>
          </div>
          </div>
        </>
      )}

      {screen === 'reschedule' && tx && (
        <>
          <div className="hm-head">
            <button
              className="hm-icon"
              onClick={() => setView({ ...view, name: 'detail' })}
              aria-label="Back to transaction"
            >
              <Icon name="back" />
            </button>
            <h2>Reschedule</h2>
          </div>

          <div className="hm-money">
            <span className="hm-amount">KES {tx.amount}</span>
            <span className="hm-offer">{tx.offerName}</span>
          </div>

          <div>
            <label className="hm-lab" htmlFor="hm-date">New date</label>
            <input
              id="hm-date"
              className="hm-field"
              type="date"
              min={toDateValue(Date.now())}
              value={when.date}
              onChange={(e) => setWhen({ ...when, date: e.target.value })}
            />
          </div>
          <div>
            <label className="hm-lab" htmlFor="hm-time">New time</label>
            <input
              id="hm-time"
              className="hm-field"
              type="time"
              value={when.time}
              onChange={(e) => setWhen({ ...when, time: e.target.value })}
            />
          </div>

          {error && <p className="hm-err" role="alert">{error}</p>}

          <button className="hm-btn" onClick={confirmReschedule}>Schedule</button>
          <button className="hm-btn ghost" onClick={() => setView({ ...view, name: 'detail' })}>
            Cancel
          </button>
        </>
      )}
    </div>
  )
}