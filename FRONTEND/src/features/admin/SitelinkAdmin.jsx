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
.spo-sum{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px}
.spo-sum>div{padding:8px 12px;border:1px solid rgba(128,128,128,.28);border-radius:12px}
.spo-sum small{display:block;opacity:.7;font-size:11px}
.spo-sum b{font-size:17px}
.spo-tabs{display:flex;gap:6px;margin-bottom:10px}
.spo-tab{padding:6px 14px;border:1px solid rgba(128,128,128,.35);border-radius:999px;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:700;cursor:pointer}
.spo-tab.on{background:#5B3FE0;border-color:#5B3FE0;color:#fff}
.spo-tab:disabled{opacity:.5}

.spo-card{display:block;padding:12px;margin-bottom:10px;border:1px solid rgba(128,128,128,.3);border-radius:14px}
.spo-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.spo-top>div:first-child{min-width:0}
.spo-top h3{margin:0;font-size:15px;line-height:1.25;overflow-wrap:anywhere}
.spo-top small{display:block;margin-top:2px;opacity:.7;font-size:12px}
.spo-amt{font-size:20px;font-weight:800;line-height:1.2;white-space:nowrap}

.spo-send{display:block;margin:10px 0 8px;padding:8px 10px;border-radius:10px;border:1.5px solid}
.spo-send.till{border-color:#5B3FE0;background:rgba(91,63,224,.09)}
.spo-send.phone{border-color:#12A150;background:rgba(18,161,80,.09)}
.spo-kind{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;opacity:.85}
.spo-badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.4px;color:#fff}
.till .spo-badge{background:#5B3FE0}
.phone .spo-badge{background:#12A150}
.spo-line{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 8px;margin-top:5px}
.spo-num{font:800 20px/1.1 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.5px;white-space:nowrap}
.spo-btns{display:flex;gap:6px;margin-left:auto}

.spo-mini{padding:6px 10px;border:1px solid rgba(128,128,128,.45);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
.spo-meta{font-size:12px;opacity:.8;line-height:1.5}
.spo-warn{margin-top:6px;padding:6px 9px;border-radius:8px;background:rgba(227,130,50,.16);font-size:12px;font-weight:600}
.spo-actions{display:flex;gap:8px;margin-top:10px}
.spo-actions .spo-mini{flex:1;padding:9px 10px;font-size:13px}
.spo-paid{background:#12A150;border-color:#12A150;color:#fff}

.spo-ord{margin-top:8px;font-size:12px;border-top:1px solid rgba(128,128,128,.25)}
.spo-ord div{display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid rgba(128,128,128,.15)}
.spo-ord .bad{color:#D92D20;font-weight:700}

.spo-pay{margin-top:10px;padding-top:10px;border-top:1px dashed rgba(128,128,128,.4)}
.spo-pay input[type=text]{width:100%;box-sizing:border-box;margin:8px 0;padding:10px;border:1.5px solid rgba(128,128,128,.45);border-radius:10px;background:transparent;color:inherit;font:700 15px ui-monospace,Menlo,Consolas,monospace;text-transform:uppercase}
.spo-check{display:flex;gap:10px;align-items:flex-start;font-size:13px;font-weight:600}
.spo-err{color:#D92D20;font-weight:600;font-size:13px;margin:6px 0 0}
.spo-go{width:100%;margin-top:8px;padding:12px;border:0;border-radius:10px;background:#12A150;color:#fff;font:inherit;font-weight:800;cursor:pointer}
.spo-go:disabled{opacity:.4;cursor:not-allowed}
.spo-empty{padding:26px 14px;text-align:center;opacity:.7;border:1px dashed rgba(128,128,128,.4);border-radius:14px}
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
    <div className="spo-card">
      <div className="spo-top">
        <div>
          <h3>{s.name}</h3>
          <small>@{s.username}</small>
        </div>
        <div className="spo-amt">{kes(s.amount)}</div>
      </div>

      <div className={'spo-send ' + (till ? 'till' : 'phone')}>
        <div className="spo-kind">
          <span className="spo-badge">{till ? 'TILL' : 'M-PESA'}</span>
          {till ? 'Buy Goods' : 'Send Money'}
        </div>
        <div className="spo-line">
          <span className="spo-num">{show(s.payout_mode, s.payout_number)}</span>
          <span className="spo-btns">
            <button className="spo-mini" title="Copy number" onClick={() => copy(s.payout_number, 'n')}>
              {copied === 'n' ? 'Copied ✓' : 'Copy no.'}
            </button>
            <button className="spo-mini" title="Copy amount" onClick={() => copy(s.amount, 'a')}>
              {copied === 'a' ? 'Copied ✓' : 'Copy ' + s.amount}
            </button>
          </span>
        </div>
      </div>

      <div className="spo-meta">
        {s.orders} order{s.orders === 1 ? '' : 's'} · sales {kes(s.gross)}
        {s.fee > 0 ? ' − fee ' + kes(s.fee) : ''} · {when(s.first_at)} to {when(s.last_at)}
        <br />
        {last
          ? 'Last paid ' + kes(last.amount) + ' on ' + when(last.created_at) + ' (ref ' + last.reference + '). This covers only orders after that.'
          : 'Never paid before.'}
      </div>
      {s.undelivered > 0 && (
        <div className="spo-warn">
          {s.undelivered} of these orders could not be delivered by the agent's phone. The customer still paid, so the agent is owed the money.
        </div>
      )}

      {!paying && (
        <div className="spo-actions">
          <button className="spo-mini" onClick={toggleOrders}>{showOrders ? 'Hide orders' : 'Show orders'}</button>
          <button className="spo-mini spo-paid" onClick={() => setPaying(true)}>I have paid this</button>
        </div>
      )}

      {showOrders && (
        <div className="spo-ord">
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
        <div className="spo-pay">
          <label className="spo-check">
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
            <span>I sent exactly <b>{kes(s.amount)}</b> to {till ? 'TILL' : 'M-PESA'} <b>{show(s.payout_mode, s.payout_number)}</b> ({s.name})</span>
          </label>
          <input type="text" placeholder="M-Pesa reference, e.g. UKS1A2B3C4" value={ref} maxLength={12} onChange={(e) => setRef(e.target.value)} />
          {err && <p className="spo-err">{err}</p>}
          <button className="spo-go" disabled={!sure || !refOk || busy} onClick={record}>
            {busy ? 'Recording…' : 'Record payment of ' + kes(s.amount)}
          </button>
          <button className="spo-mini" style={{ marginTop: 8 }} onClick={() => { setPaying(false); setSure(false); setRef(''); setErr(''); }}>Cancel</button>
        </div>
      )}
      {!paying && err && <p className="spo-err">{err}</p>}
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
      <div className="spo-sum">
        <div><small>Total owed now</small><b>{kes(total)}</b></div>
        <div><small>Agents to pay</small><b>{stores.length}</b></div>
      </div>
      <div className="spo-tabs">
        <button className={'spo-tab' + (tab === 'owed' ? ' on' : '')} onClick={() => setTab('owed')}>To pay</button>
        <button className={'spo-tab' + (tab === 'paid' ? ' on' : '')} onClick={() => setTab('paid')}>Paid</button>
        <button className="spo-tab" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      {err && <p className="spo-err">{err}</p>}

      {tab === 'owed' && (
        <>
          {!loading && !stores.length && !err && <div className="spo-empty">Nothing is owed to any agent right now.</div>}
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
          {!payouts.length && <div className="spo-empty">No payments recorded yet.</div>}
          {payouts.map((p) => (
            <div className="spo-card" key={p.id}>
              <div className="spo-top">
                <div><h3>{p.name || 'Removed store'}</h3><small>@{p.username}</small></div>
                <div className="spo-amt">{kes(p.amount)}</div>
              </div>
              <div className="spo-meta" style={{ marginTop: 6 }}>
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