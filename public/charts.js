/* Tiny SVG charts: no dependencies. */
const Charts = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

  // Area/line chart with grid, glow and hover tooltip. values: [{x: label, y: number}]
  function area(host, values, { fmtY = (v) => v.toFixed(4), tipFmt, gridLines = 4, dots = true } = {}) {
    host.innerHTML = '';
    const W = host.clientWidth || 600, H = host.clientHeight || 240, pl = 6, pr = 52, pt = 14, pb = 22;
    const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
    const ys = values.map((v) => v.y), lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo || hi || 1) * 0.12, min = Math.max(0, lo - pad), max = hi + pad;
    const X = (i) => pl + (i / Math.max(values.length - 1, 1)) * (W - pl - pr);
    const Y = (v) => pt + (1 - (v - min) / (max - min || 1)) * (H - pt - pb);
    const id = 'g' + Math.random().toString(36).slice(2, 7);
    const defs = mk('defs', {});
    const lg = mk('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 });
    lg.append(mk('stop', { offset: 0, 'stop-color': '#cfe6c1', 'stop-opacity': .35 }), mk('stop', { offset: 1, 'stop-color': '#cfe6c1', 'stop-opacity': 0 }));
    defs.append(lg); svg.append(defs);
    for (let i = 0; i <= gridLines; i++) {
      const y = pt + (i / gridLines) * (H - pt - pb);
      svg.append(mk('line', { x1: pl, x2: W - pr, y1: y, y2: y, stroke: 'rgba(255,255,255,.06)', 'stroke-dasharray': '3 4' }));
      const t = mk('text', { x: W - pr + 8, y: y + 4, fill: '#5f5c55', 'font-size': 10 });
      t.textContent = fmtY(max - (i / gridLines) * (max - min)); svg.append(t);
    }
    const pts = values.map((v, i) => [X(i), Y(v.y)]);
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], mx = (x0 + x1) / 2; d += `C${mx.toFixed(1)},${y0.toFixed(1)} ${mx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`; }
    svg.append(mk('path', { d: `${d}L${X(values.length - 1)},${H - pb}L${X(0)},${H - pb}Z`, fill: `url(#${id})` }));
    const line = mk('path', { d, fill: 'none', stroke: '#cfe6c1', 'stroke-width': 2, 'stroke-linejoin': 'round', style: 'filter:drop-shadow(0 0 6px rgba(255,205,0,.6))' });
    svg.append(line);
    const len = line.getTotalLength ? null : 0;
    [0, Math.floor(values.length / 2), values.length - 1].forEach((i) => {
      if (!values[i]) return;
      const t = mk('text', { x: X(i), y: H - 6, fill: '#5f5c55', 'font-size': 10, 'text-anchor': i === 0 ? 'start' : i === values.length - 1 ? 'end' : 'middle' });
      t.textContent = values[i].x; svg.append(t);
    });
    const cross = mk('line', { y1: pt, y2: H - pb, stroke: 'rgba(178,222,168,.4)', 'stroke-dasharray': '3 3', opacity: 0 });
    const dot = mk('circle', { r: 4.5, fill: '#cfe6c1', stroke: '#0b241d', 'stroke-width': 2, opacity: 0 });
    svg.append(cross, dot); host.append(svg);
    const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; host.append(tip);
    const show = (i) => {
      const v = values[i]; if (!v) return;
      const x = X(i), y = Y(v.y);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('opacity', 1);
      dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('opacity', dots ? 1 : 0);
      tip.hidden = false; tip.style.left = Math.min(Math.max(x / W * 100, 18), 78) + '%'; tip.style.top = (y / H * 100) + '%';
      tip.textContent = (tipFmt || fmtY)(v.y, v);
    };
    host.onpointermove = (e) => { const r = host.getBoundingClientRect(); show(Math.round(((e.clientX - r.left) / r.width * W - pl) / (W - pl - pr) * (values.length - 1))); };
    host.onpointerleave = () => show(values.length - 1);
    show(values.length - 1);
    // draw-in animation
    if (line.getTotalLength) { const L = line.getTotalLength(); line.style.strokeDasharray = L; line.style.strokeDashoffset = L; line.getBoundingClientRect(); line.style.transition = 'stroke-dashoffset 1.6s cubic-bezier(.3,.7,.2,1)'; line.style.strokeDashoffset = 0; }
  }

  // Paired bars (in vs paid out)
  function bars(host, pairs) {
    host.innerHTML = '';
    const W = host.clientWidth || 600, H = host.clientHeight || 190, pb = 18;
    const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
    const max = Math.max(...pairs.map((p) => Math.max(p.a, p.b))) || 1, bw = W / pairs.length;
    pairs.forEach((p, i) => {
      const x = i * bw, ha = (p.a / max) * (H - pb - 6), hb = (p.b / max) * (H - pb - 6);
      const r1 = mk('rect', { x: x + bw * .16, y: H - pb, width: bw * .3, height: 0, rx: 2, fill: 'rgba(255,255,255,.14)' });
      const r2 = mk('rect', { x: x + bw * .5, y: H - pb, width: bw * .3, height: 0, rx: 2, fill: '#cfe6c1' });
      svg.append(r1, r2);
      setTimeout(() => {
        [[r1, ha], [r2, hb]].forEach(([r, h]) => { r.style.transition = 'all .9s cubic-bezier(.3,.7,.2,1)'; r.setAttribute('y', H - pb - h); r.setAttribute('height', h); });
      }, 40 + i * 25);
    });
    host.append(svg);
  }
  return { area, bars };
})();
