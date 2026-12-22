/* Sprout Play mode: a full-screen color toy for little fingers.
   Fourteen scenes (sparkles, ball, sun, toucan, bubbles, jellyfish, peekaboo, pond, fingerpaint,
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
    if (k === 'garden') { cx.fillStyle = `hsla(100,42%,${night() ? 13 : 36}%,${a})`; cx.fillRect(0, 0, W, H); return; }
    if (k === 'toucan') { cx.fillStyle = `hsla(168,50%,${night() ? 12 : 27}%,${a})`; cx.fillRect(0, 0, W, H); return; }
    const l = (night() ? 6 : 11) + (k === 'pond' || k === 'fish' ? (night() ? 3 : 9) : 0);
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
    const st = fxStyle();
    if (st === 'glow' || st === 'sun') for (let i = 1; i <= steps; i++) {
      const x = p.x + dx * i / steps, y = p.y + dy * i / steps;
      parts.push({ x, y, vx: (Math.random() - .5) * .6, vy: (Math.random() - .5) * .6, r: (scene() === 'sparkle' ? 10 : 6) + Math.random() * 8, hue: st === 'sun' ? 35 + Math.random() * 20 : p.hue + Math.random() * 30 - 15, life: 1, decay: .012 + Math.random() * .01 });
    }
    else if (st === 'water') { p.rip = (p.rip || 0) + d; if (p.rip > 45) { p.rip = 0; rings.push({ x: ex, y: ey, r: 5, hue: 195, a: .45 }); } }
    else if (st !== 'none' && st !== 'spark' && Math.random() < Math.min(.5, d * .015) * crowd()) burst(ex, ey, p.hue, 1);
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

  // Each scene has its own touch effect: sparkles, water drops, bubbles, petals, confetti, hearts or warm sunbeams.
  function burst(x, y, hue, n) {
    const st = fxStyle(); if (st === 'none') return;
    n = Math.min(n, room());
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 3, r = (lo, hi) => lo + Math.random() * (hi - lo);
      if (st === 'water') { const b = -Math.PI / 2 + r(-1.1, 1.1), v = r(2, 5.5); parts.push({ k: 'drop', x, y, vx: Math.cos(b) * v, vy: Math.sin(b) * v, g: .22, r: r(2.5, 5.5), hue: r(188, 205), life: 1, decay: r(.018, .03) }); }
      else if (st === 'bubble') { if (i % 2) continue; parts.push({ k: 'bub', x: x + r(-8, 8), y: y + r(-8, 8), vx: r(-.8, .8), vy: r(-2.2, -.5), g: -.02, r: r(3, 9), hue: r(185, 210), life: 1, decay: r(.008, .014) }); }
      else if (st === 'petal') parts.push({ k: 'petal', x, y, vx: Math.cos(a) * s * .8, vy: Math.sin(a) * s * .8 - 1, g: .05, rot: Math.random() * 6.28, vr: r(-.1, .1), r: r(4, 8), hue: [345, 330, 45, 300, 20, 95][Math.floor(Math.random() * 6)], life: 1, decay: r(.008, .013) });
      else if (st === 'feather') { if (i % 2) continue; feathers(x, y, 1); }
      else if (st === 'conf') parts.push({ k: 'conf', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 2, g: .15, rot: Math.random() * 6.28, vr: r(-.25, .25), r: r(3, 6), hue: hue + r(-60, 60), life: 1, decay: r(.012, .02) });
      else if (st === 'spark') { for (let j = 0; j < 2 && parts.length < CAP; j++) { const b = Math.random() * 6.283, v = r(2.5, 6); parts.push({ k: 'spark', x, y, vx: Math.cos(b) * v, vy: Math.sin(b) * v, g: .06, r: r(1.5, 2.6), hue: [48, 55, 40, 60, 30][Math.floor(Math.random() * 5)], life: 1, decay: r(.018, .028) }); } }
      else if (st === 'heart') parts.push({ k: 'heart', x, y, vx: Math.cos(a) * s * .6, vy: Math.sin(a) * s * .6 - 1, g: -.01, rot: r(-1, 1), r: r(5, 9), hue: [340, 350, 0, 320][Math.floor(Math.random() * 4)], life: 1, decay: r(.012, .018) });
      else parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, r: 4 + Math.random() * 6, hue: st === 'sun' ? r(32, 55) : hue + Math.random() * 40 - 20, life: 1, decay: .015 + Math.random() * .015 });
    }
  }
  function drawPart(q, L) {
    const a = Math.min(1, q.life * 1.5) * (night() ? .7 : 1);
    if (q.k === 'drop') { cx.fillStyle = `hsla(${q.hue},85%,${L + 15}%,${a})`; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.fill(); cx.fillStyle = `rgba(255,255,255,${a * .6})`; cx.beginPath(); cx.arc(q.x - q.r * .3, q.y - q.r * .3, q.r * .35, 0, 6.283); cx.fill(); }
    else if (q.k === 'bub') { cx.strokeStyle = `hsla(${q.hue},80%,${L + 20}%,${a})`; cx.lineWidth = 1.8; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.stroke(); cx.fillStyle = `rgba(255,255,255,${a * .7})`; cx.beginPath(); cx.arc(q.x - q.r * .35, q.y - q.r * .35, q.r * .22, 0, 6.283); cx.fill(); }
    else if (q.k === 'petal') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot); cx.fillStyle = `hsla(${q.hue},80%,${L + 8}%,${a})`; cx.beginPath(); cx.ellipse(0, 0, q.r, q.r * .5, 0, 0, 6.283); cx.fill(); cx.restore(); }
    else if (q.k === 'conf') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot); cx.scale(1, Math.cos(q.rot * 2)); cx.fillStyle = `hsla(${q.hue},85%,${L + 5}%,${a})`; cx.fillRect(-q.r, -q.r * .5, q.r * 2, q.r); cx.restore(); }
    else if (q.k === 'heart') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot * .3); cx.fillStyle = `hsla(${q.hue},85%,${L + 8}%,${a})`; path('heart', q.r); cx.fill(); cx.restore(); }
    else if (q.k === 'spark') { cx.globalCompositeOperation = 'lighter'; cx.strokeStyle = `hsla(${q.hue},100%,${70 + q.life * 15}%,${a})`; cx.lineWidth = q.r; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(q.x, q.y); cx.lineTo(q.x - q.vx * 3, q.y - q.vy * 3); cx.stroke(); cx.globalCompositeOperation = 'source-over'; }
    else if (q.k === 'feather') { cx.save(); cx.translate(q.x, q.y); cx.rotate(Math.sin(q.rot * 3) * .9); cx.fillStyle = `hsla(${q.hue},85%,${L}%,${a})`; cx.beginPath(); cx.ellipse(0, 0, q.r, q.r * .34, 0, 0, 6.283); cx.fill(); cx.strokeStyle = `rgba(255,255,255,${a * .6})`; cx.lineWidth = 1.3; cx.beginPath(); cx.moveTo(-q.r * 1.3, 0); cx.lineTo(q.r * .7, 0); cx.stroke(); cx.restore(); }
    else if (q.k === 'zzz') { cx.fillStyle = `rgba(255,255,255,${a * .8})`; cx.font = `900 ${Math.max(10, q.r * (1.6 - q.life * .6))}px system-ui`; cx.textAlign = 'center'; cx.fillText('z', q.x, q.y); }
    else if (q.k === 'dirt') { cx.fillStyle = `hsla(28,45%,${night() ? 20 : 30}%,${a})`; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.fill(); }
  }
  function shape(x, y, hue) {
    const kinds = scene() === 'face' || scene() === 'toucan' ? ['heart'] : ['star', 'heart', 'circle', 'flower'];
    shapes.push({ x, y, hue, kind: kinds[Math.floor(Math.random() * kinds.length)], s: 0, max: scene() === 'face' || scene() === 'toucan' ? 26 + Math.random() * 14 : 46 + Math.random() * 30, rot: Math.random() * 6.28, vr: (Math.random() - .5) * .04, life: 1 });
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
    { k: 'ball', ic: '🔴', name: 'Bouncy ball', bg: 228, fx: 'conf' },
    { k: 'face', ic: '🌞', name: 'Sunny', bg: 255, fx: 'sun' },
    { k: 'toucan', ic: '🦜', name: 'Toucan', bg: 165, fx: 'feather' },
    { k: 'bubbles', ic: '🫧', name: 'Bubbles', bg: 200, fx: 'bubble' },
    { k: 'jelly', ic: '🪼', name: 'Jellyfish', bg: 212, fx: 'bubble' },
    { k: 'peek', ic: '🙈', name: 'Peekaboo', bg: 280, fx: 'heart' },
    { k: 'pond', ic: '🦆', name: 'Animal pond', bg: 188, fx: 'water' },
    { k: 'paint', ic: '🖍️', name: 'Fingerpaint', bg: 235, fx: 'none' },
    { k: 'flies', ic: '🌙', name: 'Fireflies', bg: 240, fx: 'spark' },
    { k: 'blocks', ic: '🧱', name: 'Stack & topple', bg: 215, fx: 'conf' },
    { k: 'bw', ic: '🔲', name: 'Black & white', bg: 0, fx: 'none' },
    { k: 'garden', ic: '🌷', name: 'Garden', bg: 110, fx: 'petal' },
    { k: 'fish', ic: '🐠', name: 'Fish tank', bg: 205, fx: 'bubble' }
  ];
  const fxStyle = () => SCENES[scIx].fx || 'glow', fxOn = () => fxStyle() !== 'none';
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
    peekInit(); pondInit(); paint = []; fliesInit(); blocksInit(); bwInit(); gardenInit(); fishInit(); toucanInit();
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
    if (k === 'toucan') toucanTap(p.x, p.y);
    if (k === 'pond') pondTap(p.x, p.y, false);
    if (k === 'paint') paintAdd(p.x, p.y, p.x + .1, p.y, p.hue);
    if (k === 'blocks') blockDrop(p.x, p.y);
    if (k === 'bw') bwTap(p.x, p.y, false);
    if (k === 'garden') { p.gd = 0; if (moleHit(p.x, p.y)) { moleTap(); p.gd = -1e9; } else gardenPop(p.x, p.y); }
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
    if (k === 'blocks') blockSwipe(p);
    if (k === 'toucan') toucanMove(p);
    if (k === 'garden' && moleHit(p.x, p.y)) moleTap();
    if (k === 'garden' && (p.gd = (p.gd || 0) + Math.hypot(p.vx, p.vy)) > 140) { p.gd = 0; gardenPop(p.x, p.y); }
  }
  function sceneBloom(x, y) {
    const k = scene();
    if (k === 'ball') { const dx = ball.x - x, dy = ball.y - y, d = Math.hypot(dx, dy) || 1, f = d < ball.r * 3 ? 12 : 6; ball.vx += dx / d * f; ball.vy += dy / d * f; ball.sq = 1; ball.sqA = Math.atan2(dy, dx); ball.hue += 90; }
    if (k === 'face') { face.giggle = 1.4; face.wob = 1.5; for (let i = 0; i < 1; i++) shape(face.x + (Math.random() - .5) * face.R * 2.4, face.y + (Math.random() - .5) * face.R * 2.4, 330 + Math.random() * 40); }
    if (k === 'bubbles') { popAt(x, y, 170); for (let i = 0; i < 2; i++) bubbles.push(newBubble(false, x + (Math.random() - .5) * 80, y)); }
    if (k === 'jelly') { tickleJelly(); jelly.spin = 1; jelly.hue += 60; }
    if (k === 'peek') { peek.wig = 1; }
    if (k === 'toucan') toucanBloom();
    if (k === 'pond') pondTap(x, y, true);
    if (k === 'paint') paintSplat(x, y);
    if (k === 'flies') fliesScatter(x, y);
    if (k === 'blocks') knockAll();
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
    else if (k === 'toucan') { updToucan(dt); drawToucan(); }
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
  const PEEK = ['puppy', 'kitty', 'bear', 'bunny', 'panda', 'piggy', 'chick', 'frog', 'lion', 'monkey'];
  // Hand-drawn peekaboo friends: big sparkly eyes, rosy cheeks, a little smile.
  function drawPeekAnimal(kind, R, open, blink) {
    const L = night() ? 50 : 64, ink = '#2a1b2e';
    const C = { puppy: ['hsl(32,55%,' + (L + 8) + '%)', 'hsl(25,45%,' + (L - 18) + '%)'], kitty: ['hsl(28,85%,' + (L + 4) + '%)', 'hsl(24,80%,' + (L - 10) + '%)'], bear: ['hsl(25,40%,' + (L - 14) + '%)', 'hsl(30,45%,' + (L + 8) + '%)'], bunny: [night() ? '#d9d6e2' : '#fdfbff', '#f6a5bd'], panda: [night() ? '#dedde6' : '#fdfdfd', '#2b2735'], piggy: ['hsl(350,80%,' + (L + 14) + '%)', 'hsl(350,70%,' + (L + 2) + '%)'], chick: ['hsl(50,95%,' + (L + 4) + '%)', 'hsl(28,95%,' + L + '%)'], frog: ['hsl(105,55%,' + (L - 4) + '%)', 'hsl(80,65%,' + (L + 16) + '%)'], lion: ['hsl(42,85%,' + (L + 4) + '%)', 'hsl(24,85%,' + (L - 6) + '%)'], monkey: ['hsl(25,40%,' + (L - 16) + '%)', 'hsl(30,55%,' + (L + 12) + '%)'] }[kind];
    const [base, acc] = C, circ = (x, y, r, col) => { cx.fillStyle = col; cx.beginPath(); cx.arc(x, y, r, 0, TAU); cx.fill(); }, ell = (x, y, rx, ry, rot, col) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(x, y, rx, ry, rot, 0, TAU); cx.fill(); };
    // ears and things behind the head
    if (kind === 'puppy') [-1, 1].forEach(d => ell(d * R * .86, R * .05, R * .26, R * .5, d * .35, acc));
    if (kind === 'kitty') [-1, 1].forEach(d => { cx.fillStyle = base; cx.beginPath(); cx.moveTo(d * R * .85, -R * .3); cx.lineTo(d * R * .72, -R * 1.12); cx.lineTo(d * R * .2, -R * .82); cx.fill(); cx.fillStyle = '#f7a9bf'; cx.beginPath(); cx.moveTo(d * R * .72, -R * .45); cx.lineTo(d * R * .67, -R * .95); cx.lineTo(d * R * .35, -R * .78); cx.fill(); });
    if (kind === 'bear' || kind === 'panda') [-1, 1].forEach(d => { circ(d * R * .72, -R * .72, R * .3, kind === 'panda' ? acc : base); if (kind === 'bear') circ(d * R * .72, -R * .72, R * .16, acc); });
    if (kind === 'bunny') [-1, 1].forEach(d => { ell(d * R * .38, -R * 1.25, R * .22, R * .62, d * .12, base); ell(d * R * .38, -R * 1.2, R * .11, R * .46, d * .12, acc); });
    if (kind === 'piggy') [-1, 1].forEach(d => { cx.fillStyle = acc; cx.beginPath(); cx.moveTo(d * R * .8, -R * .35); cx.lineTo(d * R * .85, -R * 1.02); cx.lineTo(d * R * .3, -R * .86); cx.fill(); });
    if (kind === 'chick') [-1, 0, 1].forEach(d => ell(d * R * .14, -R * 1.02, R * .07, R * .2, d * .5, base));
    if (kind === 'lion') { for (let i = 0; i < 14; i++) { const a = i * TAU / 14; circ(Math.cos(a) * R * 1.02, Math.sin(a) * R * 1.02, R * .32, acc); } }
    if (kind === 'monkey') [-1, 1].forEach(d => { circ(d * R * 1.02, 0, R * .28, base); circ(d * R * 1.02, 0, R * .16, acc); });
    if (kind === 'frog') [-1, 1].forEach(d => { circ(d * R * .45, -R * .72, R * .34, base); });
    // head
    const g = cx.createRadialGradient(-R * .3, -R * .35, R * .1, 0, 0, R);
    g.addColorStop(0, 'rgba(255,255,255,.25)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    if (kind === 'frog') ell(0, 0, R * 1.05, R * .85, 0, base); else circ(0, 0, R, base);
    cx.fillStyle = g; cx.beginPath(); cx.arc(0, 0, R, 0, TAU); cx.fill();
    if (kind === 'monkey') { ell(-R * .3, -R * .1, R * .4, R * .42, 0, acc); ell(R * .3, -R * .1, R * .4, R * .42, 0, acc); ell(0, R * .35, R * .62, R * .45, 0, acc); }
    if (kind === 'puppy') ell(R * .36, -R * .12, R * .25, R * .22, .3, acc);
    if (kind === 'panda') [-1, 1].forEach(d => ell(d * R * .36, -R * .02, R * .23, R * .3, d * -.5, acc));
    if (kind === 'bear' || kind === 'puppy' || kind === 'lion') ell(0, R * .38, R * .4, R * .3, 0, kind === 'bear' ? acc : 'rgba(255,255,255,.55)');
    if (kind === 'frog') ell(0, R * .32, R * .55, R * .3, 0, acc);
    // eyes: big, dark, two sparkles; closed happy arcs when blinking
    const ey = kind === 'frog' ? -R * .72 : -R * .05, ex = kind === 'frog' ? R * .45 : R * .36, er = R * (kind === 'chick' ? .15 : .17);
    [-1, 1].forEach(d => {
      if (kind === 'frog') circ(d * ex, ey, R * .22, '#fff');
      if (blink > .5) { cx.strokeStyle = kind === 'panda' ? '#fff' : ink; cx.lineWidth = R * .06; cx.lineCap = 'round'; cx.beginPath(); cx.arc(d * ex, ey + er * .2, er * .75, Math.PI * 1.15, Math.PI * 1.85); cx.stroke(); }
      else { circ(d * ex, ey, er, ink); circ(d * ex - er * .3, ey - er * .35, er * .38, '#fff'); circ(d * ex + er * .35, ey + er * .35, er * .16, '#fff'); }
    });
    // cheeks
    ell(-R * .58, R * .25, R * .15, R * .09, 0, 'hsla(345,95%,70%,.55)'); ell(R * .58, R * .25, R * .15, R * .09, 0, 'hsla(345,95%,70%,.55)');
    // nose / beak / snout
    const my = R * .42;
    if (kind === 'piggy') { ell(0, R * .26, R * .24, R * .17, 0, acc); circ(-R * .08, R * .26, R * .045, 'hsl(350,50%,40%)'); circ(R * .08, R * .26, R * .045, 'hsl(350,50%,40%)'); }
    else if (kind === 'chick') { cx.fillStyle = acc; cx.beginPath(); cx.moveTo(-R * .13, R * .18); cx.lineTo(R * .13, R * .18); cx.lineTo(0, R * .18 + R * .16 + open * R * .1); cx.fill(); [-1, 1].forEach(d => ell(d * R * .98, R * .3, R * .14, R * .26, d * -.4, base)); }
    else if (kind === 'kitty' || kind === 'bunny') { cx.fillStyle = '#f37a9a'; cx.beginPath(); cx.moveTo(-R * .07, R * .2); cx.lineTo(R * .07, R * .2); cx.lineTo(0, R * .29); cx.fill(); cx.strokeStyle = night() ? 'rgba(255,255,255,.4)' : 'rgba(80,60,70,.45)'; cx.lineWidth = R * .02; [-1, 1].forEach(d => [-.06, .06].forEach(o => { cx.beginPath(); cx.moveTo(d * R * .22, R * (.3 + o)); cx.lineTo(d * R * .62, R * (.26 + o * 2)); cx.stroke(); })); }
    else if (kind !== 'frog') ell(0, R * .24, R * .11, R * .075, 0, ink);
    // mouth: little smile, opens wide on "peekaboo!"
    if (kind !== 'chick') {
      if (open > .1) { cx.fillStyle = '#7a2a3e'; cx.beginPath(); cx.ellipse(0, my, R * .14, R * (.05 + .1 * open), 0, 0, Math.PI); cx.closePath(); cx.fill(); cx.beginPath(); cx.moveTo(-R * .14, my); cx.lineTo(R * .14, my); cx.lineTo(R * .14, my - 1); cx.lineTo(-R * .14, my - 1); cx.fill(); circ(0, my + R * (.05 + .06 * open), R * .06, '#ff8fa8'); }
      else { cx.strokeStyle = ink; cx.lineWidth = R * .045; cx.lineCap = 'round'; cx.beginPath(); cx.arc(-R * .08, my - R * .06, R * .08, Math.PI * .1, Math.PI * .9); cx.arc(R * .08, my - R * .06, R * .08, Math.PI * .1, Math.PI * .9); cx.stroke(); }
      if (kind === 'bunny') { cx.fillStyle = '#fff'; cx.fillRect(-R * .06, my - R * .02, R * .12, R * .1); cx.strokeStyle = 'rgba(0,0,0,.2)'; cx.lineWidth = 1; cx.strokeRect(-R * .06, my - R * .02, R * .12, R * .1); }
    }
  }

  let peek;
  let peekBag = [], peekLast = -1;
  function nextPeek() {
    if (!peekBag.length) { peekBag = PEEK.map((_, i) => i).sort(() => Math.random() - .5); if (peekBag[0] === peekLast && peekBag.length > 1) peekBag.push(peekBag.shift()); }
    return peekBag.shift();
  }
  function peekInit() { peek = { ix: Math.max(0, peekLast), cov: 1, tgt: 1, out: 0, pop: 0, wig: 0, hue: pick(HUES), swap: false, blink: 0, nb: 2 }; }
  const hideBtn = () => ({ x: 46, y: H - 52, r: 30 });
  function peekTap(p) {
    const k = peek, hb = hideBtn();
    if (Math.hypot(p.x - hb.x, p.y - hb.y) < hb.r + 10) { if (k.tgt === 0 || k.cov < .9) { k.tgt = 1; k.out = 0; k.hidePress = 1; blip(2); } return; }
    if (k.tgt === 1 && k.cov > .35) { k.ix = nextPeek(); peekLast = k.ix; k.tgt = 0; k.out = 3.2; k.pop = 1; k.swap = true; say('peekaboo!'); if (!speaks()) chord(); burst(W / 2, H * .45, k.hue, 10); }
    else if (k.tgt === 0) { k.wig = 1; k.out = Math.max(k.out, 1.5); blip(yNote(p.y)); }
  }
  function updPeek(dt) {
    const k = peek; k.cov += (k.tgt - k.cov) * .1 * dt;
    if (k.tgt === 0 && (k.out -= dt / 60) <= 0) k.tgt = 1;
    if (k.tgt === 1 && k.cov > .9 && k.swap) { k.hue = pick(HUES); k.swap = false; }
    k.pop = Math.max(0, k.pop - .03 * dt); k.wig = Math.max(0, k.wig - .03 * dt);
    if ((k.nb -= dt / 60) <= 0) { k.blink = 1; k.nb = 1.8 + Math.random() * 2.5; } k.blink = Math.max(0, k.blink - .09 * dt);
  }
  function drawPeek() {
    { const hb = hideBtn(), k0 = peek, on = k0.tgt === 0 || k0.cov < .9; k0.hidePress = Math.max(0, (k0.hidePress || 0) - .05);
      cx.save(); cx.translate(hb.x, hb.y); const sc = 1 - k0.hidePress * .12; cx.scale(sc, sc); cx.globalAlpha = on ? .95 : .35;
      cx.fillStyle = `hsl(${k0.hue},70%,${night() ? 40 : 58}%)`; cx.beginPath(); cx.arc(0, 0, hb.r, 0, TAU); cx.fill();
      cx.strokeStyle = 'rgba(255,255,255,.7)'; cx.lineWidth = 2.5; cx.stroke();
      cx.fillStyle = '#fff'; rr(-hb.r * .5, -hb.r * .45, hb.r, hb.r * .75, hb.r * .18); cx.fill();
      cx.fillStyle = `hsl(${k0.hue},70%,${night() ? 40 : 58}%)`; for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) { cx.beginPath(); cx.arc(-hb.r * .3 + i * hb.r * .3, -hb.r * .25 + j * hb.r * .32, hb.r * .07, 0, TAU); cx.fill(); }
      cx.fillStyle = '#fff'; cx.font = `800 ${Math.round(hb.r * .42)}px system-ui`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('hide', 0, hb.r * .62); cx.restore(); }
    const k = peek, cxp = W / 2, cyp = H * .45, sz = M() * .42;
    const bounce = 1 + Math.sin((1 - k.pop) * Math.PI) * .22 * (k.pop > 0 ? 1 : 0);
    cx.save(); cx.translate(cxp, cyp); cx.rotate(Math.sin(tSec * 24) * .12 * k.wig + Math.sin(tSec * 1.6) * .04); cx.scale(bounce, bounce); if (night()) cx.globalAlpha = .88;
    drawPeekAnimal(PEEK[k.ix], sz * .5, Math.max(k.pop, k.wig * .6, k.cov < .5 && k.out > 2.2 ? 1 : 0), k.blink); cx.restore();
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
    const bw = M() * .74, bh = M() * .86, by = cyp - bh * .6 + (1 - k.cov) * H * .85, L = night() ? 45 : 62;
    cx.save(); cx.translate(cxp, by + bh / 2); cx.rotate(k.cov > .95 ? Math.sin(tSec * 2.2) * .05 : 0); cx.translate(-cxp, -(by + bh / 2));
    cx.fillStyle = `hsl(${k.hue},70%,${L}%)`; rr(cxp - bw / 2, by, bw, bh, bw * .14); cx.fill();
    cx.fillStyle = `hsla(${k.hue + 40},80%,${L + 20}%,.8)`;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { cx.beginPath(); cx.arc(cxp - bw * .36 + i * bw * .24 + (j % 2) * bw * .12, by + bh * .16 + j * bh * .23, bw * .045, 0, TAU); cx.fill(); }
    cx.fillStyle = `hsl(${k.hue},70%,${L - 12}%)`; for (let i = 0; i < 9; i++) { cx.beginPath(); cx.arc(cxp - bw / 2 + bw * (i + .5) / 9, by + bh, bw * .03, 0, TAU); cx.fill(); }
    cx.restore();
  }

  /* --- pond: our own duck, frog, turtle and swan; they swim to wherever you tap --- */
  const POND = ['duck', 'frog', 'turtle', 'swan'];
  let pond = [], pondT = null, pads = [];
  const pondSz = () => M() * .24;
  function pondInit() { pondT = null; pads = [];
    // Place lily pads so none overlap (with a little gap for their gentle drift).
    const base = M() * .24 * .42;
    for (let tries = 0; pads.length < 6 && tries < 400; tries++) {
      const pd = { x: rnd(.1, .9), y: rnd(.2, .93), s: rnd(.75, 1.2), rot: Math.random() * TAU, flower: Math.random() < .5, hue: pick([330, 345, 300, 50]), bob: 0, ph: Math.random() * TAU };
      const ok = pads.every(o => { const rs = base * (pd.s + o.s); return Math.hypot((pd.x - o.x) * W / (rs + 22), (pd.y - o.y) * H / (rs * .55 + 22)) >= 1; });
      if (ok) pads.push(pd);
    } pond = [...POND, 'duck'].map((t, i) => ({ t, i, x: W * (.15 + .17 * i), y: H * (.3 + .15 * (i % 4)), vx: 0, vy: 0, head: Math.random() * TAU, z: 0, vz: 0, spin: 0, ph: Math.random() * TAU, face: 1, happy: 0, goal: null, gt: 0, mode: 'swim', offT: 0 })); pond.nextLeave = rnd(2, 4); }
  function pondTap(x, y, big) {
    const sz = pondSz(); let hit = false;
    pond.forEach(c => { if (c.mode !== 'off' && Math.hypot(c.x - x, c.y - c.z - sz * .15 - y) < sz * (big ? 2.5 : .6)) { if (c.z < 5) c.vz = big ? 7 : 6; c.spin = 1; c.happy = 1; blip(c.i * 2 + 1); hit = true; } });
    pads.forEach(pd => { if (Math.hypot(pd.x * W - x, pd.y * H - y) < sz * .45 * pd.s) { pd.bob = 1; hit = hit || false; } });
    if (!hit) {
      rings.push({ x, y, r: 8, hue: 195, a: .6 }); rings.push({ x, y, r: 1, hue: 195, a: .45 });
      const here = pond.filter(c => c.mode !== 'off');
      here.forEach((c, j) => { const a = j * TAU / here.length + Math.random() * .5; c.goal = { x: x + Math.cos(a) * sz * .95, y: y + Math.sin(a) * sz * .6 }; c.gt = 0; c.mode = 'swim'; });
    }
  }
  function pondEnter(c) {
    const sz = pondSz(), side = Math.floor(Math.random() * 4);
    c.t = pick(POND); c.z = 0; c.vz = 0; c.happy = 0;
    if (side === 0) { c.x = -sz; c.y = rnd(.3, .85) * H; c.head = rnd(-.4, .4); }
    else if (side === 1) { c.x = W + sz; c.y = rnd(.3, .85) * H; c.head = Math.PI + rnd(-.4, .4); }
    else if (side === 2) { c.x = rnd(.2, .8) * W; c.y = H + sz; c.head = -Math.PI / 2 + rnd(-.4, .4); }
    else { c.x = rnd(.2, .8) * W; c.y = -sz * .2; c.head = Math.PI / 2 + rnd(-.4, .4); }
    c.vx = Math.cos(c.head) * 1.2; c.vy = Math.sin(c.head) * 1.2; c.mode = 'enter';
  }
  let pdt = 1;
  const padPos = pd => ({ x: pd.x * W + Math.sin(tSec * .3 + pd.ph) * 6, y: pd.y * H + Math.cos(tSec * .25 + pd.ph) * 4, r: pondSz() * .42 * pd.s });
  function avoidPads(c, dt) {
    const sz = pondSz();
    pads.forEach(pd => {
      const P = padPos(pd), ax = P.r + sz * .38, ay = P.r * .55 + sz * .16, dx = c.x - P.x, dy = c.y - P.y, e = Math.hypot(dx / ax, dy / ay) || .01;
      if (e < 1.6) { const nx = dx / ax / e, ny = dy / ay / e, f = (1.6 - e) * .12 * dt; c.vx += nx * f; c.vy += ny * f; } // steer away early
      if (e < 1) { c.x = P.x + dx / e; c.y = P.y + dy / e; const nx = dx / ax / e, ny = dy / ay / e, vn = c.vx * nx + c.vy * ny; if (vn < 0) { c.vx -= vn * nx; c.vy -= vn * ny; } if (!c.goal) c.head = Math.atan2(ny, nx) + rnd(-.8, .8); }
    });
  }
  function updPond(dt) {
    pdt = dt;
    const sz = pondSz(), inside = c => c.x > sz * .5 && c.x < W - sz * .5 && c.y > sz * 1.3 && c.y < H - sz * .3;
    // every so often one critter heads off screen (keeping at least two around)
    if ((pond.nextLeave -= dt / 60) <= 0) {
      pond.nextLeave = rnd(2.5, 5.5);
      const swimmers = pond.filter(c => c.mode === 'swim' && !c.goal);
      if (pond.filter(c => c.mode !== 'off').length > 3 && swimmers.length) { const c = pick(swimmers); c.mode = 'leave'; const ex = c.x < W / 2 ? -1 : 1; c.head = ex < 0 ? Math.PI + rnd(-.3, .3) : rnd(-.3, .3); }
    }
    pond.forEach(c => {
      if (c.mode === 'off') { if ((c.offT -= dt / 60) <= 0) pondEnter(c); return; }
      let dvx, dvy, sp;
      if (c.goal) {
        const dx = c.goal.x - c.x, dy = c.goal.y - c.y, d = Math.hypot(dx, dy);
        sp = Math.min(2.6, d * .03); dvx = dx / (d || 1) * sp; dvy = dy / (d || 1) * sp;
        c.gt += dt / 60; if ((d < 45 && c.gt > 1.6) || c.gt > 6) { c.goal = null; c.head = Math.random() * TAU; }
      } else {
        if (c.mode === 'swim' && Math.random() < .015 * dt) c.head += rnd(-.9, .9);
        sp = c.mode === 'swim' ? .9 : 1.4; dvx = Math.cos(c.head) * sp; dvy = Math.sin(c.head) * sp * .7;
      }
      c.vx += (dvx - c.vx) * .03 * dt; c.vy += (dvy - c.vy) * .03 * dt; if (c.z < 8) avoidPads(c, dt); c.x += c.vx * dt; c.y += c.vy * dt;
      if (c.mode === 'enter' && inside(c)) c.mode = 'swim';
      if (c.mode === 'swim') {
        if (c.x < sz * .5) { c.x = sz * .5; c.head = rnd(-.6, .6); } if (c.x > W - sz * .5) { c.x = W - sz * .5; c.head = Math.PI + rnd(-.6, .6); }
        if (c.y < sz * 1.3) { c.y = sz * 1.3; c.head = Math.PI / 2 + rnd(-.6, .6); } if (c.y > H - sz * .3) { c.y = H - sz * .3; c.head = -Math.PI / 2 + rnd(-.6, .6); }
      }
      if (c.mode === 'leave' && (c.x < -sz * 1.2 || c.x > W + sz * 1.2 || c.y < -sz || c.y > H + sz * 1.2)) { c.mode = 'off'; c.goal = null; c.offT = rnd(1, 3.5); return; }
      if (Math.abs(c.vx) > .15) c.face = c.vx > 0 ? 1 : -1;
      if (Math.hypot(c.vx, c.vy) > .8 && Math.random() < .08 * dt) rings.push({ x: c.x - c.face * sz * .35, y: c.y + sz * .05, r: 3, hue: 195, a: .3 });
      c.vz -= .3 * dt; c.z += c.vz * dt;
      if (c.z < 0) { if (c.vz < -3) { rings.push({ x: c.x, y: c.y + sz * .05, r: sz * .3, hue: 195, a: .6 }); burst(c.x, c.y, 195, 8); } c.z = 0; c.vz = 0; }
      c.spin = Math.max(0, c.spin - .025 * dt); c.happy = Math.max(0, c.happy - .012 * dt);
    });
  }
  function dotEye(x, y, r) { cx.fillStyle = '#1b1530'; cx.beginPath(); cx.arc(x, y, r, 0, TAU); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(x - r * .3, y - r * .35, r * .38, 0, TAU); cx.fill(); }
  function cheek(x, y, r) { cx.fillStyle = 'hsla(345,95%,72%,.6)'; cx.beginPath(); cx.ellipse(x, y, r, r * .6, 0, 0, TAU); cx.fill(); }
  function drawCritter(c, s) {
    const L = night() ? 46 : 60, happy = c.happy > .2;
    if (c.t === 'duck') {
      const Y = `hsl(50,95%,${L + 4}%)`;
      cx.fillStyle = Y; cx.beginPath(); cx.moveTo(-s * .3, -s * .05); cx.lineTo(-s * .52, -s * .3); cx.lineTo(-s * .4, s * .05); cx.fill();
      cx.beginPath(); cx.ellipse(0, 0, s * .42, s * .24, 0, 0, TAU); cx.fill();
      cx.beginPath(); cx.arc(s * .28, -s * .3, s * .19, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(28,95%,${L}%)`; cx.beginPath(); cx.ellipse(s * .5, -s * .27, s * .13, s * .055, .1, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(44,90%,${L - 8}%)`; cx.beginPath(); cx.ellipse(-s * .06, -s * .02, s * .2, s * .11, -.25, 0, TAU); cx.fill();
      if (happy) { cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .025; cx.beginPath(); cx.arc(s * .33, -s * .33, s * .04, Math.PI * 1.1, Math.PI * 1.9); cx.stroke(); } else dotEye(s * .33, -s * .35, s * .04);
      cheek(s * .3, -s * .24, s * .045);
    } else if (c.t === 'frog') {
      const G = `hsl(110,58%,${L}%)`;
      cx.fillStyle = `hsl(125,48%,${L - 18}%)`; cx.beginPath(); cx.moveTo(0, s * .18); cx.ellipse(0, s * .18, s * .55, s * .17, 0, .25, TAU - .25); cx.closePath(); cx.fill();
      cx.fillStyle = `hsl(110,55%,${L - 10}%)`; [-1, 1].forEach(d => { cx.beginPath(); cx.ellipse(d * s * .3, s * .1, s * .15, s * .08, 0, 0, TAU); cx.fill(); });
      cx.fillStyle = G; cx.beginPath(); cx.ellipse(0, 0, s * .36, s * .27, 0, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(75,70%,${L + 20}%)`; cx.beginPath(); cx.ellipse(0, s * .07, s * .2, s * .13, 0, 0, TAU); cx.fill();
      [-1, 1].forEach(d => { cx.fillStyle = G; cx.beginPath(); cx.arc(d * s * .18, -s * .25, s * .12, 0, TAU); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(d * s * .18, -s * .26, s * .085, 0, TAU); cx.fill(); if (happy) { cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .025; cx.beginPath(); cx.arc(d * s * .18, -s * .24, s * .045, Math.PI * 1.1, Math.PI * 1.9); cx.stroke(); } else dotEye(d * s * .18 + s * .015, -s * .25, s * .045); });
      cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .025; cx.lineCap = 'round'; cx.beginPath(); cx.arc(0, -s * .07, s * .16, Math.PI * .2, Math.PI * .8); cx.stroke();
      cheek(-s * .23, -s * .02, s * .05); cheek(s * .23, -s * .02, s * .05);
    } else if (c.t === 'turtle') {
      const G = `hsl(100,45%,${L - 2}%)`;
      cx.fillStyle = G; [[-.22, .06], [.2, .06], [-.12, .1], [.1, .1]].forEach(([lx, ly]) => { cx.beginPath(); cx.ellipse(lx * s, ly * s, s * .07, s * .05, 0, 0, TAU); cx.fill(); });
      cx.beginPath(); cx.moveTo(-s * .34, 0); cx.lineTo(-s * .46, s * .03); cx.lineTo(-s * .34, s * .05); cx.fill();
      cx.beginPath(); cx.arc(s * .42, -s * .06, s * .12, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(40,55%,${L - 6}%)`; cx.beginPath(); cx.ellipse(0, 0, s * .38, s * .06, 0, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(95,45%,${L - 18}%)`; cx.beginPath(); cx.ellipse(0, -s * .01, s * .35, s * .27, 0, Math.PI, 0); cx.closePath(); cx.fill();
      cx.fillStyle = `hsl(85,50%,${L - 4}%)`; [[0, -.15, .085], [-.18, -.07, .06], [.18, -.07, .06], [-.09, -.2, .04], [.09, -.2, .04]].forEach(([px, py, pr]) => { cx.beginPath(); cx.arc(px * s, py * s, pr * s, 0, TAU); cx.fill(); });
      if (happy) { cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .022; cx.beginPath(); cx.arc(s * .45, -s * .09, s * .03, Math.PI * 1.1, Math.PI * 1.9); cx.stroke(); } else dotEye(s * .46, -s * .09, s * .03);
      cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .02; cx.beginPath(); cx.arc(s * .44, -s * .04, s * .05, Math.PI * .15, Math.PI * .7); cx.stroke();
    } else {
      const Wt = night() ? '#cfd0de' : '#fbfbff';
      cx.fillStyle = Wt; cx.beginPath(); cx.moveTo(-s * .3, -s * .05); cx.lineTo(-s * .55, -s * .3); cx.lineTo(-s * .4, s * .05); cx.fill();
      cx.beginPath(); cx.ellipse(0, 0, s * .44, s * .22, 0, 0, TAU); cx.fill();
      cx.strokeStyle = Wt; cx.lineWidth = s * .1; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(s * .25, -s * .08); cx.bezierCurveTo(s * .5, -s * .25, s * .08, -s * .45, s * .28, -s * .62); cx.stroke();
      cx.fillStyle = Wt; cx.beginPath(); cx.arc(s * .31, -s * .63, s * .085, 0, TAU); cx.fill();
      cx.fillStyle = `hsl(25,95%,${L}%)`; cx.beginPath(); cx.moveTo(s * .37, -s * .67); cx.lineTo(s * .53, -s * .61); cx.lineTo(s * .37, -s * .58); cx.fill();
      cx.fillStyle = '#1b1530'; cx.beginPath(); cx.arc(s * .38, -s * .63, s * .025, 0, TAU); cx.fill();
      dotEye(s * .31, -s * .66, s * .025);
      cx.strokeStyle = 'rgba(120,120,150,.4)'; cx.lineWidth = s * .02; for (let i = 0; i < 3; i++) { cx.beginPath(); cx.arc(-s * .02 - i * s * .07, -s * .04, s * .12, Math.PI * 1.1, Math.PI * 1.6); cx.stroke(); }
    }
  }
  function drawPond() {
    cx.strokeStyle = `hsla(190,70%,${night() ? 30 : 55}%,.22)`; cx.lineWidth = 3;
    for (let r = 1; r < 7; r++) { const yy = H * r / 7; cx.beginPath(); for (let x = 0; x <= W + 20; x += 20) cx.lineTo(x, yy + Math.sin(x * .02 + tSec * 1.2 + r) * 6); cx.stroke(); }
    const sz = pondSz();
    pads.forEach(pd => {
      pd.bob = Math.max(0, pd.bob - .02 * pdt);
      const P = padPos(pd), x = P.x, y = P.y, r = P.r * (1 + Math.sin(pd.bob * 12) * .06 * pd.bob);
      cx.save(); cx.translate(x, y); cx.scale(1, .55); cx.rotate(pd.rot + Math.sin(tSec * .2 + pd.ph) * .15);
      cx.fillStyle = `hsl(125,45%,${night() ? 18 : 34}%)`; cx.beginPath(); cx.moveTo(0, 0); cx.arc(0, 0, r, .3, TAU - .05); cx.closePath(); cx.fill();
      cx.strokeStyle = `hsl(120,40%,${night() ? 24 : 44}%)`; cx.lineWidth = 2; for (let i = 0; i < 6; i++) { const a = .5 + i * 1; cx.beginPath(); cx.moveTo(0, 0); cx.lineTo(Math.cos(a) * r * .85, Math.sin(a) * r * .85); cx.stroke(); }
      cx.restore();
      if (pd.flower) { const L = night() ? 55 : 75; cx.save(); cx.translate(x - r * .15, y - r * .2); for (let i = 0; i < 8; i++) { cx.rotate(TAU / 8); cx.fillStyle = `hsl(${pd.hue},75%,${L - (i % 2) * 8}%)`; cx.beginPath(); cx.ellipse(r * .16, 0, r * .17, r * .07, 0, 0, TAU); cx.fill(); } cx.fillStyle = `hsl(48,95%,${L - 10}%)`; cx.beginPath(); cx.arc(0, 0, r * .07, 0, TAU); cx.fill(); cx.restore(); }
    });
    pond.filter(c => c.mode !== 'off').sort((a, b) => a.y - b.y).forEach(c => {
      const bob = Math.sin(tSec * 2 + c.ph) * sz * .03;
      cx.strokeStyle = `hsla(190,80%,${night() ? 45 : 75}%,.35)`; cx.lineWidth = 2; cx.beginPath(); cx.ellipse(c.x, c.y + sz * .06, sz * .45 * (1 - Math.min(.5, c.z / 160)), sz * .08, 0, 0, TAU); cx.stroke();
      cx.save(); cx.translate(c.x, c.y - c.z + bob); if (c.spin > 0) cx.rotate((1 - c.spin) * TAU * c.face); cx.scale(c.t === 'frog' ? 1 : c.face, 1);
      if (night()) cx.globalAlpha = .85;
      drawCritter(c, sz); cx.restore();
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
    const dim = night() ? .55 : 1;
    flies.forEach(f => {
      const tw = .5 + .5 * Math.sin(tSec * 3 + f.ph), r = 9 + tw * 4;
      const g = cx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
      g.addColorStop(0, `hsla(${f.hue},100%,70%,${.5 * tw * dim})`); g.addColorStop(1, `hsla(${f.hue},100%,50%,0)`);
      cx.fillStyle = g; cx.beginPath(); cx.arc(f.x, f.y, r, 0, TAU); cx.fill();
      cx.fillStyle = `hsla(${f.hue},100%,${80 + tw * 12}%,${(.55 + .45 * tw) * dim})`; cx.beginPath(); cx.arc(f.x, f.y, 2.6 + tw * 1.2, 0, TAU); cx.fill();
    });
    cx.globalCompositeOperation = 'source-over';
  }


  /* --- stack and topple: blocks land under your finger; swipe across them to knock them over --- */
  let blocks = [], toppleAt = 7;
  const blkS = () => M() * .14, blkFloor = () => H - 6;
  function blocksInit() { blocks = []; toppleAt = 6 + Math.floor(Math.random() * 3); }
  function blockAt(x, y) { const s = blkS(); return blocks.find(b => b.st === 'rest' && Math.abs(b.x - x) < s * .6 && Math.abs(b.y - y) < s * .6); }
  function blockDrop(x, y) {
    if (blockAt(x, y)) return; // touching a block is for swiping it over
    if (blocks.filter(b => b.st !== 'fall').length >= 18) return;
    const s = blkS(); x = Math.max(s / 2, Math.min(W - s / 2, x));
    let sup = null;
    blocks.forEach(b => { if (b.st !== 'fall' && Math.abs(b.x - x) < s * .85 && !blocks.some(o => o.below === b && o.st !== 'fall') && (!sup || b.ry < sup.ry)) sup = b; });
    const bx = sup ? sup.x + Math.max(-s * .3, Math.min(s * .3, x - sup.x)) : x;
    const ry = sup ? sup.ry - s : blkFloor() - s / 2;
    blocks.push({ x: bx, y: Math.min(ry - s * .5, Math.max(-s, y - s * 1.6)), ry, vy: 0, vx: 0, rot: 0, vr: 0, hue: HUES[(hueIx * 3) % HUES.length], st: 'drop', below: sup, h: sup ? sup.h + 1 : 1, t: 0 });
  }
  function knock(b, dir, pw) {
    if (b.st === 'fall') return;
    b.st = 'fall'; b.t = 0; b.vx = dir * pw + rnd(-.5, .5); b.vy = -rnd(1, 3); b.vr = dir * rnd(.03, .09);
    blocks.forEach(o => { if (o.below === b) knock(o, dir, pw * 1.1 + .4); });
  }
  function knockAll() { let any = false; blocks.forEach(b => { if (b.st !== 'fall' && !b.below) { knock(b, Math.random() < .5 ? -1 : 1, rnd(1, 3)); any = true; } }); if (any) chord(); }
  function blockSwipe(p) {
    const sp = Math.hypot(p.vx, p.vy); if (sp < 3) return; const s = blkS();
    blocks.forEach(b => { if (b.st === 'rest' && Math.abs(b.x - p.x) < s * .7 && Math.abs(b.y - p.y) < s * .7) { knock(b, p.vx >= 0 ? 1 : -1, Math.min(9, 1.5 + sp * .5)); blip(b.h + 2); } });
  }
  function updBlocks(dt) {
    const s = blkS(), fl = blkFloor();
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b.st === 'drop') {
        b.vy += .55 * dt; b.y += b.vy * dt;
        if (b.y >= b.ry) {
          b.y = b.ry; b.vy = 0; b.st = 'rest'; blip(b.h); burst(b.x, b.y + s / 2, b.hue, 5);
          if (b.h >= toppleAt) setTimeout(() => { if (b.st !== 'rest') return; let base = b; while (base.below && base.below.st === 'rest') base = base.below; knock(base, Math.random() < .5 ? -1 : 1, rnd(1, 2.5)); chord(); toppleAt = 6 + Math.floor(Math.random() * 3); }, 800);
        }
      } else if (b.st === 'rest') b.rot = b.h > 3 ? Math.sin(tSec * 2.6) * .012 * (b.h - 3) : 0;
      else {
        b.t += dt / 60; b.vy += .5 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.vr * dt;
        if (b.y > fl - s / 2) { b.y = fl - s / 2; b.vy *= -.35; b.vx *= .8; b.vr *= .6; }
        if (b.x < s / 2) { b.x = s / 2; b.vx = Math.abs(b.vx) * .6; } if (b.x > W - s / 2) { b.x = W - s / 2; b.vx = -Math.abs(b.vx) * .6; }
        if (b.t > 3) blocks.splice(i, 1);
      }
    }
  }
  function drawBlocks() {
    const s = blkS(), L = night() ? 46 : 60;
    blocks.forEach(b => {
      cx.save(); cx.globalAlpha = (b.st === 'fall' && b.t > 2.4 ? Math.max(0, 1 - (b.t - 2.4) / .6) : 1) * (night() ? .85 : 1);
      cx.translate(b.x, b.y); cx.rotate(b.rot);
      cx.fillStyle = `hsl(${b.hue},80%,${L}%)`; rr(-s / 2, -s / 2, s, s, s * .18); cx.fill();
      cx.fillStyle = 'rgba(255,255,255,.28)'; rr(-s / 2 + s * .08, -s / 2 + s * .07, s * .84, s * .22, s * .1); cx.fill();
      cx.fillStyle = '#2b1d3a'; cx.strokeStyle = '#2b1d3a'; cx.lineWidth = s * .045; cx.lineCap = 'round';
      if (b.st === 'fall') { [-1, 1].forEach(d => { cx.beginPath(); cx.arc(d * s * .17, -s * .02, s * .07, 0, TAU); cx.stroke(); }); cx.beginPath(); cx.arc(0, s * .16, s * .06, 0, TAU); cx.fill(); }
      else { [-1, 1].forEach(d => { cx.beginPath(); cx.arc(d * s * .17, -s * .02, s * .055, 0, TAU); cx.fill(); }); cx.beginPath(); cx.arc(0, s * .08, s * .12, Math.PI * .2, Math.PI * .8); cx.stroke(); }
      cx.restore();
    });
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

  /* --- garden: the whole screen is grass; plant flowers anywhere; a mole runs around --- */
  const GKINDS = ['tulip', 'daisy', 'sunflower', 'mushroom', 'tulip', 'daisy', 'ladybug', 'butterfly', 'bunny'];
  let garden = [], tufts = [], mole = null;
  const molS = () => M() * .24;
  function gardenInit() {
    garden = []; tufts = [];
    for (let i = 0; i < 80; i++) tufts.push({ x: Math.random(), y: Math.random(), s: rnd(.6, 1.2), ph: Math.random() * TAU, dk: Math.random() < .5 });
    mole = { x: W * .5, y: H * .62, tx: W * .3, ty: H * .7, st: 'run', t: 0, face: 1 };
  }
  function dirt(x, y, n, up) { for (let i = 0; i < n && parts.length < CAP; i++) parts.push({ k: 'dirt', x: x + rnd(-6, 6), y, vx: rnd(-1.6, 1.6), vy: -rnd(1, up || 3), g: .14, r: rnd(1.5, 3.8), life: 1, decay: .03 }); }
  function moleHit(x, y) { const m = mole, s = molS(); return (m.st === 'run' || m.st === 'idle') && Math.hypot(x - m.x, y - (m.y - s * .17)) < s * .4; }
  function moleTap() { mole.st = 'surprise'; mole.t = 0; blip(7); if (sound) setTimeout(() => blip(5), 120); dirt(mole.x, mole.y, 6); }
  function gardenPop(x, y) {
    const k = pick(GKINDS);
    garden.push({ k, x, y, t: 0, life: 9, s: M() * (k === 'sunflower' ? rnd(.28, .33) : rnd(.21, .26)), hue: pick([350, 330, 20, 45, 285, 300, 0]), ph: Math.random() * TAU, dir: Math.random() * TAU, face: Math.random() < .5 ? -1 : 1, hop: 0 });
    if (garden.length > 16) garden[0].life = Math.min(garden[0].life, garden[0].t + .6);
    if (garden.length > 24) garden.shift();
    blip(yNote(y));
  }
  function updGarden(dt) {
    for (let i = garden.length - 1; i >= 0; i--) {
      const g = garden[i]; g.t += dt / 60; if (g.t > g.life) { garden.splice(i, 1); continue; }
      if (g.k === 'butterfly') { g.x += Math.sin(g.t * 2.5 + g.ph) * 1.2 * dt; g.y -= .35 * dt; }
      if (g.k === 'ladybug' && g.t > .5) { if (Math.random() < .02 * dt) g.dir += rnd(-1, 1); g.x += Math.cos(g.dir) * .35 * dt; g.y += Math.sin(g.dir) * .35 * dt; }
      if (g.k === 'bunny' && g.t > .5) { const ph = (g.t * 1.6) % 1; if (ph < .45) g.x += g.face * 1.5 * dt; if (g.x < 20 || g.x > W - 20) g.face *= -1; }
    }
    const m = mole, s = molS(); m.t += dt / 60;
    if (m.st === 'run') {
      const dx = m.tx - m.x, dy = m.ty - m.y, d = Math.hypot(dx, dy);
      if (d < 6) { m.st = 'idle'; m.t = 0; }
      else { const sp = Math.min(1.8 * dt, d); m.x += dx / d * sp; m.y += dy / d * sp; if (Math.abs(dx) > 2) m.face = dx > 0 ? 1 : -1; if (Math.random() < .2 * dt && parts.length < CAP) parts.push({ k: 'dirt', x: m.x - m.face * s * .22, y: m.y - 2, vx: -m.face * rnd(.5, 1.5), vy: -rnd(.5, 2), g: .12, r: rnd(1.5, 3), life: 1, decay: .035 }); }
    } else if (m.st === 'idle') { if (m.t > 1.3) { m.st = 'run'; m.t = 0; m.tx = rnd(s * .5, W - s * .5); m.ty = rnd(H * .15, H - s * .3); } }
    else if (m.st === 'surprise') { if (m.t > .8) { m.st = 'dig'; m.t = 0; } }
    else if (m.st === 'dig') { if (Math.random() < .5 * dt) dirt(m.x, m.y, 1, 2.5); if (m.t > .6) { m.x = rnd(s * .5, W - s * .5); m.y = rnd(H * .2, H - s * .3); m.st = 'pop'; m.t = 0; dirt(m.x, m.y, 10, 4); } }
    else if (m.st === 'pop') { if (m.t > .5) { m.st = 'run'; m.t = 0; m.tx = rnd(s * .5, W - s * .5); m.ty = rnd(H * .15, H - s * .3); blip(6); } }
  }
  function stem(s, h, lean) { cx.strokeStyle = `hsl(110,50%,${night() ? 26 : 36}%)`; cx.lineWidth = s * .06; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(0, 0); cx.quadraticCurveTo(lean * s, -h * .5, 0, -h); cx.stroke(); cx.fillStyle = `hsl(110,50%,${night() ? 28 : 40}%)`; cx.beginPath(); cx.ellipse(s * .1, -h * .35, s * .14, s * .05, -.6, 0, TAU); cx.fill(); cx.beginPath(); cx.ellipse(-s * .1, -h * .2, s * .12, s * .045, .6, 0, TAU); cx.fill(); }
  function drawItem(g) {
    const s = g.s, L = night() ? 48 : 62;
    let sc = 1 - Math.exp(-g.t * 7) * Math.cos(g.t * 16); if (g.t > g.life - .6) sc *= Math.max(0, (g.life - g.t) / .6); sc = Math.max(0, sc);
    cx.save(); cx.translate(g.x, g.y); cx.scale(sc, sc); if (night()) cx.globalAlpha = .85;
    const sway = Math.sin(tSec * 1.8 + g.ph) * .06;
    if (g.k === 'tulip') { cx.rotate(sway); stem(s, s * .75, .1); cx.translate(0, -s * .8); cx.fillStyle = `hsl(${g.hue},85%,${L - 6}%)`; [[-.1, -.25], [.1, .25]].forEach(([px, r]) => { cx.beginPath(); cx.ellipse(px * s, 0, s * .1, s * .18, r, 0, TAU); cx.fill(); }); cx.fillStyle = `hsl(${g.hue},85%,${L + 4}%)`; cx.beginPath(); cx.ellipse(0, -s * .02, s * .12, s * .2, 0, 0, TAU); cx.fill(); }
    else if (g.k === 'daisy') { cx.rotate(sway); stem(s, s * .7, -.1); cx.translate(0, -s * .75); cx.rotate(tSec * .2 + g.ph); cx.fillStyle = night() ? '#ddd' : '#fff'; for (let i = 0; i < 11; i++) { cx.rotate(TAU / 11); cx.beginPath(); cx.ellipse(s * .13, 0, s * .1, s * .04, 0, 0, TAU); cx.fill(); } cx.fillStyle = `hsl(45,95%,${L}%)`; cx.beginPath(); cx.arc(0, 0, s * .075, 0, TAU); cx.fill(); }
    else if (g.k === 'sunflower') { cx.rotate(sway * .6); stem(s, s * .85, .12); cx.translate(0, -s * .9); cx.fillStyle = `hsl(48,95%,${L}%)`; for (let i = 0; i < 14; i++) { cx.rotate(TAU / 14); cx.beginPath(); cx.ellipse(s * .17, 0, s * .1, s * .045, 0, 0, TAU); cx.fill(); } cx.fillStyle = `hsl(25,55%,${L - 35}%)`; cx.beginPath(); cx.arc(0, 0, s * .11, 0, TAU); cx.fill(); dotEye(-s * .04, -s * .02, s * .022); dotEye(s * .04, -s * .02, s * .022); cx.strokeStyle = '#f7d57a'; cx.lineWidth = s * .02; cx.beginPath(); cx.arc(0, s * .02, s * .04, Math.PI * .2, Math.PI * .8); cx.stroke(); }
    else if (g.k === 'mushroom') { cx.fillStyle = night() ? '#cbbfa8' : '#f4ead6'; rr(-s * .08, -s * .3, s * .16, s * .3, s * .06); cx.fill(); cx.fillStyle = `hsl(355,80%,${L - 6}%)`; cx.beginPath(); cx.ellipse(0, -s * .3, s * .26, s * .2, 0, Math.PI, 0); cx.closePath(); cx.fill(); cx.fillStyle = '#fff'; [[-.12, -.38, .04], [.05, -.44, .05], [.15, -.34, .035], [-.02, -.35, .03]].forEach(([a, b, r]) => { cx.beginPath(); cx.arc(a * s, b * s, r * s, 0, TAU); cx.fill(); }); dotEye(-s * .04, -s * .17, s * .02); dotEye(s * .04, -s * .17, s * .02); }
    else if (g.k === 'ladybug') { cx.rotate(g.dir); const r = s * .16; cx.fillStyle = '#1b1530'; cx.beginPath(); cx.arc(r * .85, 0, r * .5, 0, TAU); cx.fill(); cx.fillStyle = `hsl(0,85%,${L - 6}%)`; cx.beginPath(); cx.arc(0, 0, r, 0, TAU); cx.fill(); cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .02; cx.beginPath(); cx.moveTo(r, 0); cx.lineTo(-r, 0); cx.stroke(); cx.fillStyle = '#1b1530'; [[-.4, -.45], [-.4, .45], [.2, -.5], [.2, .5], [-.1, 0]].forEach(([a, b]) => { if (a === -.1) return; cx.beginPath(); cx.arc(a * r, b * r, r * .18, 0, TAU); cx.fill(); }); cx.fillStyle = '#fff'; [-1, 1].forEach(d => { cx.beginPath(); cx.arc(r * 1.05, d * r * .2, r * .12, 0, TAU); cx.fill(); }); }
    else if (g.k === 'butterfly') { const fl = .25 + .75 * Math.abs(Math.sin(g.t * 9 + g.ph)); [-1, 1].forEach(d => { cx.save(); cx.scale(d * fl, 1); cx.fillStyle = `hsl(${g.hue},85%,${L}%)`; cx.beginPath(); cx.ellipse(s * .14, -s * .08, s * .14, s * .11, -.3, 0, TAU); cx.fill(); cx.fillStyle = `hsl(${g.hue + 40},85%,${L + 6}%)`; cx.beginPath(); cx.ellipse(s * .1, s * .07, s * .09, s * .08, .3, 0, TAU); cx.fill(); cx.fillStyle = 'rgba(255,255,255,.7)'; cx.beginPath(); cx.arc(s * .15, -s * .09, s * .035, 0, TAU); cx.fill(); cx.restore(); }); cx.fillStyle = '#2b1d3a'; cx.beginPath(); cx.ellipse(0, 0, s * .03, s * .12, 0, 0, TAU); cx.fill(); cx.strokeStyle = '#2b1d3a'; cx.lineWidth = s * .015; [-1, 1].forEach(d => { cx.beginPath(); cx.moveTo(0, -s * .1); cx.quadraticCurveTo(d * s * .05, -s * .2, d * s * .08, -s * .22); cx.stroke(); }); }
    else if (g.k === 'bunny') {
      const ph = (g.t * 1.6) % 1, hop = ph < .45 ? Math.sin(ph / .45 * Math.PI) * s * .3 : 0; cx.translate(0, -hop); cx.scale(g.face, 1);
      const Wt = night() ? '#d8d6e0' : '#fff';
      cx.fillStyle = Wt; cx.beginPath(); cx.arc(-s * .2, -s * .2, s * .06, 0, TAU); cx.fill(); cx.beginPath(); cx.ellipse(0, -s * .17, s * .2, s * .16, 0, 0, TAU); cx.fill(); cx.beginPath(); cx.arc(s * .16, -s * .34, s * .12, 0, TAU); cx.fill();
      [[.1, -.1], [.2, .1]].forEach(([ex, r]) => { cx.fillStyle = Wt; cx.beginPath(); cx.ellipse(s * ex + s * .06, -s * .55, s * .045, s * .14, r, 0, TAU); cx.fill(); cx.fillStyle = '#f7a8bd'; cx.beginPath(); cx.ellipse(s * ex + s * .06, -s * .55, s * .02, s * .09, r, 0, TAU); cx.fill(); });
      dotEye(s * .2, -s * .37, s * .025); cx.fillStyle = '#f07898'; cx.beginPath(); cx.arc(s * .27, -s * .32, s * .02, 0, TAU); cx.fill(); cheek(s * .17, -s * .29, s * .035);
    }
    cx.restore();
  }
  function drawMole() {
    const m = mole, s = molS(), L = night() ? 28 : 42;
    cx.save(); cx.translate(m.x, m.y); if (night()) cx.globalAlpha = .9;
    const sink = m.st === 'dig' ? Math.min(1, m.t / .6) : m.st === 'pop' ? Math.max(0, 1 - m.t / .5) : 0;
    if (m.st === 'dig' || m.st === 'pop') { cx.fillStyle = `hsl(28,42%,${night() ? 16 : 30}%)`; cx.beginPath(); cx.ellipse(0, 0, s * .3, s * .11, 0, Math.PI, 0); cx.closePath(); cx.fill(); }
    cx.beginPath(); cx.rect(-s, -s * 2, s * 2, s * 2 + 1); cx.clip();
    const jump = m.st === 'surprise' ? Math.sin(Math.min(1, m.t / .8) * Math.PI) * s * .45 : m.st === 'run' ? Math.abs(Math.sin(tSec * 12)) * s * .03 : 0;
    cx.translate(0, -jump + sink * s * .45); cx.scale(m.face, 1);
    const B = `hsl(25,28%,${L}%)`, wide = m.st === 'surprise';
    cx.fillStyle = '#f2a0b0'; [-1, 1].forEach(d => { cx.beginPath(); cx.ellipse(d * s * .11, -s * .01, s * .06, s * .03, 0, 0, TAU); cx.fill(); });
    cx.fillStyle = B; cx.beginPath(); cx.ellipse(0, -s * .17, s * .24, s * .17, 0, 0, TAU); cx.fill();
    cx.beginPath(); cx.ellipse(s * .25, -s * .2, s * .08, s * .055, 0, 0, TAU); cx.fill();
    cx.fillStyle = `hsl(28,30%,${L + 18}%)`; cx.beginPath(); cx.ellipse(s * .04, -s * .09, s * .14, s * .07, 0, 0, TAU); cx.fill();
    cx.fillStyle = '#f2a0b0'; cx.beginPath(); cx.ellipse(s * .19, -s * .07, s * .06, s * .035, wide ? -.8 : 0, 0, TAU); cx.fill();
    cx.beginPath(); cx.arc(s * .33, -s * .21, s * .045, 0, TAU); cx.fill();
    if (wide) { cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(s * .16, -s * .27, s * .04, 0, TAU); cx.fill(); dotEye(s * .17, -s * .27, s * .022); cx.fillStyle = '#5a2030'; cx.beginPath(); cx.ellipse(s * .27, -s * .13, s * .025, s * .035, 0, 0, TAU); cx.fill(); }
    else { cx.strokeStyle = '#1b1530'; cx.lineWidth = s * .02; cx.lineCap = 'round'; cx.beginPath(); cx.arc(s * .16, -s * .28, s * .025, Math.PI * .1, Math.PI * .9); cx.stroke(); }
    cheek(s * .2, -s * .19, s * .03);
    cx.restore();
  }
  function drawGarden() {
    tufts.forEach(t => { const x = t.x * W, y = t.y * H, s = 9 * t.s, sw = Math.sin(tSec * 1.5 + t.ph) * 2; cx.strokeStyle = t.dk ? `hsl(110,45%,${night() ? 12 : 26}%)` : `hsl(95,50%,${night() ? 22 : 46}%)`; cx.lineWidth = 2.5; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(x - s * .5, y); cx.lineTo(x - s * .7 + sw, y - s); cx.moveTo(x, y); cx.lineTo(x + sw, y - s * 1.3); cx.moveTo(x + s * .5, y); cx.lineTo(x + s * .7 + sw, y - s); cx.stroke(); });
    const all = garden.map(g => ({ y: g.k === 'butterfly' ? 1e9 : g.y, g })); all.push({ y: mole.y, m: 1 });
    all.sort((a, b) => a.y - b.y).forEach(o => o.m ? drawMole() : drawItem(o.g));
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


  /* --- toucan --- */
  // Tap the beak: squawk and a new beak color. Tummy: giggles. Head: crest pops up. Tail or feet: flap, hop and spin.
  // Tap anywhere else: a fruit grows there and he catches it. Every 5th fruit: rainbow burp and a dance.
  // Whole hand: he flies a loop. He faces us and turns to follow fingers. Left alone he hops, spins, leans in close, dances, and finally dozes off.
  const BEAKS = [28, 8, 340, 300, 265, 205, 170, 95, 48], FRUIT = ['berry', 'orange', 'plum', 'banana', 'melon'];
  let tou = {}, fruits = [];
  function toucanInit() {
    fruits = [];
    tou = { x: W / 2, y: H * .5, S: 100, dir: 1, yaw: 0, look: 0, spin: 0, near: 0, lx: 0, ly: 0, blink: 0, nb: 2, beak: 0, clack: 0, giggle: 0, crest: 0, flap: 0, hop: 0, fly: 0, dance: 0, gulp: 0, burp: 0, ate: 0, hueIx: 0, hue: 28, idle: 0, next: 7, sleep: 0, zz: 0, petAt: 0 };
  }
  function touZone(x, y) {
    const a = (x - tou.x) / tou.S, b = (y - tou.y) / tou.S;
    for (const u of [.15, .4, .65, .95]) { const p = touSpot(u); if (Math.hypot(p.x - x, p.y - y) < tou.S * .27) return 'beak'; }
    if (Math.hypot(a, b + .5) < .56) return 'head';
    if (Math.hypot(a / .68, (b - .4) / .72) < 1) return 'tummy';
    if (Math.abs(a) < .7 && b > .9 && b < 1.8) return 'tail';
    return null;
  }
  function feathers(x, y, n) {
    for (let i = 0; i < n && parts.length < CAP; i++) parts.push({ k: 'feather', x, y, vx: rnd(-3, 3), vy: rnd(-3.5, 0), g: .035, rot: rnd(0, TAU), vr: rnd(-.06, .06), r: rnd(8, 14), hue: pick(BEAKS), life: 1, decay: rnd(.007, .011) });
  }
  function squawk() {
    tou.clack = 1;
    const a = audio(); if (!a) return;
    [0, .17].forEach(d => { // two soft, froggy toucan croaks
      const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + d;
      o.type = 'triangle'; o.frequency.setValueAtTime(520, t); o.frequency.exponentialRampToValueAtTime(300, t + .13);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(night() ? .06 : .13, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .15);
      o.connect(g).connect(a.destination); o.start(t); o.stop(t + .18);
    });
  }
  function touWake() { const t = tou; t.idle = 0; t.next = 7; if (t.sleep > .5) { t.crest = 1; t.hop = 1; } t.sleep = 0; }
  function toucanTap(x, y) {
    const t = tou, z = touZone(x, y); touWake();
    if (z === 'beak') { t.hueIx = (t.hueIx + 1) % BEAKS.length; squawk(); t.near = 1; }
    else if (z === 'head') { t.crest = 1; feathers(x, y, 3); }
    else if (z === 'tummy') { t.giggle = 1; shape(x, y - 20, 340); }
    else if (z === 'tail') { t.flap = 1; t.hop = 1; t.spin = 1; feathers(x, y, 5); }
    else addFruit(x, y);
  }
  function addFruit(x, y) { if (fruits.length < 5) fruits.push({ x, y, x0: x, y0: y, t: 0, k: pick(FRUIT), rot: rnd(-.4, .4), s: M() * .06 }); }
  function toucanMove(p) {
    const z = touZone(p.x, p.y); touWake();
    if (z === 'tummy' || z === 'head') { if (tSec - tou.petAt > .5) { tou.petAt = tSec; tou.giggle = 1; if (shapes.length < 4) shape(p.x, p.y - 20, 340); } }
    else if (!z && (p.fr = (p.fr || 0) + Math.hypot(p.vx, p.vy)) > 170) { p.fr = 0; addFruit(p.x, p.y); }
  }
  function toucanBloom() { touWake(); if (!tou.fly) { tou.fly = .001; squawk(); feathers(tou.x, tou.y, 12); } }
  function updToucan(dt) {
    const t = tou, dec = (k, r) => { t[k] = Math.max(0, t[k] - r * dt); };
    t.S = Math.min(W * .33, H * .2);
    const px = W / 2, py = H * .5; let sc = 1;
    if (t.fly > 0) {
      t.fly += dt / 60 / 3.6;
      if (t.fly >= 1) { t.fly = 0; t.hop = .6; t.look = 0; }
      else {
        const u = t.fly * t.fly * (3 - 2 * t.fly), a = u * TAU * 2, w = Math.sin(u * Math.PI);
        t.x = px + Math.sin(a) * W * .27 * Math.min(1, w * 1.6); t.y = py - Math.abs(Math.sin(a / 2)) * H * .2 * Math.min(1, w * 1.6) - w * H * .04; t.dir = Math.cos(a) >= 0 ? 1 : -1; sc = 1 - .3 * w; t.flap = 1;
        if (Math.random() < .12 * dt) feathers(t.x, t.y + t.S * .4, 1);
      }
    }
    if (!t.fly) { t.x = px + (t.dance > 0 ? Math.sin(tSec * 7) * t.S * .12 : 0); t.y = py - Math.sin(t.hop * Math.PI) * t.S * .35 - (t.dance > 0 ? Math.abs(Math.sin(tSec * 7)) * t.S * .1 : 0); }
    t.S *= sc;
    dec('clack', .022); dec('giggle', .014); dec('crest', .012); dec('flap', .02); dec('hop', .035); dec('dance', 1 / 160); dec('gulp', .03); dec('burp', .02); dec('blink', .12); dec('spin', 1 / 55); dec('near', .014);
    t.nb -= dt / 60; if (t.nb <= 0) { t.blink = 1; t.nb = rnd(2, 5); }
    // beak color glides to the new one; while dancing it runs through the rainbow
    if (t.dance > 0) t.hue = (t.hue + 5 * dt) % 360;
    else t.hue = (t.hue + ((((BEAKS[t.hueIx] - t.hue) % 360) + 540) % 360 - 180) * .12 * dt + 360) % 360;
    // he faces us, and turns toward the nearest finger or the next fruit
    let tx = null, ty = 0;
    if (ptrs.size) { let bd = 1e9; ptrs.forEach(p => { const d = Math.hypot(p.x - t.x, p.y - t.y); if (d < bd) { bd = d; tx = p.x; ty = p.y; } }); }
    else if (fruits.length) { tx = fruits[0].x; ty = fruits[0].y; }
    let lx = Math.sin(t.look), ly = Math.sin(tSec * .7) * .25, yw = t.look + Math.sin(tSec * .6) * .12;
    if (tx != null) { const ex = tx - t.x, ey = ty - (t.y - t.S * .5), d = Math.hypot(ex, ey), m = Math.min(1, d / t.S) / (d || 1); lx = ex * m; ly = ey * m; yw = Math.max(-1.25, Math.min(1.25, ex / t.S * .85)); }
    if (t.fly) yw = t.dir * 1.2; else if (t.sleep > .3) yw = .25;
    t.lx += (lx - t.lx) * Math.min(1, .2 * dt); t.ly += (ly - t.ly) * Math.min(1, .2 * dt);
    t.yaw += (yw - t.yaw) * Math.min(1, .13 * dt);
    // fruit: grow where it was touched, then swoop to the beak
    let want = 0; const tip = touBeakTip();
    for (let i = fruits.length - 1; i >= 0; i--) {
      const f = fruits[i]; f.t += dt / 60; const u = Math.max(0, (f.t - .45) / .75);
      if (u > 0) { const e = Math.min(1, u * u * (3 - 2 * Math.min(1, u))); f.x = f.x0 + (tip.x - f.x0) * e; f.y = f.y0 + (tip.y - f.y0) * e - Math.sin(e * Math.PI) * H * .1; f.rot += .12 * dt; if (u > .35) want = 1; }
      if (u >= 1) {
        fruits.splice(i, 1); t.gulp = 1; t.clack = .3; t.ate++; burst(tip.x, tip.y, 40, 3); blip(t.ate);
        if (t.ate % 5 === 0) { // rainbow burp, then a happy dance
          t.burp = 1; t.dance = 1;
          for (let j = 0; j < 14 && parts.length < CAP; j++) parts.push({ k: j % 2 ? 'heart' : 'bub', x: tip.x, y: tip.y, vx: Math.sin(t.yaw) * 4 + rnd(-3, 3), vy: rnd(-4, .5), g: -.02, rot: rnd(-1, 1), r: rnd(7, 14), hue: j * 26, life: 1, decay: rnd(.008, .012) });
          chord();
        }
      }
    }
    const open = Math.max(want, t.burp > .3 ? 1 : 0, t.clack > 0 ? Math.abs(Math.sin(t.clack * 9.4)) * .9 : 0, t.giggle > .2 ? .35 + Math.sin(tSec * 22) * .15 : 0);
    t.beak += (open - t.beak) * Math.min(1, .35 * dt);
    // left alone: do something cute by himself, and nap after a while
    if (ptrs.size || fruits.length || t.fly) t.idle = 0; else t.idle += dt / 60;
    if (t.idle > 30) {
      t.sleep = Math.min(1, t.sleep + .01 * dt); t.zz -= dt / 60;
      if (t.sleep >= 1 && t.zz <= 0) { t.zz = 1.3; parts.push({ k: 'zzz', x: t.x + t.S * .35, y: t.y - t.S, vx: .7, vy: -1.1, g: -.012, r: t.S * .2, hue: 200, life: 1, decay: .007 }); }
    } else if (t.idle > t.next) { t.next = t.idle + rnd(5, 8); pick([() => { t.hop = 1; t.flap = 1; }, () => { t.crest = 1; }, () => { t.clack = 1; }, () => { t.look = t.look ? 0 : pick([-1, 1]); }, () => { t.dance = .6; }, () => { t.spin = 1; }, () => { t.look = 0; t.near = 1; }, () => { t.look = 0; t.near = 1; }])(); }
  }
  function drawJungle() {
    const L = night() ? 14 : 30, leaf = (x, y, len, rot, h, l) => {
      cx.save(); cx.translate(x, y); cx.rotate(rot); cx.fillStyle = `hsl(${h},48%,${l}%)`; cx.beginPath(); cx.moveTo(0, 0); cx.quadraticCurveTo(len * .5, -len * .34, len, 0); cx.quadraticCurveTo(len * .5, len * .34, 0, 0); cx.fill();
      cx.strokeStyle = `hsla(${h},50%,${l + 12}%,.6)`; cx.lineWidth = 3; cx.beginPath(); cx.moveTo(len * .08, 0); cx.lineTo(len * .88, 0); cx.stroke(); cx.restore();
    };
    const m = M(), sw = Math.sin(tSec * .8) * .04;
    for (let i = 0; i < 5; i++) { // big leaves fanning out of each corner
      leaf(-10, -10, m * .52, .1 + i * .34 + sw, 130 + i * 8, L - 4 + (i % 2) * 6);
      leaf(W + 10, -10, m * .52, Math.PI - .1 - i * .34 - sw, 138 + i * 7, L - 4 + (i % 2) * 6);
      leaf(-10, H + 10, m * .56, -.1 - i * .34 - sw, 125 + i * 8, L - 2 + (i % 2) * 6);
      leaf(W + 10, H + 10, m * .56, Math.PI + .1 + i * .34 + sw, 120 + i * 9, L - 2 + (i % 2) * 6);
    }
    // the branch he sits on
    const S = Math.min(W * .33, H * .2), by = H * .5 + S * 1.16;
    cx.lineCap = 'round'; cx.strokeStyle = `hsl(25,42%,${night() ? 18 : 34}%)`; cx.lineWidth = S * .24;
    cx.beginPath(); cx.moveTo(-20, by + S * .22); cx.quadraticCurveTo(W / 2, by - S * .16, W + 20, by + S * .12); cx.stroke();
    cx.strokeStyle = `hsl(28,45%,${night() ? 25 : 45}%)`; cx.lineWidth = S * .06;
    cx.beginPath(); cx.moveTo(-20, by + S * .16); cx.quadraticCurveTo(W / 2, by - S * .23, W + 20, by + S * .05); cx.stroke();
    const bq = u => { const v = 1 - u; return [v * v * -20 + 2 * v * u * W / 2 + u * u * (W + 20), v * v * (by + S * .22) + 2 * v * u * (by - S * .16) + u * u * (by + S * .12)]; };
    cx.strokeStyle = `hsla(22,45%,${night() ? 11 : 22}%,.6)`; cx.lineWidth = S * .018; cx.beginPath();
    for (let i = 0; i < 16; i++) { const [x, y] = bq(.03 + i * .062), o = ((i * 7) % 5 - 1.5) * S * .035; cx.moveTo(x - S * .1, y + o); cx.quadraticCurveTo(x, y + o - S * .02, x + S * .12, y + o); } cx.stroke();
    { const [x, y] = bq(.8); cx.beginPath(); cx.ellipse(x, y + S * .02, S * .07, S * .045, 0, 0, TAU); cx.moveTo(x + S * .035, y + S * .02); cx.ellipse(x, y + S * .02, S * .035, S * .02, 0, 0, TAU); cx.stroke(); } // knot
    [.05, .09, .13, .17, .7, .74, .93, .97].forEach((u, i) => { const [x, y] = bq(u); cx.fillStyle = `hsl(${95 + i % 3 * 8},48%,${L + 4 + i % 2 * 6}%)`; cx.beginPath(); cx.ellipse(x, y - S * .1, S * (.09 + i % 3 * .02), S * .045, 0, 0, TAU); cx.fill(); }); // moss
    leaf(W * .12, by, S * .5, -.9 + sw, 110, L + 8); leaf(W * .9, by, S * .5, -2.2 - sw, 115, L + 8);
    [[.19, 335, .1], [.86, 290, .085]].forEach(([u, h, q]) => { // jungle flowers
      const [x, y] = bq(u); cx.save(); cx.translate(x, y - S * .17); cx.rotate(sw * 3); for (let i = 0; i < 5; i++) { cx.rotate(TAU / 5); cx.fillStyle = `hsl(${h},85%,${night() ? 48 : 70}%)`; cx.beginPath(); cx.ellipse(0, -S * q, S * q * .62, S * q * .95, 0, 0, TAU); cx.fill(); cx.fillStyle = `hsl(${h},85%,${night() ? 38 : 55}%)`; cx.beginPath(); cx.ellipse(0, -S * q * .6, S * q * .2, S * q * .5, 0, 0, TAU); cx.fill(); }
      cx.fillStyle = `hsl(48,95%,${night() ? 45 : 62}%)`; cx.beginPath(); cx.arc(0, 0, S * q * .42, 0, TAU); cx.fill(); cx.restore();
    });
  }
  function drawFruit(f) {
    const L = night() ? 45 : 58, g = Math.min(1, f.t / .3), s = f.s * (g < 1 ? g * (1.6 - .6 * g) : 1);
    if (s <= 0) return;
    const c = (x, y, r, col) => { cx.fillStyle = col; cx.beginPath(); cx.arc(x, y, r, 0, TAU); cx.fill(); };
    cx.save(); cx.translate(f.x, f.y); cx.rotate(f.rot);
    if (f.k === 'banana') { cx.strokeStyle = `hsl(50,95%,${L}%)`; cx.lineCap = 'round'; cx.lineWidth = s * .75; cx.beginPath(); cx.arc(0, -s * .6, s * 1.05, Math.PI * .15, Math.PI * .85); cx.stroke(); }
    else if (f.k === 'melon') { cx.fillStyle = `hsl(130,55%,${L - 18}%)`; cx.beginPath(); cx.arc(0, -s * .4, s * 1.35, 0, Math.PI); cx.fill(); cx.fillStyle = `hsl(352,85%,${L + 4}%)`; cx.beginPath(); cx.arc(0, -s * .4, s * 1.08, 0, Math.PI); cx.fill(); [-.5, 0, .5].forEach(d => c(d * s, -s * (d ? .1 : -.15), s * .1, '#2b1d2e')); }
    else if (f.k === 'berry') [[-.45, .25], [.45, .25], [0, -.45]].forEach(([a, b]) => { c(a * s, b * s, s * .62, `hsl(345,85%,${L - 4}%)`); c((a - .18) * s, (b - .2) * s, s * .14, 'rgba(255,255,255,.75)'); });
    else { c(0, 0, s, f.k === 'orange' ? `hsl(28,95%,${L - 2}%)` : `hsl(285,55%,${L - 6}%)`); c(-s * .35, -s * .35, s * .22, 'rgba(255,255,255,.6)'); cx.fillStyle = `hsl(110,50%,${L - 18}%)`; cx.beginPath(); cx.ellipse(s * .25, -s, s * .38, s * .17, -.4, 0, TAU); cx.fill(); }
    cx.restore();
  }
  // Kinda-3D toucan: every part has a real spot in space (x right, y down, z toward us).
  // It gets turned by a yaw angle, sorted back to front, and drawn as shaded ellipses.
  const touPr = (x, y, z, yaw, pit) => {
    const cp = Math.cos(pit || 0), sp = Math.sin(pit || 0), y1 = y * cp + z * sp, z1 = z * cp - y * sp, c = Math.cos(yaw), s = Math.sin(yaw);
    const zz = z1 * c - x * s, k = 1 / (1 - zz * .16);
    return { x: (x * c + z1 * s) * k, y: y1 * k, z: zz, k };
  };
  // Beak shape at s (0 = face, 1 = tip); open swings the halves apart around the hinge.
  function touBeakAt(s, up, open) {
    const z = up ? s * .74 : s * .6, y = up ? -.1 - .1 * Math.sin(s * 2.2) + .25 * Math.pow(s, 2.5) : .07 + .03 * s, a = up ? -open * .42 : open * .42;
    return { y: .08 + y * Math.cos(a) + z * Math.sin(a), z: .32 + z * Math.cos(a) - y * Math.sin(a), rw: (up ? .235 : .19) * (1 - .72 * Math.pow(s, 1.7)), rh: (up ? .19 : .095) * (1 - .68 * Math.pow(s, 1.8)) };
  }
  const touHeadK = () => 1 + tou.near * .4, touHeadY = () => -.42 + tou.sleep * .1 + tou.near * .12, touPit = () => tou.ly * .22 * (1 - tou.sleep) + tou.sleep * .45 - tou.burp * .35;
  function touSpot(s) { // where a point along the beak lands on screen
    const b = touBeakAt(s, true, tou.beak * .3), p = touPr(0, b.y, b.z, tou.yaw + touSpin(), touPit()), k = touHeadK();
    return { x: tou.x + p.x * k * tou.S, y: tou.y + (touHeadY() + p.y * k) * tou.S };
  }
  const touSpin = () => { const u = 1 - tou.spin; return tou.spin > 0 ? u * u * (3 - 2 * u) * TAU : 0; };
  const touBeakTip = () => touSpot(.85);
  function drawToucan() {
    drawJungle();
    const t = tou, S = t.S, n = night(), L = n ? 46 : 58, ink = n ? '#1a1826' : '#262238', inkHi = n ? '#35314d' : '#57507a', ink2 = n ? '#2b2840' : '#3d3757';
    const spin = touSpin(), yaw = t.yaw + spin, by = t.yaw * .65 + spin;
    const ell = (x, y, a, b, r, col) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(x, y, Math.max(.001, a), Math.max(.001, b), r, 0, TAU); cx.fill(); };
    // a solid blob; hi = lighter color for the lit side
    const blob = (x, y, z, rx, ry, rz, yw, pit, col, hi) => {
      const p = touPr(x, y, z, yw, pit), c = Math.cos(yw), s = Math.sin(yw), w = Math.sqrt(rx * rx * c * c + rz * rz * s * s) * p.k, h = ry * p.k;
      if (hi) { const r = Math.max(w, h), g = cx.createRadialGradient(p.x - w * .35, p.y - h * .45, r * .05, p.x, p.y, r * 1.05); g.addColorStop(0, hi); g.addColorStop(1, col); col = g; }
      ell(p.x, p.y, w, h, 0, col);
    };
    // rows of little U-shaped feathers lying on a round surface (center c, radii q); only the side we can see is drawn
    const scales = (c, q, yw, pit, els, az0, az1, step, w, col, lw) => {
      cx.strokeStyle = col; cx.lineWidth = lw || .014; cx.lineCap = 'round'; cx.beginPath();
      els.forEach((el, i) => { for (let a = az0 + (i % 2) * step / 2; a <= az1 + .001; a += step) {
        const ce = Math.cos(el), nx = Math.sin(a) * ce, ny = Math.sin(el), nz = Math.cos(a) * ce, v = nz * Math.cos(yw) - nx * Math.sin(yw); if (v < .22) continue;
        const p = touPr(c[0] + q[0] * nx, c[1] + q[1] * ny, c[2] + q[2] * nz, yw, pit), h = w * Math.min(1, v * 1.3);
        cx.moveTo(p.x - h, p.y - w * .35); cx.quadraticCurveTo(p.x - h * .75, p.y + w * .65, p.x, p.y + w * .7); cx.quadraticCurveTo(p.x + h * .75, p.y + w * .65, p.x + h, p.y - w * .35);
      } }); cx.stroke();
    };
    // a fringe of soft feather tips along the bottom of the bib
    const fringe = (el, w, h, col, yw, pit) => { for (let a = -1.25; a <= 1.26; a += .25) {
      const nx = Math.sin(a) * Math.cos(el), nz = Math.cos(a) * Math.cos(el), v = nz * Math.cos(yw) - nx * Math.sin(yw); if (v < .02) continue;
      const p = touPr(.36 * nx, .15 + .34 * Math.sin(el), .14 + .36 * nz, yw, pit); ell(p.x, p.y, w * (.45 + v), h, -p.x * .5, col);
    } };
    const run = list => list.sort((a, b) => a[0] - b[0]).forEach(i => i[1]());
    const zOf = (x, y, z, yw, pit) => touPr(x, y, z, yw, pit).z;
    fruits.forEach(f => { if (f.t < .5) drawFruit(f); });
    cx.save(); cx.translate(t.x, t.y); cx.scale(S, S);
    if (!t.fly && t.hop < .05) ell(0, 1.17, .5, .07, 0, 'rgba(20,10,5,.3)');
    cx.rotate(Math.sin(tSec * 26) * t.giggle * .05 + (t.dance > 0 ? Math.sin(tSec * 7) * .12 : 0) + (t.fly ? Math.sin(t.yaw) * .28 : 0));

    /* body */
    const g = 1 + t.gulp * .08 * Math.sin(t.gulp * 9) + Math.sin(tSec * 2) * .012, body = [];
    body.push([0, () => blob(0, .4, 0, .55 * g, .74, .5 * g, by, 0, ink, inkHi)]);
    body.push([.005, () => scales([0, .4, 0], [.54, .73, .49], by, 0, [-.35, -.1, .15, .4, .65, .9], 1.1, 5.2, .34, .075, n ? 'rgba(130,125,180,.25)' : 'rgba(150,140,205,.4)')]);
    body.push([zOf(0, .5, .2, by) + .01, () => { blob(0, .52, .19, .37 * g, .54, .35 * g, by, 0, n ? '#3a3654' : '#4f4870', n ? '#4b4668' : '#7a719f'); scales([0, .52, .19], [.36, .53, .34], by, 0, [-.25, .02, .29, .56, .83, 1.08], -1.1, 1.1, .36, .06, n ? 'rgba(160,150,205,.28)' : 'rgba(205,196,240,.5)'); }]);
    [[-.12, ink], [.12, ink], [0, `hsl(355,75%,${L - 8}%)`]].forEach(([x, col], i) => body.push([zOf(x, 1, -.45, by) + (i === 2 ? .02 : 0) - .03, () => {
      for (let j = 0; j <= 22; j++) { const u = j / 22; blob(x * (1 + u * .7), .85 + u * .72, -.34 - u * .3 - (i === 2 ? .04 : 0), .1 + u * .03, .1, .06, by, 0, col); }
      const bk = Math.cos(by) < 0 ? -.07 : .07, a = touPr(x, .9, -.34 + bk, by), e = touPr(x * 1.7, 1.55, -.62 + bk, by), light = i === 2 ? 'rgba(255,190,170,.55)' : 'rgba(160,150,215,.5)';
      cx.strokeStyle = light; cx.lineCap = 'round'; cx.lineWidth = .016; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(e.x, e.y);
      for (let j = 1; j < 6; j++) { const u = j / 6, mx = a.x + (e.x - a.x) * u, my = a.y + (e.y - a.y) * u; cx.moveTo(mx - .06, my + .05); cx.lineTo(mx, my); cx.lineTo(mx + .06, my + .05); } cx.stroke();
    }]));
    // wings: folded at his sides, or swinging out when he flaps
    const fl = t.flap > .02 ? Math.min(1, t.flap * 2) : 0, wa = .06 + fl * (1.35 + Math.sin(tSec * 24) * .75) + Math.abs(Math.sin(tSec * 30)) * t.giggle * .2;
    [-1, 1].forEach(d => body.push([zOf(d * .5, .35, 0, by) + .06, () => {
      for (let j = 0; j <= 26; j++) {
        const u = j / 26, len = .86 + fl * .15, w = Math.sin(Math.PI * (.2 + u * .72));
        blob(d * (.43 + Math.sin(wa) * u * len), 0 + Math.cos(wa) * u * len + .02, -.04 - u * .1, .07 + .07 * w, .07 + .08 * w, .1 + .2 * w, by, 0, u < .5 ? ink2 : u < .75 ? `hsl(215,55%,${L - 14}%)` : `hsl(195,72%,${L - 7}%)`);
      }
      const len = .86 + fl * .15, dx = d * Math.sin(wa), dy = Math.cos(wa), nx = d * Math.cos(wa), ny = -Math.sin(wa), cb = Math.cos(by), nz = -nx * Math.sin(by);
      const at = (u, out, z) => touPr(d * .43 + dx * u * len + nx * out, .02 + dy * u * len + ny * out, -.04 - u * .1 + z, by);
      // loose feather tips at the end of the wing
      [-1, 0, 1].forEach(k => { for (let j = 0; j <= 7; j++) { const u = .8 + j * .035, p = at(u + (k ? 0 : .05), k * (.045 + fl * .05 * j / 7), -k * .07); ell(p.x, p.y, .055, .055, 0, `hsl(${k ? 200 : 190},75%,${L - 9 + (k ? 0 : 9)}%)`); } });
      // layered rows, on the face of the wing that points at us
      const row = (u, side) => {
        const w = .07 + .08 * Math.sin(Math.PI * (.2 + u * .72)), rz = .1 + .2 * Math.sin(Math.PI * (.2 + u * .72)), dip = .075;
        cx.strokeStyle = u < .45 ? 'rgba(165,155,215,.55)' : u < .7 ? 'rgba(140,190,255,.6)' : 'rgba(205,245,255,.65)'; cx.lineWidth = .016; cx.lineCap = 'round'; cx.beginPath();
        for (let q = -1; q < 1; q += side ? .5 : 1) {
          const a = side ? at(u, w * .9, q * rz * .68) : at(u, q * w * .62, (cb > 0 ? 1 : -1) * rz * .9), b = side ? at(u, w * .9, (q + .5) * rz * .68) : at(u, (q + 1) * w * .62, (cb > 0 ? 1 : -1) * rz * .9);
          cx.moveTo(a.x, a.y); const ddx = (dx * cb) * dip * 1.8, ddy = dy * dip * 1.8; cx.quadraticCurveTo((a.x + b.x) / 2 + ddx, (a.y + b.y) / 2 + ddy, b.x, b.y);
        } cx.stroke();
      };
      [.14, .28, .42, .56, .7, .84].forEach(u => row(u, nz > .45));
    }]));
    if (!t.fly) [-.18, .18].forEach(x => body.push([Math.cos(by) > -.2 ? .5 : -.5, () => { const p = touPr(x, 1.08, .12, by); cx.strokeStyle = `hsl(205,55%,${L}%)`; cx.lineCap = 'round'; cx.lineWidth = .075; [-.11, 0, .11].forEach(q => { const e = touPr(x + q, 1.22, .24, by); cx.beginPath(); cx.moveTo(p.x, p.y); cx.lineTo(e.x, e.y); cx.stroke(); ell(e.x, e.y + .035, .022, .035, 0, '#1b1530'); const mx = (p.x + e.x) / 2, my = (p.y + e.y) / 2; ell(mx, my, .026, .01, 0, 'rgba(255,255,255,.5)'); ell(mx + (e.x - mx) * .5, my + (e.y - my) * .5, .024, .009, 0, 'rgba(255,255,255,.4)'); }); }]));
    run(body);

    /* head: turns further than the body, nods, and can lean right up to the glass */
    const pit = touPit(), hk = touHeadK(), head = [];
    cx.translate(0, touHeadY()); cx.scale(hk, hk); cx.rotate(t.sleep * .12);
    for (let i = 0; i < 4; i++) head.push([-.2 + i * .01, () => { const z = .2 - i * .15, p = touPr(0, -.36 - t.crest * .12, z, yaw, pit); cx.save(); cx.translate(p.x, p.y); cx.rotate((-.1 - i * .12) * Math.sin(yaw) + (i - 1.5) * .34 * Math.cos(yaw)); ell(0, -.08 - t.crest * .1, .06 + t.crest * .035, .14 + t.crest * .18, 0, t.crest > .05 ? `hsl(${(t.hue + i * 45) % 360},85%,${L}%)` : ink); cx.restore(); }]);
    head.push([0, () => blob(0, 0, 0, .47, .44, .45, yaw, 0, ink, inkHi)]);
    head.push([.004, () => { const c = n ? 'rgba(130,125,180,.25)' : 'rgba(160,150,215,.42)'; scales([0, 0, 0], [.46, .43, .44], yaw, 0, [-.95, -.7], -3.1, 3.1, .42, .055, c); scales([0, 0, 0], [.46, .43, .44], yaw, 0, [-.42, -.14, .14, .42, .7], 1.35, 4.95, .36, .06, c); }]);
    head.push([zOf(0, .16, .15, yaw, pit) + .01, () => { fringe(1.02, .062, .1, `hsl(8,85%,${L - 4}%)`, yaw, pit); fringe(.86, .066, .1, `hsl(38,96%,${L - 2}%)`, yaw, pit); fringe(.68, .068, .1, `hsl(48,98%,${L + 6}%)`, yaw, pit); blob(0, .13, .15, .35, .29, .34, yaw, pit, n ? '#cbbf92' : '#ffe9a6', n ? '#e0d8b2' : '#fffbe6'); scales([0, .13, .15], [.34, .28, .33], yaw, pit, [.45, .75], -1.2, 1.2, .36, .045, 'rgba(225,170,60,.4)', .012); }]);
    // eyes and cheeks sit on the round surface, so they slide around the side as he turns
    [-1, 1].forEach(d => {
      const a = d * .72 + yaw, v = Math.cos(a), x = Math.sin(a) * .43, y = -.155 + .36 * Math.sin(pit) * v;
      if (v > .06) head.push([v * .4, () => {
        cx.save(); cx.translate(x, y); cx.scale(Math.min(1, v * 1.15), 1);
        ell(0, .003, .216, .225, 0, `hsl(28,92%,${L + 2}%)`); ell(0, 0, .2, .21, 0, `hsl(192,75%,${L}%)`); ell(-.02, -.03, .17, .17, 0, `hsl(188,80%,${L + 9}%)`);
        cx.strokeStyle = ink; cx.lineCap = 'round'; cx.lineWidth = .022; cx.beginPath(); [.5, .85, 1.2].forEach(q => { const a = -q, X = Math.cos(a) * d, Y = Math.sin(a); cx.moveTo(X * .2, Y * .2); cx.quadraticCurveTo(X * .23, Y * .225, X * .255, Y * .235 - .015); }); cx.stroke(); // lashes
        cx.strokeStyle = '#1b1530'; cx.lineCap = 'round'; cx.lineWidth = .05;
        if (t.sleep > .5) { cx.beginPath(); cx.arc(0, -.03, .11, Math.PI * .15, Math.PI * .85); cx.stroke(); }
        else if (t.giggle > .2 || t.dance > 0) { cx.beginPath(); cx.arc(0, .05, .11, Math.PI * 1.15, Math.PI * 1.85); cx.stroke(); }
        else { const o = Math.max(.08, 1 - t.blink); ell(0, 0, .15, .155 * o, 0, '#fff'); if (o > .3) { const px = t.lx * .045, py = t.ly * .045; ell(px, py, .115, .12, 0, '#5a3216'); ell(px, py + .03, .09, .08, 0, '#a8642a'); ell(px, py, .082, .088, 0, '#1b1530'); ell(px - .035, py - .042, .038, .04, 0, '#fff'); ell(px + .038, py + .045, .019, .019, 0, 'rgba(255,255,255,.85)'); ell(px + .045, py - .03, .011, .011, 0, 'rgba(255,255,255,.7)'); } }
        cx.restore();
      }]);
      const a2 = d * .95 + yaw, v2 = Math.cos(a2);
      if (v2 > .06) head.push([v2 * .38, () => ell(Math.sin(a2) * .42, .15 + .3 * Math.sin(pit) * v2, .1 * v2, .065, 0, `hsla(350,90%,70%,${.55 + t.giggle * .35})`)]);
    });
    // beak: two stacks of rounded slices, so it points out of the screen when he faces us
    head.push([zOf(0, .05, .6, yaw, pit) + (Math.cos(yaw) > 0 ? .3 : -.1), () => {
      const N = 30, fwd = Math.cos(yaw) >= 0, op = t.beak;
      const half = up => { for (let j = 0; j <= N; j++) { const s = (fwd ? j : N - j) / N, b = touBeakAt(s, up, op); blob(0, b.y, b.z, b.rw, b.rh, .055, yaw, pit, s > .86 ? ink : `hsl(${t.hue + (up ? 26 * Math.pow(1 - s, 2) : 6 * (1 - s))},94%,${L - (up ? 7 : 16) + Math.sin(s * 3.3) * (up ? 11 : 7)}%)`); } };
      { blob(0, .035, .3, .262, .245, .05, yaw, pit, ink); blob(0, .035, .315, .245, .225, .05, yaw, pit, `hsl(50,95%,${L + 6}%)`); } // rim where the beak meets the face
      if (op > .05) blob(0, .1, .36, .16, .05 + op * .13, .1, yaw, pit, '#7a2430');
      half(false);
      if (op > .05) for (let j = 0; j <= 10; j++) { const s = j / 10; blob(0, .1 + s * op * .12, .36 + s * .38, .1 * (1 - s * .3), .035, .04, yaw, pit, `hsl(350,100%,${L + 12 + s * 8}%)`); }
      half(true);
      if (fwd) { cx.strokeStyle = 'rgba(255,255,255,.42)'; cx.lineWidth = .05; cx.lineCap = cx.lineJoin = 'round'; cx.beginPath(); for (let j = 3; j <= 18; j++) { const b = touBeakAt(j / N, true, op), p = touPr(-.05, b.y - b.rh * .62, b.z, yaw, pit); cx.lineTo(p.x, p.y); } cx.stroke(); }
      if (fwd) {
        [-1, 1].forEach(d => {
          const side = .35 * Math.cos(yaw) - d * Math.sin(yaw); // how much this side of the beak faces us
          if (side > .55) { // little ridges along the bite line, and a nostril
            cx.strokeStyle = `hsla(${t.hue - 12},90%,${L - 26}%,.55)`; cx.lineWidth = .014; cx.beginPath();
            for (let j = 0; j < 7; j++) { const b = touBeakAt(.2 + j * .085, true, op), p = touPr(d * b.rw * .9, b.y + b.rh * .42, b.z, yaw, pit), q = touPr(d * b.rw * .97, b.y + b.rh * .12, b.z - .015, yaw, pit); cx.moveTo(p.x, p.y); cx.lineTo(q.x, q.y); } cx.stroke();
          }
          if (side > -.1) { const b = touBeakAt(.07, true, op), p = touPr(d * .11, b.y - b.rh * .72, b.z + .06, yaw, pit); ell(p.x, p.y, .02, .013, d * .4, `hsl(${t.hue - 14},80%,${L - 32}%)`); }
        });
        const b = touBeakAt(.93, true, op), p = touPr(-.02, b.y - b.rh * .4, b.z + .05, yaw, pit); ell(p.x - .012, p.y - .012, .026, .016, -.4, 'rgba(255,255,255,.55)'); // shine on the tip
      }
    }]);
    run(head);
    cx.restore();
    fruits.forEach(f => { if (f.t >= .5) drawFruit(f); });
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
    const top = [];
    for (let i = parts.length - 1; i >= 0; i--) {
      const q = parts[i]; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= .97; q.vy *= .97; q.life -= q.decay * dt;
      if (q.g) q.vy += q.g * dt; if (q.vr) q.rot += q.vr * dt; if (q.k === 'petal' || q.k === 'bub') q.x += Math.sin(tSec * 3 + q.r * 7) * .3 * dt;
      if (q.life <= 0) { parts.splice(i, 1); continue; }
      if (q.k) { top.push(q); continue; }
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
    for (let i = top.length - 1; i >= 0; i--) drawPart(top[i], L);
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]; s.s += (s.max - s.s) * .12 * dt; s.rot += s.vr * dt; s.life -= .008 * dt; s.y -= .25 * dt;
      if (s.life <= 0) { shapes.splice(i, 1); continue; }
      cx.save(); cx.translate(s.x, s.y); cx.rotate(s.rot);
      cx.fillStyle = `hsla(${s.hue},90%,${L - 5}%,${Math.min(1, s.life * 1.5) * .9 * glow})`; cx.shadowColor = `hsla(${s.hue},100%,${L}%,.8)`; cx.shadowBlur = 24;
      path(s.kind, s.s); cx.fill(); cx.restore(); cx.shadowBlur = 0;
    }
    // Idle sparkle so the screen still feels alive between touches.
    if (fxStyle() === 'glow' && Math.random() < .04 * dt) parts.push({ x: Math.random() * W, y: Math.random() * H, vx: 0, vy: -.2, r: 6 + Math.random() * 6, hue: bgHue + 120 + Math.random() * 60, life: 1, decay: .008 });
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
