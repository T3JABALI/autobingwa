// The one place that counts the figures. The Home screen and the portal both use it.

// An original that has a fallback is hidden: only the fallback shows.
// A skipped fallback is hidden when the original completed.
export function visibleTxs(txs) {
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
}

export function todayTotals(txs, now = Date.now()) {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  const start = d.getTime()
  const visible = visibleTxs(txs)
  const todays = visible.filter((t) => t.createdAt >= start)
  const sold = (t) => t.status === 'Completed' && t.verify !== 'unverified'

  return {
    completed: todays.filter(sold).length,
    pending: todays.filter((t) => t.status === 'Pending' || t.status === 'Processing').length,
    scheduled: visible.filter((t) => t.status === 'Scheduled').length,
    failed: todays.filter((t) => t.status === 'Failed').length,
    airtimeUsed: txs
      .filter((t) => t.status === 'Completed' && (t.completedAt || t.createdAt) >= start)
      .reduce((sum, t) => sum + (Number(t.cost) || 0), 0),
  }
}
