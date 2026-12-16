/* Sprout Play mode: a full-screen color toy for little fingers.
   Thirteen scenes (sparkles, ball, sun, bubbles, jellyfish, peekaboo, pond, fingerpaint,
   fireflies, blocks, black & white, garden, fish tank). Every touch leaves a glowing trail, taps pop bursts and shapes, and big multi-finger
   scrunches bloom and shift the background. Silent by default, so music keeps playing.
   Hold the lock in the top-left corner for 2 seconds to leave. */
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
      <button class="pm-exit" aria-label="Hold for 2 seconds to exit"><svg viewBox="0 0 44 44"><circle class="pm-trk" cx="22" cy="22" r="19"/><circle class="pm-prog" cx="22" cy="22" r="19"/></svg><span>🔒</span></button>
      <button class="pm-snd" aria-label="Sound">${sound ? '🔊' : '🔇'}</button>
      <button class="pm-scn" aria-label="Hold to pick a scene"><svg viewBox="0 0 44 44"><circle class="pm-trk" cx="22" cy="22" r="19"/><circle class="pm-prog2" cx="22" cy="22" r="19"/></svg><span class="pm-scn-ic">✨</span></button>
      <div class="pm-menu" hidden><div class="pm-mbox"><div class="pm-mh"><b>Pick a scene</b><button class="pm-mx" aria-label="Close">✕</button></div><div class="pm-grid"></div></div></div>
      <div class="pm-name"></div>
      <div class="pm-hint">Hold 🔒 for 2 seconds to exit</div>`;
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
    const k = SCENES[scIx].k;
    cx.globalCompositeOperation = 'source-over';
    if (k === 'bw') { cx.fillStyle = `rgba(0,0,0,${a})`; cx.fillRect(0, 0, W, H); return; }
    const l = (night() ? 6 : 11) + (k === 'pond' || k === 'garden' || k === 'fish' ? (night() ? 3 : 9) : 0);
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
    if (fxOn()) burst(p.x, p.y, hue, Math.round((sp ? 12 : 6) * crowd()));
    if (sp && ptrs.size <= 2) rings.push({ x: p.x, y: p.y, r: 6, hue, a: 1 });
    if (ptrs.size <= 2) note(p.y);
    sceneDown(p);
  }
  function move(id, ex, ey) {
    const p = ptrs.get(id); if (!p) return;
    const dx = ex - p.x, dy = ey - p.y, d = Math.hypot(dx, dy);
    const steps = Math.min(room(), Math.max(1, Math.min(6, Math.floor(d * crowd() / 9))));
    for (let i = 1; i <= (fxOn() ? steps : 0); i++) {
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
    if (fxOn()) for (let i = 0; i < (sp ? 2 : 1); i++) rings.push({ x, y, r: 10 + i * 22, hue: hue + i * 25, a: sp ? .8 : .45, big: 1 });
    if (fxOn()) burst(x, y, hue, sp ? 18 : 8);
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
    { k: 'jelly', ic: '🪼', name: 'Jellyfish', bg: 212 },
    { k: 'peek', ic: '🙈', name: 'Peekaboo', bg: 280 },
    { k: 'pond', ic: '🦆', name: 'Animal pond', bg: 188 },
    { k: 'paint', ic: '🖍️', name: 'Fingerpaint', bg: 235, fx: false },
    { k: 'flies', ic: '🌙', name: 'Fireflies', bg: 240, fx: false },
    { k: 'blocks', ic: '🧱', name: 'Stack & topple', bg: 215 },
    { k: 'bw', ic: '🔲', name: 'Black & white', bg: 0, fx: false },
    { k: 'garden', ic: '🌷', name: 'Garden', bg: 205 },
    { k: 'fish', ic: '🐠', name: 'Fish tank', bg: 205 }
  ];
  const fxOn = () => SCENES[scIx].fx !== false;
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
    peekInit(); pondInit(); paint = []; fliesInit(); blocksInit(); bwInit(); garden = []; fishInit();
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
    if (k === 'peek') peekTap(p);
    if (k === 'pond') pondTap(p.x, p.y, false);
    if (k === 'paint') paintAdd(p.x, p.y, p.x + .1, p.y, p.hue);
    if (k === 'blocks') blockDrop(p.x);
    if (k === 'bw') bwTap(p.x, p.y, false);
    if (k === 'garden') { p.gd = 0; gardenPop(p.x, p.y); }
  }
  function sceneMove(p) {
    const k = scene();
    if (k === 'ball') {
      const dx = ball.x - p.x, dy = ball.y - p.y, d = Math.hypot(dx, dy) || 1, min = ball.r + 16;
      if (d < min) { ball.x += dx / d * (min - d); ball.y += dy / d * (min - d); ball.vx += dx / d * 1.2 + p.vx * .35; ball.vy += dy / d * 1.2 + p.vy * .35; }
    }
    if (k === 'bubbles') popAt(p.x, p.y, 0);
    if (k === 'jelly' && Math.hypot(p.x - jelly.x, p.y - jelly.y) < jelly.s * 1.1 && jelly.glow < .3) tickleJelly();
    if (k === 'paint') paintAdd(p.x - p.vx, p.y - p.vy, p.x, p.y, p.hue);
    if (k === 'garden' && (p.gd = (p.gd || 0) + Math.hypot(p.vx, p.vy)) > 140) { p.gd = 0; gardenPop(p.x, p.y); }
  }
  function sceneBloom(x, y) {
    const k = scene();
    if (k === 'ball') { const dx = ball.x - x, dy = ball.y - y, d = Math.hypot(dx, dy) || 1, f = d < ball.r * 3 ? 12 : 6; ball.vx += dx / d * f; ball.vy += dy / d * f; ball.sq = 1; ball.sqA = Math.atan2(dy, dx); ball.hue += 90; }
    if (k === 'face') { face.giggle = 1.4; face.wob = 1.5; for (let i = 0; i < 1; i++) shape(face.x + (Math.random() - .5) * face.R * 2.4, face.y + (Math.random() - .5) * face.R * 2.4, 330 + Math.random() * 40); }
    if (k === 'bubbles') { popAt(x, y, 170); for (let i = 0; i < 2; i++) bubbles.push(newBubble(false, x + (Math.random() - .5) * 80, y)); }
    if (k === 'jelly') { tickleJelly(); jelly.spin = 1; jelly.hue += 60; }
    if (k === 'peek') { peek.wig = 1; }
    if (k === 'pond') pondTap(x, y, true);
    if (k === 'paint') paintSplat(x, y);
    if (k === 'flies') fliesScatter(x, y);
    if (k === 'blocks') startTopple();
    if (k === 'bw') bwTap(x, y, true);
    if (k === 'garden') for (let i = 0; i < 3; i++) gardenPop(x + rnd(-1, 1) * M() * .25, y + rnd(-1, 1) * M() * .2);
    if (k === 'fish') fishScatter(x, y);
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
    else if (k === 'peek') { updPeek(dt); drawPeek(); }
    else if (k === 'pond') { updPond(dt); drawPond(); }
    else if (k === 'paint') { updPaint(dt); drawPaint(); }
    else if (k === 'flies') { updFlies(dt); drawFlies(); }
    else if (k === 'blocks') { updBlocks(dt); drawBlocks(); }
    else if (k === 'bw') { updBw(dt); drawBw(); }
    else if (k === 'garden') { updGarden(dt); drawGarden(); }
    else if (k === 'fish') { updFish(dt); drawFish(); }
  }
  /* ================= more scenes ================= */
  const EMO = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  const rnd = (a, b) => a + Math.random() * (b - a), pick = a => a[Math.floor(Math.random() * a.length)];
  function emo(ch, x, y, sz, rot, a, sx, sy) {
    cx.save(); cx.globalAlpha = Math.max(0, Math.min(1, a == null ? 1 : a)) * (night() ? .85 : 1);
    const fs = Math.max(1, Math.min(96, Math.round(sz))), k = sz / fs;
    cx.translate(x, y); if (rot) cx.rotate(rot); cx.scale((sx || 1) * k, (sy || 1) * k);
    cx.font = `${fs}px ${EMO}`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText(ch, 0, 0); cx.restore();
  }
  function rr(x, y, w, h, r) { cx.beginPath(); cx.moveTo(x + r, y); cx.arcTo(x + w, y, x + w, y + h, r); cx.arcTo(x + w, y + h, x, y + h, r); cx.arcTo(x, y + h, x, y, r); cx.arcTo(x, y, x + w, y, r); cx.closePath(); }
  function blip(i, v = 1) { if (sound) tone(SCALE[((Math.round(i) % SCALE.length) + SCALE.length) % SCALE.length], .1 * v, .7); }
  const yNote = y => Math.floor((1 - y / H) * SCALE.length);

  /* --- peekaboo --- */
  // With sound on, the animal says "peekaboo!" out loud in a bright, playful voice.
  const speaks = () => sound && 'speechSynthesis' in window;
  function say(t) { if (!speaks()) return; try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.pitch = 1.7; u.rate = .95; u.volume = night() ? .5 : .9; speechSynthesis.speak(u); } catch (_) {} }
  const PEEK = ['🐶', '🐱', '🐻', '🐰', '🐼', '🐵', '🐸', '🐷', '🦁', '🐮', '🐥'];
  let peek;
  function peekInit() { peek = { ix: Math.floor(Math.random() * PEEK.length), cov: 1, tgt: 1, out: 0, pop: 0, wig: 0, hue: pick(HUES), swap: false }; }
  function peekTap(p) {
    const k = peek;
    if (k.tgt === 1 && k.cov > .8) { k.tgt = 0; k.out = 3.2; k.pop = 1; k.swap = true; say('peekaboo!'); if (!speaks()) chord(); burst(W / 2, H * .45, k.hue, 10); }
    else if (k.tgt === 0) { k.wig = 1; k.out = Math.max(k.out, 1.5); blip(yNote(p.y)); }
  }
  function updPeek(dt) {
    const k = peek; k.cov += (k.tgt - k.cov) * .1 * dt;
    if (k.tgt === 0 && (k.out -= dt / 60) <= 0) k.tgt = 1;
    if (k.tgt === 1 && k.cov > .985 && k.swap) { k.ix = (k.ix + 1 + Math.floor(Math.random() * (PEEK.length - 1))) % PEEK.length; k.hue = pick(HUES); k.swap = false; }
    k.pop = Math.max(0, k.pop - .03 * dt); k.wig = Math.max(0, k.wig - .03 * dt);
  }
  function drawPeek() {
    const k = peek, cxp = W / 2, cyp = H * .45, sz = M() * .42;
    const bounce = 1 + Math.sin((1 - k.pop) * Math.PI) * .22 * (k.pop > 0 ? 1 : 0);
    emo(PEEK[k.ix], cxp, cyp, sz * bounce, Math.sin(tSec * 24) * .14 * k.wig);
    if (k.cov < .6) {
      const fz = Math.round(M() * .085), by0 = cyp - sz * .95, pw = fz * 5.6, ph = fz * 1.7;
      cx.save(); cx.globalAlpha = Math.min(1, (1 - k.cov) * 1.6) * (night() ? .75 : 1);
      cx.translate(cxp, by0); cx.scale(.9 + k.pop * .15, .9 + k.pop * .15);
      cx.fillStyle = '#fff'; rr(-pw / 2, -ph / 2, pw, ph, ph / 2); cx.fill();
      cx.beginPath(); cx.moveTo(-fz * .4, ph / 2 - 2); cx.lineTo(fz * .4, ph / 2 - 2); cx.lineTo(0, ph / 2 + fz * .6); cx.closePath(); cx.fill();
      cx.fillStyle = `hsl(${k.hue},75%,45%)`; cx.font = `900 ${fz}px system-ui`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('peekaboo!', 0, 1);
      cx.restore();
    }
    // the blanket: slides down to reveal, back up to hide
    const bw = M() * .7, bh = M() * .62, by = cyp - bh / 2 + (1 - k.cov) * H * .8, L = night() ? 45 : 62;
    cx.save(); cx.translate(cxp, by + bh / 2); cx.rotate(k.cov > .95 ? Math.sin(tSec * 2.2) * .05 : 0); cx.translate(-cxp, -(by + bh / 2));
    cx.fillStyle = `hsl(${k.hue},70%,${L}%)`; rr(cxp - bw / 2, by, bw, bh, bw * .14); cx.fill();
    cx.fillStyle = `hsla(${k.hue + 40},80%,${L + 20}%,.8)`;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { cx.beginPath(); cx.arc(cxp - bw * .36 + i * bw * .24 + (j % 2) * bw * .12, by + bh * .16 + j * bh * .23, bw * .045, 0, TAU); cx.fill(); }
    cx.fillStyle = `hsl(${k.hue},70%,${L - 12}%)`; for (let i = 0; i < 9; i++) { cx.beginPath(); cx.arc(cxp - bw / 2 + bw * (i + .5) / 9, by + bh, bw * .03, 0, TAU); cx.fill(); }
    cx.restore();
  }

  /* --- pond --- */
  const POND = ['🦆', '🐸', '🐢', '🦢'];
  let pond = [];
  function pondInit() { pond = POND.map((ch, i) => ({ ch, i, x: W * (.2 + .2 * i), y: H * (.3 + .17 * (i % 3)), vx: rnd(-.6, .6), vy: rnd(-.4, .4), z: 0, vz: 0, spin: 0, ph: Math.random() * TAU })); }
  function pondTap(x, y, big) {
    const sz = M() * .21; let hit = false;
    pond.forEach(c => { if (Math.hypot(c.x - x, c.y - c.z - y) < sz * (big ? 2.5 : 1)) { if (c.z < 5) c.vz = big ? 7 : 6; c.spin = 1; blip(c.i * 2 + 1); hit = true; } });
    if (!hit) rings.push({ x, y, r: 8, hue: 190, a: .5 });
  }
  function updPond(dt) {
    const sz = M() * .21;
    pond.forEach(c => {
      c.x += c.vx * dt; c.y += c.vy * dt;
      if (Math.random() < .008 * dt) { c.vx = rnd(-.7, .7); c.vy = rnd(-.4, .4); }
      if (c.x < sz) { c.x = sz; c.vx = Math.abs(c.vx); } if (c.x > W - sz) { c.x = W - sz; c.vx = -Math.abs(c.vx); }
      if (c.y < sz * 1.6) { c.y = sz * 1.6; c.vy = Math.abs(c.vy); } if (c.y > H - sz) { c.y = H - sz; c.vy = -Math.abs(c.vy); }
      c.vz -= .3 * dt; c.z += c.vz * dt;
      if (c.z < 0) { if (c.vz < -3) rings.push({ x: c.x, y: c.y + sz * .3, r: sz * .3, hue: 195, a: .6 }); c.z = 0; c.vz = 0; }
      c.spin = Math.max(0, c.spin - .025 * dt);
    });
  }
  function drawPond() {
    cx.strokeStyle = `hsla(190,70%,${night() ? 30 : 55}%,.22)`; cx.lineWidth = 3;
    for (let r = 1; r < 7; r++) { const yy = H * r / 7; cx.beginPath(); for (let x = 0; x <= W + 20; x += 20) cx.lineTo(x, yy + Math.sin(x * .02 + tSec * 1.2 + r) * 6); cx.stroke(); }
    const sz = M() * .21;
    pond.slice().sort((a, b) => a.y - b.y).forEach(c => {
      const bob = Math.sin(tSec * 2 + c.ph) * sz * .05;
      cx.fillStyle = 'rgba(0,0,0,.18)'; cx.beginPath(); cx.ellipse(c.x, c.y + sz * .42, sz * .45, sz * .1, 0, 0, TAU); cx.fill();
      emo(c.ch, c.x, c.y - c.z + bob, sz, c.spin > 0 ? (1 - c.spin) * TAU : 0, 1, c.vx > 0 ? -1 : 1, 1);
    });
  }

  /* --- fingerpaint --- */
  let paint = [];
  function paintAdd(x1, y1, x2, y2, hue) { paint.push({ x1, y1, x2, y2, w: M() * (ptrs.size > 2 ? .05 : .075), hue, life: 1 }); if (paint.length > 700) paint.splice(0, paint.length - 700); }
  function updPaint(dt) { for (let i = paint.length - 1; i >= 0; i--) if ((paint[i].life -= .0016 * dt) <= 0) paint.splice(i, 1); }
  function drawPaint() {
    const L = night() ? 45 : 62; cx.lineCap = 'round';
    paint.forEach(s => { cx.strokeStyle = `hsla(${s.hue},88%,${L}%,${Math.min(1, s.life * 2.5) * (night() ? .7 : 1)})`; cx.lineWidth = s.w; cx.beginPath(); cx.moveTo(s.x1, s.y1); cx.lineTo(s.x2, s.y2); cx.stroke(); });
  }
  function paintSplat(x, y) { const h = pick(HUES); for (let i = 0; i < 7; i++) { const a = Math.random() * TAU, d = rnd(10, M() * .15), px = x + Math.cos(a) * d, py = y + Math.sin(a) * d; paint.push({ x1: px, y1: py, x2: px + .1, y2: py, w: M() * rnd(.04, .1), hue: h + rnd(-20, 20), life: 1 }); } }

  /* --- fireflies --- */
  let flies = [];
  function fliesInit() { flies = []; for (let i = 0; i < 34; i++) flies.push({ x: Math.random() * W, y: Math.random() * H, vx: 0, vy: 0, ph: Math.random() * TAU, hue: rnd(45, 75), tx: Math.random() * W, ty: Math.random() * H, scare: 0 }); }
  function fliesScatter(x, y) { flies.forEach(f => { const dx = f.x - x, dy = f.y - y, d = Math.hypot(dx, dy) || 1; if (d < M() * .7) { f.vx += dx / d * 6; f.vy += dy / d * 6; f.scare = 1.2; } }); }
  function updFlies(dt) {
    const list = [...ptrs.values()];
    flies.forEach((f, i) => {
      f.scare = Math.max(0, f.scare - dt / 60);
      let tx = f.tx, ty = f.ty;
      if (list.length && f.scare <= 0) { const p = list[i % list.length], r = 30 + (i % 5) * 14; tx = p.x + Math.cos(tSec * 1.3 + f.ph) * r; ty = p.y + Math.sin(tSec * 1.7 + f.ph) * r; }
      else if (Math.random() < .006 * dt) { f.tx = Math.random() * W; f.ty = Math.random() * H; }
      f.vx += (tx - f.x) * .0007 * dt + rnd(-.05, .05); f.vy += (ty - f.y) * .0007 * dt + rnd(-.05, .05);
      const sp = Math.hypot(f.vx, f.vy), mx = f.scare > 0 ? 7 : 3.2; if (sp > mx) { f.vx *= mx / sp; f.vy *= mx / sp; }
      f.vx *= Math.pow(.97, dt); f.vy *= Math.pow(.97, dt); f.x += f.vx * dt; f.y += f.vy * dt;
    });
  }
  function drawFlies() {
    cx.globalCompositeOperation = 'lighter';
    flies.forEach(f => {
      const tw = .55 + .45 * Math.sin(tSec * 3 + f.ph), r = 16 + tw * 10, a = (night() ? .5 : .85) * tw;
      const g = cx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
      g.addColorStop(0, `hsla(${f.hue},100%,75%,${a})`); g.addColorStop(.25, `hsla(${f.hue},100%,60%,${a * .5})`); g.addColorStop(1, `hsla(${f.hue},100%,50%,0)`);
      cx.fillStyle = g; cx.beginPath(); cx.arc(f.x, f.y, r, 0, TAU); cx.fill();
    });
    cx.globalCompositeOperation = 'source-over';
  }

  /* --- stack and topple --- */
  let blocks = [], topple = 0, toppleAt = 6;
  const blkS = () => M() * .14;
  function blocksInit() { blocks = []; topple = 0; toppleAt = 5 + Math.floor(Math.random() * 3); }
  function blockDrop(x) {
    if (topple || blocks.length >= toppleAt) return;
    const s = blkS(), n = blocks.length;
    let hx = n ? blocks[n - 1].hx + rnd(-s * .22, s * .22) : x; hx = Math.max(s, Math.min(W - s, hx));
    blocks.push({ hx, x: hx, y: -s, vy: 0, vx: 0, rot: 0, vr: 0, hue: HUES[(n * 3) % HUES.length], landed: false, n });
  }
  function startTopple() {
    if (topple || blocks.length < 2) return; topple = .001; const dir = Math.random() < .5 ? -1 : 1;
    blocks.forEach((b, i) => { b.landed = true; b.vx = dir * (.6 + i * .7) + rnd(-.4, .4); b.vy = -rnd(.5, 2.5); b.vr = dir * rnd(.02, .07); });
    chord();
  }
  function updBlocks(dt) {
    const s = blkS(), fl = H - 6;
    if (!topple) {
      const n = blocks.length, sway = n > 3 ? Math.sin(tSec * 2.6) * (n - 3) * .5 : 0;
      blocks.forEach((b, i) => {
        const rest = fl - s * (i + .5);
        if (!b.landed) { b.vy += .55 * dt; b.y += b.vy * dt; if (b.y >= rest) { b.y = rest; b.vy = 0; b.landed = true; blip(i + 1); burst(b.x, b.y + s / 2, b.hue, 4); } }
        else { b.y = rest; b.x = b.hx + sway * i * i * .35; b.rot = sway * .012 * i; }
      });
      if (n >= toppleAt && blocks.every(b => b.landed)) { if ((blocks.wait = (blocks.wait || 0) + dt / 60) > .9) startTopple(); }
    } else {
      topple += dt / 60;
      blocks.forEach(b => {
        b.vy += .5 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.vr * dt;
        if (b.y > fl - s / 2) { b.y = fl - s / 2; b.vy *= -.35; b.vx *= .8; b.vr *= .6; }
        if (b.x < s / 2) { b.x = s / 2; b.vx = Math.abs(b.vx) * .6; } if (b.x > W - s / 2) { b.x = W - s / 2; b.vx = -Math.abs(b.vx) * .6; }
      });
      if (topple > 3.6) blocksInit();
    }
  }
  function drawBlocks() {
    const s = blkS(), L = night() ? 46 : 60, fade = topple > 3 ? Math.max(0, 1 - (topple - 3) / .6) : 1;
    cx.save(); cx.globalAlpha = fade * (night() ? .85 : 1);
    blocks.forEach(b => {
      cx.save(); cx.translate(b.x, b.y); cx.rotate(b.rot);
      cx.fillStyle = `hsl(${b.hue},80%,${L}%)`; rr(-s / 2, -s / 2, s, s, s * .18); cx.fill();
      cx.fillStyle = 'rgba(255,255,255,.28)'; rr(-s / 2 + s * .08, -s / 2 + s * .07, s * .84, s * .22, s * .1); cx.fill();
      cx.fillStyle = '#2b1d3a'; [-1, 1].forEach(d => { cx.beginPath(); cx.arc(d * s * .17, -s * .02, s * .055, 0, TAU); cx.fill(); });
      cx.strokeStyle = '#2b1d3a'; cx.lineWidth = s * .045; cx.lineCap = 'round'; cx.beginPath(); cx.arc(0, s * .08, s * .12, Math.PI * .2, Math.PI * .8); cx.stroke();
      cx.restore();
    });
    cx.restore();
  }

  /* --- black & white shapes --- */
  const BWK = ['dot', 'check', 'stripe', 'star', 'ring', 'tri'];
  let bw = [];
  function bwInit() { bw = BWK.map((k, i) => ({ k, x: rnd(.25, .75) * W, y: (i + .5) / BWK.length * H, vx: rnd(-.5, .5), vy: rnd(-.3, .3), rot: Math.random() * TAU, vr: rnd(-.004, .004), col: 0, hue: HUES[i + 1], sq: 0 })); }
  function bwTap(x, y, all) { const s = M() * .14; bw.forEach((o, i) => { if (all || Math.hypot(o.x - x, o.y - y) < s * 1.4) { o.col = 1; o.sq = 1; o.vr += rnd(-.03, .03); blip(i + 2); } }); }
  function updBw(dt) {
    const s = M() * .14;
    bw.forEach(o => {
      o.x += o.vx * dt; o.y += o.vy * dt; o.rot += o.vr * dt; o.vr *= Math.pow(.99, dt); if (Math.abs(o.vr) < .004) o.vr = Math.sign(o.vr || 1) * .004;
      if (o.x < s) { o.x = s; o.vx = Math.abs(o.vx); } if (o.x > W - s) { o.x = W - s; o.vx = -Math.abs(o.vx); }
      if (o.y < s) { o.y = s; o.vy = Math.abs(o.vy); } if (o.y > H - s) { o.y = H - s; o.vy = -Math.abs(o.vy); }
      o.col = Math.max(0, o.col - .004 * dt); o.sq = Math.max(0, o.sq - .04 * dt);
    });
  }
  function drawBw() {
    const s = M() * .14;
    bw.forEach(o => {
      const fg = `hsl(${o.hue},${Math.round(92 * o.col)}%,${Math.round(100 - 42 * o.col)}%)`, bk = '#000';
      cx.save(); cx.translate(o.x, o.y); cx.rotate(o.rot); const sc = 1 + Math.sin(o.sq * Math.PI) * .15; cx.scale(sc, sc);
      cx.fillStyle = fg;
      if (o.k === 'dot') { cx.beginPath(); cx.arc(0, 0, s, 0, TAU); cx.fill(); cx.fillStyle = bk; cx.beginPath(); cx.arc(0, 0, s * .55, 0, TAU); cx.fill(); cx.fillStyle = fg; cx.beginPath(); cx.arc(0, 0, s * .22, 0, TAU); cx.fill(); }
      else if (o.k === 'check') { const c = s * 1.6 / 4; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { cx.fillStyle = (i + j) % 2 ? bk : fg; cx.fillRect(-s * .8 + i * c, -s * .8 + j * c, c + .5, c + .5); } cx.strokeStyle = fg; cx.lineWidth = 3; cx.strokeRect(-s * .8, -s * .8, s * 1.6, s * 1.6); }
      else if (o.k === 'stripe') { cx.beginPath(); cx.arc(0, 0, s, 0, TAU); cx.fill(); cx.save(); cx.clip(); cx.fillStyle = bk; for (let i = -3; i <= 3; i += 2) cx.fillRect(i * s / 3.5 - s / 7, -s, s / 3.5, s * 2); cx.restore(); }
      else if (o.k === 'star') { path('star', s * 1.1); cx.fill(); cx.fillStyle = bk; cx.beginPath(); cx.arc(0, 0, s * .2, 0, TAU); cx.fill(); }
      else if (o.k === 'ring') { cx.strokeStyle = fg; cx.lineWidth = s * .16; [.92, .55].forEach(r => { cx.beginPath(); cx.arc(0, 0, s * r, 0, TAU); cx.stroke(); }); cx.beginPath(); cx.arc(0, 0, s * .2, 0, TAU); cx.fill(); }
      else { cx.beginPath(); cx.moveTo(0, -s); cx.lineTo(s * .95, s * .7); cx.lineTo(-s * .95, s * .7); cx.closePath(); cx.fill(); cx.fillStyle = bk; cx.beginPath(); cx.moveTo(0, -s * .3); cx.lineTo(s * .4, s * .4); cx.lineTo(-s * .4, s * .4); cx.closePath(); cx.fill(); }
      cx.restore();
    });
  }

  /* --- pop-up garden --- */
  const GARDEN = ['🌷', '🌻', '🌼', '🍄', '🐰', '🐞', '🦋', '🌸', '🐌', '🐝', '🐣'];
  let garden = [];
  function gardenPop(x, y) {
    garden.push({ ch: pick(GARDEN), x, y: Math.max(y, H * .2), t: 0, life: 7, s: M() * rnd(.13, .18), rot: rnd(-.2, .2), ph: Math.random() * TAU });
    if (garden.length > 14) garden[0].life = Math.min(garden[0].life, garden[0].t + .6);
    if (garden.length > 20) garden.shift();
    blip(yNote(y));
  }
  function updGarden(dt) {
    for (let i = garden.length - 1; i >= 0; i--) { const g = garden[i]; g.t += dt / 60; if (g.t > g.life) { garden.splice(i, 1); continue; }
      if (g.ch === '🦋' || g.ch === '🐝') { g.x += Math.sin(g.t * 3 + g.ph) * 1.2 * dt; g.y -= .35 * dt; } }
  }
  function drawGarden() {
    const gy = H * .86;
    cx.fillStyle = `hsl(120,45%,${night() ? 16 : 30}%)`; cx.beginPath(); cx.moveTo(0, H);
    for (let x = 0; x <= W + 20; x += 20) cx.lineTo(x, gy + Math.sin(x * .015) * 14); cx.lineTo(W, H); cx.closePath(); cx.fill();
    cx.strokeStyle = `hsl(115,50%,${night() ? 22 : 40}%)`; cx.lineWidth = 3; cx.lineCap = 'round';
    for (let x = 6; x < W; x += 17) { const y0 = gy + Math.sin(x * .015) * 14 + 6, sw = Math.sin(tSec * 1.5 + x) * 4; cx.beginPath(); cx.moveTo(x, y0 + 8); cx.quadraticCurveTo(x, y0 - 6, x + sw, y0 - 16); cx.stroke(); }
    garden.forEach(g => {
      let sc = 1 - Math.exp(-g.t * 7) * Math.cos(g.t * 16); if (g.t > g.life - .6) sc *= Math.max(0, (g.life - g.t) / .6);
      const hop = (g.ch === '🐰' || g.ch === '🐣') ? -Math.abs(Math.sin(g.t * 4)) * g.s * .35 : 0;
      emo(g.ch, g.x, g.y + hop, g.s * Math.max(0, sc), g.rot + Math.sin(tSec * 2 + g.ph) * .06);
    });
  }

  /* --- fish tank --- */
  // Hand-drawn fish (no emoji): clownfish, angelfish, round puffy, long minnow, plus a little octopus.
  const FISH = [{ t: 'clown', h: 24 }, { t: 'angel', h: 50 }, { t: 'puff', h: 195 }, { t: 'long', h: 285 }, { t: 'clown', h: 24 }, { t: 'puff', h: 330 }, { t: 'long', h: 160 }, { t: 'angel', h: 210 }, { t: 'octo', h: 300 }];
  let fish = [];
  function fishInit() { fish = FISH.map(d => ({ t: d.t, hue: d.h, x: Math.random() * W, y: rnd(.12, .7) * H, vx: rnd(.6, 1.2) * (Math.random() < .5 ? -1 : 1), vy: 0, ph: Math.random() * TAU, scare: 0, s: M() * (d.t === 'long' ? rnd(.15, .18) : rnd(.12, .16)), face: 1 })); }
  function fishScatter(x, y) { fish.forEach(f => { const dx = f.x - x, dy = f.y - y, d = Math.hypot(dx, dy) || 1; if (d < M() * .8) { f.vx += dx / d * 8; f.vy += dy / d * 8; f.scare = 1.3; } }); blip(6); }
  function updFish(dt) {
    const list = [...ptrs.values()];
    fish.forEach((f, i) => {
      f.scare = Math.max(0, f.scare - dt / 60);
      if (list.length && f.scare <= 0) {
        let best = list[0], bd = 1e9; list.forEach(p => { const d = Math.hypot(p.x - f.x, p.y - f.y); if (d < bd) { bd = d; best = p; } });
        const tx = best.x + Math.cos(tSec + f.ph) * f.s * 1.3, ty = best.y + Math.sin(tSec * 1.3 + f.ph) * f.s;
        f.vx += Math.max(-.12, Math.min(.12, (tx - f.x) * .002)) * dt; f.vy += Math.max(-.12, Math.min(.12, (ty - f.y) * .002)) * dt;
      } else { f.vy += Math.sin(tSec * 1.2 + f.ph) * .01 * dt; if (Math.abs(f.vx) < .5) f.vx += (f.vx >= 0 ? .03 : -.03) * dt; }
      const sp = Math.hypot(f.vx, f.vy), mx = f.scare > 0 ? 8 : 3; if (sp > mx) { f.vx *= mx / sp; f.vy *= mx / sp; }
      f.vx *= Math.pow(.985, dt); f.vy *= Math.pow(.96, dt); f.x += f.vx * dt; f.y += f.vy * dt;
      if (f.x < f.s * .6) { f.x = f.s * .6; f.vx = Math.abs(f.vx); } if (f.x > W - f.s * .6) { f.x = W - f.s * .6; f.vx = -Math.abs(f.vx); }
      if (f.y < f.s) { f.y = f.s; f.vy = Math.abs(f.vy); } if (f.y > H * .88) { f.y = H * .88; f.vy = -Math.abs(f.vy); }
      if (Math.abs(f.vx) > .25) f.face = f.vx > 0 ? 1 : -1;
      if (Math.random() < .004 * dt && parts.length < 300) parts.push({ x: f.x + f.face * f.s * .5, y: f.y - f.s * .1, vx: 0, vy: -.8, r: 4 + Math.random() * 3, hue: 195, life: 1, decay: .008 });
    });
  }
  function drawCastle() {
    const L = night() ? 30 : 52, base = H * .935, cw = Math.min(W * .5, M() * .55), x0 = W - cw - W * .04;
    const stone = `hsl(18,30%,${L}%)`, dark = `hsl(18,30%,${L - 12}%)`, roof = `hsl(330,45%,${L - 4}%)`;
    const tw = cw * .26, th = H * .25, mh = H * .15;
    const crown = (x, y, w) => { const n = 4, cwid = w / (n * 2 - 1); for (let i = 0; i < n; i++) cx.fillRect(x + i * cwid * 2, y - cwid * .8, cwid, cwid * .8 + 1); };
    cx.fillStyle = stone;
    cx.fillRect(x0 + tw * .6, base - mh, cw - tw * 1.2, mh); crown(x0 + tw * .6, base - mh, cw - tw * 1.2);
    [x0, x0 + cw - tw].forEach((tx, i) => {
      cx.fillStyle = stone; cx.fillRect(tx, base - th, tw, th);
      cx.fillStyle = roof; cx.beginPath(); cx.moveTo(tx - tw * .12, base - th); cx.lineTo(tx + tw / 2, base - th - tw * 1.1); cx.lineTo(tx + tw * 1.12, base - th); cx.closePath(); cx.fill();
      // little flag waving in the current
      const fx = tx + tw / 2, fy = base - th - tw * 1.1; cx.strokeStyle = dark; cx.lineWidth = 2; cx.beginPath(); cx.moveTo(fx, fy); cx.lineTo(fx, fy - tw * .5); cx.stroke();
      cx.fillStyle = `hsl(${i ? 50 : 200},85%,${L + 15}%)`; cx.beginPath(); cx.moveTo(fx, fy - tw * .5); cx.quadraticCurveTo(fx + tw * .25, fy - tw * .45 + Math.sin(tSec * 3 + i) * 4, fx + tw * .45, fy - tw * .38); cx.lineTo(fx, fy - tw * .28); cx.closePath(); cx.fill();
      // glowing window
      cx.fillStyle = `hsla(48,95%,${night() ? 45 : 65}%,${.75 + .25 * Math.sin(tSec * 2 + i * 2)})`;
      cx.beginPath(); cx.arc(tx + tw / 2, base - th * .62, tw * .16, Math.PI, 0); cx.lineTo(tx + tw * .66, base - th * .48); cx.lineTo(tx + tw * .34, base - th * .48); cx.closePath(); cx.fill();
    });
    // stone lines
    cx.strokeStyle = dark; cx.lineWidth = 1.5; cx.globalAlpha = .5;
    for (let y = base - 12; y > base - mh; y -= 14) { cx.beginPath(); cx.moveTo(x0 + tw, y); cx.lineTo(x0 + cw - tw, y); cx.stroke(); }
    cx.globalAlpha = 1;
    // arched door
    const dw = cw * .2, dh = mh * .62, dx = x0 + cw / 2 - dw / 2;
    cx.fillStyle = `hsl(220,40%,${night() ? 8 : 14}%)`; cx.beginPath(); cx.moveTo(dx, base); cx.lineTo(dx, base - dh + dw / 2); cx.arc(dx + dw / 2, base - dh + dw / 2, dw / 2, Math.PI, 0); cx.lineTo(dx + dw, base); cx.closePath(); cx.fill();
    if (Math.random() < .02 && parts.length < 300) parts.push({ x: dx + dw / 2 + rnd(-5, 5), y: base - dh, vx: 0, vy: -.7, r: 3 + Math.random() * 4, hue: 195, life: 1, decay: .006 });
  }
  function drawFishOne(f) {
    const s = f.s, L = night() ? 46 : 60, wag = Math.sin(tSec * (f.scare > 0 ? 18 : 8) + f.ph) * .25;
    cx.save(); cx.translate(f.x, f.y); cx.scale(f.face, 1); cx.rotate(Math.max(-.3, Math.min(.3, f.vy * .08)) * f.face);
    if (night()) cx.globalAlpha = .85;
    const eye = (ex, ey, r) => { cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(ex, ey, r, 0, TAU); cx.fill(); cx.fillStyle = '#1b1530'; cx.beginPath(); cx.arc(ex + r * .2, ey, r * .55, 0, TAU); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(ex + r * .05, ey - r * .25, r * .2, 0, TAU); cx.fill(); };
    const smile = (mx, my, r) => { cx.strokeStyle = '#1b1530'; cx.lineWidth = Math.max(1.5, s * .025); cx.lineCap = 'round'; cx.beginPath(); cx.arc(mx, my, r, Math.PI * .15, Math.PI * .7); cx.stroke(); };
    const tail = (x, w, h, col) => { cx.fillStyle = col; cx.beginPath(); cx.moveTo(x + w * .2, 0); cx.quadraticCurveTo(x - w * .5, -h * .2 + wag * h, x - w, -h + wag * h); cx.quadraticCurveTo(x - w * .6, wag * h, x - w, h + wag * h); cx.quadraticCurveTo(x - w * .5, h * .2 + wag * h, x + w * .2, 0); cx.fill(); };
    const body = (rx, ry) => { cx.beginPath(); cx.ellipse(0, 0, rx, ry, 0, 0, TAU); };
    if (f.t === 'clown') {
      const rx = s * .5, ry = s * .3, c = `hsl(${f.hue},95%,${L}%)`;
      tail(-rx * .9, s * .32, s * .24, c);
      cx.fillStyle = c; cx.beginPath(); cx.moveTo(-rx * .4, -ry * .8); cx.quadraticCurveTo(0, -ry * 1.6, rx * .4, -ry * .85); cx.fill();
      body(rx, ry); cx.fill(); cx.save(); body(rx, ry); cx.clip(); cx.fillStyle = '#fff'; [-rx * .45, rx * .25].forEach(bx => cx.fillRect(bx - s * .06, -ry, s * .12, ry * 2)); cx.restore();
      cx.strokeStyle = '#1b1530'; cx.lineWidth = Math.max(1.5, s * .025); body(rx, ry); cx.stroke();
      eye(rx * .55, -ry * .2, s * .075); smile(rx * .72, ry * .15, s * .06);
    } else if (f.t === 'angel') {
      const rx = s * .38, ry = s * .38, c = `hsl(${f.hue},90%,${L + 5}%)`;
      tail(-rx * .9, s * .25, s * .2, c);
      cx.fillStyle = c; cx.beginPath(); cx.moveTo(-rx * .5, -ry * .6); cx.quadraticCurveTo(-rx * .3, -ry * 2.1, rx * .3, -ry * .8); cx.moveTo(-rx * .5, ry * .6); cx.quadraticCurveTo(-rx * .3, ry * 2.1, rx * .3, ry * .8); cx.lineTo(-rx * .5, ry * .6); cx.fill();
      cx.beginPath(); cx.moveTo(rx, 0); cx.quadraticCurveTo(0, -ry * 1.3, -rx, 0); cx.quadraticCurveTo(0, ry * 1.3, rx, 0); cx.fill();
      cx.save(); cx.clip(); cx.fillStyle = 'rgba(30,20,50,.55)'; [-rx * .5, 0].forEach(bx => cx.fillRect(bx, -ry * 1.2, s * .07, ry * 2.4)); cx.restore();
      eye(rx * .45, -ry * .15, s * .07); smile(rx * .62, ry * .18, s * .05);
    } else if (f.t === 'puff') {
      const r = s * .4, c = `hsl(${f.hue},85%,${L + 5}%)`, puff = 1 + (f.scare > 0 ? .25 : 0) + Math.sin(tSec * 2 + f.ph) * .03;
      cx.scale(puff, puff); tail(-r * .9, s * .22, s * .18, c);
      cx.fillStyle = c; cx.beginPath(); cx.arc(0, 0, r, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(${f.hue},85%,${L + 22}%)`; cx.beginPath(); cx.ellipse(r * .1, r * .35, r * .6, r * .4, 0, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(${f.hue + 30},70%,${L - 12}%)`; for (let i = 0; i < 6; i++) { cx.beginPath(); cx.arc(-r * .5 + (i % 3) * r * .35, -r * .45 + Math.floor(i / 3) * r * .3, r * .07, 0, TAU); cx.fill(); }
      eye(r * .45, -r * .2, s * .09); cx.fillStyle = '#e8577a'; cx.beginPath(); cx.arc(r * .85, r * .15, s * .04, 0, TAU); cx.fill();
    } else if (f.t === 'long') {
      const rx = s * .55, ry = s * .18, c = `hsl(${f.hue},80%,${L}%)`;
      tail(-rx * .95, s * .25, s * .17, c);
      cx.fillStyle = c; body(rx, ry); cx.fill();
      cx.fillStyle = `hsl(${f.hue + 40},90%,${L + 18}%)`; cx.beginPath(); cx.ellipse(-rx * .05, 0, rx * .85, ry * .22, 0, 0, TAU); cx.fill();
      cx.fillStyle = c; cx.beginPath(); cx.moveTo(-rx * .2, -ry * .8); cx.lineTo(rx * .05, -ry * 1.7); cx.lineTo(rx * .25, -ry * .85); cx.fill();
      eye(rx * .65, -ry * .25, s * .06); smile(rx * .8, ry * .2, s * .045);
    } else { // octopus: wiggly legs, faces forward
      cx.scale(f.face, 1);
      const r = s * .36, c = `hsl(${f.hue},70%,${L + 2}%)`; cx.strokeStyle = c; cx.lineCap = 'round'; cx.lineWidth = s * .09;
      for (let i = 0; i < 6; i++) { const lx = -r * .75 + i * r * .3; cx.beginPath(); cx.moveTo(lx, r * .4); for (let k = 1; k <= 5; k++) cx.lineTo(lx + Math.sin(tSec * 4 + i + k * .8) * s * .05 * k / 2, r * .4 + k * s * .1); cx.stroke(); }
      cx.fillStyle = c; cx.beginPath(); cx.ellipse(0, -r * .1, r, r * .95, 0, 0, TAU); cx.fill();
      [-1, 1].forEach(d => eye(d * r * .35, -r * .05, s * .085));
      cx.fillStyle = 'hsla(345,95%,75%,.7)'; [-1, 1].forEach(d => { cx.beginPath(); cx.ellipse(d * r * .62, r * .25, s * .06, s * .035, 0, 0, TAU); cx.fill(); });
      smile(0, r * .2, s * .07);
    }
    cx.restore();
  }
  function drawFish() {
    cx.fillStyle = `hsl(40,40%,${night() ? 16 : 32}%)`; cx.beginPath(); cx.moveTo(0, H);
    for (let x = 0; x <= W + 20; x += 20) cx.lineTo(x, H * .93 + Math.sin(x * .02) * 6); cx.lineTo(W, H); cx.closePath(); cx.fill();
    drawCastle();
    cx.strokeStyle = `hsl(140,50%,${night() ? 22 : 38}%)`; cx.lineCap = 'round'; cx.lineWidth = 7;
    for (let i = 0; i < 5; i++) { const x0 = W * [.06, .2, .34, .45, .95][i], h = H * (.16 + (i % 3) * .06); cx.beginPath(); cx.moveTo(x0, H * .95); for (let k = 1; k <= 8; k++) cx.lineTo(x0 + Math.sin(tSec * 1.4 + k * .6 + i) * k * 2.2, H * .95 - h * k / 8); cx.stroke(); }
    fish.forEach(drawFishOne);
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
    if (fxOn() && Math.random() < .04 * dt) parts.push({ x: Math.random() * W, y: Math.random() * H, vx: 0, vy: -.2, r: 6 + Math.random() * 6, hue: bgHue + 120 + Math.random() * 60, life: 1, decay: .008 });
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
  /* ---- scene menu: hold the bottom button 0.8s (ring fills) to unlock it ---- */
  let scnT = null, menuT = null;
  const RING = 2 * Math.PI * 19;
  function scnHold() {
    if (!root.querySelector('.pm-menu').hidden) return;
    const t0 = performance.now(), prog = root.querySelector('.pm-prog2'); root.classList.add('scn-holding');
    const step = () => { const f = Math.min(1, (performance.now() - t0) / 800); prog.style.strokeDashoffset = RING * (1 - f); if (f >= 1) { scnRelease(); return menuOpen(); } scnT = requestAnimationFrame(step); };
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
      const f = Math.min(1, (performance.now() - exitStart) / 2000);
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
    try { if (window.afterPlay) window.afterPlay(); } catch (_) {}
  }
  window.SproutPlay = { open: openPlay, close, scene: k => { const i = SCENES.findIndex(s => s.k === k); if (i >= 0) setScene(i); } };
})();
