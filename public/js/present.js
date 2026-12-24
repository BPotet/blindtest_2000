/* Écran public (projeté / partagé). Ne reçoit AUCUNE donnée du serveur :
   il est piloté par la fenêtre de contrôle de l'hôte via BroadcastChannel
   (même origine, même navigateur). Il n'affiche jamais la vidéo. */
(function () {
  const { $, show, escapeHtml, OPTION_SHAPES, renderLeaderboard, renderDistribution, renderPodium, renderAwards } = window.App;

  if (!('BroadcastChannel' in window)) {
    $('#present-idle').innerHTML =
      '<div class="card center"><h1>Navigateur non compatible</h1>' +
      "<p class=\"muted\">Cet écran public nécessite un navigateur récent (BroadcastChannel).</p></div>";
    return;
  }

  const channel = new BroadcastChannel('bt-present');
  let mode = 'solo';
  let lastRoundOptions = []; // propositions de la manche, dévoilées seulement au vrai départ
  let roundHasClip = true; // manche avec extrait audio, ou question « quiz pur »
  let lastRoundIndex = null;
  let lastTotalRounds = null;
  let answerMode = 'qcm';
  let writeExpectation = null;

  // Pastille d'état de la scène : neutre (préparation), bonne (écoute) ou alerte.
  function setRoundState(label, tone) {
    const el = $('#p-round-state');
    if (!el) return;
    el.textContent = label;
    el.classList.toggle('pill--green', tone === 'good');
    el.classList.toggle('pill--warn', tone === 'warn');
  }

  function resetLowTimer() {
    const timerEl = $('#p-round-timer');
    if (timerEl) {
      timerEl.textContent = '…';
      timerEl.classList.remove('timer--low');
    }
    const lowEl = $('#p-round-low');
    if (lowEl) lowEl.hidden = true;
    const bar = $('#p-round-bar');
    if (bar) {
      const wrap = bar.closest('.progress');
      if (wrap) wrap.classList.remove('progress--warn');
    }
  }

  function renderPlayers(players, teams) {
    const box = $('#p-lobby-players');
    box.innerHTML = '';
    box.style.display = mode === 'teams' ? 'block' : 'flex';
    if (mode === 'teams') {
      (teams || []).forEach((t) => {
        const card = document.createElement('div');
        card.className = 'team-card';
        card.innerHTML =
          `<div class="team-card__head"><span class="team-card__name">👥 ${escapeHtml(t.name)}</span>` +
          `<span class="team-card__count">${t.memberCount} joueur(s)</span></div>`;
        const mem = document.createElement('div');
        mem.className = 'team-card__members';
        (players || []).filter((p) => p.teamId === t.id).forEach((pl) => {
          const chip = document.createElement('span');
          chip.className = 'player-chip' + (pl.connected ? '' : ' offline');
          chip.innerHTML = `<span class="dot"></span>${escapeHtml(pl.pseudo)}`;
          mem.appendChild(chip);
        });
        card.appendChild(mem);
        box.appendChild(card);
      });
      if (!teams || teams.length === 0) box.innerHTML = '<p class="muted">En attente des équipes…</p>';
    } else {
      (players || []).forEach((pl) => {
        const chip = document.createElement('span');
        chip.className = 'player-chip' + (pl.connected ? '' : ' offline');
        chip.innerHTML = `<span class="dot"></span>${escapeHtml(pl.pseudo)}`;
        box.appendChild(chip);
      });
    }
    $('#p-player-count').textContent = String((players || []).length);
  }

  function renderOptions(options) {
    const box = $('#p-round-options');
    box.innerHTML = '';
    (options || []).forEach((opt, i) => {
      const el = document.createElement('div');
      el.className = 'option';
      el.dataset.c = String(i % 6);
      el.dataset.i = String(i);
      el.innerHTML = `<span class="option__shape">${OPTION_SHAPES[i % 6]}</span><span>${escapeHtml(opt)}</span>`;
      box.appendChild(el);
    });
  }

  function updateTimer(remaining, total) {
    const t = Math.max(0, remaining);
    const low = t > 0 && t <= 5;
    const timerEl = $('#p-round-timer');
    timerEl.textContent = t;
    timerEl.classList.toggle('timer--low', low);
    const bar = $('#p-round-bar');
    if (total > 0) window.App.setProgressBar(bar, t, total);
    const barWrap = bar.closest('.progress');
    if (barWrap) barWrap.classList.toggle('progress--warn', low);
    const lowEl = $('#p-round-low');
    if (lowEl) lowEl.hidden = !low;
    window.App.syncClueReveal($('#p-round-image'), remaining, total);
  }

  function setPaused(paused) {
    const stage = $('#p-audio-stage');
    stage.classList.toggle('paused', !!paused);
    $('#p-audio-label').textContent = paused ? '⏸️ En pause…' : (roundHasClip ? '🎵 À l\'écoute…' : '❓ À vous de jouer !');
    if (paused) setRoundState('En pause', 'warn');
    else setRoundState(roundHasClip ? "♪ À l'écoute" : 'À vous de jouer !', 'good');
  }

  function resultWriteMode(m) {
    return m && m.answerMode === 'write';
  }

  function setIdleStatus(message, cancelled) {
    const status = $('#present-idle-status');
    if (!status) return;
    status.textContent = message;
    status.classList.toggle('present-idle-status--cancelled', !!cancelled);
  }

  const handlers = {
    idle() {
      setIdleStatus("En attente de l'hôte…", false);
      show('present-idle');
    },

    cancelled(m) {
      setIdleStatus(
        (m && m.message) || "L'hôte a annulé la partie. La salle est fermée.",
        true,
      );
      show('present-idle');
    },

    lobby(m) {
      setIdleStatus("En attente de l'hôte…", false);
      mode = m.mode || 'solo';
      answerMode = m.answerMode === 'write' ? 'write' : 'qcm';
      show('present-lobby');
      const suffix = (mode === 'teams' ? ' · mode équipes' : '')
        + (answerMode === 'write' ? ' · ✍️ réponses écrites' : '');
      $('#p-lobby-title').textContent = (m.quizTitle || '') + suffix;
      $('#p-lobby-code').textContent = m.code || '-----';
      $('#p-lobby-code-inline').textContent = m.code || '';
      if (m.code) $('#p-lobby-qr').src = `/api/room/${m.code}/qr`;
      $('#p-lobby-url').textContent = m.joinUrl || '';
      renderPlayers(m.players, m.teams);
    },

    players(m) {
      mode = m.mode || mode;
      renderPlayers(m.players, m.teams);
    },

    round(m) {
      mode = m.mode || 'solo';
      answerMode = m.answerMode === 'write' ? 'write' : 'qcm';
      writeExpectation = m.writeExpectation || null;
      const writeMode = answerMode === 'write';
      show('present-round');
      $('#p-audio-stage').classList.remove('paused');
      $('#p-round-progress').textContent = `Manche ${m.roundIndex + 1} / ${m.totalRounds}`;
      $('#p-round-question').textContent = m.question || '';
      const writeHint = $('#p-round-write');
      if (writeHint) {
        writeHint.hidden = !writeMode;
        writeHint.textContent = writeMode
          ? `✍️ Réponses écrites — ${writeExpectation && writeExpectation.hint
              ? writeExpectation.hint
              : 'artiste + titre sur vos téléphones'}`
          : '';
      }
      $('#p-answer-count').textContent = `0 / ${m.playerCount}`;
      resetLowTimer();
      $('#p-round-bar').style.transform = 'scaleX(1)';
      lastRoundIndex = m.roundIndex;
      lastTotalRounds = m.totalRounds;
      lastRoundOptions = writeMode ? [] : (m.options || []);
      roundHasClip = m.hasClip !== false;
      // Le morceau n'a pas encore démarré : on ne dévoile PAS les propositions.
      $('#p-round-options').innerHTML = '';
      setRoundState('Prépare-toi…', 'neutral');
      // Indice visuel : on affiche l'image et on masque le visualiseur audio.
      // Une image cassée (URL morte) ne doit jamais montrer le placeholder alt :
      // on la masque et on rebascule sur la scène « à vous de jouer ».
      const pImg = $('#p-round-image');
      if (m.imageUrl) {
        window.App.showClueImage(pImg, m.imageUrl, () => {
          $('#p-audio-stage').style.display = '';
        });
        $('#p-audio-stage').style.display = 'none';
      } else {
        window.App.clearClueImage(pImg);
        $('#p-audio-stage').style.display = '';
      }
      if (m.started) {
        $('#p-audio-label').textContent = roundHasClip ? '🎵 À l\'écoute…' : '❓ À vous de jouer !';
        setPaused(false);
        renderOptions(lastRoundOptions);
      } else {
        $('#p-audio-label').textContent = roundHasClip ? '🎧 Prépare-toi…' : '❓ Prépare-toi…';
        setRoundState('Prépare-toi…', 'neutral');
      }
    },

    // Révélation manuelle : temps écoulé, réponses closes, en attente de l'hôte.
    timeUp() {
      $('#p-round-timer').textContent = '⏱';
      $('#p-round-timer').classList.remove('timer--low');
      const barWrap = $('#p-round-bar').closest('.progress');
      if (barWrap) barWrap.classList.remove('progress--warn');
      const lowEl = $('#p-round-low');
      if (lowEl) lowEl.hidden = true;
      $('#p-round-bar').style.transform = 'scaleX(0)';
      $('#p-audio-label').textContent = '⏱ Temps écoulé — en attente de la révélation…';
      setRoundState('Temps écoulé', 'warn');
    },

    // Le morceau démarre réellement : on dévoile les propositions.
    roundGo(m) {
      $('#p-audio-label').textContent = roundHasClip ? '🎵 À l\'écoute…' : '❓ À vous de jouer !';
      setRoundState(roundHasClip ? "♪ À l'écoute" : 'À vous de jouer !', 'good');
      renderOptions(lastRoundOptions);
      // Précharge l'image du payoff (cache chaud) pour qu'elle s'affiche
      // instantanément à la révélation. Non affichée ici : aucun spoiler.
      if (m && typeof m.preloadArtworkUrl === 'string' && /^https?:\/\//i.test(m.preloadArtworkUrl)) {
        const img = new Image();
        img.src = m.preloadArtworkUrl;
      } else if (m && m.preloadThumbId) {
        const img = new Image();
        img.src = `https://img.youtube.com/vi/${m.preloadThumbId}/hqdefault.jpg`;
      }
    },

    timer(m) { updateTimer(m.remaining, m.total); },

    answers(m) { $('#p-answer-count').textContent = `${m.answered} / ${m.playerCount}`; },

    paused(m) {
      setPaused(m.paused);
      if (m.paused) window.App.pauseClueReveal($('#p-round-image'));
    },

    result(m) {
      mode = m.mode || mode;
      if (m.answerMode) answerMode = m.answerMode === 'write' ? 'write' : 'qcm';
      show('present-result');
      if (m.roundIndex != null) lastRoundIndex = m.roundIndex;
      if (m.totalRounds != null) lastTotalRounds = m.totalRounds;
      const progress = (lastRoundIndex != null && lastTotalRounds != null)
        ? `Manche ${lastRoundIndex + 1} / ${lastTotalRounds}`
        : 'Révélation';
      $('#p-result-progress').textContent = progress;
      $('#p-result-pill').textContent = m.skipped
        ? 'Manche passée'
        : (resultWriteMode(m) ? 'Révélation · ✍️' : 'Révélation');
      $('#p-result-answer').textContent = m.skipped ? (m.title || '⏭ Manche passée') : m.answerLabel;
      // Payoff : miniature du morceau dévoilée seulement maintenant (pas de spoiler avant).
      const thumb = $('#p-result-thumb');
      if (!m.skipped && typeof m.artworkUrl === 'string' && /^https?:\/\//i.test(m.artworkUrl)) {
        thumb.src = m.artworkUrl;
        thumb.hidden = false;
      } else if (!m.skipped && m.youtubeId) {
        thumb.src = `https://img.youtube.com/vi/${m.youtubeId}/hqdefault.jpg`;
        thumb.hidden = false;
      } else {
        thumb.hidden = true;
        thumb.removeAttribute('src');
      }
      // Badges de manche : main la plus rapide + (lente/au buzzer) + seul contre tous.
      const fast = $('#p-result-fastest');
      if (m.skipped) {
        fast.hidden = true;
      } else {
        const badges = [];
        if (m.fastest && m.fastest.name) badges.push(`⚡ Main la plus rapide : ${m.fastest.name}`);
        if (m.slowest && m.slowest.name && (!m.fastest || m.slowest.name !== m.fastest.name)) {
          if (m.slowestNoAnswer) badges.push(`😴 N'a pas répondu : ${m.slowest.name}`);
          else if (m.atBuzzer) badges.push(`🍀 Au buzzer : ${m.slowest.name}`);
          else badges.push(`🐢 Main la plus lente : ${m.slowest.name}`);
        }
        if (m.soloCorrect) badges.push(`🧠 Seul contre tous : ${m.soloCorrect}`);
        if (m.allCorrect) badges.push('🎯 Carton plein — tout le monde a trouvé !');
        else if (m.noneCorrect) badges.push("🥅 Personne n'a trouvé !");
        if (m.topTrap) badges.push(`🃏 Piège du jour : ${m.topTrap}`);
        if (badges.length) {
          fast.innerHTML = badges.map((b) => `<span class="fastest-badge">${escapeHtml(b)}</span>`).join('');
          fast.hidden = false;
        } else {
          fast.hidden = true;
        }
      }
      const correctPill = $('#p-result-correct-count');
      const resultWrite = m.answerMode === 'write' || answerMode === 'write';
      if (m.skipped) {
        $('#p-result-dist-card').style.display = 'none';
        correctPill.hidden = true;
      } else if (resultWrite) {
        // Mode écrit : pas de répartition QCM, la réponse correcte reste la star.
        $('#p-result-dist-card').style.display = 'none';
        $('#p-result-distribution').innerHTML = '';
        correctPill.hidden = false;
        const unit = mode === 'teams' ? 'équipes ont trouvé' : 'ont trouvé';
        correctPill.textContent = `${m.correctCount} / ${m.totalPlayers} ${unit}`;
      } else {
        $('#p-result-dist-card').style.display = '';
        correctPill.hidden = false;
        renderDistribution($('#p-result-distribution'), {
          options: m.options,
          distribution: m.distribution,
          correctIndex: m.correctIndex,
        });
        const unit = mode === 'teams' ? 'équipes ont trouvé' : 'ont trouvé';
        correctPill.textContent = `${m.correctCount} / ${m.totalPlayers} ${unit}`;
      }
      // Mini-classement : le top 5 suffit pour la scène, le classement complet est au podium.
      renderLeaderboard($('#p-result-leaderboard'), (m.leaderboard || []).slice(0, 5), null);
    },

    ended(m) {
      show('present-ended');
      // Le podium se révèle 3 → 2 → 1 (animation CSS par rang) ; les confettis
      // partent quand la 1re place apparaît, pour le payoff.
      const board = m.leaderboard || [];
      renderPodium($('#p-final-podium'), board, null);
      const rest = board.slice(3);
      const rankings = $('#p-final-rankings');
      if (rest.length) {
        renderLeaderboard($('#p-final-leaderboard'), rest, null);
        if (rankings) rankings.hidden = false;
      } else {
        $('#p-final-leaderboard').innerHTML = '';
        if (rankings) rankings.hidden = true;
      }
      const awards = m.awards || [];
      const meta = $('#p-final-meta');
      if (meta) {
        const bits = [`${board.length} joueur${board.length > 1 ? 's' : ''}`];
        const rounds = m.totalRounds != null ? m.totalRounds : lastTotalRounds;
        if (rounds) bits.push(`${rounds} manche${rounds > 1 ? 's' : ''}`);
        if (awards.length) bits.push(`${awards.length} récompense${awards.length > 1 ? 's' : ''}`);
        meta.textContent = bits.join(' · ');
      }
      setTimeout(() => window.App.confetti(), 1400);
      // Le palmarès se dévoile après l'animation du podium.
      const awardsBox = $('#p-final-awards');
      const awardsWrap = $('#p-final-awards-wrap');
      awardsBox.innerHTML = '';
      if (awardsWrap) awardsWrap.hidden = true;
      if (awards.length) {
        setTimeout(() => {
          renderAwards(awardsBox, awards);
          if (awardsWrap) awardsWrap.hidden = false;
        }, 2000);
      }
    },
  };

  channel.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg.type !== 'string') return;
    const fn = handlers[msg.type];
    if (fn) fn(msg);
  };

  // Signale à la fenêtre de contrôle qu'on est prêt : elle (re)pousse l'état courant.
  channel.postMessage({ type: 'ready' });
})();
