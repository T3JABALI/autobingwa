const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

let LOGO = ''
try {
  const p = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'sitelink-logo.png')
  LOGO = 'data:image/png;base64,' + readFileSync(p).toString('base64')
} catch (e) { LOGO = '' }

const CSS = `
:root{--bg:#F4F3FB;--panel:#FFFFFF;--hover:#EEEAFE;--border:#E4E2F3;--text:#1B1740;--muted:#6B6A86;--primary:#5B3FE0;--primary-d:#4329C0;--on:#FFFFFF;--green:#12A150;--red:#D92D20;--warn:#B45309;--shadow:0 1px 2px rgba(27,23,64,.06),0 6px 16px rgba(27,23,64,.05);color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#121027;--panel:#1C1938;--hover:#2A2552;--border:#342F5E;--text:#F1EFFF;--muted:#A29FC8;--primary:#8C77FF;--primary-d:#A592FF;--on:#120E2E;--green:#4ADE9A;--red:#F58B7B;--warn:#E3B659;--shadow:none;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#121027;--panel:#1C1938;--hover:#2A2552;--border:#342F5E;--text:#F1EFFF;--muted:#A29FC8;--primary:#8C77FF;--primary-d:#A592FF;--on:#120E2E;--green:#4ADE9A;--red:#F58B7B;--warn:#E3B659;--shadow:none;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:15px/1.5 'Plus Jakarta Sans',Inter,system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}
button,input,a{font:inherit}
a{color:inherit;text-decoration:none}
.wrap{max-width:560px;margin:0 auto;padding:0 16px}

.hero{padding:22px 0 26px;border-radius:0 0 26px 26px;background:linear-gradient(160deg,#2B1D8F 0%,#5B3FE0 62%,#7D63F0 100%);color:#fff}
.top{display:flex;align-items:center;gap:14px}
.logo{flex:0 0 64px;width:64px;height:64px;display:grid;place-items:center;border-radius:18px;background:#0B0B0B;color:#fff;font-size:26px;font-weight:800;overflow:hidden}
.logo img{width:100%;height:100%;padding:0;object-fit:cover;display:block}
.who{flex:1;min-width:0}
.who h1{display:block;margin:0;font-size:20px;line-height:1.2;font-weight:800;letter-spacing:-.3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tagline{margin:3px 0 0;font-size:13px;opacity:.85}
.pill{display:inline-flex;align-items:center;gap:7px;margin-top:8px;padding:5px 12px;border-radius:999px;background:rgba(255,255,255,.16);color:#fff;font-size:12px;font-weight:700}
.pill::before{content:"";width:8px;height:8px;border-radius:50%;background:#fff}
.pill.open::before{background:#5EF0A0}
.pill.closed::before{background:#FFB38A}
.meta{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px}
.meta .pill{margin-top:0}
.mode{flex:0 0 auto;width:30px;height:30px;display:grid;place-items:center;padding:0;border:0;border-radius:10px;background:rgba(255,255,255,.18);color:#fff;cursor:pointer}
.mode svg{width:16px;height:16px}
.mode:active{background:rgba(255,255,255,.3)}
.body{padding-bottom:36px}
.contact{display:flex;align-items:center;gap:10px;margin-top:16px;padding:12px;border:1px solid var(--border);border-radius:18px;background:var(--panel);box-shadow:var(--shadow)}
.contact[hidden]{display:none}
.ct{flex:1;min-width:0;display:flex;flex-direction:column;padding-left:4px}
.ct small{color:var(--muted);font-size:12px;font-weight:600}
.ct b{font-size:16px;font-weight:800;letter-spacing:.2px}
.cbtn{flex:0 0 auto;display:inline-flex;align-items:center;gap:7px;min-height:44px;padding:0 14px;border-radius:12px;font-size:13px;font-weight:800}
.cbtn.call{background:var(--hover);color:var(--primary)}
.cbtn.wa{background:#1FA855;color:#fff}
.note{margin:14px 0 0;padding:12px 14px;border-radius:14px;background:rgba(227,130,50,.14);color:var(--warn);font-size:13px;font-weight:600}
.note[hidden]{display:none}
h2{margin:22px 0 12px;font-size:16px;font-weight:800}

.chips{display:flex;gap:8px;margin-bottom:12px;overflow-x:auto;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:0 0 auto;padding:8px 15px;border:1px solid var(--border);border-radius:999px;background:var(--panel);color:var(--muted);font-size:13px;font-weight:700;cursor:pointer}
.chip.on{border-color:var(--primary);background:var(--primary);color:var(--on)}
.list{display:grid;gap:10px}
.offer{position:relative;padding:14px;border-radius:18px;background:var(--panel);border:1px solid var(--border);box-shadow:var(--shadow)}
.offer-name{margin:0;padding-right:46px;font-size:15px;font-weight:800;line-height:1.3;overflow-wrap:anywhere}
.olg{display:none;position:absolute;top:12px;right:12px;width:34px;height:34px;border-radius:10px;background-color:#0B0B0B;background-position:center;background-size:cover;background-repeat:no-repeat}
.sheet{position:relative}
.sheet .olg{top:18px;right:18px;width:40px;height:40px}
#bt{padding-right:52px}
.cat{display:inline-block;margin-top:6px;padding:2px 10px;border-radius:999px;background:var(--hover);color:var(--primary);font-size:11px;font-weight:700}
.offer-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:10px}
.offer-price{display:flex;align-items:baseline;gap:5px}
.offer-price small{color:var(--muted);font-size:13px;font-weight:700}
.offer-price strong{font-size:26px;font-weight:800;letter-spacing:-.8px;line-height:1}
.buy{flex:0 0 auto;min-width:112px;min-height:42px;padding:0 20px;border:0;border-radius:12px;background:var(--primary);color:var(--on);font-size:14px;font-weight:800;cursor:pointer}
.buy:active:not(:disabled){background:var(--primary-d)}
.buy:disabled{opacity:.4;cursor:not-allowed}
.empty{padding:28px 16px;border:1px dashed var(--border);border-radius:16px;color:var(--muted);text-align:center}
.foot{margin:26px 0 0;color:var(--muted);font-size:12px;text-align:center}

.scrim{position:fixed;inset:0;z-index:50;display:flex;align-items:flex-end;justify-content:center;background:rgba(20,14,60,.58)}
.scrim[hidden]{display:none}
.sheet{width:min(100%,520px);max-height:92vh;overflow-y:auto;padding:22px 18px 26px;border-radius:24px 24px 0 0;background:var(--panel);animation:up .22s ease-out}
.sheet h3{margin:0;font-size:18px;font-weight:800;line-height:1.3}
.sub{margin:4px 0 16px;color:var(--muted);font-size:14px}
#bp{display:inline-block;margin:10px 0 16px;padding:6px 14px;border-radius:12px;background:var(--hover);color:var(--primary);font-size:16px;font-weight:800}
.seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin-bottom:16px;border-radius:14px;background:var(--bg)}
.seg button{min-height:40px;border:0;border-radius:11px;background:transparent;color:var(--muted);font-size:13px;font-weight:700;cursor:pointer}
.seg button[aria-pressed="true"]{background:var(--primary);color:var(--on)}
label{display:flex;flex-direction:column;gap:6px;margin-bottom:14px;color:var(--muted);font-size:13px;font-weight:700}
label[hidden]{display:none}
input{width:100%;min-height:50px;padding:10px 14px;border:1.5px solid var(--border);border-radius:12px;background:var(--bg);color:var(--text);font-size:16px;font-weight:600}
input:focus{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px var(--hover)}
button:focus-visible,a:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.err{min-height:18px;margin:0 0 8px;color:var(--red);font-size:13px;font-weight:600}
.row{display:grid;grid-template-columns:1fr 1.7fr;gap:10px}
.go,.ghost{display:flex;align-items:center;justify-content:center;min-height:50px;padding:0 16px;border-radius:14px;font-size:15px;font-weight:800;cursor:pointer}
.go{border:0;background:var(--primary);color:var(--on)}
.go:disabled{opacity:.5;cursor:not-allowed}
.ghost{border:1.5px solid var(--border);background:transparent;color:var(--text)}
.state{text-align:center;padding:10px 0 4px}
.state h3{margin-top:16px}
.state .sub{margin:6px auto 18px;max-width:340px}
.spin{width:60px;height:60px;margin:0 auto;border:5px solid var(--hover);border-top-color:var(--primary);border-radius:50%;animation:rot .9s linear infinite}
.spin.ok,.spin.bad,.spin.warn{display:grid;place-items:center;animation:none;border:0;font-size:28px;font-weight:800}
.spin.ok{background:rgba(18,161,80,.15);color:var(--green)}
.spin.bad{background:rgba(217,45,32,.13);color:var(--red)}
.spin.warn{background:rgba(227,130,50,.16);color:var(--warn)}
.go[hidden],.help[hidden]{display:none}
.help{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}
.help .cbtn{justify-content:center}
.hx{margin-top:26px;padding:16px 14px 14px;border-radius:20px;background:linear-gradient(160deg,#1B1259 0%,#3A28A8 100%);color:#fff;text-align:center}
.hx-by{margin:0;font-size:10px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;opacity:.7}
.hx-name{margin:4px 0 3px;font-size:17px;font-weight:800;letter-spacing:1.2px}
.hx-line{margin:0 auto;max-width:300px;font-size:12px;opacity:.85}
.hx-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:12px 0}
.hx-item{padding:9px 6px;border:1px solid rgba(255,255,255,.16);border-radius:12px;background:rgba(255,255,255,.08);font-size:11px;font-weight:700;line-height:1.3}
.hx-item span{display:block;margin-bottom:3px;font-size:17px}
.hx-ask{margin:0 0 8px;font-size:13px;font-weight:800}
.hx-btns{display:grid;gap:8px}
.hx-btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:6px 12px;border-radius:12px;font-size:13px;font-weight:800}
.hx-btn.wa{background:#1FA855;color:#fff}
.hx-btn.mail{background:#fff;color:#2B1D8F}
.hx-wa{width:18px;height:18px;background:#fff;-webkit-mask:url(https://cdn.jsdelivr.net/npm/simple-icons@13/icons/whatsapp.svg) center/contain no-repeat;mask:url(https://cdn.jsdelivr.net/npm/simple-icons@13/icons/whatsapp.svg) center/contain no-repeat}
.hx-copy{margin:10px 0 0;font-size:10px;opacity:.65;overflow-wrap:anywhere}
.nf{max-width:420px;margin:30vh auto 0;padding:0 20px;text-align:center}
.nf h1{font-size:22px}
.timer{display:flex;align-items:baseline;justify-content:space-between;margin:10px 0 6px}
.timer b{font-size:26px;font-weight:800;letter-spacing:-.5px}
.timer span{color:var(--muted);font-size:13px;font-weight:600}
.bar{height:8px;margin-bottom:14px;border-radius:99px;background:var(--hover);overflow:hidden}
.bar i{display:block;height:100%;width:100%;background:var(--primary);transition:width 1s linear}
.steps{display:grid;gap:10px;margin:0 0 12px;padding:0;list-style:none;counter-reset:s}
.steps li{position:relative;padding:12px 12px 12px 50px;border:1px solid var(--border);border-radius:14px;background:var(--bg);font-size:14px;line-height:1.45}
.steps li::before{counter-increment:s;content:counter(s);position:absolute;left:12px;top:12px;width:26px;height:26px;display:grid;place-items:center;border-radius:50%;background:var(--primary);color:var(--on);font-size:13px;font-weight:800}
.copyrow{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px}
.copyrow strong{font-size:22px;font-weight:800;letter-spacing:.5px}
.cp{min-height:38px;padding:0 14px;border:0;border-radius:10px;background:var(--hover);color:var(--primary);font-size:13px;font-weight:800;cursor:pointer}
.must{margin:0 0 14px;padding:12px 14px;border-radius:14px;background:rgba(227,130,50,.14);color:var(--warn);font-size:13px;font-weight:600;line-height:1.5}
.hint{margin:-6px 0 14px;color:var(--muted);font-size:13px}
@keyframes up{from{transform:translateY(24px);opacity:0}to{transform:none;opacity:1}}
@keyframes rot{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.sheet{animation:none}.spin{animation-duration:3s}.bar i{transition:none}}
`

