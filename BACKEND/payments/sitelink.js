import crypto from 'crypto'
import rateLimit from 'express-rate-limit'
import { storePage, notFoundPage } from './sitelinkPage.js'
import path from 'path'
import { fileURLToPath } from 'url'
const HERE = path.dirname(fileURLToPath(import.meta.url))

const DOMAIN = process.env.SITELINK_DOMAIN || 'autobingwaapp.co.ke'
const FEE_PCT = Math.min(50, Math.max(0, Number(process.env.SITELINK_FEE_PERCENT) || 0))
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,19}$/
// Every first path segment the server already uses, plus names that would confuse customers
const RESERVED = new Set(['admin', 'api', 'app', 'login', 'signup', 'support', 'help', 'store', 'shop',
  'settings', 'www', 'autobingwa', 'offers', 'privacy', 'terms', 'portal', 'device', 'connect',
  'tokens', 'pay', 's', 'sitelink', 'static', 'assets'])
const EAT = 3 * 3600000, DAY = 86400000, MIN = 60000
const dayStart = (back) => new Date(Math.floor((Date.now() + EAT) / DAY) * DAY - EAT - back * DAY)
const str = (v, max = 500) => String(v ?? '').slice(0, max)
const local = (p) => (p ? '0' + String(p).slice(3) : '')
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')
const firstWord = (n) => {
  const w = String(n).trim().split(/\s+/)[0] || ''
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
}
const FAIL = { error: 'Something went wrong. Try again.' }
// Orders whose money reached the till. The agent is owed these whether or not the offer was delivered.
const PAID_STATES = "('paid','delivering','delivered','failed')"

function payoutError(mode, num) {
  if (mode !== 'till' && mode !== 'phone') return 'Choose where your sales are paid: a till or an M-Pesa number.'
  if (mode === 'till') return /^\d{5,7}$/.test(num) ? '' : 'A till number has 5 to 7 digits.'
  return /^(07|01)\d{8}$/.test(num) ? '' : 'Enter an M-Pesa number like 0712 345 678.'
}

