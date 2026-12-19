import rateLimit from 'express-rate-limit'
import crypto from 'crypto'

const {
  ONFON_URL = 'https://api.onfonmedia.co.ke/v1/sms/SendBulkSMS',
  ONFON_ACCESS_KEY, ONFON_CLIENT_ID, ONFON_API_KEY,
  SMS_SHARED_SENDER = 'HYBRIX-PRIM',
} = process.env

const RATE_CENTS = 40        // KES 0.40 per SMS
const MIN_BUY = 100
const MAX_BUY = 100000
const OWN_SENDER_FEE = 7000
const OPT_OUT_LEN = 10       // keep the same as the app
const MAX_TO = 100000
const MAX_SYNC = 10000       // up to this many are sent while the customer waits; more are sent in the background
const CHUNK_START = 200      // numbers per Onfon request at first; shrinks if Onfon refuses
const NAME_OK = /^[A-Z0-9]{3,11}$/

const costFor = (n) => Math.ceil((n * RATE_CENTS) / 100)
const str = (v, max = 500) => String(v ?? '').slice(0, max)
const cleanPhone = (raw) => {
  const m = String(raw).replace(/\D/g, '').match(/^(?:254|0)?([17]\d{8})$/)
  return m ? '254' + m[1] : null
}
function smsParts(text) {
  if (!text) return 0
  const len = text.length + OPT_OUT_LEN
  const uni = /[^\x00-\x7F]/.test(text)
  const one = uni ? 70 : 160
  const multi = uni ? 67 : 153
  return len <= one ? 1 : Math.ceil(len / multi)
}

