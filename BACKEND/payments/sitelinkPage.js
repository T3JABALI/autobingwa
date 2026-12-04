const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const CSS = `
:root{--bg:#F4F3FB;--panel:#FFFFFF;--hover:#EEEAFE;--border:#E4E2F3;--text:#1B1740;--muted:#6B6A86;--primary:#5B3FE0;--primary-d:#4329C0;--on:#FFFFFF;--green:#12A150;--red:#D92D20;--warn:#B45309;--shadow:0 1px 2px rgba(27,23,64,.06),0 8px 20px rgba(27,23,64,.06);color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#121027;--panel:#1C1938;--hover:#2A2552;--border:#342F5E;--text:#F1EFFF;--muted:#A29FC8;--primary:#8C77FF;--primary-d:#A592FF;--on:#120E2E;--green:#4ADE9A;--red:#F58B7B;--warn:#E3B659;--shadow:none;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:15px/1.5 'Plus Jakarta Sans',Inter,system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}
button,input,a{font:inherit}
.wrap{max-width:560px;margin:0 auto;padding:0 16px}

/* header */
.hero{padding:26px 0 34px;border-radius:0 0 28px 28px;background:linear-gradient(160deg,#2B1D8F 0%,#5B3FE0 62%,#7D63F0 100%);color:#fff}
.top{display:flex;align-items:center;gap:14px}
.mono{flex:0 0 56px;width:56px;height:56px;display:grid;place-items:center;border-radius:17px;background:#fff;color:#5B3FE0;font-size:25px;font-weight:800}
.who{flex:1;min-width:0}
.who h1{margin:0;font-size:21px;line-height:1.2;font-weight:800;letter-spacing:-.3px;overflow-wrap:anywhere}
.tagline{margin:4px 0 0;font-size:13px;opacity:.85}
.pill{flex:0 0 auto;display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;background:rgba(255,255,255,.16);color:#fff;font-size:12px;font-weight:700}
.pill::before{content:"";width:8px;height:8px;border-radius:50%;background:#fff}
.pill.open::before{background:#5EF0A0}
.pill.closed::before{background:#FFB38A}

.body{padding-bottom:40px}
.contact{display:flex;align-items:center;gap:12px;width:100%;margin-top:18px;padding:13px 14px;border:1px solid var(--border);border-radius:16px;background:var(--panel);box-shadow:var(--shadow);color:var(--text);text-align:left;cursor:pointer}
.contact[hidden]{display:none}
.ci{flex:0 0 40px;width:40px;height:40px;display:grid;place-items:center;border-radius:12px;background:var(--hover);color:var(--primary)}
.ct{flex:1;min-width:0;display:flex;flex-direction:column}
.ct b{font-size:14px}
.ct small{color:var(--muted);font-size:12px}
.cgo{color:var(--primary);font-size:12px;font-weight:800}
.note{margin:14px 0 0;padding:12px 14px;border-radius:14px;background:rgba(227,130,50,.14);color:var(--warn);font-size:13px;font-weight:600;line-height:1.5}
.note[hidden]{display:none}
h2{margin:26px 0 12px;font-size:17px;font-weight:800;letter-spacing:-.2px}

/* offers */
.chips{display:flex;gap:8px;margin-bottom:14px;overflow-x:auto;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:0 0 auto;padding:9px 16px;border:1px solid var(--border);border-radius:999px;background:var(--panel);color:var(--muted);font-size:13px;font-weight:700;cursor:pointer}
.chip.on{border-color:var(--primary);background:var(--primary);color:var(--on)}
.list{display:grid;gap:14px}
.offer{padding:16px;border-radius:20px;background:var(--panel);box-shadow:var(--shadow);border:1px solid var(--border)}
.offer-name{margin:0;font-size:17px;font-weight:800;line-height:1.3;overflow-wrap:anywhere}
.cat{display:inline-block;margin-top:8px;padding:3px 11px;border-radius:999px;background:var(--hover);color:var(--primary);font-size:11px;font-weight:700}
.offer-price{display:flex;align-items:baseline;gap:6px;margin:14px 0 14px}
.offer-price small{color:var(--muted);font-size:14px;font-weight:700}
.offer-price strong{font-size:34px;font-weight:800;letter-spacing:-1px;line-height:1}
.buy{display:block;width:100%;min-height:50px;border:0;border-radius:14px;background:var(--primary);color:var(--on);font-size:15px;font-weight:800;cursor:pointer}
.buy:active:not(:disabled){background:var(--primary-d)}
.buy:disabled{opacity:.4;cursor:not-allowed}
.empty{padding:30px 16px;border:1px dashed var(--border);border-radius:16px;color:var(--muted);text-align:center}
.foot{margin:30px 0 0;color:var(--muted);font-size:12px;text-align:center}

/* sheets */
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
.go,.ghost{display:flex;align-items:center;justify-content:center;min-height:50px;padding:0 16px;border-radius:14px;font-size:15px;font-weight:800;text-decoration:none;cursor:pointer}
.go{border:0;background:var(--primary);color:var(--on)}
.go:disabled{opacity:.5;cursor:not-allowed}
.ghost{border:1.5px solid var(--border);background:transparent;color:var(--text);margin-top:10px}
.row .ghost{margin-top:0}
.link{display:block;margin:14px auto 0;border:0;background:transparent;color:var(--muted);cursor:pointer}
.state{text-align:center;padding:10px 0 4px}
.state h3{margin-top:16px}
.state .sub{margin:6px auto 18px;max-width:340px}
.spin{width:60px;height:60px;margin:0 auto;border:5px solid var(--hover);border-top-color:var(--primary);border-radius:50%;animation:rot .9s linear infinite}
.spin.ok,.spin.bad,.spin.warn{display:grid;place-items:center;animation:none;border:0;font-size:28px;font-weight:800}
.spin.ok{background:rgba(18,161,80,.15);color:var(--green)}
.spin.bad{background:rgba(217,45,32,.13);color:var(--red)}
.spin.warn{background:rgba(227,130,50,.16);color:var(--warn)}
.nf{max-width:420px;margin:30vh auto 0;padding:0 20px;text-align:center}
.nf h1{font-size:22px}
@keyframes up{from{transform:translateY(24px);opacity:0}to{transform:none;opacity:1}}
@keyframes rot{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.sheet{animation:none}.spin{animation-duration:3s}}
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

  $('mono').textContent = (D.name.charAt(0) || '?').toUpperCase();
  $('nm').textContent = D.name;
  if (D.tagline) $('tg').textContent = D.tagline; else $('tg').hidden = true;

  function paintStatus() {
    var open = D.status === 'open';
    $('pill').className = 'pill ' + (open ? 'open' : 'closed');
    $('pill').textContent = open ? 'Open now' : 'Closed';
    var n = $('note');
    n.hidden = open;
    if (!open) n.textContent = 'This store is closed right now. Come back later.';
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
      card.appendChild(h('h3', 'offer-name', o.name));
      card.appendChild(h('span', 'cat', o.category));
      var price = h('div', 'offer-price'); price.appendChild(h('small', null, 'KES')); price.appendChild(h('strong', null, kes(o.price)));
      card.appendChild(price);
      var b = h('button', 'buy', 'Buy now'); b.type = 'button'; b.disabled = D.status !== 'open';
      b.onclick = function () { openBuy(o); };
      card.appendChild(b);
      list.appendChild(card);
    });
  }

  if (D.phone) {
    $('contact').hidden = false;
    $('cname').textContent = 'Contact ' + D.contactName;
    $('cnum').textContent = show(D.phone);
    $('contact').onclick = function () {
      $('ch').textContent = 'Contact ' + D.contactName;
      $('cn').textContent = show(D.phone);
      $('ccall').href = 'tel:+' + D.phone;
      $('cwa').href = 'https://wa.me/' + D.phone + '?text=' + encodeURIComponent('Hello, I am buying from ' + D.name);
      $('csheet').hidden = false;
    };
  }
  $('cclose').onclick = function () { $('csheet').hidden = true; };
  $('csheet').onclick = function (e) { if (e.target === this) this.hidden = true; };

  function setMode(m) {
    mode = m;
    $('sm').setAttribute('aria-pressed', m === 'me');
    $('so').setAttribute('aria-pressed', m === 'other');
    $('lr').hidden = m !== 'other';
  }
  $('sm').onclick = function () { setMode('me'); };
  $('so').onclick = function () { setMode('other'); };
  function closeBuy() { run++; $('bsheet').hidden = true; }
  $('bc').onclick = closeBuy;
  $('sx').onclick = closeBuy;
  $('bsheet').onclick = function (e) { if (e.target === this) closeBuy(); };

  function openBuy(o) {
    cur = o;
    $('bt').textContent = o.name;
    $('bp').textContent = 'KES ' + kes(o.price);
    $('bform').hidden = false; $('bstate').hidden = true;
    $('be').textContent = ''; $('bg').disabled = false;
    $('bg').textContent = 'Pay KES ' + kes(o.price);
    try { $('fn').value = localStorage.getItem('sl-n') || ''; $('fp').value = localStorage.getItem('sl-p') || ''; } catch (e) {}
    $('fr').value = '';
    setMode('me');
    $('bsheet').hidden = false;
  }
  function fail(msg) { $('be').textContent = msg; }
  function state(kind, title, text, done) {
    $('bform').hidden = true; $('bstate').hidden = false;
    var s = $('spin'); s.className = 'spin' + (kind === 'ok' ? ' ok' : kind === 'bad' ? ' bad' : kind === 'warn' ? ' warn' : '');
    s.textContent = kind === 'ok' ? '\u2713' : kind === 'bad' ? '\u2715' : kind === 'warn' ? '!' : '';
    $('st').textContent = title; $('sd').textContent = text; $('sx').hidden = !done;
  }
  function poll(id, my, n) {
    if (my !== run) return;
    fetch('/s/api/order/' + id).then(function (r) { return r.json(); }).then(function (s) {
      if (my !== run) return;
      var to = s.to ? show(s.to) : '';
      if (s.status === 'delivered') return state('ok', 'Done', s.offer + ' was sent to ' + to + '.', true);
      if (s.status === 'failed') return state('warn', 'Payment received', 'Your payment reached the store, but the offer has not been sent yet. Contact the store and they will sort it out.', true);
      if (s.status === 'review') return state('warn', 'Checking your order', 'The store is checking your payment. Contact the store if the offer does not arrive.', true);
      if (s.status === 'cancelled') return state('bad', 'Payment not completed', s.message || 'You were not charged.', true);
      if (n >= 80) return state('warn', 'Still working', 'You can close this page. Contact the store if the offer does not arrive.', true);
      if (s.status === 'paid' || s.status === 'delivering') state('wait', 'Payment received', 'Sending ' + s.offer + ' to ' + to + '...', false);
      setTimeout(function () { poll(id, my, n + 1); }, 3000);
    }).catch(function () { if (n < 80) setTimeout(function () { poll(id, my, n + 1); }, 4000); });
  }
  $('bg').onclick = function () {
    var name = $('fn').value.trim(), payer = $('fp').value, rec = $('fr').value, other = mode === 'other';
    if (name.length < 2) return fail('Enter your name.');
    if (!okPhone(payer)) return fail('Enter a valid M-Pesa number, for example 0712 345 678.');
    if (other && !okPhone(rec)) return fail('Enter a valid number to receive the offer.');
    fail(''); $('bg').disabled = true;
    try { localStorage.setItem('sl-n', name); localStorage.setItem('sl-p', payer); } catch (e) {}
    var my = ++run;
    fetch('/s/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: D.username, offerId: cur.id, name: name, payerPhone: payer, forOther: other, recipientPhone: rec }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) { $('bg').disabled = false; return fail(x.j.error || 'Could not start the payment.'); }
        state('wait', 'Check your phone', 'Enter your M-Pesa PIN to pay KES ' + kes(cur.price) + '.', false);
        poll(x.j.orderId, my, 0);
      })
      .catch(function () { $('bg').disabled = false; fail('No connection. Check your internet and try again.'); });
  };

  paintStatus(); paintChips(); paintList();
  setInterval(function () {
    fetch('/s/api/store/' + D.username).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.status) { D.status = j.status; D.reason = j.reason; paintStatus(); paintList(); }
    }).catch(function () {});
  }, 30000);
})();
`

