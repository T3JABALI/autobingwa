import TokenGate from './features/tokens/TokenGate.jsx'
import { tokensActive } from './engine/tokens.js'
import SmartPlans from './features/smartplans/SmartPlans.jsx'
import Signature from './Signature.jsx'
import Offers from './Offers.jsx'
import { useCallback, useEffect, useMemo, useState } from 'react'
import './App.css'
import './sidebar.css'
import QuickDialPage from './features/quickdial/QuickDialPage.jsx'
import AutoRenewalPage from './features/autorenewal/AutoRenewalPage.jsx'
import TokensPage from './features/tokens/TokensPage.jsx'
import SmsCustomersPage from './features/sms/SmsCustomersPage.jsx'
import ClientsPage from './features/clients/ClientsPage.jsx'
import ContactsPage from './features/contacts/ContactsPage.jsx'
import AutoRepliesPage from './features/autoreplies/AutoRepliesPage.jsx'
import ConnectPage from './features/connect/ConnectPage.jsx'
import PortalSync from './features/connect/PortalSync.jsx'
import { setConnectRunning } from './features/connect/pairing.js'
import FallbackPage from './features/fallback/FallbackPage.jsx'
import ReferralDashboard, { ReferralIcon, attachReferral } from './features/referral/ReferralDashboard.jsx'
import SettingsPage, { loadProfile, loadMode, greetingFor, firstNameOf } from './features/settings/SettingsPage.jsx'
import HomePage from './features/home/HomePage.jsx'
import ModeDialog from './features/home/ModeDialog.jsx'
import Toaster from './features/notify/Toaster.jsx'
import UpdatesPage from './features/updates/UpdatesPage.jsx'
import UpdatePrompt from './features/updates/UpdatePrompt.jsx'
import ReminderHost from './features/settings/ReminderHost.jsx'
import PhoneSetupPage from './features/setup/PhoneSetupPage.jsx'
import SupportPage from './features/support/SupportPage.jsx'
import DialogHost from './features/ui/DialogHost.jsx'
import Sitelink, { SitelinkIcon } from './features/sitelink/sitelink.jsx'
import { startSitelinkDelivery } from './features/sitelink/sitelinkDelivery.js'
import { txReady } from './features/home/dataStore.js'
import BottomNav from './features/home/BottomNav.jsx'
import { AnalyticsScreen } from './features/home/AnalyticsPage.jsx'
import { askChoice, confirmDialog } from './features/ui/dialog.js'
import { saveMode } from './features/home/dataStore.js'
import { engine, importNative } from "./engine/index.js";
import { setNativeRunning } from './engine/nativeSync.js'
import { isNative, ussdServiceEnabled, setKeepAlive, heartbeat, AutoBingwa } from './engine/native.js'
import { loadConfig } from './engine/config.js'
import Onboarding, { isOnboarded } from './features/setup/Onboarding.jsx'
import { useAuth } from './features/auth/AuthContext'
import { App as CapApp } from '@capacitor/app'
import { LocalNotifications } from '@capacitor/local-notifications'
import { useBackHandler, runBack } from './features/ui/useBack.js'
const initialTransactions = [
  { id: 1, name: 'IMRAN ABDULLAHI MOHAMED AHMED', phone: '018 072 3954', status: 'Completed', time: 'Just now', initials: 'IA' },
  { id: 2, name: 'FAITH KHASOA SIMIYU', phone: '070 459 0730', status: 'Completed', time: '7m ago', initials: 'FS' },
  { id: 3, name: 'Ruth Bosibori Mogaka', phone: '075 946 1380', status: 'Completed', time: '12m ago', initials: 'RB' },
  { id: 4, name: 'PURITY CHEPNGETICH BOWEN', phone: '076 901 0855', status: 'Completed', time: '15m ago', initials: 'PB' },
  { id: 5, name: 'SYDNEY WANGWE', phone: '079 760 9585', status: 'Completed', time: '18m ago', initials: 'SW' },
]
// Sidebar icon wrapper: larger, outlined, takes the text colour
const Ico = ({ children }) => (
  <svg
    viewBox="0 0 24 24"
    width="26"
    height="26"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ width: 26, height: 26 }}
  >
    {children}
  </svg>
)
const navigation = [
  'Home', 'Offers', 'Smart Data Plans', 'QuickDial', 'Sitelink', 'Autorenewal',
  'Tokens', 'SMS Customers', 'Client Management', 'Contacts',
  'Auto Replies', 'Autobingwa Connect', 'Fallback Plans', 'Referrals',
  'Phone Setup',
]

const navIcons = [
  // Home
  <Ico><path d="M3 11l9-8 9 8" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" /></Ico>,
  // Offers (tag)
  <Ico><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" /><circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" /></Ico>,
  // Smart Data Plans (sparkles)
  <Ico><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" /></Ico>,
  // QuickDial (dial pad)
  <Ico><g fill="currentColor" stroke="none"><circle cx="6" cy="4.5" r="1.5" /><circle cx="12" cy="4.5" r="1.5" /><circle cx="18" cy="4.5" r="1.5" /><circle cx="6" cy="10" r="1.5" /><circle cx="12" cy="10" r="1.5" /><circle cx="18" cy="10" r="1.5" /><circle cx="6" cy="15.5" r="1.5" /><circle cx="12" cy="15.5" r="1.5" /><circle cx="18" cy="15.5" r="1.5" /><circle cx="12" cy="21" r="1.5" /></g></Ico>,
  // Sitelink (shop awning)
  <SitelinkIcon size={26} key="sitelink" />,
  // Autorenewal (cycle arrows)
  <Ico><path d="M21 12a9 9 0 0 1-15.5 6.2" /><path d="M3 12a9 9 0 0 1 15.5-6.2" /><path d="M18.5 2v4h-4" /><path d="M5.5 22v-4h4" /></Ico>,
  // Tokens (coin)
  <Ico><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5.5" /><path d="M12 9.5v5" /></Ico>,
  // Bulk SMS (solid megaphone)
  <Ico><path fill="currentColor" stroke="none" d="M18 11v2h4v-2h-4zm-2 6.61c.96.71 2.21 1.65 3.2 2.39.4-.53.8-1.07 1.2-1.6-.99-.74-2.24-1.68-3.2-2.4-.4.54-.8 1.08-1.2 1.61zM20.4 5.6c-.4-.53-.8-1.07-1.2-1.6-.99.74-2.24 1.68-3.2 2.4.4.53.8 1.07 1.2 1.6.96-.72 2.21-1.65 3.2-2.4zM4 9c-1.1 0-2 .9-2 2v2c0 1.1.9 2 2 2h1v4h2v-4h1l5 3V6L8 9H4zm11.5 3c0-1.33-.58-2.53-1.5-3.35v6.69c.92-.81 1.5-2.01 1.5-3.34z" /></Ico>,
  // Client Management (two people)
  <Ico><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" /><circle cx="17.5" cy="9" r="2.5" /><path d="M17 14.2c2.6.2 4.5 2 4.5 4.8" /></Ico>,
  // Contacts (address book)
  <Ico><rect x="5" y="3" width="14" height="18" rx="2" /><circle cx="12" cy="10" r="2.5" /><path d="M8 17c.6-2 2.2-3 4-3s3.4 1 4 3" /><path d="M3 8h2M3 12h2M3 16h2" /></Ico>,

  // Auto Replies (reply arrow)
  <Ico><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 6 6v3" /></Ico>,
  // Autobingwa Connect (signal)
  <Ico><path d="M2 9a15 15 0 0 1 20 0" /><path d="M5 12.5a10 10 0 0 1 14 0" /><path d="M8.5 16a5 5 0 0 1 7 0" /><circle cx="12" cy="19.5" r="1" fill="currentColor" /></Ico>,
  // Fallback Plans (shuffle)
  <Ico><path d="M16 3h5v5" /><path d="M4 20L21 3" /><path d="M21 16v5h-5" /><path d="M15 15l6 6" /><path d="M4 4l5 5" /></Ico>,
  // Referrals (your existing icon, bigger)
  <ReferralIcon size={26} key="ref" />,
  // Phone Setup (phone with tick)
  <Ico><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M10 18h4" /><path d="M9.5 10.5l2 2 3.5-4" /></Ico>,
]
// Names shown in the menu (the page keys stay the same)
const LABELS = { 'SMS Customers': 'Bulk SMS' }

