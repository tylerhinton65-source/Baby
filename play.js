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
      return false;
    };
    let exitId = null, sndId = null;
    const tStart = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); for (const t of e.changedTouches) { if (!onBtn(t.identifier, t.clientX, t.clientY, true)) down(t.identifier, t.clientX, t.clientY); } if (e.touches.length >= 3) bloom(); };
    const tMove = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); for (const t of e.changedTouches) move(t.identifier, t.clientX, t.clientY); };
    const tEnd = e => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); for (const t of e.changedTouches) {
      if (t.identifier === exitId) { exitId = null; holdEnd(); } else if (t.identifier === sndId) { sndId = null; clearTimeout(st); } else up(t.identifier); } };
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
    addEventListener('mouseup', () => { if (!mDown) return; mDown = false; if (exitId === 'm') { exitId = null; holdEnd(); } else if (sndId === 'm') { sndId = null; clearTimeout(st); } else up('m'); });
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
  function down(id, cx0, cy0) {
    const hue = HUES[hueIx++ % HUES.length] + (Math.random() * 20 - 10);
    const p = { x: cx0, y: cy0, hue, t: performance.now(), dist: 0 };
    ptrs.set(id, p);
    burst(p.x, p.y, hue, 18);
    rings.push({ x: p.x, y: p.y, r: 6, hue, a: 1 });
    note(p.y);
  }
  function move(id, ex, ey) {
    const p = ptrs.get(id); if (!p) return;
    const dx = ex - p.x, dy = ey - p.y, d = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.min(8, Math.floor(d / 6)));
    for (let i = 1; i <= steps; i++) {
      const x = p.x + dx * i / steps, y = p.y + dy * i / steps;
      parts.push({ x, y, vx: (Math.random() - .5) * .6, vy: (Math.random() - .5) * .6, r: 10 + Math.random() * 8, hue: p.hue + Math.random() * 30 - 15, life: 1, decay: .012 + Math.random() * .01 });
    }
    p.dist += d; p.hue += d * .15; p.x = ex; p.y = ey;
    if (p.dist > 160) { p.dist = 0; note(p.y, .5); }
  }
  function up(id) {
    const p = ptrs.get(id); if (!p) return;
    ptrs.delete(id);
    // A quick tap pops a shape.
    if (performance.now() - p.t < 300 && p.dist < 20) shape(p.x, p.y, p.hue);
  }

  function burst(x, y, hue, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 1.5 + Math.random() * 4;
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, r: 4 + Math.random() * 6, hue: hue + Math.random() * 40 - 20, life: 1, decay: .015 + Math.random() * .015 });
    }
  }
  function shape(x, y, hue) {
    const kinds = ['star', 'heart', 'circle', 'flower'];
    shapes.push({ x, y, hue, kind: kinds[Math.floor(Math.random() * kinds.length)], s: 0, max: 46 + Math.random() * 30, rot: Math.random() * 6.28, vr: (Math.random() - .5) * .04, life: 1 });
  }
  function bloom() {
    if (!ptrs.size) return;
    let sx = 0, sy = 0; ptrs.forEach(p => { sx += p.x; sy += p.y; });
    const x = sx / ptrs.size, y = sy / ptrs.size, hue = HUES[Math.floor(Math.random() * HUES.length)];
    for (let i = 0; i < 5; i++) rings.push({ x, y, r: 10 + i * 18, hue: hue + i * 25, a: 1, big: 1 });
    burst(x, y, hue, 50);
    bgTarget = hue; // the whole screen slowly takes on a new color
    chord();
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
    paintBg(.12 * dt);
    cx.globalCompositeOperation = 'lighter';
    const L = night() ? 45 : 60, glow = night() ? .55 : 1;
    if (parts.length > 900) parts.splice(0, parts.length - 900);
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
    cx.globalCompositeOperation = 'source-over';
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i]; s.s += (s.max - s.s) * .12 * dt; s.rot += s.vr * dt; s.life -= .008 * dt; s.y -= .25 * dt;
      if (s.life <= 0) { shapes.splice(i, 1); continue; }
      cx.save(); cx.translate(s.x, s.y); cx.rotate(s.rot);
      cx.fillStyle = `hsla(${s.hue},90%,${L - 5}%,${Math.min(1, s.life * 1.5) * .9 * glow})`; cx.shadowColor = `hsla(${s.hue},100%,${L}%,.8)`; cx.shadowBlur = 24;
      path(s.kind, s.s); cx.fill(); cx.restore();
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
    cancelAnimationFrame(raf); loop();
    setTimeout(() => root && root.classList.add('hint-off'), 3500);
  }
  function close() {
    open = false; cancelAnimationFrame(raf); raf = 0; holdEnd();
    root.classList.remove('show', 'hint-off'); root.hidden = true; document.body.style.overflow = '';
    try { if (wake) wake.release(); } catch (_) {} wake = null;
    try { if (ac) { ac.close(); ac = null; } } catch (_) {}
  }
  window.SproutPlay = { open: openPlay, close };
})();
