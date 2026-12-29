import { useEffect, useState } from 'react';
import { adminFetch } from './adminApi';

export default function AdminPaths() {
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    adminFetch('/ussd-paths').then((j) => setRows(j.paths || [])).catch((e) => setMsg(e.message));
  }, []);

  const set = (i, k, v) => setRows((r) => r.map((x, n) => (n === i ? { ...x, [k]: v } : x)));

  const save = async () => {
    setMsg('Saving…');
    try {
      await adminFetch('/admin/ussd-paths', { method: 'PUT', body: { paths: rows } });
      setMsg('Saved');
    } catch (e) {
      setMsg(e.message);
    }
  };

  const box = { width: '100%', boxSizing: 'border-box', padding: 10, borderRadius: 10 };

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <p className="ad-muted">{'{pick}'} is where the package number goes. {'{daily}'} picks the menu item with that word.</p>
      {rows.map((p, i) => (
        <div key={i} className="ad-card ad-pad" style={{ display: 'grid', gap: 8 }}>
          <select style={box} value={p.cat} onChange={(e) => set(i, 'cat', e.target.value)}>
            <option>DATA</option><option>MINUTES</option><option>SMS</option>
          </select>
          <input style={box} placeholder="Name" value={p.label} onChange={(e) => set(i, 'label', e.target.value)} />
          <input style={box} placeholder="USSD path" value={p.ussd} onChange={(e) => set(i, 'ussd', e.target.value.trim())} />
          <input style={box} placeholder="Hours (optional)" value={p.hours || ''} onChange={(e) => set(i, 'hours', e.target.value)} />
          <button className="ad-btn ad-btn-ghost" onClick={() => setRows((r) => r.filter((_, n) => n !== i))}>Remove</button>
        </div>
      ))}
      <button className="ad-btn ad-btn-ghost" onClick={() => setRows((r) => [...r, { cat: 'DATA', label: '', ussd: '', hours: '' }])}>Add path</button>
      <button className="ad-btn" onClick={save}>Save paths</button>
      {msg && <p className="ad-result">{msg}</p>}
    </div>
  );
}