// One colour per menu icon. The actual shades are in sidebar.css
const ICON_COLORS = {
  'Home': 'blue',
  'Offers': 'orange',
  'Smart Data Plans': 'violet',
  'QuickDial': 'green',
  'Sitelink': 'teal',
  'Autorenewal': 'blue',
  'Tokens': 'amber',
  'SMS Customers': 'pink',
  'Client Management': 'violet',
  'Contacts': 'blue',
  'Auto Replies': 'green',
  'Autobingwa Connect': 'teal',
  'Fallback Plans': 'orange',
  'Referrals': 'pink',
  'Phone Setup': 'green',
  'Settings': 'violet',
  'Help & Support': 'blue',
  'Updates': 'teal',
}
// These three stay locked at the bottom of the menu
const PINNED = [
  {
    name: 'Settings',
    icon: (
      <Ico>
        <path d="M3 6h11M18 6h3" />
        <path d="M3 12h3M10 12h11" />
        <path d="M3 18h13M20 18h1" />
        <circle cx="16" cy="6" r="2" />
        <circle cx="8" cy="12" r="2" />
        <circle cx="18" cy="18" r="2" />
      </Ico>
    ),
  },
  {
    name: 'Help & Support',
    icon: (
      <Ico>
        <circle cx="12" cy="12" r="9" />
        <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7" />
        <path d="M12 17h.01" />
      </Ico>
    ),
  },
  {
    name: 'Updates',
    icon: (
      <Ico>
        <path d="M12 3v11" />
        <path d="M8 10.5l4 4 4-4" />
        <path d="M4 15v3a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3" />
      </Ico>
    ),
  },
]

// Top-left logo in the menu. Change BRAND to 'bolt', 'ussd', 'pulse' or 'dial' to try each one.
const BRAND = 'bolt'
const BRAND_ICONS = {
  bolt: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path className="bm-fill" d="M13 2L4 14h7l-1 8 9-12h-7z" />
    </svg>
  ),
  ussd: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 7v10M2.7 9.5l8.6 5M2.7 14.5l8.6-5" />
      <path d="M16.5 7l-.8 10M20.3 7l-.8 10M14.3 10.5h7.4M13.9 13.5h7.4" />
    </svg>
  ),
  pulse: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 12h4l3-8 4 16 3-8h6" />
    </svg>
  ),
  dial: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <g className="bm-fill">
        {[6, 12, 18].flatMap((y) => [6, 12, 18].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.7" />))}
      </g>
    </svg>
  ),
}
const chartValues = [120, 190, 290, 280, 460, 490, 820]

// Pages that show the bottom bar
const NAV_PAGES = ['Home', 'Offers', 'Analytics', 'Settings']

const startingOffers = [
  {
    id: 1, enabled: true, category: 'Data',
    name: '1GB — 1 hour',
    ussd: '*180*5*2*ab*5*1#',
    sellingPrice: 19, safaricomPrice: 20,
    paymentMode: 'Till SIM',
    executionSim: 'SIM 2', notificationSim: 'SIM 1',
    ussdType: 'Simple', autoRetry: 'Off', retryCount: 0,
    useWindow: false, availableFrom: '08:00',
    availableUntil: '18:00', alternativeId: '',
    notifyCustomer: true, signatureApproved: false,
    updatedAt: 'Not recorded',
  },
  {
    id: 2, enabled: true, category: 'Data',
    name: '2GB — 24 hours',
    ussd: '*180*5*2*ab*5*2#',
    sellingPrice: 39, safaricomPrice: 40,
    paymentMode: 'Till SIM',
    executionSim: 'SIM 2', notificationSim: 'SIM 1',
    ussdType: 'Simple', autoRetry: 'Off', retryCount: 0,
    useWindow: false, availableFrom: '08:00',
    availableUntil: '18:00', alternativeId: '',
    notifyCustomer: true, signatureApproved: false,
    updatedAt: 'Not recorded',
  },
]

const emptyForm = {
  enabled: true,
  category: 'Data',
  name: '',
  ussd: '*180*5*2*ab*5*1#',
  sellingPrice: '19',
  safaricomPrice: '20',
  paymentMode: 'Till SIM',
  executionSim: 'SIM 2',
  notificationSim: 'SIM 1',
  ussdType: 'Simple',
  autoRetry: 'Off',
  retryCount: '0',
  useWindow: false,
  availableFrom: '08:00',
  availableUntil: '18:00',
  alternativeId: '',
  notifyCustomer: true,
  signatureApproved: false,
}

function CommissionChart() {
  const points = chartValues
    .map((value, index) => `${30 + index * 56},${150 - value * 0.15}`)
    .join(' ')

  return (
    <div className="chart-wrap">
      <svg viewBox="0 0 400 175" role="img" aria-label="Daily commissions over seven days">
        {[30, 60, 90, 120, 150].map(y => (
          <line key={y} x1="30" y1={y} x2="366" y2={y} className="chart-grid" />
        ))}
        <polygon points={`30,150 ${points} 366,150`} className="chart-area" />
        <polyline points={points} className="chart-line" />
        {chartValues.map((value, index) => (
          <circle key={index} cx={30 + index * 56} cy={150 - value * 0.15} r="3.5" className="chart-dot" />
        ))}
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (
          <text key={day} x={30 + i * 56} y="169" textAnchor="middle" className="chart-label">
            {day}
          </text>
        ))}
      </svg>
      <div className="chart-caption">Illustrative commission data · Last 7 days</div>
    </div>
  )
}

