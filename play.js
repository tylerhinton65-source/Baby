/* Sprout Play mode: a full-screen color toy for little fingers.
   Every touch leaves a glowing trail, taps pop bursts and shapes, and big multi-finger
   scrunches bloom and shift the background. Silent by default, so music keeps playing.
   Hold the lock in the top-left corner for 3 seconds to leave. */
(function () {
  const HUES = [350, 22, 45, 140, 190, 215, 265, 300];
  const SCALE = [261.6, 293.7, 329.6, 392, 440, 523.3, 587.3, 659.3]; // C major pentatonic-ish, all pleasant together
  let root, cv, cx, raf = 0, W = 0, H = 0, dpr = 1, last = 0, bgHue = 250, bgTarget = 250;
  let parts = [], rings = [], shapes = [], ptrs = new Map(), hueIx = 0, wake = null;
  let sound = false, ac = null, exitT = null, exitStart = 0, open = false;
  const LS_SOUND = 'play-sound';
  try { sound = localStorage.getItem(LS_SOUND) === '1'; } catch (_) {}
  const night = () => document.documentElement.dataset.look === 'night';

  function build() {
    root = document.createElement('div');
    root.id = 'playMode';
    root.innerHTML = `<canvas></canvas>
      <button class="pm-exit" aria-label="Hold for 3 seconds to exit"><svg viewBox="0 0 44 44"><circle class="pm-trk" cx="22" cy="22" r="19"/><circle class="pm-prog" cx="22" cy="22" r="19"/></svg><span>🔒</span></button>
      <button class="pm-snd" aria-label="Sound">${sound ? '🔊' : '🔇'}</button>
      <button class="pm-scn" aria-label="Hold to pick a scene"><svg viewBox="0 0 44 44"><circle class="pm-trk" cx="22" cy="22" r="19"/><circle class="pm-prog2" cx="22" cy="22" r="19"/></svg><span class="pm-scn-ic">✨</span></button>
      <div class="pm-menu" hidden><div class="pm-mbox"><div class="pm-mh"><b>Pick a scene</b><button class="pm-mx" aria-label="Close">✕</button></div><div class="pm-grid"></div></div></div>
      <div class="pm-name"></div>
      <div class="pm-hint">Hold 🔒 for 3 seconds to exit</div>`;
    document.body.appendChild(root);
    cv = root.querySelector('canvas'); cx = cv.getContext('2d');
    // Stop the page from zooming, scrolling, selecting or opening menus.
    const ex = root.querySelector('.pm-exit'), sb = root.querySelector('.pm-snd'); let st = null;
    // The sound toggle only answers to a slow, deliberate hold so baby taps don't flip it.
    const sndDown = () => { clearTimeout(st); st = setTimeout(() => { sound = !sound; try { localStorage.setItem(LS_SOUND, sound ? '1' : '0'); } catch (_) {} sb.textContent = sound ? '🔊' : '🔇'; if (sound) audio(); }, 900); };
    const onBtn = (t, x, y, isDown) => {
      const el = document.elementFromPoint(x, y);
      if (el && el.closest('.pm-exit')) { if (isDown) { exitId = t; holdStart(); } return true; }
      if (el && el.closest('.pm-snd')) { if (isDown) { sndId = t; sndDown(); } return true; }
      if (el && el.closest('.pm-menu')) {
        if (isDown) { const tile = el.closest('[data-sc]'); if (tile) { setScene(+tile.dataset.sc); menuClose(); } else if (el.closest('.pm-mx') || !el.closest('.pm-mbox')) menuClose(); }
        return true;
      }
      if (el && el.closest('.pm-scn')) { if (isDown) { scnId = t; scnHold(); } return true; }
      return false;
    };
    let exitId = null, sndId = null, scnId = null, bloomArmed = true, lastBloom = 0;
    const tStart = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); for (const t of e.changedTouches) { if (!onBtn(t.identifier, t.clientX, t.clientY, true)) down(t.identifier, t.clientX, t.clientY); } if (e.touches.length >= 3 && bloomArmed && performance.now() - lastBloom > 1500) { bloomArmed = false; lastBloom = performance.now(); bloom(); } };
    const tMove = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); for (const t of e.changedTouches) move(t.identifier, t.clientX, t.clientY); };
    const tEnd = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); if (e.touches.length < 2) bloomArmed = true; for (const t of e.changedTouches) {
      if (t.identifier === exitId) { exitId = null; holdEnd(); } else if (t.identifier === scnId) { scnId = null; scnRelease(); } else if (t.identifier === sndId) { sndId = null; clearTimeout(st); } else up(t.identifier); } };
    root.addEventListener('touchstart', tStart, { passive: false });
    root.addEventListener('touchmove', tMove, { passive: false });
    root.addEventListener('touchend', tEnd, { passive: false });
    root.addEventListener('touchcancel', tEnd, { passive: false });
    const stop = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };
    ['gesturestart', 'gesturechange', 'gestureend', 'contextmenu', 'selectstart', 'dblclick', 'wheel', 'click'].forEach(t => root.addEventListener(t, stop, { passive: false }));
    // Mouse (computer) fallback.
    let mDown = false;
    root.addEventListener('mousedown', e => { mDown = true; if (!onBtn('m', e.clientX, e.clientY, true)) down('m', e.clientX, e.clientY); });
    root.addEventListener('mousemove', e => { if (mDown) move('m', e.clientX, e.clientY); });
    addEventListener('mouseup', () => { if (!mDown) return; mDown = false; if (exitId === 'm') { exitId = null; holdEnd(); } else if (scnId === 'm') { scnId = null; scnRelease(); } else if (sndId === 'm') { sndId = null; clearTimeout(st); } else up('m'); });
    addEventListener('resize', size);
    if (window.visualViewport) visualViewport.addEventListener('resize', size);
    document.addEventListener('visibilitychange', () => { if (!open) return; if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else { lockWake(); loop(); } });
  }

  function size() {
    if (!cv) return;
    // Measure the overlay itself, so the canvas always matches what's really on screen.
    const r = root.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2); W = Math.round(r.width) || innerWidth; H = Math.round(r.height) || innerHeight;
    cv.width = W * dpr; cv.height = H * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintBg(1);
  }

  function paintBg(a) {
    const l = night() ? 6 : 11;
    cx.globalCompositeOperation = 'source-over';
    cx.fillStyle = `hsla(${bgHue},55%,${l}%,${a})`; cx.fillRect(0, 0, W, H);
  }

  /* ---- touches ---- */
  // With lots of fingers down, each one makes less, so a full-hand smoosh stays calm.
  const crowd = () => ptrs.size <= 1 ? 1 : ptrs.size === 2 ? .6 : .3;
  const CAP = 320; // most glowing dots on screen at once
  const room = () => Math.max(0, CAP - parts.length);
  function down(id, cx0, cy0) {
    const hue = HUES[hueIx++ % HUES.length] + (Math.random() * 20 - 10);
    const p = { x: cx0, y: cy0, hue, t: performance.now(), dist: 0, vx: 0, vy: 0 };
    ptrs.set(id, p);
    const sp = scene() === 'sparkle';
    burst(p.x, p.y, hue, Math.round((sp ? 12 : 6) * crowd()));
    if (sp && ptrs.size <= 2) rings.push({ x: p.x, y: p.y, r: 6, hue, a: 1 });
    if (ptrs.size <= 2) note(p.y);
    sceneDown(p);
  }
  function move(id, ex, ey) {
    const p = ptrs.get(id); if (!p) return;
    const dx = ex - p.x, dy = ey - p.y, d = Math.hypot(dx, dy);
    const steps = Math.min(room(), Math.max(1, Math.min(6, Math.floor(d * crowd() / 9))));
    for (let i = 1; i <= steps; i++) {
      const x = p.x + dx * i / steps, y = p.y + dy * i / steps;
      parts.push({ x, y, vx: (Math.random() - .5) * .6, vy: (Math.random() - .5) * .6, r: (scene() === 'sparkle' ? 10 : 6) + Math.random() * 8, hue: p.hue + Math.random() * 30 - 15, life: 1, decay: .012 + Math.random() * .01 });
    }
    p.dist += d; p.hue += d * .15; p.vx = dx; p.vy = dy; p.x = ex; p.y = ey;
    sceneMove(p);
    if (p.dist > 160) { p.dist = 0; note(p.y, .5); }
  }
  function up(id) {
    const p = ptrs.get(id); if (!p) return;
    ptrs.delete(id);
    // A quick tap pops a shape.
    if (scene() === 'sparkle' && shapes.length < 4 && performance.now() - p.t < 300 && p.dist < 20) shape(p.x, p.y, p.hue);
  }

  function burst(x, y, hue, n) {
    n = Math.min(n, room());
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 3;
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, r: 4 + Math.random() * 6, hue: hue + Math.random() * 40 - 20, life: 1, decay: .015 + Math.random() * .015 });
    }
  }
  function shape(x, y, hue) {
    const kinds = scene() === 'face' ? ['heart'] : ['star', 'heart', 'circle', 'flower'];
    shapes.push({ x, y, hue, kind: kinds[Math.floor(Math.random() * kinds.length)], s: 0, max: scene() === 'face' ? 26 + Math.random() * 14 : 46 + Math.random() * 30, rot: Math.random() * 6.28, vr: (Math.random() - .5) * .04, life: 1 });
  }
  function bloom() {
    if (!ptrs.size) return;
    let sx = 0, sy = 0; ptrs.forEach(p => { sx += p.x; sy += p.y; });
    const x = sx / ptrs.size, y = sy / ptrs.size, hue = HUES[Math.floor(Math.random() * HUES.length)];
    const sp = scene() === 'sparkle';
    for (let i = 0; i < (sp ? 2 : 1); i++) rings.push({ x, y, r: 10 + i * 22, hue: hue + i * 25, a: sp ? .8 : .45, big: 1 });
    burst(x, y, hue, sp ? 18 : 8);
    if (scene() === 'sparkle') bgTarget = hue; // the whole screen slowly takes on a new color
    sceneBloom(x, y);
    chord();
  }


  /* ================= scenes ================= */
  const SCENES = [
    { k: 'sparkle', ic: '✨', name: 'Sparkles', bg: null },
    { k: 'ball', ic: '🔴', name: 'Bouncy ball', bg: 228 },
    { k: 'face', ic: '🌞', name: 'Sunny', bg: 255 },
    { k: 'bubbles', ic: '🫧', name: 'Bubbles', bg: 200 },
    { k: 'jelly', ic: '🪼', name: 'Jellyfish', bg: 212 }
  ];
  let scIx = 0;
  try { scIx = Math.max(0, SCENES.findIndex(s => s.k === localStorage.getItem('play-scene'))); } catch (_) {}
  const scene = () => SCENES[scIx].k;
  const TAU = Math.PI * 2, M = () => Math.min(W, H);
  let ball, face, bubbles = [], jelly, babies = [], tSec = 0;

  function sceneInit() {
    const s = SCENES[scIx];
    if (s.bg != null) bgTarget = s.bg;
    ball = { x: W / 2, y: H * .45, vx: 2.5, vy: -1.5, r: M() * .17, hue: 0, rot: 0, sq: 0, sqA: 0 };
    face = { x: W / 2, y: H * .44, R: M() * .33, lx: 0, ly: 0, blink: 0, nextBlink: 2, surp: 0, wob: 0, giggle: 0, rays: 0 };
    bubbles = []; for (let i = 0; i < 9; i++) bubbles.push(newBubble(true));
    jelly = { x: W / 2, y: H * .45, vx: 0, vy: 0, s: M() * .15, hue: 300, ph: 0, glow: 0, happy: 0, spin: 0, tx: W / 2, ty: H * .45, wander: 0 };
    babies = [0, 1, 2].map(i => ({ x: W / 2 + (i - 1) * 40, y: H * .7, hue: 180 + i * 50, ph: i * 1.7 }));
  }
  function setScene(i) {
    scIx = (i + SCENES.length) % SCENES.length;
    try { localStorage.setItem('play-scene', scene()); } catch (_) {}
    sceneInit();
    const lb = root.querySelector('.pm-scn-ic'); if (lb) lb.textContent = SCENES[scIx].ic;
    const n = root.querySelector('.pm-name'); if (n) { n.textContent = SCENES[scIx].name; n.classList.remove('fade'); void n.offsetWidth; n.classList.add('fade'); }
  }

  /* --- touch hooks --- */
  function sceneDown(p) {
    const k = scene();
    if (k === 'ball') { const dx = ball.x - p.x, dy = ball.y - p.y, d = Math.hypot(dx, dy) || 1; if (d < ball.r * 1.6) { const f = 9; ball.vx += dx / d * f; ball.vy += dy / d * f; ball.sq = 1; ball.sqA = Math.atan2(dy, dx); ball.hue += 40; note(p.y); } }
    if (k === 'face') { if (Math.hypot(p.x - face.x, p.y - face.y) < face.R) { face.surp = 1; face.wob = 1; shape(p.x, p.y - 20, 340); } }
    if (k === 'bubbles') popAt(p.x, p.y, 0);
    if (k === 'jelly') { if (Math.hypot(p.x - jelly.x, p.y - jelly.y) < jelly.s * 1.3) tickleJelly(); }
  }
  function sceneMove(p) {
    const k = scene();
    if (k === 'ball') {
      const dx = ball.x - p.x, dy = ball.y - p.y, d = Math.hypot(dx, dy) || 1, min = ball.r + 16;
      if (d < min) { ball.x += dx / d * (min - d); ball.y += dy / d * (min - d); ball.vx += dx / d * 1.2 + p.vx * .35; ball.vy += dy / d * 1.2 + p.vy * .35; }
    }
    if (k === 'bubbles') popAt(p.x, p.y, 0);
    if (k === 'jelly' && Math.hypot(p.x - jelly.x, p.y - jelly.y) < jelly.s * 1.1 && jelly.glow < .3) tickleJelly();
  }
  function sceneBloom(x, y) {
    const k = scene();
    if (k === 'ball') { const dx = ball.x - x, dy = ball.y - y, d = Math.hypot(dx, dy) || 1, f = d < ball.r * 3 ? 12 : 6; ball.vx += dx / d * f; ball.vy += dy / d * f; ball.sq = 1; ball.sqA = Math.atan2(dy, dx); ball.hue += 90; }
    if (k === 'face') { face.giggle = 1.4; face.wob = 1.5; for (let i = 0; i < 1; i++) shape(face.x + (Math.random() - .5) * face.R * 2.4, face.y + (Math.random() - .5) * face.R * 2.4, 330 + Math.random() * 40); }
    if (k === 'bubbles') { popAt(x, y, 170); for (let i = 0; i < 2; i++) bubbles.push(newBubble(false, x + (Math.random() - .5) * 80, y)); }
    if (k === 'jelly') { tickleJelly(); jelly.spin = 1; jelly.hue += 60; }
  }

  /* --- ball --- */
  function updBall(dt) {
    const b = ball; b.r = M() * .17;
    b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= Math.pow(.992, dt); b.vy *= Math.pow(.992, dt);
    b.vy += .04 * dt; // a little bit of floaty gravity
    let hit = false;
    if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * .85; hit = 'x'; }
    if (b.x > W - b.r) { b.x = W - b.r; b.vx = -Math.abs(b.vx) * .85; hit = 'x'; }
    if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy) * .85; hit = 'y'; }
    if (b.y > H - b.r) { b.y = H - b.r; b.vy = -Math.abs(b.vy) * .8; if (Math.abs(b.vy) < .6) b.vy = 0; hit = Math.abs(b.vy) > 1.5 ? 'y' : false; }
    if (hit) { const sp = Math.hypot(b.vx, b.vy); if (sp > 2.5) { b.sq = Math.min(1, sp / 12); b.sqA = hit === 'x' ? 0 : Math.PI / 2; b.hue += 25; burst(b.x + (hit === 'x' ? (b.vx > 0 ? -b.r : b.r) : 0), b.y + (hit === 'y' ? (b.vy > 0 ? -b.r : b.r) : 0), b.hue, 8); if (sp > 5) note(b.y, .5); } }
    b.rot += b.vx * dt / b.r; b.sq *= Math.pow(.86, dt);
  }
  function drawBall() {
    const b = ball, n = 6;
    cx.save();
    // soft shadow on the floor
    const fl = H - 6, sh = Math.max(.2, 1 - (fl - b.y) / H);
    cx.fillStyle = `rgba(0,0,0,${.25 * sh})`; cx.beginPath(); cx.ellipse(b.x, fl, b.r * sh, b.r * .16 * sh, 0, 0, TAU); cx.fill();
    cx.translate(b.x, b.y); cx.rotate(b.sqA); cx.scale(1 - b.sq * .22, 1 + b.sq * .18); cx.rotate(-b.sqA);
    cx.rotate(b.rot);
    for (let i = 0; i < n; i++) {
      cx.fillStyle = `hsl(${(b.hue + i * 60) % 360},88%,${night() ? 48 : 60}%)`;
      cx.beginPath(); cx.moveTo(0, 0); cx.arc(0, 0, b.r, i * TAU / n, (i + 1) * TAU / n); cx.closePath(); cx.fill();
    }
    cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(0, 0, b.r * .2, 0, TAU); cx.fill();
    cx.rotate(-b.rot);
    const g = cx.createRadialGradient(-b.r * .35, -b.r * .4, b.r * .05, 0, 0, b.r);
    g.addColorStop(0, 'rgba(255,255,255,.55)'); g.addColorStop(.45, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.25)');
    cx.fillStyle = g; cx.beginPath(); cx.arc(0, 0, b.r, 0, TAU); cx.fill();
    cx.restore();
  }

  /* --- sunny face --- */
  function updFace(dt) {
    const f = face; f.R = M() * .33; f.x = W / 2; f.y = H * .44;
    let tx, ty;
    if (ptrs.size) { let best = null, bd = 1e9; ptrs.forEach(p => { const d = Math.hypot(p.x - f.x, p.y - f.y); if (d < bd) { bd = d; best = p; } }); tx = best.x; ty = best.y; }
    else { tx = f.x + Math.cos(tSec * .5) * f.R; ty = f.y + Math.sin(tSec * .7) * f.R * .5; }
    const ax = tx - f.x, ay = ty - f.y, ad = Math.hypot(ax, ay) || 1, m = Math.min(1, ad / f.R) * f.R * .07;
    f.lx += (ax / ad * m - f.lx) * .2 * dt; f.ly += (ay / ad * m - f.ly) * .2 * dt;
    f.nextBlink -= dt / 60; if (f.nextBlink <= 0) { f.blink = 1; f.nextBlink = 2 + Math.random() * 3; }
    f.blink = Math.max(0, f.blink - .12 * dt); f.surp = Math.max(0, f.surp - .02 * dt); f.wob = Math.max(0, f.wob - .025 * dt); f.giggle = Math.max(0, f.giggle - .015 * dt);
    f.rays += .004 * dt * (1 + f.giggle * 4);
  }
  function drawFace() {
    const f = face, R = f.R, L = night() ? 50 : 62;
    cx.save(); cx.translate(f.x, f.y);
    const w = Math.sin(tSec * 18) * f.wob * .05, gs = Math.sin(tSec * 30) * f.giggle * .03;
    cx.rotate(w); cx.scale(1 + gs, 1 - gs);
    // rays
    cx.save(); cx.rotate(f.rays);
    cx.fillStyle = `hsl(40,95%,${L}%)`;
    for (let i = 0; i < 12; i++) { cx.rotate(TAU / 12); cx.beginPath(); cx.ellipse(0, -R * 1.22, R * .1, R * .18, 0, 0, TAU); cx.fill(); }
    cx.restore();
    // head
    const g = cx.createRadialGradient(-R * .3, -R * .35, R * .1, 0, 0, R);
    g.addColorStop(0, `hsl(50,100%,${L + 18}%)`); g.addColorStop(1, `hsl(42,95%,${L + 2}%)`);
    cx.fillStyle = g; cx.beginPath(); cx.arc(0, 0, R, 0, TAU); cx.fill();
    // cheeks
    cx.fillStyle = `hsla(350,90%,70%,${.45 + f.surp * .3 + f.giggle * .2})`;
    [-1, 1].forEach(s => { cx.beginPath(); cx.ellipse(s * R * .55, R * .2, R * .15, R * .1, 0, 0, TAU); cx.fill(); });
    // eyes
    const ex = R * .32, ey = -R * .12, er = R * .16;
    cx.strokeStyle = '#3a2a1a'; cx.lineCap = 'round'; cx.lineWidth = R * .055;
    [-1, 1].forEach(s => {
      cx.save(); cx.translate(s * ex, ey);
      if (f.giggle > .2) { cx.beginPath(); cx.arc(0, er * .3, er * .6, Math.PI * 1.15, Math.PI * 1.85); cx.stroke(); }
      else {
        const open = 1 - f.blink;
        cx.fillStyle = '#fff'; cx.beginPath(); cx.ellipse(0, 0, er, er * (1.1 + f.surp * .2) * Math.max(.08, open), 0, 0, TAU); cx.fill();
        if (open > .3) {
          cx.fillStyle = '#2b1d12'; cx.beginPath(); cx.arc(f.lx, f.ly, er * .55, 0, TAU); cx.fill();
          cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(f.lx - er * .18, f.ly - er * .2, er * .17, 0, TAU); cx.fill();
        }
      }
      cx.restore();
    });
    // mouth
    cx.save(); cx.translate(0, R * .38);
    if (f.surp > .25) { cx.fillStyle = '#8a2f2f'; cx.beginPath(); cx.ellipse(0, 0, R * .12 * f.surp + R * .04, R * .15 * f.surp + R * .05, 0, 0, TAU); cx.fill(); }
    else if (f.giggle > .2) { cx.fillStyle = '#8a2f2f'; cx.beginPath(); cx.arc(0, -R * .05, R * .22, 0, Math.PI); cx.closePath(); cx.fill(); cx.fillStyle = '#ff8fa3'; cx.beginPath(); cx.arc(0, R * .1, R * .09, Math.PI, 0); cx.fill(); }
    else { cx.beginPath(); cx.arc(0, -R * .12, R * .22, Math.PI * .2, Math.PI * .8); cx.stroke(); }
    cx.restore(); cx.restore();
  }

  /* --- bubbles --- */
  function newBubble(anywhere, x, y) {
    const r = M() * (.07 + Math.random() * .08);
    return { x: x != null ? x : r + Math.random() * (W - 2 * r), y: y != null ? y : anywhere ? Math.random() * H : H + r, r, vy: -(.5 + Math.random() * .8), ph: Math.random() * TAU, hue: HUES[Math.floor(Math.random() * HUES.length)], born: tSec };
  }
  function popAt(x, y, extra) {
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      if (tSec - b.born < .25) continue; // just-made bubbles can't pop instantly
      if (Math.hypot(b.x - x, b.y - y) < b.r + extra) {
        bubbles.splice(i, 1);
        rings.push({ x: b.x, y: b.y, r: b.r * .8, hue: b.hue, a: 1 });
        burst(b.x, b.y, b.hue, 9); note(b.y, .7);
      }
    }
  }
  function updBubbles(dt) {
    for (let i = bubbles.length - 1; i >= 0; i--) { const b = bubbles[i]; b.y += b.vy * dt; b.x += Math.sin(tSec * 1.3 + b.ph) * .4 * dt; if (b.y < -b.r) bubbles.splice(i, 1); }
    while (bubbles.length < 9) bubbles.push(newBubble(false));
    if (bubbles.length > 18) bubbles.splice(0, bubbles.length - 18);
  }
  function drawBubbles() {
    const L = night() ? 55 : 72, A = night() ? .6 : 1;
    bubbles.forEach(b => {
      const wb = Math.sin(tSec * 3 + b.ph) * .05;
      cx.save(); cx.translate(b.x, b.y); cx.scale(1 + wb, 1 - wb);
      const g = cx.createRadialGradient(0, 0, b.r * .6, 0, 0, b.r);
      g.addColorStop(0, `hsla(${b.hue},90%,${L}%,${.06 * A})`); g.addColorStop(1, `hsla(${b.hue + 40},90%,${L}%,${.4 * A})`);
      cx.fillStyle = g; cx.beginPath(); cx.arc(0, 0, b.r, 0, TAU); cx.fill();
      cx.strokeStyle = `hsla(${b.hue},90%,${L + 10}%,${.75 * A})`; cx.lineWidth = 2.5; cx.stroke();
      cx.fillStyle = `rgba(255,255,255,${.8 * A})`; cx.beginPath(); cx.ellipse(-b.r * .38, -b.r * .4, b.r * .17, b.r * .1, -.7, 0, TAU); cx.fill();
      cx.beginPath(); cx.arc(-b.r * .12, -b.r * .58, b.r * .05, 0, TAU); cx.fill();
      cx.restore();
    });
  }

  /* --- jellyfish --- */
  function tickleJelly() { jelly.glow = 1; jelly.happy = 1.2; jelly.hue += 25; for (let i = 0; i < Math.min(4, room()); i++) parts.push({ x: jelly.x + (Math.random() - .5) * jelly.s, y: jelly.y - jelly.s * .3, vx: (Math.random() - .5) * .8, vy: -1 - Math.random() * 1.5, r: 5 + Math.random() * 5, hue: 190, life: 1, decay: .008 }); note(jelly.y); }
  function updJelly(dt) {
    const j = jelly; j.s = M() * .15;
    if (ptrs.size) { let sx = 0, sy = 0; ptrs.forEach(p => { sx += p.x; sy += p.y; }); j.tx = sx / ptrs.size; j.ty = sy / ptrs.size + j.s * .6; }
    else if ((j.wander -= dt / 60) <= 0) { j.wander = 3 + Math.random() * 3; j.tx = j.s + Math.random() * (W - 2 * j.s); j.ty = j.s + Math.random() * (H - 2.5 * j.s); }
    const prev = j.ph; j.ph += dt / 60 * (ptrs.size ? 1.4 : .8);
    if (Math.floor(prev) !== Math.floor(j.ph)) { // one swim stroke per pulse
      const dx = j.tx - j.x, dy = j.ty - j.y, d = Math.hypot(dx, dy) || 1, f = Math.min(4, d / 60);
      j.vx += dx / d * f; j.vy += dy / d * f - .4;
    }
    j.x += j.vx * dt; j.y += j.vy * dt; j.vx *= Math.pow(.96, dt); j.vy *= Math.pow(.96, dt); j.vy += .01 * dt;
    j.x = Math.max(j.s, Math.min(W - j.s, j.x)); j.y = Math.max(j.s, Math.min(H - j.s * 1.6, j.y));
    j.glow = Math.max(0, j.glow - .015 * dt); j.happy = Math.max(0, j.happy - .012 * dt); j.spin = Math.max(0, j.spin - .016 * dt);
    babies.forEach((b, i) => { const tx = j.x + Math.cos(tSec * .8 + i * 2.1) * j.s * 2.2, ty = j.y + j.s * .8 + Math.sin(tSec * 1.1 + i * 2.1) * j.s; b.x += (tx - b.x) * .02 * dt; b.y += (ty - b.y) * .02 * dt; });
    if (Math.random() < .05 * dt) parts.push({ x: Math.random() * W, y: H + 10, vx: 0, vy: -.6 - Math.random(), r: 3 + Math.random() * 4, hue: 195, life: 1, decay: .004 });
  }
  function drawJellyAt(x, y, s, hue, ph, glow, happy, rot) {
    const L = night() ? 52 : 70, pulse = Math.sin(ph * TAU), bw = s * (1 + pulse * .08), bh = s * (.85 - pulse * .08);
    cx.save(); cx.translate(x, y); cx.rotate(rot || 0);
    // tentacles
    cx.lineCap = 'round';
    for (let i = 0; i < 5; i++) {
      const tx0 = (i - 2) * bw * .32; cx.strokeStyle = `hsla(${hue + i * 12},85%,${L}%,.75)`; cx.lineWidth = s * (i % 2 ? .06 : .09);
      cx.beginPath(); cx.moveTo(tx0, bh * .05);
      for (let k = 1; k <= 8; k++) { const yy = bh * .05 + k * s * .16, xx = tx0 + Math.sin(tSec * 3 - k * .7 + i) * s * .1 * (k / 8 + .3); cx.lineTo(xx, yy); }
      cx.stroke();
    }
    // glow
    if (glow > 0) { cx.fillStyle = `hsla(${hue},100%,75%,${glow * .35})`; cx.beginPath(); cx.arc(0, -bh * .3, s * 1.4, 0, TAU); cx.fill(); }
    // bell
    const g = cx.createLinearGradient(0, -bh, 0, bh * .2);
    g.addColorStop(0, `hsla(${hue},90%,${L + 12}%,.97)`); g.addColorStop(1, `hsla(${hue + 30},90%,${L}%,.92)`);
    cx.fillStyle = g; cx.beginPath(); cx.moveTo(-bw, 0);
    cx.bezierCurveTo(-bw, -bh * 1.35, bw, -bh * 1.35, bw, 0);
    for (let i = 0; i < 5; i++) { const x1 = bw - (i + .5) * bw * .4, x2 = bw - (i + 1) * bw * .4; cx.quadraticCurveTo(x1, bh * .22, x2, 0); }
    cx.closePath(); cx.fill();
    cx.fillStyle = 'rgba(255,255,255,.35)'; cx.beginPath(); cx.ellipse(-bw * .45, -bh * .62, bw * .18, bh * .12, -.6, 0, TAU); cx.fill();
    // face
    const ey = -bh * .32, ex = bw * .3, er = s * .075;
    cx.fillStyle = '#2b1d3a'; cx.strokeStyle = '#2b1d3a'; cx.lineWidth = s * .045;
    if (happy > .2) [-1, 1].forEach(sd => { cx.beginPath(); cx.arc(sd * ex, ey + er * .5, er, Math.PI * 1.1, Math.PI * 1.9); cx.stroke(); });
    else [-1, 1].forEach(sd => { cx.beginPath(); cx.arc(sd * ex, ey, er, 0, TAU); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(sd * ex - er * .3, ey - er * .35, er * .35, 0, TAU); cx.fill(); cx.fillStyle = '#2b1d3a'; });
    cx.fillStyle = 'hsla(345,95%,72%,.7)'; [-1, 1].forEach(sd => { cx.beginPath(); cx.ellipse(sd * ex * 1.55, ey + er * 1.6, er * 1.2, er * .7, 0, 0, TAU); cx.fill(); });
    cx.beginPath(); if (happy > .2) { cx.fillStyle = '#8a2f4f'; cx.arc(0, ey + er * 1.4, er * 1.1, 0, Math.PI); cx.fill(); } else { cx.arc(0, ey + er * .9, er * 1, Math.PI * .15, Math.PI * .85); cx.stroke(); }
    cx.restore();
  }
  function drawJelly() {
    babies.forEach(b => drawJellyAt(b.x, b.y, jelly.s * .38, b.hue, tSec * .9 + b.ph, 0, jelly.happy, Math.sin(tSec + b.ph) * .15));
    const j = jelly, tilt = Math.max(-.35, Math.min(.35, j.vx * .06));
    drawJellyAt(j.x, j.y, j.s, j.hue, j.ph, j.glow, j.happy, tilt + (1 - j.spin) * 0 + (j.spin > 0 ? (1 - j.spin) * TAU : 0));
  }

  function sceneFrame(dt) {
    tSec += dt / 60;
    const k = scene(); cx.globalCompositeOperation = 'source-over'; cx.shadowBlur = 0;
    if (k === 'ball') { updBall(dt); drawBall(); }
    else if (k === 'face') { updFace(dt); drawFace(); }
    else if (k === 'bubbles') { updBubbles(dt); drawBubbles(); }
    else if (k === 'jelly') { updJelly(dt); drawJelly(); }
  }

  /* ---- drawing ---- */
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (Math.abs(root.clientWidth - W) > 1 || Math.abs(root.clientHeight - H) > 1) size();
    try { frame(now); } catch (err) { parts = []; rings = []; shapes = []; }
  }
  function frame(now) {
    now = now || performance.now(); const dt = Math.min(3, (now - (last || now)) / 16.67); last = now;
    bgHue += ((((bgTarget - bgHue) % 360) + 540) % 360 - 180) * .01 * dt; // ease around the color wheel
    paintBg(Math.min(1, (scene() === 'sparkle' ? .12 : .3) * dt)); // themed scenes stay crisp
    cx.globalCompositeOperation = 'lighter';
    const L = night() ? 45 : 60, glow = night() ? .55 : 1;
    if (parts.length > CAP) parts.splice(0, parts.length - CAP);
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i]; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= .97; q.vy *= .97; q.life -= q.decay * dt;
      if (q.life <= 0) { parts.splice(i, 1); continue; }
      const r = q.r * (.4 + q.life * .6), g = cx.createRadialGradient(q.x, q.y, 0, q.x, q.y, r);
      g.addColorStop(0, `hsla(${q.hue},95%,${L}%,${q.life * .7 * glow})`); g.addColorStop(1, `hsla(${q.hue},95%,${L}%,0)`);
      cx.fillStyle = g; cx.beginPath(); cx.arc(q.x, q.y, r, 0, 6.283); cx.fill();
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      const o = rings[i]; o.r += (o.big ? 5 : 3) * dt; o.a -= (o.big ? .012 : .025) * dt;
      if (o.a <= 0) { rings.splice(i, 1); continue; }
      cx.strokeStyle = `hsla(${o.hue},90%,${L + 5}%,${o.a * glow})`; cx.lineWidth = o.big ? 6 : 4;
      cx.beginPath(); cx.arc(o.x, o.y, o.r, 0, 6.283); cx.stroke();
    }
    sceneFrame(dt);
    cx.globalCompositeOperation = 'source-over';
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]; s.s += (s.max - s.s) * .12 * dt; s.rot += s.vr * dt; s.life -= .008 * dt; s.y -= .25 * dt;
      if (s.life <= 0) { shapes.splice(i, 1); continue; }
      cx.save(); cx.translate(s.x, s.y); cx.rotate(s.rot);
      cx.fillStyle = `hsla(${s.hue},90%,${L - 5}%,${Math.min(1, s.life * 1.5) * .9 * glow})`; cx.shadowColor = `hsla(${s.hue},100%,${L}%,.8)`; cx.shadowBlur = 24;
      path(s.kind, s.s); cx.fill(); cx.restore(); cx.shadowBlur = 0;
    }
    // Idle sparkle so the screen still feels alive between touches.
    if (Math.random() < .04 * dt) parts.push({ x: Math.random() * W, y: Math.random() * H, vx: 0, vy: -.2, r: 6 + Math.random() * 6, hue: bgHue + 120 + Math.random() * 60, life: 1, decay: .008 });
  }
  function path(k, s) {
    cx.beginPath();
    if (k === 'circle') { cx.arc(0, 0, s, 0, 6.283); return; }
    if (k === 'star') { for (let i = 0; i < 10; i++) { const r = i % 2 ? s * .45 : s, a = i * Math.PI / 5 - Math.PI / 2; cx.lineTo(Math.cos(a) * r, Math.sin(a) * r); } cx.closePath(); return; }
    if (k === 'heart') { const u = s / 16; cx.moveTo(0, 5 * u); cx.bezierCurveTo(0, 2 * u, -4 * u, -10 * u, -12 * u, -6 * u); cx.bezierCurveTo(-20 * u, -1 * u, -10 * u, 10 * u, 0, 16 * u); cx.bezierCurveTo(10 * u, 10 * u, 20 * u, -1 * u, 12 * u, -6 * u); cx.bezierCurveTo(4 * u, -10 * u, 0, 2 * u, 0, 5 * u); return; }
    if (k === 'flower') { for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; cx.moveTo(Math.cos(a) * s * .55 + s * .38, Math.sin(a) * s * .55); cx.arc(Math.cos(a) * s * .55, Math.sin(a) * s * .55, s * .38, 0, 6.283); } }
  }

  /* ---- optional soft sound (off by default) ---- */
  function audio() {
    if (!sound) return null;
    try {
      // "ambient" mixes with whatever is already playing instead of pausing it (iOS 17+).
      if (navigator.audioSession) navigator.audioSession.type = 'ambient';
      if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === 'suspended') ac.resume();
    } catch (_) { return null; }
    return ac;
  }
  function tone(f, vol, dur) {
    const a = audio(); if (!a) return;
    const o = a.createOscillator(), g = a.createGain(), t = a.currentTime;
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol * (night() ? .5 : 1), t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur + .05);
  }
  function note(y, v = 1) { if (sound) tone(SCALE[Math.max(0, Math.min(SCALE.length - 1, Math.floor((1 - y / H) * SCALE.length)))], .12 * v, .9); }
  function chord() { if (sound) [0, 2, 4].forEach((ix, i) => setTimeout(() => tone(SCALE[ix], .09, 1.4), i * 70)); }

  /* ---- exit hold ---- */
  /* ---- scene menu: hold the bottom button 1.5s (ring fills) to unlock it ---- */
  let scnT = null, menuT = null;
  const RING = 2 * Math.PI * 19;
  function scnHold() {
    if (!root.querySelector('.pm-menu').hidden) return;
    const t0 = performance.now(), prog = root.querySelector('.pm-prog2'); root.classList.add('scn-holding');
    const step = () => { const f = Math.min(1, (performance.now() - t0) / 1500); prog.style.strokeDashoffset = RING * (1 - f); if (f >= 1) { scnRelease(); return menuOpen(); } scnT = requestAnimationFrame(step); };
    step();
  }
  function scnRelease() { cancelAnimationFrame(scnT); scnT = null; if (!root) return; root.classList.remove('scn-holding'); root.querySelector('.pm-prog2').style.strokeDashoffset = RING; }
  function menuOpen() {
    const m = root.querySelector('.pm-menu');
    m.querySelector('.pm-grid').innerHTML = SCENES.map((s, i) => `<button class="pm-tile${i === scIx ? ' on' : ''}" data-sc="${i}"><span>${s.ic}</span><b>${s.name}</b></button>`).join('');
    m.hidden = false; ptrs.clear();
    clearTimeout(menuT); menuT = setTimeout(menuClose, 10000); // closes itself if nobody picks
  }
  function menuClose() { clearTimeout(menuT); if (root) root.querySelector('.pm-menu').hidden = true; }

  function holdStart() {
    exitStart = performance.now(); root.classList.add('holding');
    const prog = root.querySelector('.pm-prog'), C = 2 * Math.PI * 19;
    const step = () => {
      const f = Math.min(1, (performance.now() - exitStart) / 3000);
      prog.style.strokeDashoffset = C * (1 - f);
      if (f >= 1) return close();
      exitT = requestAnimationFrame(step);
    };
    step();
  }
  function holdEnd() { cancelAnimationFrame(exitT); exitT = null; if (root) { root.classList.remove('holding'); root.querySelector('.pm-prog').style.strokeDashoffset = 2 * Math.PI * 19; } }

  async function lockWake() { try { if ('wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (_) {} }

  function openPlay() {
    if (!root) build();
    open = true; root.hidden = false; root.classList.add('show');
    document.body.style.overflow = 'hidden';
    parts = []; rings = []; shapes = []; ptrs.clear();
    window.scrollTo(0, 0);
    size(); holdEnd(); lockWake(); last = 0;
    setTimeout(size, 50); setTimeout(size, 400);
    setScene(scIx);
    cancelAnimationFrame(raf); loop();
    setTimeout(() => root && root.classList.add('hint-off'), 3500);
  }
  function close() {
    open = false; cancelAnimationFrame(raf); raf = 0; holdEnd(); scnRelease(); menuClose();
    root.classList.remove('show', 'hint-off'); root.hidden = true; document.body.style.overflow = '';
    try { if (wake) wake.release(); } catch (_) {} wake = null;
    try { if (ac) { ac.close(); ac = null; } } catch (_) {}
  }
  window.SproutPlay = { open: openPlay, close };
})();