export async function initSmsTables(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS sms_wallets (
    device_id TEXT PRIMARY KEY, credit INT NOT NULL DEFAULT 0 CHECK (credit >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query(`CREATE TABLE IF NOT EXISTS sms_payments (
    id TEXT PRIMARY KEY, device_id TEXT NOT NULL, kind TEXT NOT NULL, phone TEXT NOT NULL,
    amount INT NOT NULL, sms INT NOT NULL DEFAULT 0, payload JSONB, checkout_id TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending', receipt TEXT, message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query(`CREATE TABLE IF NOT EXISTS sms_sends (
    id BIGSERIAL PRIMARY KEY, device_id TEXT NOT NULL, sender TEXT, text TEXT,
    recipients INT NOT NULL, parts INT NOT NULL, accepted INT NOT NULL DEFAULT 0,
    refused INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query("ALTER TABLE sms_sends ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'promo'")
  await pool.query('CREATE INDEX IF NOT EXISTS sms_sends_dev ON sms_sends (device_id, created_at DESC)')
  await pool.query(`CREATE TABLE IF NOT EXISTS sms_sender_requests (
    id BIGSERIAL PRIMARY KEY, device_id TEXT NOT NULL, name TEXT NOT NULL, backups JSONB,
    business TEXT, phone TEXT, status TEXT NOT NULL DEFAULT 'Submitted',
    payment_id TEXT UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
}

const PARALLEL = 5          // batches sent at the same time
const MAX_REQUESTS = 3000   // safety cap per send
// One request to Onfon. retry = true only when Onfon answered and refused the WHOLE request.
// A timeout or network error is never retried, because the texts may already have been sent.
async function onfonBatch(sender, text, part) {
  const accepted = [], refused = []
  try {
    const r = await fetch(ONFON_URL, {
      method: 'POST',
      headers: { AccessKey: ONFON_ACCESS_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        SenderId: sender,
        MessageParameters: part.map((n) => ({ Number: n, Text: text })),
        ApiKey: ONFON_API_KEY, ClientId: ONFON_CLIENT_ID,
      }),
      signal: AbortSignal.timeout(30000),
    })
    const raw = await r.text()
    let d = null
    try { d = JSON.parse(raw) } catch { /* not json */ }
    if (!r.ok || !d || Number(d.ErrorCode) !== 0) {
      console.error('onfon refused', part.length, 'number(s)', r.status, raw.slice(0, 300))
      const why = d ? (d.ErrorDescription || d.ErrorMessage || d.Message || '') : ''
      const reason = `Onfon (HTTP ${r.status}, code ${d && d.ErrorCode !== undefined ? d.ErrorCode : '?'}): ${why || raw.slice(0, 150) || 'no reply text'}`
      return { accepted, refused: [...part], retry: true, reason }
    }
    const rows = Array.isArray(d.Data) ? d.Data : []
    const badRows = rows.filter((x) => Number(x.MessageErrorCode) !== 0)
    const bad = new Set(badRows.map((x) => String(x.MobileNumber)))
    part.forEach((n) => (bad.has(n) ? refused : accepted).push(n))
    const b = badRows[0]
    const reason = b ? `Number ${b.MobileNumber}: ${b.MessageErrorDescription || b.MessageErrorCode}` : ''
    return { accepted, refused, retry: false, reason }
  } catch (e) {
    console.error('onfon', e.message)
    return { accepted, refused: [], unsure: [...part], retry: false, reason: 'No reply from Onfon: ' + e.message }
  }
}

// Sends a group. If Onfon refuses all of it, split it in half and send both halves at once.
async function sendGroup(sender, text, part, budget, out) {
  budget.used++
  const r = await onfonBatch(sender, text, part)
  out.accepted.push(...r.accepted)
  if (r.unsure) out.unsure.push(...r.unsure)
  if (r.reason && !out.reason) out.reason = r.reason
  if (!r.refused.length) return
  if (!r.retry || part.length === 1 || budget.used >= MAX_REQUESTS) {
    out.refused.push(...r.refused)
    return
  }
  const mid = Math.ceil(part.length / 2)
  budget.size = Math.max(1, Math.min(budget.size, mid)) // later groups start at the size that worked
  await Promise.all([
    sendGroup(sender, text, part.slice(0, mid), budget, out),
    sendGroup(sender, text, part.slice(mid), budget, out),
  ])
}

async function onfonSend(sender, text, numbers) {
  const out = { accepted: [], refused: [], unsure: [], reason: '' }
  const budget = { used: 0, size: CHUNK_START }
  let pos = 0
  const worker = async () => {
    while (pos < numbers.length) {
      const g = numbers.slice(pos, pos + budget.size)
      pos += g.length
      await sendGroup(sender, text, g, budget, out)
    }
  }
  const workers = Math.max(1, Math.min(PARALLEL, Math.ceil(numbers.length / budget.size)))
  await Promise.all(Array.from({ length: workers }, worker))
  return out
}

export function mountSmsRoutes({ app, pool, daraja, stamp, password, normalizePhone, cfg }) {
  const limit = (n) => rateLimit({ windowMs: 60 * 60 * 1000, max: n, standardHeaders: true, legacyHeaders: false })
  const devId = (v) => str(v, 100).trim()
  const senderFor = async (deviceId) => {
    const s = await pool.query("SELECT name FROM sms_sender_requests WHERE device_id=$1 AND status='Approved' ORDER BY id DESC LIMIT 1", [deviceId])
    return s.rows[0] ? s.rows[0].name : SMS_SHARED_SENDER
  }
  const stk = (phone, amount, desc) => {
    const ts = stamp()
    return daraja('/mpesa/stkpush/v1/processrequest', {
      BusinessShortCode: cfg.SHORTCODE, Password: password(ts), Timestamp: ts,
      TransactionType: cfg.LIVE ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
      Amount: amount, PartyA: phone, PartyB: cfg.LIVE ? cfg.TILL_NUMBER : cfg.SHORTCODE, PhoneNumber: phone,
      CallBackURL: `${cfg.CALLBACK_BASE}/pay/sms/callback/${cfg.CALLBACK_SECRET}`,
      AccountReference: 'AutoBingwaSMS', TransactionDesc: desc,
    })
  }

  // Marks the payment paid and applies it, in one transaction, exactly once.
  async function settle(id, receipt) {
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      const { rows } = await c.query("UPDATE sms_payments SET status='paid', receipt=$2 WHERE id=$1 AND status='pending' RETURNING *", [id, receipt || null])
      const p = rows[0]
      if (p && p.kind === 'credit') {
        await c.query(`INSERT INTO sms_wallets (device_id, credit) VALUES ($1,$2)
          ON CONFLICT (device_id) DO UPDATE SET credit = sms_wallets.credit + EXCLUDED.credit, updated_at = now()`, [p.device_id, p.sms])
      } else if (p && p.kind === 'sender') {
        const x = p.payload || {}
        await c.query(`INSERT INTO sms_sender_requests (device_id,name,backups,business,phone,payment_id)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (payment_id) DO NOTHING`,
          [p.device_id, x.name, JSON.stringify(x.backups || []), x.business, p.phone, p.id])
      }
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally { c.release() }
  }
  const failPay = (id, status, message) =>
    pool.query("UPDATE sms_payments SET status=$2, message=$3 WHERE id=$1 AND status='pending'", [id, status, message || ''])

  // If the callback never came, ask Safaricom directly (after 40 seconds)
  async function recheck(p) {
    if (p.status !== 'pending' || !p.checkout_id || Date.now() - new Date(p.created_at).getTime() < 40000) return p
    const ts = stamp()
    const q = await daraja('/mpesa/stkpushquery/v1/query', {
      BusinessShortCode: cfg.SHORTCODE, Password: password(ts), Timestamp: ts, CheckoutRequestID: p.checkout_id })
    if (q.ResultCode !== undefined) {
      const code = Number(q.ResultCode)
      if (code === 0) await settle(p.id, p.checkout_id)
      else if (code !== 4999) await failPay(p.id, code === 1032 ? 'cancelled' : 'failed', q.ResultDesc)
    }
    return (await pool.query('SELECT * FROM sms_payments WHERE id=$1', [p.id])).rows[0]
  }

  async function startPayment({ deviceId, phone, amount, sms, kind, payload, desc, res }) {
    const id = crypto.randomUUID()
    await pool.query('INSERT INTO sms_payments (id,device_id,kind,phone,amount,sms,payload) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [id, deviceId, kind, phone, amount, sms, payload ? JSON.stringify(payload) : null])
    const d = await stk(phone, amount, desc)
    if (d.ResponseCode !== '0') {
      console.error('sms stk refused', d)
      await failPay(id, 'failed', d.errorMessage || d.ResponseDescription)
      return res.status(502).json({ error: d.errorMessage || d.ResponseDescription || 'M-Pesa refused the request.' })
    }
    await pool.query('UPDATE sms_payments SET checkout_id=$2 WHERE id=$1', [id, d.CheckoutRequestID])
    res.json({ paymentId: id })
  }

  // ---------- Buy credit ----------
  app.post('/sms/buy/start', limit(30), async (req, res) => {
    try {
      const deviceId = devId(req.body && req.body.deviceId)
      const phone = normalizePhone(req.body && req.body.phone)
      const sms = Math.floor(Number(req.body && req.body.sms))
      if (!deviceId) return res.status(400).json({ error: 'Missing device.' })
      if (!phone) return res.status(400).json({ error: 'Enter a valid M-Pesa number, for example 0712345678.' })
      if (!(sms >= MIN_BUY && sms <= MAX_BUY)) return res.status(400).json({ error: `Buy between ${MIN_BUY} and ${MAX_BUY} SMS.` })
      await startPayment({ deviceId, phone, amount: costFor(sms), sms, kind: 'credit', desc: `SMS ${sms}`, res })
    } catch (e) { console.error('sms buy', e); res.status(500).json({ error: 'Could not start the payment.' }) }
  })

  // ---------- Own sender name ----------
  app.post('/sms/sender/start', limit(15), async (req, res) => {
    try {
      const b = req.body || {}
      const deviceId = devId(b.deviceId)
      const phone = normalizePhone(b.phone)
      const names = (Array.isArray(b.names) ? b.names : []).map((n) => str(n, 11).toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean).slice(0, 3)
      const business = str(b.business, 80).trim()
      if (!deviceId) return res.status(400).json({ error: 'Missing device.' })
      if (!phone) return res.status(400).json({ error: 'Enter a valid M-Pesa number, for example 0712345678.' })
      if (!names.length || !names.every((n) => NAME_OK.test(n))) return res.status(400).json({ error: 'Sender names must be 3 to 11 letters or numbers.' })
      if (business.length < 3) return res.status(400).json({ error: 'Enter your business name.' })
      await startPayment({ deviceId, phone, amount: OWN_SENDER_FEE, sms: 0, kind: 'sender',
        payload: { name: names[0], backups: names.slice(1), business }, desc: 'Sender name', res })
    } catch (e) { console.error('sms sender', e); res.status(500).json({ error: 'Could not start the payment.' }) }
  })

  // ---------- Payment status (works for both) ----------
  app.get('/sms/buy/status/:id', limit(900), async (req, res) => {
    try {
      let p = (await pool.query('SELECT * FROM sms_payments WHERE id=$1', [req.params.id])).rows[0]
      if (!p || p.device_id !== devId(req.query.deviceId)) return res.status(404).json({ error: 'Not found.' })
      p = await recheck(p)
      res.json({ status: p.status, message: p.message || '' })
    } catch (e) { console.error('sms status', e); res.status(500).json({ error: 'Could not check the payment.' }) }
  })

  // ---------- Safaricom callback ----------
  app.post('/pay/sms/callback/:secret', async (req, res) => {
    res.json({ ResultCode: 0, ResultDesc: 'Accepted' })
    if (req.params.secret !== cfg.CALLBACK_SECRET) return
    try {
      const cb = req.body && req.body.Body && req.body.Body.stkCallback
      if (!cb) return
      const p = (await pool.query('SELECT * FROM sms_payments WHERE checkout_id=$1', [cb.CheckoutRequestID])).rows[0]
      if (!p || p.status !== 'pending') return
      if (Number(cb.ResultCode) === 0) {
        const items = (cb.CallbackMetadata && cb.CallbackMetadata.Item) || []
        const get = (n) => (items.find((i) => i.Name === n) || {}).Value
        const receipt = String(get('MpesaReceiptNumber') || '')
        if (!receipt || Number(get('Amount')) < p.amount) { await failPay(p.id, 'failed', 'Amount did not match.'); return }
        await settle(p.id, receipt)
      } else {
        await failPay(p.id, Number(cb.ResultCode) === 1032 ? 'cancelled' : 'failed', cb.ResultDesc)
      }
    } catch (e) { console.error('sms callback', e) }
  })

  // ---------- Wallet, history and sender request ----------
  app.get('/sms/wallet', limit(600), async (req, res) => {
    try {
      const deviceId = devId(req.query.deviceId)
      if (!deviceId) return res.status(400).json({ error: 'Missing device.' })
      // Payments whose callback never arrived are finished here, so paid money is never lost
      const stuck = (await pool.query(
        "SELECT * FROM sms_payments WHERE device_id=$1 AND status='pending' AND checkout_id IS NOT NULL AND created_at < now() - interval '40 seconds' AND created_at > now() - interval '24 hours' LIMIT 3", [deviceId])).rows
      for (const p of stuck) { try { await recheck(p) } catch (e) { console.error('sms recheck', e.message) } }

      const w = await pool.query('SELECT credit FROM sms_wallets WHERE device_id=$1', [deviceId])
      const h = await pool.query("SELECT id,text,accepted,parts,sender,created_at FROM sms_sends WHERE device_id=$1 AND accepted>0 AND kind='promo' ORDER BY created_at DESC LIMIT 30", [deviceId])
      const rt = await pool.query("SELECT COALESCE(SUM(accepted),0)::int AS n FROM sms_sends WHERE device_id=$1 AND kind='reply' AND created_at >= (date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi')", [deviceId])
      const sender = await senderFor(deviceId)
      const r = await pool.query('SELECT name,status FROM sms_sender_requests WHERE device_id=$1 ORDER BY id DESC LIMIT 1', [deviceId])
      res.json({
                sender, repliesToday: rt.rows[0].n,
        credit: w.rows[0] ? w.rows[0].credit : 0,
        history: h.rows.map((x) => ({ id: Number(x.id), text: x.text, count: x.accepted, parts: x.parts, sender: x.sender, at: new Date(x.created_at).getTime() })),
        request: r.rows[0] || null,
      })
    } catch (e) { console.error('sms wallet', e); res.status(500).json({ error: 'Could not load your SMS credit.' }) }
  })
  // ---------- Auto-reply ----------
  app.post('/sms/reply', limit(2000), async (req, res) => {
    try {
      if (!ONFON_ACCESS_KEY || !ONFON_CLIENT_ID || !ONFON_API_KEY) return res.status(503).json({ error: 'Sending is not set up yet.' })
      const deviceId = devId(req.body && req.body.deviceId)
      const text = str(req.body && req.body.text, 640).trim()
      const to = cleanPhone(req.body && req.body.to)
      if (!deviceId || !text || !to) return res.status(400).json({ error: 'Missing details.' })

      const parts = smsParts(text)
      const w = await pool.query('UPDATE sms_wallets SET credit=credit-$2, updated_at=now() WHERE device_id=$1 AND credit>=$2 RETURNING credit', [deviceId, parts])
      if (!w.rows[0]) return res.status(402).json({ error: 'Not enough SMS credit.' })

      const sender = await senderFor(deviceId)
      const out = await onfonSend(sender, text, [to])
      if (!out.accepted.length) {
        await pool.query('UPDATE sms_wallets SET credit=credit+$2 WHERE device_id=$1', [deviceId, parts])
        return res.status(502).json({ error: 'Not sent. Credit returned.' })
      }
      await pool.query("INSERT INTO sms_sends (device_id,sender,text,recipients,parts,accepted,refused,kind) VALUES ($1,$2,$3,1,$4,1,0,'reply')", [deviceId, sender, text, parts])
      res.json({ ok: true, credit: w.rows[0].credit })
    } catch (e) { console.error('sms reply', e); res.status(500).json({ error: 'Could not send the reply.' }) }
  })
  // ---------- Send ----------
  app.post('/sms/send', limit(120), async (req, res) => {
    try {
      if (!ONFON_ACCESS_KEY || !ONFON_CLIENT_ID || !ONFON_API_KEY) return res.status(503).json({ error: 'Sending is not set up yet.' })
      const deviceId = devId(req.body && req.body.deviceId)
      const text = str(req.body && req.body.text, 640).trim()
      const to = [...new Set((Array.isArray(req.body && req.body.to) ? req.body.to : []).slice(0, MAX_TO + 500).map(cleanPhone).filter(Boolean))]
      if (!deviceId) return res.status(400).json({ error: 'Missing device.' })
      if (!text) return res.status(400).json({ error: 'Write your message first.' })
      if (!to.length) return res.status(400).json({ error: 'Add at least one customer.' })
      if (to.length > MAX_TO) return res.status(400).json({ error: `Send to at most ${MAX_TO} customers at a time.` })

      const parts = smsParts(text), total = parts * to.length
      // Take the credit first, in one step. If the balance is too low nothing is taken.
      const w = await pool.query('UPDATE sms_wallets SET credit=credit-$2, updated_at=now() WHERE device_id=$1 AND credit>=$2 RETURNING credit', [deviceId, total])
      if (!w.rows[0]) return res.status(402).json({ error: 'Not enough SMS credit. Top up and try again.' })

      // The sender name is decided here, never by the phone
      const s = await pool.query("SELECT name FROM sms_sender_requests WHERE device_id=$1 AND status='Approved' ORDER BY id DESC LIMIT 1", [deviceId])
      const sender = s.rows[0] ? s.rows[0].name : SMS_SHARED_SENDER

      const run = async () => {
        let out
        try { out = await onfonSend(sender, text, to) } catch (e) { console.error('send', e); out = { accepted: [], refused: to, unsure: [], reason: '' } }
        let credit = w.rows[0].credit
        if (out.refused.length) {
          const back = await pool.query('UPDATE sms_wallets SET credit=credit+$2, updated_at=now() WHERE device_id=$1 RETURNING credit', [deviceId, out.refused.length * parts])
          credit = back.rows[0].credit
        }
        const ins = await pool.query('INSERT INTO sms_sends (device_id,sender,text,recipients,parts,accepted,refused) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
          [deviceId, sender, text, to.length, parts, out.accepted.length + out.unsure.length, out.refused.length])
        return { out, credit, id: Number(ins.rows[0].id) }
      }

      if (to.length > MAX_SYNC) {
        // Big send: answer now, keep sending in the background
        res.json({ ok: true, queued: true, count: to.length, credit: w.rows[0].credit, sender })
        run().catch((e) => console.error('big send', e.message))
        return
      }
      const { out, credit, id } = await run()
      if (!out.accepted.length && !out.unsure.length) return res.status(502).json({ error: 'The SMS gateway did not accept the message. Your credit was returned.' + (out.reason ? ' Reason: ' + out.reason : '') })
      res.json({ ok: true, id, sent: out.accepted.length + out.unsure.length, failed: out.refused.length, credit, sender })
    } catch (e) { console.error('sms send', e); res.status(500).json({ error: 'Could not send. Please try again.' }) }
  })
}