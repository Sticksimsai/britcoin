/* Shared: config, nav/footer, formatting, wallet, small effects. No build step. */
const App = { cfg: null };

const XICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.2 2.25h3.4l-7.4 8.46L23 21.75h-6.8l-5.3-6.95-6.1 6.95H1.4l7.9-9.05L1 2.25h7l4.8 6.35 5.4-6.35Zm-1.2 17.5h1.9L7.1 4.15H5.1l11.9 15.6Z"/></svg>';

const MARK = '<img class="mk-img" src="/favicon.png" alt="" width="26" height="26">';
function navHtml(active) {
  const l = (href, t) => `<a href="${href}" class="${active === href ? 'on' : ''}">${t}</a>`;
  return `<header class="nav">
    <a class="logo" href="/">${MARK}<span data-brand>Britcoin</span></a>
    <nav class="nav-links" id="navLinks">${l('/#how', 'How it works')}${l('/#tgbp', 'tGBP')}${l('/#calc', 'Calculator')}${l('/docs', 'Docs')}${l('/verify', 'Verify')}<a href="#" class="x" data-x target="_blank" rel="noopener" aria-label="Britcoin on X">${XICON}</a></nav>
    <a class="btn white" href="/dashboard">Dashboard</a>
    <button class="nav-burger" aria-label="Menu" onclick="document.getElementById('navLinks').classList.toggle('open')">
      <svg width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.6"><path d="M3 7h14M3 13h14"/></svg></button>
  </header>`;
}

function footerHtml() {
  return `<footer>
    <nav><a href="/dashboard">Dashboard</a><a href="/#how">How it works</a><a href="/docs">Docs</a><a href="/verify">Verify</a><a href="/terms">Terms &amp; risk</a><a href="#" data-x target="_blank" rel="noopener">X</a></nav>
    <a class="tok" data-token-link target="_blank" rel="noopener" hidden>Token <code data-token-short></code> ↗</a>
  </footer>
  <p class="disc"><span data-brand>Britcoin</span> is an independent memecoin on Solana. It is not legal tender, not a stablecoin, and has nothing to do with the Bank of England, HM Treasury or the digital pound. tGBP is issued by BCP Technologies, which is not affiliated with this project. Payouts depend on trading volume and can be zero. Nothing here is financial advice.</p>`;
}

const fmt = {
  gbp: (n, d = 2) => (n == null ? '—' : '£' + Number(n).toLocaleString('en-GB', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: n !== 0 && Math.abs(n) < 0.01 ? Math.max(d, 4) : d })),
  gold: (n, d = 4) => (n == null ? '—' : Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, Math.min(d, 4)) })),
  num: (n, d = 0) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d })),
  usd: (n) => (n == null ? '' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 4 : 2 })),
  pct: (n, d = 4) => (n == null ? '—' : (n * 100).toLocaleString('en-US', { maximumFractionDigits: d }) + '%'),
  compact: (n) => (n == null ? '—' : Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)),
  short: (a) => (a ? a.slice(0, 4) + '…' + a.slice(-4) : ''),
  ago: (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; },
  clock: (ms) => { ms = Math.max(0, ms); const m = Math.floor(ms / 60000); const s = Math.floor((ms % 60000) / 1000); return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; },
};

function toast(msg, ms = 3200) {
  let t = document.querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
}

async function api(path, opts) {
  const r = await fetch(path, opts && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(opts) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}

/* base58 for signatures (browser has no built-in) */
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}

const Wallet = {
  provider() { return window.phantom?.solana || window.solflare || window.backpack?.solana || window.solana || null; },
  address: null,
  async connect() {
    const p = this.provider();
    if (!p) { window.open('https://phantom.app/', '_blank'); throw new Error('No Solana wallet found. Install Phantom or Solflare.'); }
    const r = await p.connect();
    this.address = (r?.publicKey || p.publicKey).toString();
    localStorage.setItem('brit:w', '1');
    return this.address;
  },
  async sign(action) {
    const ts = Date.now();
    const msg = `${App.cfg.brand.name} | ${action} | ${this.address} | ${ts}`;
    const out = await this.provider().signMessage(new TextEncoder().encode(msg), 'utf8');
    const sig = out.signature || out;
    return { wallet: this.address, ts, signature: b58(sig) };
  },
  async disconnect() { try { await this.provider()?.disconnect(); } catch {} this.address = null; localStorage.removeItem('brit:w'); },
};

function copy(text, label = 'Copied') { navigator.clipboard.writeText(text).then(() => toast(label)); }

function reveal() {
  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))), { threshold: .12 });
  document.querySelectorAll('.reveal, .stagger').forEach((el) => io.observe(el));
}

async function boot(active) {
  document.body.insertAdjacentHTML('afterbegin', navHtml(active));
  const scripts = document.querySelector('body > script');
  scripts.insertAdjacentHTML('beforebegin', footerHtml());
  App.cfg = await api('/api/config');
  const c = App.cfg;
  document.querySelectorAll('[data-brand]').forEach((e) => (e.textContent = c.brand.name));
  document.querySelectorAll('[data-ticker]').forEach((e) => (e.textContent = '$' + c.brand.ticker));
  document.querySelectorAll('[data-tick]').forEach((e) => (e.textContent = c.brand.ticker));
  document.querySelectorAll('[data-x]').forEach((e) => { if (c.brand.xUrl) { e.href = c.brand.xUrl; e.hidden = false; } else e.remove(); });
  document.querySelectorAll('[data-token-link]').forEach((e) => { if (c.tokenMint) { e.href = `https://solscan.io/token/${c.tokenMint}`; e.hidden = false; } });
  document.querySelectorAll('[data-token-short]').forEach((e) => (e.textContent = fmt.short(c.tokenMint)));
  document.querySelectorAll('[data-gbp-mint]').forEach((e) => (e.textContent = c.gbpMint));
  document.querySelectorAll('[data-gbp]').forEach((e) => (e.textContent = c.gbpSymbol));
  document.querySelectorAll('[data-cycle-min]').forEach((e) => (e.textContent = c.cycleMinutes));
  document.title = document.title.replace('Britcoin', c.brand.name);
  reveal();
  return c;
}