const SCRIPT = String.raw`
(function () {
  var D = JSON.parse(document.getElementById('d').textContent);
  var $ = function (id) { return document.getElementById(id); };
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function kes(n) { return Number(n).toLocaleString('en-KE'); }
  function show(p) { return ('0' + String(p).slice(3)).replace(/^(\d{4})(\d{3})(\d{3})$/, '$1 $2 $3'); }
  function okPhone(p) { return /^(?:254|0)?[71]\d{8}$/.test(String(p || '').replace(/[\s+\-]/g, '')); }
  var cat = 'All', cur = null, mode = 'me', run = 0;

  $('nm').textContent = D.name;
  function fit() {
    var e = $('nm'), s = 20;
    e.style.fontSize = s + 'px';
    while (e.scrollWidth > e.clientWidth && s > 11) { s -= 0.5; e.style.fontSize = s + 'px'; }
  }
  fit();
  window.addEventListener('resize', fit);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  if (D.tagline) $('tg').textContent = D.tagline; else $('tg').hidden = true;

  function paintStatus() {
    var open = D.status === 'open';
    $('pill').className = 'pill ' + (open ? 'open' : 'closed');
    $('pill').textContent = open ? 'Open now' : 'Closed';
    var n = $('note');
    n.hidden = open;
    if (!open) n.textContent = D.reason === 'no-till'
      ? 'This store is not ready to take orders yet. Contact the seller.'
      : 'This store is closed right now. Come back later.';
  }
  function paintChips() {
    var box = $('chips'); box.textContent = '';
    var cats = [];
    D.offers.forEach(function (o) { if (cats.indexOf(o.category) < 0) cats.push(o.category); });
    if (cats.length < 2) return;
    ['All'].concat(cats).forEach(function (c) {
      var b = h('button', 'chip' + (c === cat ? ' on' : ''), c); b.type = 'button';
      b.onclick = function () { cat = c; paintChips(); paintList(); };
      box.appendChild(b);
    });
  }
  function paintList() {
    var list = $('list'); list.textContent = '';
    var items = D.offers.filter(function (o) { return cat === 'All' || o.category === cat; });
    if (!items.length) { list.appendChild(h('p', 'empty', 'No offers in this store yet.')); return; }
    items.forEach(function (o) {
      var card = h('article', 'offer');
      card.appendChild(h('span', 'olg'));
      card.appendChild(h('h3', 'offer-name', o.name));
      card.appendChild(h('span', 'cat', o.category));
      var row = h('div', 'offer-row'), price = h('div', 'offer-price');
      price.appendChild(h('small', null, 'KES')); price.appendChild(h('strong', null, kes(o.price)));
      var b = h('button', 'buy', 'Buy now'); b.type = 'button'; b.disabled = D.status !== 'open';
      b.onclick = function () { openBuy(o); };
      row.appendChild(price); row.appendChild(b); card.appendChild(row);
      list.appendChild(card);
    });
  }

  if (D.phone) {
    $('contact').hidden = false;
    $('cnum').textContent = show(D.phone);
    $('ccall').href = 'tel:+' + D.phone;
    $('cwa').href = 'https://wa.me/' + D.phone + '?text=' + encodeURIComponent('Hello, I am buying from ' + D.name);
  }

  function paintHint() {
    $('bh').textContent = 'A payment prompt for KES ' + kes(cur.price) + ' will be sent to the number you pay from. ' +
      (mode === 'other' ? 'The offer will be sent to the second number.' : 'The offer will be sent to the number you pay from.');
  }
  function setMode(m) {
    mode = m;
    $('sm').setAttribute('aria-pressed', m === 'me');
    $('so').setAttribute('aria-pressed', m === 'other');
    $('lr').hidden = m !== 'other';
    if (cur) paintHint();
  }
  $('sm').onclick = function () { setMode('me'); };
  $('so').onclick = function () { setMode('other'); };

  var KEY = 'sl-order:' + D.username, timerId = 0, finished = false, curId = '', endAt = 0, TOTAL = 600000;
  function saveOrder(id) { try { localStorage.setItem(KEY, JSON.stringify({ id: id, at: Date.now() })); } catch (e) {} }
  function forgetOrder() { try { localStorage.removeItem(KEY); } catch (e) {} }
  function stopClock() { if (timerId) { clearInterval(timerId); timerId = 0; } }
  function closeBuy() { run++; stopClock(); if (finished) forgetOrder(); $('bsheet').hidden = true; }
  $('bc').onclick = closeBuy;
  $('sx').onclick = closeBuy;
  $('pclose').onclick = closeBuy;
  $('bsheet').onclick = function (e) { if (e.target === this) closeBuy(); };

  function copy(text, btn) {
    var label = btn.textContent;
    function ok() { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = label; }, 1500); }
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(ok, function () {}); return; }
    var x = document.createElement('textarea'); x.value = text; document.body.appendChild(x); x.select();
    try { document.execCommand('copy'); ok(); } catch (e) {}
    x.remove();
  }
  function clock() {
    var left = Math.max(0, endAt - Date.now()), m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    $('pc').textContent = left > 0 ? m + ':' + (s < 10 ? '0' : '') + s : 'Checking\u2026';
    $('pb').style.width = Math.min(100, left / TOTAL * 100) + '%';
  }
  function showPay(s) {
    $('bform').hidden = true; $('bstate').hidden = true; $('bpay').hidden = false;
    $('pt').textContent = s.offer + ' \u00b7 KES ' + kes(s.price);
    $('ptill').textContent = s.till; $('pamt').textContent = 'KES ' + kes(s.price);
    $('pfrom').textContent = show(s.from); $('pto').textContent = show(s.to);
    $('cpt').onclick = function () { copy(String(s.till), this); };
    $('cpa').onclick = function () { copy(String(s.price), this); };
    endAt = Date.now() + s.left; stopClock(); clock(); timerId = setInterval(clock, 1000);
  }

  function openBuy(o) {
    cur = o; finished = false; stopClock();
    $('bt').textContent = o.name;
    $('bp').textContent = 'KES ' + kes(o.price);
    $('bform').hidden = false; $('bstate').hidden = true; $('bpay').hidden = true;
    $('be').textContent = ''; $('bg').disabled = false; $('bg').textContent = 'Send payment prompt';
    $('fp').value = ''; $('fr').value = '';
    setMode('me');
    paintHint();
    $('bsheet').hidden = false;
  }
  function fail(msg) { $('be').textContent = msg; }
  function state(kind, title, text, done, help) {
    finished = !!done; stopClock();
    $('bform').hidden = true; $('bpay').hidden = true; $('bstate').hidden = false;
    var s = $('spin'); s.className = 'spin' + (kind === 'ok' ? ' ok' : kind === 'bad' ? ' bad' : kind === 'warn' ? ' warn' : '');
    s.textContent = kind === 'ok' ? '\u2713' : kind === 'bad' ? '\u2715' : kind === 'warn' ? '!' : '';
    $('st').textContent = title; $('sd').textContent = text; $('sx').hidden = !done;
    $('help').hidden = !(help && D.phone);
    if (help && D.phone) {
      $('hcall').href = 'tel:+' + D.phone;
      $('hwa').href = 'https://wa.me/' + D.phone + '?text=' + encodeURIComponent('Hello, I need help with my order: ' + help + '.');
    }
  }
  function poll(id, my, n) {
    if (my !== run) return;
    fetch('/s/api/order/' + id).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (x) {
      if (my !== run) return;
      if (!x.ok) { forgetOrder(); return state('bad', 'Order not found', 'Please start a new order.', true); }
      var s = x.j, to = s.to ? show(s.to) : '', what = s.offer + ' to ' + to;
      if (s.status === 'delivered') return state('ok', 'Done', s.offer + ' was sent to ' + to + '.', true);
      if (s.status === 'failed') return state('bad', 'Purchase failed', 'Kindly contact the seller. If you paid, your payment was received, so please do not pay again.', true, what);
      if (s.status === 'review') return state('warn', 'Checking your order', 'Kindly contact the seller if the offer does not arrive.', true, what);
      if (s.status === 'expired') return state('bad', 'Order expired', 'We did not receive your payment in time. If you already paid, contact the seller. If not, start a new order.', true, what);
      if (s.status === 'cancelled') return state('bad', 'Payment not completed', s.message || 'You were not charged.', true);
      if (s.status === 'pending') {
        state('wait', 'Check your phone', 'A M-Pesa prompt for KES ' + kes(s.price) + ' was sent to ' + show(s.from) + '. Enter your M-Pesa PIN to pay. This page updates by itself.', false);
        $('sx').hidden = false; // lets them close the page and come back later
      } else if (s.status === 'awaiting') showPay(s);
      else if (s.stalled) state('warn', 'Not confirmed yet', 'If you have not received your offer, kindly contact the seller. Please do not pay again.', true, what);
      else state('wait', 'Payment received', 'Kindly wait as we send your offer...', false);
      if (n >= 400) return state('warn', 'Taking longer than usual', 'Kindly contact the seller if the offer does not arrive.', true, what);
      setTimeout(function () { poll(id, my, n + 1); }, 3000);
    }).catch(function () { if (n < 400) setTimeout(function () { poll(id, my, n + 1); }, 4000); });
  }
  $('pcheck').onclick = function () { if (curId) { var my = ++run; poll(curId, my, 0); } };
  $('bg').onclick = function () {
    var payer = $('fp').value, rec = $('fr').value, other = mode === 'other';
    if (!okPhone(payer)) return fail('Enter the M-Pesa number you will pay from, for example 0712 345 678.');
    if (other && !okPhone(rec)) return fail('Enter a valid number to receive the offer.');
    fail(''); $('bg').disabled = true;
    var my = ++run;
    fetch('/s/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: D.username, offerId: cur.id, payerPhone: payer, forOther: other, recipientPhone: rec }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) { $('bg').disabled = false; return fail(x.j.error || 'Could not create your order.'); }
        curId = x.j.orderId; saveOrder(curId);
        poll(curId, my, 0);
      })
      .catch(function () { $('bg').disabled = false; fail('No connection. Check your internet and try again.'); });
  };
  // Coming back from the M-PESA app: pick the order up again
  (function resume() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
    if (!saved || !saved.id || Date.now() - saved.at > 3 * 3600000) { forgetOrder(); return; }
    curId = saved.id; var my = ++run;
    $('bsheet').hidden = false;
    state('wait', 'Checking your order', 'One moment...', false);
    poll(curId, my, 0);
  })();

  function isDark() {
    var t = document.documentElement.dataset.theme;
    return t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  function paintMode() {
    var d = isDark();
    $('mode').innerHTML = d ? SUN : MOON;
    $('mode').setAttribute('aria-label', d ? 'Switch to light mode' : 'Switch to dark mode');
  }
  $('mode').onclick = function () {
    var n = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = n;
    try { localStorage.setItem('sl-theme', n); } catch (e) {}
    paintMode();
  };
  paintMode();
  paintStatus(); paintChips(); paintList();
  setInterval(function () {
    fetch('/s/api/store/' + D.username).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.status) { D.status = j.status; D.reason = j.reason; paintStatus(); paintList(); }
    }).catch(function () {});
  }, 30000);
})();
`

