const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const CSS = `
:root{--bg:#031F1D;--panel:#0A2F2C;--hover:#12403B;--border:#1B4D47;--text:#E6F7F1;--muted:#8FB8AE;--primary:#3CD6B5;--on:#031F1D;--green:#4ADE9A;--red:#F07A66;--warn:#E3B659;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--bg:#F2F8F6;--panel:#FFFFFF;--hover:#E4F1ED;--border:#CFE3DD;--text:#0B2724;--muted:#587A72;--primary:#0F8F78;--on:#FFFFFF;--green:#0F8F5A;--red:#C4452F;--warn:#A9740E;color-scheme:light}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:14px/1.5 Inter,system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}
button,input,a{font:inherit}
.wrap{max-width:560px;margin:0 auto;padding:0 16px 40px}
.top{display:flex;align-items:center;gap:14px;padding:22px 0 16px}
.mono{flex:0 0 52px;width:52px;height:52px;display:grid;place-items:center;border-radius:16px;background:var(--primary);color:var(--on);font-size:22px;font-weight:800}
.who{flex:1;min-width:0}
.who h1{margin:0;font-size:19px;line-height:1.25;font-weight:800;letter-spacing:-.2px;overflow-wrap:anywhere}
.tagline{margin:3px 0 0;color:var(--muted);font-size:12px}
.pill{flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;background:var(--hover);color:var(--muted);font-size:12px;font-weight:700}
.pill::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.pill.open{color:var(--green);background:rgba(74,222,154,.14)}
.pill.closed{color:var(--red);background:rgba(240,122,102,.14)}
.contact{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:1px solid var(--border);border-radius:14px;background:var(--panel);color:var(--text);text-align:left;cursor:pointer}
.contact:hover{border-color:var(--primary)}
.ci{flex:0 0 38px;width:38px;height:38px;display:grid;place-items:center;border-radius:12px;background:rgba(60,214,181,.14);color:var(--primary)}
.ct{flex:1;min-width:0;display:flex;flex-direction:column}
.ct b{font-size:13px}
.ct small{color:var(--muted);font-size:12px}
.cgo{color:var(--primary);font-size:11px;font-weight:700}
.note{margin:14px 0 0;padding:11px 13px;border:1px dashed var(--border);border-radius:12px;color:var(--warn);font-size:12px;line-height:1.5}
h2{margin:24px 0 12px;font-size:15px;font-weight:800}
.chips{display:flex;gap:7px;margin-bottom:12px;overflow-x:auto}
.chip{flex:0 0 auto;padding:7px 12px;border:1px solid var(--border);border-radius:999px;background:var(--panel);color:var(--muted);font-size:11px;font-weight:600;cursor:pointer}
.chip.on{border-color:var(--primary);background:var(--primary);color:var(--on)}
.list{display:grid;gap:12px}
.tag{display:flex;border-radius:14px;background:var(--panel);overflow:hidden}
.tag-main{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:space-between;gap:12px;padding:14px 12px 12px 16px}
.tag-main b{font-size:14px;line-height:1.4;overflow-wrap:anywhere}
.tag-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.cat{color:var(--muted);font-size:11px}
.buy{padding:8px 18px;border:0;border-radius:10px;background:var(--primary);color:var(--on);font-size:12px;font-weight:800;cursor:pointer}
.buy:disabled{opacity:.4;cursor:not-allowed}
.tag-price{position:relative;min-width:92px;display:flex;flex-direction:column;align-items:flex-end;justify-content:center;padding:12px 16px 12px 18px;border-left:2px dashed var(--border)}
.tag-price::before,.tag-price::after{content:"";position:absolute;left:-8px;width:14px;height:14px;border-radius:50%;background:var(--bg)}
.tag-price::before{top:-7px}.tag-price::after{bottom:-7px}
.tag-price small{color:var(--muted);font-size:10px;font-weight:700}
.tag-price strong{color:var(--primary);font-size:26px;font-weight:800;letter-spacing:-.7px;line-height:1.1}
.empty{padding:26px 16px;border:1px dashed var(--border);border-radius:14px;color:var(--muted);text-align:center}
.foot{margin:30px 0 0;color:var(--muted);font-size:11px;text-align:center}
.scrim{position:fixed;inset:0;z-index:50;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,5,15,.62)}
.scrim[hidden]{display:none}
.sheet{width:min(100%,520px);max-height:92vh;overflow-y:auto;padding:20px 18px 24px;border:1px solid var(--border);border-bottom:0;border-radius:20px 20px 0 0;background:var(--panel);animation:up .22s ease-out}
.sheet h3{margin:0;font-size:16px;font-weight:800}
.sub{margin:4px 0 14px;color:var(--muted);font-size:13px}
.seg{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin-bottom:14px;border:1px solid var(--border);border-radius:12px;background:var(--bg)}
.seg button{min-height:38px;border:0;border-radius:9px;background:transparent;color:var(--muted);font-size:12px;font-weight:700;cursor:pointer}
.seg button[aria-pressed="true"]{background:var(--primary);color:var(--on)}
label{display:flex;flex-direction:column;gap:6px;margin-bottom:12px;color:var(--muted);font-size:12px;font-weight:600}
label[hidden]{display:none}
input{width:100%;min-height:46px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg);color:var(--text);font-size:15px}
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--primary);outline-offset:2px}
.err{min-height:18px;margin:0 0 8px;color:var(--red);font-size:12px}
.row{display:grid;grid-template-columns:1fr 1.6fr;gap:10px}
.go,.ghost{display:flex;align-items:center;justify-content:center;min-height:46px;padding:0 16px;border-radius:12px;font-size:14px;font-weight:800;text-decoration:none;cursor:pointer}
.go{border:0;background:var(--primary);color:var(--on)}
.go:disabled{opacity:.5;cursor:not-allowed}
.ghost{border:1px solid var(--border);background:transparent;color:var(--text);margin-top:10px}
.row .ghost{margin-top:0}
.link{display:block;margin:12px auto 0;border:0;background:transparent;color:var(--muted);cursor:pointer}
.state{text-align:center;padding:10px 0 4px}
.state h3{margin-top:14px}
.spin{width:44px;height:44px;margin:0 auto;border:4px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:rot .9s linear infinite}
.spin.ok,.spin.bad{display:grid;place-items:center;animation:none;border:0;font-size:22px;font-weight:800}
.spin.ok{background:rgba(74,222,154,.16);color:var(--green)}
.spin.bad{background:rgba(240,122,102,.16);color:var(--red)}
.nf{max-width:420px;margin:30vh auto 0;padding:0 20px;text-align:center}
@keyframes up{from{transform:translateY(24px);opacity:0}to{transform:none;opacity:1}}
@keyframes rot{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.sheet,.spin{animation:none}}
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
    $('pill').textContent = open ? 'Open' : 'Closed';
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
      var card = h('article', 'tag'), main = h('div', 'tag-main'), row = h('div', 'tag-row');
      main.appendChild(h('b', null, o.name));
      row.appendChild(h('span', 'cat', o.category));
      var b = h('button', 'buy', 'Buy'); b.type = 'button'; b.disabled = D.status !== 'open';
      b.onclick = function () { openBuy(o); };
      row.appendChild(b); main.appendChild(row);
      var price = h('div', 'tag-price'); price.appendChild(h('small', null, 'KES')); price.appendChild(h('strong', null, kes(o.price)));
      card.appendChild(main); card.appendChild(price); list.appendChild(card);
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
    var s = $('spin'); s.className = 'spin' + (kind === 'ok' ? ' ok' : kind === 'bad' ? ' bad' : '');
    s.textContent = kind === 'ok' ? '\u2713' : kind === 'bad' ? '\u2715' : '';
    $('st').textContent = title; $('sd').textContent = text; $('sx').hidden = !done;
  }
  function poll(id, my, n) {
    if (my !== run) return;
    fetch('/s/api/order/' + id).then(function (r) { return r.json(); }).then(function (s) {
      if (my !== run) return;
      var to = s.to ? show(s.to) : '';
      if (s.status === 'delivered') return state('ok', 'Done', s.offer + ' was sent to ' + to + '.', true);
      if (s.status === 'failed') return state('wait', 'Payment received', 'Your payment reached the store, but the offer has not been sent yet. Contact the store and they will sort it out.', true);
      if (s.status === 'review') return state('wait', 'Checking your order', 'The store is checking your payment. Contact the store if the offer does not arrive.', true);
      if (s.status === 'cancelled') return state('bad', 'Payment not completed', s.message || 'You were not charged.', true);
      if (n >= 80) return state('wait', 'Still working', 'You can close this page. Contact the store if the offer does not arrive.', true);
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
<style>${CSS}</style>
</head><body>
<div class="wrap">
  <header class="top">
    <div class="mono" id="mono"></div>
    <div class="who"><h1 id="nm"></h1><p class="tagline" id="tg"></p></div>
    <span class="pill" id="pill"></span>
  </header>
  <button type="button" class="contact" id="contact" hidden>
    <span class="ci">${ICON_PHONE}</span>
    <span class="ct"><b id="cname"></b><small id="cnum"></small></span>
    <span class="cgo">Call or chat</span>
  </button>
  <p class="note" id="note" hidden></p>
  <h2>Choose an offer</h2>
  <div class="chips" id="chips"></div>
  <div class="list" id="list"></div>
  <p class="foot">Powered by AutoBingwa</p>
</div>

<div class="scrim" id="csheet" hidden><div class="sheet">
  <h3 id="ch"></h3><p class="sub" id="cn"></p>
  <a class="go" id="ccall" href="#">Call</a>
  <a class="ghost" id="cwa" href="#" target="_blank" rel="noopener">Chat on WhatsApp</a>
  <button class="link" type="button" id="cclose">Close</button>
</div></div>

<div class="scrim" id="bsheet" hidden><div class="sheet" role="dialog" aria-label="Buy offer">
  <div id="bform">
    <h3 id="bt"></h3><p class="sub" id="bp"></p>
    <div class="seg"><button type="button" id="sm" aria-pressed="true">My number</button><button type="button" id="so" aria-pressed="false">Another number</button></div>
    <label>Your name<input id="fn" autocomplete="name" maxlength="40"></label>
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