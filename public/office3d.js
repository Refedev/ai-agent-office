'use strict';
// İzometrik 3D ofis: harici kütüphane yok, yalnızca CSS 3D dönüşümleri.
// Dünya: x sağa, y aşağı, z yukarı (piksel). Karakterlerin ileri yönü +y'dir.
// Herkes kendi masasında oturur; görev gelince genel müdürün masasına gidip görevi alır, masasına döner.
const Office3D = (() => {
  let W = 900, H = 620, ROT = -45, TILT = 56;
  const CELL = 10, SPEED = 150, TURN = 9;
  // Yerleşim: 4 sütun x en az 3 satır oda; ortada genel müdür odası ve iki yanında çay-kahve / TV alanı
  const M = 70, RW = 300, RHH = 270, GAPX = 130, GAPY = 120, CEO_W = 380, DOOR = 90, WALL_H = 66, WALL_T = 6;
  const CEO_ID = 'genel-mudur';

  let view, wrap, scene;
  let handlers = {};
  const cam = { k: 1, x: 0, y: 0, fit: true };
  let COLS = 1, ROWS = 1, blocked = new Uint8Array(1);
  const chars = new Map();
  let bbList = [];
  let pickupPt = null;

  // ---------- Yardımcılar ----------
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    const t = f < 0 ? 0 : 255, p = Math.abs(f);
    r = Math.round((t - r) * p + r); g = Math.round((t - g) * p + g); b = Math.round((t - b) * p + b);
    return `rgb(${r},${g},${b})`;
  }
  function div(cls, css) { const d = document.createElement('div'); d.className = cls; if (css) d.style.cssText = css; return d; }
  function face(parent, css, bg) { const f = div('f', `${css};background:${bg}`); parent.appendChild(f); return f; }
  // Kutu: (x,y,z) alt-sol-arka köşe. Kamera döndürülebildiği için dört yan yüz de çizilir;
  // ama alanı çok küçük (ince/alçak) yüzler çizilmez: sahne çok daha hafif olur.
  function box(x, y, z, w, d, h, c) {
    const b = div('bx', `left:${x}px;top:${y}px;width:${w}px;height:${d}px;transform:translateZ(${z}px)`);
    const raw = c.startsWith('var');
    const S = (f) => (raw ? c : shade(c, f));
    const big = (u, v) => u * v >= 70;
    b.faces = { top: face(b, `width:${w}px;height:${d}px;transform:translateZ(${h}px)`, S(0.16)) };
    if (big(w, h)) {
      b.faces.front = face(b, `width:${w}px;height:${h}px;transform-origin:0 0;transform:translateY(${d}px) rotateX(90deg)`, S(0));
      b.faces.back = face(b, `width:${w}px;height:${h}px;transform-origin:0 0;transform:rotateX(90deg)`, S(-0.08));
    }
    if (big(d, h)) {
      b.faces.left = face(b, `width:${d}px;height:${h}px;transform-origin:0 0;transform:rotateZ(90deg) rotateX(90deg)`, S(-0.18));
      b.faces.right = face(b, `width:${d}px;height:${h}px;transform-origin:0 0;transform:translateX(${w}px) rotateZ(90deg) rotateX(90deg)`, S(-0.3));
    }
    return b;
  }
  function plane(x, y, w, h, z, css) { return div('pl', `left:${x}px;top:${y}px;width:${w}px;height:${h}px;transform:translateZ(${z}px);${css || ''}`); }
  function markRect(x0, y0, x1, y1, pad) {
    const c0 = Math.max(0, Math.floor((x0 - pad) / CELL)), c1 = Math.min(COLS - 1, Math.floor((x1 + pad) / CELL));
    const r0 = Math.max(0, Math.floor((y0 - pad) / CELL)), r1 = Math.min(ROWS - 1, Math.floor((y1 + pad) / CELL));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) blocked[r * COLS + c] = 1;
  }
  function wall(x0, y0, x1, y1, color) {
    const horiz = y0 === y1;
    const len = horiz ? x1 - x0 : y1 - y0;
    if (len <= 0) return;
    scene.appendChild(div('glass', `left:${x0}px;top:${y0}px;width:${len}px;height:${WALL_H}px;--c:${color};transform-origin:0 0;transform:${horiz ? 'rotateX(90deg)' : 'rotateZ(90deg) rotateX(90deg)'}`));
    markRect(Math.min(x0, x1) - WALL_T / 2, Math.min(y0, y1) - WALL_T / 2, Math.max(x0, x1) + WALL_T / 2, Math.max(y0, y1) + WALL_T / 2, 9);
  }
  const angDiff = (a, b) => { let d = (b - a) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return d; };
  const bbSuffix = () => `rotateZ(${-ROT}deg) rotateX(${-TILT}deg)`;
  function addBB(el, x, y, z) { const o = { el, x, y, z }; bbList.push(o); el.style.transform = `translate3d(${x}px,${y}px,${z}px) ${bbSuffix()}`; scene.appendChild(el); return o; }

  // ---------- Yol bulma (A*) ----------
  const cellOf = (x, y) => Math.max(0, Math.min(ROWS - 1, Math.floor(y / CELL))) * COLS + Math.max(0, Math.min(COLS - 1, Math.floor(x / CELL)));
  const ptFree = (x, y) => x >= 0 && y >= 0 && x < W && y < H && !blocked[cellOf(x, y)];
  function nearestFree(cell) {
    if (!blocked[cell]) return cell;
    const cx = cell % COLS, cy = (cell / COLS) | 0;
    for (let rad = 1; rad < 8; rad++) for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== rad) continue;
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= COLS || y >= ROWS) continue;
      if (!blocked[y * COLS + x]) return y * COLS + x;
    }
    return cell;
  }
  function los(a, b) {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4));
    for (let i = 1; i < n; i++) if (!ptFree(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n)) return false;
    return true;
  }
  function findPath(sx, sy, tx, ty) {
    const N = COLS * ROWS;
    const s = nearestFree(cellOf(sx, sy)), t = nearestFree(cellOf(tx, ty));
    const g = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), f = new Float32Array(N), closed = new Uint8Array(N);
    const tcx = t % COLS, tcy = (t / COLS) | 0;
    const hf = (c) => { const dx = Math.abs((c % COLS) - tcx), dy = Math.abs(((c / COLS) | 0) - tcy); return Math.max(dx, dy) + 0.41 * Math.min(dx, dy); };
    const open = [s];
    g[s] = 0; f[s] = hf(s);
    const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    let found = false;
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
      const cur = open.splice(bi, 1)[0];
      if (cur === t) { found = true; break; }
      closed[cur] = 1;
      const cx = cur % COLS, cy = (cur / COLS) | 0;
      for (const [dx, dy] of NB) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const ni = ny * COLS + nx;
        if (blocked[ni] || closed[ni]) continue;
        if (dx && dy && (blocked[cy * COLS + nx] || blocked[ny * COLS + cx])) continue;
        const ng = g[cur] + (dx && dy ? 1.414 : 1);
        if (ng < g[ni]) { g[ni] = ng; came[ni] = cur; f[ni] = ng + hf(ni); if (!open.includes(ni)) open.push(ni); }
      }
    }
    let pts = [];
    if (found) {
      for (let c = t; c !== -1; c = came[c]) pts.push({ x: (c % COLS) * CELL + CELL / 2, y: ((c / COLS) | 0) * CELL + CELL / 2 });
      pts.reverse();
    }
    pts = [{ x: sx, y: sy }, ...pts.slice(1, -1), { x: tx, y: ty }];
    const out = [pts[0]];
    let i = 0;
    while (i < pts.length - 1) {
      let j = pts.length - 1;
      while (j > i + 1 && !los(pts[i], pts[j])) j--;
      out.push(pts[j]);
      i = j;
    }
    return out.slice(1);
  }

  // ---------- Animasyon ----------
  function animate(dur, step) {
    return new Promise((res) => {
      let last = performance.now();
      const t0 = last;
      const tick = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const t = dur <= 0 ? 1 : Math.min(1, (now - t0) / (dur * 1000));
        if (step(t, dt) === true) return res(true);
        if (t >= 1) return res(false);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
  const wait = (s) => animate(s, () => {});

  function render(c) {
    c.root.style.transform = `translate3d(${c.x}px,${c.y}px,0) rotateZ(${(c.h * 180) / Math.PI}deg)`;
    c.bbo.x = c.x; c.bbo.y = c.y;
    c.bb.style.transform = `translate3d(${c.x}px,${c.y}px,${c.bbo.z}px) ${bbSuffix()}`;
  }
  function turnToward(c, target, dt, rate = TURN) {
    const d = angDiff(c.h, target), m = rate * dt;
    c.h += Math.max(-m, Math.min(m, d));
  }
  function paintBubble(c) {
    const txt = c.ov ? c.ov.text : c.stText;
    if (c.bubble.textContent !== txt) c.bubble.textContent = txt;
    c.bubble.className = 'bubble ' + (c.ov ? '' : c.stCls);
  }
  function bubbleOverride(c, text, ms) {
    c.ov = { text, until: performance.now() + ms };
    paintBubble(c);
    setTimeout(() => { if (c.ov && performance.now() >= c.ov.until - 5) { c.ov = null; paintBubble(c); } }, ms + 30);
  }
  function refresh(c) {
    const typing = c.working && c.at === 'desk';
    c.root.classList.toggle('typing', typing);
    c.root.classList.toggle('pretend', !typing && c.at === 'desk');
    if (c.deskEl) c.deskEl.style.setProperty('--scr', typing ? '#5fe0c0' : c.at === 'desk' ? '#4b6a86' : '#2a2b36');
    c.tag.classList.toggle('on', c.working);
  }

  async function walkPath(c, pts, abort) {
    c.root.classList.add('walk');
    for (const p of pts) {
      const sx = c.x, sy = c.y, dx = p.x - sx, dy = p.y - sy;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) continue;
      const th = Math.atan2(-dx, dy);
      const stopped = await animate(dist / SPEED, (t, dt) => {
        if (c.dead || abort()) return true;
        c.x = sx + dx * t; c.y = sy + dy * t;
        turnToward(c, th, dt);
        render(c);
      });
      if (stopped) { c.root.classList.remove('walk'); return false; }
    }
    c.root.classList.remove('walk');
    return true;
  }
  async function standUp(c) {
    const s = c.seat;
    c.root.classList.remove('typing', 'pretend', 'sit');
    c.at = null;
    refresh(c);
    await wait(0.35);
    c.root.classList.add('walk');
    const sx = c.x, sy = c.y;
    await animate(0.45, (t) => { if (c.dead) return true; c.x = sx + (s.ax - sx) * t; c.y = sy + (s.ay - sy) * t; render(c); });
    c.root.classList.remove('walk');
    c.seated = false; c.seat = null;
  }
  async function sitDown(c, seat) {
    await animate(0.4, (t, dt) => { if (c.dead) return true; turnToward(c, seat.h, dt, 7); render(c); });
    if (c.dead) return;
    c.h = seat.h;
    const sx = c.x, sy = c.y;
    c.root.classList.add('walk');
    await animate(0.4, (t) => { if (c.dead) return true; c.x = sx + (seat.x - sx) * t; c.y = sy + (seat.y - sy) * t; render(c); });
    c.root.classList.remove('walk', 'carry');
    c.root.classList.add('sit');
    c.seat = seat; c.seated = true; c.at = 'desk';
    refresh(c);
    await wait(0.3);
  }
  async function goDesk(c) {
    if (c.seated) await standUp(c);
    const path = findPath(c.x, c.y, c.deskSeat.ax, c.deskSeat.ay);
    const ok = await walkPath(c, path, () => c.needPickup);
    if (c.dead || !ok) return;
    await sitDown(c, c.deskSeat);
  }
  async function doPickup(c) {
    c.reportSeated = true;   // (yol ne olursa olsun) masada olunca sunucuya haber ver
    if (!pickupPt || c.id === CEO_ID) return;
    if (c.seated) await standUp(c);
    const path = findPath(c.x, c.y, pickupPt.x, pickupPt.y);
    const ok = await walkPath(c, path, () => false);
    if (c.dead || !ok) return;
    await animate(0.5, (t, dt) => { if (c.dead) return true; turnToward(c, pickupPt.h, dt, 8); render(c); });
    const ceo = chars.get(CEO_ID);
    if (ceo) bubbleOverride(ceo, '📋 görevi veriyor', 1900);
    bubbleOverride(c, '📋 görevi aldı', 1900);
    c.root.classList.add('carry');
    c.reportSeated = true;   // masasına oturunca sunucuya haber ver: iş o zaman başlar
    await wait(1.9);
  }
  async function drive(c) {
    if (c.driving || c.dead) return;
    c.driving = true;
    try {
      for (let g = 0; g < 20 && !c.dead; g++) {
        if (c.needPickup) { c.needPickup = false; await doPickup(c); continue; }
        if (c.at !== 'desk') { await goDesk(c); continue; }
        break;
      }
      if (c.reportSeated && c.at === 'desk' && !c.dead) { c.reportSeated = false; handlers.onSeated && handlers.onSeated(c.id); }
    } finally { c.driving = false; }
  }

  // ---------- Nesneler ----------
  function buildBody(g) {
    const root = div('ch');
    const body = div('cb');
    root.appendChild(body);
    const joint = (cls, x) => { const j = div('jt ' + cls, `left:${x}px;top:0px`); body.appendChild(j); return j; };
    for (const [cls, x] of [['lg l', -5], ['lg r', 5]]) joint(cls, x).appendChild(box(-4, -4, -20, 8, 8, 20, '#3a3f55'));
    body.appendChild(box(-11, -6, 20, 22, 12, 24, g.shirt));
    for (const [cls, x] of [['am l', -15], ['am r', 15]]) {
      const j = joint(cls, x);
      const arm = box(-3.5, -3.5, -20, 7, 7, 20, g.shirt);
      const fs = { front: 0, back: -0.08, left: -0.18, right: -0.3 };
      for (const k of Object.keys(fs)) if (arm.faces[k]) arm.faces[k].style.background = `linear-gradient(to bottom,${shade(g.skin, fs[k])} 0 40%,${shade(g.shirt, fs[k])} 40%)`;
      j.appendChild(arm);
    }
    const head = box(-9, -9, 44, 18, 18, 18, g.skin);
    for (const x of [4, 11]) { const eye = div('eye'); eye.style.cssText = `left:${x}px;top:9px`; head.faces.front.appendChild(eye); }
    body.appendChild(head);
    body.appendChild(box(-9.5, -9.5, 58, 19, 19, 6, g.hair));
    body.appendChild(box(-9.5, -9.5, 44, 19, 5, 16, g.hair));
    return { root, body };
  }
  const lighten = (hex, f) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = (v) => Math.round(v + (255 - v) * f).toString(16).padStart(2, '0');
    return '#' + ch(n >> 16) + ch((n >> 8) & 255) + ch(n & 255);
  };
  // Alt ajan açılınca ajanın arkasında küçük yardımcı karakterler çalışır
  function setHelpers(c, n) {
    n = Math.max(0, Math.min(3, n | 0));
    if (c.helpers.length === n) return;
    for (const h of c.helpers) h.remove();
    c.helpers = [];
    for (let i = 0; i < n; i++) {
      const hb = buildBody({ skin: '#f4d3b4', hair: i % 2 ? '#7a3b1e' : '#2d2a32', shirt: lighten(c.shirt, 0.45) });
      hb.root.classList.add('typing');
      const sd = c.deskSeat, off = (i - (n - 1) / 2) * 30;
      const hx = sd.x - sd.fx * 30 - sd.fy * off, hy = sd.y - sd.fy * 30 + sd.fx * off;
      hb.root.style.transform = `translate3d(${hx}px,${hy}px,0) rotateZ(${(sd.h * 180) / Math.PI}deg) scale(.6)`;
      scene.appendChild(hb.root);
      c.helpers.push(hb.root);
    }
  }
  function makeChar(e) {
    const g = e.gorunum;
    const { root, body } = buildBody(g);
    const paper = div('paper');
    paper.append(box(-5, 8, 22, 10, 1.6, 13, '#fffdf8'));
    body.appendChild(paper);
    // Kameraya dönük etiket: bildirim kutusu + konuşma balonu + ad
    const bb = div('bb');
    const bi = div('bbi');
    const notif = div('notif');
    notif.hidden = true;
    const bubble = div('bubble');
    const tag = div('tag');
    tag.innerHTML = '<i class="dot2"></i><b></b><span class="tk">0</span>';
    tag.querySelector('b').textContent = e.rol;
    bi.append(notif, bubble, tag);
    bb.appendChild(bi);
    const c = {
      id: e.id, rol: e.rol, root, bb, bubble, tag, notif, tk: tag.querySelector('.tk'), bbo: null,
      x: 0, y: 0, h: 0, seat: null, seated: false, at: null, working: false, driving: false, dead: false,
      needPickup: false, lastPickupT: null, deskSeat: null, deskEl: null, stText: '', stCls: '', ov: null, notifId: null,
      helpers: [], shirt: g.shirt,
    };
    root.addEventListener('click', () => handlers.onPick && handlers.onPick(e.id));
    tag.addEventListener('click', () => handlers.onPick && handlers.onPick(e.id));
    notif.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (ev.target.closest('.nx')) handlers.onNotifDismiss && handlers.onNotifDismiss(c.notifId, c.id);
      else handlers.onNotif && handlers.onNotif(c.notifId, c.id);
    });
    return c;
  }
  function plant(x, y) {
    scene.append(box(x - 7, y - 7, 0, 14, 14, 9, '#a8643a'), box(x - 9, y - 9, 9, 18, 18, 26, '#4aa564'));
    markRect(x - 9, y - 9, x + 9, y + 9, 4);
  }
  const rot = (vx, vy, deg) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a); return [vx * c - vy * sn, vx * sn + vy * c]; };
  function grp(x, y, deg) { return div('grp', `left:${x}px;top:${y}px;transform:rotateZ(${deg}deg);transform-origin:0 0`); }
  function disc(cx, cy, r, z, bg, extra) { return plane(cx - r, cy - r, 2 * r, 2 * r, z, `background:${bg};border-radius:50%;${extra || ''}`); }
  function label(text, x, y, z, bg) {
    const lb = div('bb'), li = div('bbi'), pill = div('rlabel');
    pill.style.background = bg; pill.textContent = text;
    li.appendChild(pill); lb.appendChild(li);
    addBB(lb, x, y, z);
  }
  // Yerel çerçevedeki (x0,y0)-(x1,y1) dikdörtgenini dünyaya çevirip çarpışma ızgarasına işler
  function markLocal(px, py, h, x0, y0, x1, y1, pad) {
    const cs = Math.cos(h), sn = Math.sin(h);
    const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [px + x * cs - y * sn, py + x * sn + y * cs]);
    markRect(Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1])), pad);
  }
  // Kişiye ait masa: sandalye (0,0)'da, masa önünde (+y yönü), oturan (fx,fy) yönüne bakar
  function deskSeat(px, py, fx, fy) {
    const h = Math.atan2(-fx, fy);
    const g = grp(px, py, (h * 180) / Math.PI);
    g.style.setProperty('--scr', '#4b6a86');
    g.append(
      box(-10, -10, 0, 20, 20, 12, '#3b4a63'), box(-10, -17, 12, 20, 5, 20, '#2f3b52'),
      box(-40, 14, 0, 80, 36, 24, '#b9824a'), box(-42, 12, 24, 84, 40, 3, '#d9a066'),
      box(-12, 17, 27, 24, 8, 1.6, '#ece6da'),
      box(-4, 37, 27, 8, 6, 2, '#33343f'), box(-15, 39, 29, 30, 3, 19, 'var(--scr)'),
      box(28, 22, 27, 5, 5, 6, '#ece6da'), box(-36, 22, 27, 12, 16, 1.2, '#fffdf8'),
      box(31, 42, 27, 3, 3, 16, '#4b5563'), box(27, 39, 43, 12, 8, 3, '#facc15'),
    );
    scene.appendChild(g);
    markLocal(px, py, h, -42, 12, 42, 52, 3);
    markLocal(px, py, h, -11, -18, 11, 11, 2);
    return { el: g, seat: { x: px, y: py, h, fx, fy, ax: px - fx * 30, ay: py - fy * 30 } };
  }
  function ceoDesk(cx, seatY) {
    const cy = seatY + 36;
    const g = div('grp');
    g.style.setProperty('--scr', '#4b6a86');
    g.append(
      box(cx - 62, cy - 22, 0, 124, 44, 26, '#6b4a2b'), box(cx - 64, cy - 24, 26, 128, 48, 3, '#8a5f38'),
      box(cx - 5, cy + 4, 29, 10, 8, 2, '#33343f'), box(cx - 15, cy + 6, 31, 30, 3, 19, 'var(--scr)'), box(cx + 30, cy + 8, 29, 22, 3, 15, '#2b2d36'),
      box(cx - 50, cy - 18, 29, 24, 8, 1.6, '#ece6da'),
      box(cx - 12, seatY - 10, 0, 24, 24, 12, '#2b2f45'), box(cx - 12, seatY - 17, 12, 24, 6, 24, '#222639'),
    );
    scene.appendChild(g);
    markRect(cx - 64, cy - 24, cx + 64, cy + 24, 7);
    return { el: g, seat: { x: cx, y: seatY, h: 0, fx: 0, fy: 1, ax: cx, ay: seatY - 28 }, cy };
  }
  // Oda duvarları (cam); doors: kapı açılacak kenarlar (kenarın ortasında)
  function roomWalls(r, col, doors) {
    const L = r.x, Rr = r.x + r.w, T = r.y, B = r.y + r.h, mx = (L + Rr) / 2, my = (T + B) / 2, d2 = DOOR / 2;
    const hz = (y, dr) => { if (dr) { wall(L, y, mx - d2, y, col); wall(mx + d2, y, Rr, y, col); } else wall(L, y, Rr, y, col); };
    const vt = (x, dr) => { if (dr) { wall(x, T, x, my - d2, col); wall(x, my + d2, x, B, col); } else wall(x, T, x, B, col); };
    hz(T, doors.includes('top')); hz(B, doors.includes('bottom')); vt(L, doors.includes('left')); vt(Rr, doors.includes('right'));
  }
  const roomFloor = (r, col, a) => scene.append(plane(r.x, r.y, r.w, r.h, 0.4, `background:linear-gradient(rgba(255,255,255,${a || 0.7}),rgba(255,255,255,${a || 0.7})),${col}`));
  // Kapı tabelası: yalnızca yakınlaşınca görünür (view.near); kapının tam üstünde
  function doorSign(r, door, text, col) {
    const pt = { top: [r.x + r.w / 2, r.y], bottom: [r.x + r.w / 2, r.y + r.h], left: [r.x, r.y + r.h / 2], right: [r.x + r.w, r.y + r.h / 2] }[door];
    const lb = div('bb'), li = div('bbi'), pill = div('rlabel');
    pill.style.background = col; pill.textContent = text;
    li.appendChild(pill); lb.appendChild(li);
    addBB(lb, pt[0], pt[1], WALL_H + 6);
  }

  // Takım odası içi: arka duvarda kitaplık, köşelerde dolap ve bitki, ortada halı, herkese ayrı masa
  function teamRoom(r, u, door, mem, lays) {
    const col = r.ek.renk, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const v = [-u[1], u[0]];
    const P = (a, b) => [cx + u[0] * a + v[0] * b, cy + u[1] * a + v[1] * b];
    const ang = (Math.atan2(-u[0], u[1]) * 180) / Math.PI;     // yerel +y = u (kapıya doğru)
    roomFloor(r, col);
    roomWalls(r, col, [door]);
    doorSign(r, door, r.ek.ad, col);
    // halı
    const rug = rot2(P(0, 0), 85, 75);
    scene.append(plane(rug.x, rug.y, rug.w, rug.h, 0.45, `background:rgba(255,255,255,.5);border-radius:14px;box-shadow:inset 0 0 0 4px ${col}55`));
    // arka duvar: kitaplık (kitap şeritli)
    const sh = grp(...P(-126, 0), ang);
    const shelf = box(-72, 0, 0, 144, 10, 54, '#8a6a46');
    if (shelf.faces.front) shelf.faces.front.style.background = 'repeating-linear-gradient(90deg,#c44d3d 0 7px,#e9b949 7px 13px,#3b82a8 13px 21px,#6aa84f 21px 27px,#8a6a46 27px 29px)';
    sh.append(shelf, box(-72, 0, 54, 144, 10, 3, '#6f5435'));
    scene.appendChild(sh);
    // köşeler: arkada dolaplar, kapı tarafında bitkiler
    for (const sgn of [-1, 1]) {
      const cab = grp(...P(-118, sgn * 122), ang);
      cab.append(box(-14, -8, 0, 28, 16, 40, '#9aa3ad'), box(-12, 8, 22, 24, 1.2, 1.2, '#6b7480'));
      scene.appendChild(cab);
      const pp = P(118, sgn * 122);
      plant(pp[0], pp[1]);
    }
    // masalar
    const n = mem.length;
    const spots = [];
    // Ajan arka duvardan çıkabilsin diye masalar arasında geçit bırakılır (A masası ile yan masalar arasında 26 px, ortada 50 px)
    if (n === 1) spots.push([-78, 0, u[0], u[1]]);
    else if (n === 2) spots.push([0, -78, v[0], v[1]], [0, 78, -v[0], -v[1]]);
    else if (n === 3) spots.push([-78, 0, u[0], u[1]], [58, -78, v[0], v[1]], [58, 78, -v[0], -v[1]]);
    else if (n === 4) spots.push([-78, -60, u[0], u[1]], [-78, 60, u[0], u[1]], [34, -60, u[0], u[1]], [34, 60, u[0], u[1]]);
    else {
      const cols = Math.ceil(n / 2);   // çok kalabalık ekipler: iki sıra, sıkışık
      for (let k = 0; k < n; k++) spots.push([k < cols ? -78 : 34, cols === 1 ? 0 : -100 + (200 / (cols - 1)) * (k % cols), u[0], u[1]]);
    }
    mem.forEach((e, k) => {
      const [a, b, fx, fy] = spots[k];
      const pt = P(a, b);
      lays.push({ e, desk: deskSeat(pt[0], pt[1], fx, fy), room: r });
    });
  }
  // (merkez, uzunluk, genişlik) -> eksene hizalı dikdörtgen (oda 90° dönük olabilir ama halı simetrik)
  function rot2(c, l, wd) { return { x: c[0] - l, y: c[1] - wd, w: l * 2, h: wd * 2 }; }

  function plainRoom(r, col, door, name, a) {
    roomFloor(r, col, a || 0.72);
    roomWalls(r, col, [door]);
    doorSign(r, door, name, col);
  }
  function kitchen(r) {
    const { x, y, w, h } = r;
    plainRoom(r, '#a0643a', 'bottom', 'Mutfak');
    scene.append(box(x + 14, y + 14, 0, w - 28, 26, 30, '#f3efe6'), box(x + 12, y + 12, 30, w - 24, 30, 3, '#7b8190'));
    scene.append(box(x + 30, y + 17, 33, 28, 20, 24, '#2b2d36'), box(x + 36, y + 21, 57, 16, 12, 3, '#d64545'), box(x + 72, y + 21, 33, 16, 16, 16, '#c9ced8'), box(x + 94, y + 19, 33, 6, 6, 7, '#ffffff'));
    scene.append(box(x + w - 50, y + 10, 0, 36, 30, 64, '#dfe6ee'), box(x + w - 20, y + 26, 30, 2, 2, 22, '#9aa3b0'));
    markRect(x + 10, y + 10, x + w - 10, y + 46, 4);
    for (const [tx, ty] of [[x + 62, y + 130], [x + w - 62, y + 186]]) {
      scene.append(box(tx - 5, ty - 5, 0, 10, 10, 34, '#6b4a2b'), disc(tx, ty, 26, 34, '#e8c590'));
      for (const sx of [-34, 34]) scene.append(box(tx + sx - 7, ty - 7, 0, 14, 14, 22, '#c44d3d'));
      markRect(tx - 46, ty - 26, tx + 46, ty + 26, 4);
    }
    scene.append(box(x + 14, y + 80, 0, 16, 16, 30, '#cfd8e3'), box(x + 16, y + 82, 30, 12, 12, 16, '#7cc4ff'));
    markRect(x + 12, y + 78, x + 32, y + 98, 3);
    plant(x + w - 22, y + h - 24);
  }
  function tvLounge(r) {
    const { x, y, w, h } = r, cx = x + w / 2;
    plainRoom(r, '#5b6aa8', 'bottom', 'Dinlenme', 0.74);
    scene.append(box(cx - 60, y + 14, 0, 120, 20, 16, '#5b4636'), box(cx - 54, y + 20, 16, 108, 7, 66, '#101216'));
    const scr = box(cx - 49, y + 27, 20, 98, 1.2, 56, '#ffffff');
    scr.faces.front.style.background = '';
    scr.faces.front.classList.add('tvscr');
    scene.append(scr);
    markRect(cx - 62, y + 12, cx + 62, y + 38, 4);
    scene.append(box(cx - 58, y + 150, 0, 116, 42, 16, '#4b5d8a'), box(cx - 58, y + 186, 16, 116, 9, 26, '#3f5079'), box(cx - 58, y + 150, 16, 9, 36, 16, '#3f5079'), box(cx + 49, y + 150, 16, 9, 36, 16, '#3f5079'));
    markRect(cx - 60, y + 148, cx + 60, y + 196, 4);
    scene.append(box(cx - 28, y + 98, 0, 56, 24, 10, '#8a5a30'));
    markRect(cx - 30, y + 96, cx + 30, y + 124, 3);
    plant(x + 22, y + h - 24); plant(x + w - 22, y + h - 24);
  }
  function meetingRoom(r) {
    plainRoom(r, '#94a3b8', 'top', 'Toplantı Odası', 0.75);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2 + 6;
    scene.append(box(cx - 80, cy - 32, 0, 160, 64, 26, '#7f8da1'), box(cx - 84, cy - 36, 26, 168, 72, 3, '#cfd7e3'));
    for (let i = 0; i < 4; i++) { const x = cx - 66 + i * 44; scene.append(box(x - 9, cy - 58, 0, 18, 18, 12, '#3b4a63'), box(x - 9, cy + 40, 0, 18, 18, 12, '#3b4a63')); }
    markRect(cx - 90, cy - 62, cx + 90, cy + 62, 4);
    scene.append(box(r.x + 40, r.y + r.h - 16, 0, r.w - 80, 4, 64, '#f5f7fa'));
    plant(r.x + 22, r.y + 22); plant(r.x + r.w - 22, r.y + 22);
  }

  // ---------- Yerleşim ve kurulum ----------
  function build(S) {
    for (const c of chars.values()) c.dead = true;
    chars.clear(); bbList = []; scene.innerHTML = ''; pickupPt = null;
    const ceoEnt = { id: S.genelMudur.id, rol: S.genelMudur.rol, ekip: S.genelMudur.ekip, gorunum: S.genelMudur.gorunum };
    const all = [ceoEnt, ...S.calisanlar];
    const known = new Set(S.ekipler.map((e) => e.id));
    let rooms = S.ekipler.map((ek) => ({ ek, mem: all.filter((e) => e.ekip === ek.id) }));
    const orphans = all.filter((e) => !known.has(e.ekip));
    if (orphans.length) rooms.push({ ek: { id: '__diger', ad: 'Diğer', renk: '#94a3b8' }, mem: orphans });
    let ceoR = rooms.find((r) => r.ek.id === ceoEnt.ekip);
    if (!ceoR) ceoR = { ek: { id: ceoEnt.ekip, ad: 'Yönetim', renk: '#7c6cf0' }, mem: [ceoEnt] };
    const others = rooms.filter((r) => r !== ceoR && r.mem.length);

    // oda yuvaları: ortadaki satırın iki ucu; son yuva (3. satır 4. sütun) boşsa toplantı odası
    const SLOTS = [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [1, 3], [2, 0], [2, 1], [2, 2], [2, 3]];
    const slotOf = (i) => (i < SLOTS.length ? SLOTS[i] : [2 + Math.floor((i - 6) / 4), (i - 6) % 4]);
    const meeting = others.length <= 9;
    let rowsN = 3;
    for (let i = 0; i < others.length; i++) rowsN = Math.max(rowsN, slotOf(i)[0] + 1);
    const CW = 4;
    W = 2 * M + CW * RW + (CW - 1) * GAPX;
    H = 2 * M + rowsN * RHH + (rowsN - 1) * GAPY;
    const X = (c) => M + c * (RW + GAPX), Y = (r) => M + r * (RHH + GAPY);
    COLS = Math.ceil(W / CELL); ROWS = Math.ceil(H / CELL);
    blocked = new Uint8Array(COLS * ROWS);
    scene.style.width = W + 'px'; scene.style.height = H + 'px';
    scene.style.left = -W / 2 + 'px'; scene.style.top = -H / 2 + 'px';

    // zemin: parke + koridor/meydan halıları
    scene.append(box(-12, -12, -18, W + 24, H + 24, 18, '#b99a72'));
    scene.append(plane(0, 0, W, H, 0.2, 'background:repeating-linear-gradient(90deg,#efdcb6 0 44px,#e8d2a6 44px 46px)'));
    const carpet = 'background:#d9e4ef;box-shadow:inset 0 0 0 6px #b9cbe0';
    for (let r = 0; r < rowsN - 1; r++) scene.append(plane(M - 24, Y(r) + RHH + 16, W - 2 * M + 48, GAPY - 32, 0.3, carpet));
    for (let r = 0; r < rowsN; r++) {
      if (r === 1) continue;
      for (let c = 0; c < CW - 1; c++) scene.append(plane(X(c) + RW + 16, Y(r) - 4, GAPX - 32, RHH + 8, 0.3, carpet));
    }
    scene.append(plane(X(0) + RW + 16, Y(1) - 4, X(3) - X(0) - RW - 32, RHH + 8, 0.3, 'background:#e3ebf4;box-shadow:inset 0 0 0 6px #c5d3e3'));
    for (let r = 0; r < rowsN - 1; r++) {
      const yy = Y(r) + RHH + GAPY / 2;
      plant(M - 4, yy); plant(W - M + 4, yy);
      for (let c = 0; c < CW - 1; c++) plant(X(c) + RW + GAPX / 2, yy);
    }

    const lays = [];
    others.forEach((r, i) => {
      const [sr, sc] = slotOf(i);
      r.x = X(sc); r.y = Y(sr); r.w = RW; r.h = RHH;
      const u = sr === 0 ? [0, 1] : sr === 1 ? (sc === 0 ? [1, 0] : [-1, 0]) : [0, -1];   // merkeze (kapıya) doğru
      const door = sr === 0 ? 'bottom' : sr === 1 ? (sc === 0 ? 'right' : 'left') : 'top';
      teamRoom(r, u, door, r.mem, lays);
    });
    if (meeting) { const [sr, sc] = SLOTS[9]; meetingRoom({ x: X(sc), y: Y(sr), w: RW, h: RHH }); }

    // genel müdür odası: tam merkezde, dört kenarında kapı
    const cr = { x: (W - CEO_W) / 2, y: Y(1), w: CEO_W, h: RHH };
    const ccol = ceoR.ek.renk;
    roomFloor(cr, ccol, 0.74);
    roomWalls(cr, ccol, ['top', 'bottom', 'left', 'right']);
    doorSign(cr, 'bottom', ceoEnt.rol, ccol);
    scene.append(plane(cr.x + 70, cr.y + 52, cr.w - 140, cr.h - 104, 0.45, 'background:rgba(124,108,240,.16);border-radius:12px;box-shadow:inset 0 0 0 4px rgba(124,108,240,.3)'));
    for (const sx of [cr.x + 12, cr.x + cr.w - 26]) for (const sy of [cr.y + 22, cr.y + cr.h - 82]) { scene.append(box(sx, sy, 0, 14, 60, 62, '#7a5230')); markRect(sx, sy, sx + 14, sy + 60, 3); }
    for (const [px, py] of [[cr.x + 62, cr.y + 26], [cr.x + cr.w - 62, cr.y + 26]]) plant(px, py);
    const cd = ceoDesk(cr.x + cr.w / 2, cr.y + 100);
    lays.push({ e: ceoEnt, desk: cd, room: cr });
    pickupPt = { x: cd.seat.x, y: cd.cy + 43, h: Math.PI };

    // müdür odasının iki yanında: mutfak ve dinlenme odası (kendi kapılarıyla)
    const kx0 = X(0) + RW + 52, kx1 = cr.x - 52, tx0 = cr.x + cr.w + 52, tx1 = X(3) - 52;
    kitchen({ x: kx0, y: Y(1), w: kx1 - kx0, h: RHH });
    tvLounge({ x: tx0, y: Y(1), w: tx1 - tx0, h: RHH });

    // karakterler: herkes kendi masasında oturur
    for (const l of lays) {
      const c = makeChar(l.e);
      c.deskSeat = l.desk.seat; c.deskEl = l.desk.el;
      c.x = c.deskSeat.x; c.y = c.deskSeat.y; c.h = c.deskSeat.h;
      c.seat = c.deskSeat; c.seated = true; c.at = 'desk';
      c.root.classList.add('sit', 'pretend');
      scene.appendChild(c.root);
      c.bbo = { el: c.bb, x: c.x, y: c.y, z: 74 };
      bbList.push(c.bbo);
      scene.appendChild(c.bb);
      render(c);
      refresh(c);
      chars.set(l.e.id, c);
    }
    applyView();
    fit();
  }

  // ---------- Dış API ----------
  function setStatus(id, st) {
    const c = chars.get(id);
    if (!c) return;
    const working = st.durum === 'calisiyor' || st.durum === 'dusunuyor';
    c.working = working;
    let txt = '', cls = '';
    if (working) txt = (st.aktivite || 'çalışıyor') + (st.alt ? ` · 🤖×${st.alt}` : '');
    else if (st.durum === 'bekliyor') txt = 'görevi alıyor…';
    else if (st.durum === 'bitti') { txt = '✓ ' + (st.aktivite || 'bitti'); cls = 'ok'; }
    else if (st.durum === 'hata') { txt = '⚠ ' + (st.aktivite || 'hata'); cls = 'err'; }
    c.stText = txt; c.stCls = cls;
    paintBubble(c);
    setHelpers(c, st.alt || 0);
    if (st.durum === 'bekliyor' && id !== CEO_ID && st.t !== c.lastPickupT) { c.lastPickupT = st.t; c.needPickup = true; }
    refresh(c);
    drive(c);
  }
  function setToken(id, text) { const c = chars.get(id); if (c && c.tk.textContent !== text) c.tk.textContent = text; }
  const NOTIF_ICON = { bitti: '✓', hata: '⚠', izin: '🔐', yanit: '💬' };
  function setNotif(id, n) {
    const c = chars.get(id);
    if (!c) return;
    const nid = n ? n.id : null;
    if (nid === c.notifId) return;
    c.notifId = nid;
    if (!n) { c.notif.hidden = true; return; }
    c.notif.className = 'notif ' + n.tur;
    c.notif.innerHTML = `<span class="ni">${NOTIF_ICON[n.tur] || '🔔'}</span><span class="nt"></span><button class="nx" title="Kapat">×</button>`;
    c.notif.querySelector('.nt').textContent = n.metin;
    c.notif.hidden = false;
  }

  // ---------- Kamera ----------
  const NEAR_K = 0.8;   // bu yakınlaştırmadan sonra oda tabelaları görünür
  function applyCam() { wrap.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.k})`; view.classList.toggle('near', cam.k >= NEAR_K); }
  function applyView() {
    scene.style.transform = `rotateX(${TILT}deg) rotateZ(${ROT}deg)`;
    const t = bbSuffix();
    for (const b of bbList) b.el.style.transform = `translate3d(${b.x}px,${b.y}px,${b.z}px) ${t}`;
  }
  function fitK() {
    const r = (ROT * Math.PI) / 180, ct = Math.cos((TILT * Math.PI) / 180);
    const pw = Math.abs(W * Math.cos(r)) + Math.abs(H * Math.sin(r));
    const ph = (Math.abs(W * Math.sin(r)) + Math.abs(H * Math.cos(r))) * ct + 120;
    return Math.max(0.1, Math.min(1.7, Math.min((view.clientWidth - 40) / pw, (view.clientHeight - 110) / ph)));
  }
  function fit() {
    if (!view) return;
    cam.k = fitK(); cam.x = 0; cam.y = -26 * cam.k; cam.fit = true;
    applyCam();
  }
  function zoom(f, px, py) {
    const k0 = cam.k, k1 = Math.max(0.1, Math.min(2.8, k0 * f));
    if (px != null) {
      const cx = view.clientWidth / 2, cy = view.clientHeight / 2;
      cam.x = px - cx - ((px - cx - cam.x) * k1) / k0;
      cam.y = py - cy - ((py - cy - cam.y) * k1) / k0;
    }
    cam.k = k1; cam.fit = false;
    applyCam();
  }
  let rotating = false;
  async function rotate(steps) {
    if (rotating) return;
    rotating = true;
    const from = ROT, to = ROT + 90 * steps;
    await animate(0.7, (t) => {
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      ROT = from + (to - from) * e;
      applyView();
      if (cam.fit) { cam.k = fitK(); cam.y = -26 * cam.k; applyCam(); }
    });
    ROT = ((((to + 180) % 360) + 360) % 360) - 180;
    applyView();
    rotating = false;
  }
  function pan(dx, dy) { cam.x += dx; cam.y += dy; cam.fit = false; applyCam(); }
  function tilt(d) { TILT = Math.max(30, Math.min(78, TILT + d)); applyView(); if (cam.fit) fit(); }

  function init(container, h) {
    view = container;
    handlers = h || {};
    view.innerHTML = '';
    wrap = div('wrap');
    scene = div('scene');
    wrap.appendChild(scene);
    view.appendChild(wrap);
    applyView();
    view.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = view.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    view.addEventListener('contextmenu', (e) => e.preventDefault());
    let drag = null;
    view.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ch,.tag,.notif')) return;
      drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, rot: e.button === 2 || e.shiftKey, r0: ROT, t0: TILT };
      view.classList.add('drag');
      view.setPointerCapture(e.pointerId);
    });
    view.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (drag.rot) { ROT = drag.r0 + dx * 0.4; TILT = Math.max(30, Math.min(78, drag.t0 - dy * 0.25)); applyView(); }
      else { cam.x = drag.cx + dx; cam.y = drag.cy + dy; cam.fit = false; applyCam(); }
    });
    const end = () => { drag = null; view.classList.remove('drag'); };
    view.addEventListener('pointerup', end);
    view.addEventListener('pointercancel', end);
    view.addEventListener('dblclick', (e) => { if (!e.target.closest('.ch,.tag,.notif')) fit(); });
    new ResizeObserver(() => { if (cam.fit && chars.size) fit(); }).observe(view);
  }

  // Kontrol: müdür masasına (görev alma noktası) yol bulunamayan ajanların listesi (boş olmalı)
  function unreachable() {
    if (!pickupPt) return [];
    const seen = new Uint8Array(COLS * ROWS), q = [nearestFree(cellOf(pickupPt.x, pickupPt.y))];
    seen[q[0]] = 1;
    for (let i = 0; i < q.length; i++) {
      const c = q[i], cx = c % COLS, cy = (c / COLS) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const ni = ny * COLS + nx;
        if (!seen[ni] && !blocked[ni]) { seen[ni] = 1; q.push(ni); }
      }
    }
    return [...chars.values()].filter((c) => c.id !== CEO_ID && !seen[cellOf(c.deskSeat.ax, c.deskSeat.ay)]).map((c) => c.id);
  }

  return { init, build, setStatus, setToken, setNotif, fit, zoom: (f) => zoom(f), rotate, pan, tilt, hasChar: (id) => chars.has(id), unreachable };
})();