const ICON_PHONE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 3.5h3l1.4 4-2 1.3a11 11 0 0 0 5.2 5.2l1.3-2 4 1.4v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.6 5.7 2 2 0 0 1 6.6 3.5z"/></svg>'
const ICON_CHAT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20l1.2-4A8 8 0 1 1 8.4 19z"/></svg>'

export function storePage(d) {
  const json = JSON.stringify(d).replace(/</g, '\\u003c')
  const title = esc(d.name)
  const initial = esc((String(d.name || '?').trim().charAt(0) || '?').toUpperCase())
  const logoHtml = LOGO
    ? `<img src="${LOGO}" alt="${initial}" onerror="this.replaceWith(this.alt)">`
    : initial
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="format-detection" content="telephone=no">
<title>${title}</title>
<meta name="description" content="Buy data bundles from ${title}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="Buy data bundles from ${title}">
<meta property="og:image" content="/s/logo.png">
<meta name="theme-color" content="#2B1D8F">
<link rel="icon" href="/s/logo.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap" rel="stylesheet">
<script>try{var t=localStorage.getItem('sl-theme');if(t)document.documentElement.dataset.theme=t}catch(e){}</script>
<style>${CSS}</style>
${LOGO ? `<style>.olg{display:block;background-image:url("${LOGO}")}</style>` : ''}
</head><body>
<header class="hero"><div class="wrap">
  <div class="top">
    <div class="logo">${logoHtml}</div>
    <div class="who">
      <h1 id="nm"></h1>
      <div class="meta"><span class="pill" id="pill"></span><button class="mode" id="mode" type="button"></button></div>
      <p class="tagline" id="tg"></p>
    </div>
  </div>
</div></header>

<main class="wrap body">
  <section class="contact" id="contact" hidden>
    <div class="ct"><small>Need help? Contact the seller</small><b id="cnum"></b></div>
    <a class="cbtn call" id="ccall" href="#">${ICON_PHONE}Call</a>
    <a class="cbtn wa" id="cwa" href="#" target="_blank" rel="noopener">${ICON_CHAT}Chat</a>
  </section>
  <p class="note" id="note" hidden></p>
  <h2>Choose an offer</h2>
  <div class="chips" id="chips"></div>
  <div class="list" id="list"></div>
  <p class="foot">You will get an M-Pesa prompt on your phone. Enter your PIN and your offer is sent right after payment.</p>
  <footer class="hx">
    <p class="hx-by">Powered by</p>
    <h3 class="hx-name">HYBRIX CODEWORKS</h3>
    <p class="hx-line">We turn your business ideas into working technology.</p>
    <div class="hx-grid">
      <div class="hx-item"><span aria-hidden="true">🧩</span>Custom Business Systems</div>
      <div class="hx-item"><span aria-hidden="true">🌐</span>Websites &amp; Online Stores</div>
      <div class="hx-item"><span aria-hidden="true">📱</span>Mobile App Creation</div>
      <div class="hx-item"><span aria-hidden="true">🤖</span>Smart AI Automation</div>
    </div>
    <p class="hx-ask">Need something built? Talk to us</p>
    <div class="hx-btns">
      <a class="hx-btn wa" href="https://wa.me/254797411114?text=Hello%20HYBRIX%20CODEWORKS%2C%20I%20would%20like%20to%20ask%20about%20your%20services." target="_blank" rel="noopener"><i class="hx-wa" aria-hidden="true"></i>WhatsApp 0797 411 114</a>
      <a class="hx-btn mail" href="mailto:hybrixprimeservices@gmail.com?subject=Service%20enquiry"><span aria-hidden="true">✉️</span>Email Us</a>
    </div>
    <p class="hx-copy">hybrixprimeservices@gmail.com<br>Designed and developed by HYBRIX CODEWORKS</p>
  </footer>
</main>

<div class="scrim" id="bsheet" hidden><div class="sheet" role="dialog" aria-label="Buy offer">
  <span class="olg" aria-hidden="true"></span>
  <div id="bform">
    <h3 id="bt"></h3><p id="bp"></p>
    <div class="seg"><button type="button" id="sm" aria-pressed="true">My number</button><button type="button" id="so" aria-pressed="false">Another number</button></div>
    <label>Number you will pay from (M-Pesa)<input id="fp" inputmode="tel" autocomplete="off" placeholder="0712 345 678"></label>
    <label id="lr" hidden>Number to receive the offer<input id="fr" inputmode="tel" placeholder="0712 345 678"></label>
    <p class="hint" id="bh"></p>
    <p class="err" id="be"></p>
    <div class="row"><button class="ghost" id="bc" type="button">Cancel</button><button class="go" id="bg" type="button">Send payment prompt</button></div>
  </div>
  <div id="bpay" hidden>
    <h3 id="pt"></h3>
    <div class="timer"><b id="pc">10:00</b><span>left to pay</span></div>
    <div class="bar"><i id="pb"></i></div>
    <ol class="steps">
      <li>Open <b>M-PESA</b>, choose <b>Lipa na M-PESA</b>, then <b>Buy Goods and Services</b>.</li>
      <li>Enter this <b>Till number</b>:
        <div class="copyrow"><strong id="ptill"></strong><button class="cp" id="cpt" type="button">Copy till</button></div></li>
      <li>Enter this <b>exact amount</b>:
        <div class="copyrow"><strong id="pamt"></strong><button class="cp" id="cpa" type="button">Copy amount</button></div></li>
      <li>Enter your M-PESA PIN and send. Come back here. This page updates by itself.</li>
    </ol>
    <p class="must">Pay from <b id="pfrom"></b> only. The offer will be sent to <b id="pto"></b>. A different amount or paying number will not be recognised.</p>
    <div class="row"><button class="ghost" id="pclose" type="button">Close</button><button class="go" id="pcheck" type="button">Check payment status</button></div>
  </div>
  <div class="state" id="bstate" hidden>
    <div class="spin" id="spin"></div><h3 id="st"></h3><p class="sub" id="sd"></p>
    <div class="help" id="help" hidden>
      <a class="cbtn call" id="hcall" href="#">${ICON_PHONE}Call seller</a>
      <a class="cbtn wa" id="hwa" href="#" target="_blank" rel="noopener">${ICON_CHAT}Chat seller</a>
    </div>
    <button class="go" id="sx" type="button" hidden style="width:100%">Close</button>
  </div>
</div></div>

<script type="application/json" id="d">${json}</script>
<script>${SCRIPT}</script>
</body></html>`
}

export function notFoundPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Store not found</title><style>${CSS}</style></head><body><main class="nf"><h1>Store not found</h1><p class="sub">Check the link and try again.</p></main></body></html>`
}