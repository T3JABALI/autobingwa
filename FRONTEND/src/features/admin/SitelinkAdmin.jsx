import { useCallback, useEffect, useState } from 'react';
import { adminFetch } from './adminApi';

const kes = (n) => 'KES ' + Number(n || 0).toLocaleString('en-KE');
const show = (mode, n) =>
  mode === 'phone' ? String(n).replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3') : String(n);
const when = (iso) =>
  iso
    ? new Date(iso).toLocaleString('en-KE', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi',
      })
    : '';

const CSS = `
.sl-sum{display:flex;gap:10px;margin-bottom:14px}
.sl-sum>div{flex:1;padding:12px;border:1px solid rgba(128,128,128,.28);border-radius:12px}
.sl-sum small{display:block;opacity:.7;font-size:12px}
.sl-sum b{font-size:20px}
.sl-tabs{display:flex;gap:8px;margin-bottom:14px}
.sl-tab{padding:8px 16px;border:1px solid rgba(128,128,128,.35);border-radius:999px;background:transparent;color:inherit;font:inherit;font-weight:700;cursor:pointer}
.sl-tab.on{background:#5B3FE0;border-color:#5B3FE0;color:#fff}
.sl-card{padding:14px;margin-bottom:16px;border:1px solid rgba(128,128,128,.3);border-radius:16px}
.sl-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.sl-head h3{margin:0;font-size:17px}
.sl-head small{opacity:.7}
.sl-amt{font-size:26px;font-weight:800;white-space:nowrap}
.sl-send{margin:12px 0;padding:12px;border-radius:12px;border:2px solid}
.sl-send.till{border-color:#5B3FE0;background:rgba(91,63,224,.09)}
.sl-send.phone{border-color:#12A150;background:rgba(18,161,80,.09)}
.sl-badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:.4px;color:#fff}
.till .sl-badge{background:#5B3FE0}
.phone .sl-badge{background:#12A150}
.sl-num{margin:8px 0 2px;font:800 28px/1.1 ui-monospace,Menlo,Consolas,monospace;letter-spacing:1px;word-break:break-all}
.sl-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}
.sl-mini{padding:7px 12px;border:1px solid rgba(128,128,128,.45);border-radius:10px;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.sl-meta{font-size:13px;opacity:.8;line-height:1.6}
.sl-warn{margin-top:8px;padding:8px 10px;border-radius:10px;background:rgba(227,130,50,.16);font-size:13px;font-weight:600}
.sl-pay{margin-top:12px;padding-top:12px;border-top:1px dashed rgba(128,128,128,.4)}
.sl-pay input[type=text]{width:100%;box-sizing:border-box;margin:8px 0;padding:11px;border:1.5px solid rgba(128,128,128,.45);border-radius:10px;background:transparent;color:inherit;font:700 16px ui-monospace,Menlo,Consolas,monospace;text-transform:uppercase}
.sl-check{display:flex;gap:10px;align-items:flex-start;font-size:14px;font-weight:600}
.sl-err{color:#D92D20;font-weight:600;font-size:13px;margin:6px 0 0}
.sl-go{width:100%;margin-top:10px;padding:13px;border:0;border-radius:12px;background:#12A150;color:#fff;font:inherit;font-weight:800;cursor:pointer}
.sl-go:disabled{opacity:.4;cursor:not-allowed}
.sl-ord{margin-top:8px;font-size:12.5px;border-top:1px solid rgba(128,128,128,.25)}
.sl-ord div{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid rgba(128,128,128,.15)}
.sl-ord .bad{color:#D92D20;font-weight:700}
.sl-empty{padding:30px 14px;text-align:center;opacity:.7;border:1px dashed rgba(128,128,128,.4);border-radius:14px}
`;