export async function initSitelinkTables(pool) {
  // One-time cleanup: the first version tied stores to a Connect phone (device_id).
  // The app was never wired to it, so no real stores exist. Start fresh with the new layout.
const hasTable = await pool.query("SELECT 1 FROM information_schema.tables WHERE table_name='sitelinks'")
const hasUserId = await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name='sitelinks' AND column_name='user_id'")
if (hasTable.rowCount && !hasUserId.rowCount) {
  await pool.query('DROP TABLE IF EXISTS sitelink_orders, sitelink_offers, sitelink_payouts, sitelinks, sitelink_usernames')
}

  await pool.query(`CREATE TABLE IF NOT EXISTS sitelinks (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE, username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
    payout_mode TEXT NOT NULL, payout_number TEXT NOT NULL, is_open BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  // Rows here are never deleted, so a username can never be handed to someone else
  await pool.query(`CREATE TABLE IF NOT EXISTS sitelink_usernames (
    username TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query(`CREATE TABLE IF NOT EXISTS sitelink_offers (
    sitelink_id TEXT NOT NULL, offer_id TEXT NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Data',
    price INT NOT NULL, ussd TEXT NOT NULL, pos INT NOT NULL DEFAULT 0, PRIMARY KEY (sitelink_id, offer_id))`)
  await pool.query(`CREATE TABLE IF NOT EXISTS sitelink_orders (
    id TEXT PRIMARY KEY, sitelink_id TEXT NOT NULL,
    offer_id TEXT NOT NULL, offer_name TEXT NOT NULL, ussd TEXT NOT NULL,
    price INT NOT NULL, fee INT NOT NULL DEFAULT 0,
    customer_name TEXT NOT NULL, payer_phone TEXT NOT NULL, recipient_phone TEXT NOT NULL,
    checkout_id TEXT UNIQUE, receipt TEXT, status TEXT NOT NULL DEFAULT 'pending', message TEXT,
    payout_id TEXT, paid_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query('CREATE INDEX IF NOT EXISTS sitelink_orders_store ON sitelink_orders (sitelink_id, created_at DESC)')
  await pool.query('CREATE INDEX IF NOT EXISTS sitelink_orders_status ON sitelink_orders (status, created_at)')
  await pool.query(`CREATE TABLE IF NOT EXISTS sitelink_payouts (
    id TEXT PRIMARY KEY, sitelink_id TEXT NOT NULL, amount INT NOT NULL, orders INT NOT NULL,
    mode TEXT, number TEXT, reference TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query('ALTER TABLE sitelinks ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ')
  await pool.query('ALTER TABLE sitelink_orders ADD COLUMN IF NOT EXISTS queued_at TIMESTAMPTZ')
  await pool.query('ALTER TABLE sitelink_orders ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ')
}

export function mountSitelinkRoutes(ctx) {
  const { app, pool, sbAdmin, requireAdmin, daraja, stamp, password, normalizePhone,
    normUssd, ussdError, cfg } = ctx
  const { SHORTCODE, TILL_NUMBER, LIVE, CALLBACK_BASE, CALLBACK_SECRET } = cfg

  const agentLimit = rateLimit({ windowMs: MIN, max: 120, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => sha(req.headers.authorization || 'none') })
  // Limited per store and per order, not per IP: behind the website every customer arrives from the same address
  const pubLimit = rateLimit({ windowMs: MIN, max: 600, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => 'p:' + String(req.params.username || req.params.id || 'none') })
  const orderLimit = rateLimit({ windowMs: 10 * MIN, max: 40, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => 'o:' + String((req.body && req.body.username) || 'none'),
    message: { error: 'Too many attempts. Wait a few minutes and try again.' } })

  // The agent is whoever is signed in to the app. Nothing to do with Connect.
  async function requireAgent(req, res, next) {
    try {
      if (!sbAdmin) return res.status(503).json({ error: 'Not configured yet.' })
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
      if (!token) return res.status(401).json({ error: 'Sign in first.' })
      const { data, error } = await sbAdmin.auth.getUser(token)
      if (error || !data || !data.user) return res.status(401).json({ error: 'Sign in again.' })
      req.agent = data.user
      next()
    } catch (e) {
      console.error('requireAgent', e)
      res.status(401).json({ error: 'Sign in again.' })
    }
  }

  const getStore = async (userId) => (await pool.query('SELECT * FROM sitelinks WHERE user_id=$1', [String(userId)])).rows[0]
  const openState = (s) => (s.is_open ? { status: 'open', reason: '' } : { status: 'closed', reason: 'paused' })

  /* ---------- agent side (signed in to the app) ---------- */

  function cleanDetails(b, creating) {
    const out = {}
    if (creating || b.name !== undefined) {
      const n = str(b.name, 40).trim()
      if (n.length < 2) return { error: 'Enter your store name.' }
      out.name = n
    }
    if (creating) {
      const u = String(b.username || '').toLowerCase()
      if (!USERNAME_RE.test(u)) return { error: 'Use 3 to 20 characters: letters, numbers, - or _.' }
      if (RESERVED.has(u)) return { error: 'That name is reserved. Try another.' }
      out.username = u
    }
    if (creating || b.tagline !== undefined) out.tagline = str(b.tagline, 60).trim()
    if (creating || b.phone !== undefined) {
      const raw = str(b.phone, 20).trim()
      if (raw) {
        const p = normalizePhone(raw)
        if (!p) return { error: 'Enter a valid contact number, for example 0712 345 678.' }
        out.phone = p
      } else out.phone = ''
    }
    if (creating || b.payout !== undefined) {
      const po = b.payout || {}
      const num = String(po.number || '').replace(/\s+/g, '')
      const err = payoutError(po.mode, num)
      if (err) return { error: err }
      out.payout_mode = po.mode
      out.payout_number = num
    }
    if (b.open !== undefined) out.is_open = !!b.open
    return out
  }

  app.get('/sitelink/username/:name', agentLimit, requireAgent, async (req, res) => {
    try {
      const u = String(req.params.name || '').toLowerCase()
      if (!USERNAME_RE.test(u)) return res.json({ available: false, error: 'Use 3 to 20 characters: letters, numbers, - or _.' })
      if (RESERVED.has(u)) return res.json({ available: false, error: 'That name is reserved. Try another.' })
      const r = await pool.query('SELECT user_id FROM sitelink_usernames WHERE username=$1', [u])
      if (r.rows[0] && r.rows[0].user_id !== String(req.agent.id))
        return res.json({ available: false, error: 'That username is already taken. Pick another one.' })
      res.json({ available: true })
    } catch (e) { console.error('sitelink username', e); res.status(500).json(FAIL) }
  })

  app.get('/sitelink/me', agentLimit, requireAgent, async (req, res) => {
    try {
      const s = await getStore(req.agent.id)
      if (!s) return res.json({ store: null })
      const offers = (await pool.query('SELECT offer_id AS id, name, category, price FROM sitelink_offers WHERE sitelink_id=$1 ORDER BY pos', [s.id])).rows
      const st = openState(s)
      res.json({
        store: { username: s.username, name: s.name, tagline: s.tagline, phone: local(s.phone), open: s.is_open,
          payout: { mode: s.payout_mode, number: s.payout_number }, link: 'https://' + DOMAIN + '/' + s.username },
        offers, status: st.status, reason: st.reason })
    } catch (e) { console.error('sitelink me', e); res.status(500).json(FAIL) }
  })

  app.post('/sitelink', agentLimit, requireAgent, async (req, res) => {
    const c = await pool.connect()
    try {
      const v = cleanDetails(req.body || {}, true)
      if (v.error) return res.status(400).json({ error: v.error })
      const userId = String(req.agent.id)
      await c.query('BEGIN')
      if ((await c.query('SELECT 1 FROM sitelinks WHERE user_id=$1', [userId])).rowCount) {
        await c.query('ROLLBACK')
        return res.status(409).json({ error: 'You already have a store.' })
      }
      const claim = await c.query('INSERT INTO sitelink_usernames (username, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [v.username, userId])
      if (!claim.rowCount) {
        await c.query('ROLLBACK')
        return res.status(409).json({ error: 'That username is already taken. Pick another one.' })
      }
      const id = crypto.randomUUID()
      await c.query(
        'INSERT INTO sitelinks (id, user_id, username, name, tagline, phone, payout_mode, payout_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, userId, v.username, v.name, v.tagline, v.phone, v.payout_mode, v.payout_number])
      await c.query('COMMIT')
      res.json({ ok: true, id, link: 'https://' + DOMAIN + '/' + v.username })
    } catch (e) {
      try { await c.query('ROLLBACK') } catch { /* already rolled back */ }
      console.error('sitelink create', e)
      res.status(500).json(FAIL)
    } finally { c.release() }
  })

  // The username cannot be changed here, on purpose
  app.put('/sitelink', agentLimit, requireAgent, async (req, res) => {
    try {
      const v = cleanDetails(req.body || {}, false)
      if (v.error) return res.status(400).json({ error: v.error })
      const keys = Object.keys(v)
      if (!keys.length) return res.json({ ok: true })
      const set = keys.map((k, i) => k + '=$' + (i + 2)).join(',')
      const r = await pool.query('UPDATE sitelinks SET ' + set + ' WHERE user_id=$1', [String(req.agent.id), ...keys.map((k) => v[k])])
      if (!r.rowCount) return res.status(404).json({ error: 'Create your store first.' })
      res.json({ ok: true })
    } catch (e) { console.error('sitelink update', e); res.status(500).json(FAIL) }
  })

  // Replaces the store's offers with the list the app sends
  app.put('/sitelink/offers', agentLimit, requireAgent, async (req, res) => {
    const c = await pool.connect()
    try {
      const s = await getStore(req.agent.id)
      if (!s) return res.status(404).json({ error: 'Create your store first.' })
      const list = req.body && Array.isArray(req.body.offers) ? req.body.offers : null
      if (!list || list.length > 100) return res.status(400).json({ error: 'Send up to 100 offers.' })
      const seen = new Set(), rows = []
      for (const o of list) {
        const id = str(o && o.id, 64), name = str(o && o.name, 80).trim()
        const price = Math.round(Number(o && o.price)), ussd = normUssd(o && o.ussd)
        if (!id || !name || !(price > 0 && price <= 100000))
          return res.status(400).json({ error: 'Each offer needs a name and a price.' })
        const bad = ussdError(ussd)
        if (bad) return res.status(400).json({ error: '"' + name + '": ' + bad })
        if (seen.has(id)) continue
        seen.add(id)
        rows.push([s.id, id, name, str(o.category, 30) || 'Data', price, ussd, rows.length])
      }
      await c.query('BEGIN')
      await c.query('DELETE FROM sitelink_offers WHERE sitelink_id=$1', [s.id])
      for (const r of rows)
        await c.query('INSERT INTO sitelink_offers (sitelink_id, offer_id, name, category, price, ussd, pos) VALUES ($1,$2,$3,$4,$5,$6,$7)', r)
      await c.query('COMMIT')
      res.json({ ok: true, count: rows.length })
    } catch (e) {
      try { await c.query('ROLLBACK') } catch { /* ignore */ }
      console.error('sitelink offers', e)
      res.status(500).json(FAIL)
    } finally { c.release() }
  })

  // Online Purchases: every order the customer actually paid for
  app.get('/sitelink/orders', agentLimit, requireAgent, async (req, res) => {
    try {
      const s = await getStore(req.agent.id)
      if (!s) return res.json({ orders: [] })
      const range = String(req.query.range || '30d')
      let from = dayStart(29), to = new Date(Date.now() + DAY)
      if (range === 'today') from = dayStart(0)
      else if (range === 'yesterday') { from = dayStart(1); to = dayStart(0) }
      else if (range === '7d') from = dayStart(6)
      const r = await pool.query(
        `SELECT id, customer_name, payer_phone, recipient_phone, offer_name, price, status, message, created_at
         FROM sitelink_orders WHERE sitelink_id=$1 AND status NOT IN ('pending','cancelled')
         AND created_at >= $2 AND created_at < $3 ORDER BY created_at DESC LIMIT 500`, [s.id, from.toISOString(), to.toISOString()])
      res.json({ orders: r.rows.map((o) => ({
        id: o.id, name: o.customer_name, phone: local(o.payer_phone),
        to: o.recipient_phone !== o.payer_phone ? local(o.recipient_phone) : '',
        offer: o.offer_name, price: o.price, status: o.status, message: o.message || '',
        at: new Date(o.created_at).getTime() })) })
    } catch (e) { console.error('sitelink orders', e); res.status(500).json(FAIL) }
  })
  // The seller's app was heard from
  const seen = (id) => pool.query('UPDATE sitelinks SET seen_at=now() WHERE id=$1', [id])

  // Paid orders that an offline seller never picked up leave the automatic queue
  const expireOffline = () => pool.query(
    `UPDATE sitelink_orders o SET status='failed', message='The seller was offline.'
     FROM sitelinks s
     WHERE s.id=o.sitelink_id AND o.status='paid'
       AND COALESCE(o.queued_at, o.paid_at) < now() - interval '3 minutes'
       AND (s.seen_at IS NULL OR s.seen_at < now() - interval '2 minutes')
       AND NOT EXISTS (SELECT 1 FROM sitelink_orders d WHERE d.sitelink_id=s.id
                       AND d.status='delivering' AND d.claimed_at > now() - interval '12 minutes')`)
  /* ---------- delivery: the app picks up paid orders and dials them ---------- */

  // The app calls this while it is running. Each paid order is handed out once.
  app.get('/sitelink/queue', agentLimit, requireAgent, async (req, res) => {
    try {
      const s = await getStore(req.agent.id)
      if (!s) return res.json({ jobs: [] })
      await expireOffline() // first, so an old order is never dialed after the buyer was told it failed
      await seen(s.id)
      const r = await pool.query(
        `UPDATE sitelink_orders SET status='delivering', claimed_at=now()
         WHERE id IN (SELECT id FROM sitelink_orders WHERE sitelink_id=$1 AND status='paid'
                      ORDER BY paid_at LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING id, offer_id, offer_name, ussd, price, recipient_phone, customer_name, paid_at`, [s.id])
      const jobs = r.rows.map((o) => ({
        id: o.id, offerId: o.offer_id, offer: o.offer_name, price: o.price, name: o.customer_name,
        phone: local(o.recipient_phone), ussd: o.ussd.replace(/AB/g, local(o.recipient_phone)) }))
      res.json({ jobs })
    } catch (e) { console.error('sitelink queue', e); res.status(500).json(FAIL) }
  })

  // The app reports how the dial went. ok:true can also be used to mark an order delivered by hand.
  app.post('/sitelink/orders/:id/result', agentLimit, requireAgent, async (req, res) => {
    try {
      const s = await getStore(req.agent.id)
      if (!s) return res.status(404).json({ error: 'Create your store first.' })
      await seen(s.id)
      const ok = !!(req.body && req.body.ok)
      const msg = str(req.body && req.body.msg, 300)
      const r = ok
        ? await pool.query("UPDATE sitelink_orders SET status='delivered', delivered_at=now(), message='' WHERE id=$1 AND sitelink_id=$2 AND status IN ('delivering','failed','review') RETURNING id", [req.params.id, s.id])
        : await pool.query("UPDATE sitelink_orders SET status='failed', message=$3 WHERE id=$1 AND sitelink_id=$2 AND status='delivering' RETURNING id", [req.params.id, s.id, msg || 'The phone could not complete the offer.'])
      if (!r.rowCount) return res.status(404).json({ error: 'That order cannot be updated.' })
      res.json({ ok: true })
    } catch (e) { console.error('sitelink result', e); res.status(500).json(FAIL) }
  })

  // Put a failed order back in the queue so the app dials it again
  app.post('/sitelink/orders/:id/retry', agentLimit, requireAgent, async (req, res) => {
    try {
      const s = await getStore(req.agent.id)
      if (!s) return res.status(404).json({ error: 'Create your store first.' })
      const r = await pool.query("UPDATE sitelink_orders SET status='paid', message='', queued_at=now() WHERE id=$1 AND sitelink_id=$2 AND status='failed' RETURNING id", [req.params.id, s.id])
      if (!r.rowCount) return res.status(404).json({ error: 'Only a failed order can be retried.' })
      res.json({ ok: true })
    } catch (e) { console.error('sitelink retry', e); res.status(500).json(FAIL) }
  })
  /* ---------- paying ---------- */

  async function markPaid(id, receipt) {
    await pool.query("UPDATE sitelink_orders SET status='paid', receipt=$2, paid_at=now() WHERE id=$1 AND status='pending'", [id, receipt || null])
  }

  // If the callback never arrived, ask Safaricom directly (after 40 seconds)
  async function checkOrder(o) {
    if (o.status !== 'pending' || !o.checkout_id) return o
    if (Date.now() - new Date(o.created_at).getTime() < 40000) return o
    const ts = stamp()
    const q = await daraja('/mpesa/stkpushquery/v1/query', {
      BusinessShortCode: SHORTCODE, Password: password(ts), Timestamp: ts, CheckoutRequestID: o.checkout_id })
    if (q.ResultCode === undefined) return o
    const code = Number(q.ResultCode)
    if (code === 0) await markPaid(o.id, o.checkout_id)
    else if (code !== 4999)
      await pool.query("UPDATE sitelink_orders SET status='cancelled', message=$2 WHERE id=$1 AND status='pending'",
        [o.id, code === 1032 ? 'You cancelled the payment.' : str(q.ResultDesc || 'The payment was not completed.', 200)])
    return (await pool.query('SELECT * FROM sitelink_orders WHERE id=$1', [o.id])).rows[0]
  }

  // Payments whose callback was lost are checked with Safaricom
  async function sweep() {
    const pend = (await pool.query("SELECT * FROM sitelink_orders WHERE status='pending' AND checkout_id IS NOT NULL AND created_at < now() - interval '90 seconds' AND created_at > now() - interval '30 minutes' ORDER BY created_at LIMIT 5")).rows
    for (const o of pend) { try { await checkOrder(o) } catch (e) { console.error('sitelink check', e.message) } }
  }
  setInterval(() => { sweep().catch((e) => console.error('sitelink sweep', e.message)) }, MIN)
  setInterval(() => { expireOffline().catch((e) => console.error('sitelink expire', e.message)) }, MIN)

  /* ---------- customer side (public) ---------- */

  async function loadStore(username) {
    const s = (await pool.query('SELECT * FROM sitelinks WHERE username=$1', [username])).rows[0]
    if (!s) return null
    const offers = (await pool.query('SELECT offer_id AS id, name, category, price FROM sitelink_offers WHERE sitelink_id=$1 ORDER BY pos', [s.id])).rows
    return { s, offers }
  }
  const publicData = (s, offers) => ({
    username: s.username, name: s.name, tagline: s.tagline, phone: s.phone,
    contactName: firstWord(s.name), ...openState(s), offers })
app.get('/s/logo.png', (req, res) => {
  res.set('Cache-Control', 'public, max-age=86400')
  res.sendFile(path.join(HERE, 'assets', 'sitelink-logo.png'), (err) => {
    if (err && !res.headersSent) res.status(404).end()
  })
})
  app.get('/s/api/store/:username', pubLimit, async (req, res) => {
    try {
      const st = await loadStore(String(req.params.username || '').toLowerCase())
      if (!st) return res.status(404).json({ error: 'Store not found.' })
      res.set('Cache-Control', 'no-store').json(publicData(st.s, st.offers))
    } catch (e) { console.error('sitelink store', e); res.status(500).json(FAIL) }
  })

  app.post('/s/api/order', orderLimit, async (req, res) => {
    try {
      const b = req.body || {}
      const st = await loadStore(String(b.username || '').toLowerCase())
      if (!st) return res.status(404).json({ error: 'Store not found.' })
      // The price and the USSD code come from the database, never from the customer
      const o = (await pool.query('SELECT * FROM sitelink_offers WHERE sitelink_id=$1 AND offer_id=$2', [st.s.id, str(b.offerId, 64)])).rows[0]
      if (!o) return res.status(404).json({ error: 'That offer is no longer in this store.' })
const name = 'M-Pesa customer' // the page no longer asks for a name
      const payer = normalizePhone(b.payerPhone)
      if (!payer) return res.status(400).json({ error: 'Enter a valid M-Pesa number, for example 0712 345 678.' })
      const recipient = b.forOther ? normalizePhone(b.recipientPhone) : payer
      if (!recipient) return res.status(400).json({ error: 'Enter a valid number to receive the offer.' })

      if (!st.s.is_open) return res.status(409).json({ error: 'This store is closed right now.' })

      const recent = await pool.query("SELECT count(*)::int AS n FROM sitelink_orders WHERE payer_phone=$1 AND created_at > now() - interval '10 minutes'", [payer])
      if (recent.rows[0].n >= 3) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' })

      // The order is recorded first, so money is never taken without a record
      const id = crypto.randomUUID()
      const fee = Math.round(o.price * FEE_PCT / 100)
      await pool.query(
        `INSERT INTO sitelink_orders (id, sitelink_id, offer_id, offer_name, ussd, price, fee, customer_name, payer_phone, recipient_phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, st.s.id, o.offer_id, o.name, o.ussd, o.price, fee, name, payer, recipient])

      const ts = stamp()
      const d = await daraja('/mpesa/stkpush/v1/processrequest', {
        BusinessShortCode: SHORTCODE, Password: password(ts), Timestamp: ts,
        TransactionType: LIVE ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
        Amount: o.price, PartyA: payer, PartyB: LIVE ? TILL_NUMBER : SHORTCODE, PhoneNumber: payer,
        CallBackURL: `${CALLBACK_BASE}/pay/sitelink/callback/${CALLBACK_SECRET}`,
        AccountReference: 'Sitelink', TransactionDesc: 'Sitelink' })
      if (d.ResponseCode !== '0') {
        console.error('sitelink stk refused', d)
        await pool.query("UPDATE sitelink_orders SET status='cancelled', message=$2 WHERE id=$1", [id, str(d.errorMessage || d.ResponseDescription, 200)])
        return res.status(502).json({ error: d.errorMessage || d.ResponseDescription || 'M-Pesa refused the request.' })
      }
      await pool.query('UPDATE sitelink_orders SET checkout_id=$2 WHERE id=$1', [id, d.CheckoutRequestID])
      res.json({ orderId: id })
    } catch (e) { console.error('sitelink order', e); res.status(500).json({ error: 'Could not start the payment.' }) }
  })

  app.get('/s/api/order/:id', pubLimit, async (req, res) => {
    try {
      if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.status(404).json({ error: 'Not found.' })
      const find = async () => (await pool.query('SELECT * FROM sitelink_orders WHERE id=$1', [req.params.id])).rows[0]
      let o = await find()
      if (!o) return res.status(404).json({ error: 'Not found.' })
      o = await checkOrder(o)
      if (o.status === 'paid') { await expireOffline(); o = await find() }
      // Picked up by the seller's phone, but no result for a long time
      const stalled = o.status === 'delivering' && (!o.claimed_at || Date.now() - new Date(o.claimed_at).getTime() > 6 * MIN)
      res.set('Cache-Control', 'no-store')
      res.json({ status: o.status, stalled, message: o.message || '', offer: o.offer_name, price: o.price, to: o.recipient_phone })
    } catch (e) { console.error('sitelink order status', e); res.status(500).json(FAIL) }
  })

  // Safaricom calls this (no login)
  app.post('/pay/sitelink/callback/:secret', async (req, res) => {
    res.json({ ResultCode: 0, ResultDesc: 'Accepted' }) // always answer Safaricom quickly
    if (req.params.secret !== CALLBACK_SECRET) return
    try {
      const cb = req.body && req.body.Body && req.body.Body.stkCallback
      if (!cb) return
      const o = (await pool.query('SELECT * FROM sitelink_orders WHERE checkout_id=$1', [cb.CheckoutRequestID])).rows[0]
      if (!o || o.status !== 'pending') return
      if (Number(cb.ResultCode) === 0) {
        const items = (cb.CallbackMetadata && cb.CallbackMetadata.Item) || []
        const get = (n) => (items.find((i) => i.Name === n) || {}).Value
        const receipt = String(get('MpesaReceiptNumber') || '')
        if (!receipt || Number(get('Amount')) < o.price) {
          await pool.query("UPDATE sitelink_orders SET status='review', receipt=$2, message='Payment amount did not match.' WHERE id=$1 AND status='pending'", [o.id, receipt || null])
          return
        }
        await markPaid(o.id, receipt)
      } else {
        await pool.query("UPDATE sitelink_orders SET status='cancelled', message=$2 WHERE id=$1 AND status='pending'",
          [o.id, Number(cb.ResultCode) === 1032 ? 'You cancelled the payment.' : str(cb.ResultDesc || 'The payment was not completed.', 200)])
      }
    } catch (e) { console.error('sitelink callback', e) }
  })

  /* ---------- admin: money owed to agents ---------- */

  // Everything the customer paid to the till is owed to the agent, delivered or not.
  // Only orders not yet covered by a payout are counted.
  app.get('/admin/sitelink/owed', requireAdmin, async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT s.id, s.username, s.name, s.payout_mode, s.payout_number,
                count(o.id)::int AS orders,
                COALESCE(sum(o.price),0)::int AS gross,
                COALESCE(sum(o.fee),0)::int AS fee,
                COALESCE(sum(o.price - o.fee),0)::int AS amount,
                (count(*) FILTER (WHERE o.status='failed'))::int AS undelivered,
                min(o.paid_at) AS first_at, max(o.paid_at) AS last_at
         FROM sitelinks s JOIN sitelink_orders o ON o.sitelink_id=s.id AND o.status IN ${PAID_STATES} AND o.payout_id IS NULL
         GROUP BY s.id ORDER BY amount DESC`)
      res.json({ stores: r.rows })
    } catch (e) { console.error('sitelink owed', e); res.status(500).json(FAIL) }
  })

  // The orders behind one agent's owed amount
  app.get('/admin/sitelink/owed/:id/orders', requireAdmin, async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT id, offer_name, price, fee, status, receipt, recipient_phone, paid_at
         FROM sitelink_orders WHERE sitelink_id=$1 AND status IN ${PAID_STATES} AND payout_id IS NULL
         ORDER BY paid_at DESC LIMIT 300`, [str(req.params.id, 64)])
      res.json({ orders: r.rows.map((o) => ({
        id: o.id, offer: o.offer_name, price: o.price, fee: o.fee, status: o.status,
        receipt: o.receipt || '', to: local(o.recipient_phone), paidAt: o.paid_at })) })
    } catch (e) { console.error('sitelink owed orders', e); res.status(500).json(FAIL) }
  })

  // Payments already recorded, newest first
  app.get('/admin/sitelink/payouts', requireAdmin, async (req, res) => {
    try {
      const r = await pool.query(
        `SELECT p.id, p.amount, p.orders, p.mode, p.number, p.reference, p.created_at, s.name, s.username
         FROM sitelink_payouts p LEFT JOIN sitelinks s ON s.id=p.sitelink_id
         ORDER BY p.created_at DESC LIMIT 100`)
      res.json({ payouts: r.rows })
    } catch (e) { console.error('sitelink payouts', e); res.status(500).json(FAIL) }
  })

  // Pay the agent by hand first, then record it here with the M-Pesa reference.
  // The page sends the amount and number it showed. If either changed since, nothing is recorded.
  app.post('/admin/sitelink/settle', requireAdmin, async (req, res) => {
    const c = await pool.connect()
    try {
      const b = req.body || {}
      const sid = str(b.sitelinkId, 64)
      const reference = str(b.reference, 20).trim().toUpperCase()
      const expAmount = Math.round(Number(b.amount))
      const expNumber = String(b.number || '').replace(/\s+/g, '')
      if (!/^[A-Z0-9]{8,12}$/.test(reference))
        return res.status(400).json({ error: 'Enter the M-Pesa reference of the payment you made, for example UKS1A2B3C4.' })
      await c.query('BEGIN')
      const dup = await c.query('SELECT 1 FROM sitelink_payouts WHERE reference=$1', [reference])
      if (dup.rowCount) { await c.query('ROLLBACK'); return res.status(409).json({ error: 'That M-Pesa reference was already recorded for a payout.' }) }
      const s = (await c.query('SELECT * FROM sitelinks WHERE id=$1', [sid])).rows[0]
      if (!s) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Store not found.' }) }
      const rows = (await c.query(`SELECT id, price, fee FROM sitelink_orders WHERE sitelink_id=$1 AND status IN ${PAID_STATES} AND payout_id IS NULL FOR UPDATE`, [sid])).rows
      if (!rows.length) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Nothing is owed to this store.' }) }
      const amount = rows.reduce((t, r) => t + r.price - r.fee, 0)
      if (amount !== expAmount || String(s.payout_number).replace(/\s+/g, '') !== expNumber) {
        await c.query('ROLLBACK')
        return res.status(409).json({ error: 'The amount or the payout details changed since you opened this page. Refresh and check again before paying.' })
      }
      const pid = crypto.randomUUID()
      await c.query('INSERT INTO sitelink_payouts (id, sitelink_id, amount, orders, mode, number, reference) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [pid, sid, amount, rows.length, s.payout_mode, s.payout_number, reference])
      await c.query('UPDATE sitelink_orders SET payout_id=$1 WHERE id = ANY($2::text[])', [pid, rows.map((r) => r.id)])
      await c.query('COMMIT')
      res.json({ ok: true, amount, orders: rows.length })
    } catch (e) {
      try { await c.query('ROLLBACK') } catch { /* ignore */ }
      console.error('sitelink settle', e)
      res.status(500).json(FAIL)
    } finally { c.release() }
  })
  /* ---------- the public page: autobingwaapp.co.ke/<username> ---------- */
  // Keep this last. It catches any single-word path that no other route used.
  app.get('/:username', async (req, res) => {
    try {
      const u = String(req.params.username || '').toLowerCase()
      if (!USERNAME_RE.test(u) || RESERVED.has(u)) return res.status(404).type('html').send(notFoundPage())
      const st = await loadStore(u)
      if (!st) return res.status(404).type('html').send(notFoundPage())
      res.set('Cache-Control', 'no-store').type('html').send(storePage(publicData(st.s, st.offers)))
    } catch (e) { console.error('sitelink page', e); res.status(500).type('html').send(notFoundPage()) }
  })
}