function OffersPage({ offers, setOffers, setActivePage }) {
  const [categories, setCategories] = useState(['Data', 'Minutes', 'SMS', 'Tunukiwa', 'Patamore'])
  const [editingId, setEditingId] = useState(null)
  const [screen, setScreen] = useState('list')
  const [categoryFilter, setCategoryFilter] = useState('All')
  const [openMenuId, setOpenMenuId] = useState(null)
  const [notice, setNotice] = useState('')
  const [newCategory, setNewCategory] = useState('')
  const [learned, setLearned] = useState(false)
  const [learningStep, setLearningStep] = useState(0)
  const [demoApproved, setDemoApproved] = useState(false)
  const [form, setForm] = useState({ ...emptyForm })

  const selectedOffer = offers.find(offer => offer.id === editingId)

  const filteredOffers = categoryFilter === 'All'
    ? offers
    : offers.filter(offer => offer.category === categoryFilter)

  function updateField(field, value) {
    setForm(previous => ({ ...previous, [field]: value }))
  }

  function startAdd() {
    setEditingId(null)
    setForm({ ...emptyForm })
    setScreen('form')
    setOpenMenuId(null)
    setNotice('')
  }

  function startEdit(offer) {
    setEditingId(offer.id)
    setForm({ ...emptyForm, ...offer })
    setScreen('form')
    setOpenMenuId(null)
    setNotice('')
  }

  function saveOffer(event) {
    event.preventDefault()

    if (!form.name.trim()) {
      setNotice('Please enter a plan name.')
      return
    }

    if (!form.ussd.includes('ab')) {
      setNotice('The USSD template must contain ab as the phone-number placeholder.')
      return
    }

    if (form.useWindow && !form.alternativeId) {
      setNotice('Please select an alternative offer for outside the availability window.')
      return
    }

    if (form.useWindow && String(form.alternativeId) === String(editingId)) {
      setNotice('An offer cannot be its own alternative.')
      return
    }

    const savedOffer = {
      ...form,
      id: editingId ?? Date.now(),
      name: form.name.trim(),
      sellingPrice: Number(form.sellingPrice),
      safaricomPrice: Number(form.safaricomPrice),
      retryCount: Math.max(0, Number(form.retryCount) || 0),
      alternativeId: form.alternativeId ? Number(form.alternativeId) : '',
      signatureApproved: editingId ? Boolean(form.signatureApproved) : false,
      updatedAt: new Date().toLocaleString(),
    }

    setOffers(previous => editingId
      ? previous.map(offer => offer.id === editingId ? savedOffer : offer)
      : [...previous, savedOffer])

    setScreen('list')
    setNotice('Offer saved successfully.')
  }

  function deleteOffer(id) {
    if (!window.confirm('Delete this offer? This action cannot be undone.')) return

    setOffers(previous => previous
      .filter(offer => offer.id !== id)
      .map(offer => String(offer.alternativeId) === String(id)
        ? { ...offer, alternativeId: '' }
        : offer))

    setOpenMenuId(null)
    setNotice('Offer deleted.')
  }

  function copyOffer(offer) {
    const duplicate = {
      ...offer,
      id: Date.now(),
      name: `${offer.name} (Copy)`,
      signatureApproved: false,
      updatedAt: new Date().toLocaleString(),
    }

    setOffers(previous => [...previous, duplicate])
    setOpenMenuId(null)
    setNotice(`"${duplicate.name}" created successfully.`)
  }

  function openAvailability(offer) {
    setEditingId(offer.id)
    setForm({ ...emptyForm, ...offer })
    setScreen('availability')
    setOpenMenuId(null)
    setNotice('')
  }

  function saveAvailability(event) {
    event.preventDefault()

    if (form.useWindow && !form.alternativeId) {
      setNotice('Choose an alternative offer for outside the availability window.')
      return
    }

    if (form.useWindow && String(form.alternativeId) === String(editingId)) {
      setNotice('An offer cannot be its own alternative.')
      return
    }

    setOffers(previous => previous.map(offer =>
      offer.id === editingId
        ? {
            ...offer,
            useWindow: form.useWindow,
            availableFrom: form.availableFrom,
            availableUntil: form.availableUntil,
            alternativeId: form.alternativeId ? Number(form.alternativeId) : '',
            notifyCustomer: form.notifyCustomer,
            updatedAt: new Date().toLocaleString(),
          }
        : offer
    ))

    setScreen('list')
    setNotice('Availability settings saved.')
  }

  function openSignature(offer) {
    setEditingId(offer.id)
    setLearned(false)
    setLearningStep(0)
    setDemoApproved(false)
    setScreen('signature')
    setOpenMenuId(null)
    setNotice('')
  }

  function addCategory() {
    const category = newCategory.trim()
    if (!category) return

    if (categories.some(item => item.toLowerCase() === category.toLowerCase())) {
      setNotice('That category already exists.')
      return
    }

    setCategories(previous => [...previous, category])
    updateField('category', category)
    setNewCategory('')
    setNotice(`Category "${category}" added.`)
  }

  const learningSteps = [
    'Prepare the sample phone number: 0700000000.',
    'Review the saved USSD template and replace ab with the sample number.',
    'The Android version will run the USSD flow and capture its responses.',
    'Inspect the final response and confirm that it matches the intended offer.',
  ]

  return (
    <div className="offers-page">
      <style>{`
        .offers-page {
          width: 100%;
          min-width: 0;
          --offer-border: var(--border-color, #E1E4E8);
          --offer-card-bg: var(--card-bg, #FFFFFF);
          --offer-muted-bg: var(--muted-bg, #EDF0F4);
          --offer-muted-text: var(--muted-text, #626B78);
          --offer-accent: var(--accent-color, #526581);
        }

        .offers-page button {
          font: inherit;
          cursor: pointer;
        }

        .offers-page button:focus-visible {
          outline: 2px solid var(--offer-accent);
          outline-offset: 3px;
        }

        .offers-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin: 16px 0;
        }

        .offers-toolbar h2 { margin: 0; }

        .offers-list {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 14px;
          width: 100%;
          align-items: start;
        }

        .offer-card {
          position: relative;
          display: flex;
          flex-direction: column;
          gap: 13px;
          min-width: 0;
          padding: 16px;
          border: 1px solid var(--offer-border);
          border-radius: 14px;
          background: var(--offer-card-bg);
          box-shadow: 0 3px 12px rgb(20 30 45 / 4%);
          transition: border-color 160ms ease, box-shadow 160ms ease;
        }

        .offer-card:hover {
          border-color: var(--offer-accent);
          box-shadow: 0 5px 18px rgb(20 30 45 / 7%);
        }

        .offer-card-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
          min-width: 0;
        }

        .offer-title-group {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 7px;
          min-width: 0;
          padding-top: 2px;
        }

        .offer-title-group h3 {
          margin: 0;
          font-size: 16px;
          line-height: 1.4;
          font-weight: 700;
          overflow-wrap: anywhere;
        }

        .offer-category {
          display: inline-flex;
          align-items: center;
          padding: 4px 9px;
          border-radius: 20px;
          background: var(--offer-muted-bg);
          color: var(--offer-accent);
          font-size: 11px;
          font-weight: 700;
        }

        .offer-card-controls {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          flex-wrap: wrap;
          gap: 5px;
          flex-shrink: 0;
        }

        .offer-icon-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 32px;
          height: 32px;
          flex-shrink: 0;
          border: 1px solid var(--offer-border);
          border-radius: 9px;
          background: transparent;
          color: inherit;
          font-size: 19px;
          line-height: 1;
        }

        .offer-icon-button:hover {
          background: var(--offer-muted-bg);
          border-color: var(--offer-accent);
        }

        .offer-menu-wrap {
          position: relative;
          display: inline-flex;
        }

        .offer-dropdown {
          position: absolute;
          z-index: 100;
          top: calc(100% + 7px);
          right: 0;
          width: 175px;
          padding: 6px;
          border: 1px solid var(--offer-border);
          border-radius: 11px;
          background: var(--offer-card-bg);
          box-shadow: 0 10px 30px rgb(0 0 0 / 12%);
        }

        .offer-dropdown button {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          padding: 10px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: inherit;
          text-align: left;
          font-size: 13px;
        }

        .offer-dropdown button:hover {
          background: var(--offer-muted-bg);
        }

        .offer-dropdown .delete-menu-item { color: #B54747; }

        .offer-signature-strip {
          display: grid;
          grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1fr);
          gap: 0;
          padding: 10px;
          border-radius: 10px;
          background: var(--offer-muted-bg);
        }

        .offer-ussd {
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: 5px;
          min-width: 0;
          padding-right: 9px;
        }

        .offer-ussd code {
          font-size: 12px;
          overflow-wrap: anywhere;
        }

        .offer-detail-action {
          display: flex;
          align-items: center;
          gap: 7px;
          min-width: 0;
          padding: 5px 8px;
          border: 0;
          border-left: 1px solid var(--offer-border);
          border-radius: 0;
          background: transparent;
          color: inherit;
          text-align: left;
        }

        .offer-detail-action > span:last-child {
          display: flex;
          flex-direction: column;
          gap: 4px;
          min-width: 0;
        }

        .offer-detail-action strong {
          font-size: 12px;
          line-height: 1.35;
          overflow-wrap: anywhere;
        }

        .offer-detail-action:hover {
          background: var(--offer-muted-bg);
          border-radius: 7px;
        }

        .detail-icon {
          color: var(--offer-accent);
          font-size: 19px;
          flex-shrink: 0;
        }

        .detail-label {
          color: var(--offer-muted-text);
          font-size: 11px;
          line-height: 1.4;
        }

        .offer-price-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 2px 0 5px;
        }

        .offer-price {
          margin-top: 3px;
          font-size: 26px;
          line-height: 1.2;
          font-weight: 750;
          letter-spacing: -0.5px;
          color: var(--offer-accent);
          overflow-wrap: anywhere;
        }

        .offer-price-caption {
          margin-top: 5px;
          color: var(--offer-muted-text);
          font-size: 12px;
        }

        .offer-compact-details {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 7px;
          padding-top: 10px;
          border-top: 1px solid var(--offer-border);
        }

        .offer-meta-chip {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          max-width: 100%;
          padding: 5px 8px;
          border: 1px solid var(--offer-border);
          border-radius: 7px;
          color: inherit;
          font-size: 11px;
          overflow-wrap: anywhere;
        }

        .offer-alternative {
          margin: 0;
          padding: 10px;
          border-radius: 8px;
          background: var(--offer-muted-bg);
          font-size: 12px;
          line-height: 1.5;
        }

        .offer-card-footer {
          display: flex;
          align-items: flex-end;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 8px;
          padding-top: 10px;
          border-top: 1px solid var(--offer-border);
          color: var(--offer-muted-text);
          font-size: 11px;
        }

        .offer-card-footer span { overflow-wrap: anywhere; }

        .offer-form-wrap {
          padding: 20px;
          border: 1px solid var(--offer-border);
          border-radius: 14px;
          background: var(--offer-card-bg);
        }

        .offer-form {
          display: grid;
          gap: 15px;
        }

        .offer-form label {
          display: flex;
          flex-direction: column;
          gap: 7px;
        }

        .offer-form input:not([type=checkbox]),
        .offer-form select {
          width: 100%;
          min-width: 0;
          box-sizing: border-box;
          padding: 11px;
          border: 1px solid var(--offer-border);
          border-radius: 8px;
          background: var(--offer-card-bg);
          color: inherit;
        }

        .offer-form input:focus,
        .offer-form select:focus {
          outline: 2px solid var(--offer-accent);
          outline-offset: 1px;
        }

        .offer-form .form-check {
          display: flex;
          flex-direction: row;
          align-items: center;
          gap: 9px;
        }

        .offer-form .form-check input { width: auto; }

        .offer-form .inline-fields {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 12px;
        }

        .offer-form .inline-fields > label { min-width: 0; }

        .offer-form .offer-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-top: 8px;
        }

        .offer-form h3 { margin: 8px 0 0; }

        .offer-form hr {
          width: 100%;
          border: 0;
          border-top: 1px solid var(--offer-border);
        }

        .signature-steps {
          padding-left: 22px;
          line-height: 1.8;
        }

        @media (max-width: 1050px) {
          .offers-list { grid-template-columns: minmax(0, 1fr); }
        }

        @media (max-width: 600px) {
          .offer-card { padding: 13px; gap: 11px; }

          .offer-card-header {
            flex-direction: column;
            align-items: stretch;
          }

          .offer-card-controls {
            justify-content: flex-start;
          }

          .offer-signature-strip {
            grid-template-columns: minmax(0, 1fr);
            gap: 4px;
          }

          .offer-ussd { padding: 5px 0 10px; }

          .offer-detail-action {
            border-left: 0;
            border-top: 1px solid var(--offer-border);
            padding: 9px 2px;
          }

          .offer-price { font-size: 24px; }

          .offer-form-wrap { padding: 14px; }

          .offer-form .inline-fields {
            grid-template-columns: minmax(0, 1fr);
          }

          .offers-toolbar { align-items: flex-start; }
        }
      `}</style>

      <p className="page-description">
        Manage your data plans and offers
      </p>

      <div className="stats-grid">
        <div className="stat-card">
          <span>Total offers</span>
          <h2>{offers.length}</h2>
        </div>
        <div className="stat-card">
          <span>Enabled plans</span>
          <h2>{offers.filter(o => o.enabled).length}</h2>
        </div>
        <div className="stat-card">
          <span>Approved signatures</span>
          <h2>{offers.filter(o => o.signatureApproved).length}</h2>
        </div>
      </div>

      {notice && <p role="status" className="page-note">{notice}</p>}

      {screen === 'list' && (
        <>
          <div className="section-heading offers-toolbar">
            <h2>Offers</h2>
            <button className="primary-button" onClick={startAdd}>+ Add Offer</button>
          </div>

          <div className="offer-filters">
            {['All', ...new Set([...categories, ...offers.map(o => o.category).filter(Boolean)])].map(category => (
              <button
                key={category}
                type="button"
                className={`filter-chip ${categoryFilter === category ? 'selected' : ''}`}
                onClick={() => setCategoryFilter(category)}
              >
                {category}{category === 'All' ? ` (${offers.length})` : ''}
              </button>
            ))}
          </div>

          {filteredOffers.length === 0 ? (
            <p className="empty-state">No offers in this category. Select Add Offer to create one.</p>
          ) : (
            <div className="offers-list">
              {filteredOffers.map(offer => {
                const alternative = offers.find(item => String(item.id) === String(offer.alternativeId))

                return (
                  <article className="offer-card" key={offer.id}>
                    <div className="offer-card-header">
                      <div className="offer-title-group">
                        <h3>{offer.name}</h3>
                        <span className="offer-category">{offer.category}</span>
                      </div>

                      <div className="offer-card-controls">
                        <button
                          type="button"
                          className={`status-badge ${offer.enabled ? 'completed' : 'pending'}`}
                          onClick={() => setOffers(previous => previous.map(item =>
                            item.id === offer.id
                              ? { ...item, enabled: !item.enabled }
                              : item
                          ))}
                          title="Toggle enabled status"
                          aria-label={`Turn ${offer.name} ${offer.enabled ? 'off' : 'on'}`}
                        >
                          {offer.enabled ? 'Enabled' : 'Disabled'}
                        </button>

                        <button
                          type="button"
                          className="offer-icon-button"
                          title="Availability window"
                          aria-label="Availability window"
                          onClick={() => openAvailability(offer)}
                        >
                          ◷
                        </button>

                        <button
                          type="button"
                          className="offer-icon-button"
                          title="Signature settings"
                          aria-label="Signature settings"
                          onClick={() => openSignature(offer)}
                        >
                          ✧
                        </button>

                        <div className="offer-menu-wrap">
                          <button
                            type="button"
                            className="offer-icon-button"
                            aria-label={`More actions for ${offer.name}`}
                            aria-expanded={openMenuId === offer.id}
                            onClick={() => setOpenMenuId(openMenuId === offer.id ? null : offer.id)}
                          >
                            ⋮
                          </button>

                          {openMenuId === offer.id && (
                            <div className="offer-dropdown">
                              <button type="button" onClick={() => startEdit(offer)}>
                                <span>✎</span> Edit offer
                              </button>
                              <button type="button" onClick={() => copyOffer(offer)}>
                                <span>▢</span> Copy offer
                              </button>
                              <button
                                type="button"
                                className="delete-menu-item"
                                onClick={() => deleteOffer(offer.id)}
                              >
                                <span>♲</span> Delete offer
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="offer-signature-strip">
                      <div className="offer-ussd">
                        <span className="detail-label">USSD template</span>
                        <code>{offer.ussd}</code>
                      </div>

                      <button
                        type="button"
                        className="offer-detail-action"
                        onClick={() => openAvailability(offer)}
                      >
                        <span className="detail-icon">◷</span>
                        <span>
                          <span className="detail-label">Availability</span>
                          <strong>
                            {offer.useWindow
                              ? `${offer.availableFrom}–${offer.availableUntil}`
                              : 'All day'}
                          </strong>
                        </span>
                      </button>

                      <button
                        type="button"
                        className="offer-detail-action"
                        onClick={() => openSignature(offer)}
                      >
                        <span className="detail-icon">✧</span>
                        <span>
                          <span className="detail-label">Signature</span>
                          <strong>{offer.signatureApproved ? 'Approved' : 'Not approved'}</strong>
                        </span>
                      </button>
                    </div>

                    <div className="offer-price-row">
                      <div>
                        <div className="detail-label">Selling price</div>
                        <div className="offer-price">
                          KES {Number(offer.sellingPrice).toLocaleString('en-KE')}
                        </div>
                        <div className="offer-price-caption">
                          Safaricom price: KES {Number(offer.safaricomPrice).toLocaleString('en-KE')}
                        </div>
                      </div>
                    </div>

                    <div className="offer-compact-details">
                      <span className="offer-meta-chip">
                        Payment: <strong>{offer.paymentMode}</strong>
                      </span>
                      <span className="offer-meta-chip">
                        Execute: <strong>{offer.executionSim}</strong>
                      </span>
                      <span className="offer-meta-chip">
                        Notify SIM: <strong>{offer.notificationSim}</strong>
                      </span>
                      <span className="offer-meta-chip">
                        Type: <strong>{offer.ussdType}</strong>
                      </span>
                      <span className="offer-meta-chip">
                        Retry: <strong>{offer.autoRetry === 'Off' ? 'Off' : `${offer.autoRetry} (${offer.retryCount})`}</strong>
                      </span>
                    </div>

                    {offer.useWindow && (
                      <div className="offer-alternative">
                        Alternative offer: <strong>{alternative?.name || 'Not configured'}</strong>
                        {' · '}Customer notification: {offer.notifyCustomer ? 'On' : 'Off'}
                      </div>
                    )}

                    <div className="offer-card-footer">
                      <span>{offer.enabled ? '● Enabled' : '○ Disabled'}</span>
                      <span>Updated: {offer.updatedAt || 'Not recorded'}</span>
                    </div>
                  </article>
                )
              })}
            </div>
          )}

          <p className="page-note">
            Demo mode: offers are stored in app memory and reset when the page is refreshed.
            Real USSD execution, signature detection and purchases are not connected.
          </p>

          <button type="button" className="primary-button" onClick={() => setActivePage('Home')}>
            ← Back to Home
          </button>
        </>
      )}

      {screen === 'form' && (
        <div className="offer-form-wrap">
          <div className="section-heading">
            <h2>{editingId ? 'Edit Offer' : 'Add Offer'}</h2>
            <button type="button" className="text-button" onClick={() => setScreen('list')}>Cancel</button>
          </div>

          <form className="offer-form" onSubmit={saveOffer}>
            <label className="form-check">
              <input
                type="checkbox"
                checked={Boolean(form.enabled)}
                onChange={e => updateField('enabled', e.target.checked)}
              />
              Enable plan
            </label>

            <label>Category
              <select value={form.category} onChange={e => updateField('category', e.target.value)}>
                {[...new Set([...categories, form.category])].map(category => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </label>

            <div className="inline-fields">
              <input
                value={newCategory}
                onChange={e => setNewCategory(e.target.value)}
                placeholder="Add your own category"
                aria-label="New category name"
              />
              <button type="button" className="text-button" onClick={addCategory}>Add category</button>
            </div>

            <label>Plan name
              <input
                required
                value={form.name}
                onChange={e => updateField('name', e.target.value)}
                placeholder="e.g. 1GB — 1 hour"
              />
            </label>

            <label>USSD template (use ab for customer's phone number)
              <input
                required
                value={form.ussd}
                onChange={e => updateField('ussd', e.target.value)}
                placeholder="*180*5*2*ab*5*1#"
              />
            </label>

            <div className="inline-fields">
              <label>Selling price (KES)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.sellingPrice}
                  onChange={e => updateField('sellingPrice', e.target.value)}
                />
              </label>
              <label>Safaricom price (KES)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.safaricomPrice}
                  onChange={e => updateField('safaricomPrice', e.target.value)}
                />
              </label>
            </div>

            <label>Payment mode
              <select value={form.paymentMode} onChange={e => updateField('paymentMode', e.target.value)}>
                {['Personal SIM', 'Till SIM', 'Paybill SIM', 'All'].map(item => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>

            <div className="inline-fields">
              <label>Execute SIM
                <select value={form.executionSim} onChange={e => updateField('executionSim', e.target.value)}>
                  {['SIM 1', 'SIM 2'].map(item => <option key={item}>{item}</option>)}
                </select>
              </label>
              <label>Notification SIM
                <select value={form.notificationSim} onChange={e => updateField('notificationSim', e.target.value)}>
                  {['SIM 1', 'SIM 2'].map(item => <option key={item}>{item}</option>)}
                </select>
              </label>
            </div>

            <label>Type
              <select value={form.ussdType} onChange={e => updateField('ussdType', e.target.value)}>
                {['Simple', 'Advanced', 'Express'].map(item => <option key={item}>{item}</option>)}
              </select>
            </label>

            <label>Auto retry
              <select value={form.autoRetry} onChange={e => updateField('autoRetry', e.target.value)}>
                {['Off', 'Pending only', 'Failed only', 'Failed or pending'].map(item => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>

            {form.autoRetry !== 'Off' && (
              <label>Retry count
                <input
                  type="number"
                  min="0"
                  max="10"
                  value={form.retryCount}
                  onChange={e => updateField('retryCount', e.target.value)}
                />
              </label>
            )}

            <hr />
            <h3>Availability Window</h3>

            <label className="form-check">
              <input
                type="checkbox"
                checked={Boolean(form.useWindow)}
                onChange={e => updateField('useWindow', e.target.checked)}
              />
              Limit this offer to certain hours
            </label>

            {form.useWindow && (
              <>
                <div className="inline-fields">
                  <label>Available from
                    <input
                      type="time"
                      required
                      value={form.availableFrom}
                      onChange={e => updateField('availableFrom', e.target.value)}
                    />
                  </label>
                  <label>Available until
                    <input
                      type="time"
                      required
                      value={form.availableUntil}
                      onChange={e => updateField('availableUntil', e.target.value)}
                    />
                  </label>
                </div>

                <label>Alternative offer outside this window
                  <select
                    required
                    value={form.alternativeId}
                    onChange={e => updateField('alternativeId', e.target.value)}
                  >
                    <option value="">Choose an alternative offer</option>
                    {offers.filter(item => item.id !== editingId && item.enabled).map(item => (
                      <option key={item.id} value={item.id}>
                        {item.name} — KES {item.sellingPrice}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="form-check">
                  <input
                    type="checkbox"
                    checked={Boolean(form.notifyCustomer)}
                    onChange={e => updateField('notifyCustomer', e.target.checked)}
                  />
                  Notify customer when alternative offer is used
                </label>
              </>
            )}

            <div className="offer-actions">
              <button type="submit" className="primary-button">
                {editingId ? 'Save Changes' : 'Add Offer'}
              </button>
              <button type="button" className="text-button" onClick={() => setScreen('list')}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {screen === 'availability' && selectedOffer && (
        <div className="offer-form-wrap">
          <div className="section-heading">
            <h2>◷ Availability Window</h2>
            <button type="button" className="text-button" onClick={() => setScreen('list')}>Close</button>
          </div>

          <p>Configure availability for <strong>{selectedOffer.name}</strong>.</p>

          <form className="offer-form" onSubmit={saveAvailability}>
            <label className="form-check">
              <input
                type="checkbox"
                checked={Boolean(form.useWindow)}
                onChange={e => updateField('useWindow', e.target.checked)}
              />
              Enable availability window
            </label>

            {form.useWindow && (
              <>
                <div className="inline-fields">
                  <label>Available from
                    <input
                      type="time"
                      required
                      value={form.availableFrom}
                      onChange={e => updateField('availableFrom', e.target.value)}
                    />
                  </label>
                  <label>Available until
                    <input
                      type="time"
                      required
                      value={form.availableUntil}
                      onChange={e => updateField('availableUntil', e.target.value)}
                    />
                  </label>
                </div>

                <label>Alternative offer outside this window
                  <select
                    required
                    value={form.alternativeId}
                    onChange={e => updateField('alternativeId', e.target.value)}
                  >
                    <option value="">Choose an alternative offer</option>
                    {offers.filter(item => item.id !== editingId && item.enabled).map(item => (
                      <option key={item.id} value={item.id}>
                        {item.name} — KES {item.sellingPrice}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="form-check">
                  <input
                    type="checkbox"
                    checked={Boolean(form.notifyCustomer)}
                    onChange={e => updateField('notifyCustomer', e.target.checked)}
                  />
                  Notify customer when alternative offer is used
                </label>
              </>
            )}

            <p className="page-note">
              This saves the settings in app state. Automatic time checks and offer switching are not connected.
            </p>
            <button type="submit" className="primary-button">Save Availability</button>
          </form>
        </div>
      )}

      {screen === 'signature' && selectedOffer && (
        <div className="offer-form-wrap">
          <div className="section-heading">
            <h2>✧ Signature Dashboard</h2>
            <button type="button" className="text-button" onClick={() => setScreen('list')}>Close</button>
          </div>

          <p>Offer: <strong>{selectedOffer.name}</strong></p>
          <p>Sample phone number: <strong>0700000000</strong></p>
          <p>USSD template: <code>{selectedOffer.ussd}</code></p>
          <p>Current status: <strong>{selectedOffer.signatureApproved ? 'Approved' : 'Not approved'}</strong></p>

          <h3>Signature learning steps</h3>
          <ol className="signature-steps">
            {learningSteps.slice(0, learningStep + 1).map(step => (
              <li key={step}>{step}</li>
            ))}
          </ol>

          {!learned ? (
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                if (learningStep < learningSteps.length - 1) {
                  setLearningStep(step => step + 1)
                } else {
                  setLearned(true)
                }
              }}
            >
              {learningStep < learningSteps.length - 1
                ? 'Next learning step'
                : 'Finish demo learning'}
            </button>
          ) : (
            <>
              <p className="page-note">
                Demo only: no real USSD session was run and no offer was verified.
              </p>

              <label className="form-check">
                <input
                  type="checkbox"
                  checked={demoApproved}
                  onChange={e => setDemoApproved(e.target.checked)}
                />
                I have reviewed this demo result
              </label>

              <button
                type="button"
                className="primary-button"
                disabled={!demoApproved}
                onClick={() => {
                  setOffers(previous => previous.map(item =>
                    item.id === selectedOffer.id
                      ? { ...item, signatureApproved: true, updatedAt: new Date().toLocaleString() }
                      : item
                  ))
                  setScreen('list')
                  setNotice('Demo signature marked as approved.')
                }}
              >
                Approve demo signature
              </button>

              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setLearned(false)
                  setDemoApproved(false)
                  setLearningStep(0)
                }}
              >
                Relearn signature
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// Converts an offer from the new Offers page into the shape older pages expect
const toOldShape = (o) => ({
  id: o.id,
  enabled: o.enabled,
  category: o.category,
  name: o.name,
  ussd: o.ussd,
  sellingPrice: o.price,
  safaricomPrice: o.safPrice,
  paymentMode: o.payment,
  executionSim: o.execSim,
  notificationSim: o.notifSim,
  ussdType: o.type,
  autoRetry: o.autoRetry ? 'Failed or pending' : 'Off',
  retryCount: o.retryCount || 0,
  signatureApproved: Boolean(o.signature),
  verified: Boolean(o.signature),
  updatedAt: o.updated || 'Not recorded',
  alternativeId: '',
  useWindow: false,
  availableFrom: '08:00',
  availableUntil: '18:00',
  notifyCustomer: true,
})
// ---- Accessibility-off alert ----
const ACCESS_NOTIF_ID = 9101
const ACCESS_CHANNEL = 'ussd-access-alerts'

async function notifyAccessibilityOff() {
  try {
    const perm = await LocalNotifications.requestPermissions()
    if (perm.display !== 'granted') return
    await LocalNotifications.createChannel({
      id: ACCESS_CHANNEL,
      name: 'USSD accessibility alerts',
      description: 'Warns you when USSD automation cannot run',
      importance: 5,
      visibility: 1,
      vibration: true,
    })
    await LocalNotifications.schedule({
      notifications: [{
        id: ACCESS_NOTIF_ID,
        channelId: ACCESS_CHANNEL,
        title: 'USSD automation paused',
        body: 'Accessibility access for AutoBingwa was switched off, so new sales are waiting. Tap to turn it back on.',
        largeBody: 'Accessibility access for AutoBingwa was switched off, so new sales are waiting. Tap to turn it back on.\n\nTip: Android often does this when its memory cleaner force-stops the app. Exclude AutoBingwa from the cleaner to stop it happening.',
        summaryText: 'Action needed',
        ongoing: true,
        autoCancel: false,
        extra: { type: 'ussd-access-off' },
      }],
    })
  } catch (e) { console.error('AB access alert', e) }
}

async function clearAccessibilityAlert() {
  try { await LocalNotifications.cancel({ notifications: [{ id: ACCESS_NOTIF_ID }] }) } catch { /* ignore */ }
}
function App() {
  const { logout: signOutUser } = useAuth()
  const [myOffers, setMyOffers] = useState(() => {
    try { return JSON.parse(localStorage.getItem('myOffers')) || [] } catch { return [] }
  })
  // Save to storage shortly after the last change, so a burst of taps writes once
  useEffect(() => {
    const write = () => {
      try { localStorage.setItem('myOffers', JSON.stringify(myOffers)) } catch (e) { /* storage full */ }
    }
    const t = setTimeout(write, 300)
    window.addEventListener('pagehide', write)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pagehide', write)
    }
  }, [myOffers])
  const saveOffer = useCallback(
    o => setMyOffers(p => p.some(x => x.id === o.id) ? p.map(x => x.id === o.id ? o : x) : [...p, o]),
    []
  )
  const deleteOffer = useCallback(id => setMyOffers(p => p.filter(x => x.id !== id)), [])
  useEffect(() => {
    const onOffer = (e) => {
      const d = e.detail || {}
      if (d.op === 'save' && d.offer) saveOffer(d.offer)
      if (d.op === 'delete') deleteOffer(d.id)
    }
    window.addEventListener('ab-offer-cmd', onOffer)
    return () => window.removeEventListener('ab-offer-cmd', onOffer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
const [light, setLight] = useState(() => {
  try {
    const saved = localStorage.getItem('ab-theme')
    if (saved) return saved === 'light'
  } catch { /* storage unavailable */ }
  // First launch: always start in the dark teal theme
  return false
})

useEffect(() => {
  try { localStorage.setItem('ab-theme', light ? 'light' : 'dark') } catch { /* ignore */ }
  // Theme the page edges (overscroll area) with whatever --bg the app is really using
    document.documentElement.style.colorScheme = light ? 'light' : 'dark'
  const app = document.querySelector('.app')
  const bg = app ? getComputedStyle(app).getPropertyValue('--bg').trim() : ''
  if (bg) {
    document.documentElement.style.background = bg
    document.body.style.background = bg
  }
}, [light])

// Real screen height in pixels. Works on every WebView, old or new.
useEffect(() => {
  const set = () => {
    const h = window.innerHeight || document.documentElement.clientHeight
    document.documentElement.style.setProperty('--app-h', `${h}px`)
  }
  set()
  window.addEventListener('resize', set)
  window.addEventListener('orientationchange', set)
  return () => {
    window.removeEventListener('resize', set)
    window.removeEventListener('orientationchange', set)
  }
}, [])
  const [menuOpen, setMenuOpen] = useState(false)
  const [activePage, setActivePage] = useState('Home')
  const [automationRunning, setAutomationRunning] = useState(false)
  const [filter, setFilter] = useState('All')
  const [showBalances, setShowBalances] = useState(true)
  const offers = useMemo(() => myOffers.map(toOldShape), [myOffers])
  const [profile, setProfile] = useState(loadProfile)
  const [mode, setMode] = useState(loadMode)
  const [clock, setClock] = useState(new Date())
  const [modeOpen, setModeOpen] = useState(false)
  const [onboarded, setOnboarded] = useState(isOnboarded)
  const [homeScreen, setHomeScreen] = useState('home') // which screen the Home page is showing

  // The one big Start / Stop button
  async function toggleAutomation() {
    if (automationRunning) {
      engine.stop()
      setNativeRunning(false)
      setAutomationRunning(false)
      setKeepAlive(false)
      localStorage.setItem('ab-auto-run', '0')
      return
    }
    // No token, no automation: show the "buy tokens" pop-up instead of starting.
    if (!tokensActive()) {
      window.dispatchEvent(new Event('ab-need-tokens'))
      return
    }
    // Advanced mode needs the accessibility service. Show the setup guide instead of starting.
    if (isNative() && loadConfig().mode === 'Advanced' && !(await ussdServiceEnabled())) {
      window.dispatchEvent(new Event('ab-need-setup'))
      return
    }
        await txReady
    await importNative() // so payments the background engine paused are counted
    const waiting = engine.pausedCount()
    let choice = 'process'
    if (waiting > 0) {
      choice = await askChoice({
        title: 'Before we start',
        message: `${waiting} payment${waiting === 1 ? '' : 's'} arrived while automation was off. Handle ${waiting === 1 ? 'it' : 'them'} now, or leave ${waiting === 1 ? 'it' : 'them'} out and only take new payments from here?`,
        choices: [
          { id: 'cancel', label: "Don't start", kind: 'text' },
          { id: 'skip', label: 'Leave them out', kind: 'text' },
          { id: 'process', label: 'Handle them now', kind: 'primary' },
        ],
      })
      if (choice !== 'process' && choice !== 'skip') return
    }
    setKeepAlive(true)
    engine.start()
    setNativeRunning(true)
    setAutomationRunning(true)
    localStorage.setItem('ab-auto-run', '1')
    if (waiting > 0) {
      engine.releasePaused(choice) // the app's own rows only; native rows are skipped
      if (isNative()) {
        try { await AutoBingwa.nativeResumePaused({ choice }) } catch (e) { console.error('AB resume paused', e) }
      }
    }
  }

// If automation was running when the app closed, start it again on reopen,
// but only when everything it needs is ready.
useEffect(() => {
  (async () => {
    await txReady
    const wasRunning = localStorage.getItem('ab-auto-run') === '1'
    if (wasRunning && tokensActive()) {
      if (isNative() && loadConfig().mode === 'Advanced' && !(await ussdServiceEnabled())) {
        engine.stop()
        setNativeRunning(false)
        setKeepAlive(false)
        localStorage.setItem('ab-auto-run', '0')
        notifyAccessibilityOff()
        window.dispatchEvent(new Event('ab-need-setup'))
        return
      }
      setKeepAlive(true)
      engine.start()
      setNativeRunning(true)
      setAutomationRunning(true)
    } else {
      engine.stop()
      setNativeRunning(false)
      setKeepAlive(false)
      localStorage.setItem('ab-auto-run', '0')
    }
  })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [])
  // While automation runs: keep the engine on, release anything Paused by mistake
  useEffect(() => {
    if (!automationRunning) return
    let n = 0
    const t = setInterval(() => {
      if (!engine.isRunning()) engine.start()
      if (engine.pausedCount() > 0) engine.releasePaused('process')
      if (isNative() && n++ % 10 === 0) AutoBingwa.nativeResumePaused({ choice: 'process' }).catch(() => {})
    }, 1000)
    return () => clearInterval(t)
  }, [automationRunning])

  // Heartbeat: tells the Android service the web engine is alive (watchdog wakes the app if it stops)
  useEffect(() => {
    if (!automationRunning) return
    heartbeat()
    const t = setInterval(heartbeat, 5000)
    return () => clearInterval(t)
  }, [automationRunning])
    // Watch the accessibility service while automation runs; alert if it gets switched off
  useEffect(() => {
    if (!isNative() || !automationRunning) return undefined
    let alerted = false
    let resumeHandle = null

    const check = async () => {
      if (loadConfig().mode !== 'Advanced') return
      const on = await ussdServiceEnabled()
      if (!on && !alerted) { alerted = true; notifyAccessibilityOff() }
      if (on && alerted) { alerted = false; clearAccessibilityAlert() }
    }

    check()
    const t = setInterval(check, 15000)
    CapApp.addListener('resume', check).then(h => { resumeHandle = h }).catch(() => {})
    return () => {
      clearInterval(t)
      if (resumeHandle) resumeHandle.remove()
    }
  }, [automationRunning])

  // Tapping the notification opens the setup guide
  useEffect(() => {
    if (!isNative()) return undefined
    let handle = null
    LocalNotifications.addListener('localNotificationActionPerformed', (e) => {
      if (e.notification?.extra?.type === 'ussd-access-off') {
        window.dispatchEvent(new Event('ab-need-setup'))
      }
    }).then(h => { handle = h }).catch(() => {})
    return () => { if (handle) handle.remove() }
  }, [])
   // Portal remote control: the web portal's Start/Stop commands arrive as 'ab-remote' events
   useEffect(() => {
     const h = (e) => {
       const t = e.detail && e.detail.type
       if (t === 'start' && !automationRunning) toggleAutomation()
       if (t === 'stop' && automationRunning) toggleAutomation()
     }
     window.addEventListener('ab-remote', h)
     return () => window.removeEventListener('ab-remote', h)
     // eslint-disable-next-line react-hooks/exhaustive-deps
   }, [automationRunning])
  function changeMode(id) {
    setMode(id)
    saveMode(id)
    setModeOpen(false)
  }
  async function logout() {
    const ok = await confirmDialog('You will need to sign in again to use the app.', {
      title: 'Sign out?',
      confirmLabel: 'Sign out',
      danger: true,
    })
    if (!ok) return
    if (automationRunning) {
      engine.stop()
      setNativeRunning(false)
      setAutomationRunning(false)
      setKeepAlive(false)
      localStorage.setItem('ab-auto-run', '0')
    }
    setMenuOpen(false)
    try {
      await signOutUser()
    } catch (e) {
      console.error('AB sign out', e)
    }
  }
  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 60000)
    return () => clearInterval(timer)
  }, [])
  
  // Ties this agent to the referral code they signed up with. Runs when the app opens
  // and again when the internet comes back. Silent: a failure here is never shown.
  // Sitelink: pick up paid store orders and dial them, on any page
  useEffect(() => {
    const stop = startSitelinkDelivery()
    return () => { if (typeof stop === 'function') stop() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
 
  // Connect follows automation: online while it runs, offline the moment it stops
  useEffect(() => {
    setConnectRunning(automationRunning)
  }, [automationRunning])
  // Phone back button: the base layer. Open pop-ups and sub-screens answer first (see useBack.js).
  useBackHandler(() => {
    if (menuOpen) { setMenuOpen(false); return }
    if (modeOpen) { setModeOpen(false); return }
    if (activePage !== 'Home') { setActivePage('Home'); return }
    // On Home: send the app to the background instead of closing it, so automation keeps running
    if (isNative()) CapApp.minimizeApp().catch(() => {})
  })

  useEffect(() => {
    if (!isNative()) return undefined
    let handle = null
    CapApp.addListener('backButton', () => {
      runBack()
    }).then((h) => { handle = h }).catch(() => {})
    return () => { if (handle) handle.remove() }
  }, [])
  // A successful purchase teaches its menu path (see engine/index.js). Saved here so the offers list stays in sync.
  useEffect(() => {
    const learned = (e) => {
      const d = e.detail || {}
      setMyOffers(p => p.map(o =>
        String(o.id) === String(d.offerId) && !(o.sig && o.sig.complete)
          ? { ...o, sig: d.sig, sigLearned: true, sigEnabled: true, sigAuto: true, updated: new Date().toLocaleString() }
          : o))
    }
    window.addEventListener('ab-offer-learned', learned)
    return () => window.removeEventListener('ab-offer-learned', learned)
  }, [])

  const transactions = initialTransactions.filter(transaction =>
    filter === 'All' || transaction.status === filter
  )

if (!onboarded) return (
  <div className={`app ${light ? 'light' : 'dark'}`}>
    <Onboarding
      onDone={() => {
        setOnboarded(true)
        // No active token: go straight to Buy Tokens. Otherwise open Home.
        setActivePage(tokensActive() ? 'Home' : 'Tokens')
      }}
    />
  </div>
)

  return (
    <div className={`app ${light ? 'light' : 'dark'} ${NAV_PAGES.includes(activePage) ? 'has-nav' : ''}`}>
      {menuOpen && (
        <button
          className="menu-backdrop"
          aria-label="Close menu"
          onClick={() => setMenuOpen(false)}
        />
      )}

      <aside className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
        <div className="brand">
<div className={`brand-mark ${automationRunning ? 'live' : ''}`}>{BRAND_ICONS[BRAND]}</div>
          <div>
            <strong>AUTOBINGWA</strong>
            <small>USSD Automation</small>
          </div>
          <button className="close-menu" onClick={() => setMenuOpen(false)}>×</button>
        </div>

         <nav className="navigation">
          {navigation.map((item, index) => (
            <button
              key={item}
              className={`nav-item ${activePage === item ? 'active' : ''}`}
              onClick={() => {
                setActivePage(item)
                setMenuOpen(false)
              }}
            >
              <span className={`icon ic-${ICON_COLORS[item]}`}>{navIcons[index]}</span>
              <span>{LABELS[item] || item}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-pinned">
          {PINNED.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${activePage === item.name ? 'active' : ''}`}
              onClick={() => {
                setActivePage(item.name)
                setMenuOpen(false)
              }}
            >
              <span className={`icon ic-${ICON_COLORS[item.name]}`}>{item.icon}</span>
              <span>{item.name}</span>
            </button>
          ))}

          <div className="sidebar-foot">
            <div className="sidebar-status">
              <strong>USSD Running</strong>
              <span className={`ussd-state ${automationRunning ? 'live' : 'stopped'}`}>
                {automationRunning ? 'LIVE' : 'STOPPED'}
              </span>
            </div>
            <button className="logout-btn" onClick={logout} aria-label="Sign out" title="Sign out">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" />
                <path d="M16 8l4 4-4 4" />
                <path d="M20 12H9" />
              </svg>
              <span>SIGN OUT</span>
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        
        <header className="topbar">
          <button
            className="menu-button"
            onClick={() => setMenuOpen(true)}
            aria-label="Open navigation"
          >
            ☰
          </button>

          {activePage === 'Home' && homeScreen === 'home' && (<>
         <div className="greeting">
  <div className="greet-line">
    <em className="greet-hi">{greetingFor(clock)},</em>
    <b className="greet-name">{(firstNameOf(profile.fullName) || 'User').toUpperCase()}</b>
  </div>
</div>
          <div className="topbar-actions">
            <span className="profile-icon">
              {profile.photo ? <img className="profile-photo" src={profile.photo} alt="" /> : '♙'}
            </span>
 
          </div>
          </>)}
        </header>

        {activePage === 'Home' ? (
          <>
            <HomePage
              automationRunning={automationRunning}
              onToggleAutomation={toggleAutomation}
              offers={offers}
              onOpenTokens={() => setActivePage('Tokens')}
              onOpenAnalytics={() => setActivePage('Analytics')}
                            onOpenQuickDial={() => setActivePage('QuickDial')}
              onScreenChange={setHomeScreen}
            />
          </>
        ) : activePage === 'OldHome' ? (
          <>
            <section className="balances-section">
              <div className="section-heading">
                <h2>Balances</h2>
                <button className="text-button" onClick={() => setShowBalances(!showBalances)}>
                  {showBalances ? 'Hide values' : 'Show values'}
                </button>
              </div>

              <div className="balance-grid">
                <article className="balance-card airtime">
                  <span className="card-symbol">▯</span>
                  <strong>{showBalances ? 'KES 11,274.24' : 'KES ••••••'}</strong>
                  <span>Balance</span>
                </article>

                <article className="balance-card used">
                  <span className="card-symbol">◷</span>
                  <strong>{showBalances ? 'KES 286.00' : 'KES ••••••'}</strong>
                  <span>Used</span>
                </article>

                <article className="balance-card tokens">
                  <span className="card-symbol">▤</span>
                  <strong>2w 6d</strong>
                  <span>Tokens</span>
                </article>
              </div>
            </section>

            <section className="panel overview">
              <div className="section-heading"><h2>Overview</h2></div>
              <div className="stats-grid">
                <div className="stat completed"><strong>155</strong><span>Successful</span></div>
                <div className="stat pending"><strong>0</strong><span>Pending</span></div>
                <div className="stat scheduled"><strong>0</strong><span>Scheduled</span></div>
                <div className="stat failed"><strong>0</strong><span>Failed</span></div>
              </div>
            </section>

            <section className="panel commissions">
              <div className="section-heading">
                <h2>Daily commissions</h2>
                <span className="muted">Last 7 days</span>
              </div>
              <CommissionChart />
            </section>

            <section className="panel recent">
              <div className="section-heading">
                <h2>Recent transactions</h2>
                <button className="text-button" onClick={() => setActivePage('Transactions')}>View all</button>
              </div>

              <div className="filters">
                {['All', 'Completed', 'Pending', 'Failed', 'Scheduled', 'Unmatched', 'Sitelink'].map(item => (
                  <button
                    key={item}
                    className={`filter-chip ${filter === item ? 'selected' : ''}`}
                    onClick={() => setFilter(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>

              <div className="transactions">
                {transactions.length ? transactions.slice(0, 3).map(transaction => (
                  <article className="transaction" key={transaction.id}>
                    <div className="avatar">{transaction.initials}</div>
                    <div className="transaction-info">
                      <strong>{transaction.name}</strong>
                      <span>{transaction.phone}</span>
                    </div>
                    <div className="transaction-result">
                      <strong className="completed-text">{transaction.status}</strong>
                      <span>{transaction.time}</span>
                    </div>
                  </article>
                )) : (
                  <p className="empty-state">No {filter.toLowerCase()} transactions in this demo.</p>
                )}
              </div>
            </section>

            <div className="automation-actions">
              <button
                className="stop-button"
                onClick={() => setAutomationRunning(false)}
                disabled={!automationRunning}
              >
                ■ Stop automation
              </button>
              <button
                className="start-button"
                onClick={() => setAutomationRunning(true)}
                disabled={automationRunning}
              >
                ▶ Start automation
              </button>
            </div>

            <p className="demo-note">
              Prototype only: these controls do not dial USSD or process real M-Pesa messages.
            </p>
          </>
        ) : activePage === 'Analytics' ? (
          <AnalyticsScreen />
        ) : activePage === 'Smart Data Plans' ? (
          <SmartPlans owned={myOffers} onDownload={saveOffer} />
        ) : activePage === 'Signature' ? (
          <Signature owned={myOffers} onDownload={saveOffer} />
        ) : activePage === 'Offers' ? (
          <Offers offers={myOffers} onSave={saveOffer} onDelete={deleteOffer} />
        ) : activePage === 'QuickDial' ? (
          <section className="panel">
            <QuickDialPage
              offers={offers}
              onBack={() => setActivePage('Home')}
              onOpenOffers={() => setActivePage('Offers')}
            />
          </section>
        ) : activePage === 'Autorenewal' ? (
          <section className="panel fit fit-md">
            <AutoRenewalPage
              offers={offers.filter(offer => offer.enabled)}
              onBack={() => setActivePage('Home')}
            />
          </section>
        ) : activePage === 'Tokens' ? (
          <section className="panel">
            <TokensPage onBack={() => setActivePage('Home')} />
          </section>
             ) : activePage === 'SMS Customers' ? (
          <section className="panel">
            <SmsCustomersPage onBack={() => setActivePage('Home')} />
          </section>
    ) : activePage === 'Client Management' ? (
          <section className="panel">
            <ClientsPage onBack={() => setActivePage('Home')} />
          </section>
        ) : activePage === 'Contacts' ? (
          <section className="panel">
            <ContactsPage onBack={() => setActivePage('Home')} />
          </section>
        ) : activePage === 'Auto Replies' ? (
          <section className="panel fit fit-replies">
     <AutoRepliesPage onBack={() => setActivePage('Home')} onBuySms={() => setActivePage('SMS Customers')} />
          </section>
        ) : activePage === 'Autobingwa Connect' ? (
          <section className="panel fit fit-md">
            <ConnectPage onBack={() => setActivePage('Home')} onScan={() => setActivePage('Home')} />
          </section>
        ) : activePage === 'Fallback Plans' ? (
          <section className="panel fit fit-fallback">
            <FallbackPage offers={offers} onBack={() => setActivePage('Home')} />
          </section>
        ) : activePage === 'Referrals' ? (
          <section className="panel">
            <ReferralDashboard />
          </section>
        ) : activePage === 'Sitelink' ? (
          <section className="panel">
            <Sitelink
              offers={offers}
              onBack={() => setActivePage('Home')}
              onOpenOffers={() => setActivePage('Offers')}
            />
          </section>
        ) : activePage === 'Phone Setup' ? (
          <section className="panel">
            <PhoneSetupPage onBack={() => setActivePage('Home')} />
          </section>
                  ) : activePage === 'Help & Support' ? (
          <section className="panel">
            <SupportPage onBack={() => setActivePage('Home')} />
          </section>
        ) : activePage === 'Updates' ? (
          <section className="panel">
            <UpdatesPage onBack={() => setActivePage('Home')} />
          </section>
        ) : activePage === 'Settings' ? (
          <section className="panel">
            <SettingsPage
              onBack={() => setActivePage('Home')}
              onProfileChange={setProfile}
              onModeChange={setMode}
              light={light}
              onToggleTheme={() => setLight(!light)}
            />
          </section>
        ) : (
          <section className="panel placeholder-page">
            <div className="placeholder-icon">◇</div>
            <h1>{activePage}</h1>
            <p>This dashboard section will be built in a later stage.</p>
            <button className="primary-button" onClick={() => setActivePage('Home')}>
              ← Back to Home
            </button>
          </section>
        )}
      </main>
      {NAV_PAGES.includes(activePage) && (
        <BottomNav
          active={activePage.toLowerCase()}
          onHome={() => setActivePage('Home')}
          onOffers={() => setActivePage('Offers')}
          onAnalytics={() => setActivePage('Analytics')}
          onSettings={() => setActivePage('Settings')}
          onHelp={() => setActivePage('Help & Support')}
        />
      )}
         <Toaster />
         <DialogHost />
         <PortalSync />
         <UpdatePrompt />
                  <ReminderHost />
      <TokenGate hidden={activePage === 'Tokens'} onBuy={() => setActivePage('Tokens')} />
      {modeOpen && (
        <ModeDialog mode={mode} onSelect={changeMode} onClose={() => setModeOpen(false)} />
      )}
    </div>
  )
}

export default App