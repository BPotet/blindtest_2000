// Logique PURE du constructeur de quiz (sans DOM), exposée en `window.BT_quizForm`.
//
// Extraite de host.js pour être testable hors navigateur : c'est ici que vivait
// le bug « quiz invalide » (propositions vides décalant l'index de la bonne
// réponse). Couverte par src/quiz-form.test.ts (évalué dans un bac à sable).
//
// À charger AVANT host.js dans index.html.
(function (root) {
  var YT_ID = /^[A-Za-z0-9_-]{11}$/;

  // Ne garde que les propositions non vides (après trim) et recale l'index de la
  // bonne réponse sur cette liste filtrée — un slot vide ne doit jamais décaler
  // l'index ni sortir des bornes. rows: [{ value, checked }].
  function mapOptions(rows) {
    var options = [];
    var correctIndex = 0;
    (rows || []).forEach(function (row) {
      var val = String(row && row.value != null ? row.value : '').trim();
      if (!val) return;
      if (row && row.checked) correctIndex = options.length;
      options.push(val);
    });
    return { options: options, correctIndex: correctIndex };
  }

  // Extrait l'ID vidéo YouTube (11 caractères) d'une URL ou d'un ID brut ; null
  // si non analysable. Doit rester cohérent avec src/game/youtube.ts (serveur).
  function parseYtId(input) {
    var v = String(input == null ? '' : input).trim();
    if (!v) return null;
    if (YT_ID.test(v)) return v;
    try {
      var url = new URL(v.indexOf('://') >= 0 ? v : 'https://' + v);
      var host = url.hostname.replace(/^www\./, '');
      if (host === 'youtu.be') {
        var id = url.pathname.split('/').filter(Boolean)[0];
        return YT_ID.test(id || '') ? id : null;
      }
      var vp = url.searchParams.get('v');
      if (vp && YT_ID.test(vp)) return vp;
      var seg = url.pathname.split('/').filter(Boolean);
      var m = seg.findIndex(function (s) { return s === 'embed' || s === 'shorts' || s === 'v'; });
      if (m >= 0 && YT_ID.test(seg[m + 1] || '')) return seg[m + 1];
    } catch (e) {
      /* pas une URL analysable */
    }
    return null;
  }

  // Convertit une manche au format API (`youtubeId`, `imageUrl`…) vers la forme
  // attendue par le constructeur (`youtube`, `imageUrl`…) — sans perdre l'indice
  // visuel ni l'extrait officiel éventuel.
  function fromApiRound(r) {
    var src = r && typeof r === 'object' ? r : {};
    var out = {
      youtube: src.youtubeId || '',
      imageUrl: src.imageUrl || '',
      audioSource: src.audioSource || '',
      previewProvider: src.previewProvider || '',
      previewProviderId: src.previewProviderId || '',
      previewUrl: src.previewUrl || '',
      artworkUrl: src.artworkUrl || '',
      startSeconds: src.startSeconds != null ? src.startSeconds : 0,
      durationSeconds: src.durationSeconds != null ? src.durationSeconds : 20,
      question: src.question != null ? src.question : '',
      options: Array.isArray(src.options) ? src.options.slice() : [],
      correctIndex: src.correctIndex != null ? src.correctIndex : 0,
      answerLabel: src.answerLabel != null ? src.answerLabel : '',
    };
    if (src.previewTitle) out.previewTitle = String(src.previewTitle);
    if (src.previewArtist) out.previewArtist = String(src.previewArtist);
    return out;
  }

  function isPreviewRound(r) {
    var src = r && typeof r === 'object' ? r : {};
    return !!(src.previewProvider && src.previewProviderId);
  }

  root.BT_quizForm = {
    mapOptions: mapOptions,
    parseYtId: parseYtId,
    fromApiRound: fromApiRound,
    isPreviewRound: isPreviewRound,
  };
})(typeof window !== 'undefined' ? window : this);
