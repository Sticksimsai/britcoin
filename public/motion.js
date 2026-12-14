/* Motion: word reveals, scroll-linked 3D window, cursor glow, count-ups, parallax coins. */
const Motion = (() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover)').matches;

  function countTo(node, to, decimals = 2, ms = 1400) {
    if (to == null || !node) return;
    const from = Number(node.dataset.v || 0);
    node.dataset.v = to;
    if (still) { node.textContent = fmt.gold(to, decimals); return; }
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - p, 4);
      node.textContent = fmt.gold(from + (to - from) * e, decimals);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // Wrap each word in a span so headings can blur-rise in, word by word.
  function splitWords(el) {
    let i = 0;
    const walk = (node) => {
      [...node.childNodes].forEach((c) => {
        if (c.nodeType === 3) {
          const frag = document.createDocumentFragment();
          c.textContent.split(/(\s+)/).forEach((part) => {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.append(part); return; }
            const s = document.createElement('span'); s.className = 'w'; s.style.setProperty('--i', i++); s.textContent = part; frag.append(s);
          });
          c.replaceWith(frag);
        } else if (c.nodeType === 1 && c.tagName !== 'BR') walk(c);
      });
    };
    walk(el); el.classList.add('words');
  }

  function reveals() {
    document.querySelectorAll('[data-words]').forEach(splitWords);
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .15 });
    document.querySelectorAll('.words').forEach((el) => io.observe(el));
  }

  function cursorGlow() {
    if (!fine || still) return;
    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest('.card, .step');
      if (card) { const r = card.getBoundingClientRect(); card.style.setProperty('--gx', e.clientX - r.left + 'px'); card.style.setProperty('--gy', e.clientY - r.top + 'px'); }
      const hero = document.querySelector('.hero');
      if (hero && e.clientY < hero.getBoundingClientRect().bottom) { hero.style.setProperty('--mx', e.clientX + 'px'); hero.style.setProperty('--my', e.clientY + scrollY + 'px'); }
    }, { passive: true });
  }

  function scrollFx() {
    const bar = document.querySelector('.progress'), win = document.querySelector('.appwin');
    const coins = document.querySelectorAll('.coin3d');
    let mx = 0, my = 0;
    if (fine && !still) addEventListener('pointermove', (e) => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; frame(); }, { passive: true });
    let ticking = false;
    function frame() {
      if (ticking) return; ticking = true;
      requestAnimationFrame(() => {
        const h = document.documentElement.scrollHeight - innerHeight;
        if (bar) bar.style.transform = `scaleX(${h > 0 ? scrollY / h : 0})`;
        if (win && !still) {
          const r = win.getBoundingClientRect(), p = Math.min(1, Math.max(0, 1 - (r.top - innerHeight * .25) / (innerHeight * .6)));
          win.style.setProperty('--tilt', (18 * (1 - p)).toFixed(2) + 'deg');
          win.style.setProperty('--sc', (0.94 + 0.06 * p).toFixed(3));
        }
        coins.forEach((c, i) => { if (!still) c.style.transform = `translate(${mx * (i ? -26 : 34)}px, ${my * (i ? -20 : 26) - scrollY * (i ? .06 : .1)}px)`; });
        ticking = false;
      });
    }
    addEventListener('scroll', frame, { passive: true }); addEventListener('resize', frame); frame();
  }

  // Count up any [data-count] element the first time it scrolls into view.
  function counters() {
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting) return;
      const el = e.target; io.unobserve(el);
      countTo(el, Number(el.dataset.target || 0), Number(el.dataset.dec || 0), 1600);
    }), { threshold: .4 });
    document.querySelectorAll('[data-count]').forEach((el) => io.observe(el));
    return (el, value, dec) => { el.dataset.target = value; el.dataset.dec = dec; if (el.dataset.v !== undefined) countTo(el, value, dec, 800); };
  }

  let setCount = () => {};
  addEventListener('DOMContentLoaded', () => {
    document.body.insertAdjacentHTML('afterbegin', '<div class="progress"></div>');
    reveals(); cursorGlow(); scrollFx(); setCount = counters();
  });
  return { countTo, count: (...a) => setCount(...a) };
})();
