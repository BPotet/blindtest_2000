/* global io, YT */
(function () {
  const { $, $$, show, escapeHtml, OPTION_SHAPES, toast, renderLeaderboard } = window.App;
  // Le socket ne se connecte qu'après login, pour que le handshake porte le
  // cookie de session (l'auth de l'hôte est vérifiée côté serveur au handshake).
  const socket = io({ autoConnect: false });

  const state = {
    code: null,
    hostToken: null,
    round: null,
    timer: null,
    yt: null,
    ytReady: false,
    lastResults: null,
    authed: false,
    editingQuizId: null,
    clipStarted: false,
    clipFallback: null,
    clipStopTimer: null, // borne dure : met l'extrait en pause à la fin de sa durée
    primingAudio: false, // déverrouillage autoplay (WAV silencieux) en cours
    primeToken: 0,
    previewUsingYoutube: false, // repli YouTube d'une manche preview
    previewFailedHandled: false,
    playToken: 0, // invalide les événements/ minuteries d'une lecture YouTube précédente
    ytErrorCode: null,
    ytAutoplayTimer: null,
    ytErrorContinueTimer: null,
    ytApiWaiters: [],
    total: 0,
    remaining: 0,
    paused: false,
    mode: 'solo', // mode choisi pour la prochaine salle
    roomMode: 'solo', // mode de la salle en cours
    answerMode: 'qcm', // mode de réponse choisi pour la prochaine salle
    roomAnswerMode: 'qcm', // mode de réponse de la salle en cours
    answered: 0, // nombre de réponses reçues sur la manche en cours
    playerCount: 0, // nombre de joueurs/équipes attendus sur la manche
    resultIsLastRound: false,
    combo: true, // bonus de série activé pour la prochaine salle
    autoplay: false, // partie automatique : l'hôte joue aussi, la partie s'enchaîne seule
    autoDelay: 6, // secondes d'attente entre les manches en mode auto (réglable)
    autoTimer: null, // timer d'enchaînement automatique des manches
    autoSkipTimer: null, // timer de révélation anticipée quand tout le monde a répondu
    playerAudio: false, // son joué sur le téléphone des joueurs
    manualReveal: false, // révélation manuelle : la manche attend l'hôte en fin de minuteur
    youtubeImport: false, // import de playlist YouTube disponible (clé API côté serveur)
    aiGeneration: false, // génération de quiz par IA disponible (OPENAI_API_KEY côté serveur)
    aiChatHistory: [], // historique de la conversation d'édition IA en cours (max 20 envoyé)
    aiChatSending: false, // requête d'édition conversationnelle en cours
    aiChatTheme: '', // thème de génération transmis comme contexte au chat
    aiChatScope: '', // portée persistée : `quiz:<id>` ou `draft:<id>`
    aiChatVersion: 0, // version optimiste de la session serveur
    aiChatLoading: false,
    aiChatRestored: false,
    aiChatOffline: false,
    aiChatExpired: false,
    aiChatConflict: false,
    aiChatPendingTurn: null,
    aiChatLoadToken: 0,
    aiChatLoadedScope: '',
    aiChatConfirmOpen: false,
    editorSelectedIndex: 0,
    editorTab: 'edit', // onglet mobile actif (rounds | edit | chat)
    roomCombo: true, // combo de la salle en cours (récapitulatif lobby)
    roomPlayerAudio: false, // son sur les téléphones de la salle en cours
    totalRounds: null, // nombre de manches du quiz en cours (méta fin de partie)
    quizTitle: '', // titre du quiz en cours
    pendingQuizTitle: '',
    lastQuizId: null, // dernier quiz joué (bouton « Rejouer ce quiz »)
    lastQuizTitle: '',
    countdown: null, // handle du décompte 3·2·1 (annulable à la fermeture)
  };

  const clampAutoDelay = (v) => Math.max(2, Math.min(30, Math.round(Number(v)) || 6));
  const AUTO_SKIP_MS = 3000; // mode auto : délai avant révélation quand tous ont répondu

  // --- Audio natif des extraits officiels (iTunes/Deezer) -----------------
  function isPreviewRound(r) {
    return BT_quizForm.isPreviewRound(r);
  }

  // WAV silencieux (0,05 s) : joué sur un geste utilisateur pour débloquer
  // l'autoplay du navigateur avant de charger la vraie URL d'extrait.
  const PREVIEW_SILENT_WAV =
    'data:audio/wav;base64,UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';

  function previewAudioEl() { return $('#preview-audio'); }
  function editorAudioEl() { return $('#editor-preview-audio'); }

  // Le bouton mute global (common.js) pilote aussi le son des extraits natifs.
  function syncAudioMute() {
    const enabled = !!(window.App && window.App.Sound && window.App.Sound.enabled);
    const pa = previewAudioEl();
    if (pa) pa.muted = !enabled;
    const ea = editorAudioEl();
    if (ea) ea.muted = !enabled;
  }

  function unlockPreviewAudio() {
    const audio = previewAudioEl();
    if (!audio) return;
    // Ne pas interrompre un extrait déjà en cours de lecture.
    if (!audio.paused && audio.src && !audio.src.startsWith('data:audio/wav')) return;
    state.primeToken += 1;
    const token = state.primeToken;
    state.primingAudio = true;
    try {
      audio.muted = true;
      audio.src = PREVIEW_SILENT_WAV;
      audio.load();
      const p = audio.play();
      const finish = () => {
        if (token !== state.primeToken) return; // une manche a pris le relais
        state.primingAudio = false;
        try { audio.pause(); audio.currentTime = 0; } catch (_) {}
        audio.removeAttribute('src');
        try { audio.load(); } catch (_) {}
        syncAudioMute();
      };
      if (p && typeof p.then === 'function') p.then(finish).catch(finish);
      else setTimeout(finish, 120);
    } catch (_) {
      if (token === state.primeToken) state.primingAudio = false;
      syncAudioMute();
    }
  }

  function setupPreviewAudio() {
    const audio = previewAudioEl();
    if (!audio) return;
    audio.addEventListener('playing', () => {
      if (state.primingAudio) return;
      if (state.round && isPreviewRound(state.round) && !state.previewUsingYoutube) {
        onClipStarted();
      }
    });
    audio.addEventListener('error', () => {
      if (state.primingAudio) return;
      if (!state.round || !isPreviewRound(state.round) || state.previewUsingYoutube) return;
      if (!state.clipStarted) handlePreviewAudioFailure();
    });
    syncAudioMute();
  }

  function hidePreviewUnlock() {
    const btn = $('#preview-unlock-btn');
    if (btn) btn.style.display = 'none';
  }

  function onPreviewPlayRejected() {
    if (state.clipStarted || state.previewFailedHandled || state.previewUsingYoutube) return;
    const btn = $('#preview-unlock-btn');
    if (btn) btn.style.display = '';
    const label = $('#preview-stage-label');
    if (label) label.textContent = '🔈 Son bloqué par le navigateur';
    clearTimeout(state.clipFallback);
    state.clipFallback = setTimeout(onClipStarted, 12000);
  }

  function tryPlayPreviewAudio(audio) {
    let p;
    try {
      p = audio.play();
    } catch (_) {
      onPreviewPlayRejected();
      return;
    }
    if (p && typeof p.then === 'function') {
      p.then(() => {
        hidePreviewUnlock();
        onClipStarted();
      }).catch(() => onPreviewPlayRejected());
    } else {
      hidePreviewUnlock();
      onClipStarted();
    }
  }

  function handlePreviewAudioFailure() {
    if (state.clipStarted || !state.round || state.previewFailedHandled) return;
    state.previewFailedHandled = true;
    clearTimeout(state.clipFallback);
    hidePreviewUnlock();
    const r = state.round;
    if (r.youtubeId) {
      state.previewUsingYoutube = true;
      const stage = $('#round-preview-stage');
      if (stage) stage.hidden = true;
      const status = $('#round-status');
      if (status) status.textContent = 'Extrait officiel indisponible — lecture de secours YouTube.';
      playYouTubeClip(r);
      return;
    }
    const label = $('#preview-stage-label');
    if (label) label.textContent = '⚠️ Extrait indisponible — la manche continue sans son.';
    const status = $('#round-status');
    if (status) status.textContent = '⚠️ Extrait audio indisponible — la manche continue.';
    state.clipFallback = setTimeout(onClipStarted, 500);
  }

  function loadPreviewClip(r) {
    state.primeToken += 1;
    state.primingAudio = false;
    state.previewUsingYoutube = false;
    state.previewFailedHandled = false;
    clearTimeout(state.clipFallback);
    clearTimeout(state.clipStopTimer);
    try { if (state.yt) state.yt.pauseVideo(); } catch (_) {}
    const stage = $('#round-preview-stage');
    if (stage) stage.hidden = false;
    const label = $('#preview-stage-label');
    if (label) label.textContent = '🎧 Extrait officiel — à l\'écoute…';
    hidePreviewUnlock();
    const ytWrap = $('#round-yt-wrap');
    if (ytWrap) ytWrap.style.display = 'none';
    const audio = previewAudioEl();
    if (!audio || !r.previewUrl) {
      if (r.youtubeId) {
        state.previewUsingYoutube = true;
        if (stage) stage.hidden = true;
        playYouTubeClip(r);
        return;
      }
      if (label) label.textContent = '⚠️ Extrait indisponible — la manche continue sans son.';
      const status = $('#round-status');
      if (status) status.textContent = '⚠️ Extrait audio indisponible — la manche continue.';
      state.clipFallback = setTimeout(onClipStarted, 400);
      return;
    }
    try { audio.pause(); } catch (_) {}
    audio.muted = !(window.App && window.App.Sound && window.App.Sound.enabled);
    audio.src = r.previewUrl;
    try { audio.currentTime = 0; } catch (_) {}
    audio.load();
    tryPlayPreviewAudio(audio);
    state.clipFallback = setTimeout(onClipStarted, 12000);
  }

  // --- Lecture YouTube robuste (hôte) -------------------------------------
  // Un lecteur muet ou bloqué ne doit JAMAIS passer inaperçu : on force le son
  // explicite (unMute + volume 100) quand le son global est actif, on détecte
  // l'autoplay bloqué et les erreurs du lecteur, et on affiche toujours un
  // message + des actions (débloquer, réessayer, continuer sans son).
  function soundEnabled() {
    return !!(window.App && window.App.Sound && window.App.Sound.enabled);
  }

  function applyYouTubeSound(yt) {
    if (!yt) return;
    try {
      if (soundEnabled()) {
        if (typeof yt.unMute === 'function') yt.unMute();
        if (typeof yt.setVolume === 'function') yt.setVolume(100);
      } else {
        if (typeof yt.mute === 'function') yt.mute();
      }
    } catch (_) {}
  }

  function syncYouTubeSound() {
    if (state.yt && state.round && !isPreviewRound(state.round)) applyYouTubeSound(state.yt);
  }

  function clearYtTimers() {
    clearTimeout(state.ytAutoplayTimer);
    state.ytAutoplayTimer = null;
    clearTimeout(state.ytErrorContinueTimer);
    state.ytErrorContinueTimer = null;
  }

  function hideYtOverlay() {
    const box = $('#yt-stage-overlay');
    if (box) box.hidden = true;
    ['#yt-unlock-btn', '#yt-retry-btn', '#yt-continue-btn'].forEach((sel) => {
      const b = $(sel);
      if (b) { b.hidden = true; b.disabled = false; }
    });
  }

  function showYtOverlay(text, opts) {
    const o = opts || {};
    const box = $('#yt-stage-overlay');
    const txt = $('#yt-stage-text');
    if (txt) txt.textContent = text;
    if (box) box.hidden = false;
    const btns = [
      ['#yt-unlock-btn', !!o.unlock],
      ['#yt-retry-btn', !!o.retry],
      ['#yt-continue-btn', !!o.continue],
    ];
    btns.forEach(([sel, visible]) => {
      const b = $(sel);
      if (!b) return;
      b.hidden = !visible;
      b.disabled = false;
    });
  }

  function waitForYouTubeApi(timeoutMs) {
    if (window.YT && window.YT.Player) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      state.ytApiWaiters.push(() => finish(!!(window.YT && window.YT.Player)));
      const startedAt = Date.now();
      const poll = () => {
        if (settled) return;
        if (window.YT && window.YT.Player) { finish(true); return; }
        if (Date.now() - startedAt >= timeoutMs) { finish(false); return; }
        setTimeout(poll, 100);
      };
      setTimeout(poll, 0);
    });
  }

  function youtubeErrorMessage(code) {
    switch (code) {
      case 2: return 'Vidéo YouTube introuvable ou identifiant invalide.';
      case 5: return 'Le lecteur HTML5 YouTube ne peut pas lire cette vidéo.';
      case 100: return 'Cette vidéo YouTube n’existe plus ou est privée.';
      case 101:
      case 150: return 'Cette vidéo YouTube interdit la lecture intégrée.';
      default: return 'Lecture YouTube impossible.';
    }
  }

  function ytPlayerIsPlaying() {
    try {
      return !!(state.yt && typeof state.yt.getPlayerState === 'function' && state.yt.getPlayerState() === 1);
    } catch (_) { return false; }
  }

  function onYtPlaying(token) {
    if (token !== state.playToken || !state.round) return;
    clearYtTimers();
    state.ytErrorCode = null;
    hideYtOverlay();
    applyYouTubeSound(state.yt);
    const status = $('#round-status');
    if (status && /YouTube|indisponible|sans son|bloqu/i.test(status.textContent || '')) status.textContent = '';
    if (!state.clipStarted) onClipStarted();
  }

  function handleYtErrorText(message, token) {
    if (token !== state.playToken || !state.round) return;
    clearTimeout(state.ytAutoplayTimer);
    state.ytAutoplayTimer = null;
    state.ytErrorCode = -1;
    showYtOverlay(`⚠️ ${message} La manche va démarrer sans son.`, { retry: true, continue: true });
    const status = $('#round-status');
    if (status) status.textContent = `⚠️ ${message} Manche sans son.`;
    clearTimeout(state.ytErrorContinueTimer);
    if (!state.clipStarted) {
      state.ytErrorContinueTimer = setTimeout(() => {
        if (token !== state.playToken || state.clipStarted) return;
        onClipStarted();
      }, 1800);
    }
  }

  function handleYtError(code, token) {
    if (token !== state.playToken || !state.round) return;
    handleYtErrorText(youtubeErrorMessage(code), token);
  }

  function checkYtAutoplay(token) {
    if (token !== state.playToken || !state.round) return;
    if (state.ytErrorCode != null) return;
    if (ytPlayerIsPlaying()) { onYtPlaying(token); return; }
    if (state.clipStarted) return;
    showYtOverlay('🔈 Le navigateur a bloqué la lecture automatique de la vidéo.', { unlock: true, continue: true });
    const status = $('#round-status');
    if (status) status.textContent = '🔈 Son bloqué par le navigateur — appuie sur « lancer le son ».';
  }

  function unlockYoutubePlayback() {
    const r = state.round;
    if (!r) return;
    const btn = $('#yt-unlock-btn');
    if (btn) btn.disabled = true;
    const token = state.playToken;
    if (state.yt) {
      try {
        applyYouTubeSound(state.yt);
        state.yt.seekTo(Math.max(0, Number(r.startSeconds) || 0), true);
        state.yt.playVideo();
      } catch (_) {}
    } else {
      playYouTubeClip(r);
      return;
    }
    setTimeout(() => {
      if (token !== state.playToken || !state.round) return;
      if (ytPlayerIsPlaying()) { onYtPlaying(token); return; }
      if (state.clipStarted) return;
      showYtOverlay('🔈 Toujours bloqué ? Vérifie que le son de l’onglet n’est pas coupé, puis réessaie ou continue sans son.', { unlock: true, continue: true });
    }, 1800);
  }

  function retryYoutubePlayback() {
    const r = state.round;
    if (!r || !r.youtubeId) return;
    clearYtTimers();
    hideYtOverlay();
    state.ytErrorCode = null;
    playYouTubeClip(r);
  }

  function continueWithoutYoutubeSound() {
    clearYtTimers();
    hideYtOverlay();
    state.ytErrorCode = null;
    const status = $('#round-status');
    if (status) status.textContent = '⚠️ Manche lancée sans son YouTube.';
    if (!state.clipStarted) onClipStarted();
  }

  function playYouTubeClip(r) {
    clearTimeout(state.clipFallback);
    if (!state.clipStarted) clearTimeout(state.clipStopTimer);
    clearYtTimers();
    state.playToken += 1;
    const token = state.playToken;
    state.ytErrorCode = null;
    hideYtOverlay();
    const stage = $('#round-preview-stage');
    if (stage) stage.hidden = true;
    const ytWrap = $('#round-yt-wrap');
    if (ytWrap) ytWrap.style.display = '';
    const ytCover = $('#yt-cover');
    if (ytCover) ytCover.style.display = state.autoplay && r.youtubeId ? 'flex' : 'none';
    const start = Math.max(0, Number(r.startSeconds) || 0);
    waitForYouTubeApi(3500).then((ready) => {
      if (token !== state.playToken || !state.round) return;
      if (!ready || !window.YT || !window.YT.Player) {
        handleYtErrorText('Lecteur YouTube indisponible (script bloqué ou connexion impossible).', token);
        return;
      }
      try {
        if (!state.yt) {
          state.yt = new YT.Player('yt-player', {
            videoId: r.youtubeId,
            playerVars: {
              start,
              autoplay: 1,
              controls: 1,
              rel: 0,
              modestbranding: 1,
              playsinline: 1,
              mute: 0,
            },
            events: {
              onReady: (e) => {
                if (!state.round || isPreviewRound(state.round)) return;
                const rr = state.round;
                try {
                  e.target.seekTo(Math.max(0, Number(rr.startSeconds) || 0), true);
                  applyYouTubeSound(e.target);
                  e.target.playVideo();
                } catch (_) {}
              },
              onStateChange: (e) => {
                if (!state.round || isPreviewRound(state.round)) return;
                if (e.data === 1) onYtPlaying(state.playToken); // 1 = PLAYING
              },
              onError: (e) => {
                if (!state.round || isPreviewRound(state.round)) return;
                handleYtError(Number(e && e.data), state.playToken);
              },
            },
          });
        } else {
          applyYouTubeSound(state.yt);
          state.yt.loadVideoById({ videoId: r.youtubeId, startSeconds: start });
          state.yt.playVideo();
        }
      } catch (_) {
        handleYtErrorText('Impossible de démarrer le lecteur YouTube.', token);
        return;
      }
      state.ytAutoplayTimer = setTimeout(() => checkYtAutoplay(token), 2500);
    });
  }

  // --- Écran public (fenêtre projetée/partagée) ---------------------------
  // Piloté par BroadcastChannel (même origine, même navigateur) : la vidéo
  // reste sur CETTE fenêtre de contrôle, l'écran public ne montre jamais la
  // vidéo (pour ne pas dévoiler le morceau quand l'hôte partage son écran).
  const present = ('BroadcastChannel' in window) ? new BroadcastChannel('bt-present') : null;
  const pres = { scene: 'idle', data: {}, timer: null, answers: null, paused: false };

  function sendPresent(msg) { if (present) present.postMessage(msg); }

  function presentScene(scene, data) {
    pres.scene = scene;
    pres.data = data || {};
    if (scene !== 'round') { pres.timer = null; pres.answers = null; pres.paused = false; }
    sendPresent(Object.assign({ type: scene }, pres.data));
  }

  function presentTimer(remaining, total) {
    pres.timer = { remaining, total };
    sendPresent({ type: 'timer', remaining, total });
  }

  function presentAnswers(answered, playerCount) {
    pres.answers = { answered, playerCount };
    sendPresent({ type: 'answers', answered, playerCount });
  }

  function presentPaused(paused) {
    pres.paused = paused;
    sendPresent({ type: 'paused', paused });
  }

  // À l'ouverture d'un écran public, il réclame l'état courant : on le repousse.
  if (present) {
    present.onmessage = (ev) => {
      if (!ev.data || ev.data.type !== 'ready') return;
      sendPresent(Object.assign({ type: pres.scene }, pres.data));
      if (pres.scene === 'round') {
        if (pres.timer) sendPresent(Object.assign({ type: 'timer' }, pres.timer));
        if (pres.answers) sendPresent(Object.assign({ type: 'answers' }, pres.answers));
        if (pres.paused) sendPresent({ type: 'paused', paused: true });
      }
    };
  }

  function openPresent() {
    window.open('/present', 'bt-present-win', 'width=1280,height=800');
  }

  // --- API YouTube IFrame -------------------------------------------------
  window.onYouTubeIframeAPIReady = function () {
    state.ytReady = true;
    const waiters = state.ytApiWaiters.splice(0);
    waiters.forEach((fn) => { try { fn(); } catch (_) {} });
  };

  // Remet l'affichage du minuteur à zéro (avant le vrai départ de l'extrait).
  function resetTimerDisplay() {
    const timerEl = $('#round-timer');
    if (timerEl) {
      timerEl.textContent = '…';
      timerEl.classList.remove('timer--low');
    }
    const bar = $('#round-bar');
    if (bar) {
      bar.style.transform = 'scaleX(1)';
      const wrap = bar.closest('.progress');
      if (wrap) wrap.classList.remove('progress--warn');
    }
    const lowEl = $('#round-low');
    if (lowEl) lowEl.hidden = true;
  }

  // Lance la lecture de l'extrait (logique éprouvée : loadVideoById + playVideo).
  // Le minuteur ne partira qu'au vrai début de lecture (onClipStarted, via
  // l'événement PLAYING), pour ne pas voler de secondes aux joueurs.
  function loadClip() {
    const r = state.round;
    if (!r) return;
    clearInterval(state.timer);
    resetTimerDisplay();
    state.playToken += 1;
    clearYtTimers();
    hideYtOverlay();
    state.ytErrorCode = null;
    if (isPreviewRound(r)) {
      loadPreviewClip(r);
      return;
    }
    // Manche YouTube / quiz pur : on s'assure que l'audio natif est arrêté.
    state.primeToken += 1;
    state.primingAudio = false;
    const pa = previewAudioEl();
    if (pa) { try { pa.pause(); } catch (_) {} }
    const stage = $('#round-preview-stage');
    if (stage) stage.hidden = true;
    hidePreviewUnlock();
    if (!r.youtubeId) {
      // Manche « quiz pur » (sans lien YouTube) : pas d'extrait, on ouvre la manche tout de suite.
      const ytWrap = $('#round-yt-wrap');
      if (ytWrap) ytWrap.style.display = 'none';
      onClipStarted();
      return;
    }
    playYouTubeClip(r);
  }

  // Appelé au vrai démarrage de l'extrait : ouvre la manche (joueurs + minuteur).
  function onClipStarted() {
    if (state.clipStarted) return;
    state.clipStarted = true;
    clearTimeout(state.clipFallback);
    socket.emit(BT_EVENTS.HOST_CLIP_STARTED);
    presentRoundGo(); // dévoile les propositions sur l'écran public (pas avant !)
    startCountdown(state.round.durationSeconds);
    scheduleExtractStop(); // l'extrait s'arrête à sa fin, même en révélation manuelle
  }

  // Dévoile les propositions sur l'écran public au vrai départ du morceau.
  // On joint l'ID vidéo pour que l'écran public PRÉCHARGE la miniature du payoff
  // (cache chaud) — elle apparaîtra instantanément à la révélation, sans décalage.
  // L'écran public est piloté par l'hôte (pas un téléphone joueur) : aucun spoiler.
  function presentRoundGo() {
    if (pres.scene === 'round') {
      pres.data.started = true;
      sendPresent({
        type: 'roundGo',
        preloadThumbId: state.round && state.round.youtubeId,
        preloadArtworkUrl: state.round && state.round.artworkUrl,
      });
    }
  }

  function startCountdown(total) {
    state.total = total;
    state.remaining = total;
    updateTimer(state.remaining, state.total);
    runCountdown();
  }

  function runCountdown() {
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      state.remaining -= 1;
      updateTimer(state.remaining, state.total);
      if (state.remaining <= 0) {
        clearInterval(state.timer);
        if (state.manualReveal && !state.autoplay) {
          // Révélation manuelle : on ferme les réponses, on ne révèle pas encore.
          // L'hôte peut rejouer l'extrait puis cliquer « Révéler la réponse ».
          socket.emit(BT_EVENTS.HOST_TIME_UP);
          enterTimeUp();
        } else {
          stopClip();
          socket.emit(BT_EVENTS.HOST_END_ROUND);
        }
      }
    }, 1000);
  }

  // Fin du minuteur en révélation manuelle : réponses closes, en attente de l'hôte.
  function enterTimeUp() {
    // On met l'extrait en pause à sa fin (il ne doit pas déborder sur le morceau) ;
    // l'hôte pourra le rejouer via « Rejouer » avant de révéler.
    clearTimeout(state.clipStopTimer);
    try { if (state.yt) state.yt.pauseVideo(); } catch (_) {}
    const audio = previewAudioEl();
    if (audio) { try { audio.pause(); } catch (_) {} }
    $('#round-timer').textContent = '⏱️';
    $('#round-timer').classList.remove('timer--low');
    $('#round-bar').style.transform = 'scaleX(0)';
    const barWrap = $('#round-bar').closest('.progress');
    if (barWrap) barWrap.classList.remove('progress--warn');
    const lowEl = $('#round-low');
    if (lowEl) lowEl.hidden = true;
    const status = $('#round-status');
    if (status) status.textContent = '⏱️ Temps écoulé — rejoue l\'extrait ou révèle la réponse.';
    const pause = $('#pause-round');
    if (pause) pause.disabled = true; // plus de pause une fois le temps écoulé
    const autoPause = $('#auto-pause-round');
    if (autoPause) autoPause.disabled = true;
    sendPresent({ type: 'timeUp' });
  }

  // Borne l'extrait : met la vidéo en pause à la fin de sa durée pour ne pas
  // déborder sur le reste du morceau (le lecteur YouTube joue sinon toute la vidéo).
  function scheduleExtractStop() {
    clearTimeout(state.clipStopTimer);
    const secs = Math.max(1, Number(state.round && state.round.durationSeconds) || 0);
    state.clipStopTimer = setTimeout(() => {
      try { if (state.yt) state.yt.pauseVideo(); } catch (_) {}
      const audio = previewAudioEl();
      if (audio) { try { audio.pause(); } catch (_) {} }
    }, secs * 1000);
  }

  function syncPauseButtons() {
    for (const id of ['pause-round', 'auto-pause-round']) {
      const btn = document.getElementById(id);
      if (!btn) continue;
      btn.textContent = state.paused ? '▶ Reprendre' : '⏸ Pause';
      btn.setAttribute('aria-pressed', state.paused ? 'true' : 'false');
    }
  }

  function togglePause() {
    const status = $('#round-status');
    if (state.paused) {
      state.paused = false;
      try { if (state.yt) state.yt.pauseVideo(); } catch (_) {}
      if (state.round && isPreviewRound(state.round) && !state.previewUsingYoutube) {
        const audio = previewAudioEl();
        if (audio && audio.src && audio.paused) {
          const p = audio.play();
          if (p && typeof p.catch === 'function') p.catch(() => onPreviewPlayRejected());
        }
      } else {
        try { if (state.yt) state.yt.playVideo(); } catch (_) {}
      }
      runCountdown();
      socket.emit(BT_EVENTS.HOST_RESUME_ROUND, { remainingSeconds: state.remaining });
      window.App.syncClueReveal($('#round-image'), state.remaining, state.total);
      syncPauseButtons();
      if (status) status.textContent = '';
      presentPaused(false);
      presentTimer(state.remaining, state.total);
      // En auto, une révélation anticipée avait pu être annulée par la pause.
      maybeAutoSkip(state.answered, state.playerCount);
    } else {
      state.paused = true;
      clearInterval(state.timer);
      cancelAutoSkip();
      window.App.pauseClueReveal($('#round-image'));
      try { if (state.yt) state.yt.pauseVideo(); } catch (_) {}
      const audio = previewAudioEl();
      if (audio) { try { audio.pause(); } catch (_) {} }
      socket.emit(BT_EVENTS.HOST_PAUSE_ROUND);
      syncPauseButtons();
      if (status) status.textContent = '⏸ En pause — reprends quand tu veux.';
      presentPaused(true);
    }
  }

  function stopClip() {
    clearInterval(state.timer);
    cancelCountdown();
    clearTimeout(state.clipFallback);
    clearTimeout(state.clipStopTimer);
    clearYtTimers();
    state.playToken += 1; // ignore les événements YouTube tardifs
    state.clipStarted = true; // empêche un démarrage tardif après clôture
    try { if (state.yt) state.yt.pauseVideo(); } catch (_) {}
    const audio = previewAudioEl();
    if (audio) { try { audio.pause(); } catch (_) {} }
    hidePreviewUnlock();
    hideYtOverlay();
  }

  function updateTimer(remaining, total) {
    const t = Math.max(0, remaining);
    const timerEl = $('#round-timer');
    const low = t > 0 && t <= 5;
    timerEl.textContent = t;
    timerEl.classList.toggle('timer--low', low);
    window.App.setProgressBar($('#round-bar'), remaining, total);
    const barWrap = $('#round-bar').closest('.progress');
    if (barWrap) barWrap.classList.toggle('progress--warn', low);
    const lowEl = $('#round-low');
    if (lowEl) lowEl.hidden = !low;
    window.App.syncClueReveal($('#round-image'), remaining, total);
    presentTimer(remaining, total);
  }

  // --- Liste des quiz -----------------------------------------------------
  function pluralizeRounds(count) {
    const n = Number(count) || 0;
    return `${n} manche${n > 1 ? 's' : ''}`;
  }

  function closeQuizMenus(except) {
    $$('#quiz-list .quiz-menu[open]').forEach((menu) => {
      if (menu !== except) menu.open = false;
    });
  }

  function quizMenuItem(label, ariaLabel, onClick, opts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-menu__item' + (opts && opts.danger ? ' quiz-menu__item--danger' : '');
    btn.textContent = label;
    btn.setAttribute('aria-label', ariaLabel);
    btn.onclick = (e) => {
      e.stopPropagation();
      const menu = btn.closest('details');
      if (menu) menu.open = false;
      onClick();
    };
    return btn;
  }

  function buildQuizItem(q) {
    const item = document.createElement('div');
    item.className = 'quiz-item';
    item.dataset.quizId = q.id;
    item.dataset.kind = q.isDemo ? 'demo' : 'personal';

    const meta = document.createElement('div');
    meta.className = 'quiz-item__meta';
    meta.innerHTML =
      `<div class="quiz-item__heading">` +
      `<div class="quiz-item__title" title="${escapeHtml(q.title)}">${escapeHtml(q.title)}</div>` +
      `<span class="quiz-kind ${q.isDemo ? 'quiz-kind--demo' : 'quiz-kind--personal'}">${q.isDemo ? 'Démo' : 'Perso'}</span>` +
      `</div>` +
      `<div class="quiz-item__sub"><span class="badge">${pluralizeRounds(q.roundCount)}</span></div>`;
    item.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'quiz-item__actions';

    // Le CTA principal reste le premier bouton de la ligne (contrat e2e).
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn quiz-item__open';
    open.textContent = 'Ouvrir une salle';
    open.onclick = () => openRoomConfig(q.id, q.title);
    actions.appendChild(open);

    // Actions secondaires regroupées dans un menu uniforme « ⋯ » : démo =
    // Dupliquer ; quiz perso = Éditer / Dupliquer / Supprimer.
    const menu = document.createElement('details');
    menu.className = 'quiz-menu';
    const trigger = document.createElement('summary');
    trigger.className = 'quiz-menu__trigger';
    trigger.setAttribute('aria-label', `Autres actions pour ${q.title}`);
    trigger.title = 'Autres actions';
    trigger.innerHTML = '<span aria-hidden="true">⋯</span>';
    menu.appendChild(trigger);

    const panel = document.createElement('div');
    panel.className = 'quiz-menu__panel';
    if (!q.isDemo) {
      panel.appendChild(quizMenuItem('✏️ Éditer', `Éditer ${q.title}`, () => editQuiz(q.id)));
    }
    panel.appendChild(quizMenuItem('⧉ Dupliquer', `Dupliquer ${q.title}`, () => duplicateQuiz(q.id)));
    if (!q.isDemo) {
      panel.appendChild(quizMenuItem('🗑️ Supprimer', `Supprimer ${q.title}`, () => deleteQuiz(q.id, q.title), { danger: true }));
    }
    menu.appendChild(panel);
    menu.addEventListener('toggle', () => {
      if (menu.open) closeQuizMenus(menu);
    });
    actions.appendChild(menu);

    item.appendChild(actions);
    return item;
  }

  function renderQuizGroup(key, title, hint, quizzes, emptyHtml) {
    const section = document.createElement('section');
    section.className = `quiz-group quiz-group--${key}`;
    section.dataset.group = key;
    section.innerHTML =
      `<div class="quiz-group__head">` +
      `<div class="quiz-group__heading">` +
      `<h2 class="quiz-group__title">${title}</h2>` +
      `<span class="count-pill count-pill--soft">${quizzes.length}</span>` +
      `</div>` +
      (hint ? `<p class="quiz-group__hint">${hint}</p>` : '') +
      `</div>`;
    const groupList = document.createElement('div');
    groupList.className = 'quiz-group__list';
    if (quizzes.length === 0 && emptyHtml) {
      groupList.innerHTML = emptyHtml;
    } else {
      quizzes.forEach((q) => groupList.appendChild(buildQuizItem(q)));
    }
    section.appendChild(groupList);
    return section;
  }

  async function loadQuizzes() {
    const list = $('#quiz-list');
    if (!list) return;
    list.setAttribute('aria-busy', 'true');
    list.innerHTML =
      '<div class="home-state home-state--loading" role="status">' +
      '<span class="spinner" aria-hidden="true"></span>' +
      '<span>Chargement de tes quiz…</span></div>';
    try {
      const res = await fetch('/api/quizzes');
      if (res.status === 401) { state.authed = false; show('screen-login'); return; }
      if (!res.ok) throw new Error('http_error');
      const data = await res.json();
      const quizzes = Array.isArray(data.quizzes) ? data.quizzes : [];
      const personal = quizzes.filter((q) => !q.isDemo);
      const demos = quizzes.filter((q) => q.isDemo);

      list.innerHTML = '';
      list.setAttribute('aria-busy', 'false');

      const personalGroup = renderQuizGroup(
        'personal',
        'Mes quiz',
        personal.length ? 'Tes quiz personnels — à lancer ou à modifier.' : '',
        personal,
        `<div class="home-empty-state">` +
        `<span class="home-empty-state__icon" aria-hidden="true">🎛️</span>` +
        `<div class="home-empty-state__body">` +
        `<p class="home-empty-state__title">Aucun quiz perso pour l'instant</p>` +
        `<p class="muted home-empty-state__text">Crée ton premier quiz dans le bloc « Nouveau quiz » : de zéro, depuis une playlist YouTube ou avec l'aide de l'IA.</p>` +
        `</div>` +
        `<button type="button" class="btn btn--ghost btn--sm" id="empty-create-btn">➕ Créer un quiz</button>` +
        `</div>`,
      );
      const emptyCreate = personalGroup.querySelector('#empty-create-btn');
      if (emptyCreate) {
        emptyCreate.onclick = () => {
          const createCard = $('#new-quiz');
          if (createCard) createCard.scrollIntoView({ block: 'start' });
          const builderBtn = $('#toggle-builder');
          if (builderBtn) builderBtn.focus();
        };
      }
      list.appendChild(personalGroup);

      if (demos.length) {
        list.appendChild(
          renderQuizGroup('demo', 'Démo', 'Prêts à jouer — duplique-les pour les adapter.', demos),
        );
      }
    } catch (_) {
      list.setAttribute('aria-busy', 'false');
      list.innerHTML =
        '<div class="home-state home-state--error" role="alert">' +
        '<span class="home-state__icon" aria-hidden="true">⚠️</span>' +
        '<div class="home-state__body">' +
        '<p class="home-state__title">Impossible de charger les quiz.</p>' +
        '<p class="muted">Vérifie ta connexion puis réessaie.</p>' +
        '</div>' +
        '<button type="button" class="btn btn--ghost btn--sm" id="quiz-retry">🔄 Réessayer</button>' +
        '</div>';
      const retry = $('#quiz-retry');
      if (retry) retry.onclick = () => loadQuizzes();
    }
  }

  // --- Authentification ---------------------------------------------------
  let authMode = 'login'; // 'login' | 'register'

  function setAuthMode(mode) {
    authMode = mode;
    const register = mode === 'register';
    $('#tab-login').classList.toggle('active', !register);
    $('#tab-register').classList.toggle('active', register);
    $('#tab-login').setAttribute('aria-pressed', register ? 'false' : 'true');
    $('#tab-register').setAttribute('aria-pressed', register ? 'true' : 'false');
    $('#login-heading').textContent = register ? 'Créer un compte hôte' : 'Connexion hôte';
    $('#login-sub').textContent = register
      ? 'Choisis un identifiant et un mot de passe pour héberger tes quiz.'
      : 'Connecte-toi pour retrouver tes quiz.';
    $('#confirm-row').style.display = register ? '' : 'none';
    $('#register-hint').style.display = register ? '' : 'none';
    $('#login-btn').textContent = register ? '✨ Créer mon compte' : 'Se connecter';
    $('#login-password').setAttribute('autocomplete', register ? 'new-password' : 'current-password');
    $('#login-error').textContent = '';
  }

  async function checkAuth() {
    try {
      const res = await fetch('/api/me');
      if (res.ok) {
        const me = await res.json().catch(() => ({}));
        onAuthed(me.username, me.youtubeImport, me.aiGeneration);
        return;
      }
    } catch (_) { /* réseau : on montre le login */ }
    show('screen-login');
  }

  function setImportAvailability(available) {
    const unavailableMsg = "Import indisponible : la clé API YouTube n'est pas configurée sur le serveur.";
    const btn = $('#toggle-import');
    if (btn) {
      btn.disabled = !available;
      btn.classList.toggle('creation-option--unavailable', !available);
      if (available) btn.removeAttribute('aria-disabled');
      else btn.setAttribute('aria-disabled', 'true');
      btn.title = available ? '' : unavailableMsg;
    }
    const navBtn = $('#nav-import');
    if (navBtn) {
      navBtn.disabled = !available;
      if (available) navBtn.removeAttribute('aria-disabled');
      else navBtn.setAttribute('aria-disabled', 'true');
      navBtn.title = available ? '' : unavailableMsg;
    }
    const railImport = $('#rail-import');
    if (railImport) {
      railImport.disabled = !available;
      railImport.classList.toggle('rail-action--unavailable', !available);
      if (available) railImport.removeAttribute('aria-disabled');
      else railImport.setAttribute('aria-disabled', 'true');
      railImport.title = available ? '' : unavailableMsg;
    }
    const navBadge = $('#nav-import-badge');
    if (navBadge) {
      navBadge.hidden = available;
      navBadge.textContent = available ? '' : 'Indisponible';
    }
    const desc = $('#import-sub');
    if (desc) {
      desc.textContent = available
        ? 'Transforme une playlist YouTube en QCM complet en quelques secondes.'
        : "Indisponible sur ce serveur : la clé API YouTube n'est pas configurée.";
    }
    const cta = $('#toggle-import-cta');
    if (cta) cta.textContent = available ? 'Importer →' : 'Indisponible';
    if (!available) setImportOpen(false);
  }

  function onAuthed(username, youtubeImport, aiGeneration) {
    state.authed = true;
    state.youtubeImport = !!youtubeImport;
    state.aiGeneration = !!aiGeneration;
    const account = $('#host-account');
    if (account) account.style.display = '';
    $('#open-present').style.display = '';
    setImportAvailability(state.youtubeImport);
    applyAiAvailability();
    const label = $('#host-user');
    if (username) {
      label.textContent = username;
      label.title = `Connecté en tant que ${username}`;
      const avatar = $('#host-avatar');
      if (avatar) avatar.textContent = username.trim().charAt(0).toUpperCase() || '?';
      label.style.display = '';
    }
    show('screen-home');
    presentScene('idle');
    loadQuizzes();
    socket.connect(); // le handshake porte désormais le cookie de session
  }

  // Connexion ou inscription selon l'onglet actif.
  async function doAuth() {
    const username = $('#login-username').value.trim();
    const password = $('#login-password').value;
    $('#login-error').textContent = '';
    if (!username || !password) { $('#login-error').textContent = 'Identifiant et mot de passe requis.'; return; }
    if (authMode === 'register') {
      if (password.length < 6) { $('#login-error').textContent = 'Mot de passe : 6 caractères minimum.'; return; }
      if (password !== $('#login-confirm').value) { $('#login-error').textContent = 'Les mots de passe ne correspondent pas.'; return; }
    }
    const btn = $('#login-btn');
    const idleLabel = authMode === 'register' ? '✨ Créer mon compte' : 'Se connecter';
    btn.disabled = true;
    btn.textContent = authMode === 'register' ? 'Création…' : 'Connexion…';
    try {
      const res = await fetch(authMode === 'register' ? '/api/register' : '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        $('#login-error').textContent = authMode === 'register'
          ? (body.message || 'Inscription impossible.')
          : 'Identifiant ou mot de passe incorrect.';
        return;
      }
      const body = await res.json().catch(() => ({}));
      $('#login-password').value = '';
      $('#login-confirm').value = '';
      onAuthed(body.username || username, body.youtubeImport, body.aiGeneration);
    } catch (_) {
      $('#login-error').textContent = 'Erreur réseau.';
    } finally {
      btn.disabled = false;
      btn.textContent = idleLabel;
    }
  }

  async function doLogout() {
    try { await fetch('/api/logout', { method: 'POST' }); } catch (_) {}
    purgeAiChatMemory();
    localStorage.removeItem('bt_host');
    location.reload();
  }

  // --- Constructeur de quiz ----------------------------------------------
  let roundCount = 0;
  function addRoundBlock(data, options) {
    // `data` n'est utilisé que si c'est bien un objet de manche (jamais un event).
    const d = data && typeof data === 'object' && 'youtube' in data ? data : null;
    const addOpts = options && typeof options === 'object' ? options : {};
    roundCount += 1;
    const n = roundCount;
    const opts = d?.options?.length ? d.options : ['', '', '', ''];
    const correct = d?.correctIndex ?? 0;
    const imageMissing = d?.imageMissing === true && !d?.imageUrl;
    const hasPreviewData = d?.audioSource === 'preview' || Boolean(d?.previewProvider && d?.previewProviderId);
    const audioMissing = d?.audioMissing === true && !d?.youtube && !hasPreviewData;
    const ytOpen = !!d?.youtube || audioMissing;
    const imgOpen = !!d?.imageUrl || imageMissing;
    const block = document.createElement('div');
    block.className = 'builder-round';
    block.dataset.round = String(n);
    if (imageMissing) block.dataset.imageMissing = '1';
    if (audioMissing) block.dataset.audioMissing = '1';
    if (d?.previewTitle) block.dataset.previewTitle = d.previewTitle;
    if (d?.previewArtist) block.dataset.previewArtist = d.previewArtist;
    block.innerHTML =
      `<div class="builder-round__head">` +
      `<div class="builder-round__heading">` +
      `<span class="rail-kicker builder-round__kicker">Manche ${n} sur 1</span>` +
      `<h3 class="builder-round__title">Manche ${n}</h3>` +
      `<span class="pill builder-round__meta"></span>` +
      `<span class="pill builder-round__status" aria-live="polite"></span>` +
      `</div>` +
      `<div class="builder-round__ctrls">` +
      `<button type="button" class="btn btn--ghost btn--sm r-up" aria-label="Monter la manche" title="Monter">↑</button>` +
      `<button type="button" class="btn btn--ghost btn--sm r-down" aria-label="Descendre la manche" title="Descendre">↓</button>` +
      `<button type="button" class="btn btn--ghost btn--sm r-del" aria-label="Supprimer la manche" title="Supprimer">🗑️</button>` +
      `</div></div>` +
      `<p class="builder-round__problem" hidden></p>` +
      `<p class="builder-round__warning" hidden></p>` +
      `<div class="editor-body">` +
      `<div class="editor-col editor-col--media">` +
      `<section class="panel round-section round-section--media">` +
      `<div class="panel-title"><div class="round-section__title">Extrait audio</div></div>` +
      `<label>Extrait officiel 30 s <span class="muted">(recherche titre/artiste — iTunes/Deezer, prioritaire sur YouTube)</span></label>` +
      `<div class="preview-search-row search-row">` +
      `<input class="r-search" placeholder="Ex. Queen Bohemian Rhapsody" aria-label="Rechercher un extrait officiel (titre ou artiste)" />` +
      `<button type="button" class="btn btn--ghost btn--sm r-search-btn">🔎 Chercher</button>` +
      `</div>` +
      `<div class="r-search-results" aria-live="polite"></div>` +
      `<div class="r-preview-selected" hidden></div>` +
      `<input type="hidden" class="r-audio-source" value="${escapeHtml(d?.audioSource ?? '')}" />` +
      `<input type="hidden" class="r-preview-provider" value="${escapeHtml(d?.previewProvider ?? '')}" />` +
      `<input type="hidden" class="r-preview-provider-id" value="${escapeHtml(d?.previewProviderId ?? '')}" />` +
      `<input type="hidden" class="r-preview-url" value="${escapeHtml(d?.previewUrl ?? '')}" />` +
      `<input type="hidden" class="r-artwork-url" value="${escapeHtml(d?.artworkUrl ?? '')}" />` +
      `<div class="folds">` +
      `<details class="fold fold--yt"${ytOpen ? ' open' : ''}>` +
      `<summary>Source YouTube (repli)</summary>` +
      `<div class="fold-body">` +
      `<label>Lien YouTube <span class="muted">(facultatif — laisse vide pour une question sans musique)</span></label>` +
      `<div class="r-yt-row">` +
      `<input class="r-yt" placeholder="Lien/ID YouTube, ou vide pour un quiz sans son" aria-label="Lien YouTube (facultatif)" value="${escapeHtml(d?.youtube ?? '')}" />` +
      `<button type="button" class="btn btn--ghost btn--sm r-yt-check" title="Vérifier que la vidéo YouTube est lisible dans un lecteur intégré et contient une piste audio">🔍 Vérifier</button>` +
      `<button type="button" class="btn btn--ghost btn--sm r-preview" title="Écouter l'extrait pour te rappeler le morceau">▶️ Aperçu</button>` +
      `</div>` +
      `<p class="r-yt-status" hidden role="status" aria-live="polite"></p>` +
      `</div></details>` +
      `<details class="fold fold--image"${imgOpen ? ' open' : ''}>` +
      `<summary>Indice visuel (image)</summary>` +
      `<div class="fold-body">` +
      `<label>Image <span class="muted">(URL, facultatif — indice visuel à la place de la vidéo)</span></label>` +
      `<div class="r-img-row">` +
      `<input class="r-img" placeholder="https://.../image.jpg" aria-label="Image (URL facultative, indice visuel)" value="${escapeHtml(d?.imageUrl ?? '')}" />` +
      `<span class="r-img-preview" hidden><img alt="Aperçu de l'indice visuel" /></span>` +
      `</div>` +
      `</div></details>` +
      `</div>` +
      `</section>` +
      `</div>` +
      `<div class="editor-col editor-col--form">` +
      `<section class="panel round-section round-section--question">` +
      `<div class="panel-title"><div class="round-section__title">Question et propositions</div></div>` +
      `<div class="field-row field-row--round">` +
      `<div><label>Départ (s)</label><input class="r-start" type="number" min="0" aria-label="Départ en secondes" value="${d?.startSeconds ?? 0}" /></div>` +
      `<div><label>Durée (s)</label><input class="r-dur" type="number" min="5" max="60" aria-label="Durée en secondes" value="${d?.durationSeconds ?? 20}" /></div>` +
      `<div class="field-row__wide"><label>Question posée aux joueurs</label><input class="r-q" aria-label="Question posée aux joueurs" value="${escapeHtml(d?.question ?? 'Quel est ce morceau ?')}" /></div>` +
      `</div>` +
      `<label>Propositions (coche la bonne réponse)</label>` +
      `<div class="r-options" role="radiogroup" aria-label="Propositions — coche la bonne réponse">` +
      opts.map((val, i) => optionInput(n, i, val, i === correct)).join('') +
      `</div>` +
      `<label>Réponse révélée — facultatif <span style="font-weight:400; color:var(--text-muted)">(vide = la bonne proposition)</span></label><input class="r-answer" aria-label="Réponse révélée (facultative)" placeholder="Laisse vide, ou détaille : Artiste — Titre (année)" value="${escapeHtml(d?.answerLabel ?? '')}" />` +
      `</section>` +
      `</div>` +
      `</div>`;
    $('#builder-rounds').appendChild(block);
    ensureYtMeta(block);
    renderSelectedPreview(block);
    renderImagePreview(block);
    renumberRounds();
    if (addOpts.select !== false) selectRoundBlock(block);
    refreshBuilderSummary();
    if (d?.youtube) {
      const rr = collectRound(block);
      if (rr.youtube && !isPreviewRound(rr) && BT_quizForm.parseYtId(rr.youtube)) {
        scheduleYtVerify(block, 700);
      }
    }
  }

  // --- Vérification YouTube dans le constructeur ---------------------------
  // Chaque manche YouTube est vérifiée côté serveur (lecture intégrée + piste
  // audio). État par bloc : idle | checking | ok | rejected | unverified.
  const YT_VERIFY_CONCURRENCY = 2;
  const ytVerifyQueue = [];
  const ytVerifyQueued = new Set();
  let ytVerifyActive = 0;

  function ensureYtMeta(block) {
    if (!block._yt) {
      block._yt = {
        state: 'idle',
        code: '',
        message: '',
        verdict: null,
        requestId: 0,
        timer: null,
        promise: null,
      };
    }
    return block._yt;
  }

  function youtubeBlockSelected(block) {
    const provider = $('.r-preview-provider', block)?.value.trim() || '';
    const providerId = $('.r-preview-provider-id', block)?.value.trim() || '';
    return !!(provider && providerId);
  }

  function setYtState(block, state, code, message, verdict) {
    const yt = ensureYtMeta(block);
    yt.state = state;
    yt.code = code || '';
    yt.message = message || '';
    yt.verdict = verdict || null;
    refreshBuilderSummary();
  }

  function scheduleYtVerify(block, delay) {
    const yt = ensureYtMeta(block);
    clearTimeout(yt.timer);
    yt.timer = setTimeout(() => {
      yt.timer = null;
      enqueueYtVerify(block);
    }, delay == null ? 650 : delay);
  }

  function enqueueYtVerify(block) {
    if (!block || !block.isConnected || ytVerifyQueued.has(block)) return;
    ytVerifyQueued.add(block);
    ytVerifyQueue.push(block);
    pumpYtVerifyQueue();
  }

  function pumpYtVerifyQueue() {
    while (ytVerifyActive < YT_VERIFY_CONCURRENCY && ytVerifyQueue.length) {
      const block = ytVerifyQueue.shift();
      ytVerifyQueued.delete(block);
      if (!block.isConnected) continue;
      ytVerifyActive += 1;
      verifyYoutubeBlock(block).catch(() => {}).finally(() => {
        ytVerifyActive -= 1;
        pumpYtVerifyQueue();
      });
    }
  }

  function youtubeBlockIntegrityProblem(block, r) {
    if (!block || !r.youtube || isPreviewRound(r)) return '';
    if (!BT_quizForm.parseYtId(r.youtube)) return ''; // déjà couvert par roundProblems
    const yt = ensureYtMeta(block);
    if (yt.state === 'rejected') return yt.message || 'vidéo YouTube refusée (illisible ou sans son).';
    if (yt.state === 'checking') return 'vérification YouTube en cours…';
    return '';
  }

  function youtubeBlockWarning(block, r) {
    if (!block || !r.youtube || isPreviewRound(r)) return '';
    const yt = ensureYtMeta(block);
    if (yt.state === 'unverified') return yt.message || 'piste audio impossible à confirmer.';
    return '';
  }

  async function verifyYoutubeBlock(block) {
    const yt = ensureYtMeta(block);
    const input = ($('.r-yt', block)?.value || '').trim();
    clearTimeout(yt.timer);
    yt.timer = null;
    if (!input) {
      yt.requestId += 1;
      yt.promise = null;
      setYtState(block, 'idle', '', '', null);
      return null;
    }
    const id = BT_quizForm.parseYtId(input);
    if (!id) {
      yt.requestId += 1;
      yt.promise = null;
      setYtState(block, 'rejected', 'invalid_id', 'Lien ou identifiant YouTube invalide (11 caractères attendus).', null);
      return null;
    }
    if (youtubeBlockSelected(block)) {
      yt.requestId += 1;
      yt.promise = null;
      setYtState(block, 'idle', '', '', null);
      return null;
    }
    const requestId = yt.requestId + 1;
    yt.requestId = requestId;
    yt.state = 'checking';
    yt.code = '';
    yt.message = '';
    yt.verdict = null;
    refreshBuilderSummary();
    const promise = (async () => {
      let verdict;
      try {
        const res = await fetch('/api/youtube/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: input }),
        });
        const body = await res.json().catch(() => ({}));
        if (requestId !== yt.requestId) return null;
        if (res.status === 400) {
          verdict = {
            videoId: id, ok: false, verified: true, code: 'invalid_id',
            message: body.message || 'Lien ou identifiant YouTube invalide.',
          };
        } else if (res.status === 401) {
          verdict = {
            videoId: id, ok: false, verified: false, code: 'unverifiable',
            message: 'Session expirée — reconnecte-toi pour vérifier la vidéo.',
          };
        } else if (!res.ok) {
          verdict = {
            videoId: id, ok: false, verified: false, code: 'unreachable',
            message: body.message || 'Vérification YouTube momentanément indisponible.',
          };
        } else if (body && typeof body === 'object' && typeof body.ok === 'boolean') {
          verdict = body;
        } else {
          verdict = {
            videoId: id, ok: false, verified: false, code: 'unverifiable',
            message: 'Réponse de vérification invalide.',
          };
        }
      } catch (_) {
        if (requestId !== yt.requestId) return null;
        verdict = {
          videoId: id, ok: false, verified: false, code: 'unreachable',
          message: 'Impossible de vérifier cette vidéo YouTube pour le moment (réseau).',
        };
      }
      if (requestId !== yt.requestId) return null;
      const currentId = BT_quizForm.parseYtId($('.r-yt', block)?.value || '');
      if (currentId !== id) return null;
      if (youtubeBlockSelected(block)) {
        yt.promise = null;
        setYtState(block, 'idle', '', '', null);
        return null;
      }
      yt.promise = null;
      const state = verdict.ok ? 'ok' : (verdict.verified ? 'rejected' : 'unverified');
      setYtState(block, state, verdict.code, verdict.message, verdict);
      return verdict;
    })();
    yt.promise = promise;
    return promise;
  }

  function onYoutubeInput(block) {
    const yt = ensureYtMeta(block);
    clearTimeout(yt.timer);
    yt.timer = null;
    yt.requestId += 1;
    yt.promise = null;
    const raw = ($('.r-yt', block)?.value || '').trim();
    const rr = collectRound(block);
    if (!raw || isPreviewRound(rr)) {
      yt.state = 'idle';
      yt.code = '';
      yt.message = '';
      yt.verdict = null;
      refreshBuilderSummary();
      return;
    }
    const id = BT_quizForm.parseYtId(raw);
    if (!id) {
      yt.state = 'rejected';
      yt.code = 'invalid_id';
      yt.message = 'Lien ou identifiant YouTube invalide (11 caractères attendus).';
      yt.verdict = null;
      refreshBuilderSummary();
      return;
    }
    yt.state = 'idle';
    yt.code = '';
    yt.message = '';
    yt.verdict = null;
    refreshBuilderSummary();
    scheduleYtVerify(block, 650);
  }

  function renderYoutubeStatus(block, r) {
    const el = $('.r-yt-status', block);
    const btn = $('.r-yt-check', block);
    const yt = ensureYtMeta(block);
    const raw = ($('.r-yt', block)?.value || '').trim();
    if (!el) return;
    el.className = 'r-yt-status';
    if (btn) {
      const busy = yt.state === 'checking';
      btn.disabled = busy || !raw;
      btn.setAttribute('aria-busy', busy ? 'true' : 'false');
      btn.textContent = busy ? '⏳ Vérification…' : '🔍 Vérifier';
    }
    if (!raw) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    if (isPreviewRound(r)) {
      el.hidden = false;
      el.className = 'r-yt-status r-yt-status--idle';
      el.textContent = 'ℹ️ Extrait officiel prioritaire — la vidéo YouTube n’est pas utilisée pour cette manche.';
      el.title = '';
      if (btn) btn.disabled = true;
      return;
    }
    if (!BT_quizForm.parseYtId(raw)) {
      el.hidden = false;
      el.className = 'r-yt-status r-yt-status--rejected';
      el.textContent = '✕ Lien YouTube invalide (colle une URL complète ou un ID de 11 caractères).';
      el.title = '';
      if (btn) btn.disabled = false;
      return;
    }
    el.hidden = false;
    if (yt.state === 'checking') {
      el.className = 'r-yt-status r-yt-status--checking';
      el.textContent = '⏳ Vérification de la lecture et de la piste audio…';
      el.title = 'Vérification côté serveur en cours';
    } else if (yt.state === 'ok') {
      el.className = 'r-yt-status r-yt-status--ok';
      el.textContent = `✓ ${yt.message || 'Lisible avec son — piste audio détectée.'}`;
      el.title = 'Vidéo lisible en intégration et piste audio détectée (structure du flux). Cela ne garantit pas une écoute acoustique : utilise ▶️ Aperçu pour confirmer.';
    } else if (yt.state === 'rejected') {
      el.className = 'r-yt-status r-yt-status--rejected';
      el.textContent = `✕ ${yt.message || 'Vidéo YouTube illisible ou sans piste audio.'}`;
      el.title = yt.message || '';
    } else if (yt.state === 'unverified') {
      el.className = 'r-yt-status r-yt-status--unverified';
      el.textContent = `⚠ Son non vérifié : ${yt.message || 'impossible de confirmer la piste audio.'}`;
      el.title = 'Vérification incertaine (réseau, timeout ou mur anti-bot). Tu peux quand même enregistrer, mais teste avec ▶️ Aperçu.';
    } else {
      el.className = 'r-yt-status r-yt-status--idle';
      el.textContent = 'Non vérifiée — clique sur 🔍 Vérifier ou attends la vérification automatique.';
      el.title = '';
    }
  }

  function markAllYouTubeVerified() {
    $$('.builder-round').forEach((block) => {
      const r = collectRound(block);
      if (!r.youtube || isPreviewRound(r)) return;
      const id = BT_quizForm.parseYtId(r.youtube);
      if (!id) return;
      const yt = ensureYtMeta(block);
      clearTimeout(yt.timer);
      yt.timer = null;
      yt.requestId += 1;
      yt.promise = null;
      yt.state = 'ok';
      yt.code = 'ok';
      yt.message = 'Lisible avec son — piste audio détectée.';
      yt.verdict = { videoId: id, ok: true, verified: true, code: 'ok', message: yt.message };
    });
  }

  async function ensureYouTubeChecksForSave(blocks) {
    const targets = blocks.filter((block) => {
      const r = collectRound(block);
      if (!r.youtube || isPreviewRound(r)) return false;
      if (!BT_quizForm.parseYtId(r.youtube)) return false;
      const yt = ensureYtMeta(block);
      return yt.state === 'idle' || yt.state === 'checking';
    });
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const block = targets[cursor];
        cursor += 1;
        const yt = ensureYtMeta(block);
        if (yt.state === 'checking' && yt.promise) {
          try { await yt.promise; } catch (_) {}
        } else if (yt.state === 'idle') {
          try { await verifyYoutubeBlock(block); } catch (_) {}
        }
      }
    };
    await Promise.all([worker(), worker()]);
  }

  function clickYoutubeVerify(block) {
    if (youtubeBlockSelected(block)) {
      toast('Un extrait officiel est prioritaire sur cette manche — la vidéo YouTube n’est pas utilisée.', 'error');
      return;
    }
    const raw = ($('.r-yt', block)?.value || '').trim();
    if (!raw) {
      toast('Colle un lien YouTube avant de vérifier.', 'error');
      return;
    }
    verifyYoutubeBlock(block).then((verdict) => {
      if (!verdict) return;
      if (verdict.ok) toast('✅ Vidéo YouTube lisible avec son — piste audio détectée.', 'success');
      else if (verdict.verified) toast(`✕ ${verdict.message || 'Vidéo YouTube refusée.'}`, 'error');
      else toast(`⚠ ${verdict.message || 'Son YouTube non vérifié.'}`, 'error');
    });
  }

  function youtubeVerifyCodeLabel(code) {
    switch (code) {
      case 'invalid_id': return 'lien invalide';
      case 'not_found': return 'vidéo introuvable ou supprimée';
      case 'private': return 'vidéo privée';
      case 'embed_disabled': return 'lecture intégrée désactivée';
      case 'no_audio': return 'aucune piste audio';
      case 'live': return 'direct non lisible';
      case 'unplayable': return 'lecture impossible';
      case 'age_restricted': return 'âge restreint';
      case 'timeout': return 'vérification expirée';
      case 'unreachable': return 'vérification impossible';
      case 'unverifiable': return 'son non vérifié';
      default: return 'non vérifiée';
    }
  }

  function providerLabel(provider) {
    return provider === 'itunes' ? 'iTunes' : provider === 'deezer' ? 'Deezer' : 'Extrait officiel';
  }

  // Lit une carte de manche et produit la charge utile envoyée à l'API
  // (même forme que l'ancien saveQuiz, pour ne rien changer côté serveur).
  function collectRound(block) {
    const rows = $$('.option-input-row', block).map((row) => {
      const radio = $('input[type="radio"]', row);
      return { value: $('.r-opt', row).value, checked: !!(radio && radio.checked) };
    });
    const { options, correctIndex } = BT_quizForm.mapOptions(rows);
    const previewProvider = $('.r-preview-provider', block).value.trim();
    const previewProviderId = $('.r-preview-provider-id', block).value.trim();
    const previewUrl = $('.r-preview-url', block).value.trim();
    const artworkUrl = $('.r-artwork-url', block).value.trim();
    const hasPreview = !!(previewProvider && previewProviderId);
    return {
      youtube: $('.r-yt', block).value.trim(),
      image: $('.r-img', block).value.trim(),
      ...(hasPreview ? {
        audioSource: 'preview',
        previewProvider,
        previewProviderId,
        ...(previewUrl ? { previewUrl } : {}),
        ...(artworkUrl ? { artworkUrl } : {}),
      } : {}),
      startSeconds: Number($('.r-start', block).value) || 0,
      durationSeconds: Number($('.r-dur', block).value) || 20,
      question: $('.r-q', block).value.trim(),
      options,
      correctIndex,
      answerLabel: $('.r-answer', block).value.trim(),
      ...(block.dataset.previewTitle ? { previewTitle: block.dataset.previewTitle } : {}),
      ...(block.dataset.previewArtist ? { previewArtist: block.dataset.previewArtist } : {}),
    };
  }

  // Défauts d'une manche, dans l'ordre des messages de validation historiques.
  function roundProblems(r) {
    const problems = [];
    // Lien YouTube FACULTATIF : vide = question de quiz sans musique. S'il est
    // rempli, il doit être valide.
    if (r.youtube && !BT_quizForm.parseYtId(r.youtube)) {
      problems.push('lien YouTube invalide (laisse vide pour une question sans musique).');
    }
    if (r.image && !/^https?:\/\/.+/i.test(r.image)) {
      problems.push("URL d'image invalide (doit commencer par http:// ou https://).");
    }
    if (r.audioSource === 'preview') {
      if (!r.previewProvider || !r.previewProviderId) {
        problems.push('extrait officiel incomplet — relance la recherche et choisis un résultat.');
      }
      if (r.previewUrl && !/^https?:\/\/.+/i.test(r.previewUrl)) {
        problems.push("URL d'extrait invalide.");
      }
      if (r.artworkUrl && !/^https?:\/\/.+/i.test(r.artworkUrl)) {
        problems.push('URL de pochette invalide.');
      }
      if (r.durationSeconds > 30) {
        problems.push('un extrait officiel est limité à 30 secondes.');
      }
    }
    if (r.options.length < 2) problems.push('ajoute au moins 2 propositions.');
    if (!r.question) problems.push('écris la question posée.');
    return problems;
  }

  function formatRoundDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  }

  function renderImagePreview(block) {
    const input = $('.r-img', block);
    const wrap = $('.r-img-preview', block);
    if (!input || !wrap) return;
    let img = $('img', wrap);
    if (!img) {
      img = document.createElement('img');
      img.alt = "Aperçu de l'indice visuel";
      wrap.appendChild(img);
    }
    const url = input.value.trim();
    if (/^https?:\/\/.+/i.test(url)) {
      img.onerror = () => { wrap.hidden = true; };
      img.onload = () => { wrap.hidden = false; };
      img.src = url;
      wrap.hidden = false;
    } else {
      img.onerror = null;
      img.onload = null;
      img.removeAttribute('src');
      wrap.hidden = true;
    }
  }

  // Met à jour la pastille d'état, la méta source/durée et la ligne de problème
  // d'une carte de manche. Retourne la liste des problèmes restants.
  function updateRoundStatus(block) {
    const r = collectRound(block);
    const problems = roundProblems(r);
    const ytProblem = youtubeBlockIntegrityProblem(block, r);
    if (ytProblem) problems.push(`vidéo YouTube : ${ytProblem}`);
    const ytWarning = youtubeBlockWarning(block, r);
    // Une URL d'image valide fournie manuellement retire l'état « image manquante ».
    if (block.dataset.imageMissing === '1' && /^https?:\/\/.+/i.test(r.image)) {
      delete block.dataset.imageMissing;
    }
    // Ajouter un extrait officiel, une vidéo YouTube ou une image retire l'état
    // « extrait à compléter ».
    if (
      block.dataset.audioMissing === '1' &&
      (isPreviewRound(r) || r.youtube || /^https?:\/\/.+/i.test(r.image))
    ) {
      delete block.dataset.audioMissing;
    }
    const imageMissing = block.dataset.imageMissing === '1' && !r.image;
    const audioMissing =
      block.dataset.audioMissing === '1' && !isPreviewRound(r) && !r.youtube && !r.image;
    const status = $('.builder-round__status', block);
    const meta = $('.builder-round__meta', block);
    const problemEl = $('.builder-round__problem', block);
    const warningEl = $('.builder-round__warning', block);
    if (meta) {
      let source = 'Sans audio';
      if (r.audioSource === 'preview') source = `Extrait ${providerLabel(r.previewProvider)}`;
      else if (r.youtube) source = 'YouTube';
      else if (r.image) source = 'Image';
      else if (imageMissing) source = 'Image manquante';
      else if (audioMissing) source = 'Extrait à compléter';
      meta.textContent = `${source} · ${formatRoundDuration(r.durationSeconds)}`;
    }
    if (status) {
      if (problems.length) {
        status.className = 'pill pill--warn builder-round__status';
        status.textContent = `⚠ À compléter${problems.length > 1 ? ` · ${problems.length}` : ''}`;
        status.title = problems.join(' · ');
      } else if (imageMissing) {
        status.className = 'pill pill--warn builder-round__status';
        status.textContent = '⚠ Image manquante';
        status.title = "Aucune image n'a pu être trouvée automatiquement — ajoute une URL d'image ou enregistre sans image.";
      } else if (audioMissing) {
        status.className = 'pill pill--warn builder-round__status';
        status.textContent = '⚠ Extrait à compléter';
        status.title = "Vérification des extraits désactivée — cherche un extrait officiel ou ajoute un lien YouTube, ou enregistre la manche sans audio.";
      } else if (ytWarning) {
        status.className = 'pill pill--warn builder-round__status';
        status.textContent = '⚠ Son non vérifié';
        status.title = ytWarning;
      } else {
        status.className = 'pill pill--green builder-round__status';
        status.textContent = '✓ Prête';
        status.title = 'Manche prête à être enregistrée';
      }
    }
    const hasWarning = Boolean(ytWarning) || imageMissing || audioMissing;
    block.classList.toggle('builder-round--ready', problems.length === 0 && !hasWarning);
    block.classList.toggle('builder-round--todo', problems.length > 0);
    block.classList.toggle('builder-round--warn', problems.length === 0 && hasWarning);
    block.classList.toggle('builder-round--image-missing', imageMissing);
    block.classList.toggle('builder-round--audio-missing', audioMissing);
    if (problemEl) {
      if (problems.length) {
        problemEl.hidden = false;
        problemEl.textContent = `À compléter : ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1})` : ''}`;
      } else {
        problemEl.hidden = true;
        problemEl.textContent = '';
      }
    }
    if (warningEl) {
      if (imageMissing) {
        warningEl.hidden = false;
        warningEl.textContent =
          "Image manquante : aucune image n'a pu être trouvée automatiquement. Ajoute une URL d'image ou enregistre la manche sans image.";
      } else if (audioMissing) {
        warningEl.hidden = false;
        warningEl.textContent =
          "Extrait à compléter : la vérification des sources était désactivée et aucune URL audio n'est inventée. Cherche un extrait officiel ou ajoute un lien YouTube, ou enregistre la manche sans audio.";
      } else {
        warningEl.hidden = true;
        warningEl.textContent = '';
      }
    }
    renderYoutubeStatus(block, r);
    return problems;
  }

  // Reflète l'état de complétude dans l'en-tête du constructeur et la barre
  // d'enregistrement collante (le bouton Enregistrer reste cliquable : la
  // validation au clic garde ses toasts précis).
  function refreshBuilderSummary() {
    const blocks = $$('.builder-round');
    let ready = 0;
    let blocking = 0;
    let ytWarnings = 0;
    let missingImages = 0;
    let missingAudio = 0;
    blocks.forEach((b) => {
      const probs = updateRoundStatus(b);
      const r = collectRound(b);
      const imageMissing = b.classList.contains('builder-round--image-missing');
      const audioMissing = b.classList.contains('builder-round--audio-missing');
      const ytWarn = !!youtubeBlockWarning(b, r);
      if (probs.length > 0) blocking += 1;
      else if (imageMissing) missingImages += 1;
      else if (audioMissing) missingAudio += 1;
      else if (ytWarn) ytWarnings += 1;
      else ready += 1;
    });
    const total = blocks.length;
    const todo = total - ready;
    const warnings = ytWarnings + missingImages + missingAudio;
    const countEl = $('#builder-count');
    if (countEl) countEl.textContent = `${total} manche${total > 1 ? 's' : ''}`;
    const readyEl = $('#builder-ready');
    if (readyEl) readyEl.textContent = `${ready} prête${ready > 1 ? 's' : ''}`;
    const todoEl = $('#builder-todo');
    if (todoEl) {
      todoEl.hidden = todo === 0;
      const parts = [];
      if (blocking > 0) parts.push(`${blocking} à compléter`);
      if (ytWarnings > 0) parts.push(`${ytWarnings} non vérifiée${ytWarnings > 1 ? 's' : ''}`);
      if (missingImages > 0) {
        parts.push(`${missingImages} image${missingImages > 1 ? 's' : ''} manquante${missingImages > 1 ? 's' : ''}`);
      }
      if (missingAudio > 0) {
        parts.push(`${missingAudio} extrait${missingAudio > 1 ? 's' : ''} à compléter`);
      }
      todoEl.textContent = parts.join(' · ') || `${todo} à compléter`;
    }
    const titleVal = $('#quiz-title') ? $('#quiz-title').value.trim() : '';
    const savebar = $('#editor-savebar');
    const sTitle = $('#savebar-title');
    const sHint = $('#savebar-hint');
    let msgTitle = 'Tout est prêt';
    let msgHint = `${total} manche${total > 1 ? 's' : ''} prête${total > 1 ? 's' : ''} — tu peux enregistrer le quiz.`;
    if (!titleVal) {
      msgTitle = 'Titre du quiz manquant';
      msgHint = "Donne un titre au quiz pour l'enregistrer.";
    } else if (blocking > 0) {
      msgTitle = `${blocking} manche${blocking > 1 ? 's' : ''} à compléter`;
      msgHint = "Complète ou corrige les champs signalés avant d'enregistrer.";
    } else if (warnings > 0) {
      const warnParts = [];
      const hintParts = [];
      if (ytWarnings > 0) {
        warnParts.push(`${ytWarnings} son${ytWarnings > 1 ? 's' : ''} YouTube non vérifié${ytWarnings > 1 ? 's' : ''}`);
        hintParts.push("La lecture n'a pas pu être confirmée pour toutes les vidéos YouTube");
      }
      if (missingImages > 0) {
        warnParts.push(`${missingImages} image${missingImages > 1 ? 's' : ''} manquante${missingImages > 1 ? 's' : ''}`);
        hintParts.push('Ajoute les images manquantes dans l\'éditeur');
      }
      if (missingAudio > 0) {
        warnParts.push(`${missingAudio} extrait${missingAudio > 1 ? 's' : ''} à compléter`);
        hintParts.push('Ajoute les extraits manquants dans l\'éditeur');
      }
      msgTitle = warnParts.join(' · ');
      msgHint = `${hintParts.join(' et ')} — tu peux quand même enregistrer.`;
    }
    if (sTitle) sTitle.textContent = msgTitle;
    if (sHint) sHint.textContent = msgHint;
    if (savebar) {
      savebar.classList.toggle('editor-savebar--ready', !!titleVal && todo === 0 && warnings === 0);
      savebar.classList.toggle('editor-savebar--warn', !titleVal || todo > 0 || warnings > 0);
    }
    const empty = $('#builder-empty');
    if (empty) empty.hidden = total > 0;
    const nav = $('#editor-nav');
    if (nav) nav.hidden = total === 0;
    const railCount = $('#rail-round-count');
    if (railCount) railCount.textContent = String(total);
    const mobileTitle = $('#mobile-quiz-title');
    if (mobileTitle) {
      mobileTitle.textContent = titleVal || ($('#builder-heading')?.textContent || 'Nouveau quiz');
    }
    const mobilePill = $('#mobile-draft-pill');
    if (mobilePill) mobilePill.innerHTML = '<span class="dot" aria-hidden="true"></span>' + (state.editingQuizId ? 'Modifications' : 'Non enregistré');
    const draftPillText = $('#draft-pill-text');
    if (draftPillText) {
      draftPillText.textContent = state.editingQuizId ? 'Modifications non enregistrées' : 'Brouillon non enregistré';
    }
    syncRailRounds();
    updateEditorNav();
  }

  // --- Navigation par manches (rail, onglets mobile, précédente/suivante) --
  const editorDesktopQuery = window.matchMedia('(min-width: 1024px)');
  const editorDrawerQuery = window.matchMedia('(min-width: 1024px) and (max-width: 1279px)');
  const editorMobileQuery = window.matchMedia('(max-width: 1023px)');

  function isMobileEditor() {
    return editorMobileQuery.matches;
  }

  let chatDrawerOpen = false;

  function openChatDrawer() {
    if (!editorDrawerQuery.matches || chatDrawerOpen) return;
    const builder = $('#builder');
    const chat = $('#ai-chat');
    const backdrop = $('#chat-backdrop');
    const trigger = $('#rail-open-chat');
    if (!builder || !chat) return;
    chatDrawerOpen = true;
    builder.classList.add('chat-open');
    if (backdrop) backdrop.classList.add('is-open');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    const input = $('#ai-chat-input');
    const closeBtn = $('#chat-close');
    const target = (input && !input.disabled) ? input : closeBtn;
    if (target && typeof target.focus === 'function') target.focus();
  }

  function closeChatDrawer(opts) {
    const options = opts || {};
    const builder = $('#builder');
    const backdrop = $('#chat-backdrop');
    const trigger = $('#rail-open-chat');
    const wasOpen = chatDrawerOpen || !!(builder && builder.classList.contains('chat-open'));
    chatDrawerOpen = false;
    if (builder) builder.classList.remove('chat-open');
    if (backdrop) backdrop.classList.remove('is-open');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    if (wasOpen && options.restoreFocus !== false && trigger && !trigger.hidden) {
      try { trigger.focus(); } catch (_) { /* focus impossible */ }
    }
  }

  function updateEditorNav() {
    const blocks = $$('.builder-round');
    const selected = blocks.find((b) => b.classList.contains('is-selected')) || blocks[0];
    const idx = selected ? blocks.indexOf(selected) : -1;
    const pos = $('#builder-position');
    if (pos) pos.textContent = blocks.length ? `${idx + 1} / ${blocks.length}` : '0 / 0';
    const prev = $('#builder-prev');
    if (prev) prev.disabled = idx <= 0;
    const next = $('#builder-next');
    if (next) next.disabled = idx < 0 || idx >= blocks.length - 1;
  }

  function updateRailItem(item, block, index) {
    if (!item || !block) return;
    const selected = block.classList.contains('is-selected');
    item.classList.toggle('is-selected', selected);
    if (selected) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
    const q = $('.round-item__q', item);
    if (q) q.textContent = ($('.r-q', block)?.value || '').trim() || 'Nouvelle manche';
    const meta = $('.round-item__meta', item);
    if (meta) meta.textContent = $('.builder-round__meta', block)?.textContent || '';
    const imageMissing = block.classList.contains('builder-round--image-missing');
    const audioMissing = block.classList.contains('builder-round--audio-missing');
    const badge = $('.round-item__badge', item);
    if (badge) {
      if (audioMissing) {
        badge.hidden = false;
        badge.textContent = 'Extrait à compléter';
      } else if (imageMissing) {
        badge.hidden = false;
        badge.textContent = 'Image manquante';
      } else {
        badge.hidden = true;
        badge.textContent = 'Image manquante';
      }
    }
    const status = $('.round-item__status', item);
    if (status) {
      const ready = block.classList.contains('builder-round--ready');
      const todo = block.classList.contains('builder-round--todo');
      if (ready) {
        status.className = 'round-item__status is-ready';
        status.textContent = '✓';
        status.setAttribute('aria-label', 'Prête');
      } else if (audioMissing && !todo) {
        status.className = 'round-item__status is-warn';
        status.textContent = '⚠';
        status.setAttribute('aria-label', 'Extrait à compléter');
      } else if (imageMissing && !todo) {
        status.className = 'round-item__status is-warn';
        status.textContent = '⚠';
        status.setAttribute('aria-label', 'Image manquante');
      } else {
        status.className = 'round-item__status is-todo';
        status.textContent = '⚠';
        status.setAttribute('aria-label', 'À compléter');
      }
    }
    const num = $('.round-item__num', item);
    if (num) num.textContent = String(index + 1);
  }

  function rebuildRailRounds() {
    const rail = $('#rail-rounds');
    if (!rail) return;
    const blocks = $$('.builder-round');
    rail.innerHTML = '';
    blocks.forEach((block, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'round-item';
      item.dataset.index = String(i);
      const num = document.createElement('span');
      num.className = 'round-item__num';
      num.setAttribute('aria-hidden', 'true');
      const body = document.createElement('span');
      body.className = 'round-item__body';
      const q = document.createElement('span');
      q.className = 'round-item__q';
      const meta = document.createElement('span');
      meta.className = 'round-item__meta';
      const badge = document.createElement('span');
      badge.className = 'round-item__badge';
      badge.hidden = true;
      badge.textContent = 'Image manquante';
      body.appendChild(q);
      body.appendChild(meta);
      body.appendChild(badge);
      const status = document.createElement('span');
      status.className = 'round-item__status';
      item.appendChild(num);
      item.appendChild(body);
      item.appendChild(status);
      updateRailItem(item, block, i);
      rail.appendChild(item);
    });
  }

  function syncRailRounds() {
    const rail = $('#rail-rounds');
    if (!rail) return;
    const blocks = $$('.builder-round');
    const items = $$('.round-item', rail);
    if (items.length !== blocks.length) {
      rebuildRailRounds();
      return;
    }
    blocks.forEach((block, i) => updateRailItem(items[i], block, i));
  }

  function selectRoundBlock(block, opts) {
    const options = opts || {};
    const blocks = $$('.builder-round');
    const idx = blocks.indexOf(block);
    if (idx < 0) return;
    state.editorSelectedIndex = idx;
    blocks.forEach((b, i) => {
      const selected = i === idx;
      b.classList.toggle('is-selected', selected);
      b.setAttribute('aria-hidden', selected ? 'false' : 'true');
    });
    syncRailRounds();
    updateEditorNav();
    if (options.switchTab !== false && isMobileEditor()) setEditorTab('edit', { focus: false });
    if (options.scroll !== false) {
      const scroll = $('#editor-scroll');
      if (scroll) scroll.scrollTop = 0;
    }
  }

  function selectRoundByIndex(index, opts) {
    const blocks = $$('.builder-round');
    if (!blocks.length) return;
    const clamped = Math.max(0, Math.min(blocks.length - 1, index));
    selectRoundBlock(blocks[clamped], opts);
  }

  function setEditorTab(tab, opts) {
    const options = opts || {};
    const allowed = ['rounds', 'edit', 'chat'];
    const next = allowed.includes(tab) ? tab : 'edit';
    state.editorTab = next;
    const builder = $('#builder');
    if (builder) builder.dataset.tab = next;
    $$('.tab-btn', builder || document).forEach((btn) => {
      const selected = btn.dataset.tab === next;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
      if (selected && options.focus) btn.focus();
    });
    $$('.pane', builder || document).forEach((pane) => {
      const paneName = pane.id === 'ai-chat' ? 'chat' : pane.dataset.pane;
      pane.classList.toggle('is-active', paneName === next);
    });
  }

  function moveRoundSelection(delta) {
    const blocks = $$('.builder-round');
    const current = blocks.findIndex((b) => b.classList.contains('is-selected'));
    if (current < 0) return;
    const target = current + delta;
    if (target < 0 || target >= blocks.length) return;
    selectRoundByIndex(target);
  }

  // Affiche la sélection d'extrait courant d'une manche (pochette, titre, écoute).
  function renderSelectedPreview(block) {
    const box = $('.r-preview-selected', block);
    const dur = $('.r-dur', block);
    if (!box) return;
    const provider = $('.r-preview-provider', block).value;
    const providerId = $('.r-preview-provider-id', block).value;
    if (!provider || !providerId) {
      box.hidden = true;
      box.innerHTML = '';
      if (dur) dur.max = '60';
      return;
    }
    if (dur) {
      dur.max = '30';
      if (Number(dur.value) > 30) dur.value = '30';
    }
    const artwork = $('.r-artwork-url', block).value;
    const title = block.dataset.previewTitle || $('.r-answer', block).value.trim() || 'Extrait officiel';
    const artist = block.dataset.previewArtist || providerLabel(provider);
    box.hidden = false;
    box.innerHTML = '';
    if (/^https?:\/\//i.test(artwork)) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = artwork;
      img.onerror = () => { img.hidden = true; };
      box.appendChild(img);
    }
    const meta = document.createElement('div');
    meta.className = 'preview-selected__meta';
    const titleEl = document.createElement('strong');
    titleEl.className = 'preview-result__title';
    titleEl.textContent = title;
    const sub = document.createElement('span');
    sub.className = 'preview-result__sub';
    sub.textContent = `${artist} · ${providerLabel(provider)}`;
    meta.appendChild(titleEl);
    meta.appendChild(sub);
    box.appendChild(meta);
    const actions = document.createElement('div');
    actions.className = 'preview-selected__actions';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'btn btn--ghost btn--sm r-preview-play';
    play.textContent = '▶️ Écouter';
    play.title = "Écouter l'extrait dans l'éditeur";
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn--ghost btn--sm r-preview-remove';
    remove.textContent = '✖️ Retirer';
    actions.appendChild(play);
    actions.appendChild(remove);
    box.appendChild(actions);
  }

  function optionInput(n, i, value, checked) {
    return (
      `<div class="option-input-row">` +
      `<label class="option-radio-hit"><input type="radio" name="correct-${n}" value="${i}" aria-label="Bonne réponse : proposition ${i + 1}" ${checked ? 'checked' : ''} /></label>` +
      `<span class="option-swatch" data-c="${i % 6}" aria-hidden="true">${OPTION_SHAPES[i % 6]}</span>` +
      `<input class="r-opt" aria-label="Proposition ${i + 1}" placeholder="Proposition ${i + 1}" value="${escapeHtml(value || '')}" />` +
      `</div>`
    );
  }

  // Renumérote les titres « Manche N » selon l'ordre courant et met à jour l'état
  // des flèches (désactivées en haut/bas).
  function renumberRounds() {
    const blocks = $$('.builder-round');
    blocks.forEach((b, i) => {
      const n = i + 1;
      b.setAttribute('role', 'group');
      b.setAttribute('aria-label', `Manche ${n}`);
      const kicker = b.querySelector('.builder-round__kicker');
      if (kicker) kicker.textContent = `Manche ${n} sur ${blocks.length}`;
      const title = b.querySelector('.builder-round__title');
      if (title) title.textContent = `Manche ${n}`;
      const up = b.querySelector('.r-up');
      const down = b.querySelector('.r-down');
      const del = b.querySelector('.r-del');
      if (up) { up.disabled = i === 0; up.setAttribute('aria-label', `Monter la manche ${n}`); }
      if (down) { down.disabled = i === blocks.length - 1; down.setAttribute('aria-label', `Descendre la manche ${n}`); }
      if (del) del.setAttribute('aria-label', `Supprimer la manche ${n}`);
    });
    rebuildRailRounds();
    updateEditorNav();
  }

  function moveRound(block, dir) {
    if (dir < 0 && block.previousElementSibling) {
      block.parentNode.insertBefore(block, block.previousElementSibling);
    } else if (dir > 0 && block.nextElementSibling) {
      block.parentNode.insertBefore(block.nextElementSibling, block);
    }
    renumberRounds();
    selectRoundBlock(block, { scroll: false, switchTab: false });
    refreshBuilderSummary();
  }

  function removeRound(block) {
    const blocks = $$('.builder-round');
    if (blocks.length <= 1) { toast('Il faut au moins une manche.', 'error'); return; }
    const idx = blocks.indexOf(block);
    block.remove();
    renumberRounds();
    const rest = $$('.builder-round');
    if (rest.length) {
      const selected = rest.find((b) => b.classList.contains('is-selected'));
      selectRoundBlock(selected || rest[Math.min(idx, rest.length - 1)], { scroll: false, switchTab: false });
    }
    refreshBuilderSummary();
  }

  // --- Recherche et aperçu d'extraits officiels dans le constructeur ------
  function stopEditorPreview() {
    const audio = editorAudioEl();
    if (!audio) return;
    try { audio.pause(); audio.currentTime = 0; } catch (_) {}
  }

  function playEditorPreview(url) {
    const audio = editorAudioEl();
    if (!audio || !url) return;
    stopEditorPreview();
    audio.muted = !(window.App && window.App.Sound && window.App.Sound.enabled);
    audio.dataset.src = url;
    audio.src = url;
    audio.load();
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => toast('Lecture impossible dans l\'éditeur.', 'error'));
  }

  function toggleEditorPreview(block) {
    const audio = editorAudioEl();
    const url = $('.r-preview-url', block).value;
    if (!audio) return;
    if (!url) {
      toast('Aucun extrait sélectionné — recherche un morceau d\'abord.', 'error');
      return;
    }
    if (audio.dataset.src === url && !audio.paused) {
      audio.pause();
      return;
    }
    audio.muted = !(window.App && window.App.Sound && window.App.Sound.enabled);
    if (audio.dataset.src !== url) {
      audio.dataset.src = url;
      audio.src = url;
      audio.load();
    }
    try { audio.currentTime = 0; } catch (_) {}
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => toast('Lecture impossible dans l\'éditeur.', 'error'));
  }

  function clearPreviewSelection(block) {
    $('.r-audio-source', block).value = '';
    $('.r-preview-provider', block).value = '';
    $('.r-preview-provider-id', block).value = '';
    $('.r-preview-url', block).value = '';
    $('.r-artwork-url', block).value = '';
    delete block.dataset.previewTitle;
    delete block.dataset.previewArtist;
    stopEditorPreview();
    renderSelectedPreview(block);
    const yt = ensureYtMeta(block);
    clearTimeout(yt.timer);
    yt.timer = null;
    yt.requestId += 1;
    yt.promise = null;
    yt.state = 'idle';
    yt.code = '';
    yt.message = '';
    yt.verdict = null;
    scheduleYtVerify(block, 650);
    refreshBuilderSummary();
  }

  function pickPreviewResult(block, index) {
    const results = block._previewResults || [];
    const r = results[index];
    if (!r) return;
    $('.r-audio-source', block).value = 'preview';
    $('.r-preview-provider', block).value = r.provider || '';
    $('.r-preview-provider-id', block).value = r.providerId || '';
    $('.r-preview-url', block).value = r.previewUrl || '';
    $('.r-artwork-url', block).value = r.artworkUrl || '';
    block.dataset.previewTitle = r.title || '';
    block.dataset.previewArtist = r.artist || '';
    const answer = $('.r-answer', block);
    if (answer && !answer.value.trim()) answer.value = `${r.title} — ${r.artist}`;
    $('.r-search-results', block).innerHTML = '';
    renderSelectedPreview(block);
    const yt = ensureYtMeta(block);
    clearTimeout(yt.timer);
    yt.timer = null;
    yt.requestId += 1;
    yt.promise = null;
    yt.state = 'idle';
    yt.code = '';
    yt.message = '';
    yt.verdict = null;
    refreshBuilderSummary();
    playEditorPreview(r.previewUrl);
  }

  async function searchPreview(block) {
    const input = $('.r-search', block);
    const box = $('.r-search-results', block);
    if (!input || !box) return;
    const q = input.value.trim();
    if (q.length < 2) {
      toast('Tape au moins 2 caractères pour chercher un extrait.', 'error');
      return;
    }
    box.innerHTML = '<p class="muted">Recherche d\'extraits…</p>';
    try {
      const res = await fetch(`/api/previews/search?q=${encodeURIComponent(q)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        box.innerHTML = '';
        const msg = document.createElement('p');
        msg.className = 'muted';
        msg.textContent = body.message || 'Recherche indisponible pour le moment.';
        box.appendChild(msg);
        return;
      }
      const results = Array.isArray(body.results) ? body.results : [];
      block._previewResults = results;
      box.innerHTML = '';
      if (results.length === 0) {
        const msg = document.createElement('p');
        msg.className = 'muted';
        msg.textContent = 'Aucun extrait trouvé. Essaie « Artiste Titre ».';
        box.appendChild(msg);
        return;
      }
      results.forEach((r, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preview-result r-pick';
        btn.dataset.index = String(idx);
        btn.setAttribute('aria-label', `Choisir ${r.title || 'extrait'} — ${r.artist || providerLabel(r.provider)}`);
        if (r.artworkUrl && /^https?:\/\//i.test(r.artworkUrl)) {
          const img = document.createElement('img');
          img.alt = '';
          img.src = r.artworkUrl;
          img.onerror = () => { img.hidden = true; };
          btn.appendChild(img);
        }
        const meta = document.createElement('span');
        meta.className = 'preview-result__meta';
        const title = document.createElement('span');
        title.className = 'preview-result__title';
        title.textContent = r.title || 'Sans titre';
        const sub = document.createElement('span');
        sub.className = 'preview-result__sub';
        const dur = r.duration ? ` · ${r.duration}s` : '';
        sub.textContent = `${r.artist || ''} · ${providerLabel(r.provider)}${dur}`;
        meta.appendChild(title);
        meta.appendChild(sub);
        btn.appendChild(meta);
        const pick = document.createElement('span');
        pick.className = 'preview-provider-badge';
        pick.textContent = 'Choisir';
        btn.appendChild(pick);
        box.appendChild(btn);
      });
    } catch (_) {
      box.innerHTML = '<p class="muted">Erreur réseau pendant la recherche.</p>';
    }
  }

  // Délégation des clics sur les contrôles de manche (↑ ↓ 🗑️, recherche, aperçu).
  function onBuilderRoundsClick(e) {
    const btn = e.target.closest('button');
    if (!btn) return;
    const block = btn.closest('.builder-round');
    if (!block) return;
    if (btn.classList.contains('r-up')) moveRound(block, -1);
    else if (btn.classList.contains('r-down')) moveRound(block, 1);
    else if (btn.classList.contains('r-del')) removeRound(block);
    else if (btn.classList.contains('r-search-btn')) searchPreview(block);
    else if (btn.classList.contains('r-pick')) pickPreviewResult(block, Number(btn.dataset.index));
    else if (btn.classList.contains('r-yt-check')) clickYoutubeVerify(block);
    else if (btn.classList.contains('r-preview-play')) toggleEditorPreview(block);
    else if (btn.classList.contains('r-preview-remove')) clearPreviewSelection(block);
    else if (btn.classList.contains('r-preview')) previewRound(block);
  }

  function onBuilderRoundsKeydown(e) {
    if (e.key !== 'Enter' || !e.target.classList.contains('r-search')) return;
    const block = e.target.closest('.builder-round');
    if (!block) return;
    e.preventDefault();
    searchPreview(block);
  }

  // Mise à jour en direct des pastilles/statuts de manche pendant la saisie.
  function onBuilderRoundsInput(e) {
    const block = e.target.closest ? e.target.closest('.builder-round') : null;
    if (!block) return;
    if (e.target.classList.contains('r-img')) renderImagePreview(block);
    if (e.target.classList.contains('r-yt')) {
      onYoutubeInput(block);
      return;
    }
    refreshBuilderSummary();
  }

  function isPanelOpen(selector) {
    const el = $(selector);
    return !!el && el.style.display !== 'none' && el.style.display !== '';
  }

  // Synchronise l'entrée active de la sidebar (écran + panneau ouvert).
  function syncSidebarNav() {
    const onHome = document.body.dataset.screen === 'screen-home';
    let activeId = null;
    if (onHome) {
      if (isPanelOpen('#ai-panel')) activeId = 'nav-ai';
      else if (isPanelOpen('#import-panel')) activeId = 'nav-import';
      else if (isPanelOpen('#builder')) activeId = 'nav-new-quiz';
      else activeId = 'nav-home';
    }
    ['nav-home', 'nav-new-quiz', 'nav-ai', 'nav-import'].forEach((id) => {
      const item = document.getElementById(id);
      if (!item) return;
      if (id === activeId) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
  }

  window.addEventListener('app:screen', () => syncSidebarNav());

  function updateHomePanelState() {
    const home = $('#screen-home');
    const builderOpen = isPanelOpen('#builder');
    const aiPanel = $('#ai-panel');
    const aiDocked = !!(aiPanel && aiPanel.classList.contains('ai-panel--result-docked'));
    const panelOpen = isPanelOpen('#import-panel') || isPanelOpen('#ai-panel');
    const modalPanelOpen = isPanelOpen('#import-panel') || (isPanelOpen('#ai-panel') && !aiDocked);
    if (home) {
      home.classList.toggle('home--panel-open', builderOpen || panelOpen);
      home.classList.toggle('home--editor-open', builderOpen);
    }
    document.body.classList.toggle('host-editor-open', builderOpen);
    document.body.classList.toggle('host-editor-panel-open', builderOpen && modalPanelOpen);
    syncSidebarNav();
  }

  function placeEditorSavebar() {
    const savebar = $('#editor-savebar');
    const rail = $('#pane-rounds');
    const builder = $('#builder');
    if (!savebar || !rail || !builder) return;
    requestAnimationFrame(() => {
      if (!document.contains(savebar)) return;
      if (editorDesktopQuery.matches) {
        if (savebar.parentElement !== rail) rail.appendChild(savebar);
      } else if (savebar.parentElement !== builder) {
        builder.appendChild(savebar);
      }
    });
  }

  function setBuilderOpen(open, opts) {
    const options = opts || {};
    const keepAiPanel = open && !!options.keepAiPanel;
    if (!open) stopEditorPreview();
    if (open) {
      if (isPanelOpen('#import-panel')) setImportOpen(false);
      const ai = $('#ai-panel');
      if (isPanelOpen('#ai-panel')) {
        if (keepAiPanel) ai.classList.add('ai-panel--result-docked');
        else setAiOpen(false);
      }
    }
    const builder = $('#builder');
    if (builder) builder.style.display = open ? 'flex' : 'none';
    const btn = $('#toggle-builder');
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('is-open', open);
      const cta = btn.querySelector('.creation-option__cta');
      if (cta) cta.textContent = open ? '✖️ Fermer le constructeur' : 'Ouvrir le constructeur →';
    }
    if (!open) {
      closeChatDrawer({ restoreFocus: false });
      const ai = $('#ai-panel');
      if (isPanelOpen('#ai-panel')) setAiOpen(false);
      if (isPanelOpen('#import-panel')) setImportOpen(false);
    }
    updateHomePanelState();
    placeEditorSavebar();
    if (open) {
      setEditorTab(state.editorTab || 'edit', { focus: false });
      ensureAiChatLoadedForBuilder();
    }
  }

  function setImportOpen(open) {
    if (open) {
      const ai = $('#ai-panel');
      if (isPanelOpen('#ai-panel')) setAiOpen(false);
      const panel = $('#import-panel');
      if (panel) panel.classList.remove('panel-overlay--docked');
    }
    const panel = $('#import-panel');
    if (panel) panel.style.display = open ? 'block' : 'none';
    if (open) {
      const skippedEl = $('#import-skipped');
      if (skippedEl) { skippedEl.hidden = true; skippedEl.innerHTML = ''; }
      const errEl = $('#import-error');
      if (errEl) errEl.textContent = '';
    }
    const btn = $('#toggle-import');
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('is-open', open);
      const cta = btn.querySelector('.creation-option__cta');
      if (cta) cta.textContent = open ? "✖️ Fermer l'import" : (btn.disabled ? 'Indisponible' : 'Importer →');
    }
    updateHomePanelState();
  }

  function resetBuilder() {
    state.editingQuizId = null;
    $('#quiz-title').value = '';
    $('#builder-rounds').innerHTML = '';
    roundCount = 0;
    $('#builder-heading').textContent = 'Nouveau quiz';
    setDraftNote('');
    stopEditorPreview();
    setAiChatScope(`draft:${getOrCreateDraftId()}`, { load: false });
    addRoundBlock();
    $('#save-quiz').textContent = '💾 Enregistrer le quiz';
    refreshBuilderSummary();
    if (isPanelOpen('#builder')) loadAiChatSession();
  }

  async function editQuiz(id) {
    try {
      const res = await fetch(`/api/quizzes/${id}`);
      if (!res.ok) { toast('Impossible de charger le quiz.', 'error'); return; }
      const quiz = await res.json();
      state.editingQuizId = id;
      $('#builder-heading').textContent = `Modifier « ${quiz.title} »`;
      $('#quiz-title').value = quiz.title;
      setDraftNote('');
      $('#builder-rounds').innerHTML = '';
      roundCount = 0;
      setAiChatScope(`quiz:${id}`, { load: false });
      quiz.rounds.forEach((r) => addRoundBlock(BT_quizForm.fromApiRound(r), { select: false }));
      selectRoundByIndex(0, { switchTab: false, scroll: false });
      $('#save-quiz').textContent = '💾 Mettre à jour';
      refreshBuilderSummary();
      setBuilderOpen(true);
    } catch (_) { toast('Erreur réseau.', 'error'); }
  }

  // --- Génération de quiz par IA -----------------------------------------
  function setDraftNote(text) {
    const note = $('#builder-draft-note');
    if (!note) return;
    note.textContent = text || '';
    note.hidden = !text;
  }

  function applyAiAvailability() {
    const available = !!state.aiGeneration;
    const panel = $('#ai-panel');
    if (panel) panel.classList.toggle('ai-panel--unavailable', !available);
    const unavailable = $('#ai-unavailable');
    if (unavailable) unavailable.hidden = available;
    const fields = $('#ai-fields');
    if (fields) fields.hidden = !available;
    ['#ai-theme', '#ai-mode', '#ai-count', '#ai-media-mode', '#ai-skip-verify', '#ai-duration', '#run-ai-generate'].forEach((sel) => {
      const el = $(sel);
      if (el) el.disabled = !available;
    });
    const btn = $('#toggle-ai');
    if (btn) {
      const isOpen = panel && panel.style.display !== 'none' && panel.style.display !== '';
      btn.classList.toggle('creation-option--unavailable', !available);
      btn.classList.toggle('is-open', !!isOpen);
      btn.title = available
        ? ''
        : "Génération indisponible : la clé OPENAI_API_KEY n'est pas configurée sur le serveur.";
    }
    const badge = $('#ai-option-badge');
    if (badge) {
      badge.hidden = available;
      badge.textContent = available ? '' : 'Indisponible';
    }
    const navAi = $('#nav-ai');
    if (navAi) {
      navAi.title = available
        ? ''
        : "Génération indisponible : la clé OPENAI_API_KEY n'est pas configurée sur le serveur.";
    }
    const navBadge = $('#nav-ai-badge');
    if (navBadge) {
      navBadge.hidden = available;
      navBadge.textContent = available ? '' : 'Indisponible';
    }
    const railGenerate = $('#rail-generate');
    if (railGenerate) {
      railGenerate.disabled = !available;
      railGenerate.classList.toggle('rail-action--unavailable', !available);
      if (available) railGenerate.removeAttribute('aria-disabled');
      else railGenerate.setAttribute('aria-disabled', 'true');
      railGenerate.title = available
        ? ''
        : "Génération indisponible : la clé OPENAI_API_KEY n'est pas configurée sur le serveur.";
    }
    const cta = $('#toggle-ai-cta');
    if (cta) {
      const isOpen = panel && panel.style.display !== 'none' && panel.style.display !== '';
      cta.textContent = isOpen
        ? '✖️ Fermer la génération'
        : (available ? 'Générer un quiz →' : 'Voir le détail →');
    }
    if (!available) {
      const err = $('#ai-error');
      if (err) err.textContent = '';
      const status = $('#ai-status');
      if (status) status.textContent = '';
      const result = $('#ai-result');
      if (result) { result.hidden = true; result.textContent = ''; }
    }
    // Assistant conversationnel du constructeur : même disponibilité que la
    // génération (OPENAI_API_KEY). Sans clé, panneau signalé mais aucun fetch.
    const chat = $('#ai-chat');
    if (chat) chat.classList.toggle('ai-chat--unavailable', !available);
    const chatBadge = $('#ai-chat-badge');
    if (chatBadge) {
      chatBadge.hidden = available;
      chatBadge.textContent = available ? '' : 'Indisponible';
    }
    const chatUnavailable = $('#ai-chat-unavailable');
    if (chatUnavailable) chatUnavailable.hidden = available;
    if (!available) {
      const chatErr = $('#ai-chat-error');
      if (chatErr) chatErr.textContent = '';
      const chatStatus = $('#ai-chat-status');
      if (chatStatus) chatStatus.textContent = '';
    }
    updateAiChatChrome();
  }

  function setAiOpen(open, opts) {
    const options = opts || {};
    if (open) {
      if (!options.keepBuilder) {
        const builder = $('#builder');
        if (builder && builder.style.display !== 'none' && builder.style.display !== '') setBuilderOpen(false);
      }
      const imp = $('#import-panel');
      if (imp && imp.style.display !== 'none' && imp.style.display !== '') setImportOpen(false);
    }
    const panel = $('#ai-panel');
    if (panel) {
      panel.style.display = open ? 'block' : 'none';
      panel.classList.remove('ai-panel--result-docked');
    }
    const btn = $('#toggle-ai');
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('is-open', open);
    }
    const cta = $('#toggle-ai-cta');
    if (cta) {
      cta.textContent = open
        ? '✖️ Fermer la génération'
        : (state.aiGeneration ? 'Générer un quiz →' : 'Voir le détail →');
    }
    updateHomePanelState();
  }

  function syncAiModeFields() {
    const mediaMode = $('#ai-media-mode')?.value === 'image' ? 'image' : 'audio';
    const song = $('#ai-mode')?.value === 'song';
    const skipVerify = $('#ai-skip-verify');
    const skipRow = $('#ai-skip-verify-row');
    const isImage = mediaMode === 'image';
    if (skipRow) skipRow.hidden = isImage;
    if (skipVerify) {
      skipVerify.disabled = isImage || !state.aiGeneration;
      if (isImage) skipVerify.checked = false;
    }
    const skipping = !isImage && !!skipVerify?.checked;
    const label = $('#ai-theme-label');
    if (label) {
      label.textContent = isImage
        ? 'Thème du quiz visuel'
        : (song ? 'Chanson de référence' : 'Thème du quiz');
    }
    const input = $('#ai-theme');
    if (input) {
      input.placeholder = isImage
        ? 'Ex. Monuments de Paris'
        : (song ? 'Ex. Bohemian Rhapsody — Queen' : 'Ex. Tubes pop des années 80');
    }
    const themeHint = $('#ai-theme-hint');
    if (themeHint) {
      themeHint.textContent = isImage
        ? "Les manches sont conservées même si une image reste introuvable : un badge « Image manquante » te permet de la compléter dans l'éditeur. Rien n'est enregistré sans ta relecture."
        : skipping
          ? (song
              ? "Format conseillé : « Titre — Artiste » (ex. Take On Me — a-ha). Sans vérification des extraits, la chanson de référence est simplement lue depuis ta saisie pour guider l'IA et l'écarter des manches ; chaque manche conservée porte un badge « Extrait à compléter ». Rien n'est enregistré sans ta relecture."
              : "Vérification des extraits désactivée : les manches proposées par l'IA sont conservées telles quelles avec un badge « Extrait à compléter » (à compléter dans l'éditeur ou à enregistrer sans audio). Rien n'est enregistré sans ta relecture.")
          : (song
              ? "Format conseillé : « Titre — Artiste » (ex. Take On Me — a-ha). Le serveur identifie la chanson dans le catalogue (iTunes/Deezer) pour guider l'IA vers des morceaux proches, puis l'écarte des manches : aucune manche n'est créée sans extrait audio vérifié, rien n'est enregistré sans ta relecture."
              : "Aucune manche n'est créée sans extrait audio vérifié : les morceaux introuvables sont signalés à la place. Rien n'est enregistré sans ta relecture.");
    }
    const durationLabel = $('#ai-duration-label');
    if (durationLabel) {
      durationLabel.textContent = isImage ? 'Durée des manches (s)' : 'Durée des extraits (s)';
    }
  }

  function skipReasonLabel(reason) {
    if (reason === 'invalid_llm_round') return 'proposition IA invalide';
    if (reason === 'duplicate') return 'doublon';
    if (reason === 'duplicate_across_quiz') return 'doublon entre manches du quiz';
    if (reason === 'duplicate_option_limit') return 'limite de 2 occurrences par proposition dépassée';
    if (reason === 'youtube_failed') return 'recherche YouTube en échec';
    if (reason === 'youtube_unavailable') return 'vidéo YouTube indisponible ou non vérifiée';
    if (reason === 'no_audio_source') return 'aucun extrait vérifié';
    if (reason === 'reference_excluded') return 'chanson de référence exclue';
    if (reason === 'image_unavailable') return 'image indisponible';
    return 'écarté';
  }

  function formatAiSummary(body) {
    const preview = Number(body?.sources?.preview) || 0;
    const youtube = Number(body?.sources?.youtube) || 0;
    const image = Number(body?.sources?.image) || 0;
    const count = Number(body?.count) || (Array.isArray(body?.rounds) ? body.rounds.length : 0);
    const parts = [`${count} manche${count > 1 ? 's' : ''} générée${count > 1 ? 's' : ''}`];
    const sources = [];
    if (preview > 0) {
      sources.push(`${preview} extrait${preview > 1 ? 's' : ''} officiel${preview > 1 ? 's' : ''}`);
    }
    if (youtube > 0) sources.push(`${youtube} via YouTube`);
    if (image > 0) sources.push(`${image} image${image > 1 ? 's' : ''} vérifiée${image > 1 ? 's' : ''}`);
    if (sources.length) parts.push(sources.join(', '));
    if (body?.requestedCount && count < body.requestedCount) {
      parts.push(`${body.requestedCount} demandée${body.requestedCount > 1 ? 's' : ''}`);
    }
    const rounds = Array.isArray(body?.rounds) ? body.rounds : [];
    const missingImages = Array.isArray(body?.missingImages) ? body.missingImages : [];
    const missingRounds = Array.isArray(body?.rounds)
      ? body.rounds
          .map((r, i) => (r && r.imageMissing ? i + 1 : null))
          .filter((n) => n !== null)
      : [];
    const missingNumbers = missingImages.length
      ? Array.from(new Set(missingImages
          .filter((m) => typeof m?.roundIndex === 'number')
          .map((m) => m.roundIndex + 1))).sort((a, b) => a - b)
      : missingRounds;
    const missingCount = Math.max(missingImages.length, missingRounds.length);
    if (missingCount > 0) {
      const where = missingNumbers.length
        ? ` (manche${missingNumbers.length > 1 ? 's' : ''} ${missingNumbers.join(', ')})`
        : '';
      parts.push(`${missingCount} image${missingCount > 1 ? 's' : ''} manquante${missingCount > 1 ? 's' : ''}${where}`);
    }
    const missingAudio = Array.isArray(body?.missingAudio) ? body.missingAudio : [];
    const missingAudioRounds = rounds
      .map((r, i) => (r && r.audioMissing ? i + 1 : null))
      .filter((n) => n !== null);
    const missingAudioNumbers = missingAudio.length
      ? Array.from(new Set(missingAudio
          .filter((m) => typeof m?.roundIndex === 'number')
          .map((m) => m.roundIndex + 1))).sort((a, b) => a - b)
      : missingAudioRounds;
    const missingAudioCount = Math.max(missingAudio.length, missingAudioRounds.length);
    if (missingAudioCount > 0) {
      const where = missingAudioNumbers.length
        ? ` (manche${missingAudioNumbers.length > 1 ? 's' : ''} ${missingAudioNumbers.join(', ')})`
        : '';
      parts.push(`${missingAudioCount} extrait${missingAudioCount > 1 ? 's' : ''} à compléter${where}`);
    }
    const skipped = Array.isArray(body?.skipped) ? body.skipped : [];
    if (skipped.length) {
      const allImage = skipped.every((s) => s?.reason === 'image_unavailable');
      const details = skipped.slice(0, 3).map((s) => {
        const name = [s?.title, s?.artist].filter(Boolean).join(' — ') || (allImage ? 'image' : 'morceau');
        return `${name} (${skipReasonLabel(s?.reason)})`;
      }).join(' · ');
      const skippedLabel = allImage
        ? `${skipped.length} image${skipped.length > 1 ? 's' : ''} écartée${skipped.length > 1 ? 's' : ''}`
        : `${skipped.length} écarté${skipped.length > 1 ? 's' : ''}`;
      parts.push(`${skippedLabel} : ${details}${skipped.length > 3 ? '…' : ''}`);
    }
    return parts.join(' — ');
  }

  async function doGenerateAi() {
    const errEl = $('#ai-error');
    const statusEl = $('#ai-status');
    const resultEl = $('#ai-result');
    if (errEl) errEl.textContent = '';
    if (resultEl) { resultEl.hidden = true; resultEl.textContent = ''; }
    if (!state.aiGeneration) {
      if (errEl) errEl.textContent = "La génération de quiz par IA n'est pas configurée sur ce serveur.";
      return;
    }
    const theme = ($('#ai-theme')?.value || '').trim();
    const mode = $('#ai-mode')?.value === 'song' ? 'song' : 'theme';
    const mediaMode = $('#ai-media-mode')?.value === 'image' ? 'image' : 'audio';
    const skipVerification = mediaMode === 'audio' && !!$('#ai-skip-verify')?.checked;
    const count = Number($('#ai-count')?.value) || 10;
    const rawDuration = Number($('#ai-duration')?.value);
    const durationSeconds = Number.isFinite(rawDuration) ? Math.round(rawDuration) : NaN;
    if (theme.length < 2) {
      if (errEl) errEl.textContent = mediaMode === 'image'
        ? 'Saisis un thème pour le quiz visuel (2 caractères minimum).'
        : 'Saisis un thème ou une chanson de référence (2 caractères minimum).';
      return;
    }
    if (theme.length > 300) {
      if (errEl) errEl.textContent = 'Le thème doit faire au plus 300 caractères.';
      return;
    }
    if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 30) {
      if (errEl) errEl.textContent = mediaMode === 'image'
        ? 'La durée des manches doit être comprise entre 5 et 30 secondes.'
        : 'La durée des extraits doit être comprise entre 5 et 30 secondes.';
      return;
    }
    const btn = $('#run-ai-generate');
    const prevLabel = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Génération…'; }
    if (statusEl) {
      statusEl.textContent = mediaMode === 'image'
        ? "Génération en cours… l'IA propose les manches, puis chaque image est vérifiée."
        : skipVerification
          ? "Génération en cours… l'IA propose les morceaux, sans vérifier les extraits."
          : "Génération en cours… l'IA propose les morceaux, puis chaque extrait est vérifié.";
    }
    try {
      const res = await fetch('/api/quizzes/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          theme,
          mode,
          mediaMode,
          count,
          durationSeconds,
          ...(skipVerification ? { skipVerification: true } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (errEl) errEl.textContent = body.message || 'La génération par IA a échoué.';
        return;
      }
      const rounds = Array.isArray(body.rounds) ? body.rounds : [];
      const summary = formatAiSummary(body);
      fillBuilderFromDraft(body.title, rounds, {
        heading: 'Nouveau quiz généré par IA — à relire',
        note: `🤖 ${summary}`,
        theme,
        keepAiPanel: true,
      });
      if (resultEl) {
        resultEl.textContent = `✅ ${summary}`;
        resultEl.hidden = false;
      }
      if (mobileNavQuery.matches) {
        // Mobile : le panneau docké défile jusqu'au récapitulatif et au bouton
        // de fermeture (en-tête collant) au lieu de rester sur les réglages.
        requestAnimationFrame(() => {
          const panel = $('#ai-panel');
          if (panel) panel.scrollTop = panel.scrollHeight;
        });
      }
      toast(
        `✅ Quiz généré (${rounds.length} manche${rounds.length > 1 ? 's' : ''}) — relis et enregistre.`,
        'success',
      );
    } catch (_) {
      if (errEl) errEl.textContent = 'Erreur réseau pendant la génération.';
    } finally {
      if (statusEl) statusEl.textContent = '';
      if (btn) {
        btn.disabled = !state.aiGeneration;
        btn.textContent = prevLabel;
      }
    }
  }

  // --- Assistant IA conversationnel du constructeur ----------------------
  // L'assistant renvoie un message + un brouillon complet déjà résolu côté
  // serveur. On ne mute le constructeur qu'après validation de la réponse et
  // uniquement si le serveur signale un changement : une erreur ou un no-op ne
  // corrompt jamais la playlist ni l'état d'édition en cours.
  // --- Persistance de la conversation IA (session serveur par portée) ----
  const AI_CHAT_DRAFT_ID_KEY = 'bt_ai_chat_draft_id';
  let aiChatMemoryDraftId = '';

  function isValidDraftId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
  }

  function newDraftId() {
    let id = '';
    try {
      const bytes = new Uint8Array(12);
      window.crypto.getRandomValues(bytes);
      id = Array.from(bytes, (b) => (b % 36).toString(36)).join('');
    } catch (_) {
      id = Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    }
    id = id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
    return id || `d${Date.now().toString(36)}`;
  }

  function getOrCreateDraftId() {
    try {
      const existing = sessionStorage.getItem(AI_CHAT_DRAFT_ID_KEY);
      if (isValidDraftId(existing)) return existing;
      const id = newDraftId();
      sessionStorage.setItem(AI_CHAT_DRAFT_ID_KEY, id);
      aiChatMemoryDraftId = id;
      return id;
    } catch (_) {
      if (!isValidDraftId(aiChatMemoryDraftId)) aiChatMemoryDraftId = newDraftId();
      return aiChatMemoryDraftId;
    }
  }

  function rotateDraftId() {
    const id = newDraftId();
    try { sessionStorage.setItem(AI_CHAT_DRAFT_ID_KEY, id); } catch (_) { /* stockage indisponible */ }
    aiChatMemoryDraftId = id;
    return id;
  }

  function updateAiChatCounter() {
    const input = $('#ai-chat-input');
    const counter = $('#ai-chat-counter');
    if (input && counter) counter.textContent = `${input.value.length} / 1000`;
  }

  function syncAiChatClear() {
    const clear = $('#ai-chat-clear');
    if (!clear) return;
    const count = state.aiChatHistory.length;
    clear.hidden = count === 0 || state.aiChatLoading;
    clear.disabled = !state.aiGeneration || state.aiChatSending || state.aiChatLoading;
    clear.setAttribute('aria-label', count
      ? `Effacer la conversation (${count} message${count > 1 ? 's' : ''})`
      : 'Effacer la conversation');
  }

  function syncAiChatControls() {
    const available = !!state.aiGeneration;
    const sending = !!state.aiChatSending;
    const loading = !!state.aiChatLoading;
    const input = $('#ai-chat-input');
    const send = $('#ai-chat-send');
    if (input) input.disabled = !available || sending || loading;
    if (send) {
      send.disabled = !available || sending || loading;
      send.textContent = sending ? '⏳ Envoi…' : 'Envoyer';
      send.setAttribute('aria-busy', sending ? 'true' : 'false');
    }
    const form = $('#ai-chat-form');
    if (form) form.setAttribute('aria-busy', sending ? 'true' : 'false');
    const log = $('#ai-chat-log');
    if (log) log.setAttribute('aria-busy', (sending || loading) ? 'true' : 'false');
    syncAiChatClear();
  }

  function setAiChatBusy(busy) {
    state.aiChatSending = !!busy;
    syncAiChatControls();
  }

  function syncAiChatEmpty() {
    const log = $('#ai-chat-log');
    const empty = $('#ai-chat-empty');
    if (!log || !empty) return;
    empty.hidden = !!$('.ai-chat__msg', log);
  }

  function updateAiChatChrome() {
    const count = state.aiChatHistory.length;
    const available = !!state.aiGeneration;
    const loading = !!state.aiChatLoading;
    const badge = $('#ai-chat-badge');
    if (badge) {
      if (!available) {
        badge.hidden = false;
        badge.textContent = 'Indisponible';
        badge.className = 'pill ai-chat__badge pill--warn';
      } else if (state.aiChatRestored && count > 0) {
        badge.hidden = false;
        badge.textContent = 'Conversation reprise';
        badge.className = 'pill ai-chat__badge pill--restored';
      } else {
        badge.hidden = true;
        badge.textContent = '';
      }
    }
    const loadingNote = $('#chat-loading-note');
    if (loadingNote) loadingNote.hidden = !loading;
    const restoredNote = $('#chat-restored-note');
    if (restoredNote) {
      const show = available && state.aiChatRestored && count > 0 && !loading;
      restoredNote.hidden = !show;
      if (show) {
        restoredNote.innerHTML =
          `<strong>Conversation reprise</strong> · ${count} message${count > 1 ? 's' : ''} restauré${count > 1 ? 's' : ''} depuis ton compte.`;
      }
    }
    const offlineNote = $('#chat-offline-note');
    if (offlineNote) offlineNote.hidden = !state.aiChatOffline;
    const expiredNote = $('#chat-expired-note');
    if (expiredNote) expiredNote.hidden = !state.aiChatExpired;
    const conflictNote = $('#chat-conflict-note');
    if (conflictNote) conflictNote.hidden = !state.aiChatConflict;
    const sub = $('#chat-sub');
    if (sub) {
      sub.textContent = count > 0
        ? `Contexte LLM : ${Math.min(count, 20)} / 20 derniers messages`
        : 'Édition conversationnelle du brouillon';
    }
    syncAiChatControls();
  }

  function sanitizeRestoredMessages(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const m of raw) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      if (typeof m.content !== 'string' || !m.content.trim()) continue;
      const at = typeof m.at === 'string' && m.at ? m.at : '';
      out.push({ role: m.role, content: m.content, at });
    }
    return out.slice(-100);
  }

  function renderAiChatThread() {
    const log = $('#ai-chat-log');
    if (!log) return;
    $$('.ai-chat__msg', log).forEach((el) => el.remove());
    state.aiChatHistory.forEach((m) => appendAiChatBubble(m.role, m.content, m.at));
    syncAiChatEmpty();
  }

  function applyChatSessionPayload(body, opts) {
    const options = opts || {};
    const messages = sanitizeRestoredMessages(body && body.messages);
    state.aiChatHistory = messages;
    state.aiChatVersion = Number(body && body.version) || 0;
    state.aiChatPendingTurn = body && typeof body.pendingTurn === 'string' && body.pendingTurn
      ? body.pendingTurn
      : null;
    state.aiChatRestored = options.restored ? messages.length > 0 : false;
    state.aiChatExpired = !!(body && body.expired);
    renderAiChatThread();
    const input = $('#ai-chat-input');
    if (input && state.aiChatPendingTurn && !input.value.trim()) {
      input.value = state.aiChatPendingTurn;
      updateAiChatCounter();
    }
  }

  function resetAiChatLocal() {
    state.aiChatHistory = [];
    state.aiChatSending = false;
    state.aiChatVersion = 0;
    state.aiChatLoading = false;
    state.aiChatRestored = false;
    state.aiChatOffline = false;
    state.aiChatExpired = false;
    state.aiChatConflict = false;
    state.aiChatPendingTurn = null;
    state.aiChatConfirmOpen = false;
    state.aiChatLoadedScope = '';
    const log = $('#ai-chat-log');
    if (log) $$('.ai-chat__msg', log).forEach((el) => el.remove());
    syncAiChatEmpty();
    ['#chat-loading-note', '#chat-restored-note', '#chat-offline-note', '#chat-expired-note',
      '#chat-conflict-note', '#chat-confirm'].forEach((sel) => {
      const el = $(sel);
      if (el) el.hidden = true;
    });
    const err = $('#ai-chat-error');
    if (err) err.textContent = '';
    const status = $('#ai-chat-status');
    if (status) status.textContent = '';
    const input = $('#ai-chat-input');
    if (input) input.value = '';
    updateAiChatCounter();
    updateAiChatChrome();
  }

  function resetAiChat() {
    state.aiChatTheme = '';
    resetAiChatLocal();
  }

  function setAiChatScope(scope, opts) {
    const options = opts || {};
    state.aiChatScope = scope || `draft:${getOrCreateDraftId()}`;
    state.aiChatLoadToken += 1;
    state.aiChatTheme = '';
    resetAiChatLocal();
    updateAiChatChrome();
    if (options.load !== false) loadAiChatSession();
  }

  function purgeAiChatMemory() {
    state.aiChatScope = '';
    state.aiChatLoadToken += 1;
    state.aiChatTheme = '';
    resetAiChatLocal();
    try { sessionStorage.removeItem(AI_CHAT_DRAFT_ID_KEY); } catch (_) { /* stockage indisponible */ }
    aiChatMemoryDraftId = '';
  }

  async function loadAiChatSession() {
    if (!state.authed) return;
    if (!state.aiGeneration) {
      state.aiChatLoading = false;
      return;
    }
    if (!state.aiChatScope) state.aiChatScope = `draft:${getOrCreateDraftId()}`;
    const scope = state.aiChatScope;
    if (state.aiChatLoading) return;
    const token = ++state.aiChatLoadToken;
    state.aiChatLoading = true;
    state.aiChatExpired = false;
    state.aiChatConflict = false;
    state.aiChatOffline = false;
    const err = $('#ai-chat-error');
    if (err) err.textContent = '';
    updateAiChatChrome();
    try {
      const res = await fetch(`/api/ai-chat/session?scope=${encodeURIComponent(scope)}`, {
        credentials: 'same-origin',
      });
      if (token !== state.aiChatLoadToken || state.aiChatScope !== scope) return;
      if (!res.ok) {
        state.aiChatLoading = false;
        state.aiChatOffline = true;
        updateAiChatChrome();
        return;
      }
      const body = await res.json().catch(() => null);
      if (token !== state.aiChatLoadToken || state.aiChatScope !== scope) return;
      if (!body || typeof body !== 'object') {
        state.aiChatLoading = false;
        state.aiChatOffline = true;
        updateAiChatChrome();
        return;
      }
      state.aiChatLoading = false;
      state.aiChatOffline = false;
      if (body.expired === true) {
        state.aiChatHistory = [];
        state.aiChatVersion = 0;
        state.aiChatPendingTurn = null;
        state.aiChatRestored = false;
        state.aiChatExpired = true;
        renderAiChatThread();
        syncAiChatEmpty();
        state.aiChatLoadedScope = scope;
        updateAiChatChrome();
        return;
      }
      applyChatSessionPayload(body, { restored: true });
      state.aiChatExpired = false;
      state.aiChatLoadedScope = scope;
      updateAiChatChrome();
    } catch (_) {
      if (token !== state.aiChatLoadToken || state.aiChatScope !== scope) return;
      state.aiChatLoading = false;
      state.aiChatOffline = true;
      updateAiChatChrome();
    }
  }

  function ensureAiChatLoadedForBuilder() {
    if (!state.aiGeneration) return;
    if (!state.aiChatScope) state.aiChatScope = `draft:${getOrCreateDraftId()}`;
    if (state.aiChatLoading || state.aiChatLoadedScope === state.aiChatScope) return;
    loadAiChatSession();
  }

  function chatMessagesForStorage() {
    return state.aiChatHistory.slice(-100).map((m) => ({
      role: m.role,
      content: String(m.content).slice(0, m.role === 'user' ? 1000 : 1200),
      at: m.at || new Date().toISOString(),
    }));
  }

  function applyConflictSession(latest, failedMessage) {
    state.aiChatConflict = true;
    if (latest && typeof latest === 'object') {
      const messages = sanitizeRestoredMessages(latest.messages);
      state.aiChatHistory = messages;
      state.aiChatVersion = Number(latest.version) || 0;
      state.aiChatPendingTurn = typeof latest.pendingTurn === 'string' && latest.pendingTurn
        ? latest.pendingTurn
        : null;
      state.aiChatRestored = messages.length > 0;
      renderAiChatThread();
      syncAiChatEmpty();
    }
    const input = $('#ai-chat-input');
    if (input && failedMessage) {
      input.value = failedMessage;
      updateAiChatCounter();
    }
    updateAiChatChrome();
  }

  async function persistAiChatSession(opts) {
    if (!state.authed || !state.aiChatScope) return false;
    const options = opts || {};
    const scope = state.aiChatScope;
    const expectedVersion = options.expectedVersion != null ? options.expectedVersion : state.aiChatVersion;
    let pendingTurn;
    if (Object.prototype.hasOwnProperty.call(options, 'pendingTurn')) {
      pendingTurn = typeof options.pendingTurn === 'string' && options.pendingTurn.trim()
        ? options.pendingTurn.trim()
        : null;
    } else {
      pendingTurn = state.aiChatPendingTurn || null;
    }
    try {
      const res = await fetch('/api/ai-chat/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          scope,
          messages: chatMessagesForStorage(),
          pendingTurn,
          expectedVersion,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (state.aiChatScope !== scope) return false;
      if (res.ok && body && typeof body.version === 'number') {
        state.aiChatVersion = body.version;
        state.aiChatOffline = false;
        state.aiChatExpired = false;
        state.aiChatConflict = false;
        state.aiChatPendingTurn = pendingTurn;
        updateAiChatChrome();
        return true;
      }
      if (res.status === 409 && body && body.error === 'version_conflict') {
        if (options.silentConflict) return false;
        applyConflictSession(body.session, options.failedMessage);
        return false;
      }
      if (options.silentFail) return false;
      state.aiChatOffline = true;
      updateAiChatChrome();
      return false;
    } catch (_) {
      if (state.aiChatScope === scope && !options.silentFail) {
        state.aiChatOffline = true;
        updateAiChatChrome();
      }
      return false;
    }
  }

  function openChatClearConfirm() {
    if (!state.aiChatHistory.length) return;
    state.aiChatConfirmOpen = true;
    const confirm = $('#chat-confirm');
    const count = $('#chat-confirm-count');
    if (count) count.textContent = String(state.aiChatHistory.length);
    if (confirm) confirm.hidden = false;
    const cancel = $('#chat-confirm-cancel');
    if (cancel) cancel.focus();
  }

  function closeChatClearConfirm(options) {
    if (!state.aiChatConfirmOpen) return;
    state.aiChatConfirmOpen = false;
    const confirm = $('#chat-confirm');
    if (confirm) confirm.hidden = true;
    if (!(options && options.restoreFocus === false)) {
      const clear = $('#ai-chat-clear');
      if (clear && !clear.hidden) clear.focus();
    }
  }

  async function clearAiChatConversation() {
    state.aiChatConfirmOpen = false;
    const confirm = $('#chat-confirm');
    if (confirm) confirm.hidden = true;
    const scope = state.aiChatScope;
    let failed = false;
    if (scope && state.authed) {
      try {
        const res = await fetch(`/api/ai-chat/session?scope=${encodeURIComponent(scope)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        });
        if (!res.ok) failed = true;
      } catch (_) {
        failed = true;
      }
    }
    if (state.aiChatScope !== scope) return;
    state.aiChatHistory = [];
    state.aiChatPendingTurn = null;
    state.aiChatRestored = false;
    state.aiChatExpired = false;
    state.aiChatConflict = false;
    if (!failed) {
      state.aiChatVersion = 0;
      state.aiChatOffline = false;
    } else {
      state.aiChatOffline = true;
    }
    const log = $('#ai-chat-log');
    if (log) $$('.ai-chat__msg', log).forEach((el) => el.remove());
    syncAiChatEmpty();
    const err = $('#ai-chat-error');
    if (err) err.textContent = '';
    const status = $('#ai-chat-status');
    if (status) status.textContent = failed
      ? "Conversation effacée localement, mais le serveur n'a pas pu la supprimer."
      : 'Conversation effacée. Le brouillon et les manches sont conservés.';
    const input = $('#ai-chat-input');
    if (input) input.value = '';
    updateAiChatCounter();
    updateAiChatChrome();
    if (input && !input.disabled) input.focus();
  }

  function appendAiChatBubble(role, text, at) {
    const log = $('#ai-chat-log');
    if (!log) return null;
    const msg = document.createElement('div');
    msg.className = `ai-chat__msg ai-chat__msg--${role}`;
    const bubble = document.createElement('div');
    bubble.className = `ai-chat__bubble ai-chat__bubble--${role}`;
    const head = document.createElement('div');
    head.className = 'ai-chat__bubble-head';
    const who = document.createElement('span');
    who.className = 'ai-chat__who';
    who.textContent = role === 'user' ? 'Vous' : 'Assistant IA';
    const parsed = at ? new Date(at) : new Date();
    const when = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    const time = document.createElement('time');
    time.className = 'ai-chat__time';
    time.dateTime = when.toISOString();
    time.textContent = when.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    head.appendChild(who);
    head.appendChild(time);
    const body = document.createElement('p');
    body.className = 'ai-chat__text';
    body.textContent = text;
    bubble.appendChild(head);
    bubble.appendChild(body);
    msg.appendChild(bubble);
    log.appendChild(msg);
    syncAiChatEmpty();
    log.scrollTop = log.scrollHeight;
    return msg;
  }

  function collectChatDraftRound(block) {
    const round = collectRound(block);
    if (block.dataset.previewTitle) round.previewTitle = block.dataset.previewTitle;
    if (block.dataset.previewArtist) round.previewArtist = block.dataset.previewArtist;
    if (block.dataset.imageMissing === '1' && !round.image) round.imageMissing = true;
    return round;
  }

  function collectChatDraft() {
    const draft = {
      title: ($('#quiz-title')?.value || '').trim(),
      rounds: $$('.builder-round').map(collectChatDraftRound),
    };
    if (state.aiChatTheme) draft.theme = state.aiChatTheme;
    return draft;
  }

  function isValidChatResult(body) {
    return !!body && typeof body === 'object' &&
      typeof body.title === 'string' &&
      typeof body.reply === 'string' &&
      Array.isArray(body.rounds) &&
      body.rounds.every((r) => r && typeof r === 'object');
  }

  // Les réponses no-op ne doivent jamais laisser croire que le brouillon a été
  // modifié, même si le texte brut du LLM l'affirme.
  function replyClaimsModification(text) {
    const value = String(text || '');
    const active =
      /\b(?:j['’]ai|nous\s+avons|on\s+a|il\s+a|elle\s+a)\b[^.?!]*(?:harmonis|modifi|remplac|chang|ajout|retir|supprim|mis\s+à\s+jour|mise\s+à\s+jour|reformul|corrig|adapt|align|appliqu|renomm|déplac|réordonn|converti|transform|complét|précis|actualis)/i;
    const passive =
      /\b(?:propositions?|manches?|options?|questions?|titre|quiz|brouillon)\b[^.?!]*(?:ont\s+été|a\s+été|sont\s+(?:maintenant|désormais)|est\s+(?:maintenant|désormais))[^.?!]*(?:modifi|harmonis|remplac|chang|mis\s+à\s+jour|reformul|corrig|adapt|align|appliqu|renomm|déplac|réordonn|converti|transform|complét|précis|actualis)/i;
    return active.test(value) || passive.test(value);
  }

  function ensureHonestNoChangeReply(reply) {
    const text = typeof reply === 'string' ? reply.trim() : '';
    const note = "Aucune modification effective n'a été appliquée au brouillon.";
    if (!text) return note;
    // Un texte qui affirme avoir modifié quelque chose alors que changed:false
    // est remplacé par la note honnête (jamais de faux succès contradictoire).
    if (replyClaimsModification(text)) return note;
    if (text.includes(note)) return text;
    return `${text} ${note}`;
  }

  // Applique le brouillon renvoyé par l'assistant sans toucher à l'état
  // d'édition (state.editingQuizId), au titre du constructeur, à la note de
  // brouillon ni au libellé du bouton d'enregistrement (sauvegarde manuelle).
  function applyChatDraftToBuilder(body) {
    if (body.changed !== true) return;
    const titleInput = $('#quiz-title');
    if (titleInput) titleInput.value = body.title;
    if (typeof body.theme === 'string' && body.theme) state.aiChatTheme = body.theme;
    stopEditorPreview();
    $('#builder-rounds').innerHTML = '';
    roundCount = 0;
    (body.rounds || []).forEach((r) => addRoundBlock({
      youtube: r.youtube ?? r.youtubeId ?? '',
      imageUrl: r.imageUrl ?? r.image ?? '',
      imageMissing: r.imageMissing === true,
      audioMissing: r.audioMissing === true,
      audioSource: r.audioSource ?? '',
      previewProvider: r.previewProvider ?? '',
      previewProviderId: r.previewProviderId ?? '',
      previewUrl: r.previewUrl ?? '',
      artworkUrl: r.artworkUrl ?? '',
      previewTitle: r.previewTitle ?? '',
      previewArtist: r.previewArtist ?? '',
      startSeconds: r.startSeconds,
      durationSeconds: r.durationSeconds,
      question: r.question,
      options: r.options,
      correctIndex: r.correctIndex,
      answerLabel: r.answerLabel,
    }, { select: false }));
    selectRoundByIndex(0, { switchTab: false, scroll: false });
    refreshBuilderSummary();
  }

  async function doAiChat(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const errEl = $('#ai-chat-error');
    const statusEl = $('#ai-chat-status');
    const input = $('#ai-chat-input');
    if (errEl) errEl.textContent = '';
    if (!state.aiGeneration) {
      if (errEl) errEl.textContent = "L'assistant IA n'est pas configuré sur ce serveur.";
      return;
    }
    if (state.aiChatSending) return;
    const message = (input?.value || '').trim();
    if (!message) {
      if (errEl) errEl.textContent = 'Saisis une demande pour l’assistant.';
      if (input) input.focus();
      return;
    }
    if (message.length > 1000) {
      if (errEl) errEl.textContent = 'La demande doit faire au plus 1000 caractères.';
      if (input) input.focus();
      return;
    }
    const history = state.aiChatHistory.slice(-20).map((m) => ({ role: m.role, content: m.content }));
    const draft = collectChatDraft();
    const userAt = new Date().toISOString();
    const userBubble = appendAiChatBubble('user', message, userAt);
    if (input) input.value = '';
    updateAiChatCounter();
    setAiChatBusy(true);
    if (statusEl) statusEl.textContent = "L'assistant réfléchit et vérifie les morceaux…";

    const rollbackInput = () => {
      if (userBubble) userBubble.remove();
      if (input) {
        input.value = message;
        updateAiChatCounter();
      }
      syncAiChatEmpty();
    };

    await persistAiChatSession({
      pendingTurn: message,
      expectedVersion: state.aiChatVersion,
      silentConflict: true,
      silentFail: true,
    });

    try {
      const scope =
        state.aiChatScope && /^(quiz|draft):[A-Za-z0-9_-]{1,100}$/.test(state.aiChatScope)
          ? state.aiChatScope
          : undefined;
      const res = await fetch('/api/quizzes/ai-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, history, draft, ...(scope ? { scope } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        rollbackInput();
        if (statusEl) statusEl.textContent = '';
        if (errEl) {
          const baseMessage =
            typeof body.message === 'string' && body.message.trim()
              ? body.message.trim()
              : "L'assistant IA n'a pas pu répondre.";
          let message = baseMessage;
          if (
            typeof body.code === 'string' &&
            body.code.trim() &&
            !/(?:^|\s)Code\s*:/.test(message)
          ) {
            message += ` Code : ${body.code.trim().slice(0, 80)}.`;
          }
          if (
            typeof body.requestId === 'string' &&
            body.requestId.trim() &&
            !message.includes(body.requestId.trim())
          ) {
            message += ` Réf. logs : ${body.requestId.trim().slice(0, 80)}.`;
          }
          // textContent uniquement : aucune injection HTML depuis la réponse serveur.
          errEl.textContent = message.slice(0, 1800);
        }
        return;
      }
      if (!isValidChatResult(body)) {
        rollbackInput();
        if (statusEl) statusEl.textContent = '';
        if (errEl) errEl.textContent = "Réponse inattendue de l'assistant IA : le quiz n'a pas été modifié.";
        return;
      }
      const applied = body.changed === true;
      const assistantReply = applied ? body.reply : ensureHonestNoChangeReply(body.reply);
      const replyAt = new Date().toISOString();
      state.aiChatHistory.push(
        { role: 'user', content: message, at: userAt },
        { role: 'assistant', content: assistantReply, at: replyAt },
      );
      appendAiChatBubble('assistant', assistantReply, replyAt);
      if (applied) {
        applyChatDraftToBuilder(body);
        if (statusEl) statusEl.textContent = '✅ Brouillon mis à jour — pense à enregistrer le quiz.';
      } else {
        if (statusEl) statusEl.textContent = 'Aucune modification appliquée au brouillon.';
      }
      const saved = await persistAiChatSession({
        pendingTurn: null,
        expectedVersion: state.aiChatVersion,
        failedMessage: message,
      });
      if (!saved && state.aiChatConflict) {
        if (statusEl) statusEl.textContent = '';
      }
    } catch (_) {
      rollbackInput();
      if (statusEl) statusEl.textContent = '';
      if (errEl) errEl.textContent = 'Erreur réseau : le quiz n’a pas été modifié.';
    } finally {
      setAiChatBusy(false);
      syncAiChatClear();
      if (input && !input.disabled) input.focus();
    }
  }

  // Import depuis une playlist YouTube.
  //  - save=true  : mode « surprise » — le serveur crée le quiz directement, sans
  //    jamais renvoyer les morceaux (l'hôte ne connaît ni questions ni réponses).
  //  - save=false : mode relecture — charge un brouillon dans le constructeur.
  function renderImportSkipped(skipped) {
    const ul = $('#import-skipped');
    if (!ul) return;
    ul.innerHTML = '';
    const list = Array.isArray(skipped) ? skipped : [];
    if (list.length === 0) {
      ul.hidden = true;
      return;
    }
    list.forEach((item) => {
      const li = document.createElement('li');
      const title = item?.title || item?.videoId || 'Vidéo';
      const reason = item?.message || youtubeVerifyCodeLabel(item?.reason);
      li.textContent = `${title} — ${reason}`;
      ul.appendChild(li);
    });
    ul.hidden = false;
  }

  function formatImportSkippedNote(skipped) {
    const list = Array.isArray(skipped) ? skipped : [];
    if (list.length === 0) return '';
    const details = list.slice(0, 4).map((item) => {
      const title = item?.title || item?.videoId || 'Vidéo';
      const reason = youtubeVerifyCodeLabel(item?.reason);
      return `${title} (${reason})`;
    }).join(' · ');
    const n = list.length;
    return `⚠️ ${n} vidéo${n > 1 ? 's' : ''} écartée${n > 1 ? 's' : ''} (illisible ou sans son vérifié) : ${details}${n > 4 ? '…' : ''}`;
  }

  async function doImport(save) {
    const skippedEl = $('#import-skipped');
    if (skippedEl) { skippedEl.hidden = true; skippedEl.innerHTML = ''; }
    const url = $('#import-url').value.trim();
    $('#import-error').textContent = '';
    if (!url) { $('#import-error').textContent = 'Colle le lien de la playlist YouTube.'; return; }
    const payload = {
      url,
      title: $('#import-title').value.trim(),
      maxRounds: Number($('#import-max').value) || 15,
      startSeconds: Number($('#import-start').value) || 0,
      durationSeconds: Number($('#import-dur').value) || 30,
      save: !!save,
    };
    const btns = [$('#run-import-blind'), $('#run-import-review')];
    btns.forEach((b) => { b.disabled = true; });
    const active = save ? $('#run-import-blind') : $('#run-import-review');
    const prev = active.textContent;
    active.textContent = '⏳ Génération…';
    try {
      const res = await fetch('/api/import/youtube', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        $('#import-error').textContent = body.message || "Échec de l'import.";
        if (Array.isArray(body.skipped) && body.skipped.length) renderImportSkipped(body.skipped);
        return;
      }
      setImportOpen(false);
      $('#import-url').value = '';
      const skipped = Array.isArray(body.skipped) ? body.skipped : [];
      if (save) {
        // Surprise : on ne montre RIEN — juste la confirmation, et on rafraîchit la liste.
        await loadQuizzes();
        const skippedCount = Number(body.skippedCount) || 0;
        const skippedNote = skippedCount > 0
          ? ` — ${skippedCount} vidéo${skippedCount > 1 ? 's' : ''} écartée${skippedCount > 1 ? 's' : ''} (illisible ou sans son vérifié)`
          : '';
        toast(`🎲 « ${body.title} » créé (${body.count} morceau${body.count > 1 ? 'x' : ''})${skippedNote} — tu le découvriras en jouant !`, 'success');
      } else {
        const skippedNote = formatImportSkippedNote(skipped);
        fillBuilderFromDraft(body.title, body.rounds, { note: skippedNote });
        const extra = skipped.length
          ? ` — ${skipped.length} vidéo${skipped.length > 1 ? 's' : ''} écartée${skipped.length > 1 ? 's' : ''} (illisible ou sans son vérifié)`
          : '';
        toast(`✅ ${body.count} morceau${body.count > 1 ? 'x' : ''} importé${body.count > 1 ? 's' : ''}${extra} — relis et enregistre.`, 'success');
      }
    } catch (_) {
      $('#import-error').textContent = 'Erreur réseau.';
    } finally {
      btns.forEach((b) => { b.disabled = false; });
      active.textContent = prev;
    }
  }

  // Charge un brouillon (import YouTube ou génération IA) dans le constructeur
  // — nouveau quiz, jamais enregistré automatiquement. Conserve les champs
  // preview/YouTube pour que les extraits soient visibles et écoutables.
  function fillBuilderFromDraft(title, rounds, opts) {
    const options = opts || {};
    state.editingQuizId = null;
    const keepAiPanel = !!options.keepAiPanel;
    if (!keepAiPanel && isPanelOpen('#ai-panel')) setAiOpen(false);
    rotateDraftId();
    setAiChatScope(`draft:${getOrCreateDraftId()}`, { load: false });
    state.aiChatTheme = typeof options.theme === 'string' ? options.theme : '';
    setBuilderOpen(true, { keepAiPanel });
    $('#builder-heading').textContent = options.heading || 'Nouveau quiz (importé) — à relire';
    $('#quiz-title').value = title || '';
    setDraftNote(options.note || '');
    $('#builder-rounds').innerHTML = '';
    roundCount = 0;
    (rounds || []).forEach((r) => addRoundBlock({
      youtube: r.youtube ?? r.youtubeId ?? '',
      imageUrl: r.imageUrl ?? r.image ?? '',
      imageMissing: r.imageMissing === true,
      audioMissing: r.audioMissing === true,
      audioSource: r.audioSource ?? '',
      previewProvider: r.previewProvider ?? '',
      previewProviderId: r.previewProviderId ?? '',
      previewUrl: r.previewUrl ?? '',
      artworkUrl: r.artworkUrl ?? '',
      previewTitle: r.previewTitle ?? '',
      previewArtist: r.previewArtist ?? '',
      startSeconds: r.startSeconds,
      durationSeconds: r.durationSeconds,
      question: r.question,
      options: r.options,
      correctIndex: r.correctIndex,
      answerLabel: r.answerLabel,
    }, { select: false }));
    selectRoundByIndex(0, { switchTab: false, scroll: false });
    $('#save-quiz').textContent = '💾 Enregistrer le quiz';
    markAllYouTubeVerified();
    refreshBuilderSummary();
  }

  async function deleteQuiz(id, title) {
    if (!window.confirm(`Supprimer le quiz « ${title} » ? Cette action est définitive.`)) return;
    try {
      const res = await fetch(`/api/quizzes/${id}`, { method: 'DELETE' });
      if (!res.ok) { toast('Suppression impossible.', 'error'); return; }
      toast('Quiz supprimé.', 'success');
      await loadQuizzes();
    } catch (_) { toast('Erreur réseau.', 'error'); }
  }

  async function duplicateQuiz(id) {
    try {
      const res = await fetch(`/api/quizzes/${id}/duplicate`, { method: 'POST' });
      if (!res.ok) { toast('Duplication impossible.', 'error'); return; }
      toast('Copie créée — tu peux l\'éditer.', 'success');
      await loadQuizzes();
    } catch (_) { toast('Erreur réseau.', 'error'); }
  }

  // Copie dans le presse-papier avec repli pour les contextes sans Clipboard API
  // (http non sécurisé, vieux navigateurs).
  async function copyText(text, label) {
    if (!text) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      toast(`${label} copié !`, 'success');
    } catch (_) {
      toast('Copie impossible.', 'error');
    }
  }

  async function saveQuiz() {
    const title = $('#quiz-title').value.trim();
    if (!title) { toast('Donne un titre au quiz.', 'error'); return; }
    // Même mapping pur que l'ancien saveQuiz (testé dans src/quiz-form.test.ts) :
    // ne garde que les propositions non vides et recale l'index de la bonne réponse.
    const blocks = $$('.builder-round');
    const rounds = blocks.map(collectRound);
    if (rounds.length === 0) { toast('Ajoute au moins une manche.', 'error'); return; }

    // Validation claire, manche par manche (message précis plutôt que « quiz invalide »).
    for (let i = 0; i < rounds.length; i += 1) {
      const problems = roundProblems(rounds[i]);
      if (problems.length) {
        toast(`Manche ${i + 1} : ${problems[0]}`, 'error');
        return;
      }
    }
    const editingId = state.editingQuizId;
    const btn = $('#save-quiz');
    const idleLabel = editingId ? '💾 Mettre à jour' : '💾 Enregistrer le quiz';
    btn.disabled = true;
    btn.textContent = '⏳ Vérification YouTube…';
    try {
      // Attendre / lancer les vérifications YouTube encore inconnues avant d'enregistrer.
      await ensureYouTubeChecksForSave(blocks);
      for (let i = 0; i < blocks.length; i += 1) {
        const prob = youtubeBlockIntegrityProblem(blocks[i], rounds[i]);
        if (prob) {
          toast(`Manche ${i + 1} : ${prob}`, 'error');
          return;
        }
      }
      const clientWarnings = [];
      const missingImageRounds = [];
      const missingAudioRounds = [];
      blocks.forEach((block, i) => {
        const warning = youtubeBlockWarning(block, rounds[i]);
        if (warning) clientWarnings.push({ roundIndex: i, message: warning });
        if (block.classList.contains('builder-round--image-missing') && !rounds[i].image) {
          missingImageRounds.push(i + 1);
        }
        if (
          block.classList.contains('builder-round--audio-missing') &&
          !rounds[i].youtube &&
          rounds[i].audioSource !== 'preview' &&
          !rounds[i].image
        ) {
          missingAudioRounds.push(i + 1);
        }
      });
      btn.textContent = '💾 Enregistrement…';
      const payload = { title, rounds };
      if (!editingId && state.aiChatScope.startsWith('draft:')) {
        const draftId = state.aiChatScope.slice('draft:'.length);
        if (isValidDraftId(draftId)) payload.aiChatDraftId = draftId;
      }
      const res = await fetch(editingId ? `/api/quizzes/${editingId}` : '/api/quizzes', {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const issues = Array.isArray(body.issues) ? body.issues : [];
        if (issues.length) {
          issues.forEach((issue) => {
            const block = blocks[issue.roundIndex];
            if (!block) return;
            const yt = ensureYtMeta(block);
            clearTimeout(yt.timer);
            yt.timer = null;
            yt.requestId += 1;
            yt.promise = null;
            yt.state = 'rejected';
            yt.code = issue.code || '';
            yt.message = issue.message || 'Vidéo YouTube refusée.';
            yt.verdict = null;
          });
          refreshBuilderSummary();
          const first = issues[0];
          toast(body.message || `Manche ${Number(first.roundIndex) + 1} : ${first.message}`, 'error');
        } else {
          toast(body.message || 'Quiz invalide : vérifie les liens, propositions et réponses.', 'error');
        }
        return;
      }
      const serverWarnings = Array.isArray(body.warnings)
        ? body.warnings.map((w) => ({
            roundIndex: Number(w.roundIndex) || 0,
            message: w.message || youtubeBlockWarning(blocks[Number(w.roundIndex) || 0], rounds[Number(w.roundIndex) || 0]) || 'piste audio non confirmée.',
          }))
        : [];
      const warnings = clientWarnings.concat(serverWarnings);
      const warningText = warnings.length
        ? ` ⚠️ Son YouTube non vérifié — ${warnings.slice(0, 2).map((w) => `Manche ${w.roundIndex + 1} : ${w.message}`).join(' · ')}${warnings.length > 2 ? '…' : ''}`
        : '';
      const missingText = missingImageRounds.length
        ? ` ⚠️ Image${missingImageRounds.length > 1 ? 's' : ''} manquante${missingImageRounds.length > 1 ? 's' : ''} — manche${missingImageRounds.length > 1 ? 's' : ''} ${missingImageRounds.join(', ')} (modifiable plus tard dans l'éditeur).`
        : '';
      const missingAudioText = missingAudioRounds.length
        ? ` ⚠️ Extrait${missingAudioRounds.length > 1 ? 's' : ''} à compléter — manche${missingAudioRounds.length > 1 ? 's' : ''} ${missingAudioRounds.join(', ')} (modifiable plus tard dans l'éditeur).`
        : '';
      toast(`${editingId ? 'Quiz mis à jour !' : 'Quiz enregistré !'}${warningText}${missingText}${missingAudioText}`, 'success');
      if (!editingId) rotateDraftId();
      setBuilderOpen(false);
      resetBuilder();
      await loadQuizzes();
    } catch (_) {
      toast('Erreur réseau.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = idleLabel;
    }
  }

  // --- Rendu des propositions (affichage hôte) ---------------------------
  function renderHostOptions(options) {
    const box = $('#round-options');
    box.innerHTML = '';
    options.forEach((opt, i) => {
      const el = document.createElement('div');
      el.className = 'option';
      el.dataset.c = String(i % 6);
      el.dataset.i = String(i);
      el.innerHTML = `<span class="option__shape">${OPTION_SHAPES[i % 6]}</span><span>${escapeHtml(opt)}</span>`;
      box.appendChild(el);
    });
  }

  // Répartition compacte des réponses en direct dans le rail de l'hôte.
  // Lettre + barre + effectif : l'information ne repose jamais sur la couleur seule.
  function renderLiveDistribution(options, distribution, answered, playerCount) {
    const box = $('#round-live-dist');
    if (!box) return;
    box.innerHTML = '';
    const counts = distribution || [];
    const max = Math.max(1, Number(answered) || 0, ...counts.map((n) => Number(n) || 0));
    (options || []).forEach((opt, i) => {
      const count = Number(counts[i]) || 0;
      const letter = String.fromCharCode(65 + (i % 26));
      const row = document.createElement('div');
      row.className = 'live-dist-row';
      row.setAttribute('role', 'listitem');
      row.setAttribute('aria-label', `${letter} · ${opt} : ${count} réponse${count > 1 ? 's' : ''}`);
      row.innerHTML =
        `<span class="live-dist-letter" data-c="${i % 6}" aria-hidden="true">${letter}</span>` +
        `<span class="live-dist-track" aria-hidden="true"><span class="live-dist-bar" data-c="${i % 6}" style="width:${(count / max) * 100}%"></span></span>` +
        `<span class="live-dist-val" aria-hidden="true">${count}</span>`;
      box.appendChild(row);
    });
    const pending = $('#round-pending');
    if (pending) {
      if (!playerCount) {
        pending.textContent = '';
      } else {
        const left = Math.max(0, playerCount - (Number(answered) || 0));
        if (left === 0) pending.textContent = 'Tout le monde a répondu.';
        else pending.textContent = `${left} joueur${left > 1 ? 's' : ''} n'${left > 1 ? 'ont' : 'a'} pas encore répondu.`;
      }
    }
  }

  // Badges de manche (main la plus rapide, au buzzer, carton plein…) — même
  // vocabulaire que l'écran public, réutilisé sur la révélation de l'hôte.
  function renderResultBadges(container, p) {
    if (!container) return;
    const badges = [];
    if (p.fastest && p.fastest.name) badges.push(`⚡ Main la plus rapide : ${p.fastest.name}`);
    if (p.slowest && p.slowest.name && (!p.fastest || p.slowest.name !== p.fastest.name)) {
      if (p.slowestNoAnswer) badges.push(`😴 N'a pas répondu : ${p.slowest.name}`);
      else if (p.atBuzzer) badges.push(`🍀 Au buzzer : ${p.slowest.name}`);
      else badges.push(`🐢 Main la plus lente : ${p.slowest.name}`);
    }
    if (p.soloCorrect) badges.push(`🧠 Seul contre tous : ${p.soloCorrect}`);
    if (p.allCorrect) badges.push('🎯 Carton plein — tout le monde a trouvé !');
    else if (p.noneCorrect) badges.push("🥅 Personne n'a trouvé !");
    if (p.topTrap) badges.push(`🃏 Piège du jour : ${p.topTrap}`);
    if (!badges.length) {
      container.hidden = true;
      container.innerHTML = '';
      return;
    }
    container.innerHTML = badges.map((b) => `<span class="fastest-badge">${escapeHtml(b)}</span>`).join('');
    container.hidden = false;
  }

  function renderResultProgress(p) {
    const el = $('#result-progress');
    if (!el) return;
    const idx = p.roundIndex != null
      ? p.roundIndex
      : (state.round ? state.round.roundIndex : null);
    const total = p.totalRounds != null
      ? p.totalRounds
      : (state.round ? state.round.totalRounds : null);
    if (idx != null && total != null) el.textContent = `Manche ${idx + 1} / ${total}`;
    else el.textContent = 'Manche';
  }

  // --- Événements Socket --------------------------------------------------
  socket.on(BT_EVENTS.HOST_ROOM_CREATED, (p) => {
    resetCloseRoomPending();
    state.code = p.code;
    state.hostToken = p.hostToken;
    state.roomMode = p.mode || 'solo';
    state.roomAnswerMode = p.answerMode === 'write' ? 'write' : 'qcm';
    state.roomCombo = p.combo !== false;
    state.roomPlayerAudio = !!p.playerAudio;
    state.totalRounds = p.totalRounds || null;
    state.quizTitle = p.quizTitle || state.pendingQuizTitle || '';
    state.lastQuizId = state.pendingQuizId || state.lastQuizId;
    state.lastQuizTitle = state.quizTitle || state.lastQuizTitle;
    state.autoDelay = clampAutoDelay($('#auto-delay') ? $('#auto-delay').value : state.autoDelay);
    // On mémorise aussi le mode auto + le délai (purement côté hôte) pour les restaurer au rechargement.
    localStorage.setItem('bt_host', JSON.stringify({
      code: p.code, hostToken: p.hostToken, autoplay: state.autoplay, autoDelay: state.autoDelay,
      lastQuizId: state.lastQuizId, lastQuizTitle: state.lastQuizTitle,
    }));
    enterLobby(p.quizTitle, p.players, p.teams);
  });

  socket.on(BT_EVENTS.HOST_SNAPSHOT, (p) => {
    state.code = p.code;
    state.roomMode = p.mode || 'solo';
    state.roomAnswerMode = p.answerMode === 'write' ? 'write' : 'qcm';
    state.roomPlayerAudio = !!p.playerAudio;
    state.totalRounds = p.totalRounds || null;
    state.quizTitle = p.quizTitle || state.quizTitle || '';
    if (p.state === 'lobby') {
      enterLobby(p.quizTitle, p.players, p.teams);
    } else if (p.state === 'ended') {
      showEnded(p.leaderboard, [], { totalRounds: p.totalRounds || state.totalRounds });
      presentScene('ended', { leaderboard: p.leaderboard });
    } else {
      // En pleine partie : on montre le classement, l'hôte relance la manche suivante.
      show('screen-result');
      $('#result-answer').textContent = 'Reprise de la partie…';
      const resumedArtwork = $('#result-artwork');
      if (resumedArtwork) { resumedArtwork.hidden = true; resumedArtwork.removeAttribute('src'); }
      renderResultBadges($('#result-badges'), {});
      renderResultProgress({ roundIndex: p.currentRoundIndex, totalRounds: p.totalRounds });
      renderLeaderboard($('#result-leaderboard'), p.leaderboard, null);
      $('#next-round').style.display = '';
      $('#end-game').style.display = '';
      presentScene('result', {
        skipped: true, title: 'Reprise de la partie…', leaderboard: p.leaderboard, mode: state.roomMode,
      });
    }
  });

  socket.on(BT_EVENTS.ROOM_PLAYERS, (p) => updatePlayers(p.players, p.teams));

  socket.on(BT_EVENTS.HOST_ROUND_STARTED, (p) => {
    cancelAutoNext();
    cancelAutoSkip();
    state.round = p.hostRound;
    state.clipStarted = false;
    state.paused = false;
    state.answered = Number(p.answeredCount) || 0;
    state.playerCount = Number(p.playerCount) || 0;
    syncPauseButtons();
    $('#pause-round').disabled = false;
    const autoPauseBtn = $('#auto-pause-round');
    if (autoPauseBtn) autoPauseBtn.disabled = false;
    state.previewUsingYoutube = false;
    state.previewFailedHandled = false;
    state.ytErrorCode = null;
    clearTimeout(state.clipFallback);
    clearYtTimers();
    hideYtOverlay();
    $('#pause-round').disabled = false;
    $('#round-status').textContent = '';
    $('#round-pending').textContent = '';
    $('#round-live-dist').innerHTML = '';
    resetTimerDisplay();
    show('screen-round');
    // Manche avec extrait officiel (lecture native) ou YouTube ; sinon « quiz pur ».
    const previewMode = isPreviewRound(p.hostRound);
    const hasClip = !!(p.hostRound.youtubeId || previewMode);
    const ytWrap = $('#round-yt-wrap');
    if (ytWrap) ytWrap.style.display = !previewMode && p.hostRound.youtubeId ? '' : 'none';
    const previewStage = $('#round-preview-stage');
    if (previewStage) previewStage.hidden = !previewMode;
    if (previewMode) {
      const label = $('#preview-stage-label');
      if (label) label.textContent = "🎧 Extrait officiel — à l'écoute…";
      hidePreviewUnlock();
    }
    // Indice visuel (image) : affiché à la place de la vidéo, s'il y en a un.
    const imageUrl = !hasClip && p.hostRound.imageUrl ? p.hostRound.imageUrl : '';
    const imgEl = $('#round-image');
    if (imgEl) {
      if (imageUrl) {
        // Image cassée (URL morte) : on la masque plutôt que de montrer l'alt.
        window.App.showClueImage(imgEl, imageUrl);
      } else {
        window.App.clearClueImage(imgEl);
      }
    }
    // Mode auto : la vidéo est masquée (l'écran de l'hôte est projeté et l'hôte
    // joue), les contrôles manuels disparaissent (tout s'enchaîne tout seul) ;
    // la carte d'action reste pour proposer pause et reprise en main.
    const writeMode = state.roomAnswerMode === 'write';
    $('#yt-cover').style.display = state.autoplay && hasClip && !previewMode ? 'flex' : 'none';
    applyRoundControlVisibility();
    const writeNote = $('#round-write-note');
    if (writeNote) {
      const exp = p.hostRound.writeExpectation;
      writeNote.textContent = exp && exp.hint
        ? `✍️ Mode écrit — ${exp.hint}`
        : '✍️ Mode écrit : les joueurs saisissent leur réponse (artiste + titre) sur leur téléphone.';
    }
    $('#round-progress').textContent = `Manche ${p.hostRound.roundIndex + 1} / ${p.hostRound.totalRounds}`;
    $('#round-question').textContent = p.hostRound.question;
    $('#answer-count').textContent = `0 / ${p.playerCount}`;
    $('#reveal-answer').disabled = false;
    renderHostOptions(writeMode ? [] : p.hostRound.options);
    renderLiveDistribution(writeMode ? [] : p.hostRound.options, null, 0, p.playerCount);
    presentScene('round', {
      roundIndex: p.hostRound.roundIndex,
      totalRounds: p.hostRound.totalRounds,
      question: p.hostRound.question,
      options: writeMode ? [] : p.hostRound.options,
      writeExpectation: p.hostRound.writeExpectation || null,
      answerMode: state.roomAnswerMode,
      playerCount: p.playerCount,
      mode: state.roomMode,
      hasClip, // manche avec extrait (audio) ou question « quiz pur »
      imageUrl, // indice visuel éventuel (affiché sur l'écran public)
      started: false, // propositions dévoilées seulement à onClipStarted
    });
    if (p.hostRound.roundIndex === 0) {
      // 1re manche : décompte « 3·2·1 » PUIS lecture.
      socket.emit(BT_EVENTS.HOST_BEGIN_COUNTDOWN);
      cancelCountdown();
      state.countdown = window.App.playCountdown(3, () => {
        state.countdown = null;
        loadClip();
      });
    } else {
      // Manches suivantes : lecture immédiate, sans décompte.
      loadClip();
    }
  });

  socket.on(BT_EVENTS.HOST_ANSWER_UPDATE, (p) => {
    state.answered = Number(p.answered) || 0;
    state.playerCount = Number(p.playerCount) || 0;
    $('#answer-count').textContent = `${p.answered} / ${p.playerCount}`;
    presentAnswers(p.answered, p.playerCount);
    maybeAutoSkip(p.answered, p.playerCount);
    // Votes en direct sur l'écran de l'hôte (pour voir si les joueurs galèrent).
    if (state.round) {
      const writeMode = state.roomAnswerMode === 'write';
      renderLiveDistribution(
        writeMode ? [] : state.round.options,
        writeMode ? [] : p.distribution,
        p.answered,
        p.playerCount,
      );
    }
  });

  // Mode auto : dès que tout le monde a répondu, on révèle après 3 s sans
  // attendre la fin du minuteur.
  function maybeAutoSkip(answered, playerCount) {
    if (!state.autoplay || state.paused || state.autoSkipTimer) return;
    if (playerCount <= 0 || answered < playerCount) return;
    state.autoSkipTimer = setTimeout(() => {
      state.autoSkipTimer = null;
      clearInterval(state.timer); // stoppe le décompte de manche (on clôt en avance)
      stopClip();
      socket.emit(BT_EVENTS.HOST_END_ROUND);
    }, AUTO_SKIP_MS);
  }

  function cancelAutoSkip() {
    if (state.autoSkipTimer) { clearTimeout(state.autoSkipTimer); state.autoSkipTimer = null; }
  }

  socket.on(BT_EVENTS.ROUND_RESULT, (p) => {
    cancelAutoSkip();
    stopClip();
    // Surligne la bonne réponse sur l'écran hôte.
    $$('#round-options .option').forEach((el) => {
      const i = Number(el.dataset.i);
      if (i === p.correctIndex) el.classList.add('correct');
      else el.classList.add('dimmed');
    });
    setTimeout(() => {
      show('screen-result');
      window.App.Sound.reveal();
      $('#result-answer').textContent = p.answerLabel;
      const artwork = $('#result-artwork');
      if (artwork) {
        if (typeof p.artworkUrl === 'string' && /^https?:\/\//i.test(p.artworkUrl)) {
          artwork.src = p.artworkUrl;
          artwork.hidden = false;
        } else {
          artwork.hidden = true;
          artwork.removeAttribute('src');
        }
      }
      const resultWriteMode = p.answerMode === 'write' || state.roomAnswerMode === 'write';
      const resultDistCard = $('#result-dist-card');
      if (resultWriteMode) {
        if (resultDistCard) resultDistCard.style.display = 'none';
        $('#result-distribution').innerHTML = '';
      } else {
        if (resultDistCard) resultDistCard.style.display = '';
        window.App.renderDistribution($('#result-distribution'), {
          options: p.options,
          distribution: p.distribution,
          correctIndex: p.correctIndex,
        });
      }
      const unit = state.roomMode === 'teams' ? 'équipes ont trouvé' : 'ont trouvé';
      $('#result-correct-count').textContent = `${p.correctCount} / ${p.totalPlayers} ${unit}`;
      renderResultBadges($('#result-badges'), p);
      renderResultProgress(p);
      renderLeaderboard($('#result-leaderboard'), p.leaderboard, null);
      state.resultIsLastRound = !!p.isLastRound;
      $('#next-round').style.display = state.autoplay || p.isLastRound ? 'none' : '';
      $('#end-game').style.display = '';
      const autoTakeoverResult = $('#auto-takeover-result');
      if (autoTakeoverResult) autoTakeoverResult.style.display = state.autoplay ? '' : 'none';
      if (state.autoplay) startAutoNext(p.isLastRound);
      presentScene('result', {
        skipped: false,
        roundIndex: state.round ? state.round.roundIndex : undefined,
        totalRounds: state.round ? state.round.totalRounds : undefined,
        answerLabel: p.answerLabel,
        answerMode: resultWriteMode ? 'write' : 'qcm',
        options: resultWriteMode ? [] : p.options,
        distribution: resultWriteMode ? [] : p.distribution,
        correctIndex: p.correctIndex,
        correctCount: p.correctCount,
        totalPlayers: p.totalPlayers,
        leaderboard: p.leaderboard,
        youtubeId: p.youtubeId,
        artworkUrl: p.artworkUrl,
        fastest: p.fastest,
        slowest: p.slowest,
        atBuzzer: p.atBuzzer,
        slowestNoAnswer: p.slowestNoAnswer,
        soloCorrect: p.soloCorrect,
        topTrap: p.topTrap,
        allCorrect: p.allCorrect,
        noneCorrect: p.noneCorrect,
        mode: state.roomMode,
      });
    }, 1200);
  });

  socket.on(BT_EVENTS.ROUND_SKIPPED, (p) => {
    cancelAutoSkip();
    stopClip();
    show('screen-result');
    $('#result-answer').textContent = '⏭️ Manche passée';
    const skippedArtwork = $('#result-artwork');
    if (skippedArtwork) { skippedArtwork.hidden = true; skippedArtwork.removeAttribute('src'); }
    $('#result-distribution').innerHTML = '';
    const skippedDistCard = $('#result-dist-card');
    if (skippedDistCard) skippedDistCard.style.display = 'none';
    $('#result-correct-count').textContent = '';
    renderResultBadges($('#result-badges'), {});
    renderResultProgress(p);
    renderLeaderboard($('#result-leaderboard'), p.leaderboard, null);
    state.resultIsLastRound = !!p.isLastRound;
    $('#next-round').style.display = state.autoplay || p.isLastRound ? 'none' : '';
    $('#end-game').style.display = '';
    const autoTakeoverSkipped = $('#auto-takeover-result');
    if (autoTakeoverSkipped) autoTakeoverSkipped.style.display = state.autoplay ? '' : 'none';
    if (state.autoplay) startAutoNext(p.isLastRound);
    presentScene('result', {
      skipped: true,
      roundIndex: state.round ? state.round.roundIndex : undefined,
      totalRounds: state.round ? state.round.totalRounds : undefined,
      leaderboard: p.leaderboard,
      mode: state.roomMode,
      answerMode: state.roomAnswerMode,
    });
  });

  function applyRoundControlVisibility() {
    const auto = !!state.autoplay;
    const writeMode = state.roomAnswerMode === 'write';
    const manual = $('#manual-controls');
    if (manual) manual.style.display = auto ? 'none' : '';
    const reveal = $('#reveal-answer');
    if (reveal) reveal.style.display = auto ? 'none' : '';
    const autoControls = $('#auto-controls');
    if (autoControls) autoControls.style.display = auto ? '' : 'none';
    const actionCard = $('#round-action-card');
    if (actionCard) actionCard.style.display = '';
    const roundOptions = $('#round-options');
    if (roundOptions) roundOptions.hidden = writeMode;
    const liveDist = $('#round-live-dist');
    if (liveDist) liveDist.hidden = writeMode;
    const writeNote = $('#round-write-note');
    if (writeNote) writeNote.hidden = !writeMode;
  }

  // Reprise en main d'urgence : annule l'enchaînement automatique et rend les
  // contrôles manuels sans interrompre la manche ni perdre les scores.
  function takeOverFromAuto() {
    if (!state.autoplay) return;
    cancelAutoNext();
    cancelAutoSkip();
    socket.emit(BT_EVENTS.HOST_AUTO_CANCEL);
    state.autoplay = false;
    state.paused = false;
    syncPauseButtons();
    applyRoundControlVisibility();
    const takeoverBtn = $('#auto-takeover-result');
    if (takeoverBtn) takeoverBtn.style.display = 'none';
    const nextBtn = $('#next-round');
    if (nextBtn) nextBtn.style.display = state.resultIsLastRound ? 'none' : '';
    const endBtn = $('#end-game');
    if (endBtn) endBtn.style.display = '';
    const hint = $('#auto-next-hint');
    if (hint) hint.style.display = 'none';
    // Révèle la vidéo si on reprend la main pendant une manche avec extrait.
    const cover = $('#yt-cover');
    const ytWrap = $('#round-yt-wrap');
    if (cover && ytWrap && ytWrap.style.display !== 'none') cover.style.display = 'none';
    // Met à jour la mémorisation locale pour ne pas réactiver l'auto au reload.
    const raw = localStorage.getItem('bt_host');
    if (raw) {
      try {
        const saved = JSON.parse(raw);
        saved.autoplay = false;
        localStorage.setItem('bt_host', JSON.stringify(saved));
      } catch (_) { /* stockage ignoré */ }
    }
    toast('Mode automatique désactivé — tu reprends la main.');
  }

  // Mode auto : enchaîne seul la manche suivante (ou termine) après un court délai.
  function startAutoNext(isLastRound) {
    cancelAutoNext();
    if (!state.autoplay) return;
    const hint = $('#auto-next-hint');
    let remaining = clampAutoDelay(state.autoDelay);
    // Les joueurs voient le même décompte sur leur écran de résultat.
    socket.emit(BT_EVENTS.HOST_AUTO_NEXT, { seconds: remaining, isLast: isLastRound });
    const label = () => {
      hint.textContent = isLastRound
        ? `🏁 Classement final dans ${remaining}…`
        : `⏭️ Manche suivante dans ${remaining}…`;
    };
    hint.style.display = '';
    label();
    state.autoTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        cancelAutoNext();
        socket.emit(isLastRound ? BT_EVENTS.HOST_END_GAME : BT_EVENTS.HOST_START_ROUND);
      } else {
        label();
      }
    }, 1000);
  }

  function cancelAutoNext() {
    if (state.autoTimer) { clearInterval(state.autoTimer); state.autoTimer = null; }
    const hint = $('#auto-next-hint');
    if (hint) hint.style.display = 'none';
  }

  function cancelCountdown() {
    if (state.countdown && typeof state.countdown.cancel === 'function') state.countdown.cancel();
    state.countdown = null;
  }

  // Écran de fin : podium en scène, palmarès dédié, classement complet et
  // récapitulatif de la partie (mêmes composants que l'écran public).
  function showEnded(leaderboard, awards, meta) {
    cancelAutoNext();
    show('screen-ended');
    const entries = leaderboard || [];
    const totalRounds = (meta && meta.totalRounds) != null
      ? meta.totalRounds
      : (state.round ? state.round.totalRounds : state.totalRounds);
    const rounds = Number(totalRounds) || 0;
    const awardsCount = (awards || []).length;
    const unit = state.roomMode === 'teams'
      ? `équipe${entries.length > 1 ? 's' : ''}`
      : `joueur${entries.length > 1 ? 's' : ''}`;
    window.App.renderPodium($('#final-podium'), entries, null);
    renderLeaderboard($('#final-leaderboard'), entries, null);
    window.App.renderAwards($('#final-awards'), awards);
    const metaEl = $('#final-meta');
    if (metaEl) {
      const bits = [`${entries.length} ${unit}`];
      if (rounds) bits.push(`${rounds} manche${rounds > 1 ? 's' : ''}`);
      bits.push(`${awardsCount} récompense${awardsCount > 1 ? 's' : ''}`);
      metaEl.textContent = bits.join(' · ');
    }
    const countEl = $('#final-player-count');
    if (countEl) countEl.textContent = `${entries.length} ${unit}`;
  }

  function replayLastQuiz() {
    const id = state.lastQuizId || state.pendingQuizId;
    if (!id) { goHome(); return; }
    openRoomConfig(id, state.lastQuizTitle || state.quizTitle || state.pendingQuizTitle || 'Quiz');
  }

  function goHome() {
    cancelAutoNext();
    cancelAutoSkip();
    stopClip();
    show('screen-home');
    loadQuizzes();
    presentScene('idle');
  }

  // --- Fermeture définitive de la salle (annulation depuis le lobby) ------
  let closingRoom = false;
  let closingRoomTimer = null;

  function resetCloseRoomPending() {
    closingRoom = false;
    if (closingRoomTimer) { clearTimeout(closingRoomTimer); closingRoomTimer = null; }
    const btn = $('#cancel-lobby');
    if (btn) btn.disabled = false;
  }

  function cancelLobby() {
    if (closingRoom || !state.code) return;
    window.App.confirmDialog({
      title: 'Annuler la partie ?',
      message: "La salle sera fermée définitivement : le code et le QR code ne fonctionneront plus, "
        + "et les joueurs seront prévenus puis renvoyés à l'accueil.",
      confirmLabel: 'Oui, annuler la partie',
      cancelLabel: 'Rester dans la salle',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed || closingRoom || !state.code) return;
      closingRoom = true;
      const btn = $('#cancel-lobby');
      if (btn) btn.disabled = true;
      socket.emit(BT_EVENTS.HOST_CLOSE_ROOM);
      closingRoomTimer = setTimeout(resetCloseRoomPending, 4000);
    });
  }

  socket.on(BT_EVENTS.ROOM_CLOSED, (p) => {
    resetCloseRoomPending();
    cancelAutoNext();
    cancelAutoSkip();
    stopClip();
    state.paused = false;
    state.round = null;
    state.clipStarted = false;
    state.code = null;
    state.hostToken = null;
    localStorage.removeItem('bt_host');
    show('screen-home');
    loadQuizzes();
    presentScene('cancelled', {
      message: (p && p.message) || "L'hôte a annulé la partie.",
    });
    toast((p && p.message) || 'Partie annulée — la salle est fermée.');
    window.scrollTo({ top: 0, behavior: 'auto' });
  });

  socket.on(BT_EVENTS.GAME_ENDED, (p) => {
    cancelAutoNext();
    showEnded(p.leaderboard, p.awards, { totalRounds: state.round ? state.round.totalRounds : state.totalRounds });
    window.App.confetti();
    window.App.Sound.fanfare();
    presentScene('ended', {
      leaderboard: p.leaderboard,
      awards: p.awards,
      totalRounds: state.round ? state.round.totalRounds : state.totalRounds,
    });
    localStorage.removeItem('bt_host');
  });

  // Partie annulée : retour au lobby (tout le monde y revient, scores à zéro).
  socket.on(BT_EVENTS.GAME_CANCELLED, (p) => {
    cancelAutoNext();
    cancelAutoSkip();
    stopClip();
    state.paused = false;
    enterLobby(p.quizTitle, p.players, p.teams);
    toast('Partie annulée — retour au lobby.');
  });

  function cancelGame() {
    if (!window.confirm('Annuler la partie et revenir au lobby ? Les scores seront remis à zéro.')) return;
    cancelAutoNext();
    cancelAutoSkip();
    stopClip();
    socket.emit(BT_EVENTS.HOST_CANCEL_GAME);
  }

  socket.on(BT_EVENTS.HOST_ERROR, (p) => {
    resetCloseRoomPending();
    toast(p.message || 'Erreur.', 'error');
    if (p.fatal) localStorage.removeItem('bt_host');
  });

  // --- Écrans -------------------------------------------------------------
  function renderLobbyRecap() {
    const recap = $('#lobby-recap');
    if (!recap) return;
    const parts = [
      state.roomMode === 'teams' ? '👥 Équipes' : '👤 Individuel',
      state.roomAnswerMode === 'write' ? '✍️ Réponses écrites' : '🔤 QCM',
      state.roomCombo ? '🔥 Combo activé' : 'Sans combo',
    ];
    if (state.roomPlayerAudio) parts.push('🎧 Son sur les téléphones');
    if (state.autoplay) parts.push('🎮 Partie automatique');
    if (state.manualReveal && !state.autoplay) parts.push('🎬 Révélation manuelle');
    if (state.totalRounds) parts.push(`${state.totalRounds} manche${state.totalRounds > 1 ? 's' : ''}`);
    recap.textContent = parts.join('  ·  ');
  }

  function enterLobby(quizTitle, players, teams) {
    show('screen-lobby');
    state.quizTitle = quizTitle || state.quizTitle || '';
    const suffix = (state.roomMode === 'teams' ? ' · mode équipes' : '')
      + (state.roomAnswerMode === 'write' ? ' · ✍️ réponses écrites' : '')
      + (state.autoplay ? ' · auto 🎮' : '');
    $('#lobby-quiz-title').textContent = (quizTitle || '') + suffix;
    // Mode auto : rappelle à l'hôte de rejoindre sur son téléphone (il joue aussi).
    $('#lobby-auto-hint').style.display = state.autoplay ? '' : 'none';
    $('#lobby-code').textContent = state.code;
    $('#lobby-code-inline').textContent = state.code;
    $('#lobby-qr').src = `/api/room/${state.code}/qr`;
    const joinUrl = `${location.origin}/join?code=${state.code}`;
    $('#lobby-url').textContent = joinUrl;
    presentScene('lobby', {
      code: state.code,
      joinUrl,
      quizTitle: quizTitle || '',
      mode: state.roomMode,
      answerMode: state.roomAnswerMode,
      players: players || [],
      teams: teams || [],
    });
    updatePlayers(players || [], teams || []);
  }

  function playerChip(pl) {
    const chip = document.createElement('span');
    chip.className = 'player-chip' + (pl.connected ? '' : ' offline');
    chip.innerHTML = `<span class="dot"></span>${escapeHtml(pl.pseudo)}`;
    const kick = document.createElement('button');
    kick.className = 'chip-kick';
    kick.textContent = '✕';
    kick.setAttribute('aria-label', `Exclure ${pl.pseudo}`);
    kick.onclick = (e) => {
      e.stopPropagation();
      if (window.confirm(`Exclure ${pl.pseudo} de la partie ?`)) {
        socket.emit(BT_EVENTS.HOST_KICK_PLAYER, { playerId: pl.id });
      }
    };
    chip.appendChild(kick);
    return chip;
  }

  function updatePlayers(players, teams) {
    const box = $('#lobby-players');
    if (!box) return;
    box.innerHTML = '';
    box.style.display = state.roomMode === 'teams' ? 'block' : 'flex';

    if (state.roomMode === 'teams') {
      (teams || []).forEach((t) => {
        const card = document.createElement('div');
        card.className = 'team-card';
        card.innerHTML =
          `<div class="team-card__head"><span class="team-card__name">👥 ${escapeHtml(t.name)}</span>` +
          `<span class="team-card__count">${t.memberCount} joueur(s)</span></div>`;
        const mem = document.createElement('div');
        mem.className = 'team-card__members';
        players.filter((p) => p.teamId === t.id).forEach((pl) => mem.appendChild(playerChip(pl)));
        card.appendChild(mem);
        box.appendChild(card);
      });
      if (!teams || teams.length === 0) {
        box.innerHTML = '<p class="muted">En attente des équipes…</p>';
      }
    } else {
      players.forEach((pl) => box.appendChild(playerChip(pl)));
    }

    $('#player-count').textContent = String(players.length);
    const can = players.length > 0;
    $('#start-game').disabled = !can;
    $('#start-hint').textContent = can ? 'Prêt à démarrer quand tu veux.' : "En attente d'au moins un joueur…";
    const teamSummary = $('#lobby-teams-summary');
    if (teamSummary) {
      const list = teams || [];
      if (state.roomMode === 'teams' && list.length) {
        const members = list.reduce((sum, t) => sum + (Number(t.memberCount) || 0), 0);
        teamSummary.hidden = false;
        teamSummary.textContent = `${list.length} équipe${list.length > 1 ? 's' : ''} · ${members} joueur${members > 1 ? 's' : ''} réparti${members > 1 ? 's' : ''}`;
      } else {
        teamSummary.hidden = true;
        teamSummary.textContent = '';
      }
    }
    renderLobbyRecap();

    // Reflète les arrivées/départs sur l'écran public tant qu'on est au lobby.
    if (pres.scene === 'lobby') {
      pres.data.players = players;
      pres.data.teams = teams || [];
      sendPresent(Object.assign({ type: 'lobby' }, pres.data));
    }
  }

  function setPressed(id, on) {
    const el = document.getElementById(id);
    if (el) el.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function setMode(m) {
    state.mode = m;
    $('#mode-solo').classList.toggle('active', m === 'solo');
    $('#mode-teams').classList.toggle('active', m === 'teams');
    setPressed('mode-solo', m === 'solo');
    setPressed('mode-teams', m === 'teams');
    updateRoomSummary();
  }

  function setAnswerMode(mode) {
    state.answerMode = mode === 'write' ? 'write' : 'qcm';
    const write = state.answerMode === 'write';
    $('#answer-write').classList.toggle('active', write);
    $('#answer-qcm').classList.toggle('active', !write);
    setPressed('answer-write', write);
    setPressed('answer-qcm', !write);
    const hint = $('#answer-hint');
    if (hint) hint.style.display = write ? '' : 'none';
    updateRoomSummary();
  }

  function setCombo(on) {
    state.combo = on;
    $('#combo-on').classList.toggle('active', on);
    $('#combo-off').classList.toggle('active', !on);
    setPressed('combo-on', on);
    setPressed('combo-off', !on);
    updateRoomSummary();
  }

  function setAuto(on) {
    state.autoplay = on;
    $('#auto-on').classList.toggle('active', on);
    $('#auto-off').classList.toggle('active', !on);
    setPressed('auto-on', on);
    setPressed('auto-off', !on);
    $('#auto-delay-row').style.display = on ? '' : 'none';
    updateRoomSummary();
  }

  function setPlayerAudio(on) {
    state.playerAudio = on;
    $('#audio-on').classList.toggle('active', on);
    $('#audio-off').classList.toggle('active', !on);
    setPressed('audio-on', on);
    setPressed('audio-off', !on);
    $('#audio-hint').style.display = on ? '' : 'none';
    updateRoomSummary();
  }

  function setManualReveal(on) {
    state.manualReveal = on;
    $('#reveal-manual').classList.toggle('active', on);
    $('#reveal-auto').classList.toggle('active', !on);
    setPressed('reveal-manual', on);
    setPressed('reveal-auto', !on);
    $('#reveal-hint').style.display = on ? '' : 'none';
    updateRoomSummary();
  }

  // --- Modales accessibles (focus piégé, Échap, focus restitué) ----------
  const FOCUSABLE_SELECTOR =
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), ' +
    'textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';
  let activeModal = null;
  let modalReturnFocus = null;

  function openModal(id, initialSelector) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modal.style.display = 'flex';
    activeModal = modal;
    const target = (initialSelector && modal.querySelector(initialSelector)) || modal.querySelector(FOCUSABLE_SELECTOR);
    if (target && typeof target.focus === 'function') target.focus();
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (!modal || modal.style.display === 'none') return;
    modal.style.display = 'none';
    if (activeModal === modal) activeModal = null;
    const back = modalReturnFocus;
    modalReturnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) {
      try { back.focus(); } catch (_) { /* focus impossible */ }
    }
  }

  document.addEventListener('keydown', (e) => {
    if (!activeModal) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (activeModal.id === 'preview-modal') closePreview();
      else if (activeModal.id === 'help-modal') closeModal('help-modal');
      else closeRoomConfig();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(activeModal.querySelectorAll(FOCUSABLE_SELECTOR))
      .filter((el) => !el.hidden && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  // --- Modale de configuration de la salle -------------------------------
  function updateRoomSummary() {
    const el = $('#room-config-summary');
    if (!el) return;
    const parts = [
      state.mode === 'teams' ? '👥 Équipes' : '👤 Individuel',
      state.answerMode === 'write' ? '✍️ Réponses écrites' : '🔤 QCM',
      state.combo ? '🔥 Combo' : 'Sans combo',
      state.autoplay ? `🎮 Auto (${clampAutoDelay($('#auto-delay').value)}s d'attente)` : '🎬 Partie manuelle',
    ];
    if (state.playerAudio) parts.push('🔊 Son sur les tél.');
    if (state.manualReveal && !state.autoplay) parts.push('🎬 Révélation manuelle');
    el.textContent = parts.join('  ·  ');
  }

  function openRoomConfig(quizId, quizTitle) {
    state.pendingQuizId = quizId;
    state.pendingQuizTitle = quizTitle || '';
    $('#room-config-title').textContent = `Configurer « ${quizTitle} »`;
    $('#auto-delay-row').style.display = state.autoplay ? '' : 'none';
    setAnswerMode(state.answerMode);
    updateRoomSummary();
    openModal('room-config-modal', '#mode-solo');
  }

  function closeRoomConfig() {
    closeModal('room-config-modal');
  }

  function confirmRoomConfig() {
    if (!state.pendingQuizId) return;
    state.autoDelay = clampAutoDelay($('#auto-delay').value);
    socket.emit(BT_EVENTS.HOST_CREATE_ROOM, {
      quizId: state.pendingQuizId, mode: state.mode, combo: state.combo, playerAudio: state.playerAudio,
      answerMode: state.answerMode,
      // Le mode auto révèle toujours automatiquement (l'hôte ne pilote pas).
      manualReveal: state.manualReveal && !state.autoplay,
    });
    closeRoomConfig();
  }

  // --- Aperçu d'un extrait (pour se rappeler le morceau) -----------------
  function openPreview(id, startSeconds) {
    const start = Math.max(0, Math.round(Number(startSeconds) || 0));
    const note = $('#preview-note');
    if (note) {
      note.className = 'preview-modal__note';
      note.textContent = 'Aperçu lancé — si rien ne se joue ou si tu n’entends rien, ferme puis reclique sur ▶️ Aperçu (autoplay bloqué).';
    }
    const link = $('#preview-open-youtube');
    if (link) link.href = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}&t=${start}s`;
    $('#preview-player').innerHTML =
      `<iframe src="https://www.youtube.com/embed/${encodeURIComponent(id)}?start=${start}&autoplay=1&rel=0&playsinline=1" ` +
      `title="Aperçu YouTube" allow="autoplay; encrypted-media; fullscreen" allowfullscreen></iframe>`;
    openModal('preview-modal', '#preview-close');
  }

  function closePreview() {
    $('#preview-player').innerHTML = ''; // vide l'iframe -> stoppe la lecture
    stopEditorPreview();
    closeModal('preview-modal');
  }

  async function previewRound(block) {
    const provider = $('.r-preview-provider', block).value.trim();
    const providerId = $('.r-preview-provider-id', block).value.trim();
    if (provider && providerId) {
      toggleEditorPreview(block);
      return;
    }
    const id = BT_quizForm.parseYtId($('.r-yt', block).value);
    if (!id) { toast('Lien YouTube invalide — colle une URL ou un ID valide.', 'error'); return; }
    const yt = ensureYtMeta(block);
    if (yt.state !== 'ok') {
      const verdict = await verifyYoutubeBlock(block);
      const after = ensureYtMeta(block);
      if (after.state === 'rejected') {
        toast(`✕ ${after.message || 'Vidéo YouTube illisible avec son — aperçu refusé.'}`, 'error');
        return;
      }
      if (after.state === 'unverified') {
        toast('⚠ Son non vérifié — l’aperçu peut échouer ou être muet.', 'error');
      }
      if (!verdict && after.state !== 'ok' && after.state !== 'unverified') return;
    }
    openPreview(id, $('.r-start', block).value);
  }

  // --- Navigation hôte : sidebar desktop et drawer mobile -----------------
  const mobileNavQuery = window.matchMedia('(max-width: 1023px)');
  let drawerOpen = false;

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function openDrawer() {
    if (!mobileNavQuery.matches || drawerOpen) return;
    const sidebar = $('#host-sidebar');
    const menuBtn = $('#host-menu-btn');
    const backdrop = $('#host-sidebar-backdrop');
    if (!sidebar || !menuBtn) return;
    drawerOpen = true;
    sidebar.classList.add('is-open');
    if (backdrop) backdrop.classList.add('is-open');
    menuBtn.setAttribute('aria-expanded', 'true');
    menuBtn.setAttribute('aria-label', 'Fermer le menu de navigation');
    document.body.classList.add('host-drawer-open');
    const closeBtn = $('#host-sidebar-close');
    const target = closeBtn || sidebar.querySelector(FOCUSABLE_SELECTOR);
    if (target && typeof target.focus === 'function') target.focus();
  }

  function closeDrawer(options) {
    const opts = options || {};
    const sidebar = $('#host-sidebar');
    const menuBtn = $('#host-menu-btn');
    const backdrop = $('#host-sidebar-backdrop');
    const wasOpen = drawerOpen || !!(sidebar && sidebar.classList.contains('is-open'));
    drawerOpen = false;
    if (sidebar) sidebar.classList.remove('is-open');
    if (backdrop) backdrop.classList.remove('is-open');
    document.body.classList.remove('host-drawer-open');
    if (menuBtn) {
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.setAttribute('aria-label', 'Ouvrir le menu de navigation');
    }
    if (wasOpen && opts.restoreFocus !== false && menuBtn) {
      const active = document.activeElement;
      const focusInSidebar = !!(sidebar && active && sidebar.contains(active));
      if (!activeModal && (focusInSidebar || !active || active === document.body)) {
        menuBtn.focus();
      }
    }
  }

  document.addEventListener('keydown', (e) => {
    if (!drawerOpen) return;
    const sidebar = $('#host-sidebar');
    if (!sidebar) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeDrawer();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = Array.from(sidebar.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => (
      !el.hidden && !el.disabled && el.getAttribute('aria-hidden') !== 'true' &&
      el.getClientRects().length > 0
    ));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  const onMobileNavChange = () => {
    if (!mobileNavQuery.matches && drawerOpen) closeDrawer({ restoreFocus: false });
  };
  if (typeof mobileNavQuery.addEventListener === 'function') mobileNavQuery.addEventListener('change', onMobileNavChange);
  else if (typeof mobileNavQuery.addListener === 'function') mobileNavQuery.addListener(onMobileNavChange);

  function closeHomePanelsForNav() {
    if (isPanelOpen('#builder')) setBuilderOpen(false);
    if (isPanelOpen('#import-panel')) setImportOpen(false);
    if (isPanelOpen('#ai-panel')) setAiOpen(false);
  }

  function scrollTargetIntoView(el) {
    if (!el) return;
    el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }

  function navToHome() {
    if (document.body.dataset.screen !== 'screen-home') {
      closeHomePanelsForNav();
      goHome();
    } else {
      closeHomePanelsForNav();
    }
    closeDrawer();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function navToNewQuiz() {
    if (document.body.dataset.screen !== 'screen-home') {
      closeHomePanelsForNav();
      goHome();
    }
    if (!isPanelOpen('#builder')) {
      setAiOpen(false);
      setImportOpen(false);
      resetBuilder();
      setBuilderOpen(true);
    }
    closeDrawer();
    scrollTargetIntoView($('#builder'));
  }

  function navToAi() {
    if (document.body.dataset.screen !== 'screen-home') {
      closeHomePanelsForNav();
      goHome();
    }
    setAiOpen(true);
    closeDrawer();
    scrollTargetIntoView($('#ai-panel'));
  }

  function navToImport() {
    if (!state.youtubeImport) return;
    if (document.body.dataset.screen !== 'screen-home') {
      closeHomePanelsForNav();
      goHome();
    }
    setImportOpen(true);
    const err = $('#import-error');
    if (err) err.textContent = '';
    closeDrawer();
    scrollTargetIntoView($('#import-panel'));
  }

  // --- Contrôles ----------------------------------------------------------
  const navHomeBtn = $('#nav-home');
  if (navHomeBtn) navHomeBtn.onclick = navToHome;
  const navNewQuizBtn = $('#nav-new-quiz');
  if (navNewQuizBtn) navNewQuizBtn.onclick = navToNewQuiz;
  const navAiBtn = $('#nav-ai');
  if (navAiBtn) navAiBtn.onclick = navToAi;
  const navImportBtn = $('#nav-import');
  if (navImportBtn) navImportBtn.onclick = navToImport;
  const hostMenuBtn = $('#host-menu-btn');
  if (hostMenuBtn) {
    hostMenuBtn.onclick = () => {
      if (drawerOpen) closeDrawer();
      else openDrawer();
    };
  }
  const sidebarCloseBtn = $('#host-sidebar-close');
  if (sidebarCloseBtn) sidebarCloseBtn.onclick = () => closeDrawer();
  const sidebarBackdrop = $('#host-sidebar-backdrop');
  if (sidebarBackdrop) sidebarBackdrop.onclick = () => closeDrawer();
  $('#toggle-builder').onclick = () => {
    const b = $('#builder');
    if (b.style.display === 'none' || b.style.display === '') {
      setAiOpen(false);
      resetBuilder();
      setBuilderOpen(true);
      // Amène le formulaire en haut du viewport : la barre d'enregistrement
      // collante reste ainsi en bas de l'écran sans recouvrir le titre.
      b.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      setBuilderOpen(false);
    }
  };
  $('#toggle-import').onclick = () => {
    if (!state.youtubeImport) return;
    const p = $('#import-panel');
    const opening = p.style.display === 'none' || p.style.display === '';
    setImportOpen(opening);
    if (opening) { $('#import-error').textContent = ''; $('#import-url').focus(); }
  };
  $('#toggle-ai').onclick = () => {
    const p = $('#ai-panel');
    const opening = p.style.display === 'none' || p.style.display === '';
    setAiOpen(opening);
    if (opening) {
      $('#ai-error').textContent = '';
      if (state.aiGeneration) {
        // Sur mobile, ne pas focaliser le champ thème : le clavier s'ouvrirait
        // et ferait défiler le panneau au-delà de ses réglages.
        if (mobileNavQuery.matches) scrollTargetIntoView(p);
        else $('#ai-theme').focus();
      }
    }
  };
  const closeAiBtn = $('#close-ai');
  if (closeAiBtn) closeAiBtn.onclick = () => setAiOpen(false);
  $('#run-ai-generate').onclick = doGenerateAi;
  $('#ai-mode').addEventListener('change', syncAiModeFields);
  const aiMediaMode = $('#ai-media-mode');
  if (aiMediaMode) aiMediaMode.addEventListener('change', syncAiModeFields);
  const aiSkipVerify = $('#ai-skip-verify');
  if (aiSkipVerify) aiSkipVerify.addEventListener('change', syncAiModeFields);
  $('#ai-theme').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doGenerateAi(); }
  });
  ['#ai-theme', '#ai-duration', '#ai-mode', '#ai-count', '#ai-media-mode', '#ai-skip-verify'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('input', () => { $('#ai-error').textContent = ''; });
  });
  syncAiModeFields();
  const closeImportBtn = $('#close-import');
  if (closeImportBtn) closeImportBtn.onclick = () => setImportOpen(false);
  // Menus d'actions secondaires des quiz : un seul ouvert à la fois, fermeture
  // au clic extérieur et à Échap (focus rendu au déclencheur).
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== 'function' || !target.closest('.quiz-menu')) {
      closeQuizMenus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const openMenu = $('#quiz-list .quiz-menu[open]');
    if (!openMenu) return;
    const trigger = openMenu.querySelector('.quiz-menu__trigger');
    closeQuizMenus();
    if (trigger) trigger.focus();
  });
  $('#run-import-blind').onclick = () => doImport(true);
  $('#run-import-review').onclick = () => doImport(false);
  $('#import-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') doImport(true); });
  $('#import-url').addEventListener('input', () => {
    $('#import-error').textContent = '';
    const skippedEl = $('#import-skipped');
    if (skippedEl) { skippedEl.hidden = true; skippedEl.innerHTML = ''; }
  });
  $('#add-round').onclick = () => addRoundBlock();
  const aiChatForm = $('#ai-chat-form');
  if (aiChatForm) aiChatForm.addEventListener('submit', doAiChat);
  const aiChatClearBtn = $('#ai-chat-clear');
  if (aiChatClearBtn) aiChatClearBtn.addEventListener('click', openChatClearConfirm);
  const chatConfirmCancel = $('#chat-confirm-cancel');
  if (chatConfirmCancel) chatConfirmCancel.addEventListener('click', () => closeChatClearConfirm());
  const chatConfirmOk = $('#chat-confirm-ok');
  if (chatConfirmOk) chatConfirmOk.addEventListener('click', clearAiChatConversation);
  const chatCloseBtn = $('#chat-close');
  if (chatCloseBtn) chatCloseBtn.addEventListener('click', () => closeChatDrawer());
  const chatBackdrop = $('#chat-backdrop');
  if (chatBackdrop) chatBackdrop.addEventListener('click', () => closeChatDrawer());
  const railGenerateBtn = $('#rail-generate');
  if (railGenerateBtn) {
    railGenerateBtn.addEventListener('click', () => {
      if (!state.aiGeneration) return;
      setAiOpen(true, { keepBuilder: true });
      const panel = $('#ai-panel');
      if (panel) panel.scrollTop = 0;
      const theme = $('#ai-theme');
      if (theme && !theme.disabled && !mobileNavQuery.matches) theme.focus();
    });
  }
  const railImportBtn = $('#rail-import');
  if (railImportBtn) {
    railImportBtn.addEventListener('click', () => {
      if (!state.youtubeImport) return;
      setImportOpen(true);
      const url = $('#import-url');
      if (url) url.focus();
    });
  }
  const railOpenChatBtn = $('#rail-open-chat');
  if (railOpenChatBtn) {
    railOpenChatBtn.addEventListener('click', () => {
      if (isMobileEditor()) {
        setEditorTab('chat', { focus: true });
      } else if (editorDrawerQuery.matches) {
        openChatDrawer();
      } else {
        const input = $('#ai-chat-input');
        if (input && !input.disabled) input.focus();
      }
    });
  }
  const mobileBackBtn = $('#mobile-back');
  if (mobileBackBtn) mobileBackBtn.addEventListener('click', () => setBuilderOpen(false));
  const backToQuizBtn = $('#back-to-quiz');
  if (backToQuizBtn) backToQuizBtn.addEventListener('click', () => setBuilderOpen(false));
  const editorTabs = $('.builder3__tabs');
  if (editorTabs) {
    editorTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (!btn) return;
      setEditorTab(btn.dataset.tab, { focus: false });
    });
    editorTabs.addEventListener('keydown', (e) => {
      const buttons = $$('.tab-btn', editorTabs);
      if (!buttons.length) return;
      const focusedIndex = buttons.indexOf(document.activeElement);
      const current = focusedIndex >= 0
        ? focusedIndex
        : buttons.findIndex((b) => b.dataset.tab === state.editorTab);
      let next = current;
      if (e.key === 'ArrowRight') next = (current + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = buttons.length - 1;
      else return;
      e.preventDefault();
      setEditorTab(buttons[next].dataset.tab, { focus: true });
    });
  }
  const railRounds = $('#rail-rounds');
  if (railRounds) {
    railRounds.addEventListener('click', (e) => {
      const item = e.target.closest('.round-item');
      if (!item) return;
      const index = Number(item.dataset.index);
      if (Number.isInteger(index)) selectRoundByIndex(index);
    });
  }
  const builderPrevBtn = $('#builder-prev');
  if (builderPrevBtn) builderPrevBtn.addEventListener('click', () => moveRoundSelection(-1));
  const builderNextBtn = $('#builder-next');
  if (builderNextBtn) builderNextBtn.addEventListener('click', () => moveRoundSelection(1));
  const aiChatInput = $('#ai-chat-input');
  if (aiChatInput) {
    aiChatInput.addEventListener('input', () => {
      const err = $('#ai-chat-error');
      if (err) err.textContent = '';
      updateAiChatCounter();
    });
    aiChatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (aiChatForm) aiChatForm.requestSubmit ? aiChatForm.requestSubmit() : doAiChat(e);
      }
    });
  }
  $('#builder-rounds').addEventListener('click', onBuilderRoundsClick);
  $('#builder-rounds').addEventListener('keydown', onBuilderRoundsKeydown);
  $('#builder-rounds').addEventListener('input', onBuilderRoundsInput);
  $('#builder-rounds').addEventListener('change', onBuilderRoundsInput);
  const quizTitleInput = $('#quiz-title');
  if (quizTitleInput) quizTitleInput.addEventListener('input', refreshBuilderSummary);
  $('#save-quiz').onclick = saveQuiz;
  setupPreviewAudio();
  // Le bouton mute global (common.js) bascule aussi les lecteurs natifs.
  const muteBtn = $('#mute-btn');
  if (muteBtn) muteBtn.addEventListener('click', () => { syncAudioMute(); syncYouTubeSound(); });
  $('#start-game').onclick = () => { unlockPreviewAudio(); socket.emit(BT_EVENTS.HOST_START_ROUND); };
  $('#reveal-answer').onclick = () => { $('#reveal-answer').disabled = true; stopClip(); socket.emit(BT_EVENTS.HOST_END_ROUND); };
  // « Rejouer » = refaire la manche en cours : nouvelle chance pour tout le monde
  // (réponses effacées, minuteur relancé). Confirmation pour éviter un clic malheureux.
  $('#replay-clip').onclick = () => {
    if (window.confirm('Rejouer la manche ? Les réponses en cours seront effacées et tout le monde rejoue.')) {
      unlockPreviewAudio();
      socket.emit(BT_EVENTS.HOST_REPLAY_ROUND);
    }
  };
  $('#pause-round').onclick = togglePause;
  const autoPauseBtnEl = $('#auto-pause-round');
  if (autoPauseBtnEl) autoPauseBtnEl.onclick = togglePause;
  const autoTakeoverBtnEl = $('#auto-takeover');
  if (autoTakeoverBtnEl) autoTakeoverBtnEl.onclick = takeOverFromAuto;
  const autoTakeoverResultEl = $('#auto-takeover-result');
  if (autoTakeoverResultEl) autoTakeoverResultEl.onclick = takeOverFromAuto;
  $('#skip-round').onclick = () => { if (window.confirm('Passer cette manche (aucun point) ?')) socket.emit(BT_EVENTS.HOST_SKIP_ROUND); };
  $('#next-round').onclick = () => { unlockPreviewAudio(); socket.emit(BT_EVENTS.HOST_START_ROUND); };
  const ytUnlockBtn = $('#yt-unlock-btn');
  if (ytUnlockBtn) ytUnlockBtn.onclick = unlockYoutubePlayback;
  const ytRetryBtn = $('#yt-retry-btn');
  if (ytRetryBtn) ytRetryBtn.onclick = retryYoutubePlayback;
  const ytContinueBtn = $('#yt-continue-btn');
  if (ytContinueBtn) ytContinueBtn.onclick = continueWithoutYoutubeSound;
  const previewUnlockBtn = $('#preview-unlock-btn');
  if (previewUnlockBtn) {
    previewUnlockBtn.onclick = () => {
      const audio = previewAudioEl();
      if (!audio || !state.round) return;
      clearTimeout(state.clipFallback);
      if (!audio.src) { loadPreviewClip(state.round); return; }
      audio.muted = !(window.App && window.App.Sound && window.App.Sound.enabled);
      try { audio.currentTime = 0; } catch (_) {}
      tryPlayPreviewAudio(audio);
    };
  }
  $('#end-game').onclick = () => { cancelAutoNext(); socket.emit(BT_EVENTS.HOST_END_GAME); };
  $('#cancel-game').onclick = cancelGame;
  $('#cancel-game-2').onclick = cancelGame;
  const cancelLobbyBtn = $('#cancel-lobby');
  if (cancelLobbyBtn) cancelLobbyBtn.onclick = cancelLobby;
  const replayGameBtn = $('#replay-game');
  if (replayGameBtn) replayGameBtn.onclick = replayLastQuiz;
  const homeGameBtn = $('#home-game');
  if (homeGameBtn) homeGameBtn.onclick = goHome;
  $('#auto-delay').addEventListener('change', () => { state.autoDelay = clampAutoDelay($('#auto-delay').value); $('#auto-delay').value = state.autoDelay; updateRoomSummary(); });
  $('#room-config-confirm').onclick = confirmRoomConfig;
  $('#room-config-cancel').onclick = closeRoomConfig;
  $('#room-config-modal').addEventListener('click', (e) => { if (e.target.id === 'room-config-modal') closeRoomConfig(); });
  $('#preview-close').onclick = closePreview;
  $('#preview-modal').addEventListener('click', (e) => { if (e.target.id === 'preview-modal') closePreview(); });
  // Aide / onboarding hôte.
  $('#help-btn').onclick = () => {
    closeDrawer();
    openModal('help-modal', '#help-close');
  };
  $('#help-close').onclick = () => closeModal('help-modal');
  $('#help-modal').addEventListener('click', (e) => { if (e.target.id === 'help-modal') closeModal('help-modal'); });
  // Copier le lien d'invitation / le code de la salle (partage rapide).
  $('#copy-link').onclick = () => copyText($('#lobby-url').textContent, 'Lien');
  $('#copy-code').onclick = () => copyText($('#lobby-code').textContent, 'Code');
  $('#mode-solo').onclick = () => setMode('solo');
  $('#mode-teams').onclick = () => setMode('teams');
  $('#answer-qcm').onclick = () => setAnswerMode('qcm');
  $('#answer-write').onclick = () => setAnswerMode('write');
  $('#combo-on').onclick = () => setCombo(true);
  $('#combo-off').onclick = () => setCombo(false);
  $('#auto-on').onclick = () => setAuto(true);
  $('#auto-off').onclick = () => setAuto(false);
  $('#audio-on').onclick = () => setPlayerAudio(true);
  $('#audio-off').onclick = () => setPlayerAudio(false);
  $('#reveal-manual').onclick = () => setManualReveal(true);
  $('#reveal-auto').onclick = () => setManualReveal(false);
  $('#tab-login').onclick = () => setAuthMode('login');
  $('#tab-register').onclick = () => setAuthMode('register');
  $('#login-btn').onclick = doAuth;
  $('#login-username').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#login-password').focus(); });
  $('#login-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth(); });
  $('#login-confirm').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAuth(); });
  ['#login-username', '#login-password', '#login-confirm'].forEach((sel) => {
    $(sel).addEventListener('input', () => { $('#login-error').textContent = ''; });
  });
  $('#logout-btn').onclick = () => {
    closeDrawer();
    doLogout();
  };
  $('#open-present').onclick = () => {
    openPresent();
    closeDrawer();
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented || activeModal || drawerOpen) return;
      if (state.aiChatConfirmOpen) {
        e.preventDefault();
        closeChatClearConfirm();
        return;
      }
      if (chatDrawerOpen) {
        e.preventDefault();
        closeChatDrawer();
        return;
      }
      if (isPanelOpen('#ai-panel')) {
        e.preventDefault();
        setAiOpen(false);
        return;
      }
      if (isPanelOpen('#import-panel')) {
        e.preventDefault();
        setImportOpen(false);
      }
      return;
    }
    if (e.key !== 'Tab' || !chatDrawerOpen) return;
    const chat = $('#ai-chat');
    if (!chat) return;
    const items = Array.from(chat.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => (
      !el.hidden && !el.disabled && el.getAttribute('aria-hidden') !== 'true' &&
      el.getClientRects().length > 0 && el.offsetParent !== null
    ));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  const onEditorLayoutChange = () => {
    if (!editorDrawerQuery.matches && chatDrawerOpen) closeChatDrawer({ restoreFocus: false });
    closeChatClearConfirm({ restoreFocus: false });
    placeEditorSavebar();
  };
  [editorDesktopQuery, editorDrawerQuery, editorMobileQuery].forEach((mq) => {
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onEditorLayoutChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onEditorLayoutChange);
  });
  placeEditorSavebar();

  // --- Reprise après rechargement ----------------------------------------
  function tryReconnect() {
    if (!state.authed) return;
    const raw = localStorage.getItem('bt_host');
    if (!raw) return;
    try {
      const { code, hostToken, autoplay, autoDelay, lastQuizId, lastQuizTitle } = JSON.parse(raw);
      if (lastQuizId) state.lastQuizId = lastQuizId;
      if (lastQuizTitle) state.lastQuizTitle = lastQuizTitle;
      if (code && hostToken) {
        state.hostToken = hostToken;
        state.autoplay = !!autoplay;
        if (autoDelay != null) state.autoDelay = clampAutoDelay(autoDelay);
        socket.emit(BT_EVENTS.HOST_RECONNECT, { code, hostToken });
      }
    } catch (_) { localStorage.removeItem('bt_host'); }
  }

  checkAuth();
  socket.on('connect', tryReconnect);
})();
