/* Sprout Play mode: a full-screen color toy for little fingers.
   Nineteen scenes (sparkles, ball, sun, toucan, wolf, moose, bison, elephant, T. rex, bubbles, jellyfish, peekaboo, pond, fingerpaint,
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
    if (k === 'toucan') { cx.fillStyle = `hsla(168,50%,${night() ? 12 : 27}%,1)`; cx.fillRect(0, 0, W, H); return; }
    if (isCr()) return; // the wolf and moose scenes paint their own full backdrop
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
      else if (st === 'snow' || st === 'leaf' || st === 'dust') { if (i % 2) continue; crPuff(x, y, 1); }
      else if (st === 'conf') parts.push({ k: 'conf', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 2, g: .15, rot: Math.random() * 6.28, vr: r(-.25, .25), r: r(3, 6), hue: hue + r(-60, 60), life: 1, decay: r(.012, .02) });
      else if (st === 'spark') { for (let j = 0; j < 2 && parts.length < CAP; j++) { const b = Math.random() * 6.283, v = r(2.5, 6); parts.push({ k: 'spark', x, y, vx: Math.cos(b) * v, vy: Math.sin(b) * v, g: .06, r: r(1.5, 2.6), hue: [48, 55, 40, 60, 30][Math.floor(Math.random() * 5)], life: 1, decay: r(.018, .028) }); } }
      else if (st === 'party') parts.push({ k: Math.random() < .15 ? 'heart' : 'mini', sh: Math.random() < .6 ? 'star' : 'flower', x, y, vx: Math.cos(a) * s * .6, vy: Math.sin(a) * s * .6 - 1, g: -.01, rot: r(-1, 1), r: r(5, 9), hue: [340, 48, 190, 285, 25][Math.floor(Math.random() * 5)], life: 1, decay: r(.012, .018) });
      else parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, r: 4 + Math.random() * 6, hue: st === 'sun' ? r(32, 55) : hue + Math.random() * 40 - 20, life: 1, decay: .015 + Math.random() * .015 });
    }
  }
  function drawPart(q, L) {
    const a = Math.min(1, q.life * 1.5) * (night() ? .7 : 1);
    if (q.k === 'drop') { cx.fillStyle = `hsla(${q.hue},85%,${L + 15}%,${a})`; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.fill(); cx.fillStyle = `rgba(255,255,255,${a * .6})`; cx.beginPath(); cx.arc(q.x - q.r * .3, q.y - q.r * .3, q.r * .35, 0, 6.283); cx.fill(); }
    else if (q.k === 'bub') { cx.strokeStyle = `hsla(${q.hue},80%,${L + 20}%,${a})`; cx.lineWidth = 1.8; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.stroke(); cx.fillStyle = `rgba(255,255,255,${a * .7})`; cx.beginPath(); cx.arc(q.x - q.r * .35, q.y - q.r * .35, q.r * .22, 0, 6.283); cx.fill(); }
    else if (q.k === 'petal') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot); cx.fillStyle = `hsla(${q.hue},80%,${L + 8}%,${a})`; cx.beginPath(); cx.ellipse(0, 0, q.r, q.r * .5, 0, 0, 6.283); cx.fill(); cx.restore(); }
    else if (q.k === 'conf') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot); cx.scale(1, Math.cos(q.rot * 2)); cx.fillStyle = `hsla(${q.hue},85%,${L + 5}%,${a})`; cx.fillRect(-q.r, -q.r * .5, q.r * 2, q.r); cx.restore(); }
    else if (q.k === 'mini') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot); cx.fillStyle = `hsla(${q.hue},90%,${L + 6}%,${a})`; path(q.sh, q.r); cx.fill(); cx.restore(); }
    else if (q.k === 'heart') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot * .3); cx.fillStyle = `hsla(${q.hue},85%,${L + 8}%,${a})`; path('heart', q.r); cx.fill(); cx.restore(); }
    else if (q.k === 'spark') { cx.globalCompositeOperation = 'lighter'; cx.strokeStyle = `hsla(${q.hue},100%,${70 + q.life * 15}%,${a})`; cx.lineWidth = q.r; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(q.x, q.y); cx.lineTo(q.x - q.vx * 3, q.y - q.vy * 3); cx.stroke(); cx.globalCompositeOperation = 'source-over'; }
    else if (q.k === 'feather') { cx.save(); cx.translate(q.x, q.y); cx.rotate(Math.sin(q.rot * 3) * .9); cx.fillStyle = `hsla(${q.hue},85%,${L}%,${a})`; cx.beginPath(); cx.ellipse(0, 0, q.r, q.r * .34, 0, 0, 6.283); cx.fill(); cx.strokeStyle = `rgba(255,255,255,${a * .6})`; cx.lineWidth = 1.3; cx.beginPath(); cx.moveTo(-q.r * 1.3, 0); cx.lineTo(q.r * .7, 0); cx.stroke(); cx.restore(); }
    else if (q.k === 'snow') { cx.fillStyle = `rgba(255,255,255,${a * .95})`; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.fill(); }
    else if (q.k === 'lava') { cx.fillStyle = `hsla(${q.hue},100%,${night() ? 52 : 60}%,${a})`; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.fill(); cx.fillStyle = `rgba(255,250,200,${a * .7})`; cx.beginPath(); cx.arc(q.x - q.r * .2, q.y - q.r * .2, q.r * .4, 0, 6.283); cx.fill(); }
    else if (q.k === 'puff') { cx.fillStyle = `hsla(${q.hue},48%,${L + 14}%,${a * .55})`; cx.beginPath(); cx.arc(q.x, q.y, q.r * (1.9 - q.life), 0, 6.283); cx.fill(); }
    else if (q.k === 'leaf') { cx.save(); cx.translate(q.x, q.y); cx.rotate(q.rot); cx.scale(1, .45 + .55 * Math.abs(Math.cos(q.rot * 1.7))); cx.globalAlpha = a; mapleLeaf(q.r, `hsl(${q.hue},90%,${L - 4}%)`, `hsl(${q.hue - 6},80%,${L - 20}%)`); cx.restore(); }
    else if (q.k === 'zzz') { cx.fillStyle = `rgba(255,255,255,${a * .8})`; cx.font = `900 ${Math.max(10, q.r * (1.6 - q.life * .6))}px system-ui`; cx.textAlign = 'center'; cx.fillText('z', q.x, q.y); }
    else if (q.k === 'dirt') { cx.fillStyle = `hsla(28,45%,${night() ? 20 : 30}%,${a})`; cx.beginPath(); cx.arc(q.x, q.y, q.r, 0, 6.283); cx.fill(); }
  }
  function shape(x, y, hue) {
    // each friend pops shapes that fit his world; a heart shows up only now and then
    const own = { face: ['star', 'flower'], toucan: ['flower', 'star'], wolf: ['snowflake', 'paw', 'star'], moose: ['leaf', 'star', 'leaf'], bison: ['flower', 'star', 'hoof'], elephant: ['drop', 'flower', 'drop'], rex: ['dino', 'star', 'dino', 'leaf'] }[scene()];
    const kinds = own ? (Math.random() < .12 ? ['heart'] : own) : ['star', 'star', 'circle', 'circle', 'flower', 'flower', 'heart'];
    const kind = kinds[Math.floor(Math.random() * kinds.length)], hs = { star: [48, 40], flower: [335, 285, 25, 48], snowflake: [195, 210], paw: [265, 215], leaf: [12, 28, 44], hoof: [28, 40], drop: [192, 205], dino: [105, 28, 280] }[kind];
    if (own && hs) hue = hs[Math.floor(Math.random() * hs.length)];
    shapes.push({ x, y, hue, kind, s: 0, max: scene() === 'face' || scene() === 'toucan' || isCr() ? 26 + Math.random() * 14 : 46 + Math.random() * 30, rot: Math.random() * 6.28, vr: (Math.random() - .5) * .04, life: 1 });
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
    { k: 'wolf', ic: '🐺', name: 'Wolf', bg: 235, fx: 'snow' },
    { k: 'moose', ic: '🫎', name: 'Moose', bg: 30, fx: 'leaf' },
    { k: 'bison', ic: '🦬', name: 'Bison', bg: 40, fx: 'dust' },
    { k: 'elephant', ic: '🐘', name: 'Elephant', bg: 185, fx: 'dust' },
    { k: 'rex', ic: '🦖', name: 'T. rex', bg: 300, fx: 'dust' },
    { k: 'bubbles', ic: '🫧', name: 'Bubbles', bg: 200, fx: 'bubble' },
    { k: 'jelly', ic: '🪼', name: 'Jellyfish', bg: 212, fx: 'bubble' },
    { k: 'peek', ic: '🙈', name: 'Peekaboo', bg: 280, fx: 'party' },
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
    peekInit(); pondInit(); paint = []; fliesInit(); blocksInit(); bwInit(); gardenInit(); fishInit(); toucanInit(); crInit();
  }
  function setScene(i) {
    scIx = (i + SCENES.length) % SCENES.length;
    try { localStorage.setItem('play-scene', scene()); } catch (_) {}
    sceneInit();
    root.classList.toggle('pm-bright', isCr()); // darker buttons so they show up on snow and sky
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
    if (isCr()) crTap(p.x, p.y);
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
    if (isCr()) crMove(p);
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
    if (isCr()) crBloom();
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
    else if (isCr()) { updCr(dt); drawCr(); }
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
    if (z === 'tummy' || z === 'head') { if (tSec - tou.petAt > 1) { tou.petAt = tSec; tou.giggle = 1; if (shapes.length < 3) shape(p.x, p.y - 20, 340); } }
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
          for (let j = 0; j < 14 && parts.length < CAP; j++) parts.push({ k: j === 5 ? 'heart' : j % 2 ? 'mini' : 'bub', sh: pick(['star', 'flower']), x: tip.x, y: tip.y, vx: Math.sin(t.yaw) * 4 + rnd(-3, 3), vy: rnd(-4, .5), g: -.02, rot: rnd(-1, 1), r: rnd(7, 14), hue: j * 26, life: 1, decay: rnd(.008, .012) });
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
    const z = up ? s * .74 : s * .6, y = up ? -.1 - .1 * Math.sin(s * 2.2) + .25 * Math.pow(s, 2.5) : .07 + .03 * s - .06 * s * s, a = up ? -open * .42 : open * .42;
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
    // one feather mark, the same size and color everywhere; ang turns it to follow a wing
    const RIP = n ? 'rgba(190,185,235,.16)' : 'rgba(215,210,255,.26)';
    const mark = (x, y, k, ang) => { cx.save(); cx.translate(x, y); if (ang) cx.rotate(ang); cx.scale(k, 1); cx.beginPath(); cx.moveTo(-.045, -.018); cx.quadraticCurveTo(-.036, .032, 0, .034); cx.quadraticCurveTo(.036, .032, .045, -.018); cx.restore(); cx.strokeStyle = RIP; cx.lineWidth = .015; cx.lineCap = 'round'; cx.stroke(); };
    // staggered rows on a round surface (center c, radii q); marks fade out of view before they reach the edge
    const scales = (c, q, yw, pit, els, mid, cols, step) => els.forEach((el, i) => { for (let j = 0; j < cols + i % 2; j++) {
      const a = mid + (j - (cols + i % 2 - 1) / 2) * step, ce = Math.cos(el), nx = Math.sin(a) * ce, ny = Math.sin(el), nz = Math.cos(a) * ce, v = nz * Math.cos(yw) - nx * Math.sin(yw); if (v < .42) continue;
      const p = touPr(c[0] + q[0] * nx, c[1] + q[1] * ny, c[2] + q[2] * nz, yw, pit); mark(p.x, p.y, Math.min(1, .35 + v * .8), 0);
    } });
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
    body.push([.005, () => scales([0, .4, 0], [.54, .73, .49], by, 0, [-.2, .15, .5], Math.PI, 3, .5)]);
    body.push([zOf(0, .5, .2, by) + .01, () => { blob(0, .52, .19, .37 * g, .54, .35 * g, by, 0, n ? '#3a3654' : '#4f4870', n ? '#4b4668' : '#7a719f'); scales([0, .52, .19], [.36, .53, .34], by, 0, [-.25, .1, .45, .8], 0, 3, .55); }]);
    [[-.12, ink], [.12, ink], [0, `hsl(355,75%,${L - 8}%)`]].forEach(([x, col], i) => body.push([zOf(x, 1, -.45, by) + (i === 2 ? .02 : 0) - .03, () => {
      for (let j = 0; j <= 22; j++) { const u = j / 22; blob(x * (1 + u * .7), .85 + u * .72, -.34 - u * .3 - (i === 2 ? .04 : 0), .1 + u * .03, .1, .06, by, 0, col); }
      const bk = Math.cos(by) < 0 ? -.07 : .07, a = touPr(x * 1.25, 1.12, -.44 + bk, by), e = touPr(x * 1.7, 1.55, -.62 + bk, by), light = i === 2 ? 'rgba(255,190,170,.55)' : 'rgba(160,150,215,.5)';
      cx.strokeStyle = light; cx.lineCap = 'round'; cx.lineWidth = .016; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(e.x, e.y);
      for (let j = 1; j < 5; j++) { const u = j / 5, mx = a.x + (e.x - a.x) * u, my = a.y + (e.y - a.y) * u; cx.moveTo(mx - .042, my + .035); cx.lineTo(mx, my); cx.lineTo(mx + .042, my + .035); } cx.stroke();
    }]));
    // wings: folded at his sides, or swinging out when he flaps
    const fl = t.flap > .02 ? Math.min(1, t.flap * 2) : 0, wa = .06 + fl * (1.35 + Math.sin(tSec * 24) * .75) + Math.abs(Math.sin(tSec * 30)) * t.giggle * .2;
    [-1, 1].forEach(d => body.push([zOf(d * .5, .35, 0, by) + .06, () => {
      const len = .86 + fl * .15, dx = d * Math.sin(wa), dy = Math.cos(wa), nx = d * Math.cos(wa), ny = -Math.sin(wa), cb = Math.cos(by), sb = Math.sin(by);
      const at = (u, out, z) => touPr(d * .43 + dx * u * len + nx * out, .02 + dy * u * len + ny * out, -.04 - u * .1 + z, by), wid = u => .07 + .07 * Math.sin(Math.PI * (.2 + u * .72));
      [-1, 1, 0].forEach(k => { for (let j = 0; j <= 9; j++) { const u = .8 + j * .036, p = at(u + (k ? 0 : .05), k * (.045 + fl * .05 * j / 9), -k * .08); ell(p.x, p.y, .055, .055, 0, `hsl(${k ? 203 : 198},75%,${L - (k ? 12 : 4)}%)`); } }); // loose tips
      for (let j = 0; j <= 26; j++) {
        const u = j / 26, w = Math.sin(Math.PI * (.2 + u * .72));
        blob(d * .43 + dx * u * len, .02 + dy * u * len, -.04 - u * .1, .07 + .07 * w, .07 + .08 * w, .1 + .2 * w, by, 0, u < .5 ? ink2 : u < .75 ? `hsl(215,55%,${L - 14}%)` : `hsl(195,72%,${L - 7}%)`);
      }
      const ang = Math.atan2(-dx * cb, dy);
      [.2, .4, .62, .86].forEach((u, i) => {
        const w = wid(u), rz = .1 + .2 * Math.sin(Math.PI * (.2 + u * .72)), A = Math.sqrt(w * w * cb * cb + rz * rz * sb * sb), m = Math.max(1, Math.floor(A / .075) - i % 2), p = at(u, 0, 0);
        for (let q = 0; q < m; q++) { const o = (q - (m - 1) / 2) * .115; mark(p.x + Math.cos(ang) * o, p.y + Math.sin(ang) * o, 1, ang); }
      });
    }]));
    if (!t.fly) [-.18, .18].forEach(x => body.push([Math.cos(by) > -.2 ? .5 : -.5, () => { const p = touPr(x, 1.08, .12, by); cx.strokeStyle = `hsl(205,55%,${L}%)`; cx.lineCap = 'round'; cx.lineWidth = .075; [-.11, 0, .11].forEach(q => { const e = touPr(x + q, 1.22, .24, by); cx.beginPath(); cx.moveTo(p.x, p.y); cx.lineTo(e.x, e.y); cx.stroke(); ell(e.x, e.y + .035, .022, .035, 0, '#1b1530'); const mx = (p.x + e.x) / 2, my = (p.y + e.y) / 2; ell(mx, my, .026, .01, 0, 'rgba(255,255,255,.5)'); ell(mx + (e.x - mx) * .5, my + (e.y - my) * .5, .024, .009, 0, 'rgba(255,255,255,.4)'); }); }]));
    run(body);

    /* head: turns further than the body, nods, and can lean right up to the glass */
    const pit = touPit(), hk = touHeadK(), head = [];
    cx.translate(0, touHeadY()); cx.scale(hk, hk); cx.rotate(t.sleep * .12);
    for (let i = 0; i < 4; i++) head.push([-.2 + i * .01, () => { const z = .2 - i * .15, p = touPr(0, -.36 - t.crest * .12, z, yaw, pit); cx.save(); cx.translate(p.x, p.y); cx.rotate((-.1 - i * .12) * Math.sin(yaw) + (i - 1.5) * .34 * Math.cos(yaw)); ell(0, -.08 - t.crest * .1, .06 + t.crest * .035, .14 + t.crest * .18, 0, t.crest > .05 ? `hsl(${(t.hue + i * 45) % 360},85%,${L}%)` : ink); cx.restore(); }]);
    head.push([0, () => blob(0, 0, 0, .47, .44, .45, yaw, 0, ink, inkHi)]);
    head.push([.004, () => scales([0, 0, 0], [.46, .43, .44], yaw, 0, [-.4, 0, .4], Math.PI, 3, .5)]);
    head.push([zOf(0, .16, .15, yaw, pit) + .01, () => { fringe(1.02, .062, .1, `hsl(8,85%,${L - 4}%)`, yaw, pit); fringe(.86, .066, .1, `hsl(38,96%,${L - 2}%)`, yaw, pit); fringe(.68, .068, .1, `hsl(48,98%,${L + 6}%)`, yaw, pit); blob(0, .13, .14, .4, .3, .36, yaw, pit, n ? '#cbbf92' : '#ffe9a6', n ? '#e0d8b2' : '#fffbe6'); }]);
    // eyes and cheeks sit on the round surface, so they slide around the side as he turns
    [-1, 1].forEach(d => {
      const a = d * .72 + yaw, v = Math.cos(a), x = Math.sin(a) * .43, y = -.155 + .36 * Math.sin(pit) * v;
      if (v > .24) head.push([v * .4, () => {
        cx.save(); cx.translate(x, y); cx.scale(Math.min(1, (v - .22) * 1.6), Math.min(1, (v - .22) * 3.2)); // the far eye tucks away behind the beak
        ell(0, .003, .216, .225, 0, `hsl(28,92%,${L + 2}%)`); ell(0, 0, .2, .21, 0, `hsl(192,75%,${L}%)`); ell(-.02, -.03, .17, .17, 0, `hsl(188,80%,${L + 9}%)`);
        cx.strokeStyle = '#1b1530'; cx.lineCap = 'round'; cx.lineWidth = .05;
        if (t.sleep > .5) { cx.beginPath(); cx.arc(0, -.03, .11, Math.PI * .15, Math.PI * .85); cx.stroke(); }
        else if (t.giggle > .2 || t.dance > 0) { cx.beginPath(); cx.arc(0, .05, .11, Math.PI * 1.15, Math.PI * 1.85); cx.stroke(); }
        else { const o = Math.max(.08, 1 - t.blink); ell(0, 0, .15, .155 * o, 0, '#fff'); if (o > .3) { const px = t.lx * .045, py = t.ly * .045; ell(px, py, .115, .12, 0, '#5a3216'); ell(px, py + .03, .09, .08, 0, '#a8642a'); ell(px, py, .082, .088, 0, '#1b1530'); ell(px - .035, py - .042, .038, .04, 0, '#fff'); ell(px + .038, py + .045, .019, .019, 0, 'rgba(255,255,255,.85)'); ell(px + .045, py - .03, .011, .011, 0, 'rgba(255,255,255,.7)'); } }
        cx.restore();
      }]);
      const ca = d * (.92 + .24 * Math.abs(Math.sin(yaw))), cv = Math.cos(ca + yaw);
      if (cv > .05) head.push([v * .4 - .01 + .2, () => { // blush: a soft round glow resting on the cream part of his face
        const p = touPr(.385 * Math.sin(ca), .24, .14 + .35 * Math.cos(ca), yaw, pit), q = Math.min(1, .55 + cv * .5);
        const f = touPr(0, .13, .14, yaw, pit), fw = Math.hypot(.4 * Math.cos(yaw), .36 * Math.sin(yaw)) * f.k;
        cx.save(); cx.beginPath(); cx.ellipse(f.x, f.y, fw, .3 * f.k, 0, 0, TAU); cx.clip(); cx.translate(p.x, p.y); cx.scale(q, .82); const g2 = cx.createRadialGradient(0, 0, 0, 0, 0, .105), al = (n ? .5 : .62) + t.giggle * .3;
        g2.addColorStop(0, `hsla(352,92%,70%,${al})`); g2.addColorStop(.55, `hsla(352,92%,71%,${al * .8})`); g2.addColorStop(1, 'hsla(352,92%,72%,0)'); ell(0, 0, .105, .105, 0, g2); cx.restore();
      }]);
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
      const tipP = touBeakAt(1, true, op), tp = touPr(0, tipP.y, tipP.z, yaw, pit), b0 = touBeakAt(.07, true, op), bp = touPr(0, b0.y - b0.rh * .7, b0.z, yaw, pit), clear = Math.hypot(tp.x - bp.x, tp.y - bp.y) > .2 && (tp.y > bp.y || Math.abs(tp.x) > .3); // tip isn't covering the top of the beak
      if (fwd && clear) { cx.strokeStyle = 'rgba(255,255,255,.42)'; cx.lineWidth = .05; cx.lineCap = cx.lineJoin = 'round'; cx.beginPath(); for (let j = 3; j <= 18; j++) { const b = touBeakAt(j / N, true, op), p = touPr(-.05, b.y - b.rh * .62, b.z, yaw, pit); cx.lineTo(p.x, p.y); } cx.stroke(); }
      if (fwd) {
        [-1, 1].forEach(d => {
          const side = .35 * Math.cos(yaw) - d * Math.sin(yaw); // how much this side of the beak faces us
          if (side > .55) { // little ridges along the bite line, and a nostril
            cx.strokeStyle = `hsla(${t.hue - 12},90%,${L - 26}%,.55)`; cx.lineWidth = .014; cx.beginPath();
            for (let j = 0; j < 7; j++) { const b = touBeakAt(.2 + j * .085, true, op), p = touPr(d * b.rw * .9, b.y + b.rh * .42, b.z, yaw, pit), q = touPr(d * b.rw * .97, b.y + b.rh * .12, b.z - .015, yaw, pit); cx.moveTo(p.x, p.y); cx.lineTo(q.x, q.y); } cx.stroke();
          }
          if (side > -.1 && clear) { const b = touBeakAt(.07, true, op), p = touPr(d * .11, b.y - b.rh * .72, b.z + .06, yaw, pit); ell(p.x, p.y, .02, .013, d * .4, `hsl(${t.hue - 14},80%,${L - 32}%)`); }
        });
        const b = touBeakAt(.92, true, op), p = touPr(0, b.y - b.rh * .35, b.z, yaw, pit); ell(p.x - .012 * Math.cos(yaw), p.y, .022, .014, -.3, 'rgba(255,255,255,.5)'); // shine on the tip
      }
    }]);
    run(head);
    cx.restore();
    fruits.forEach(f => { if (f.t >= .5) drawFruit(f); });
  }


  /* --- wolf, moose, bison, elephant and T. rex: big friends built like the toucan (kinda-3D, they face us and turn to follow fingers) --- */
  // Wolf, on a snowy night: nose = howl (the northern lights glow). Head = ears wiggle. Tummy = giggles. Paws = hop, spin, tail wag.
  //   Anywhere else: a snowball he catches. Moose, by a fall lake: nose = big "mwaaah" and a bubble. Antlers = tips light up in a new color.
  //   Tummy = giggles. Hooves = stomp. Anywhere else: a snack grows and he munches it. Every 5th treat is a party, a whole hand makes them romp.
  // Bison, on the prairie: nose = rumbling snort and a little herd thunders by. Hooves = stomp, dust, and prairie dogs pop up (tap them too).
  // Elephant, at the watering hole: his trunk reaches for fingers and grabs treats. Trunk = trumpet, water spray, rainbow, flamingos take off.
  //   Feet = splashy stomp. Pond = fish jump.
  // T. rex, by a volcano: nose = roar, the volcano erupts and pterodactyls fly by. Feet = the ground shakes and eggs hatch (tap the eggs too).
  const MEATY = ['drum', 'drum', 'fishy', 'melon'];
  const FEAST = ['melon', 'banana', 'peanut', 'apple'];
  const GRAZE = ['corn', 'sunny', 'clover', 'apple'];
  const SNACKS = ['apple', 'leaf', 'lily', 'carrot'], GLOWS = [48, 340, 190, 285, 130, 20, 215];
  let cr = {}, treats = [], land = null;
  const isCr = () => scene() === 'wolf' || scene() === 'moose' || bisony() || phanty() || rexy(), wolfy = () => scene() === 'wolf', bisony = () => scene() === 'bison', phanty = () => scene() === 'elephant', rexy = () => scene() === 'rex';
  function crInit() {
    treats = []; land = null; parts = []; shapes = [];
    cr = { x: W / 2, y: H * .52, S: 100, yaw: 0, look: 0, spin: 0, near: 0, lx: 0, ly: 0, pit: 0, blink: 0, nb: 2, mouth: 0, talk: 0, giggle: 0, ears: 0, wag: 0, hop: 0, romp: 0, dance: 0, gulp: 0, party: 0, ate: 0, glow: 0, hueIx: 0, hue: 48, idle: 0, next: 6, sleep: 0, zz: 0, petAt: 0, bird: 0, herd: 0, herdDir: 1, dogs: [0, 0, 0], tkx: 0, tky: .75, dir: 1 };
  }
  const crHeadY = () => (bisony() ? .02 : phanty() ? -.28 : rexy() ? -.34 : -.4) + cr.sleep * .12 + cr.near * .1, crHeadK = () => 1 + cr.near * (wolfy() ? .35 : .25);
  const crSpin = () => { const u = 1 - cr.spin; return cr.spin > 0 ? u * u * (3 - 2 * u) * TAU : 0; };
  // howling (or mooing) tips the whole head back, then eases it down again
  const crPit = () => { const up = Math.min(1, cr.talk * 3, (1 - cr.talk) * 6); return (cr.ly * .22) * (1 - cr.sleep) + cr.sleep * .4 - (cr.talk > 0 ? up * (wolfy() ? .8 : .32) : 0); };
  function crSpot(x, y, z) { const p = touPr(x, y, z, cr.yaw + crSpin(), cr.pit), k = crHeadK(); return { x: cr.x + p.x * k * cr.S, y: cr.y + (crHeadY() + p.y * k) * cr.S }; }
  // the trunk: a bendy curve from his face to wherever the tip is reaching (in head units)
  function trunkAt(u) {
    const b = touPr(0, .13, .4, cr.yaw + crSpin(), cr.pit), x = cr.tkx, y = cr.tky, up = Math.max(0, Math.min(1, (b.y + .45 - y) / .7)), sd = x - b.x, v = 1 - u;
    const p1 = [b.x + sd * .12, b.y + .42 - up * .1], p2 = [x - sd * .05 + (Math.abs(sd) < .15 ? .1 : 0), y + .1 + up * .38];
    return { x: v * v * v * b.x + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * x, y: v * v * v * b.y + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * y };
  }
  const trunkTip = () => { const q = trunkAt(1), k = crHeadK() * cr.S; return { x: cr.x + q.x * k, y: cr.y + crHeadY() * cr.S + q.y * k }; };
  const crMouth = () => wolfy() ? crSpot(0, .24, .62) : bisony() ? crSpot(0, .42, .55) : phanty() ? crSpot(0, .42, .42) : rexy() ? crSpot(0, .24, .58) : crSpot(0, .5, .6);
  function crZone(x, y) {
    const a = (x - cr.x) / cr.S, b = (y - cr.y) / cr.S, n = wolfy() ? crSpot(0, .08, .7) : rexy() ? crSpot(0, .12, .66) : crSpot(0, .3, .7);
    if (phanty()) { for (const u of [.15, .4, .65, .9]) { const q = trunkAt(u), k = crHeadK() * cr.S; if (Math.hypot(cr.x + q.x * k - x, cr.y + crHeadY() * cr.S + q.y * k - y) < cr.S * .2) return 'nose'; } }
    else if (Math.hypot(n.x - x, n.y - y) < cr.S * (wolfy() ? .24 : .34)) return 'nose';
    if (scene() === 'moose' && Math.abs(a) < 1.25 && b < -.62 && b > -1.7) return 'antlers';
    if (Math.hypot(a, b - crHeadY()) < .6 || (Math.abs(a) < .65 && b < -.3 && b > -1.3)) return 'head';
    if (Math.hypot(a / .6, (b - .45) / .55) < 1) return 'tummy';
    if (Math.abs(a) < .75 && b > .7 && b < 1.5) return 'feet';
    return null;
  }
  function voice(steps, type, vol, cut, vib) { // one gliding note: steps are [seconds, pitch]
    const a = audio(); if (!a) return;
    const o = a.createOscillator(), g = a.createGain(), f = a.createBiquadFilter(), t = a.currentTime, end = steps[steps.length - 1][0];
    o.type = type; f.type = 'lowpass'; f.frequency.value = cut; o.frequency.setValueAtTime(steps[0][1], t);
    steps.slice(1).forEach(([s, hz]) => o.frequency.linearRampToValueAtTime(hz, t + s));
    if (vib) { const v = a.createOscillator(), vg = a.createGain(); v.frequency.value = 5.5; vg.gain.value = vib; v.connect(vg).connect(o.frequency); v.start(t); v.stop(t + end); }
    vol *= night() ? .5 : 1; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .08); g.gain.setValueAtTime(vol, t + end * .6); g.gain.exponentialRampToValueAtTime(.0001, t + end);
    o.connect(f).connect(g).connect(a.destination); o.start(t); o.stop(t + end + .05);
  }
  function crTalk() {
    if (cr.talk > .25) return; cr.talk = 1; cr.glow = 1;
    if (rexy()) {
      voice([[0, 130], [.18, 235], [.7, 205], [1.25, 95]], 'sawtooth', .19, 760, 16); voice([[0, 70], [.3, 105], [1.2, 50]], 'triangle', .16, 400, 9);
      if (!cr.herd) { cr.herd = .001; cr.herdDir = Math.random() < .5 ? -1 : 1; }
      return;
    }
    if (phanty()) {
      voice([[0, 330], [.12, 560], [.3, 640], [.75, 600], [1.05, 420]], 'sawtooth', .1, 1900, 14); if (sound) setTimeout(() => { if (open && phanty()) chord(); }, 900);
      if (!cr.herd) { cr.herd = .001; cr.herdDir = Math.random() < .5 ? -1 : 1; }
      return;
    }
    if (bisony()) {
      voice([[0, 95], [.15, 120], [.6, 88], [1.1, 58]], 'sawtooth', .2, 420, 4); const n = crSpot(0, .3, .62);
      for (let i = 0; i < 12; i++) { const d = i % 2 ? 1 : -1; parts.push({ k: 'puff', x: n.x + d * cr.S * .12, y: n.y, vx: d * rnd(1.5, 4.5), vy: rnd(-.6, 1.4), g: -.015, r: rnd(6, 13), hue: 38, life: 1, decay: rnd(.018, .028) }); }
      if (!cr.herd) { cr.herd = .001; cr.herdDir = Math.random() < .5 ? -1 : 1; if (sound) for (let i = 0; i < 14; i++) setTimeout(() => { if (open && bisony() && sound) tone(62 + (i % 3) * 9, .13, .12); }, 250 + i * 150); }
      return;
    }
    if (wolfy()) { voice([[0, 270], [.35, 500], [1.1, 520], [1.8, 300]], 'triangle', .13, 1600, 7); for (let i = 0; i < 6; i++) parts.push({ k: 'spark', x: cr.x + rnd(-1, 1) * W * .4, y: H * rnd(.05, .22), vx: rnd(-1.5, 1.5), vy: rnd(.3, 1.4), g: .01, r: 2.2, hue: pick([150, 190, 280, 50]), life: 1, decay: .011 }); }
    else { voice([[0, 125], [.2, 175], [.55, 165], [.9, 105]], 'sawtooth', .12, 620, 3); const n = crSpot(0, .3, .75); for (let i = 0; i < 5; i++) parts.push({ k: 'bub', x: n.x + rnd(-14, 14), y: n.y, vx: rnd(-1.4, 1.4), vy: rnd(-2.6, -.8), g: -.02, r: rnd(7, 17), hue: rnd(170, 320), life: 1, decay: .008 }); }
  }
  function dogSpots() { const S = Math.min(W * .33, H * .2), fl = H * .52 + S * 1.12; if (rexy()) return [[W * .15, fl + S * .72], [W * .86, fl + S * .62], [W * .7, fl + S * 1.4]].map(([x, y]) => ({ x, y, s: S * .4 })); if (phanty()) return [[W * .18, H - (H - fl) * .36], [W * .8, H - (H - fl) * .42], [W * .62, H - (H - fl) * .16]].map(([x, y]) => ({ x, y, s: S * .42 })); return [[W * .13, fl + S * .62], [W * .87, fl + S * .5], [W * .74, fl + S * 1.35]].map(([x, y]) => ({ x, y, s: S * .36 })); }
  function popDog(i) { cr.dogs[i] = 1; if (phanty()) { const q = dogSpots()[i]; crPuff(q.x, q.y, 6); blip(i + 3); return; } if (sound) [0, 90].forEach(ms => setTimeout(() => { if (sound) tone(1150 + i * 140, .05, .1); }, ms)); }
  function crPuff(x, y, n) { // snow or fall leaves, whichever world we're in
    for (let i = 0; i < n && parts.length < CAP; i++) parts.push(phanty() ? { k: 'drop', x, y, vx: rnd(-2.6, 2.6), vy: rnd(-5, -1), g: .2, r: rnd(3, 6), hue: rnd(188, 205), life: 1, decay: rnd(.016, .026) } : bisony() || rexy() ? { k: 'puff', x, y, vx: rnd(-2.8, 2.8), vy: rnd(-1.8, .1), g: -.008, r: rnd(5, 12), hue: rnd(32, 44), life: 1, decay: rnd(.014, .024) } : wolfy()
      ? { k: 'snow', x, y, vx: rnd(-2.6, 2.6), vy: rnd(-3.4, .4), g: .06, r: rnd(2.5, 6), hue: 205, life: 1, decay: rnd(.012, .02) }
      : { k: 'leaf', x, y, vx: rnd(-2.8, 2.8), vy: rnd(-3.4, 0), g: .045, rot: rnd(0, TAU), vr: rnd(-.09, .09), r: rnd(7, 12), hue: pick([8, 22, 38, 48]), life: 1, decay: rnd(.007, .011) });
  }
  function crWake() { const t = cr; t.idle = 0; t.next = 6; if (t.sleep > .5) { t.ears = 1; t.hop = 1; } t.sleep = 0; }
  function crTap(x, y) {
    const t = cr; crWake();
    if (bisony() || phanty() || rexy()) { const i = dogSpots().findIndex(q => Math.hypot(q.x - x, q.y - q.s * .5 - y) < q.s); if (i >= 0) return popDog(i); }
    const z = crZone(x, y);
    if (z === 'nose') crTalk();
    else if (z === 'antlers') { t.hueIx = (t.hueIx + 1) % GLOWS.length; t.glow = 1; t.bird = t.bird || .001; blip(t.hueIx + 1); if (sound) setTimeout(() => blip(t.hueIx + 3), 110); }
    else if (z === 'head') { t.ears = 1; t.near = 1; crPuff(x, y, 3); }
    else if (z === 'tummy') { t.giggle = 1; t.wag = 1; shape(x, y - 20, 340); }
    else if (z === 'feet') { t.hop = 1; t.spin = wolfy() ? 1 : t.spin; t.wag = 1; t.stomp = 1; if (phanty()) { voice([[0, 80], [.25, 45]], 'sine', .3, 300, 0); [0, 1, 2].forEach(i => setTimeout(() => { if (open && phanty()) popDog(i); }, 200 + i * 180)); } if (bisony() || rexy()) { voice([[0, 70], [.25, 40]], 'sine', .3, 300, 0); [0, 1, 2].forEach(i => setTimeout(() => { if (open && (bisony() || rexy())) popDog(i); }, 250 + i * 160)); } crPuff(t.x, t.y + t.S * 1.1, 8); }
    else addTreat(x, y);
  }
  function addTreat(x, y) { if (treats.length < 5) treats.push({ x, y, x0: x, y0: y, t: 0, k: wolfy() ? 'ball' : pick(rexy() ? MEATY : phanty() ? FEAST : bisony() ? GRAZE : SNACKS), rot: rnd(-.4, .4), s: M() * .062 }); }
  function crMove(p) {
    const z = crZone(p.x, p.y); crWake();
    if (z === 'tummy' || z === 'head') { if (tSec - cr.petAt > 1) { cr.petAt = tSec; cr.giggle = 1; cr.wag = 1; if (shapes.length < 3) shape(p.x, p.y - 20, 340); } }
    else if (!z && (p.fr = (p.fr || 0) + Math.hypot(p.vx, p.vy)) > 170) { p.fr = 0; addTreat(p.x, p.y); }
  }
  function crBloom() { crWake(); if (!cr.romp) { cr.romp = .001; cr.glow = 1; cr.hueIx = (cr.hueIx + 1) % GLOWS.length; crTalk(); crPuff(cr.x, cr.y + cr.S, 12); } }
  function updCr(dt) {
    const t = cr, wolf = wolfy(), dec = (k, r) => { t[k] = Math.max(0, t[k] - r * dt); }, px = W / 2, py = H * .52; let sc = 1, land1 = false;
    t.S = Math.min(W * .33, H * .2);
    if (t.romp > 0) { // a bounding lap around the clearing
      const was = t.hopN || 0; t.romp += dt / 60 / 3.6;
      if (t.romp >= 1) { t.romp = 0; t.hop = .6; t.look = 0; t.hopN = 0; }
      else {
        const u = t.romp * t.romp * (3 - 2 * t.romp), a = u * TAU * 2, w = Math.min(1, Math.sin(u * Math.PI) * 1.6), hops = t.romp * (wolf ? 9 : 6);
        t.x = px + Math.sin(a) * W * .24 * w; t.dir = Math.cos(a) >= 0 ? 1 : -1; sc = 1 - .26 * w * (.5 + .5 * Math.sin(a / 2) ** 2);
        t.gy = py + t.S * 1.12 * (1 - sc); // feet stay on the ground as he gets smaller
        t.y = t.gy - Math.abs(Math.sin(hops * Math.PI)) * t.S * (wolf ? .5 : .32) * w; t.hopN = Math.floor(hops); if (t.hopN !== was) land1 = true; t.wag = 1;
      }
    }
    if (!t.romp) { t.gy = py; t.x = px + (t.dance > 0 ? Math.sin(tSec * 7) * t.S * .1 : 0); t.y = py - Math.sin(t.hop * Math.PI) * t.S * (wolf ? .35 : .22) - (t.dance > 0 ? Math.abs(Math.sin(tSec * 7)) * t.S * .1 : 0); if (t.hop > 0 && t.hop - .035 * dt <= 0) land1 = true; }
    t.S *= sc; if (land1) crPuff(t.x, t.y + t.S * 1.12, wolf ? 5 : 8);
    dec('talk', wolf ? 1 / 120 : phanty() || rexy() ? 1 / 110 : 1 / 65); dec('giggle', .014); dec('ears', .013); dec('wag', .006); dec('hop', .035); dec('dance', 1 / 160); dec('gulp', .026); dec('party', .012); dec('blink', .12); dec('spin', 1 / 55); dec('near', .012); dec('glow', .0035);
    if (t.herd > 0) { t.herd += dt / 60 / 4.5; if (t.herd >= 1) t.herd = 0; }
    t.dogs = t.dogs.map(v => Math.max(0, v - dt / 60 / 2.4));
    if ((bisony() || phanty() || rexy()) && Math.random() < .003 * dt) t.dogs[Math.floor(Math.random() * 3)] = 1;
    if (t.bird > 0) { t.bird += dt / 60 / 3; if (t.bird >= 1) t.bird = 0; }
    t.nb -= dt / 60; if (t.nb <= 0) { t.blink = 1; t.nb = rnd(2, 5); }
    if (t.dance > 0) t.hue = (t.hue + 5 * dt) % 360; else t.hue = (t.hue + ((((GLOWS[t.hueIx] - t.hue) % 360) + 540) % 360 - 180) * .12 * dt + 360) % 360;
    // look at the nearest finger, or the next treat
    let tx = null, ty = 0;
    if (ptrs.size) { let bd = 1e9; ptrs.forEach(p => { const d = Math.hypot(p.x - t.x, p.y - t.y); if (d < bd) { bd = d; tx = p.x; ty = p.y; } }); }
    else if (treats.length) { tx = treats[0].x; ty = treats[0].y; }
    let lx = Math.sin(t.look), ly = Math.sin(tSec * .7) * .2, yw = t.look * .8 + Math.sin(tSec * .6) * .12;
    if (tx != null) { const ex = tx - t.x, ey = ty - (t.y - t.S * .4), d = Math.hypot(ex, ey), m = Math.min(1, d / t.S) / (d || 1); lx = ex * m; ly = ey * m; yw = Math.max(-1.1, Math.min(1.1, ex / t.S * .75)); }
    if (t.romp) yw = t.dir * 1.1; else if (t.sleep > .3) yw = .2;
    t.lx += (lx - t.lx) * Math.min(1, .2 * dt); t.ly += (ly - t.ly) * Math.min(1, .2 * dt); t.yaw += (yw - t.yaw) * Math.min(1, .12 * dt); t.pit += (crPit() - t.pit) * Math.min(1, .2 * dt);
    if (rexy() && (t.talk > .2 || t.dance > 0)) { const v = volc(); if (parts.length < CAP - 80) for (let i = 0; i < 2; i++) parts.push(i ? { k: 'spark', x: v.x + rnd(-8, 8), y: v.y, vx: rnd(-3, 3), vy: rnd(-8, -4), g: .16, r: rnd(2.5, 4), hue: rnd(12, 50), life: 1, decay: rnd(.012, .018) } : { k: 'lava', x: v.x + rnd(-7, 7), y: v.y, vx: rnd(-2.6, 2.6), vy: rnd(-7.5, -4), g: .17, r: rnd(3, 7), hue: t.dance > 0 ? rnd(0, 360) : rnd(8, 46), life: 1, decay: rnd(.011, .017) }); }
    if (phanty()) { // where the trunk wants to go: up to trumpet, out to a finger or a treat, or just swinging
      const k = crHeadK() * t.S, b = touPr(0, .13, .4, t.yaw + crSpin(), t.pit); let gx = b.x + Math.sin(tSec * 1.3) * .1 + (t.giggle > 0 ? Math.sin(tSec * 16) * .12 : 0), gy = b.y + .72, sp = .12;
      if (t.sleep > .3) gy = b.y + .66;
      else if (t.talk > .12) { gx = b.x + (t.yaw >= 0 ? .42 : -.42); gy = b.y - .72; }
      else if (t.dance > 0) { gx = b.x + Math.sin(tSec * 7) * .55; gy = b.y - .2 + Math.cos(tSec * 14) * .12; }
      else if (tx != null) { const ex = (tx - t.x) / k - b.x, ey = (ty - t.y - crHeadY() * t.S) / k - b.y, d = Math.hypot(ex, ey) || 1, m = Math.min(1.02, Math.max(.3, d)) / d; gx = b.x + ex * m; gy = b.y + ey * m; sp = .22; }
      t.tkx += (gx - t.tkx) * Math.min(1, sp * dt); t.tky += (gy - t.tky) * Math.min(1, sp * dt);
      if (t.talk > .2 && t.talk < .88) { const q = trunkTip(), d = t.tkx >= b.x ? 1 : -1; for (let i = 0; i < 2 && parts.length < CAP - 60; i++) parts.push({ k: Math.random() < .12 ? 'bub' : 'drop', x: q.x, y: q.y, vx: rnd(-3.4, 3.4) + d * .8, vy: rnd(-7.5, -4), g: .2, r: rnd(2.5, 6), hue: rnd(185, 208), life: 1, decay: rnd(.012, .018) }); }
    }
    let want = 0; const tip = crMouth();
    for (let i = treats.length - 1; i >= 0; i--) {
      const f = treats[i]; f.t += dt / 60; const u = Math.max(0, (f.t - .45) / .75);
      if (u > 0) { const e = Math.min(1, u * u * (3 - 2 * Math.min(1, u))); f.x = f.x0 + (tip.x - f.x0) * e; f.y = f.y0 + (tip.y - f.y0) * e - Math.sin(e * Math.PI) * H * .1; f.rot += .12 * dt; if (u > .35) want = 1; }
      if (u >= 1) {
        treats.splice(i, 1); t.gulp = 1; t.wag = 1; t.ate++; crPuff(tip.x, tip.y, wolf ? 9 : 4); blip(t.ate);
        if (t.ate % 5 === 0) { // party: stars and shapes everywhere, and a dance
          t.party = 1; t.dance = 1; t.glow = 1;
          for (let j = 0; j < 12 && parts.length < CAP; j++) parts.push({ k: j === 5 ? 'heart' : j % 2 ? 'mini' : 'bub', sh: pick(wolf ? ['snowflake', 'star', 'paw'] : rexy() ? ['dino', 'star'] : phanty() ? ['drop', 'flower', 'star'] : bisony() ? ['flower', 'star'] : ['leaf', 'star']), x: tip.x, y: tip.y, vx: rnd(-4, 4), vy: rnd(-5, -.5), g: -.01, rot: rnd(-1, 1), r: rnd(8, 14), hue: j * 30, life: 1, decay: rnd(.008, .012) });
          chord();
        }
      }
    }
    const chew = t.gulp > 0 && !wolf ? Math.abs(Math.sin(t.gulp * 14)) * .45 : 0;
    const open = Math.max(want, chew, t.party > .3 ? 1 : 0, t.talk > .12 && t.talk < .93 ? .8 : 0, t.giggle > .2 || t.dance > 0 ? .6 + Math.sin(tSec * 18) * .12 : 0);
    t.mouth += (open - t.mouth) * Math.min(1, .3 * dt);
    if (ptrs.size || treats.length || t.romp) t.idle = 0; else t.idle += dt / 60;
    if (t.idle > 30) {
      t.sleep = Math.min(1, t.sleep + .01 * dt); t.zz -= dt / 60;
      if (t.sleep >= 1 && t.zz <= 0) { t.zz = 1.3; parts.push({ k: 'zzz', x: t.x + t.S * .4, y: t.y - t.S, vx: .7, vy: -1.1, g: -.012, r: t.S * .2, hue: 200, life: 1, decay: .007 }); }
    } else if (t.idle > t.next) { t.next = t.idle + rnd(5, 8); pick([() => { t.hop = 1; t.wag = 1; }, () => { t.ears = 1; }, () => { t.wag = 1; t.giggle = .7; }, () => { t.look = t.look ? 0 : pick([-1, 1]); }, () => { t.dance = .6; }, () => { t.glow = 1; }, () => { t.look = 0; t.near = 1; }, () => { t.bird = t.bird || .001; t.ears = 1; }])(); }
    if (parts.length < 200 && Math.random() < .03 * dt && scene() === 'moose') parts.push({ k: 'leaf', x: rnd(0, W), y: -10, vx: rnd(-.8, .8), vy: .8, g: .016, rot: rnd(0, TAU), vr: rnd(-.03, .03), r: rnd(6, 10), hue: pick([8, 22, 38, 48]), life: 1.6, decay: .004 });
  }

  /* the two worlds: the still parts are painted once and reused, so phones stay cool */
  function pine(c, x, y, h, col, cap) {
    c.fillStyle = col; c.fillRect(x - h * .03, y - h * .1, h * .06, h * .12);
    for (let i = 0; i < 4; i++) { const yy = y - h * (.08 + i * .2), w = h * (.27 - i * .055), t = yy - h * .36; c.fillStyle = col; c.beginPath(); c.moveTo(x, t); c.quadraticCurveTo(x + w * .35, yy - h * .1, x + w, yy); c.quadraticCurveTo(x, yy + h * .05, x - w, yy); c.quadraticCurveTo(x - w * .35, yy - h * .1, x, t); c.fill();
      if (cap) { c.fillStyle = cap; c.beginPath(); c.moveTo(x, t); c.quadraticCurveTo(x + w * .3, yy - h * .13, x + w * .62, yy - h * .075); c.quadraticCurveTo(x + w * .2, yy - h * .12, x, yy - h * .1); c.quadraticCurveTo(x - w * .25, yy - h * .15, x - w * .5, yy - h * .095); c.quadraticCurveTo(x - w * .25, yy - h * .14, x, t); c.fill(); } }
  }
  function ridge(c, y, amp, seed, col, snow) { // a row of peaks, each lit on one side
    const n = 5, pts = []; for (let i = 0; i <= n * 2; i++) pts.push([W * (i / (n * 2) * 1.2 - .1), y - (i % 2 ? amp * (.6 + .4 * Math.abs(Math.sin(i * 2.3 + seed))) : amp * .12 * Math.sin(i + seed))]);
    c.fillStyle = col; c.beginPath(); c.moveTo(-W * .1, H); pts.forEach(p => c.lineTo(p[0], p[1])); c.lineTo(W * 1.1, H); c.fill();
    for (let i = 1; i < pts.length - 1; i += 2) { const [x, t] = pts[i], [rx, ry] = pts[i + 1], [qx, qy] = pts[i - 1], on = (ax, ay, u) => [x + (ax - x) * u, t + (ay - t) * u];
      c.fillStyle = 'rgba(0,0,30,.13)'; c.beginPath(); c.moveTo(x, t); c.lineTo(rx, ry); c.lineTo(x + (rx - x) * .15, ry + amp * .1); c.fill();
      if (snow) { const a = on(qx, qy, .4), b = on(rx, ry, .4), w = b[0] - a[0], d = amp * .13; c.fillStyle = snow; c.beginPath(); c.moveTo(x, t); c.lineTo(b[0], b[1]); c.lineTo(a[0] + w * .78, b[1] - d); c.lineTo(a[0] + w * .6, b[1] + d * .5); c.lineTo(a[0] + w * .42, b[1] - d * .8); c.lineTo(a[0] + w * .22, b[1] + d * .3); c.lineTo(a[0], a[1]); c.fill(); } }
  }
  // dinosaur valley: a sunset sky, a purple volcano, palms and nests
  const volc = () => ({ x: W * .77, y: H * .272 });
  function paintDino(c, { n, S, fl, m, rs, grad, dot }) {
    c.fillStyle = grad(0, H * .48, n ? '#160f38' : '#5a45b8', n ? '#432458' : '#d765a8', n ? '#7a3f4a' : '#ffc583'); c.fillRect(0, 0, W, H);
    const sx = W * .24, sy = H * .2, sr = m * .1, g = c.createRadialGradient(sx, sy, sr * .5, sx, sy, sr * 3.6); g.addColorStop(0, n ? 'rgba(255,190,130,.35)' : 'rgba(255,240,170,.75)'); g.addColorStop(1, 'rgba(255,200,140,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H); dot(sx, sy, sr, n ? '#d99a62' : '#ffe9a0');
    ridge(c, H * .455, H * .08, 2, n ? '#3b2757' : '#9a5fb5');
    const v = volc(), w = m * .1, bw = m * .58, by = H * .48; c.fillStyle = n ? '#36244f' : '#6a4596'; c.beginPath(); c.moveTo(v.x - bw, by); c.quadraticCurveTo(v.x - w * 2, v.y + H * .07, v.x - w, v.y); c.quadraticCurveTo(v.x, v.y + H * .012, v.x + w, v.y); c.quadraticCurveTo(v.x + w * 2, v.y + H * .07, v.x + bw, by); c.fill();
    c.fillStyle = n ? 'rgba(15,5,35,.35)' : 'rgba(55,25,100,.32)'; c.beginPath(); c.moveTo(v.x + w * .3, v.y + 4); c.quadraticCurveTo(v.x + w * .9, v.y + H * .1, v.x + bw * .35, by); c.lineTo(v.x + bw, by); c.quadraticCurveTo(v.x + w * 2, v.y + H * .07, v.x + w, v.y); c.fill();
    for (let i = 0; i < 16; i++) dot(W * i / 15, H * .485 + rs(i) * 6, m * (.05 + rs(i + 3) * .035), `hsl(${166 + rs(i + 6) * 12},${n ? 38 : 48}%,${(n ? 12 : 21) + rs(i + 9) * 6}%)`);
    c.fillStyle = grad(H * .47, H * .62, n ? '#174238' : '#1f7263', n ? '#10302b' : '#14534b'); c.beginPath(); c.moveTo(0, H * .5); c.quadraticCurveTo(W * .4, H * .475, W, H * .5); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    const palm = (x, y, h, k) => { c.strokeStyle = n ? '#45302a' : '#8a5a3c'; c.lineCap = 'round'; const tx = x + h * .16 * k, ty = y - h; for (let j = 0; j <= 16; j++) { const u = j / 16, X = x + h * .16 * k * u * u, Y = y - h * u; dot(X, Y, h * (.052 - u * .02), j % 2 ? (n ? '#45302a' : '#8a5a3c') : (n ? '#54392f' : '#a56f4a')); }
      for (let i = 0; i < 9; i++) { const a = -Math.PI * (.02 + i * .12), L = h * .46, ex = tx + Math.cos(a) * L, ey = ty + Math.sin(a) * L * .55 + L * .32; c.fillStyle = `hsl(${135 + i % 3 * 10},${n ? 38 : 52}%,${(n ? 20 : 34) + i % 2 * 7}%)`; c.beginPath(); c.moveTo(tx, ty); c.quadraticCurveTo((tx + ex) / 2, Math.min(ty, ey) - L * .28, ex, ey); c.quadraticCurveTo((tx + ex) / 2, Math.min(ty, ey) - L * .02, tx, ty); c.fill(); } };
    palm(W * .05, fl + S * .04, H * .3, 1); palm(W * .96, fl + S * .06, H * .25, -1);
    c.fillStyle = grad(fl - S * .3, H, n ? '#6a6238' : '#e3d06a', n ? '#4a5a34' : '#a3bf55', n ? '#263f2c' : '#4b9350'); c.beginPath(); c.moveTo(0, fl); c.bezierCurveTo(W * .25, fl - S * .3, W * .72, fl - S * .26, W, fl + S * .02); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    const fern = (x, y, h) => { c.lineCap = 'round'; for (let i = -3; i <= 3; i++) { const a = -Math.PI / 2 + i * .38, ex = x + Math.cos(a) * h, ey = y + Math.sin(a) * h * (1 - Math.abs(i) * .06); c.fillStyle = `hsl(${128 + i * 6},${n ? 36 : 52}%,${(n ? 21 : 36) + (i % 2 ? 6 : 0)}%)`; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + (ex - x) * .4 - h * .1, y + (ey - y) * .7, ex, ey); c.quadraticCurveTo(x + (ex - x) * .5 + h * .1, y + (ey - y) * .5, x, y); c.fill(); } };
    [[.02, .5, .5], [.98, .42, .5], [.3, 1.75, .38], [.95, 1.7, .5], [.03, 1.75, .5], [.5, .55, .2], [.36, 1.0, .22], [.6, .85, .2]].forEach(([x, y, h]) => fern(W * x, fl + S * y, S * h));
    c.fillStyle = n ? 'rgba(60,45,25,.4)' : 'rgba(150,115,50,.38)'; [[.42, .72, .1], [.5, 1.05, -.1], [.44, 1.4, .1], [.52, 1.75, -.1]].forEach(([x, y, a]) => { c.save(); c.translate(W * x, fl + S * y); c.rotate(a); const q = S * .13; [-.55, 0, .55].forEach(b => { c.beginPath(); c.ellipse(Math.sin(b) * q * .8, -Math.cos(b) * q * .7, q * .2, q * .55, b, 0, TAU); c.fill(); }); c.beginPath(); c.ellipse(0, q * .1, q * .42, q * .36, 0, 0, TAU); c.fill(); c.restore(); }); // three-toed tracks
    dogSpots().forEach(d => { c.fillStyle = n ? '#5a4226' : '#b98545'; c.beginPath(); c.ellipse(d.x, d.y, d.s * .72, d.s * .26, 0, 0, TAU); c.fill(); });
  }
  function drawDino() {
    const n = night(), m = M(), v = volc(), g0 = Math.min(1, cr.glow * 1.5), H0 = H * .2;
    for (let i = 0; i < 5; i++) { const u = (tSec * .07 + i / 5) % 1; cx.fillStyle = `rgba(${n ? '120,95,135' : '255,225,235'},${(1 - u) * .38})`; cx.beginPath(); cx.arc(v.x + Math.sin(u * 5 + i) * m * .03 + u * m * .07, v.y - u * H * .17, m * (.03 + u * .07), 0, TAU); cx.fill(); } // smoke
    const gl = cx.createRadialGradient(v.x, v.y, 0, v.x, v.y, m * (.14 + g0 * .26)); gl.addColorStop(0, `rgba(255,170,60,${.45 + g0 * .45})`); gl.addColorStop(1, 'rgba(255,90,40,0)'); cx.fillStyle = gl; cx.beginPath(); cx.arc(v.x, v.y, m * (.14 + g0 * .26), 0, TAU); cx.fill();
    // lava: one connected pool that spills over the rim in three streams, and runs further when he roars
    const lw = m * .1, reach = .32 + g0 * .68, lava = (k, dy, col) => {
      const T = [[.62, 1.75, .6], [.03, .3, .68], [-.62, -1.5, .52]].map(([a, b, q], i) => ({ x: v.x + lw * (a + (b - a) * reach), y: v.y + H0 * q * reach * (k < 1 ? .95 : 1) + Math.sin(tSec * 1.7 + i * 2) * 2, r: lw * (.17 + .03 * Math.sin(tSec * 2.3 + i)) * k }));
      const V = [[.98, .0], [.34, .1], [-.3, .1], [-.98, .0]].map(([a, d]) => [v.x + lw * a * (k < 1 ? .86 : 1), v.y + H * (.004 + d * (.13 + g0 * .1)) * (k < 1 ? .55 : 1) + dy]);
      cx.fillStyle = col; cx.beginPath(); cx.moveTo(V[3][0], V[3][1]); cx.quadraticCurveTo(v.x, v.y - H * .013 * k + dy, V[0][0], V[0][1]);
      T.forEach((q, i) => { const a = V[i], b = V[i + 1], my = u => a[1] + (q.y - a[1]) * u, top = (a[0] + b[0]) / 2, mid = top + (q.x - top) * .45;
        cx.bezierCurveTo(a[0] - (a[0] - mid) * .55, my(.12), mid + q.r * 1.25, my(.45), q.x + q.r, q.y - q.r * .4); cx.bezierCurveTo(q.x + q.r, q.y + q.r, q.x - q.r, q.y + q.r, q.x - q.r, q.y - q.r * .4); cx.bezierCurveTo(mid - q.r * 1.25, my(.45), b[0] + (mid - b[0]) * .55, my(.12), b[0], b[1]); });
      cx.closePath(); cx.fill();
    };
    const lg = (a, b) => { const g = cx.createLinearGradient(0, v.y, 0, v.y + H0 * .85 * reach); g.addColorStop(0, a); g.addColorStop(1, b); return g; };
    lava(1, 0, lg(n ? '#e8651c' : '#ff8a24', n ? '#c23214' : '#f2431c')); lava(.5, H * .0015, lg(n ? '#f7c648' : '#ffe066', n ? '#ee8a26' : '#ffa62e'));
    if (cr.herd > 0) for (let i = 0; i < 4; i++) { // pterodactyls
      const d = cr.herdDir, q = m * (.075 + (i % 2) * .02), x = W * .5 + d * W * ((cr.herd * 2.3 - .7) - i * .19), y = H * (.12 + (i * 37 % 100) / 1000) + Math.sin(tSec * 2 + i * 2) * 8, f = Math.sin(tSec * 7 + i * 1.3), A = `hsl(${[262, 14, 190, 330][i]},${n ? 40 : 58}%,${n ? 36 : 50}%)`, B = `hsl(${[262, 14, 190, 330][i]},${n ? 40 : 65}%,${n ? 48 : 66}%)`;
      cx.save(); cx.translate(x, y); cx.scale(d * q, q); [[-.22, A], [.12, B]].forEach(([o, col]) => { cx.fillStyle = col; cx.beginPath(); cx.moveTo(.35 + o, 0); cx.quadraticCurveTo(.3 + o, -f * .7, -.25 + o, -f * 1.25 - .1); cx.quadraticCurveTo(-.2 + o, -f * .5, -.5 + o, -f * .35); cx.quadraticCurveTo(-.3 + o, -f * .1, -.35 + o, .06); cx.fill(); });
      cx.fillStyle = A; cx.beginPath(); cx.ellipse(0, .04, .5, .16, 0, 0, TAU); cx.fill(); cx.beginPath(); cx.moveTo(.35, -.02); cx.lineTo(.62, -.22); cx.lineTo(.3, -.42); cx.lineTo(.78, -.26); cx.lineTo(1.35, -.02); cx.lineTo(.72, .02); cx.lineTo(.4, .12); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(.74, -.14, .055, 0, TAU); cx.fill(); cx.fillStyle = '#17121f'; cx.beginPath(); cx.arc(.755, -.14, .03, 0, TAU); cx.fill(); cx.restore();
    }
    dogSpots().forEach((q, i) => { // eggs that hatch
      const vv = cr.dogs[i], u = vv > 0 ? Math.min(1, (1 - vv) * 8, vv * 7) : 0, s = q.s, h = [330, 200, 45][i], L = n ? 42 : 62, e = (x, y, a, b, col, ro) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(x * s, y * s, a * s, b * s, ro || 0, 0, TAU); cx.fill(); }, shell = `hsl(${h},${n ? 40 : 75}%,${L + 18}%)`, spot = `hsl(${h},${n ? 40 : 70}%,${L}%)`, wob = u > 0 ? Math.sin(tSec * 22) * .05 : Math.sin(tSec * 1.6 + i * 2) > .93 ? Math.sin(tSec * 30) * .07 : 0;
      cx.save(); cx.translate(q.x, q.y); cx.rotate(wob); const zig = up => { cx.lineTo(.36 * s, -.42 * s); for (let j = 0; j < 6; j++) cx.lineTo((.36 - (j + .5) * .12) * s, (j % 2 ? -.36 : -.5) * s); cx.lineTo(-.36 * s, -.42 * s); };
      if (u > 0) { cx.save(); cx.beginPath(); cx.rect(-s, -s * 2.4, s * 2, s * 2.05); cx.clip(); cx.translate(0, (1 - u) * s * .55); const Bc = `hsl(${[95, 268, 175][i]},${n ? 40 : 62}%,${L - 4}%)`, Bl = `hsl(${[70, 285, 160][i]},${n ? 40 : 72}%,${L + 18}%)`; [-.13, 0, .13].forEach((x, j) => { cx.fillStyle = `hsl(${h + 30},90%,${L}%)`; cx.beginPath(); cx.moveTo((x - .07) * s, -.98 * s); cx.lineTo(x * s, (-1.2 - (j === 1 ? .05 : 0)) * s); cx.lineTo((x + .07) * s, -.98 * s); cx.fill(); }); e(0, -.45, .24, .3, Bc); e(0, -.78, .3, .27, Bc); e(0, -.68, .2, .13, Bl); [-1, 1].forEach(d => { e(d * .13, -.85, .075, .085, '#fff'); e(d * .125, -.845, .05, .06, '#17121f'); e(d * .125 - .02, -.87, .02, .022, '#fff'); e(d * .05, -.72, .013, .016, 'rgba(40,20,40,.7)'); }); cx.strokeStyle = '#4a2338'; cx.lineWidth = s * .025; cx.lineCap = 'round'; cx.beginPath(); cx.arc(0, -.67 * s, s * .08, .3, Math.PI - .3); cx.stroke(); cx.restore(); }
      cx.save(); cx.beginPath(); cx.moveTo(-.36 * s, -.42 * s); cx.bezierCurveTo(-.4 * s, .12 * s, .4 * s, .12 * s, .36 * s, -.42 * s); if (u > 0) zig(); else cx.bezierCurveTo(.32 * s, -1.1 * s, -.32 * s, -1.1 * s, -.36 * s, -.42 * s); cx.closePath(); cx.fillStyle = shell; cx.fill(); cx.clip(); [[-.2, -.25, .09], [.15, -.12, .11], [.22, -.5, .08], [-.08, -.62, .1], [-.27, -.55, .06], [.05, -.36, .055]].forEach(([a, b, c]) => e(a, b, c, c * 1.1, spot)); e(-.15, -.6, .06, .14, 'rgba(255,255,255,.35)', .3); cx.restore();
      if (u > 0) { cx.save(); cx.translate(0, -s * (.62 + u * .62)); cx.rotate(.18 + wob * 2); cx.beginPath(); cx.moveTo(-.3 * s, 0); cx.bezierCurveTo(-.28 * s, -.42 * s, .28 * s, -.42 * s, .3 * s, 0); for (let j = 1; j < 6; j++) cx.lineTo((.3 - j * .1) * s, (j % 2 ? .08 : -.05) * s); cx.closePath(); cx.fillStyle = shell; cx.fill(); e(-.08, -.16, .07, .06, spot); e(.12, -.1, .05, .05, spot); cx.restore(); }
      cx.strokeStyle = n ? '#7a5a34' : '#dcb067'; cx.lineWidth = 3; cx.lineCap = 'round'; cx.beginPath(); for (let j = 0; j < 9; j++) { const x = (-.6 + j * .15) * s; cx.moveTo(x - s * .1, s * (.1 - Math.abs(j - 4) * .02)); cx.lineTo(x + s * .1, s * (-.02 + (j % 3) * .05)); } cx.stroke(); cx.restore();
    });
  }
  // watering hole: turquoise sky, a snowy mountain, flat-topped trees and a pond up front
  const pondTop = () => { const S = Math.min(W * .33, H * .2), fl = H * .52 + S * 1.12; return H - (H - fl) * .62; };
  function paintOasis(c, { n, S, fl, m, rs, grad, dot }) {
    c.fillStyle = grad(0, H * .5, n ? '#0d2440' : '#1fa9c4', n ? '#1f4a5c' : '#8be0dc', n ? '#5a4a66' : '#ffe9c4'); c.fillRect(0, 0, W, H);
    const sx = W * .2, sy = H * .16, sr = m * .08, g = c.createRadialGradient(sx, sy, sr * .4, sx, sy, sr * 4); g.addColorStop(0, n ? 'rgba(255,205,140,.35)' : 'rgba(255,252,210,.9)'); g.addColorStop(1, 'rgba(255,240,190,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H); dot(sx, sy, sr, n ? '#d8b078' : '#fff8d8');
    const my = H * .47, mt = H * .27, mx = W * .66; c.fillStyle = n ? '#33466e' : '#7fa3d6'; c.beginPath(); c.moveTo(mx - m * .75, my); c.quadraticCurveTo(mx - m * .28, mt + H * .04, mx - m * .13, mt); c.lineTo(mx + m * .13, mt + H * .004); c.quadraticCurveTo(mx + m * .28, mt + H * .04, mx + m * .75, my); c.fill();
    c.fillStyle = n ? '#8d9cc0' : '#f7fbff'; c.beginPath(); c.moveTo(mx - m * .21, mt + H * .03); c.quadraticCurveTo(mx - m * .17, mt + H * .015, mx - m * .13, mt); c.lineTo(mx + m * .13, mt + H * .004); c.quadraticCurveTo(mx + m * .17, mt + H * .015, mx + m * .21, mt + H * .03); [.17, .1, .03, -.05, -.12, -.19].forEach((u, i) => c.lineTo(mx + m * u, mt + H * (i % 2 ? .026 : .052))); c.closePath(); c.fill();
    c.fillStyle = grad(H * .44, H * .62, n ? '#2f5a48' : '#8fd07a', n ? '#234a38' : '#57ab58'); c.beginPath(); c.moveTo(0, H * .46); c.quadraticCurveTo(W * .3, H * .445, W * .6, H * .462); c.quadraticCurveTo(W * .85, H * .472, W, H * .455); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    const tree = (x, y, h, k) => { const D = n ? '#33241f' : '#6e4a34'; c.strokeStyle = D; c.lineCap = 'round'; c.lineWidth = h * .055; c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + h * .05 * k, y - h * .4, x, y - h * .62); c.stroke(); c.lineWidth = h * .034; c.beginPath(); [-.38, -.16, .18, .4].forEach(a => { c.moveTo(x + h * .012, y - h * .52); c.quadraticCurveTo(x + a * h * .4, y - h * .66, x + a * h, y - h * .84); }); c.stroke();
      [[0, 0, .56, .12, 0], [-.24, .06, .32, .08, 0], [.26, .05, .32, .085, 0], [.02, -.05, .42, .1, 1], [-.15, -.02, .2, .05, 2]].forEach(([a, b, w, q, l]) => { c.fillStyle = `hsl(${132 - l * 10},${n ? 35 : 48}%,${(n ? 19 : 34) + l * (n ? 4 : 8)}%)`; c.beginPath(); c.ellipse(x + a * h, y - h * .88 + b * h, w * h, q * h, 0, 0, TAU); c.fill(); }); };
    tree(W * .36, H * .47, H * .08, 1); tree(W * .56, H * .465, H * .06, -1); tree(W * .06, H * .53, H * .24, 1); tree(W * .96, H * .54, H * .27, -1);
    for (let i = 0; i < 13; i++) dot(W * (i / 12), H * .565 + rs(i) * 8, m * (.05 + rs(i + 4) * .03), `hsl(${125 + rs(i + 8) * 25},${n ? 35 : 48}%,${(n ? 17 : 36) + rs(i + 2) * 8}%)`);
    c.fillStyle = grad(fl - S * .3, H, n ? '#3e6b3c' : '#a5d85c', n ? '#24492f' : '#55a84c'); c.beginPath(); c.moveTo(0, fl - S * .04); c.bezierCurveTo(W * .25, fl - S * .3, W * .72, fl - S * .26, W, fl); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    c.lineCap = 'round'; for (let i = 0; i < 42; i++) { const x = W * rs(i + 3), y = fl + S * (.08 + rs(i + 33) * .4), h = m * (.02 + rs(i + 63) * .02); c.strokeStyle = `hsla(${95 + rs(i) * 40},50%,${(n ? 20 : 38) + rs(i + 5) * 14}%,.8)`; c.lineWidth = 2.4; c.beginPath(); [-1, 0, 1].forEach(d => { c.moveTo(x, y); c.quadraticCurveTo(x + d * h * .2, y - h * .6, x + d * h * .55, y - h); }); c.stroke(); }
    const pt = pondTop(), shore = o => { c.beginPath(); c.moveTo(0, pt + S * .02 + o); c.bezierCurveTo(W * .25, pt + S * .16 + o, W * .6, pt - S * .08 + o, W, pt + S * .08 + o); c.lineTo(W, H); c.lineTo(0, H); c.fill(); };
    c.fillStyle = n ? '#6d5a3e' : '#e9cf94'; shore(-S * .09); c.fillStyle = grad(pt, H, n ? '#2c7284' : '#6fdce6', n ? '#1b4e70' : '#2fa9d2', n ? '#15395a' : '#1f7fb8'); shore(0);
    [[.06, .3, 1], [.95, .72, 1.1], [.38, .86, .85]].forEach(([x, u, k], i) => { const X = W * x, Y = pt + (H - pt) * u, q = m * .075 * k; c.fillStyle = `hsl(135,${n ? 38 : 50}%,${n ? 24 : 40}%)`; c.beginPath(); c.moveTo(X, Y); c.ellipse(X, Y, q, q * .42, 0, .5 + i, TAU + .1 + i); c.fill(); for (let j = 0; j < 7; j++) { const a = j * TAU / 7; c.fillStyle = `hsl(330,${n ? 45 : 80}%,${n ? 55 : 80}%)`; c.beginPath(); c.ellipse(X + Math.cos(a) * q * .22, Y - q * .12 + Math.sin(a) * q * .13, q * .2, q * .1, a, 0, TAU); c.fill(); } dot(X, Y - q * .12, q * .1, '#ffd95a'); });
    [[.02, 5], [.98, 5], [.9, 3]].forEach(([x, k], i) => { for (let j = 0; j < k; j++) { const X = W * x + (j - k / 2) * m * .025, Y = pt + S * .06, h = S * (.45 + rs(i * 9 + j) * .3); c.strokeStyle = `hsl(110,40%,${n ? 24 : 36}%)`; c.lineWidth = 3; c.beginPath(); c.moveTo(X, Y); c.quadraticCurveTo(X, Y - h * .6, X + (j - 1) * 3, Y - h); c.stroke(); if (j % 2) { c.strokeStyle = n ? '#4d3222' : '#8a5733'; c.lineWidth = 7; c.beginPath(); c.moveTo(X + (j - 1) * 3, Y - h); c.lineTo(X + (j - 1) * 3, Y - h * 1.18); c.stroke(); } } }); // cattails
  }
  function drawOasis() {
    const n = night(), m = M(), pt = pondTop();
    if (cr.glow > 0) { const a = Math.min(1, cr.glow * 1.6) * (n ? .4 : .7), R = Math.min(W * .47, H * .3); cx.lineWidth = R * .062; cx.lineCap = 'butt'; [0, 28, 52, 130, 195, 230, 285].forEach((h, i) => { cx.strokeStyle = `hsla(${h},92%,64%,${a})`; cx.beginPath(); cx.arc(W / 2, H * .455, R * (1 - i * .06), Math.PI, 0); cx.stroke(); }); }
    if (cr.herd > 0) for (let i = 0; i < 7; i++) { // flamingos on the wing
      const d = cr.herdDir, s = m * .078, x = W * .5 + d * W * ((cr.herd * 2.4 - .75) - Math.abs(i - 3) * .1), y = H * .16 + (i - 3) * H * .022 + Math.sin(tSec * 3 + i) * 5, f = Math.sin(tSec * 11 + i * .8), P = `hsl(345,${n ? 60 : 90}%,${n ? 58 : 74}%)`, Q = `hsl(350,${n ? 60 : 88}%,${n ? 48 : 63}%)`;
      cx.save(); cx.translate(x, y); cx.scale(d * s, s); cx.strokeStyle = P; cx.lineCap = 'round'; cx.lineWidth = .13; cx.beginPath(); cx.moveTo(.4, 0); cx.quadraticCurveTo(.8, .12, 1.25, -.12); cx.stroke(); cx.lineWidth = .06; cx.beginPath(); cx.moveTo(-.4, .05); cx.lineTo(-1.3, .12); cx.stroke();
      cx.fillStyle = P; cx.beginPath(); cx.ellipse(0, 0, .55, .28, 0, 0, TAU); cx.fill(); cx.beginPath(); cx.arc(1.28, -.13, .12, 0, TAU); cx.fill(); cx.fillStyle = '#2b1d2e'; cx.beginPath(); cx.moveTo(1.37, -.18); cx.lineTo(1.56, .02); cx.lineTo(1.35, -.05); cx.fill();
      cx.fillStyle = Q; cx.beginPath(); cx.moveTo(.25, -.05); cx.quadraticCurveTo(.05, -f * 1.05, -.35, -f * 1.0); cx.quadraticCurveTo(-.3, -f * .3, -.32, 0); cx.fill(); cx.restore();
    }
    cx.strokeStyle = n ? 'rgba(170,220,235,.2)' : 'rgba(255,255,255,.55)'; cx.lineWidth = 2; cx.lineCap = 'round'; cx.beginPath(); for (let i = 0; i < 13; i++) { const y = pt + (H - pt) * (.16 + (i * 37 % 100) / 100 * .8), x = (i * 61.8 % 100) / 100 * W + Math.sin(tSec * .7 + i) * 10, w = 10 + 7 * Math.sin(tSec * 1.4 + i * 2); cx.moveTo(x - w, y); cx.quadraticCurveTo(x, y - 3, x + w, y); } cx.stroke();
    dogSpots().forEach((q, i) => { // fish leap out of the pond
      const v = cr.dogs[i]; if (v <= 0) return; const u = (1 - v) * 2.1; if (u > 1) return; const s = q.s * .5, d = i % 2 ? -1 : 1, x = q.x + d * (u - .5) * q.s * 1.9, y = q.y - Math.sin(u * Math.PI) * q.s * 1.9, h = [18, 48, 325][i], L = n ? 44 : 60;
      cx.strokeStyle = 'rgba(255,255,255,.6)'; cx.lineWidth = 2; cx.beginPath(); cx.ellipse(q.x - d * q.s * .95, q.y, q.s * (.2 + u * .5), q.s * (.07 + u * .15), 0, 0, TAU); cx.stroke();
      cx.save(); cx.translate(x, y); cx.scale(d, 1); cx.rotate(-Math.cos(u * Math.PI) * 1.05); cx.fillStyle = `hsl(${h - 8},92%,${L - 8}%)`; const wg = Math.sin(tSec * 20) * s * .15; cx.beginPath(); cx.moveTo(-s * .5, 0); cx.lineTo(-s * 1.2, -s * .5 + wg); cx.lineTo(-s * 1.2, s * .5 + wg); cx.fill(); cx.beginPath(); cx.moveTo(-s * .3, -s * .3); cx.quadraticCurveTo(0, -s * .85, s * .35, -s * .35); cx.fill();
      cx.fillStyle = `hsl(${h},95%,${L}%)`; cx.beginPath(); cx.ellipse(0, 0, s * .8, s * .46, 0, 0, TAU); cx.fill(); cx.fillStyle = 'rgba(255,255,255,.75)'; cx.fillRect(-s * .12, -s * .43, s * .16, s * .86); dotEye(s * .42, -s * .1, s * .13); cx.restore();
    });
  }
  // prairie: big sky, red buttes, gold grass
  function paintPrairie(c, { n, S, fl, m, rs, grad, dot }) {
    c.fillStyle = grad(0, H * .5, n ? '#10183a' : '#2f8fdc', n ? '#27315c' : '#8fd0f2', n ? '#5b4460' : '#ffeec2'); c.fillRect(0, 0, W, H);
    const sx = W * .8, sy = H * .13, sr = m * .075, g = c.createRadialGradient(sx, sy, sr * .4, sx, sy, sr * 4); g.addColorStop(0, n ? 'rgba(255,215,140,.35)' : 'rgba(255,250,205,.95)'); g.addColorStop(1, 'rgba(255,240,180,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H); dot(sx, sy, sr, n ? '#dcb878' : '#fffbe0');
    const butte = (x, w, h, col, dk, y) => { // flat-topped red rock with stripes and a shady side
      const a = x - w / 2, b = x + w / 2, sk = w * .3, P = () => { c.beginPath(); c.moveTo(a - sk, y); c.lineTo(a - sk * .1, y - h * .42); c.lineTo(a, y - h * .45); c.lineTo(a + w * .03, y - h * .97); c.lineTo(a + w * .4, y - h); c.lineTo(b - w * .04, y - h * .95); c.lineTo(b, y - h * .45); c.lineTo(b + sk * .1, y - h * .42); c.lineTo(b + sk, y); c.closePath(); };
      c.save(); P(); c.fillStyle = col; c.fill(); c.clip(); c.fillStyle = dk; c.globalAlpha = .45; c.fillRect(x + w * .18, y - h, w, h); c.globalAlpha = .4; [.16, .3, .56, .72].forEach((u, i) => c.fillRect(a - sk, y - h * (1 - u), w * 2, h * (i % 2 ? .05 : .03))); c.globalAlpha = .35; for (let i = 0; i < 5; i++) c.fillRect(a + w * (.1 + i * .17), y - h * .95, w * .02, h * .48); c.restore();
    };
    ridge(c, H * .455, H * .055, 3, n ? '#3a3a68' : '#92b3d8');
    butte(W * .12, m * .34, H * .15, n ? '#74443f' : '#d9774a', n ? '#48282e' : '#a84a34', H * .47); butte(W * .93, m * .4, H * .19, n ? '#6b3c3c' : '#cf6540', n ? '#42242c' : '#98402f', H * .475); butte(W * .5, m * .16, H * .075, n ? '#6a444a' : '#dd8c63', n ? '#46303a' : '#b5583f', H * .465);
    c.fillStyle = grad(H * .45, H * .62, n ? '#6b5a3a' : '#f2d071', n ? '#4e472d' : '#d6a844'); c.beginPath(); c.moveTo(0, H * .465); c.quadraticCurveTo(W * .3, H * .45, W * .6, H * .465); c.quadraticCurveTo(W * .85, H * .475, W, H * .46); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    c.lineCap = 'round'; const blade = (x, y, h, l) => { c.strokeStyle = `hsl(${40 + rs(x + y) * 12},${n ? 38 : 70}%,${l}%)`; c.lineWidth = Math.max(1.4, h * .09); c.beginPath(); [-1, -.4, .3, 1].forEach(d => { c.moveTo(x, y); c.quadraticCurveTo(x + d * h * .12, y - h * .6, x + d * h * .5, y - h * (1 - Math.abs(d) * .2)); }); c.stroke(); };
    for (let i = 0; i < 90; i++) { const u = rs(i + 11); blade(W * rs(i + 1), H * .49 + u * (fl - H * .49), m * (.02 + u * .035), (n ? 24 : 48) + rs(i + 21) * 16); }
    c.fillStyle = grad(fl - S * .3, H, n ? '#7a6a3c' : '#f0cf62', n ? '#4f5a2c' : '#b9b54a', n ? '#2f4225' : '#6f9440'); c.beginPath(); c.moveTo(0, fl - S * .02); c.bezierCurveTo(W * .25, fl - S * .3, W * .72, fl - S * .26, W, fl + S * .02); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    c.fillStyle = n ? 'rgba(80,55,30,.4)' : 'rgba(190,130,70,.4)'; c.beginPath(); c.ellipse(W / 2, fl + S * .06, S * 1.05, S * .17, 0, 0, TAU); c.fill(); // worn dusty patch
    for (let i = 0; i < 75; i++) { const u = rs(i + 33); blade(W * rs(i + 3), fl + S * (.3 + u * 2.4), m * (.035 + u * .03), (n ? 22 : 42) + rs(i + 5) * 18); }
    for (let i = 0; i < 16; i++) { const X = W * rs(i + 71), Y = fl + S * (.45 + rs(i + 81) * 2), q = m * .017, h = [12, 350, 265, 48][i % 4]; if (dogSpots().some(o => Math.hypot(o.x - X, (o.y - Y) * 1.6) < o.s)) continue; for (let j = 0; j < 6; j++) { const a = j * TAU / 6; c.fillStyle = `hsl(${h},${n ? 50 : 88}%,${n ? 42 : 62}%)`; c.beginPath(); c.ellipse(X + Math.cos(a) * q, Y + Math.sin(a) * q, q * .8, q * .45, a, 0, TAU); c.fill(); } dot(X, Y, q * .5, n ? '#7a4a20' : '#7b3f1c'); }
    dogSpots().forEach(d => { c.fillStyle = n ? '#5d4228' : '#c08a4e'; c.beginPath(); c.ellipse(d.x, d.y, d.s * .6, d.s * .23, 0, 0, TAU); c.fill(); c.fillStyle = n ? '#241810' : '#5a361c'; c.beginPath(); c.ellipse(d.x, d.y - d.s * .03, d.s * .36, d.s * .12, 0, 0, TAU); c.fill(); });
  }
  function drawPrairie() {
    const n = night(), S = Math.min(W * .33, H * .2), m = M();
    [[.12, .1, 1], [.55, .06, .7], [.4, .19, .8]].forEach(([x, y, k], i) => { const X = ((x + tSec * .006 * (1 + i * .3)) % 1.3 - .15) * W, q = m * .06 * k; cx.fillStyle = n ? 'rgba(130,135,175,.4)' : 'rgba(255,255,255,.92)'; cx.beginPath(); [[0, 0, 1], [-1, .3, .65], [1, .28, .72], [.4, -.4, .75], [-.5, -.2, .7]].forEach(([a, b, r]) => { cx.moveTo(X + (a + r) * q, H * y + b * q); cx.arc(X + a * q, H * y + b * q, r * q, 0, TAU); }); cx.fill(); });
    if (cr.herd > 0) for (let i = 0; i < 7; i++) { // the herd gallops past, far away
      const d = cr.herdDir, s = m * (.075 + (i % 3) * .012), lead = i * .11 + (i % 2) * .03, x = W * .5 + d * W * ((cr.herd * 2.6 - .8) - lead), g = tSec * 15 + i * 1.7, y = H * (.525 + (i % 3) * .013) - Math.abs(Math.sin(g * .5)) * s * .22;
      if (x < -s * 2 || x > W + s * 2) continue;
      cx.save(); cx.translate(x, y); cx.scale(d * s, s); cx.rotate(Math.sin(g) * .07); const D = n ? '#2c1d18' : '#4d2f1f', B = n ? '#4c3425' : '#8a5a35';
      cx.strokeStyle = D; cx.lineCap = 'round'; cx.lineWidth = .13; cx.beginPath(); [[-.5, 0], [-.35, 1.6], [.2, 3], [.36, 4.4]].forEach(([a, o]) => { cx.moveTo(a, .1); cx.lineTo(a + Math.sin(g + o) * .24, .52); }); cx.stroke();
      const e = (a, b, w, h, col) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(a, b, w, h, 0, 0, TAU); cx.fill(); }; e(-.28, -.05, .48, .3, B); e(.18, -.18, .44, .42, B); e(.6, .02, .25, .28, D); e(.66, .22, .1, .2, D);
      cx.strokeStyle = '#efe0bd'; cx.lineWidth = .06; cx.beginPath(); cx.arc(.64, -.27, .11, .2, 2.4); cx.stroke(); cx.restore();
      if (parts.length < 200 && Math.random() < .12) parts.push({ k: 'puff', x: x - d * s * .5, y: y + s * .5, vx: -d * .5, vy: -.4, g: 0, r: rnd(3, 7), hue: 38, life: .8, decay: .025 });
    }
    dogSpots().forEach((q, i) => { // prairie dogs
      const v = cr.dogs[i]; if (v <= 0) return; const u = Math.min(1, (1 - v) * 9, v * 7), s = q.s, L = n ? 38 : 60, e = (a, b, w, h, col, ro) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(a * s, b * s, w * s, h * s, ro || 0, 0, TAU); cx.fill(); };
      cx.save(); cx.beginPath(); cx.rect(q.x - s, q.y - s * 2, s * 2, s * 2 + s * .03); cx.clip(); cx.translate(q.x + Math.sin(tSec * 5 + i) * s * .02, q.y + (1 - u) * s * 1.15);
      const B = `hsl(32,52%,${L}%)`, K = `hsl(36,70%,${L + 20}%)`; e(0, -.3, .24, .42, B); e(0, -.22, .15, .32, K); [-1, 1].forEach(d => { e(d * .17, -.95, .06, .06, B); e(d * .1, -.36, .055, .1, B, d * .7); }); e(0, -.77, .22, .21, B); e(0, -.69, .13, .1, K);
      [-1, 1].forEach(d => { e(d * .1, -.81, .037, .042, '#1b1220'); e(d * .1 - .012, -.825, .013, .013, '#fff'); }); e(0, -.725, .035, .025, '#3a2018'); cx.fillStyle = '#fff'; cx.fillRect(-s * .025, -s * .675, s * .05, s * .05); cx.restore();
    });
  }
  function paintLand() {
    const o = document.createElement('canvas'); o.width = W * dpr; o.height = H * dpr; const c = o.getContext('2d'); c.scale(dpr, dpr);
    const n = night(), wolf = wolfy(), S = Math.min(W * .33, H * .2), fl = H * .52 + S * 1.12, m = M(), rs = k => { const v = Math.sin(k * 127.1) * 43758.5; return v - Math.floor(v); };
    const grad = (y0, y1, ...s) => { const g = c.createLinearGradient(0, y0, 0, y1); s.forEach((q, i) => g.addColorStop(i / (s.length - 1), q)); return g; };
    const dot = (x, y, r, col) => { c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
    if (wolf) {
      c.fillStyle = grad(0, fl, n ? '#080a20' : '#141a4a', n ? '#141536' : '#2e2f7d', n ? '#2a2350' : '#6a55a8'); c.fillRect(0, 0, W, H);
      const mx = W * .77, my = H * .15, mr = m * .1, g = c.createRadialGradient(mx, my, mr * .5, mx, my, mr * 3.4); g.addColorStop(0, 'rgba(255,245,205,.42)'); g.addColorStop(1, 'rgba(255,245,205,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H);
      dot(mx, my, mr, n ? '#cfc7a4' : '#fff3cd'); [[-.35, -.2, .2], [.3, .25, .26], [.15, -.45, .12], [-.2, .45, .13]].forEach(([a, b, r]) => dot(mx + a * mr, my + b * mr, r * mr, 'rgba(190,170,120,.28)'));
      ridge(c, H * .47, H * .17, 1, n ? '#1d2250' : '#4a4d9c', n ? '#7c83b5' : '#dfe6ff'); ridge(c, H * .53, H * .1, 4, n ? '#171b42' : '#363a80', n ? '#666da0' : '#b9c4f2');
      for (let i = 0; i < 15; i++) pine(c, W * (i / 14), H * .56 + rs(i) * H * .015, H * (.09 + rs(i + 40) * .05), n ? '#0e1a34' : '#1f3563', n ? 'rgba(150,170,210,.35)' : 'rgba(225,238,255,.6)');
      c.fillStyle = grad(H * .54, H, n ? '#4c5688' : '#b7c6f3', n ? '#67719e' : '#eef4ff', n ? '#4d5688' : '#c3d1f5'); c.beginPath(); c.moveTo(0, H * .57); c.quadraticCurveTo(W * .25, H * .53, W * .55, H * .565); c.quadraticCurveTo(W * .8, H * .59, W, H * .555); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      [[.04, .3], [.97, .33], [.17, .19], [.86, .2]].forEach(([x, h], i) => pine(c, W * x, fl - S * (.12 - (i < 2 ? .3 : 0)), H * h * .85, n ? '#10253a' : '#25556a', n ? 'rgba(170,190,225,.6)' : 'rgba(255,255,255,.93)'));
      c.fillStyle = grad(fl - S * .2, H, n ? '#7782b0' : '#ffffff', n ? '#4d5788' : '#cddaf8', n ? '#3b4474' : '#9fb3e8'); c.beginPath(); c.moveTo(0, fl + S * .1); c.bezierCurveTo(W * .22, fl - S * .28, W * .7, fl - S * .24, W, fl + S * .14); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      c.strokeStyle = n ? 'rgba(40,50,95,.35)' : 'rgba(130,155,220,.32)'; c.lineWidth = 3; c.lineCap = 'round'; for (let i = 0; i < 9; i++) { const x = W * rs(i + 7), y = fl + S * (.35 + rs(i + 17) * 1.6), w = m * (.06 + rs(i + 27) * .1); c.beginPath(); c.moveTo(x - w, y); c.quadraticCurveTo(x, y - w * .25, x + w, y); c.stroke(); }
      for (let i = 0; i < 26; i++) dot(W * rs(i + 60), fl + S * (.2 + rs(i + 90) * 2), 1 + rs(i) * 1.4, 'rgba(255,255,255,.8)');
      const px = W * .13, py = fl + S * .95; for (let i = 0; i < 4; i++) { const x = px + i * m * .13, y = py + (i % 2) * m * .06, r = m * .017; c.fillStyle = n ? 'rgba(35,45,90,.5)' : 'rgba(120,145,215,.55)'; c.beginPath(); c.ellipse(x, y, r * 1.2, r, 0, 0, TAU); c.fill(); [-1, 0, 1].forEach(d => { c.beginPath(); c.arc(x + d * r, y - r * (1.5 - Math.abs(d) * .3), r * .45, 0, TAU); c.fill(); }); } // paw prints
    } else if (rexy()) paintDino(c, { n, S, fl, m, rs, grad, dot });
    else if (phanty()) paintOasis(c, { n, S, fl, m, rs, grad, dot });
    else if (bisony()) paintPrairie(c, { n, S, fl, m, rs, grad, dot });
    else {
      c.fillStyle = grad(0, H * .5, n ? '#1b1d42' : '#6fb7e6', n ? '#4a2f56' : '#ffd9a0', n ? '#7a4248' : '#ffb27a'); c.fillRect(0, 0, W, H);
      const sx = W * .22, sy = H * .2, sr = m * .085, g = c.createRadialGradient(sx, sy, sr * .4, sx, sy, sr * 4.5); g.addColorStop(0, n ? 'rgba(255,190,120,.4)' : 'rgba(255,244,190,.85)'); g.addColorStop(1, 'rgba(255,220,150,0)'); c.fillStyle = g; c.fillRect(0, 0, W, H); dot(sx, sy, sr, n ? '#d79a5c' : '#fff6cf');
      [[.68, .1, 1], [.95, .2, .7], [.45, .16, .55]].forEach(([x, y, k]) => { c.fillStyle = n ? 'rgba(160,120,150,.35)' : 'rgba(255,255,255,.8)'; c.beginPath(); [[0, 0, 1], [-.9, .25, .65], [.9, .25, .7], [.35, -.35, .7]].forEach(([a, b, r]) => { c.moveTo(W * x + (a + r) * m * .055 * k, H * y + b * m * .055 * k); c.arc(W * x + a * m * .055 * k, H * y + b * m * .055 * k, r * m * .055 * k, 0, TAU); }); c.fill(); });
      ridge(c, H * .43, H * .15, 2, n ? '#33305c' : '#8a8fc4', n ? '#7b769c' : '#f4f1ff'); ridge(c, H * .455, H * .08, 5, n ? '#3a2c4c' : '#a9708f');
      for (let i = 0; i < 18; i++) { const x = W * i / 17, y = H * .465, r = m * (.035 + rs(i) * .025); if (i % 3 === 0) pine(c, x, y + 4, H * .085, n ? '#16302e' : '#2f6b52'); else dot(x, y - r * .6, r, `hsl(${[44, 30, 14, 50][i % 4]},${n ? 45 : 85}%,${n ? 27 : 55}%)`); }
      c.fillStyle = grad(H * .46, H * .64, n ? '#6b4354' : '#ffc890', n ? '#39406e' : '#7cc0dc', n ? '#1f3358' : '#3f93bd'); c.fillRect(0, H * .465, W, H * .3);
      c.save(); c.globalAlpha = .28; for (let i = 0; i < 18; i++) { c.fillStyle = `hsl(${[150, 30, 14, 50][i % 4]},60%,${n ? 22 : 48}%)`; c.beginPath(); c.ellipse(W * i / 17, H * .475, m * .035, H * (.02 + rs(i) * .035), 0, 0, Math.PI); c.fill(); } c.restore();
      [[-.01, .5, 1], [.1, .4, 0], [1.0, .52, 1], [.89, .42, 0]].forEach(([x, h, big], i) => { // aspens: white trunks, gold leaves
        const bx = W * x, by = fl + S * .02, th = H * h, tw = m * (big ? .034 : .024); c.fillStyle = n ? '#8d8894' : '#fbf6ea'; c.fillRect(bx - tw / 2, by - th, tw, th + S * .2); c.fillStyle = n ? '#3a3340' : '#5b4a45'; for (let j = 0; j < 8; j++) { c.beginPath(); c.ellipse(bx + (j % 2 ? 1 : -1) * tw * .28, by - th * (.06 + j * .11), tw * .26, tw * .1, 0, 0, TAU); c.fill(); }
        for (let j = 0; j < 46; j++) { const a = rs(i * 50 + j) * TAU, d = Math.sqrt(rs(i * 50 + j + .5)); dot(bx + Math.cos(a) * d * m * .15, by - th + Math.sin(a) * d * m * .2, m * (.026 + rs(j) * .02), `hsl(${36 + rs(j + i) * 16},${n ? 50 : 95}%,${(n ? 26 : 50) + rs(j + 9) * 14}%)`); } });
      c.fillStyle = grad(fl - S * .3, H, n ? '#4b5a2c' : '#c3c84f', n ? '#2f4726' : '#6fa043', n ? '#1d331f' : '#3f7a3a'); c.beginPath(); c.moveTo(0, fl - S * .02); c.bezierCurveTo(W * .25, fl - S * .32, W * .72, fl - S * .28, W, fl + S * .02); c.lineTo(W, H); c.lineTo(0, H); c.fill();
      c.lineCap = 'round'; for (let i = 0; i < 90; i++) { const x = W * rs(i + 3), y = fl + S * (.1 + rs(i + 33) * 2.3), h = m * (.02 + rs(i + 63) * .025); c.strokeStyle = `hsla(${70 + rs(i) * 45},50%,${(n ? 20 : 40) + rs(i + 5) * 16}%,.8)`; c.lineWidth = 2.4; c.beginPath(); [-1, 0, 1].forEach(d => { c.moveTo(x, y); c.quadraticCurveTo(x + d * h * .2, y - h * .6, x + d * h * .55, y - h * (1 - Math.abs(d) * .2)); }); c.stroke(); }
      for (let i = 0; i < 20; i++) { c.save(); c.translate(W * rs(i + 71), fl + S * (.3 + rs(i + 81) * 2)); c.rotate(rs(i) * TAU); c.fillStyle = `hsl(${[8, 24, 42][i % 3]},${n ? 50 : 88}%,${n ? 32 : 55}%)`; c.beginPath(); c.ellipse(0, 0, m * .02, m * .011, 0, 0, TAU); c.fill(); c.restore(); }
      [[.1, 1.3], [.88, 1.15], [.8, 1.75], [.2, 1.85]].forEach(([x, y], i) => { const X = W * x, Y = fl + S * y, r = m * .022; for (let j = 0; j < 7; j++) { const a = j * TAU / 7; c.fillStyle = `hsl(${[275, 335, 285, 20][i]},${n ? 45 : 80}%,${n ? 48 : 70}%)`; c.beginPath(); c.ellipse(X + Math.cos(a) * r, Y + Math.sin(a) * r, r * .75, r * .4, a, 0, TAU); c.fill(); } dot(X, Y, r * .5, n ? '#a88430' : '#ffd84d'); });
    }
    land = { o, k: scene() + n + W + 'x' + H + dpr };
  }
  // one soft curtain of light per color, kept for reuse
  const strips = {};
  function glowStrip(h) { if (strips[h]) return strips[h]; const o = document.createElement('canvas'); o.width = 4; o.height = 64; const c = o.getContext('2d'), g = c.createLinearGradient(0, 0, 0, 64); g.addColorStop(0, `hsla(${h + 60},90%,60%,0)`); g.addColorStop(.5, `hsla(${h + 25},90%,58%,.35)`); g.addColorStop(.86, `hsla(${h},90%,60%,.9)`); g.addColorStop(1, `hsla(${h},90%,60%,0)`); c.fillStyle = g; c.fillRect(0, 0, 4, 64); return strips[h] = o; }
  function drawLand() {
    if (!land || land.k !== scene() + night() + W + 'x' + H + dpr) paintLand();
    cx.drawImage(land.o, 0, 0, W, H);
    const n = night(), g0 = cr.glow;
    if (wolfy()) {
      cx.save(); // northern lights: they flare up when he howls
      cx.globalCompositeOperation = 'screen';
      for (let b = 0; b < 3; b++) {
        const hue = Math.round(([150, 185, 285][b] + Math.sin(tSec * .3 + b) * 18 + (cr.dance > 0 ? tSec * 160 : 0)) / 12) * 12 % 360, im = glowStrip(hue), n2 = 90, w = W / n2;
        for (let i = 0; i < n2; i++) { const u = i / n2, y = H * (.2 + b * .05) + Math.sin(u * 5 + tSec * .45 + b * 2) * H * .035 + Math.sin(u * 13 - tSec * .6 + b) * H * .009, h = H * (.13 + .05 * Math.sin(u * 17 + tSec * .9 + b * 3) + g0 * .05); cx.globalAlpha = Math.min(1, ((n ? .22 : .36) + g0 * .42) * (.62 + .38 * Math.sin(u * 23 + tSec * 1.2 + b))); const x0 = Math.round(i * w * dpr) / dpr, x1 = Math.round((i + 1) * w * dpr) / dpr; cx.drawImage(im, x0, y - h, x1 - x0, h * 1.12); }
      }
      cx.restore();
      for (let i = 0; i < 26; i++) { const x = (Math.sin(i * 91.7) * 4375.85 % 1 + 1) % 1 * W, y = (Math.sin(i * 47.3 + 2) * 2371.3 % 1 + 1) % 1 * H * .3, a = .35 + .55 * Math.abs(Math.sin(tSec * 1.1 + i * 1.9)); cx.fillStyle = `rgba(255,255,235,${a})`; cx.beginPath(); cx.arc(x, y, 1 + (i % 3) * .5, 0, TAU); cx.fill(); }
    } else if (rexy()) drawDino();
    else if (phanty()) drawOasis();
    else if (bisony()) drawPrairie();
    else {
      cx.strokeStyle = n ? 'rgba(255,220,200,.18)' : 'rgba(255,255,255,.5)'; cx.lineWidth = 2; cx.lineCap = 'round'; cx.beginPath(); // light dancing on the lake
      for (let i = 0; i < 16; i++) { const y = H * (.485 + (i * 37 % 100) / 100 * .13), x = (i * 61.8 % 100) / 100 * W + Math.sin(tSec * .7 + i) * 10, w = 9 + 8 * Math.sin(tSec * 1.4 + i * 2); cx.moveTo(x - w, y); cx.lineTo(x + w, y); } cx.stroke();
    }
  }
  function drawSnowfall() { cx.fillStyle = `rgba(255,255,255,${night() ? .45 : .85})`; for (let i = 0; i < 46; i++) { const sp = 22 + (i * 17 % 30), y = (i * 97.3 + tSec * sp) % (H + 20) - 10, x = ((i * 137.5) % W + Math.sin(tSec * .8 + i) * 16 + W) % W; cx.beginPath(); cx.arc(x, y, 1.4 + (i % 4) * .8, 0, TAU); cx.fill(); } }
  function drawTreat(f) {
    const n = night(), L = n ? 44 : 57, g = Math.min(1, f.t / .3), s = f.s * (g < 1 ? g * (1.6 - .6 * g) : 1); if (s <= 0) return;
    const c = (x, y, r, col) => { cx.fillStyle = col; cx.beginPath(); cx.arc(x, y, r, 0, TAU); cx.fill(); }, e = (x, y, a, b, r, col) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(x, y, a, b, r, 0, TAU); cx.fill(); };
    cx.save(); cx.translate(f.x, f.y); cx.rotate(f.rot);
    if (f.k === 'ball') { const q = cx.createRadialGradient(-s * .35, -s * .4, s * .1, 0, 0, s * 1.05); q.addColorStop(0, n ? '#dfe4f5' : '#fff'); q.addColorStop(1, n ? '#8490be' : '#b4c8f3'); c(0, 0, s, q); [[.3, .1], [-.1, .45], [.1, -.35], [-.45, .05]].forEach(([a, b]) => c(a * s, b * s, s * .09, 'rgba(140,165,225,.45)')); }
    else if (f.k === 'apple') { c(-s * .34, 0, s * .72, `hsl(355,82%,${L - 5}%)`); c(s * .34, 0, s * .72, `hsl(355,82%,${L - 5}%)`); c(0, s * .25, s * .66, `hsl(355,82%,${L - 5}%)`); c(-s * .5, -s * .22, s * .17, 'rgba(255,255,255,.65)'); cx.strokeStyle = '#5b3a22'; cx.lineWidth = s * .14; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(0, -s * .5); cx.lineTo(s * .1, -s * .95); cx.stroke(); e(s * .42, -s * .9, s * .36, s * .16, -.4, `hsl(110,55%,${L - 14}%)`); }
    else if (f.k === 'carrot') { [-.5, 0, .5].forEach(a => e(a * s * .5, -s * 1.05, s * .13, s * .42, a, `hsl(115,55%,${L - 12}%)`)); cx.fillStyle = `hsl(24,95%,${L}%)`; cx.beginPath(); cx.moveTo(-s * .5, -s * .5); cx.quadraticCurveTo(0, -s * .95, s * .5, -s * .5); cx.quadraticCurveTo(s * .3, s * .7, 0, s * 1.2); cx.quadraticCurveTo(-s * .3, s * .7, -s * .5, -s * .5); cx.fill(); cx.strokeStyle = `hsl(18,90%,${L - 16}%)`; cx.lineWidth = s * .08; cx.lineCap = 'round'; cx.beginPath(); [[-.36, -.2, .28], [.32, .1, -.22], [-.22, .4, .2]].forEach(([a, b, w]) => { cx.moveTo(a * s, b * s); cx.lineTo((a + w) * s, b * s); }); cx.stroke(); }
    else if (f.k === 'drum') { cx.rotate(.6); const I = n ? '#cfc6b4' : '#fff4e0'; cx.strokeStyle = I; cx.lineCap = 'round'; cx.lineWidth = s * .3; cx.beginPath(); cx.moveTo(0, s * .3); cx.lineTo(0, s * 1.25); cx.stroke(); c(-s * .16, s * 1.35, s * .22, I); c(s * .16, s * 1.35, s * .22, I); e(0, -s * .25, s * .78, s * .92, 0, `hsl(22,72%,${L - 14}%)`); e(-s * .22, -s * .5, s * .26, s * .38, .4, `hsl(28,80%,${L + 3}%)`); }
    else if (f.k === 'fishy') { const h = 205, w = Math.sin(tSec * 18) * s * .15; cx.fillStyle = `hsl(${h},75%,${L - 10}%)`; cx.beginPath(); cx.moveTo(-s * .7, 0); cx.lineTo(-s * 1.4, -s * .55 + w); cx.lineTo(-s * 1.4, s * .55 + w); cx.fill(); e(0, 0, s, s * .56, 0, `hsl(${h},80%,${L + 2}%)`); e(s * .05, s * .2, s * .75, s * .28, 0, `hsl(${h},80%,${L + 22}%)`); dotEye(s * .55, -s * .12, s * .15); }
    else if (f.k === 'banana') { cx.strokeStyle = `hsl(50,95%,${L}%)`; cx.lineCap = 'round'; cx.lineWidth = s * .75; cx.beginPath(); cx.arc(0, -s * .6, s * 1.05, Math.PI * .15, Math.PI * .85); cx.stroke(); }
    else if (f.k === 'melon') { [[1.4, `hsl(130,55%,${L - 18}%)`], [1.12, `hsl(352,85%,${L + 4}%)`]].forEach(([q, col]) => { cx.fillStyle = col; cx.beginPath(); cx.arc(0, -s * .4, s * q, 0, Math.PI); cx.fill(); }); [-.5, 0, .5].forEach(d => c(d * s, -s * (d ? .1 : -.15), s * .1, '#2b1d2e')); }
    else if (f.k === 'peanut') { cx.rotate(.5); const P = `hsl(34,62%,${L + 5}%)`; c(0, -s * .5, s * .62, P); c(0, s * .55, s * .7, P); e(0, 0, s * .45, s * .6, 0, P); cx.strokeStyle = `hsl(28,50%,${L - 14}%)`; cx.lineWidth = s * .07; cx.lineCap = 'round'; cx.beginPath(); [[-.28, -.55], [.2, -.6], [-.3, .4], [.1, .5], [.38, .55], [-.05, -.1]].forEach(([a, b]) => { cx.moveTo(a * s, b * s); cx.lineTo(a * s, (b + .26) * s); }); cx.stroke(); }
    else if (f.k === 'corn') { [-1, 1].forEach(d => e(d * s * .4, s * .45, s * .28, s * .8, d * -.35, `hsl(105,50%,${L - 14}%)`)); e(0, -s * .1, s * .45, s * 1.05, 0, `hsl(48,95%,${L}%)`); for (let i = 0; i < 5; i++) for (let j = -1; j < 2; j++) c(j * s * .23, (-.75 + i * .32) * s, s * .1, `hsl(43,95%,${L - 9}%)`); }
    else if (f.k === 'sunny') { for (let i = 0; i < 12; i++) { const a = i * TAU / 12; e(Math.cos(a) * s * .72, Math.sin(a) * s * .72, s * .42, s * .19, a, `hsl(${i % 2 ? 48 : 41},97%,${L}%)`); } c(0, 0, s * .48, `hsl(22,55%,${L - 32}%)`); }
    else if (f.k === 'clover') { e(s * .1, s * .8, s * .08, s * .55, -.15, `hsl(120,45%,${L - 20}%)`); [0, 1, 2].forEach(i => { const a = -Math.PI / 2 + i * TAU / 3; c(Math.cos(a) * s * .5 - Math.sin(a) * s * .2, Math.sin(a) * s * .5 + Math.cos(a) * s * .2, s * .36, `hsl(118,55%,${L - 10}%)`); c(Math.cos(a) * s * .5 + Math.sin(a) * s * .2, Math.sin(a) * s * .5 - Math.cos(a) * s * .2, s * .36, `hsl(118,55%,${L - 7}%)`); }); }
    else if (f.k === 'lily') { for (let i = 0; i < 8; i++) { const a = i * TAU / 8; e(Math.cos(a) * s * .55, Math.sin(a) * s * .55, s * .55, s * .25, a, i % 2 ? `hsl(330,80%,${L + 17}%)` : `hsl(325,85%,${L + 27}%)`); } c(0, 0, s * .34, `hsl(46,95%,${L}%)`); }
    else mapleLeaf(s * 1.15, `hsl(14,88%,${L - 2}%)`, `hsl(8,80%,${L - 20}%)`);
    cx.restore();
  }
  function mapleLeaf(s, col, vein) {
    const P = [[0, -1], [.2, -.55], [.45, -.68], [.42, -.25], [.95, -.35], [.75, 0], [.9, .2], [.35, .42], [.4, .62], [0, .5]];
    cx.fillStyle = cx.strokeStyle = col; cx.lineJoin = 'round'; cx.lineWidth = s * .1; cx.beginPath(); P.forEach(([x, y]) => cx.lineTo(x * s, y * s)); P.slice().reverse().forEach(([x, y]) => cx.lineTo(-x * s, y * s)); cx.closePath(); cx.fill(); cx.stroke();
    cx.strokeStyle = vein; cx.lineCap = 'round'; cx.lineWidth = s * .07; cx.beginPath(); cx.moveTo(0, s); cx.lineTo(0, -s * .7); [-1, 1].forEach(d => { cx.moveTo(0, s * .4); cx.lineTo(d * s * .6, -s * .15); }); cx.stroke();
  }

  function drawCr() {
    if (rexy() && cr.stomp > 0) { cx.save(); cx.translate(W / 2, H / 2); cx.scale(1.025, 1.025); cx.translate(-W / 2 + Math.sin(tSec * 55) * 3 * cr.stomp, -H / 2 + Math.cos(tSec * 47) * 6 * cr.stomp); drawLand(); cx.restore(); } else drawLand(); // his stomps shake the ground
    const t = cr, S = t.S, n = night(), wolf = wolfy(), spin = crSpin(), yaw = t.yaw + spin, by = t.yaw * .6 + spin, pit = t.pit;
    const ell = (x, y, a, b, r, col) => { cx.fillStyle = col; cx.beginPath(); cx.ellipse(x, y, Math.max(.001, a), Math.max(.001, b), r, 0, TAU); cx.fill(); };
    const blob = (x, y, z, rx, ry, rz, yw, pt, col, hi) => {
      const p = touPr(x, y, z, yw, pt), c = Math.cos(yw), s = Math.sin(yw), w = Math.sqrt(rx * rx * c * c + rz * rz * s * s) * p.k, h = Math.sqrt(ry * ry * Math.cos(pt) ** 2 + rz * rz * Math.sin(pt) ** 2) * p.k;
      if (hi) { const r = Math.max(w, h), g = cx.createRadialGradient(p.x - w * .3, p.y - h * .45, r * .05, p.x, p.y, r * 1.05); g.addColorStop(0, hi); g.addColorStop(1, col); col = g; }
      ell(p.x, p.y, w, h, 0, col);
    };
    const run = l => l.sort((a, b) => a[0] - b[0]).forEach(i => i[1]()), zOf = (x, y, z, yw, pt) => touPr(x, y, z, yw, pt).z, mix = (a, b, u) => a + (b - a) * u;
    // a row of rounded slices from one point to another: legs, tail, ears, snout
    const tube = (a, b, ra, rb, col, yw, pt, N = 12, rz) => { const flip = zOf(...a, yw, pt) > zOf(...b, yw, pt); for (let j = 0; j <= N; j++) { const u = (flip ? N - j : j) / N, r = mix(ra, rb, u); blob(mix(a[0], b[0], u), mix(a[1], b[1], u), mix(a[2], b[2], u), r, r, rz ? r * rz : r, yw, pt, typeof col === 'function' ? col(u) : col); } };
    // a pointed tuft of fur
    const tuft = (x, y, len, w, ang, col) => { cx.save(); cx.translate(x, y); cx.rotate(ang); cx.fillStyle = col; cx.beginPath(); cx.moveTo(-len * .3, 0); cx.quadraticCurveTo(-len * .1, -w * 1.15, len * .35, -w * .6); cx.quadraticCurveTo(len * .75, -w * .1, len, w * .25); cx.quadraticCurveTo(len * .5, w * 1.1, -len * .1, w * .9); cx.closePath(); cx.fill(); cx.restore(); };
    // little fur strokes in staggered rows on a round surface
    const fur = (c, q, yw, pt, els, mid, cols, step, col) => { cx.strokeStyle = col; cx.lineCap = 'round'; cx.lineWidth = .016; cx.beginPath(); els.forEach((el, i) => { for (let j = 0; j < cols + i % 2; j++) {
      const a = mid + (j - (cols + i % 2 - 1) / 2) * step, ce = Math.cos(el), nx = Math.sin(a) * ce, ny = Math.sin(el), nz = Math.cos(a) * ce, v = nz * Math.cos(yw) - nx * Math.sin(yw); if (v < .4) continue;
      const p = touPr(c[0] + q[0] * nx, c[1] + q[1] * ny, c[2] + q[2] * nz, yw, pt), k = Math.min(1, .3 + v * .8); cx.moveTo(p.x - .034 * k, p.y - .022); cx.quadraticCurveTo(p.x - .012 * k, p.y + .012, p.x, p.y + .03); cx.quadraticCurveTo(p.x + .012 * k, p.y + .012, p.x + .034 * k, p.y - .022); } }); cx.stroke(); };
    // a spot on a round head: where it lands and how much it faces us
    const on = (c, q, a, el) => { const ce = Math.cos(el), nx = Math.sin(a) * ce, ny = Math.sin(el), nz = Math.cos(a) * ce, p = touPr(c[0] + q[0] * nx, c[1] + q[1] * ny, c[2] + q[2] * nz, yaw, pit), z1 = nz * Math.cos(pit) - ny * Math.sin(pit); p.v = z1 * Math.cos(yaw) - nx * Math.sin(yaw); return p; };
    const shut = t.sleep > .5, joy = t.giggle > .2 || t.dance > 0 || (wolf && t.talk > .08);
    const eye = (p, r, rim, iris, iris2, d, lid) => { if (p.v < .38) return; cx.save(); cx.translate(p.x, p.y); cx.scale(Math.min(1, (p.v - .15) * 1.7), Math.min(1, (p.v - .15) * 3)); cx.lineCap = 'round'; cx.strokeStyle = '#17121f'; cx.lineWidth = r * .36;
      if (shut) { cx.beginPath(); cx.arc(0, -r * .25, r * .8, Math.PI * .15, Math.PI * .85); cx.stroke(); }
      else if (joy) { cx.beginPath(); cx.arc(0, r * .35, r * .8, Math.PI * 1.13, Math.PI * 1.87); cx.stroke(); }
      else { const o = Math.max(.1, 1 - t.blink); ell(0, 0, r * 1.2, r * 1.22 * o, 0, rim); if (o > .3) { cx.save(); cx.beginPath(); cx.ellipse(0, 0, r * 1.03, r * 1.05 * o, 0, 0, TAU); cx.clip(); ell(0, 0, r * 1.04, r * 1.06, 0, '#fff'); const px = t.lx * r * .2, py = t.ly * r * .18; ell(px, py, r * .88, r * .92, 0, iris); ell(px, py + r * .24, r * .68, r * .58, 0, iris2); ell(px, py, r * .64, r * .69, 0, '#17121f'); ell(px - r * .24, py - r * .3, r * .27, r * .28, 0, '#fff'); ell(px + r * .28, py + r * .3, r * .13, r * .13, 0, 'rgba(255,255,255,.85)'); cx.restore(); if (lid) { cx.save(); cx.beginPath(); cx.ellipse(0, 0, r * 1.26, r * 1.28 * o, 0, 0, TAU); cx.clip(); cx.rotate(-d * .07); cx.fillStyle = lid; cx.fillRect(-r * 2, -r * 2, r * 4, r * 1.28); cx.fillStyle = '#17121f'; cx.fillRect(-r * 2, -r * .76, r * 4, r * .18); cx.restore(); } } }
      cx.restore(); };
    const blush = (p, r) => { if (p.v < .1) return; cx.save(); cx.translate(p.x, p.y); cx.scale(Math.min(1, p.v * 1.5), .8); const al = (n ? .1 : .14) + t.giggle * .4, g = cx.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `hsla(352,92%,70%,${al})`); g.addColorStop(.55, `hsla(352,92%,71%,${al * .75})`); g.addColorStop(1, 'hsla(352,92%,72%,0)'); ell(0, 0, r, r, 0, g); cx.restore(); };

    treats.forEach(f => { if (f.t < .5) drawTreat(f); });
    cx.save(); cx.translate(t.x, t.y); cx.scale(S, S);
    { const up = Math.max(0, ((t.gy || t.y) - t.y) / S); ell(0, 1.17 + up, .72 * (1 - Math.min(.4, up * .5)), .1, 0, wolf ? 'rgba(50,65,135,.32)' : 'rgba(25,40,15,.32)'); }
    cx.rotate(Math.sin(tSec * 26) * t.giggle * .04 + (t.dance > 0 ? Math.sin(tSec * 7) * .1 : 0) + (t.romp ? Math.sin(t.yaw) * .1 : 0));
    const g = 1 + t.gulp * .06 * Math.sin(t.gulp * 9) + Math.sin(tSec * 2) * .012, body = [], head = [];
    if (wolf) wolfBody(); else if (rexy()) rexBody(); else if (phanty()) eleBody(); else if (bisony()) bisonBody(); else mooseBody();
    run(body);
    cx.translate(0, crHeadY()); const hk = crHeadK(); cx.scale(hk, hk); cx.rotate(t.sleep * .1 + (t.look && !ptrs.size ? Math.sin(tSec * 1.4) * .05 : 0));
    if (wolf) wolfHead(); else if (rexy()) rexHead(); else if (phanty()) eleHead(); else if (bisony()) bisonHead(); else mooseHead();
    run(head); cx.restore();
    treats.forEach(f => { if (f.t >= .5) drawTreat(f); });
    if (wolf) drawSnowfall();

    function wolfBody() {
      const G = n ? '#3f465e' : '#5f6a86', Gh = n ? '#565e7a' : '#8a96b2', Wt = n ? '#b9bed2' : '#f6f8ff', Ws = n ? '#949bb8' : '#d5dcf0';
      const wg = Math.sin(tSec * (t.wag > 0 ? 15 : 2.2)) * (t.wag > 0 ? .55 : .14);
      body.push([zOf(.3, .8, -.5, by, 0) - .1, () => { // big fluffy tail
        const P = []; for (let j = 0; j <= 18; j++) { const u = j / 18, a = .95 + wg * (.4 + u * .6) - u * .75; P.push([Math.sin(a) * u * 1.02 + .08, .98 - Math.cos(a) * u * .8, -.4 - u * .05, .1 + .14 * Math.sin(Math.PI * Math.pow(u, .8) * .93), u]); }
        P.forEach(([x, y, z, r, u]) => blob(x, y, z, r, r, r, by, 0, u > .74 ? Wt : u > .62 ? Ws : G));
        const e = touPr(...P[18].slice(0, 3), by, 0), q = touPr(...P[15].slice(0, 3), by, 0), an = Math.atan2(e.y - q.y, e.x - q.x); [-.5, 0, .5].forEach(o => tuft(e.x, e.y, .2 - Math.abs(o) * .1, .06, an + o, Wt));
        [5, 8, 11].forEach(j => { const a = touPr(...P[j].slice(0, 3), by, 0), b = touPr(...P[j + 1].slice(0, 3), by, 0), an2 = Math.atan2(b.y - a.y, b.x - a.x); [-1, 1].forEach(d => tuft(a.x - Math.sin(an2) * d * P[j][3] * .8, a.y + Math.cos(an2) * d * P[j][3] * .8, .13, .045, an2 + d * .5, G)); });
      }]);
      body.push([0, () => { blob(0, .45, 0, .37 * g, .68, .4 * g, by, 0, G, Gh); fur([0, .45, 0], [.36, .67, .39], by, 0, [-.2, .1, .4, .7], Math.PI, 4, .5, n ? 'rgba(20,22,45,.35)' : 'rgba(60,70,105,.35)'); }]);
      [-1, 1].forEach(d => { // big shoulders, then haunches and back paws
        body.push([zOf(d * .34, .35, .08, by, 0) + .05, () => blob(d * .24, .34, .06, .2, .33, .27, by, 0, G, Gh)]);
        body.push([zOf(d * .4, .85, .08, by, 0), () => blob(d * .27, .88, .04, .18, .27, .3, by, 0, G, Gh)]);
        body.push([zOf(d * .42, 1.1, .36, by, 0), () => { blob(d * .335, 1.1, .28, .125, .08, .18, by, 0, Ws, Wt); }]);
        body.push([zOf(d * .17, .85, .4, by, 0) + .12, () => { // front legs
          tube([d * .16, .48, .22], [d * .155, 1.08, .32], .13, .1, u => u > .55 ? Wt : u > .4 ? Ws : G, by, 0, 14); blob(d * .155, 1.1, .38, .135, .092, .17, by, 0, Ws, Wt);
          if (Math.cos(by) > .2) { cx.strokeStyle = n ? '#6c7391' : '#a4aecb'; cx.lineWidth = .02; cx.lineCap = 'round'; cx.beginPath(); [-.045, .045].forEach(o => { const p = touPr(d * .155 + o, 1.09, .54, by, 0); cx.moveTo(p.x, p.y); cx.lineTo(p.x, p.y + .06); }); cx.stroke(); }
        }]);
      });
      body.push([zOf(0, .4, .34, by, 0) + .02, () => { // snowy chest, with a shaggy edge
        if (Math.cos(by) < -.1) return; blob(0, .36, .15, .26 * g, .42, .29 * g, by, 0, Ws, Wt);
        for (let r = 0; r < 3; r++) for (let i = -3; i <= 3; i++) { if ((i + 3 + r) % 2) continue; const a = i * .3, p = touPr(Math.sin(a) * .26, .34 + r * .15, .15 + Math.cos(a) * .29, by, 0); tuft(p.x, p.y, .17, .05, Math.PI / 2 - Math.sin(a) * .5, r % 2 ? Wt : Ws); }
      }]);
    }
    function wolfHead() {
      const G = n ? '#3f465e' : '#5f6a86', Gh = n ? '#59617e' : '#8d99b5', D = n ? '#272b3e' : '#39415a', Wt = n ? '#c0c5d8' : '#fbfcff', Ws = n ? '#979eba' : '#d9e0f2', C = [0, 0, 0], Q = [.48, .42, .42], back = Math.cos(yaw) < -.1;
      // shaggy ruff all around his cheeks
      head.push([-.6, () => { for (let k = 0; k < 2; k++) for (let i = 0; i <= 14; i++) { const a = -.3 + (i + k * .5) / 14.5 * (Math.PI + .6), c = Math.cos(a), sn = Math.sin(a), low = sn > .3 && !back; tuft(c * (.38 - k * .03), .05 + sn * (.34 - k * .05), .25 + Math.abs(c) * .05, .14, a + c * .45, k ? (low ? Wt : G) : (low ? Ws : D)); } }]);
      [-1, 1].forEach(d => { // ears: soft cones that swivel and twitch
        const tw = Math.sin(tSec * 20 + d) * t.ears * .1 + t.sleep * .1 + (t.talk > .1 ? .06 : 0), a = [d * .27, -.27, -.04], b = [d * (.41 + tw), -.7 + t.sleep * .12 + Math.abs(tw) * .3, -.02];
        head.push([zOf(d * .3, -.35, -.04, yaw, pit) - .1, () => { tube(a, b, .195, .03, u => u > .72 ? D : G, yaw, pit, 20, .6); if (!back) { const f = [d * .285, -.31, .08], e = [d * (.39 + tw), -.57 + t.sleep * .1, .03]; tube(f, e, .105, .018, n ? '#6d5a6c' : '#b996a6', yaw, pit, 12, .4); [-.05, .02].forEach((o, i) => { const p = touPr(f[0] - d * (.06 + o), f[1] + .04, .15, yaw, pit); tuft(p.x, p.y, .2 - i * .04, .045, -Math.PI / 2 + d * (.25 + i * .2), Wt); }); } }]);
      });
      head.push([0, () => { blob(...C, ...Q, yaw, pit, G, Gh); fur(C, Q, yaw, pit, [-1, -.7, -.4, -.05, .3], Math.PI, 5, .5, n ? 'rgba(20,22,45,.4)' : 'rgba(60,70,105,.4)'); }]);
      head.push([.05, () => { if (back) return; // white mask, dark blaze, brow spots
        [-1, 1].forEach(d => { if (Math.cos(yaw + d * .7) > -.1) blob(d * .18, .12, .13, .235, .23, .29, yaw, pit, Ws, Wt); });
        for (let i = 0; i < 5; i++) [0, -1, 1].forEach(d => { if (d && i > 2) return; const a = d * (.24 - i * .05), el = -1.18 + i * .15, p = on(C, Q, a, el), q = on(C, Q, a * .8, el + .3); if (p.v < .1 || q.v < .1) return; const k = Math.min(1, .3 + p.v * .8), len = Math.hypot(q.x - p.x, q.y - p.y); tuft(p.x, p.y, Math.max(.06, len * (d ? .95 : 1.25)), (d ? .04 : .055 - i * .005) * k, Math.atan2(q.y - p.y, q.x - p.x), D); });
        [-1, 1].forEach(d => { const p = on(C, Q, d * .5, -.68); if (p.v > .38) ell(p.x, p.y, .1 * Math.min(1, p.v * 1.1), .04, d * .12, Wt); });
      }]);
      [-1, 1].forEach(d => { const p = on(C, [.47, .42, .44], d * .54, -.33); head.push([d * Math.sin(yaw) < -.2 ? 1.5 : .1 + p.v * .28, () => { eye(p, .1, '#262a3d', n ? '#8a5a1c' : '#c97f14', n ? '#c49a40' : '#ffc545', d, D); }]); const q = on([0, .1, .1], [.42, .3, .34], d * .95, .22); head.push([.12 + q.v * .2, () => blush(q, .11)]); });
      head.push([zOf(0, .15, .6, yaw, pit) + (Math.cos(yaw) > 0 ? .2 : -.3), () => { // muzzle, tongue and nose
        const op = t.mouth, N = 16, fwd = Math.cos(yaw) >= 0, J = s => [0, .245 + s * .3 * Math.sin(op * .75) + s * .02, .26 + s * .33 * Math.cos(op * .75)];
        if (op > .06) { tube(J(0), J(1), .16, .1, Ws, yaw, pit, N); tube([0, .215, .3], [0, mix(.205, J(.85)[1] - .05, .8), .55], .13, .085, '#7a2337', yaw, pit, 10); if (!(t.talk > .1)) { const T = [0, J(.9)[1] + .03, J(.9)[2] + .07]; tube([0, .235, .36], T, .085, .078, n ? '#c55f78' : '#ff8ea5', yaw, pit, 12, .6); const a = touPr(0, T[1] - .05, T[2] + .06, yaw, pit), b = touPr(0, T[1] + .035, T[2] + .07, yaw, pit); if (fwd) { cx.strokeStyle = 'rgba(190,50,85,.5)'; cx.lineWidth = .016; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(b.x, b.y); cx.stroke(); } } }
        for (let j = 0; j <= N; j++) { const s = (fwd ? j : N - j) / N; blob(0, .145 + s * .025, .3 + s * .36, .235 - .08 * s, .175 - .055 * s, .06, yaw, pit, s > .5 ? Wt : Ws); }
        for (let j = 0; j <= N; j++) { const s = (fwd ? j : N - j) / N; blob(0, .085 + s * .025, .31 + s * .34, .11 - .045 * s, .1 - .035 * s, .05, yaw, pit, s < .55 ? G : Gh); }
        if (fwd) { const P = (x, y, z) => touPr(x, y, z, yaw, pit); cx.strokeStyle = '#2b2a3b'; cx.lineWidth = .022; cx.lineCap = cx.lineJoin = 'round';
          if (op < .25) { const a = P(0, .175, .72), b = P(0, .23, .7); cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(b.x, b.y); [-1, 1].forEach(d => { if (Math.cos(yaw + d * .9) < 0) return; const c1 = P(d * .05, .295, .66), e = P(d * .15, .235, .52); cx.moveTo(b.x, b.y); cx.quadraticCurveTo(c1.x, c1.y, e.x, e.y); }); cx.stroke(); }
          [[.075, .185, .6], [.1, .155, .55], [.105, .2, .53]].forEach(([x, y, z]) => [-1, 1].forEach(d => { if (Math.cos(yaw + d * .6) < .1) return; const p = P(d * x, y, z + .05); ell(p.x, p.y, .009, .009, 0, 'rgba(70,75,105,.6)'); }));
        }
        blob(0, .11, .67, .1, .075, .06, yaw, pit, '#1d1a29'); if (fwd) { const p = touPr(-.022, .08, .73, yaw, pit); ell(p.x, p.y, .032, .017, -.2, 'rgba(255,255,255,.6)'); }
      }]);
    }

    function rexPal() { return { G: n ? '#2f6b45' : '#3f9e58', Gh: n ? '#458559' : '#74cc74', D: n ? '#1f4a35' : '#25703f', Y: n ? '#a39a62' : '#f2df90', Ys: n ? '#857d50' : '#d9bf68', O: n ? '#b0592a' : '#ff8a35', Od: n ? '#8a4322' : '#e0651f', claw: n ? '#c2bba8' : '#fff3da' }; }
    // a rounded back plate
    function plate(P, a, w, h, col, dk) { if (h < .01) return; cx.save(); cx.translate(P.x, P.y); cx.rotate(a); [[1.22, dk], [1, col]].forEach(([k, c]) => { cx.fillStyle = c; cx.beginPath(); cx.moveTo(-w * k, .03); cx.quadraticCurveTo(-w * .55 * k, -h * .75 * k, 0, -h * k); cx.quadraticCurveTo(w * .55 * k, -h * .75 * k, w * k, .03); cx.fill(); }); cx.restore(); }
    function rexBody() {
      const { G, Gh, D, Y, Ys, O, Od, claw } = rexPal(), sw = Math.sin(tSec * (t.wag > 0 ? 9 : 1.8)) * (t.wag > 0 ? .5 : .16);
      body.push([zOf(.3, .8, -.55, by, 0) - .12, () => { // long striped tail with plates
        const P = []; for (let j = 0; j <= 24; j++) { const u = j / 24, a = .75 + sw * u + u * .35; P.push([Math.sin(a) * u * 1.15, .72 + u * .2 - u * u * .42, -.3 - u * .32 * Math.cos(a), .3 * Math.pow(1 - u, .8) + .035, u]); }
        for (let j = 3; j < 23; j += 3) { const a = touPr(...P[j].slice(0, 3), by, 0), b = touPr(...P[j + 1].slice(0, 3), by, 0), an = Math.atan2(b.y - a.y, b.x - a.x); plate({ x: a.x, y: a.y - P[j][3] * .85 }, Math.cos(an) >= 0 ? an : an + Math.PI, .07 * (1.2 - P[j][4]), .19 * (1.15 - P[j][4]), O, Od); }
        P.forEach(([x, y, z, rr2, u], j) => blob(x, y, z, rr2, rr2, rr2, by, 0, j % 5 > 3 ? D : G)); }]);
      body.push([0, () => { blob(0, .42, -.02, .4 * g, .56, .44 * g, by, 0, G, Gh); if (Math.cos(by) < -.1) for (let i = 0; i < 4; i++) { const a = touPr(0, .05 + i * .2, -.45, by, 0); plate(a, 0, .08, .19, O, Od); } }]);
      body.push([zOf(0, .45, .3, by, 0) - .02, () => { if (Math.cos(by) < -.1) return; blob(0, .46, .13, .29 * g, .48, .34 * g, by, 0, Ys, Y); cx.strokeStyle = n ? 'rgba(80,70,30,.5)' : 'rgba(180,140,50,.55)'; cx.lineWidth = .018; cx.lineCap = 'round'; cx.beginPath(); for (let i = 0; i < 5; i++) { const y = .3 + i * .135, w = .24 * Math.sqrt(1 - Math.pow((y - .5) / .55, 2)), a = touPr(-w, y, .36, by, 0), b = touPr(w, y, .36, by, 0), c = touPr(0, y + .05, .47, by, 0); cx.moveTo(a.x, a.y); cx.quadraticCurveTo(c.x, c.y, b.x, b.y); } cx.stroke(); }]);
      [-1, 1].forEach(d => {
        const lift = t.stomp > 0 ? Math.max(0, Math.sin(tSec * 16 + (d > 0 ? Math.PI : 0))) * t.stomp * .16 : 0;
        body.push([zOf(d * .34, .85, .12, by, 0) + .06, () => { // powerful legs, three big claws
          blob(d * .34, .74 - lift * .6, .0, .2, .31, .31, by, 0, G, Gh); tube([d * .35, .9 - lift, .0], [d * .35, 1.06 - lift, .08], .125, .115, G, by, 0, 6); blob(d * .35, 1.09 - lift, .2, .175, .095, .24, by, 0, D, G);
          [0, 1].forEach(i => { const p = touPr(d * (.5 - i * .02), .6 + i * .15 - lift * .6, .08, by, 0); if (Math.cos(by + d * .8) > .1) ell(p.x, p.y, .055, .022, d * -.3, D); });
          if (Math.cos(by) > .1) [-.1, 0, .1].forEach(o => { const p = touPr(d * .35 + o, 1.1 - lift, .42 - Math.abs(o) * .5, by, 0); cx.fillStyle = claw; cx.beginPath(); cx.moveTo(p.x - .04, p.y - .02); cx.quadraticCurveTo(p.x, p.y - .06, p.x + .04, p.y - .02); cx.quadraticCurveTo(p.x + .025, p.y + .05, p.x, p.y + .075); cx.quadraticCurveTo(p.x - .025, p.y + .05, p.x - .04, p.y - .02); cx.fill(); });
        }]);
        body.push([zOf(d * .3, .35, .5, by, 0) + .25, () => { // famously tiny arms
          const w = Math.sin(tSec * 22 + d) * (t.giggle > .1 || t.dance > 0 ? .1 : 0) + Math.sin(tSec * 2 + d) * .012 + (t.talk > .1 ? -.1 : 0), a = [d * .31, .3, .26], b = [d * .35, .43 + w * .3, .42], c = [d * .25, .4 + w, .56]; tube(a, b, .085, .062, G, by, 0, 8); tube(b, c, .062, .05, Gh, by, 0, 8);
          [-1, 1].forEach(o => { const p = touPr(c[0] + o * .03, c[1], c[2] + .03, by, 0); tuft(p.x, p.y, .07, .022, Math.PI / 2 + o * -.35, claw); });
        }]);
      });
      t.stomp = Math.max(0, (t.stomp || 0) - .016);
    }
    function rexHead() {
      const { G, Gh, D, Y, Ys, O, Od, claw } = rexPal(), C = [0, -.1, -.02], Q = [.4, .37, .4], fwd = Math.cos(yaw) >= 0, op = t.mouth;
      [-1.05, -1.4, -1.75, -2.1, -2.5].forEach((el, i) => { const q = [0, C[1] + Q[1] * Math.sin(el) * .97, C[2] + Q[2] * Math.cos(el) * .97], p = touPr(...q, yaw, pit); head.push([zOf(...q, yaw, pit) > .12 ? .06 + (4 - i) * .001 : -.02 - i * .01, () => plate(p, Math.sin(yaw) * -(i - 1) * .2, .085, (.17 + (i === 1 || i === 2 ? .05 : 0)) * (.85 + t.ears * .35 * Math.abs(Math.sin(tSec * 18 + i))), O, Od)]); });
      head.push([0, () => { blob(...C, ...Q, yaw, pit, G, Gh); }]);
      head.push([.05, () => { [-1, 1].forEach(d => [0, 1, 2].forEach(i => { const p = on(C, Q, d * (1.15 + i * .05), -.5 + i * .3); if (p.v > .1) ell(p.x, p.y, .075 * Math.min(1, p.v + .3), .026, d * -.35, D); })); }]);
      [-1, 1].forEach(d => { const p = on(C, [.4, .37, .42], d * .66, -.42), near = d * Math.sin(yaw) < -.2; head.push([near ? 1.5 : .1 + p.v * .28, () => { if (p.v > .38) ell(p.x, p.y - .02, .15 * Math.min(1, p.v * 1.1), .15, 0, G); eye(p, .108, '#1d2b20', n ? '#a5701c' : '#f0a020', n ? '#c99a3a' : '#ffd050', d, D); }]); const q = on(C, [.4, .37, .42], d * .95, .25); head.push([.09, () => blush(q, .1)]); });
      head.push([zOf(0, .1, .5, yaw, pit) + (fwd ? .3 : -.4), () => { // the big jaws
        const N = 18, A = op * .62, jaw = (u, dy) => [0, .2 + (dy || 0) + u * .42 * Math.sin(A), .16 + u * .4 * Math.cos(A)], P = (x, y, z) => touPr(x, y, z, yaw, pit), each = f => { for (let j = 0; j <= N; j++) f((fwd ? j : N - j) / N); };
        each(u => { const q = jaw(u, .045); blob(0, q[1], q[2], .3 - .05 * u * u, .1 - .02 * u, .07, yaw, pit, Ys, u > .95 ? Y : null); });
        if (op > .06) { each(u => { const q = jaw(u * .9, -.02); blob(0, q[1], q[2], .255 - .045 * u, .05, .05, yaw, pit, '#7a2338'); }); blob(0, .17 + op * .06, .3, .24, .08 + op * .07, .14, yaw, pit, '#5e1a2c'); each(u => { const q = jaw(.15 + u * .62, -.05); blob(0, q[1], q[2], .13 - .03 * u, .035, .05, yaw, pit, n ? '#c55f78' : '#ff8ea5'); }); if (fwd) for (let i = -2; i <= 2; i++) { const q = jaw(.97), p = P(i * .085, q[1] - .03, q[2] - Math.abs(i) * .02); tuft(p.x, p.y, .055, .028, -Math.PI / 2, claw); } }
        if (fwd) { for (let i = -3; i <= 3; i++) { const p = P(i * .075, .2, .59 - Math.abs(i) * .025); tuft(p.x, p.y, .075, .034, Math.PI / 2, claw); } [-1, 1].forEach(d => { if (Math.cos(yaw + d * 1.2) > .1) for (let i = 0; i < 4; i++) { const p = P(d * .285, .19, .5 - i * .085); tuft(p.x, p.y, .07, .03, Math.PI / 2, claw); } }); }
        each(u => blob(0, .08 + u * .025, .16 + u * .4, .325 - .05 * u * u, .165 - .025 * u, .09, yaw, pit, G, u > .95 ? Gh : null));
        if (!fwd) return;
        [-1, 1].forEach(d => { const v = Math.cos(yaw + d * .4); if (v < .15) return; const p = P(d * .1, .02, .63); ell(p.x, p.y, .036 * v, .026 + (t.talk > .1 ? .01 : 0), d * -.4, D); });
        { const p = P(-.08, .0, .6); ell(p.x, p.y - .03, .07, .02, -.15, 'rgba(255,255,255,.3)'); }
        [-1, 1].forEach(d => { if (Math.cos(yaw + d * .9) < .15) return; [0, 1].forEach(i => { const p = P(d * (.2 + i * .05), -.045 + i * .05, .42 - i * .1); ell(p.x, p.y, .04, .018, d * .3, D); }); });
        if (op < .12) { cx.strokeStyle = D; cx.lineWidth = .02; cx.lineCap = 'round'; cx.beginPath(); for (let i = -7; i <= 7; i++) { const x = i / 7 * .315, p = P(x, .205 - Math.pow(Math.abs(i) / 7, 2.4) * .095, .63 - Math.pow(Math.abs(i) / 7, 3) * .2); cx.lineTo(p.x, p.y); } cx.stroke(); }
      }]);
    }
    function eleBody() {
      const B = n ? '#4a5572' : '#7486ab', Bh = n ? '#616d8c' : '#9fb0d0', D = n ? '#37405a' : '#566689', nail = n ? '#a8a9b5' : '#f3ecdf';
      body.push([zOf(0, .4, -.7, by, 0) - .02, () => { const w = Math.sin(tSec * (t.wag > 0 ? 14 : 2)) * .2, a = touPr(0, .25, -.6, by, 0), e = touPr(w, .8, -.72, by, 0); cx.strokeStyle = D; cx.lineWidth = .05; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(e.x, e.y); cx.stroke(); tuft(e.x, e.y, .15, .045, Math.PI / 2 - w, '#2c2c3c'); }]);
      [-1, 1].forEach(d => {
        const leg = (x, z, lift, c1) => { tube([x, .55, z], [x, 1.06 - lift, z + .02], .215, .195, c1, by, 0, 12); if (Math.cos(by) > .1) [-.1, 0, .1].forEach(o => { const p = touPr(x + o, 1.13 - lift, z + .2 - Math.abs(o) * .3, by, 0); cx.fillStyle = nail; cx.beginPath(); cx.ellipse(p.x, p.y, .045, .05, 0, Math.PI, 0); cx.fill(); }); };
        body.push([zOf(d * .32, .9, -.34, by, 0) - .03, () => leg(d * .32, -.34, 0, D)]);
        const lift = t.stomp > 0 ? Math.max(0, Math.sin(tSec * 16 + (d > 0 ? Math.PI : 0))) * t.stomp * .14 : 0;
        body.push([zOf(d * .3, .9, .26, by, 0) + .04, () => { leg(d * .3, .24, lift, B); cx.strokeStyle = 'rgba(40,50,80,.3)'; cx.lineWidth = .016; cx.lineCap = 'round'; cx.beginPath(); [.84, .92].forEach(y => { const a = touPr(d * .3 - .09, y - lift, .43, by, 0), b = touPr(d * .3 + .09, y - lift, .43, by, 0); cx.moveTo(a.x, a.y); cx.quadraticCurveTo((a.x + b.x) / 2, a.y + .035, b.x, b.y); }); if (Math.cos(by) > .2) cx.stroke(); }]);
      });
      t.stomp = Math.max(0, (t.stomp || 0) - .016);
      body.push([0, () => { blob(0, .36, -.04, .58 * g, .56, .62 * g, by, 0, B, Bh); }]);
      body.push([zOf(0, .45, .3, by, 0) - .1, () => { if (Math.cos(by) > -.1) blob(0, .45, .16, .4 * g, .4, .44 * g, by, 0, n ? '#5a6684' : '#90a2c5', n ? '#6b7795' : '#b4c3de'); }]);
    }
    function eleHead() {
      const B = n ? '#4e5a78' : '#7b8db3', Bh = n ? '#68749a' : '#aebddb', D = n ? '#37405a' : '#566689', C = [0, -.06, 0], Q = [.46, .46, .42], fwd = Math.cos(yaw) >= 0;
      [-1, 1].forEach(d => { // great big ears that fan and flap
        const f = .3 + Math.sin(tSec * 1.6) * .14 + t.ears * Math.sin(tSec * 15) * .6 + (t.talk > .1 ? -.2 : 0) + (t.dance > 0 ? Math.sin(tSec * 14) * .3 : 0) + t.sleep * .3;
        const E = [[.26, -.36], [.5, -.62], [.82, -.6], [1.05, -.34], [1.04, .04], [.88, .36], [.66, .58], [.5, .42], [.32, .2]], pt3 = (x, y, k) => { const X = .62 + (x - .62) * k, Y = -.04 + (y + .04) * k; return touPr(d * (.26 + (X - .26) * Math.cos(f)), Y, -.08 - (X - .26) * Math.sin(f) + (k < 1 ? .02 : 0), yaw, pit); };
        const path3 = k => { const q = E.map(([x, y]) => pt3(x, y, k)); cx.beginPath(); q.forEach((a, i) => { const b = q[(i + 1) % q.length], mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; if (!i) { const z = q[q.length - 1]; cx.moveTo((z.x + a.x) / 2, (z.y + a.y) / 2); } cx.quadraticCurveTo(a.x, a.y, mx, my); }); cx.closePath(); };
        head.push([zOf(d * .6, 0, -.2, yaw, pit) - .12, () => { cx.lineJoin = 'round'; path3(1); cx.fillStyle = cx.strokeStyle = D; cx.lineWidth = .05; cx.stroke(); cx.fillStyle = B; cx.fill(); if (Math.cos(yaw + d * .5) > -.2) { path3(.74); cx.fillStyle = n ? '#7c6480' : '#d9a6bd'; cx.fill(); path3(.5); cx.fillStyle = n ? '#8a6f8c' : '#e6b9cb'; cx.fill(); } }]);
      });
      head.push([0, () => { blob(...C, ...Q, yaw, pit, B, Bh); [-1, 1].forEach(d => blob(d * .17, -.36, .02, .24, .19, .26, yaw, pit, B, Bh)); }]);
      head.push([.05, () => { if (!fwd) return; const p = on(C, Q, 0, -1.4); [-.5, -.15, .2, .55].forEach(o => tuft(p.x + o * .1, p.y - .03, .17, .022, -Math.PI / 2 + o + Math.sin(tSec * 2) * .1, '#3a3f55')); cx.strokeStyle = 'rgba(45,55,90,.28)'; cx.lineWidth = .018; cx.lineCap = 'round'; cx.beginPath(); [-.62, -.46].forEach((el, i) => { const a = on(C, Q, -.24 + i * .04, el), b = on(C, Q, .24 - i * .04, el), c = on(C, Q, 0, el + .05); cx.moveTo(a.x, a.y); cx.quadraticCurveTo(c.x, c.y, b.x, b.y); }); cx.stroke(); }]);
      [-1, 1].forEach(d => { const p = on(C, [.45, .46, .42], d * .74, -.12); head.push([.1 + p.v * .1, () => eye(p, .1, '#262a3d', n ? '#3c2a1c' : '#6b4424', n ? '#6e4d2e' : '#b57a3c')]); const q = on(C, [.45, .46, .42], d * .82, .38); head.push([.12 + q.v * .08, () => blush(q, .12)]); });
      head.push([.35, () => { // mouth and tusks, tucked under the trunk
        if (!fwd) return; const op = t.mouth; blob(0, .33 + op * .08, .24, .2, .12 + op * .03, .18, yaw, pit, B, Bh); if (op > .05) { blob(0, .32 + op * .05, .33, .165, .05 + op * .08, .11, yaw, pit, '#6f2233'); blob(0, .36 + op * .09, .36, .1, .045, .08, yaw, pit, n ? '#c55f78' : '#ff8ea5'); }
        [-1, 1].forEach(d => { if (Math.cos(yaw + d * .5) < .05) return; const I = n ? '#b9b2a0' : '#fff6e0'; for (let j = 0; j <= 14; j++) { const u = j / 14; blob(d * (.2 + u * .1), .24 + Math.sin(u * 1.9) * .2, .3 + u * .26, .062 * (1 - u * .72), .062 * (1 - u * .72), .05, yaw, pit, I); } });
      }]);
      head.push([fwd ? 2 : -.6, () => { // the trunk
        const N = 34, w = u => .165 - .1 * Math.pow(u, .75) + (u > .93 ? .012 : 0); for (let j = 0; j <= N; j++) { const u = j / N, q = trunkAt(u), a = w(u); ell(q.x, q.y, a + .014, a + .014, 0, D); }
        for (let j = 0; j <= N; j++) { const u = j / N, q = trunkAt(u), a = w(u); ell(q.x, q.y, a, a, 0, B); }
        for (let j = 0; j <= N; j++) { const u = j / N, q = trunkAt(u), a = w(u); ell(q.x - a * .28, q.y, a * .42, a * .42, 0, n ? 'rgba(120,135,175,.35)' : 'rgba(184,199,226,.5)'); }
        cx.strokeStyle = n ? 'rgba(25,32,55,.45)' : 'rgba(60,75,115,.42)'; cx.lineWidth = .016; cx.lineCap = 'round'; cx.beginPath(); for (let j = 2; j < 13; j++) { const u = j / 13.5, a = trunkAt(u - .02), b = trunkAt(u + .02), an = Math.atan2(b.y - a.y, b.x - a.x), q = trunkAt(u), k = w(u) * .72, nx = -Math.sin(an), ny = Math.cos(an), bx = Math.cos(an) * .03, by2 = Math.sin(an) * .03; cx.moveTo(q.x + nx * k, q.y + ny * k); cx.quadraticCurveTo(q.x + bx, q.y + by2, q.x - nx * k, q.y - ny * k); } cx.stroke();
        const e = trunkAt(1), f = trunkAt(.95), an = Math.atan2(e.y - f.y, e.x - f.x); cx.save(); cx.translate(e.x, e.y); cx.rotate(an); ell(.035, 0, .035, .058, 0, n ? '#7c5a70' : '#e3a5b8'); [-.024, .024].forEach(o => ell(.045, o, .012, .015, 0, '#5a3347')); cx.restore();
      }]);
    }
    function bisonBody() {
      const T = n ? '#6a4c30' : '#a8703c', Th = n ? '#836240' : '#cf9654', B = n ? '#3c2820' : '#5f3a24', Bh = n ? '#523a2d' : '#80523a', D = n ? '#241816' : '#38211a', hoof = '#211817', back = Math.cos(by) < -.1;
      body.push([zOf(0, .5, -.85, by, 0), () => { const w = Math.sin(tSec * (t.wag > 0 ? 14 : 2)) * .18, a = touPr(0, .3, -.82, by, 0), e = touPr(w, .78, -.95, by, 0); cx.strokeStyle = B; cx.lineWidth = .06; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(e.x, e.y); cx.stroke(); tuft(e.x, e.y, .2, .06, Math.PI / 2 - w, D); }]);
      body.push([zOf(0, .45, -.45, by, 0), () => blob(0, .45, -.42, .44, .44, .44, by, 0, B, Bh)]);
      [-1, 1].forEach(d => {
        body.push([zOf(d * .3, .9, -.55, by, 0), () => { tube([d * .3, .6, -.5], [d * .3, 1.03, -.52], .17, .1, B, by, 0, 10); blob(d * .3, 1.09, -.5, .13, .085, .14, by, 0, hoof); }]);
        const lift = t.stomp > 0 ? Math.max(0, Math.sin(tSec * 16 + (d > 0 ? Math.PI : 0))) * t.stomp * .14 : 0;
        body.push([zOf(d * .34, .85, .22, by, 0), () => { // shaggy front legs, like big furry pants
          tube([d * .34, .85, .16], [d * .34, 1.04 - lift, .2], .12, .11, D, by, 0, 6); blob(d * .34, 1.1 - lift, .24, .155, .095, .16, by, 0, hoof, '#4b3a36');
          blob(d * .35, .66 - lift * .5, .12, .23, .32, .25, by, 0, D, B); for (let i = 0; i < 6; i++) { const p = touPr(d * .35 + (i - 2.5) * .072, .84 - lift * .7, .2, by, 0); tuft(p.x, p.y, .2 - Math.abs(i - 2.5) * .02, .055, Math.PI / 2 + (i - 2.5) * -.1, i % 2 ? D : B); }
          if (Math.cos(by) > .2) { const a = touPr(d * .34, 1.05 - lift, .4, by, 0); cx.strokeStyle = 'rgba(0,0,0,.5)'; cx.lineWidth = .02; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(a.x, a.y + .1); cx.stroke(); }
        }]);
      });
      t.stomp = Math.max(0, (t.stomp || 0) - .016);
      body.push([.03, () => { // the great hump and woolly golden cape
        const c = touPr(0, .02, -.1, by, 0); for (let i = 0; i <= 38; i++) { const a = -Math.PI * 1.12 + i / 38 * Math.PI * 1.24; tuft(c.x + Math.cos(a) * .63, c.y + .08 + Math.sin(a) * .755, .15 + (i % 3) * .015, .1, a + .95 * Math.cos(a) + .25, i % 2 ? T : n ? '#62462c' : '#9f6936'); }
        blob(0, .08, -.1, .7 * g, .82, .56 * g, by, 0, T, Th);
        for (let r0 = 0; r0 < 4; r0++) for (let i = -4; i <= 4; i++) { const a = (i + (r0 % 2) * .5) * .36 + (back ? Math.PI : 0), el = -.75 + r0 * .33, x = Math.sin(a) * Math.cos(el), z = Math.cos(a) * Math.cos(el), v = z * Math.cos(by) - x * Math.sin(by); if (v < .25) continue; const p = touPr(x * .68, .08 + Math.sin(el) * .8, -.1 + z * .55, by, 0); tuft(p.x, p.y, .17, .038, Math.PI / 2 - p.x * .5, (i + r0) % 2 ? (n ? '#775637' : '#c48a4a') : (n ? '#66492e' : '#a56e38')); }
      }]);
      body.push([zOf(0, .55, .3, by, 0) + .05, () => { if (back) return; blob(0, .5, .16, .42 * g, .42, .34, by, 0, D, B); for (let i = -3; i <= 3; i++) { const p = touPr(i * .1, .8 - Math.abs(i) * .03, .36, by, 0); tuft(p.x, p.y, .18, .055, Math.PI / 2 - i * .08, i % 2 ? B : D); } }]);
    }
    function bisonHead() {
      const B = n ? '#3a2620' : '#59351f', Bh = n ? '#513830' : '#7b4e33', D = n ? '#201514' : '#321c14', M1 = n ? '#2c2224' : '#463130', M2 = n ? '#423437' : '#6a4c48', C = [0, -.02, 0], Q = [.45, .44, .4], fwd = Math.cos(yaw) >= 0;
      head.push([zOf(0, .5, .1, yaw, pit) - .4, () => { const p = touPr(0, .5, .16, yaw, pit), sw = Math.sin(tSec * 2.2) * .07 - t.lx * .1; for (let i = -4; i <= 4; i++) tuft(p.x + i * .062, p.y - Math.abs(i) * .035, .52 - Math.abs(i) * .065, .085, Math.PI / 2 - i * .09 + sw, i % 2 ? B : D); }]); // the beard
      [-1, 1].forEach(d => {
        const fl = Math.sin(tSec * 18 + d) * t.ears * .1;
        head.push([zOf(d * .5, 0, -.08, yaw, pit) - .06, () => { tube([d * .38, .0, -.06], [d * .66, .07 + fl, -.08], .1, .045, B, yaw, pit, 9, .6); const p = touPr(d * .62, .07 + fl, -.06, yaw, pit); tuft(p.x, p.y, .13, .05, d > 0 ? .45 : Math.PI - .45, D); }]);
        head.push([zOf(d * .55, -.25, 0, yaw, pit) > -.2 ? .3 : -.1, () => { // short, thick, curved horns, always in front of the eyes
          const at = u => { const v = 1 - u; return [d * (v * v * .34 + 2 * v * u * .86 + u * u * .68), v * v * -.27 + 2 * v * u * -.27 + u * u * -.75, .02 + u * .06]; }, N = 24, flip = Math.cos(yaw) * 0 - d * Math.sin(yaw) < 0;
          for (let j = 0; j <= N; j++) { const u = (flip ? N - j : j) / N, q = at(u), ra = .115 * Math.pow(1 - u, .65) + .018; blob(q[0], q[1], q[2], ra, ra, ra, yaw, pit, u > .72 ? (n ? '#2d2628' : '#43373a') : `hsl(38,${n ? 22 : 42}%,${(n ? 40 : 62) + u * 16 - (j % 5 === 0 ? 7 : 0)}%)`); }
          const a = touPr(...at(.25), yaw, pit), b = touPr(...at(.55), yaw, pit); if (fwd) { cx.strokeStyle = 'rgba(255,255,255,.4)'; cx.lineWidth = .025; cx.lineCap = 'round'; cx.beginPath(); cx.moveTo(a.x, a.y - .05); cx.quadraticCurveTo(b.x - d * .02, a.y - .06, b.x - d * .02, b.y); cx.stroke(); }
        }]);
      });
      head.push([0, () => { blob(...C, ...Q, yaw, pit, B, Bh); if (!fwd) return; const c = touPr(0, 0, 0, yaw, pit); [-1, 1].forEach(d => { for (let i = 0; i < 5; i++) tuft(c.x + d * (.4 - i * .035), .06 + i * .085, .2, .07, Math.PI / 2 - d * (.55 - i * .08), i % 2 ? B : D); }); }]);
      [-1, 1].forEach(d => { const p = on(C, [.45, .44, .42], d * .7, .03); head.push([.1 + p.v * .1, () => eye(p, .098, '#1d100d', n ? '#4a2a18' : '#6b3a1a', n ? '#74502c' : '#b8742f', d, D)]); const q = on(C, [.45, .44, .42], d * .85, .42); head.push([.13 + q.v * .2, () => blush(q, .1)]); });
      head.push([.42, () => { // shaggy mop between the horns
        const sh = Math.sin(tSec * 20) * t.ears * .12; for (let k = 0; k < 3; k++) for (let i = -3; i <= 3; i++) { const p = on(C, [.43, .46, .42], (i + (k % 2) * .5) * .2, -1.28 + k * .27); if (p.v < -.15) continue; tuft(p.x, p.y, .27 - k * .025, .078, Math.PI / 2 - (i + (k % 2) * .5) * .2 + sh + Math.sin(tSec * 1.8 + i) * .03, (i + k) % 2 ? B : D); }
        if (fwd) { const p = on(C, [.43, .46, .42], 0, -1.35); [-.8, -.35, .1, .55].forEach((o, i) => tuft(p.x + o * .1, p.y + .02, .17, .05, -Math.PI / 2 + o + sh, i % 2 ? B : D)); }
      }]);
      head.push([zOf(0, .3, .5, yaw, pit) + (fwd ? .2 : -.4), () => { // broad dark muzzle
        const N = 16, op = t.mouth;
        if (op > .04) { blob(0, .47 + op * .09, .34, .19, .12, .18, yaw, pit, M1); blob(0, .45 + op * .05, .4, .155, .06 + op * .06, .15, yaw, pit, '#6f2233'); blob(0, .48 + op * .08, .43, .095, .045, .11, yaw, pit, n ? '#b8586f' : '#f58a9f'); } else blob(0, .43, .34, .18, .1, .18, yaw, pit, M1);
        for (let j = 0; j <= N; j++) { const s0 = (fwd ? j : N - j) / N, ra = .19 - .02 * Math.sin(s0 * 1.9) + .06 * s0 * s0; blob(0, .2 + s0 * .12, .2 + s0 * .28, ra + .02, ra * .82, .16, yaw, pit, s0 < .4 ? B : s0 < .6 ? (n ? '#33221f' : '#4f3228') : M1, s0 > .97 ? M2 : null); }
        if (!fwd) return; const P = (x, y, z) => touPr(x, y, z, yaw, pit);
        [-1, 1].forEach(d => { const v = Math.cos(yaw + d * .5), fr = t.talk > .1 ? 1.35 : 1; if (v < .15) return; const p = P(d * .115, .3, .62); ell(p.x, p.y, .056 * fr * v, .043 * fr, d * -.5, '#150c0e'); ell(p.x, p.y - .042 * fr, .05 * v, .011, d * -.4, 'rgba(255,255,255,.3)'); });
        { const p = P(-.05, .2, .6); ell(p.x, p.y, .075, .024, -.15, 'rgba(255,255,255,.22)'); }
        if (op < .15) { cx.strokeStyle = n ? '#a58d88' : '#c9a79c'; cx.lineWidth = .02; cx.lineCap = 'round'; cx.beginPath(); for (let i = -5; i <= 5; i++) { const x = i / 5 * .15, p = P(x, .43 - x * x * 1.8, .58 - Math.abs(x) * .5); cx.lineTo(p.x, p.y); } cx.stroke(); }
      }]);
    }
    function mooseBody() {
      const B = n ? '#33221f' : '#573322', Bh = n ? '#4c352e' : '#7d5038', D = n ? '#231816' : '#3b2217', Lg = n ? '#7d6c5f' : '#cdb292', hoof = '#2c2020';
      body.push([zOf(0, .4, -.55, by, 0) - .02, () => blob(Math.sin(tSec * (t.wag > 0 ? 16 : 2)) * .06, .42, -.55, .07, .13, .06, by, 0, D)]);
      [-1, 1].forEach(d => {
        body.push([zOf(d * .3, .9, -.32, by, 0) - .02, () => { tube([d * .24, .5, -.3], [d * .25, 1.02, -.3], .14, .095, u => u > .5 ? Lg : D, by, 0, 12); blob(d * .25, 1.09, -.28, .115, .08, .13, by, 0, hoof); }]);
        const lift = t.stomp > 0 ? Math.max(0, Math.sin(tSec * 16 + (d > 0 ? Math.PI : 0))) * t.stomp * .12 : 0;
        body.push([zOf(d * .24, .9, .3, by, 0), () => { tube([d * .2, .52, .2], [d * .2, 1.03 - lift, .26], .15, .105, u => u > .52 ? Lg : B, by, 0, 14); blob(d * .2, 1.1 - lift, .3, .135, .088, .15, by, 0, hoof, '#5a4644'); if (Math.cos(by) > .2) { const a = touPr(d * .2, 1.05 - lift, .44, by, 0); cx.strokeStyle = 'rgba(0,0,0,.45)'; cx.lineWidth = .02; cx.beginPath(); cx.moveTo(a.x, a.y); cx.lineTo(a.x, a.y + .09); cx.stroke(); } }]);
      });
      t.stomp = Math.max(0, (t.stomp || 0) - .016);
      body.push([.02, () => { blob(0, .04, -.16, .42, .36, .36, by, 0, D, B); [-1, 1].forEach(d => blob(d * .25, .28, .02, .2, .33, .28, by, 0, B, Bh)); blob(0, .36, 0, .41 * g, .41, .46 * g, by, 0, B, Bh); fur([0, .36, 0], [.4, .4, .45], by, 0, [-.3, 0, .3, .6], Math.PI, 5, .45, n ? 'rgba(15,8,8,.4)' : 'rgba(55,28,15,.35)'); }]);
      body.push([zOf(0, .45, .3, by, 0) + .06, () => { if (Math.cos(by) < -.1) return; blob(0, .39, .16, .26 * g, .31, .31 * g, by, 0, n ? '#594237' : '#93674a', n ? '#6b5144' : '#b58662'); fur([0, .39, .16], [.25, .3, .3], by, 0, [.1, .4, .7], 0, 3, .45, n ? 'rgba(40,22,15,.35)' : 'rgba(120,70,35,.35)'); }]);
    }
    function mooseHead() {
      const B = n ? '#3d2924' : '#68402a', Bh = n ? '#573d34' : '#8f5f41', D = n ? '#281a18' : '#412618', Sn = n ? '#6d5447' : '#b0825c', Snh = n ? '#846a5c' : '#d0a47c', C = [0, -.08, 0], Q = [.38, .36, .36], fwd = Math.cos(yaw) >= 0;
      // the bell: a shaggy little beard that swings under his chin
      head.push([zOf(0, .5, .2, yaw, pit) - .5, () => { const p = touPr(0, .52, .22, yaw, pit), sw = Math.sin(tSec * 2.4) * .08 + t.lx * -.1; [-.6, .6, -.35, .35, -.12, .15].forEach((o, i) => tuft(p.x + o * .2, p.y, .46 - Math.abs(o) * .3, .1, Math.PI / 2 + o * .5 + sw, i % 3 ? D : B)); }]);
      [-1, 1].forEach(d => {
        antler(d);
        const fl = Math.sin(tSec * 18 + d) * t.ears * .16 + t.sleep * .12; // floppy leaf ears
        head.push([zOf(d * .5, -.14, -.05, yaw, pit) - .05, () => { const a = [d * .3, -.16, -.03], b = [d * .7, -.13 + fl + (t.giggle > .1 ? .04 : 0), -.05], w = u => .035 + .085 * Math.sin(Math.PI * Math.min(1, .18 + u * .8)); for (let j = 0; j <= 14; j++) { const u = j / 14; blob(mix(a[0], b[0], u), mix(a[1], b[1], u), a[2], .06, w(u), .07, yaw, pit, B); } if (fwd) for (let j = 0; j <= 10; j++) { const u = .2 + j / 10 * .62; blob(mix(a[0], b[0], u), mix(a[1], b[1], u) + .01, .035, .045, w(u) * .55, .03, yaw, pit, n ? '#6f5248' : '#bd8a72'); } }]);
      });
      head.push([0, () => { blob(...C, ...Q, yaw, pit, B, Bh); fur(C, Q, yaw, pit, [-.7, -.35, 0, .35], Math.PI, 4, .5, n ? 'rgba(15,8,8,.4)' : 'rgba(55,28,15,.4)'); }]);
      head.push([.2, () => { if (!fwd) return; for (let i = 0; i < 5; i++) { const p = on(C, Q, (i - 2) * .2, -1.12 + Math.abs(i - 2) * .06); tuft(p.x, p.y, .2 - Math.abs(i - 2) * .03, .05, Math.PI / 2 - (i - 2) * .28 + Math.sin(tSec * 2 + i) * .05, i % 2 ? B : D); } }]); // messy forelock
      [-1, 1].forEach(d => { const p = on(C, [.39, .37, .37], d * .74, -.36); head.push([d * Math.sin(yaw) < -.2 ? 1.5 : .12 + p.v * .3, () => eye(p, .1, '#2a1712', n ? '#4a2a18' : '#7a4520', n ? '#6f4526' : '#b87535', d, D)]); });
      head.push([zOf(0, .3, .5, yaw, pit) + (fwd ? .3 : -.4), () => { // the big, soft, droopy nose
        const N = 18, op = t.mouth, w = s => .205 + .02 * s + .1 * s * s;
        if (op > .04) { blob(0, .5 + op * .1, .4, .2, .13, .2, yaw, pit, Sn, Snh); blob(0, .47 + op * .05, .46, .17, .07 + op * .06, .18, yaw, pit, '#6f2233'); blob(0, .5 + op * .09, .5, .1, .05, .13, yaw, pit, n ? '#c55f78' : '#ff8ea5'); }
        else blob(0, .46, .4, .19, .1, .2, yaw, pit, n ? '#6a5145' : '#b28660');
        for (let j = 0; j <= N; j++) { const s = (fwd ? j : N - j) / N, r = w(s); blob(0, .13 + s * .19, .2 + s * .3, r, r * (.86 - s * .08), .2, yaw, pit, s < .35 ? B : s < .55 ? (n ? '#54392f' : '#8a5c3d') : Sn, s > .97 ? Snh : null); }
        if (!fwd) return; const P = (x, y, z) => touPr(x, y, z, yaw, pit);
        [-1, 1].forEach(d => { const v = Math.cos(yaw + d * .45); if (v < .15) return; const p = P(d * .125, .29, .68); ell(p.x, p.y, .058 * Math.min(1, v * 1.15), .044 + (t.talk > .1 ? .015 : 0), d * -.45, n ? '#2d1a18' : '#4e2a1e'); ell(p.x, p.y - .034, .045 * v, .012, d * -.45, 'rgba(255,255,255,.25)'); });
        { const p = P(-.07, .16, .66); ell(p.x, p.y, .07, .026, -.25, 'rgba(255,255,255,.28)'); }
        if (op < .15) { cx.strokeStyle = n ? '#2d1a18' : '#5a3020'; cx.lineWidth = .024; cx.lineCap = 'round'; cx.beginPath(); for (let i = -5; i <= 5; i++) { const x = i / 5 * .17, p = P(x, .455 - x * x * 1.9, .62 - Math.abs(x) * .5); cx.lineTo(p.x, p.y); } cx.stroke(); }
        [-1, 1].forEach(d => { const v = Math.cos(yaw + d * .95); if (v > .1) { const p = P(d * .25, .33, .52); p.v = v; blush(p, .1); } });
      }]);
      function antler(d) {
        const T = [[1.02, -.44, .16], [1.12, -.7, .1], [1.05, -.95, .03], [.86, -1.13, -.03], [.6, -1.16, -.06]], bob = Math.sin(tSec * 26) * t.ears * .01;
        const V = [[.9, -.56, .09], [.93, -.76, .05], [.84, -.92, 0], [.68, -.98, -.04]], P = q => touPr(d * q[0], q[1] * 1.02 + bob, q[2] - .04, yaw, pit);
        const hi = n ? '#a08a66' : '#f0d6a2', col = n ? '#7f6b4c' : '#d3ae72', edge = n ? '#5a4a34' : '#a37d47';
        head.push([zOf(d * .7, -.7, 0, yaw, pit) - .22, () => {
          const shape0 = () => { cx.beginPath(); let p = P([.15, -.3, 0]); cx.moveTo(p.x, p.y); const c1 = P([.38, -.26, .02]), a = P([.58, -.36, .05]); cx.quadraticCurveTo(c1.x, c1.y, a.x, a.y);
            const fr = P([.72, -.25, .2]), fb = P([.76, -.42, .1]); cx.quadraticCurveTo(...mid(a, fr, .06), fr.x, fr.y); cx.quadraticCurveTo(...mid(fr, fb, .02), fb.x, fb.y);
            T.forEach((q, i) => { const e = P(q); cx.lineTo(e.x, e.y); if (V[i]) { const v = P(V[i]); cx.lineTo(v.x, v.y); } }); const z1 = P([.5, -.84, -.04]), z2 = P([.42, -.56, 0]), z3 = P([.14, -.4, 0]); cx.quadraticCurveTo(...mid(P(T[4]), z1, .02), z1.x, z1.y); cx.quadraticCurveTo(z2.x, z2.y, z3.x, z3.y); cx.closePath(); };
          const mid = (a, b) => [(a.x + b.x) / 2, (a.y + b.y) / 2 + .02];
          cx.lineJoin = 'round'; cx.lineCap = 'round'; shape0(); cx.strokeStyle = edge; cx.lineWidth = .1; cx.stroke();
          const a = P([.3, -.3, 0]), b = P([.95, -1, 0]), gr = cx.createLinearGradient(a.x, a.y, b.x, b.y); gr.addColorStop(0, col); gr.addColorStop(1, hi); shape0(); cx.fillStyle = cx.strokeStyle = gr; cx.lineWidth = .066; cx.fill(); cx.stroke();
          cx.strokeStyle = n ? 'rgba(60,45,25,.4)' : 'rgba(150,105,50,.35)'; cx.lineWidth = .018; cx.beginPath(); T.forEach((q, i) => { const s = P([.5, -.45, .04]), e = P([mix(.5, q[0], .72), mix(-.45, q[1], .72), q[2] * .8]), m1 = P([.62 + i * -.02, -.6 - i * .03, .03]); cx.moveTo(s.x, s.y); cx.quadraticCurveTo(m1.x, m1.y, e.x, e.y); }); cx.stroke();
          // glowing tips, like a string of lights
          const gl = Math.max(.22, t.glow); T.concat([[.72, -.25, .2]]).forEach((q, i) => { const e = P(q), h = (t.hue + i * 13) % 360, tw = .8 + .2 * Math.sin(tSec * 6 + i * 1.7 + d), r = .19 * gl * tw; const lg = cx.createRadialGradient(e.x, e.y, 0, e.x, e.y, r + .05); lg.addColorStop(0, `hsla(${h},100%,72%,${.75 * gl})`); lg.addColorStop(1, `hsla(${h},100%,60%,0)`); ell(e.x, e.y, r + .05, r + .05, 0, lg); ell(e.x, e.y, .05, .05, 0, `hsl(${h},95%,${n ? 55 : 63}%)`); ell(e.x - .015, e.y - .017, .015, .015, 0, 'rgba(255,255,255,.85)'); });
          if (d < 0 && Math.cos(yaw) > -.2) bird(P([.78, -1.1, -.02]));
        }]);
      }
      function bird(p) { // a little red bird who rides along, and flutters up when the antlers are tapped
        const u = t.bird, up = u > 0 ? Math.sin(u * Math.PI) : 0, fx = p.x + Math.sin(u * TAU * 2) * .3 * up, fy = p.y - .07 - up * .38, fl = u > 0 ? Math.sin(tSec * 40) : 0, R = `hsl(4,78%,${n ? 42 : 56}%)`, Rd = `hsl(0,70%,${n ? 32 : 44}%)`;
        cx.save(); cx.translate(fx, fy + (u > 0 ? 0 : Math.abs(Math.sin(tSec * 3)) * -.012)); cx.scale(1.15, 1.15);
        tuft(-.07, .03, .16, .035, Math.PI - .35, Rd); ell(0, 0, .105, .09, 0, R); ell(.025, .025, .06, .055, 0, n ? '#c9b7a0' : '#ffe8cf'); ell(.06, -.075, .068, .064, 0, R); tuft(.05, -.12, .08, .022, -2, R);
        cx.fillStyle = '#f7a928'; cx.beginPath(); cx.moveTo(.118, -.09); cx.lineTo(.175, -.066); cx.lineTo(.118, -.05); cx.fill(); ell(.08, -.085, .015, .017, 0, '#17121f'); ell(.075, -.091, .005, .005, 0, '#fff');
        cx.save(); cx.translate(-.02, -.01); cx.rotate(u > 0 ? -.9 + fl * .9 : .3); ell(-.045, 0, .075, .04, .2, Rd); cx.restore(); cx.restore();
      }
    }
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
    if (k === 'dino') { [-.62, 0, .62].forEach(a => { const c = Math.sin(a), n = -Math.cos(a); cx.moveTo(-n * -s * .2, s * .45); cx.lineTo(c * s * 1.05, s * .3 + n * s * 1.25); cx.lineTo(n * -s * .28 + c * s * .3, s * .6); cx.closePath(); }); cx.moveTo(s * .42, s * .5); cx.ellipse(0, s * .5, s * .42, s * .36, 0, 0, 6.283); return; }
    if (k === 'drop') { cx.moveTo(0, -s); cx.bezierCurveTo(s * .25, -s * .45, s * .68, -s * .05, s * .68, s * .32); cx.arc(0, s * .32, s * .68, 0, Math.PI); cx.bezierCurveTo(-s * .68, -s * .05, -s * .25, -s * .45, 0, -s); return; }
    if (k === 'paw' || k === 'hoof') { const A = k === 'paw' ? [[0, .3, .52, .43], [-.62, -.12, .2, .26], [-.24, -.55, .2, .27], [.24, -.55, .2, .27], [.62, -.12, .2, .26]] : [[-.36, 0, .28, .72], [.36, 0, .28, .72]]; A.forEach(([x, y, a, b]) => { cx.moveTo((x + a) * s, y * s); cx.ellipse(x * s, y * s, a * s, b * s, 0, 0, 6.283); }); return; }
    if (k === 'leaf') { const P = [[0, -1], [.2, -.55], [.45, -.68], [.42, -.25], [.95, -.35], [.75, 0], [.9, .2], [.35, .42], [.4, .62], [.05, .5], [.05, 1]]; P.forEach(([x, y]) => cx.lineTo(x * s, y * s)); P.slice().reverse().forEach(([x, y]) => cx.lineTo(-x * s, y * s)); cx.closePath(); return; }
    if (k === 'snowflake') { const w = s * .075; for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3, c = Math.cos(a), n = Math.sin(a), go = pts => { pts.forEach(([x, y], j) => cx[j ? 'lineTo' : 'moveTo'](x * c - y * n, x * n + y * c)); cx.closePath(); }; go([[0, -w], [s, -w], [s, w], [0, w]]); [-1, 1].forEach(d => { const B = [[s * .52, 0], [s * .8, d * s * .27], [s * .7, d * s * .35], [s * .38, 0]]; go(d > 0 ? B : B.reverse()); }); } return; }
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
