const DAY = 86400000, EAT = 3 * 3600000
const local = (t) => new Date(new Date(t).getTime() + EAT)
const dayKey = (t) => local(t).toISOString().slice(0, 10)
const monthKey = (t) => dayKey(t).slice(0, 7)
const weekKey = (t) => new Date(local(t).getTime() - ((local(t).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10)
const phone9 = (p) => String(p || '').replace(/\D/g, '').slice(-9)

export function mountDashboardRoutes({ app, pool, requireAdmin, sbAdmin }) {
  let ready
  const init = () => (ready ||= pool.query(`
    CREATE TABLE IF NOT EXISTS admin_user_days (user_id TEXT, day DATE, PRIMARY KEY (user_id, day));
    CREATE TABLE IF NOT EXISTS admin_goals (month TEXT PRIMARY KEY, revenue INT, new_users INT, active_users INT)`)
    .catch((e) => { ready = null; throw e }))

  // Users + payments together: a payment counts as activity
  async function load() {
    await init()
    const { data: all, error } = await sbAdmin.rpc('admin_user_activity')
    if (error) throw new Error(error.message)
    const pay = (await pool.query(`
      SELECT 'mpesa' AS method, amount, created_at, phone, device_id AS who FROM payments WHERE status='paid'
      UNION ALL SELECT 'mpesa', amount, created_at, phone, user_id FROM portal_payments WHERE status='paid'
      UNION ALL SELECT 'airtime', amount, created_at, phone, who FROM airtime_payments WHERE status='paid'`)).rows

    const byId = new Map(all.map((u) => [u.id, u]))
    const byPhone = new Map(all.filter((u) => phone9(u.phone)).map((u) => [phone9(u.phone), u]))
    const ids = [], days = []
    let unlinked = 0
    for (const u of all) if (u.last) { ids.push(u.id); days.push(dayKey(u.last)) }
    for (const p of pay) {
      const who = String(p.who || '').replace('portal:', '')
      const u = byId.get(who) || byPhone.get(phone9(p.phone))
      if (!u) { unlinked++; continue }
      u.paid = true
      if (!u.last || new Date(p.created_at) > new Date(u.last)) u.last = p.created_at
      ids.push(u.id); days.push(dayKey(p.created_at))
    }
    await pool.query('INSERT INTO admin_user_days SELECT * FROM unnest($1::text[], $2::date[]) ON CONFLICT DO NOTHING', [ids, days])
    return { all, pay, unlinked }
  }
  setInterval(() => load().catch((e) => console.error('activity', e.message)), 3600000)

  app.get('/admin/dashboard', requireAdmin, async (req, res) => {
    try {
      const { all, pay, unlinked } = await load(), now = Date.now()
      for (const u of all) {
        const used = u.paid || (u.last && new Date(u.last) - new Date(u.joined) > DAY)
        u.status = u.last && now - new Date(u.last) < 7 * DAY ? 'active' : used ? 'inactive' : 'never'
      }
      const group = (portal) => {
        const l = all.filter((u) => u.portal === portal)
        const count = (s) => l.filter((u) => u.status === s).length
        return { total: l.length, active: count('active'), inactive: count('inactive'), never: count('never'),
          new: l.filter((u) => now - new Date(u.joined) < 7 * DAY).length }
      }
      const seen = (await pool.query("SELECT user_id, to_char(day,'YYYY-MM-DD') AS d FROM admin_user_days WHERE day > now() - interval '200 days'")).rows
      const series = (keys, keyOf) => keys.map((k) => {
        const money = (m) => pay.filter((p) => p.method === m && keyOf(p.created_at) === k).reduce((a, p) => a + p.amount, 0)
        return { key: k, mpesa: money('mpesa'), airtime: money('airtime'),
          newUsers: all.filter((u) => keyOf(u.joined) === k).length,
          active: new Set(seen.filter((x) => keyOf(x.d) === k).map((x) => x.user_id)).size }
      })
      const weeks = [...Array(8)].map((_, i) => weekKey(now - (7 - i) * 7 * DAY))
      const t = local(now)
      const months = [...Array(6)].map((_, i) => new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 5 + i, 1)).toISOString().slice(0, 7))
      const goal = (await pool.query('SELECT * FROM admin_goals WHERE month=$1', [monthKey(now)])).rows[0] || {}
      res.json({ app: group(false), portal: group(true), weeks: series(weeks, weekKey), months: series(months, monthKey), goal, unlinked,
        list: all.sort((a, b) => new Date(b.last || 0) - new Date(a.last || 0)).slice(0, 100) })
    } catch (e) { console.error('dashboard', e); res.status(500).json({ error: e.message }) }
  })

  app.put('/admin/goals', requireAdmin, async (req, res) => {
    try {
      await init()
      const n = (v) => Math.min(1e9, Math.max(0, Math.round(Number(v) || 0)))
      const b = req.body || {}
      await pool.query(`INSERT INTO admin_goals VALUES ($1,$2,$3,$4) ON CONFLICT (month)
        DO UPDATE SET revenue=$2, new_users=$3, active_users=$4`, [monthKey(Date.now()), n(b.revenue), n(b.new_users), n(b.active_users)])
      res.json({ ok: true })
    } catch (e) { console.error('goals', e); res.status(500).json({ error: 'Could not save the targets.' }) }
  })
}