const ICON_PHONE = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 3.5h3l1.4 4-2 1.3a11 11 0 0 0 5.2 5.2l1.3-2 4 1.4v3a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 4.6 5.7 2 2 0 0 1 6.6 3.5z"/></svg>'

export function storePage(d) {
  const json = JSON.stringify(d).replace(/</g, '\\u003c')
  const title = esc(d.name)
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="Buy data bundles from ${title}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="Buy data bundles from ${title}">
<meta name="theme-color" content="#2B1D8F">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head><body>
<header class="hero"><div class="wrap">
  <div class="top">
    <div class="mono" id="mono"></div>
    <div class="who"><h1 id="nm"></h1><p class="tagline" id="tg"></p></div>
    <span class="pill" id="pill"></span>
  </div>
</div></header>

<main class="wrap body">
  <button type="button" class="contact" id="contact" hidden>
    <span class="ci">${ICON_PHONE}</span>
    <span class="ct"><b id="cname"></b><small id="cnum"></small></span>
    <span class="cgo">Call or chat</span>
  </button>
  <p class="note" id="note" hidden></p>
  <h2>Choose an offer</h2>
  <div class="chips" id="chips"></div>
  <div class="list" id="list"></div>
  <p class="foot">Pay with M-Pesa. Your offer is sent right after payment.</p>
</main>

<div class="scrim" id="csheet" hidden><div class="sheet">
  <h3 id="ch"></h3><p class="sub" id="cn"></p>
  <a class="go" id="ccall" href="#">Call</a>
  <a class="ghost" id="cwa" href="#" target="_blank" rel="noopener">Chat on WhatsApp</a>
  <button class="link" type="button" id="cclose">Close</button>
</div></div>

<div class="scrim" id="bsheet" hidden><div class="sheet" role="dialog" aria-label="Buy offer">
  <div id="bform">
    <h3 id="bt"></h3><p id="bp"></p>
    <div class="seg"><button type="button" id="sm" aria-pressed="true">My number</button><button type="button" id="so" aria-pressed="false">Another number</button></div>
    <label>Your name<input id="fn" autocomplete="name" maxlength="40" placeholder="e.g. Mary Wanjiku"></label>
    <label>Your M-Pesa number<input id="fp" inputmode="tel" autocomplete="tel" placeholder="0712 345 678"></label>
    <label id="lr" hidden>Number to receive the offer<input id="fr" inputmode="tel" placeholder="0712 345 678"></label>
    <p class="err" id="be"></p>
    <div class="row"><button class="ghost" id="bc" type="button">Cancel</button><button class="go" id="bg" type="button">Pay</button></div>
  </div>
  <div class="state" id="bstate" hidden>
    <div class="spin" id="spin"></div><h3 id="st"></h3><p class="sub" id="sd"></p>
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