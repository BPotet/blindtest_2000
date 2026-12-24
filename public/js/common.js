// Helpers partagés entre la vue hôte et la vue joueur.
(function () {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function show(id) {
    $$('.screen').forEach((s) => s.classList.remove('screen--active'));
    const el = document.getElementById(id);
    if (el) el.classList.add('screen--active');
    if (document.body) {
      document.body.dataset.screen = id;
      window.dispatchEvent(new CustomEvent('app:screen', { detail: { id } }));
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  // Formes associées aux propositions du QCM (rappel visuel côté joueur/hôte).
  const OPTION_SHAPES = ['▲', '◆', '●', '■', '★', '✚'];

  let toastTimer = null;
  function toast(message, type) {
    let el = $('#toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.setAttribute('aria-atomic', 'true');
      document.body.appendChild(el);
    }
    el.className = 'toast' + (type === 'success' ? ' toast--success' : type === 'error' ? ' toast--error' : '');
    // Une erreur est annoncée immédiatement (role=alert), un succès poliment.
    const isError = type === 'error';
    el.setAttribute('role', isError ? 'alert' : 'status');
    el.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    el.textContent = message;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, 3200);
  }

  function renderLeaderboard(container, entries, myId) {
    container.innerHTML = '';
    entries.forEach((e) => {
      const row = document.createElement('div');
      row.className = 'lb-row' + (e.playerId === myId ? ' me' : '');
      row.innerHTML =
        `<div class="lb-rank">${e.rank}</div>` +
        `<div class="lb-name">${escapeHtml(e.pseudo)}</div>` +
        `<div class="lb-score">${e.score}</div>`;
      container.appendChild(row);
    });
    if (entries.length === 0) {
      container.innerHTML = '<p class="muted center">Aucun joueur pour l\'instant.</p>';
    }
  }

  // Répartition des réponses par proposition (barres façon Kahoot).
  function renderDistribution(container, { options, distribution, correctIndex, chosenIndex }) {
    container.innerHTML = '';
    const counts = distribution || [];
    const max = Math.max(1, ...counts);
    options.forEach((opt, i) => {
      const count = counts[i] || 0;
      const row = document.createElement('div');
      row.className = 'dist-row' + (i === correctIndex ? ' correct' : '');
      const tags =
        (i === correctIndex ? '<span class="dist-tag good">bonne réponse</span>' : '') +
        (chosenIndex === i ? '<span class="dist-tag you">ton choix</span>' : '');
      row.innerHTML =
        `<div class="dist-label"><span class="option__shape">${OPTION_SHAPES[i % 6]}</span>` +
        `<span class="dist-text">${escapeHtml(opt)}</span>${tags}</div>` +
        `<div class="dist-track"><div class="dist-bar" data-c="${i % 6}" style="width:${(count / max) * 100}%"></div></div>` +
        `<div class="dist-count">${count}</div>`;
      container.appendChild(row);
    });
  }

  // --- Sons (Web Audio, aucun fichier) ------------------------------------
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let actx = null;
  function ctx() {
    if (!AudioCtx) return null;
    if (!actx) actx = new AudioCtx();
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function beep(freq, dur, type, gain, when) {
    const c = ctx();
    if (!c || !Sound.enabled) return;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type || 'sine';
    o.frequency.value = freq;
    o.connect(g); g.connect(c.destination);
    const t = c.currentTime + (when || 0);
    g.gain.setValueAtTime(gain || 0.12, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.start(t); o.stop(t + dur);
  }
  const Sound = {
    enabled: localStorage.getItem('bt_muted') !== '1',
    tick() { beep(620, 0.12, 'square', 0.07); },
    go() { beep(940, 0.28, 'square', 0.11); },
    correct() { beep(660, 0.14, 'sine', 0.14, 0); beep(990, 0.28, 'sine', 0.14, 0.12); },
    wrong() { beep(160, 0.38, 'sawtooth', 0.11); },
    reveal() { beep(440, 0.1, 'sine', 0.1, 0); beep(554, 0.1, 'sine', 0.1, 0.1); beep(659, 0.22, 'sine', 0.12, 0.2); },
    fanfare() {
      [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.3, 'triangle', 0.13, i * 0.14));
    },
  };
  // Débloque l'audio au 1er geste utilisateur (politique navigateur).
  window.addEventListener('pointerdown', () => { try { ctx(); } catch (_) {} }, { once: true });

  function initMute() {
    const btn = document.getElementById('mute-btn');
    if (!btn) return;
    const render = () => {
      btn.textContent = Sound.enabled ? '🔊' : '🔇';
      const label = Sound.enabled ? 'Couper les sons' : 'Activer les sons';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('aria-pressed', Sound.enabled ? 'true' : 'false');
      btn.title = label;
    };
    render();
    btn.onclick = () => {
      Sound.enabled = !Sound.enabled;
      try { localStorage.setItem('bt_muted', Sound.enabled ? '0' : '1'); } catch (_) { /* stockage indispo */ }
      if (Sound.enabled) Sound.tick();
      render();
    };
  }

  // --- Décompte « 3·2·1 » plein écran -------------------------------------
  // Renvoie un handle { cancel() } pour pouvoir interrompre proprement le
  // décompte (annulation de partie / fermeture de salle) sans exécuter onDone.
  function playCountdown(seconds, onDone) {
    const overlay = document.createElement('div');
    overlay.className = 'countdown-overlay';
    document.body.appendChild(overlay);
    let n = seconds;
    let cancelled = false;
    let timer = null;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    };
    const step = () => {
      if (cancelled) return;
      if (n > 0) {
        overlay.innerHTML = `<div class="countdown-num">${n}</div>`;
        Sound.tick();
        n -= 1;
        timer = setTimeout(step, 1000);
      } else {
        overlay.innerHTML = '<div class="countdown-num go">GO&nbsp;!</div>';
        Sound.go();
        timer = setTimeout(() => {
          if (cancelled) return;
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (onDone) onDone();
        }, 650);
      }
    };
    step();
    return { cancel };
  }

  // --- Modale de confirmation accessible (partagée hôte / joueur) ----------
  // Promesse booléenne : vrai si confirmé, faux si annulé (Échap, backdrop,
  // bouton Annuler). Focus piégé, focus initial sur Annuler (choix sûr pour une
  // action destructive), focus restitué au déclencheur à la fermeture.
  function confirmDialog(opts) {
    const options = opts || {};
    return new Promise((resolve) => {
      const existing = document.getElementById('confirm-dialog');
      if (existing && typeof existing.__close === 'function') existing.__close(false);
      const overlay = document.createElement('div');
      overlay.id = 'confirm-dialog';
      overlay.className = 'modal-overlay confirm-dialog-overlay';
      const modal = document.createElement('div');
      modal.className = 'modal confirm-dialog';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'confirm-dialog-title');
      modal.setAttribute('aria-describedby', 'confirm-dialog-message');
      modal.tabIndex = -1;
      const title = document.createElement('h2');
      title.id = 'confirm-dialog-title';
      title.textContent = options.title || 'Confirmer ?';
      const message = document.createElement('p');
      message.id = 'confirm-dialog-message';
      message.className = 'muted';
      message.textContent = options.message || '';
      const actions = document.createElement('div');
      actions.className = 'btn-row confirm-dialog__actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.id = 'confirm-dialog-cancel';
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn--ghost';
      cancelBtn.textContent = options.cancelLabel || 'Annuler';
      const okBtn = document.createElement('button');
      okBtn.id = 'confirm-dialog-ok';
      okBtn.type = 'button';
      okBtn.className = 'btn ' + (options.danger === false ? 'btn--success' : 'btn--danger');
      okBtn.textContent = options.confirmLabel || 'Confirmer';
      actions.append(cancelBtn, okBtn);
      modal.append(title, message, actions);
      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      let closed = false;
      let initialised = false;
      function close(value) {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKeyDown, true);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (initialised && previousFocus && document.contains(previousFocus)
          && typeof previousFocus.focus === 'function') {
          try { previousFocus.focus(); } catch (_) { /* focus impossible */ }
        }
        resolve(!!value);
      }
      overlay.__close = close;
      function onKeyDown(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close(false);
          return;
        }
        if (e.key !== 'Tab') return;
        if (e.shiftKey && document.activeElement === cancelBtn) {
          e.preventDefault();
          okBtn.focus();
        } else if (!e.shiftKey && document.activeElement === okBtn) {
          e.preventDefault();
          cancelBtn.focus();
        }
      }
      cancelBtn.onclick = () => close(false);
      okBtn.onclick = () => close(true);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
      document.addEventListener('keydown', onKeyDown, true);
      initialised = true;
      cancelBtn.focus();
    });
  }

  // --- Confettis (canvas, sans dépendance) --------------------------------
  function confetti(durationMs) {
    // Respecte « réduire les animations » : pas de pluie de confettis animée.
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'confetti-canvas';
    document.body.appendChild(canvas);
    const g = canvas.getContext('2d');
    let W, H;
    const resize = () => { W = canvas.width = window.innerWidth; H = canvas.height = window.innerHeight; };
    resize();
    window.addEventListener('resize', resize);
    const colors = ['#7c3aed', '#ec4899', '#22c55e', '#f59e0b', '#2563eb', '#e11d48'];
    const parts = Array.from({ length: 160 }, () => ({
      x: Math.random() * W, y: Math.random() * -H, r: 5 + Math.random() * 7,
      c: colors[(Math.random() * colors.length) | 0], vy: 2 + Math.random() * 4,
      vx: -2 + Math.random() * 4, rot: Math.random() * 6, vr: -0.2 + Math.random() * 0.4,
    }));
    const start = Date.now();
    (function frame() {
      g.clearRect(0, 0, W, H);
      parts.forEach((p) => {
        p.x += p.vx; p.y += p.vy; p.rot += p.vr;
        g.save(); g.translate(p.x, p.y); g.rotate(p.rot);
        g.fillStyle = p.c; g.fillRect(-p.r / 2, -p.r / 2, p.r, p.r); g.restore();
        if (p.y > H + 20) { p.y = -10; p.x = Math.random() * W; }
      });
      if (Date.now() - start < (durationMs || 3500)) requestAnimationFrame(frame);
      else { window.removeEventListener('resize', resize); canvas.remove(); }
    })();
  }

  // --- Podium (top 3) -----------------------------------------------------
  function renderPodium(container, entries, myId) {
    const top = entries.slice(0, 3);
    const order = [top[1], top[0], top[2]].filter(Boolean); // 2e, 1er, 3e
    container.innerHTML = '';
    const podium = document.createElement('div');
    podium.className = 'podium';
    order.forEach((e) => {
      const medal = e.rank === 1 ? '🥇' : e.rank === 2 ? '🥈' : '🥉';
      const col = document.createElement('div');
      col.className = `podium-col rank-${e.rank}` + (e.playerId === myId ? ' me' : '');
      const initial = String(e.pseudo || '').trim().charAt(0).toUpperCase() || '?';
      col.innerHTML =
        `<div class="podium-medal">${medal}</div>` +
        `<div class="podium-avatar" aria-hidden="true">${escapeHtml(initial)}</div>` +
        `<div class="podium-name">${escapeHtml(e.pseudo)}</div>` +
        `<div class="podium-bar"><span class="podium-rank">${e.rank}</span></div>` +
        `<div class="podium-score">${e.score}</div>`;
      podium.appendChild(col);
    });
    container.appendChild(podium);
  }

  // Palmarès : cartes de titres décernés en fin de partie (⚡ Éclair, 🔥 série…).
  function renderAwards(container, awards) {
    if (!container) return;
    container.innerHTML = '';
    // Évite un encadré vide quand aucune distinction n'est décernée.
    container.hidden = !awards || !awards.length;
    if (!awards || !awards.length) return;
    const title = document.createElement('h2');
    title.className = 'awards-title';
    title.textContent = '🏅 Palmarès';
    container.appendChild(title);
    const grid = document.createElement('div');
    grid.className = 'awards-grid';
    awards.forEach((a, i) => {
      const card = document.createElement('div');
      card.className = 'award-card';
      card.style.animationDelay = `${i * 0.15}s`;
      card.innerHTML =
        `<div class="award-emoji">${escapeHtml(a.emoji || '🏅')}</div>` +
        `<div class="award-body">` +
        `<div class="award-title">${escapeHtml(a.title || '')}</div>` +
        `<div class="award-winner">${escapeHtml(a.winner || '')}</div>` +
        `<div class="award-detail">${escapeHtml(a.detail || '')}</div>` +
        `</div>`;
      grid.appendChild(card);
    });
    container.appendChild(grid);
  }

  initMute();

  // Indice progressif en deux couches : un calque flou statique sous l'image
  // nette dont l'opacité progresse au fil du minuteur. Animer `filter: blur()`
  // à chaque frame repeint toute l'image (très coûteux sur mobile, surtout en
  // DPR élevé) ; l'opacité est animée par le compositeur. Le calque flou est
  // pré-flouté une seule fois dans un <canvas> basse résolution (dessiné avec
  // `ctx.filter`), ce qui évite de rastériser un `filter: blur()` plein format
  // sur grand écran PC. Un repli `filter` statique reste disponible si le
  // canvas ou `ctx.filter` ne sont pas supportés, et un repli mono-couche si
  // le balisage ne porte pas les deux couches.
  const CLUE_MAX_BLUR = 20;
  const CLUE_BLUR_MAX_EDGE = 512;
  // Le rayon de flou initial est proportionnel à la taille affichée de l'image
  // (~5,5 % de sa diagonale) : un flou fixe de 20 px paraît 2,7× plus faible
  // sur l'image PC 845 px que sur l'image mobile 313 px, ce qui donnait un
  // dé-floutage perçu plus lent sur PC malgré la même courbe d'opacité.
  const CLUE_BLUR_DIAG_FRACTION = 0.055;
  const CLUE_BLUR_MIN = 6;
  const CLUE_BLUR_MAX = 96;
  const clueLoadTokens = new WeakMap();
  const clueReveals = new WeakMap();

  function clueRatio(remaining, total) {
    const t = Number(total);
    const r = Number(remaining);
    if (!(t > 0) || !Number.isFinite(r)) return 0;
    return Math.max(0, Math.min(1, r / t));
  }

  function clueProgress(remaining, total) {
    const ratio = clueRatio(remaining, total);
    return { ratio, blurPx: CLUE_MAX_BLUR * ratio, reveal: 1 - ratio };
  }

  function clueBlurRadius(dispW, dispH) {
    const diag = Math.hypot(Number(dispW) || 0, Number(dispH) || 0);
    if (!(diag > 1)) return CLUE_MAX_BLUR;
    return Math.max(CLUE_BLUR_MIN, Math.min(CLUE_BLUR_MAX, diag * CLUE_BLUR_DIAG_FRACTION));
  }

  function clueRect(img) {
    try {
      if (img && typeof img.getBoundingClientRect === 'function') {
        const rect = img.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) return rect;
      }
    } catch (_) { /* layout indispo */ }
    return { width: 0, height: 0 };
  }

  function clueRadiusFor(img) {
    const rect = clueRect(img);
    if (rect.width > 0 && rect.height > 0) return clueBlurRadius(rect.width, rect.height);
    const nw = Number(img && img.naturalWidth) || 0;
    const nh = Number(img && img.naturalHeight) || 0;
    if (nw > 0 && nh > 0) return clueBlurRadius(nw, nh);
    return CLUE_MAX_BLUR;
  }

  function clueFrame(img) {
    return img && typeof img.closest === 'function' ? img.closest('.clue-frame') : null;
  }

  function clueBlurLayer(img) {
    const frame = clueFrame(img);
    if (!frame || typeof frame.querySelector !== 'function') return null;
    // Repli mono-couche activé après un échec du canvas : on ignore le calque.
    if (frame.dataset && frame.dataset.clueFallback === '1') return null;
    return frame.querySelector('.clue-layer--blur');
  }

  function clueCanvasContext(blur) {
    if (!blur || typeof blur.getContext !== 'function') return null;
    try {
      return blur.getContext('2d') || null;
    } catch (_) {
      return null;
    }
  }

  function canvasFilterSupported(ctx) {
    if (!ctx || !('filter' in ctx)) return false;
    try {
      ctx.filter = 'blur(1px)';
      const ok = ctx.filter === 'blur(1px)';
      ctx.filter = 'none';
      return ok;
    } catch (_) {
      return false;
    }
  }

  function resetClueLayer(blur) {
    if (!blur) return;
    if (typeof blur.getContext === 'function') {
      try {
        if (blur.width > 1 || blur.height > 1) {
          const ctx = blur.getContext('2d');
          if (ctx) ctx.clearRect(0, 0, blur.width, blur.height);
        }
      } catch (_) { /* canvas indispo */ }
      // Dimension 1×1 : aucun pixel de l'ancienne manche ne subsiste ; le CSS
      // étire le canvas sur tout le cadre une fois la nouvelle image dessinée.
      blur.width = 1;
      blur.height = 1;
      blur.hidden = false;
    } else {
      blur.removeAttribute('src');
    }
    if (blur.style) blur.style.filter = '';
  }

  function useSingleClueLayer(img, frame, blur) {
    if (frame && frame.dataset) frame.dataset.clueFallback = '1';
    if (blur) {
      blur.hidden = true;
      if (blur.style) blur.style.filter = '';
    }
    img.style.opacity = '';
    img.style.transitionDuration = '';
    img.style.filter = `blur(${clueRadiusFor(img).toFixed(1)}px)`;
  }

  // Dessine l'image chargée dans le canvas flou au format basse résolution
  // (bord le plus long ≤ 512 px), avec un rayon de flou proportionnel à la
  // diagonale affichée puis mis à l'échelle du canvas pour rendre le même flou
  // relatif à l'écran une fois le canvas étiré (mobile et PC).
  function drawClueBlur(img, blur) {
    const ctx = clueCanvasContext(blur);
    if (!ctx) return false;
    const nw = Number(img.naturalWidth) || 0;
    const nh = Number(img.naturalHeight) || 0;
    if (!(nw > 0) || !(nh > 0)) return false;
    let rect = { width: 0, height: 0 };
    try {
      if (typeof img.getBoundingClientRect === 'function') rect = img.getBoundingClientRect();
    } catch (_) { /* layout indispo */ }
    const dispW = rect.width > 0 ? rect.width : Math.min(nw, CLUE_BLUR_MAX_EDGE);
    const dispH = rect.height > 0 ? rect.height : (dispW * nh) / nw;
    const radius = clueBlurRadius(dispW, dispH);
    const scale = Math.min(1, CLUE_BLUR_MAX_EDGE / dispW);
    const cw = Math.max(1, Math.round(dispW * scale));
    const ch = Math.max(1, Math.round(dispH * scale));
    try {
      blur.width = cw;
      blur.height = ch;
      ctx.clearRect(0, 0, cw, ch);
      if (canvasFilterSupported(ctx)) {
        ctx.filter = `blur(${(radius * scale).toFixed(2)}px)`;
        ctx.drawImage(img, 0, 0, cw, ch);
        ctx.filter = 'none';
        blur.style.filter = '';
      } else {
        // Canvas sans `ctx.filter` : flou CSS statique sur le canvas basse
        // résolution (jamais animé, contrairement à l'ancien filtre plein format).
        ctx.drawImage(img, 0, 0, cw, ch);
        blur.style.filter = `blur(${radius.toFixed(2)}px)`;
      }
      blur.hidden = false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function showClueImage(img, url, onError) {
    if (!img) return;
    stopClueReveal(img);
    const frame = clueFrame(img);
    const blur = clueBlurLayer(img);
    const layered = !!(frame && blur && clueCanvasContext(blur));
    const token = (clueLoadTokens.get(img) || 0) + 1;
    clueLoadTokens.set(img, token);
    const fail = () => {
      if (clueLoadTokens.get(img) !== token) return;
      stopClueReveal(img);
      img.onerror = null;
      img.onload = null;
      img.hidden = true;
      if (frame) frame.hidden = true;
      img.removeAttribute('src');
      resetClueLayer(blur);
      if (typeof onError === 'function') onError();
    };
    img.onerror = fail;
    img.onload = () => {
      if (clueLoadTokens.get(img) !== token) return;
      if (!layered) return;
      if (!drawClueBlur(img, blur)) {
        useSingleClueLayer(img, frame, blur);
      }
    };
    if (frame) frame.hidden = false;
    img.hidden = false;
    img.style.filter = '';
    if (layered) {
      // État initial (flou max) : la couche nette est masquée sans transition.
      img.style.opacity = '0';
      img.style.transitionDuration = '0s';
      resetClueLayer(blur);
    } else {
      // Repli sans les deux couches exploitables : flou direct sur l'image.
      useSingleClueLayer(img, frame, blur);
    }
    img.src = url;
  }

  function clearClueImage(img) {
    if (!img) return;
    stopClueReveal(img);
    const frame = clueFrame(img);
    const blur = clueBlurLayer(img) || (frame && typeof frame.querySelector === 'function'
      ? frame.querySelector('.clue-layer--blur') : null);
    clueLoadTokens.set(img, (clueLoadTokens.get(img) || 0) + 1);
    img.onerror = null;
    img.onload = null;
    if (blur) resetClueLayer(blur);
    img.removeAttribute('src');
    img.hidden = true;
    if (frame) {
      frame.hidden = true;
      if (frame.dataset) delete frame.dataset.clueFallback;
    }
    img.style.opacity = '';
    img.style.transitionDuration = '';
    img.style.filter = '';
  }

  function stopClueReveal(img) {
    if (!img) return;
    const st = clueReveals.get(img);
    if (!st) return;
    clueReveals.delete(img);
    try { if (st.anim && typeof st.anim.cancel === 'function') st.anim.cancel(); } catch (_) {}
  }

  function pauseClueReveal(img) {
    const st = clueReveals.get(img);
    if (!st) return;
    st.paused = true;
    try { if (st.anim && typeof st.anim.pause === 'function') st.anim.pause(); } catch (_) {}
  }

  function startClueAnimation(img, totalSec, elapsedSec) {
    if (!img || typeof img.animate !== 'function') return false;
    if (!clueBlurLayer(img)) return false;
    const total = Number(totalSec);
    if (!(total > 0) || !Number.isFinite(total)) return false;
    const elapsed = Math.max(0, Math.min(total, Number(elapsedSec) || 0));
    const remainingMs = Math.max(0, (total - elapsed) * 1000);
    if (remainingMs <= 0) return false;
    const from = elapsed / total;
    // Opacité initiale posée sans transition ; l'animation Web Animations prend
    // ensuite le relais sur le compositeur et suit l'horloge réelle.
    img.style.transitionDuration = '0s';
    img.style.opacity = from.toFixed(3);
    let anim = null;
    try {
      anim = img.animate(
        [{ opacity: from }, { opacity: 1 }],
        { duration: remainingMs, easing: 'linear', fill: 'forwards' },
      );
    } catch (_) {
      anim = null;
    }
    if (!anim) return false;
    clueReveals.set(img, { anim, total, paused: false });
    return true;
  }

  // Aligne le dé-floutage sur le temps de manche : au premier appel (départ,
  // snapshot ou reprise) il démarre une animation linéaire qui dure exactement
  // le temps restant à partir du temps déjà écoulé, puis les ticks du minuteur
  // ne la recalent plus (elle suit l'horloge réelle). À 0 restant, l'image est
  // figée nette sans transition.
  function syncClueReveal(img, remaining, total) {
    if (!img || img.hidden) return;
    const totalSec = Number(total);
    if (!(totalSec > 0) || !Number.isFinite(totalSec)) return;
    const ratio = clueRatio(remaining, totalSec);
    if (ratio <= 0) {
      stopClueReveal(img);
      applyClueBlur(img, 0, totalSec);
      return;
    }
    if (!clueBlurLayer(img) || typeof img.animate !== 'function') {
      applyClueBlur(img, remaining, totalSec);
      return;
    }
    const elapsed = (1 - ratio) * totalSec;
    const st = clueReveals.get(img);
    if (st) {
      if (st.paused) {
        try {
          st.anim.currentTime = elapsed * 1000;
          if (typeof st.anim.play === 'function') st.anim.play();
        } catch (_) {}
        st.paused = false;
      }
      return;
    }
    if (!startClueAnimation(img, totalSec, elapsed)) {
      applyClueBlur(img, remaining, totalSec);
    }
  }

  function applyClueBlur(img, remaining, total) {
    if (!img || img.hidden) return;
    const { ratio, reveal } = clueProgress(remaining, total);
    if (clueBlurLayer(img)) {
      if (ratio <= 0) stopClueReveal(img);
      img.style.opacity = reveal.toFixed(3);
      return;
    }
    const maxBlur = clueRadiusFor(img);
    const blurPx = maxBlur * ratio;
    img.style.filter = blurPx > 0 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
  }

  // --- Barres de progression -----------------------------------------------
  // La barre est animée par `transform: scaleX(...)` (propriété compositeur)
  // plutôt que `width` : chaque tick du minuteur ne déclenche plus de layout,
  // de paint ni de raster de la grande image/du calque flou sur PC.
  function progressScale(remaining, total) {
    const t = Number(total);
    const r = Number(remaining);
    if (!(t > 0) || !Number.isFinite(r)) return 0;
    return Math.max(0, Math.min(1, r / t));
  }

  function setProgressBar(bar, remaining, total) {
    if (!bar) return;
    bar.style.transform = `scaleX(${progressScale(remaining, total).toFixed(4)})`;
  }

  // --- Thème clair / sombre (persisté, partagé par toutes les pages) ------
  // Le <head> pose déjà data-theme avant le rendu (anti-flash) ; ici on
  // synchronise l'icône du bouton et on branche le clic.
  const THEME_KEY = 'bt-theme';
  function applyTheme(theme) {
    const light = theme === 'light';
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    const btn = $('#theme-toggle');
    if (btn) {
      btn.textContent = light ? '🌙' : '☀️';
      const label = light ? 'Passer en thème sombre' : 'Passer en thème clair';
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
  }
  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(THEME_KEY, next); } catch (_) { /* stockage indispo */ }
    applyTheme(next);
  }
  (function initTheme() {
    let saved = 'dark';
    try { saved = localStorage.getItem(THEME_KEY) || 'dark'; } catch (_) { /* ignore */ }
    applyTheme(saved);
    const btn = $('#theme-toggle');
    if (btn) btn.addEventListener('click', toggleTheme);
  })();

  window.App = {
    $, $$, show, escapeHtml, OPTION_SHAPES, toast, renderLeaderboard, renderDistribution,
    Sound, playCountdown, confirmDialog, confetti, renderPodium, renderAwards, toggleTheme,
    clueProgress, clueBlurRadius, showClueImage, clearClueImage, applyClueBlur,
    syncClueReveal, pauseClueReveal, stopClueReveal,
    progressScale, setProgressBar,
  };
})();