function StoreCard({ s, last, onDone }) {
  const [showOrders, setShowOrders] = useState(false);
  const [orders, setOrders] = useState(null);
  const [paying, setPaying] = useState(false);
  const [ref, setRef] = useState('');
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState('');
  const till = s.payout_mode === 'till';
  const label = till ? 'TILL NUMBER (Buy Goods)' : 'M-PESA NUMBER (Send Money)';
  const refOk = /^[A-Za-z0-9]{8,12}$/.test(ref.trim());

  const copy = async (text, what) => {
    try {
      await navigator.clipboard.writeText(String(text));
      setCopied(what);
      setTimeout(() => setCopied(''), 1500);
    } catch (e) { /* copy not allowed on this browser */ }
  };

  const toggleOrders = async () => {
    const next = !showOrders;
    setShowOrders(next);
    if (next && !orders) {
      try {
        const j = await adminFetch('/admin/sitelink/owed/' + s.id + '/orders');
        setOrders(j.orders || []);
      } catch (e) { setOrders([]); setErr(e.message); }
    }
  };

  const record = async () => {
    setBusy(true);
    setErr('');
    try {
      await adminFetch('/admin/sitelink/settle', {
        method: 'POST',
        body: { sitelinkId: s.id, reference: ref.trim().toUpperCase(), amount: s.amount, number: s.payout_number },
      });
      onDone();
    } catch (e) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="sl-card">
      <div className="sl-head">
        <div>
          <h3>{s.name}</h3>
          <small>@{s.username}</small>
        </div>
        <div className="sl-amt">{kes(s.amount)}</div>
      </div>

      <div className={'sl-send ' + (till ? 'till' : 'phone')}>
        <span className="sl-badge">SEND TO {till ? 'TILL' : 'M-PESA NUMBER'}</span>
        <div className="sl-meta" style={{ marginTop: 6 }}>{label}</div>
        <div className="sl-num">{show(s.payout_mode, s.payout_number)}</div>
        <div className="sl-row">
          <button className="sl-mini" onClick={() => copy(s.payout_number, 'n')}>{copied === 'n' ? 'Copied ✓' : 'Copy number'}</button>
          <button className="sl-mini" onClick={() => copy(s.amount, 'a')}>{copied === 'a' ? 'Copied ✓' : 'Copy amount ' + s.amount}</button>
        </div>
      </div>

      <div className="sl-meta">
        {s.orders} order{s.orders === 1 ? '' : 's'} · sales {kes(s.gross)}
        {s.fee > 0 ? ' − fee ' + kes(s.fee) : ''} · paid between {when(s.first_at)} and {when(s.last_at)}
        <br />
        {last
          ? 'Last paid: ' + kes(last.amount) + ' on ' + when(last.created_at) + ' (ref ' + last.reference + '). This amount only covers orders after that.'
          : 'Never paid before.'}
      </div>
      {s.undelivered > 0 && (
        <div className="sl-warn">
          {s.undelivered} of these orders could not be delivered by the agent's phone. The customer still paid, so the agent is owed the money.
        </div>
      )}

      <div className="sl-row">
        <button className="sl-mini" onClick={toggleOrders}>{showOrders ? 'Hide orders' : 'Show orders'}</button>
        {!paying && (
          <button className="sl-mini" style={{ background: '#12A150', borderColor: '#12A150', color: '#fff' }} onClick={() => setPaying(true)}>
            I have paid this
          </button>
        )}
      </div>

      {showOrders && (
        <div className="sl-ord">
          {orders === null && <div>Loading…</div>}
          {orders && !orders.length && <div>No orders.</div>}
          {(orders || []).map((o) => (
            <div key={o.id}>
              <span>{o.offer} → {o.to}</span>
              <span className={o.status === 'failed' ? 'bad' : ''}>
                {kes(o.price)}{o.status === 'failed' ? ' · not delivered' : ''}
              </span>
            </div>
          ))}
        </div>
      )}

      {paying && (
        <div className="sl-pay">
          <label className="sl-check">
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
            <span>I sent exactly <b>{kes(s.amount)}</b> to {till ? 'TILL' : 'M-PESA'} <b>{show(s.payout_mode, s.payout_number)}</b> ({s.name})</span>
          </label>
          <input type="text" placeholder="M-Pesa reference, e.g. UKS1A2B3C4" value={ref} maxLength={12} onChange={(e) => setRef(e.target.value)} />
          {err && <p className="sl-err">{err}</p>}
          <button className="sl-go" disabled={!sure || !refOk || busy} onClick={record}>
            {busy ? 'Recording…' : 'Record payment of ' + kes(s.amount)}
          </button>
          <button className="sl-mini" style={{ marginTop: 8 }} onClick={() => { setPaying(false); setSure(false); setRef(''); setErr(''); }}>Cancel</button>
        </div>
      )}
      {!paying && err && <p className="sl-err">{err}</p>}
    </div>
  );
}

export default function SitelinkAdmin() {
  const [stores, setStores] = useState([]);
  const [payouts, setPayouts] = useState([]);
  const [tab, setTab] = useState('owed');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const [a, b] = await Promise.all([adminFetch('/admin/sitelink/owed'), adminFetch('/admin/sitelink/payouts')]);
      setStores(a.stores || []);
      setPayouts(b.payouts || []);
    } catch (e) {
      setErr(e.status === 404 ? 'The server does not have the Sitelink payout routes yet. Redeploy it.' : e.message);
    }
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const total = stores.reduce((t, s) => t + s.amount, 0);

  return (
    <div>
      <style>{CSS}</style>
      <div className="sl-sum">
        <div><small>Total owed now</small><b>{kes(total)}</b></div>
        <div><small>Agents to pay</small><b>{stores.length}</b></div>
      </div>
      <div className="sl-tabs">
        <button className={'sl-tab' + (tab === 'owed' ? ' on' : '')} onClick={() => setTab('owed')}>To pay</button>
        <button className={'sl-tab' + (tab === 'paid' ? ' on' : '')} onClick={() => setTab('paid')}>Paid</button>
        <button className="sl-tab" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      {err && <p className="sl-err">{err}</p>}

      {tab === 'owed' && (
        <>
          {!loading && !stores.length && !err && <div className="sl-empty">Nothing is owed to any agent right now.</div>}
          {stores.map((s) => (
            <StoreCard
              key={s.id + ':' + s.amount + ':' + s.payout_number}
              s={s}
              last={payouts.find((p) => p.username === s.username)}
              onDone={load}
            />
          ))}
        </>
      )}

      {tab === 'paid' && (
        <>
          {!payouts.length && <div className="sl-empty">No payments recorded yet.</div>}
          {payouts.map((p) => (
            <div className="sl-card" key={p.id}>
              <div className="sl-head">
                <div><h3>{p.name || 'Removed store'}</h3><small>@{p.username}</small></div>
                <div className="sl-amt">{kes(p.amount)}</div>
              </div>
              <div className="sl-meta">
                Sent to {p.mode === 'till' ? 'TILL' : 'M-PESA'} {show(p.mode, p.number)} · {p.orders} order{p.orders === 1 ? '' : 's'}
                <br />Ref {p.reference} · {when(p.created_at)}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}