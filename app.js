(function () {
  "use strict";

  const CUSTOM_KEY = "aws-interview-coach-custom-cards";
  const PROGRESS_KEY = "aws-interview-coach-progress";
  const SPEECH_KEY = "aws-interview-coach-speech-settings";
  const FONT_SIZE_KEY = "aws-interview-coach-font-size";
  const RELOAD_NOTICE_KEY = "dc-english-reloaded-for-new-audio";
  const APP_VERSION = "2026-12-20";
  // 連続ヒヤリングの聞き方。キーは tools/generate_audio.py の TRACK_LAYOUTS と同じ名前です。
  const LISTEN_MODES = {
    en: { label: "英語のみ", order: "相手の英語 → 考える時間（3秒）→ 返答の英語 → 次のカードまで4秒" },
    ja: { label: "英語のあとに日本語訳", order: "相手の英語 → 考える時間（3秒）→ 返答の英語 → 相手の日本語訳 → 返答の日本語訳" },
    reverse: { label: "1文ごとに日本語訳→英語", order: "相手の日本語訳 → 相手の英語 → 返答の日本語訳 → 考える時間（3秒）→ 返答の英語" },
    mix: { label: "1文ごとに英語→日本語訳", order: "相手の英語 → 相手の日本語訳 → 考える時間（3秒）→ 返答の英語 → 返答の日本語訳" }
  }; // 設定画面に表示する版。更新のたびに変えます
  const LOADED_AT = Date.now();
  const LISTEN_KEY = "dc-english-listen-position"; // 連続ヒヤリングの続きの場所（この端末に保存）
  const MARKS_KEY = "dc-english-card-marks"; // ★お気に入り・✓覚えた の記録（この端末に保存）
  const PRACTICE_SIZE = 5; // 「今日の練習」で出すカードの枚数
  const SPEED_OPTIONS = [
    { value: "0.65", label: "0.65x かなりゆっくり" },
    { value: "0.78", label: "0.78x ゆっくり" },
    { value: "0.95", label: "0.95x 標準" },
    { value: "1.10", label: "1.10x やや速い" },
    { value: "1.25", label: "1.25x 速い" }
  ];
  const screens = [...document.querySelectorAll(".screen")];
  const toast = document.getElementById("toast");
  let currentScreen = "home-screen";
  let currentFilter = "All";
  let currentStatus = "All";
  // いま画面に出しているカードの並び（一覧の絞り込み結果、または「今日の練習」の5枚）
  let deck = { cards: [], index: 0, title: "", back: "home-screen" };
  let libraryCards = [];
  // 連続ヒヤリングの状態（どのカードの、どの部分まで流したか）
  let listen = { cards: [], source: [], index: 0, step: 0, part: "", playing: false, back: "home-screen", mode: "speech" };
  let wakeLock = null;
  let mediaRecorder = null;
  let recordingChunks = [];
  let recordingStartedAt = 0;
  let recordingTimer = null;
  let recordingStream = null;
  let installPrompt = null;
  let speechRun = 0;
  let speechSettings = readSpeechSettings();
  let activeSpeechBlock = null;
  let activeSpeechMode = "english";
  let speechStartTimer = null;
  let speechWatchdog = null;

  const getCustomCards = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  };

  const getCategories = () => [...new Set([...(window.CATEGORIES || []), ...[...window.DEFAULT_CARDS, ...getCustomCards()].map((card) => card.category).filter(Boolean)])];
  // 連番は「カテゴリの順番-カテゴリ内の順番」（例：001-001）。並び順から自動で付くので、手で直す必要はありません。
  const getCards = () => {
    const categories = getCategories();
    const counters = {};
    const pad = (value) => String(value).padStart(3, "0");
    return [...window.DEFAULT_CARDS, ...getCustomCards()].map((card) => {
      counters[card.category] = (counters[card.category] || 0) + 1;
      return { ...card, no: `${pad(categories.indexOf(card.category) + 1)}-${pad(counters[card.category])}` };
    });
  };
  const readMarks = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(MARKS_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  };
  const hasMark = (id, mark) => Boolean(readMarks()[id]?.[mark]);
  const toggleMark = (id, mark) => {
    const marks = readMarks();
    const next = { ...(marks[id] || {}), [mark]: !marks[id]?.[mark] };
    if (!next.fav && !next.done) delete marks[id];
    else marks[id] = next;
    localStorage.setItem(MARKS_KEY, JSON.stringify(marks));
    return Boolean(next[mark]);
  };
  const STATUS_FILTERS = [
    { value: "All", label: "すべて", test: () => true },
    { value: "fav", label: "★ お気に入り", test: (card) => hasMark(card.id, "fav") },
    { value: "todo", label: "未", test: (card) => !hasMark(card.id, "done") },
    { value: "done", label: "✓ 覚えた", test: (card) => hasMark(card.id, "done") }
  ];
  const matchesStatus = (card, status) => (STATUS_FILTERS.find((item) => item.value === status) || STATUS_FILTERS[0]).test(card);
  const getCard = (id) => getCards().find((card) => card.id === id);
  const escapeHtml = (value = "") => String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
  const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // カードごとの keyPhrases だけを赤太字にします（記号を含む表現も一致するよう、先に同じ変換をかけます）。
  const highlightEnglish = (value = "", cardPhrases = []) => {
    const html = escapeHtml(value);
    const phrases = cardPhrases.filter(Boolean).map((phrase) => escapeRegExp(escapeHtml(phrase))).sort((a, b) => b.length - a.length);
    return phrases.length ? html.replace(new RegExp(`(${phrases.join("|")})`, "gi"), '<strong class="key-phrase">$1</strong>') : html;
  };
    const showToast = (message) => {
    toast.textContent = message;
    toast.classList.add("show");
    window.clearTimeout(showToast.timeout);
    showToast.timeout = window.setTimeout(() => toast.classList.remove("show"), 2400);
  };

  function readSpeechSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SPEECH_KEY) || "{}");
      const rate = Number(saved.rate);
      return { voiceName: typeof saved.voiceName === "string" ? saved.voiceName : "", japaneseVoiceName: typeof saved.japaneseVoiceName === "string" ? saved.japaneseVoiceName : "", rate: rate >= 0.65 && rate <= 1.3 ? rate : 0.78, autoPlay: saved.autoPlay === true, listenMode: LISTEN_MODES[saved.listenMode] ? saved.listenMode : saved.listenJapanese === true ? "ja" : "en", listenLoop: saved.listenLoop !== false };
    } catch (_) {
      return { voiceName: "", japaneseVoiceName: "", rate: 0.78, autoPlay: false, listenMode: "en", listenLoop: true };
    }
  }

  function readFontSize() {
    const saved = localStorage.getItem(FONT_SIZE_KEY);
    return ["normal", "large", "xlarge", "xxlarge"].includes(saved) ? saved : "normal";
  }

  function applyFontSize(size) {
    const value = ["normal", "large", "xlarge", "xxlarge"].includes(size) ? size : "normal";
    document.body.dataset.fontSize = value;
    const select = document.getElementById("font-size");
    if (select) select.value = value;
  }

  function getEnglishVoices() {
    if (!("speechSynthesis" in window)) return [];
    const seen = new Set();
    return window.speechSynthesis.getVoices().filter((voice) => /^en[-_]/i.test(voice.lang)).filter((voice) => {
      const key = `${voice.name}|${voice.lang}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function voiceScore(voice) {
    const name = voice.name.toLowerCase();
    let score = voice.localService ? 20 : 0;
    if (/en[-_]us/i.test(voice.lang)) score += 8;
    if (/samantha|ava|alex|daniel|karen|moira|jenny|aria|guy|google us english|google uk english/i.test(name)) score += 12;
    if (/compact|novelty|whisper|festival/i.test(name)) score -= 8;
    return score;
  }

  function chooseEnglishVoice(voices = getEnglishVoices()) {
    if (speechSettings.voiceName) {
      const selected = voices.find((voice) => voice.name === speechSettings.voiceName);
      if (selected) return selected;
    }
    return [...voices].sort((a, b) => voiceScore(b) - voiceScore(a))[0] || null;
  }

  function getJapaneseVoices() {
    if (!("speechSynthesis" in window)) return [];
    return window.speechSynthesis.getVoices().filter((voice) => /^ja[-_]/i.test(voice.lang));
  }

  function isFemaleJapaneseVoice(voice) {
    return /kyoko|nanami|haruka|sayaka|ayumi|sakura|ichika|hana|mizuki|google japanese|google 日本語|microsoft (haruka|nanami|sayaka|ayumi)/i.test(voice.name);
  }

  function isLikelyMaleJapaneseVoice(voice) {
    return /otoya|ichiro|keita|daichi|takumi|\bmale\b|男性/i.test(voice.name);
  }

  function preferredJapaneseVoices(voices = getJapaneseVoices()) {
    const femaleVoices = voices.filter(isFemaleJapaneseVoice);
    if (femaleVoices.length) return femaleVoices;
    return voices.filter((voice) => !isLikelyMaleJapaneseVoice(voice));
  }

  function japaneseVoiceScore(voice) {
    let score = voice.localService ? 20 : 0;
    if (/ja[-_]jp/i.test(voice.lang)) score += 8;
    if (isFemaleJapaneseVoice(voice)) score += 100;
    if (/natural|premium|enhanced/i.test(voice.name)) score += 8;
    return score;
  }

  function chooseJapaneseVoice(voices = getJapaneseVoices()) {
    const candidates = preferredJapaneseVoices(voices);
    if (speechSettings.japaneseVoiceName) {
      const selected = candidates.find((voice) => voice.name === speechSettings.japaneseVoiceName);
      if (selected) return selected;
    }
    return [...candidates].sort((a, b) => japaneseVoiceScore(b) - japaneseVoiceScore(a))[0] || null;
  }

  function refreshVoiceOptions() {
    const englishSelect = document.getElementById("voice-select");
    const japaneseSelect = document.getElementById("japanese-voice-select");
    const englishStatus = document.getElementById("voice-status");
    const japaneseStatus = document.getElementById("japanese-voice-status");
    const englishVoices = getEnglishVoices();
    if (englishSelect) {
      englishSelect.innerHTML = `<option value="">自動選択（おすすめ）</option>${englishVoices.map((voice) => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} (${escapeHtml(voice.lang)})</option>`).join("")}`;
      englishSelect.value = speechSettings.voiceName;
    }
    const japaneseVoices = preferredJapaneseVoices();
    if (japaneseSelect) {
      japaneseSelect.innerHTML = `<option value="">自動選択（おすすめ）</option>${japaneseVoices.map((voice) => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} (${escapeHtml(voice.lang)})</option>`).join("")}`;
      japaneseSelect.value = speechSettings.japaneseVoiceName;
    }
    ["speech-rate", "listen-rate"].forEach((id) => { const select = document.getElementById(id); if (select) select.value = nearestSpeedValue(speechSettings.rate); });
    const loopBox = document.getElementById("listen-loop");
    if (loopBox) loopBox.checked = speechSettings.listenLoop;
    const modeSelect = document.getElementById("listen-mode");
    if (modeSelect) modeSelect.value = speechSettings.listenMode;
    const orderNote = document.getElementById("listen-order");
    if (orderNote) orderNote.textContent = `流れる順番：${LISTEN_MODES[speechSettings.listenMode].order}`;
    const autoPlayToggle = document.getElementById("auto-play");
    if (autoPlayToggle) autoPlayToggle.checked = speechSettings.autoPlay;
    const chosenEnglish = chooseEnglishVoice(englishVoices);
    const chosenJapanese = chooseJapaneseVoice();
    if (englishStatus) englishStatus.textContent = chosenEnglish ? `使用中の英語音声: ${chosenEnglish.name}` : "端末の英語音声を読み込み中...";
    if (japaneseStatus) japaneseStatus.textContent = chosenJapanese ? `使用中の日本語音声: ${chosenJapanese.name}` : "日本語音声が見つかりません。端末の設定で日本語の読み上げ音声を追加してください。";
  }

  function saveSpeechSettings() {
    localStorage.setItem(SPEECH_KEY, JSON.stringify(speechSettings));
    refreshVoiceOptions();
  }

  function nearestSpeedValue(rate) {
    return SPEED_OPTIONS.reduce((best, option) => Math.abs(Number(option.value) - rate) < Math.abs(Number(best.value) - rate) ? option : best, SPEED_OPTIONS[0]).value;
  }



  function updateSpeechControls(block, playing) {
    if (!block) return;
    const playButton = block.querySelector(".speech-play-button");
    const translationPlayButton = block.querySelector(".translation-speak-button");
    const stopButton = block.querySelector(".speech-stop-button");
    if (playButton) {
      const englishPlaying = playing && activeSpeechMode === "english";
      playButton.classList.toggle("is-playing", englishPlaying);
      playButton.innerHTML = `<span>${englishPlaying ? "❚❚" : "◉"}</span> ${englishPlaying ? "再生中..." : playButton.dataset.label}`;
    }
    if (translationPlayButton) {
      const japanesePlaying = playing && activeSpeechMode === "japanese";
      translationPlayButton.classList.toggle("is-playing", japanesePlaying);
      translationPlayButton.innerHTML = `<span>${japanesePlaying ? "❚❚" : "◉"}</span> ${japanesePlaying ? "再生中..." : translationPlayButton.dataset.label}`;
    }
    if (stopButton) stopButton.disabled = !playing;
  }

  function clearSpeechWatchdog() {
    if (speechWatchdog) {
      window.clearTimeout(speechWatchdog);
      speechWatchdog = null;
    }
  }

  function stopSpeech() {
    speechRun += 1;
    clearSpeechWatchdog();
    if (speechStartTimer) {
      window.clearTimeout(speechStartTimer);
      speechStartTimer = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    stopClip?.();
    if (activeSpeechBlock) updateSpeechControls(activeSpeechBlock, false);
    activeSpeechBlock = null;
  }

  function navigate(screenId, options = {}) {
    stopSpeech();
    if (screenId !== "listen-screen" && currentScreen === "listen-screen") { listen.playing = false; trackPlayer.pause(); releaseScreen(); updateMediaSession(); }
    currentScreen = screenId;
    screens.forEach((screen) => screen.classList.toggle("active", screen.id === screenId));
    document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.go === screenId || (button.dataset.go === "library-screen" && ["practice-screen", "editor-screen"].includes(screenId) && deck.back === "library-screen")));
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (screenId === "library-screen") renderLibrary(options.filter || currentFilter);
    if (screenId === "practice-screen" && options.mode === "daily") startDailyPractice();
    if (screenId === "home-screen") renderStats();
  }

  function renderStats() {
    const progress = readProgress();
    const cards = getCards();
    document.getElementById("content-count").textContent = `${cards.filter((card) => hasMark(card.id, "done")).length}/${cards.length}`;
    document.getElementById("session-count").textContent = progress.sessions;
    document.getElementById("streak-count").textContent = progress.streak;
    renderResumeButton();
  }

  function readProgress() {
    try {
      return { sessions: 0, streak: 0, lastDate: "", ...JSON.parse(localStorage.getItem(PROGRESS_KEY) || "{}") };
    } catch (_) {
      return { sessions: 0, streak: 0, lastDate: "" };
    }
  }

  function recordSession() {
    const progress = readProgress();
    const today = new Date().toISOString().slice(0, 10);
    const previous = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    if (progress.lastDate !== today) progress.streak = progress.lastDate === previous ? progress.streak + 1 : 1;
    progress.lastDate = today;
    progress.sessions += 1;
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
    renderStats();
  }

  // カテゴリの絞り込みボタンと、追加フォームの選択肢を content.js の CATEGORIES から作ります。
  function renderCategoryControls() {
    const chips = [["All", "すべて"], ...getCategories().map((category) => [category, category])];
    document.getElementById("filter-row").innerHTML = chips.map(([value, label]) => `<button class="filter-chip" data-filter="${escapeHtml(value)}" role="tab">${escapeHtml(label)}</button>`).join("");
    const select = document.querySelector('#editor-form select[name="category"]');
    if (select) select.innerHTML = getCategories().map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");
  }

  function renderStatusControls() {
    const cards = getCards().filter((card) => currentFilter === "All" || card.category === currentFilter);
    document.getElementById("status-row").innerHTML = STATUS_FILTERS.map((item) => `<button class="filter-chip${item.value === currentStatus ? " selected" : ""}" data-status="${item.value}" role="tab">${escapeHtml(item.label)} ${cards.filter(item.test).length}</button>`).join("");
  }

  function markBadgesMarkup(card) {
    return `${hasMark(card.id, "fav") ? '<span class="tag mark-tag fav">★</span>' : ""}${hasMark(card.id, "done") ? '<span class="tag mark-tag done">✓ 覚えた</span>' : ""}`;
  }

  // 詳細画面と練習画面に出す「★お気に入り」「✓覚えた」ボタン
  function markButtonsMarkup(card) {
    return `<div class="mark-row"><button class="mark-button fav${hasMark(card.id, "fav") ? " on" : ""}" type="button" data-mark="fav" data-card-id="${escapeHtml(card.id)}" aria-pressed="${hasMark(card.id, "fav")}">★ お気に入り</button><button class="mark-button done${hasMark(card.id, "done") ? " on" : ""}" type="button" data-mark="done" data-card-id="${escapeHtml(card.id)}" aria-pressed="${hasMark(card.id, "done")}">✓ 覚えた</button></div>`;
  }

  function bindMarkButtons(container) {
    container.querySelectorAll(".mark-button").forEach((button) => button.addEventListener("click", () => {
      const on = toggleMark(button.dataset.cardId, button.dataset.mark);
      button.classList.toggle("on", on);
      button.setAttribute("aria-pressed", String(on));
      renderStats();
      showToast(button.dataset.mark === "fav" ? (on ? "お気に入りに追加しました" : "お気に入りから外しました") : (on ? "「覚えた」にしました" : "「未」に戻しました"));
    }));
  }

  function renderLibrary(filter = currentFilter, status = currentStatus) {
    currentFilter = filter;
    currentStatus = status;
    document.querySelectorAll("#filter-row .filter-chip").forEach((chip) => chip.classList.toggle("selected", chip.dataset.filter === filter));
    renderStatusControls();
    const list = document.getElementById("card-list");
    const empty = document.getElementById("library-empty");
    const cards = getCards().filter((card) => (filter === "All" || card.category === filter) && matchesStatus(card, status));
    libraryCards = cards;
    document.getElementById("library-play-button").hidden = cards.length === 0;
    document.getElementById("library-listen-button").hidden = cards.length === 0;
    list.innerHTML = cards.map((card) => {
      const hasAnswer = Boolean(card.answer);
      return `<button class="library-card" data-card-id="${escapeHtml(card.id)}"><div class="card-meta"><span class="tag">${escapeHtml(card.category)}</span><span class="tag lp">相手：${escapeHtml(card.partner || "—")}</span>${markBadgesMarkup(card)}</div><h3><span class="card-no">${card.no}</span>${escapeHtml(card.title)}</h3><p>${escapeHtml(card.question)}</p><div class="card-footer"><span>${hasAnswer ? "返答例あり" : "返答例を追加できます"}</span><strong>練習する&nbsp;›</strong></div></button>`;
    }).join("");
    empty.hidden = cards.length !== 0;
    const hasAnyCard = getCards().length !== 0;
    empty.querySelector("h3").textContent = hasAnyCard ? "当てはまるカードがありません" : "まだカードがありません";
    empty.querySelector("p").textContent = hasAnyCard ? "上の絞り込みを変えてみてください。" : "「＋追加」から自分の会話カードを登録できます。";
    list.querySelectorAll("[data-card-id]").forEach((button, index) => button.addEventListener("click", () => openDeck(libraryCards, index, "カード一覧", "library-screen")));
  }

  function notesMarkup(card) {
    const rows = [["場面", card.scene], ["コツ", card.tip]].filter((row) => row[1]);
    if (!rows.length) return "";
    return `<div class="star-grid">${rows.map(([label, value]) => `<div class="star-row"><span class="star-label">${label}</span><p>${escapeHtml(value)}</p></div>`).join("")}</div>`;
  }

  function splitSpeechChunks(text, language) {
    const normalized = String(text).replace(/\s+/g, " ").trim();
    if (language === "japanese") return normalized.match(/[^。！？!?]+[。！？!?]+|[^。！？!?]+$/g)?.map((chunk) => chunk.trim()).filter(Boolean) || [normalized];
    const fragments = normalized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
    const sentences = [];
    for (const raw of fragments) {
      const fragment = raw.trim();
      if (!fragment) continue;
      const previous = sentences[sentences.length - 1] || "";
      const continuesAbbreviation = /\b(?:Mr|Mrs|Ms|Dr|Prof|Inc|Ltd|Co|vs|etc|e\.g|i\.e)$/i.test(previous) || /(?:[A-Z]\.){2,}$/.test(previous);
      const continuesDecimal = /\d\.$/.test(previous) && /^\d/.test(fragment);
      if (previous && (continuesAbbreviation || continuesDecimal)) sentences[sentences.length - 1] = `${previous} ${fragment}`;
      else sentences.push(fragment);
    }
    return sentences.length ? sentences : [normalized];
  }

  function finishSpeech(run, block) {
    if (run !== speechRun) return;
    clearSpeechWatchdog();
    updateSpeechControls(block, false);
    activeSpeechBlock = null;
  }

  function playWithBrowserSpeech(text, block, language, run) {
    if (!("speechSynthesis" in window)) {
      finishSpeech(run, block);
      return showToast("このブラウザは音声再生に対応していません");
    }
    const isJapanese = language === "japanese";
    const voice = isJapanese ? chooseJapaneseVoice() : chooseEnglishVoice();
    if (isJapanese && !voice) {
      finishSpeech(run, block);
      return showToast("日本語の読み上げ音声が見つかりません。端末の設定で追加してください");
    }
    const chunks = splitSpeechChunks(text, language);
    let index = 0;
    const playNext = () => {
      if (run !== speechRun) return;
      if (index >= chunks.length) return finishSpeech(run, block);
      const utterance = new SpeechSynthesisUtterance(chunks[index++]);
      utterance.voice = voice;
      utterance.lang = voice?.lang || (isJapanese ? "ja-JP" : "en-US");
      utterance.rate = speechSettings.rate;
      utterance.pitch = 1;
      utterance.volume = 1;
      const pause = 90;
      clearSpeechWatchdog();
      const estimatedDuration = Math.max(12_000, Math.min(180_000, Math.ceil((chunks[index - 1].length / Math.max(speechSettings.rate, 0.65)) * (isJapanese ? 220 : 130) + pause + 8_000)));
      speechWatchdog = window.setTimeout(() => {
        if (run !== speechRun) return;
        window.speechSynthesis.cancel();
        finishSpeech(run, block);
        showToast("端末音声が停止したため、再生を終了しました。もう一度再生できます。");
      }, estimatedDuration);
      utterance.onend = () => {
        clearSpeechWatchdog();
        window.setTimeout(playNext, pause);
      };
      utterance.onerror = () => {
        if (run === speechRun) {
          finishSpeech(run, block);
          showToast("音声を再生できませんでした");
        }
      };
      window.speechSynthesis.speak(utterance);
    };
    // Some browsers clip the beginning when speak() is called immediately
    // after cancel(). Give the speech engine a moment to become ready.
    speechStartTimer = window.setTimeout(() => {
      speechStartTimer = null;
      if (run !== speechRun) return;
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      playNext();
    }, 260);
  }

  // ── 録音ファイル（MP3）の再生 ─────────────────────
  // tools/generate_audio.py で作った音声があるカードは、それを再生します。
  // （出だしが欠けず、連続ヒヤリングでは画面を消しても続けて聞けます）
  // 音声がないカード（自分で追加したカードなど）は、端末の読み上げ音声で再生します。
  const AUDIO_CACHE = "dc-english-audio-v2"; // 音声を作り直したら番号を上げる（端末の古い音声を捨てます）
  if ("caches" in window) caches.keys().then((keys) => keys.filter((key) => key.startsWith("dc-english-audio-") && key !== AUDIO_CACHE).forEach((key) => caches.delete(key))).catch(() => {});
  const AUDIO_FIELDS = { q: "question", a: "answer", qja: "questionJa", aja: "answerJa" };
  const SILENCE_SECONDS = [1, 2, 3, 5, 8];
  const audioFiles = new Set(window.AUDIO_FILES || []);
  const hasAudioFiles = () => audioFiles.size > 0;
  const player = new Audio();
  player.preload = "auto";
  let playerUrl = "";
  let stopClip = null;

  // 文章から番号（ハッシュ）を計算します。tools/generate_audio.py の text_hash と同じ計算です。
  function textHash(text) {
    let value = 0x811c9dc5;
    for (const char of text) {
      value ^= char.codePointAt(0);
      value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, "0");
  }

  // カードの文章に合う音声ファイルがあれば、その場所を返します（文章を直して音声が古い場合は使いません）。
  function clipFile(card, part) {
    const text = String(card?.[AUDIO_FIELDS[part]] || "").trim();
    if (!text) return "";
    const name = `${card.id}-${part}-${textHash(text)}.mp3`;
    return audioFiles.has(name) ? `audio/${name}` : "";
  }

  const silenceFile = (seconds) => `audio/silence-${SILENCE_SECONDS.includes(seconds) ? seconds : 1}.mp3`;

  // 一度再生した音声は端末に保存し、次からはそこから読み出します（圏外でも再生できます）。
  async function clipSource(path) {
    try {
      const cache = await caches.open(AUDIO_CACHE);
      let response = await cache.match(path);
      if (!response) {
        response = await fetch(path);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        await cache.put(path, response.clone());
      }
      return URL.createObjectURL(await response.blob());
    } catch (_) {
      return path;
    }
  }

  // ボタンを押した瞬間に無音を鳴らして、そのあとの自動再生を端末に許可させます（iPhoneの再生制限への対策）。
  function unlockPlayer() {
    if (!hasAudioFiles() || !player.paused) return;
    player.src = silenceFile(1);
    player.play().catch(() => {});
  }

  async function playClip(path, run) {
    const source = await clipSource(path);
    if (run !== speechRun) return;
    await new Promise((resolve, reject) => {
      let watchdog = null;
      let retried = false;
      // 終わりの合図が来ないまま止まった場合でも、見切りをつけて先へ進めるようにします。
      const arm = (milliseconds) => {
        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => done(new Error("stalled")), milliseconds);
      };
      const done = (error) => {
        window.clearTimeout(watchdog);
        player.onended = null;
        player.onerror = null;
        player.onloadedmetadata = null;
        player.onplaying = null;
        player.onpause = null;
        stopClip = null;
        if (error) reject(error);
        else resolve();
      };
      stopClip = () => { done(); player.pause(); };
      player.onended = () => done();
      player.onerror = () => done(new Error("audio"));
      player.onloadedmetadata = () => {
        player.playbackRate = speechSettings.rate;
        if (Number.isFinite(player.duration)) arm((player.duration / speechSettings.rate) * 1000 + 4000);
      };
      player.onplaying = () => {
        // iPhoneが端末の読み上げなど別の音に切り替えて、再生を勝手に一時停止させることがあります。
        // その場合は1回だけ再開を試み、だめなら止まったことにして次へ進みます。
        player.onpause = () => {
          if (player.ended) return;
          if (retried) return done(new Error("interrupted"));
          retried = true;
          player.play().catch((error) => done(error));
        };
      };
      if (playerUrl.startsWith("blob:")) URL.revokeObjectURL(playerUrl);
      playerUrl = source;
      player.src = source;
      player.preservesPitch = true;
      player.webkitPreservesPitch = true;
      player.defaultPlaybackRate = speechSettings.rate;
      player.playbackRate = speechSettings.rate;
      arm(15000);
      player.play().catch((error) => done(error));
    });
  }

  function speak(text, block = null, language = "english", clip = "") {
    if (!String(text).trim()) return showToast("音読する文章がありません");
    stopSpeech();
    const run = speechRun;
    activeSpeechBlock = block;
    activeSpeechMode = language;
    updateSpeechControls(block, true);
    if (!clip) return playWithBrowserSpeech(text, block, language, run);
    unlockPlayer();
    playClip(clip, run).then(() => finishSpeech(run, block)).catch(() => {
      if (run === speechRun) playWithBrowserSpeech(text, block, language, run);
    });
  }

  // 全カードの音声を端末に保存します（地下や圏外でも聞けるように）。
  async function downloadAllAudio() {
    const button = document.getElementById("download-audio-button");
    const paths = [...[...audioFiles].map((name) => `audio/${name}`), ...SILENCE_SECONDS.map(silenceFile)];
    if (!paths.length || !("caches" in window)) return showToast("保存できる音声がありません");
    button.disabled = true;
    const cache = await caches.open(AUDIO_CACHE);
    let done = 0;
    let failed = 0;
    const worker = async () => {
      while (paths.length) {
        const path = paths.shift();
        try {
          if (!(await cache.match(path))) {
            const response = await fetch(path);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await cache.put(path, response);
          }
        } catch (_) {
          failed += 1;
        }
        done += 1;
        button.textContent = `保存中… ${done} / ${done + paths.length}`;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    button.disabled = false;
    button.textContent = "↓ 音声を端末に保存（圏外対策）";
    showToast(failed ? `${failed}件を保存できませんでした。通信を確認してもう一度お試しください` : "すべての音声を端末に保存しました");
  }

  // 再生ボタン・停止・日本語訳を1行にまとめた、短い文向けの音声ブロック
  function speechBlockMarkup(id, label, translation) {
    const japanese = translation || "日本語訳が未入力です。";
    return `<div class="speech-block" data-speech-block="${escapeHtml(id)}"><div class="speech-row"><button class="audio-button speech-play-button" type="button" data-label="${escapeHtml(label)}"><span>◉</span> ${escapeHtml(label)}</button><button class="speech-stop-button" type="button" disabled aria-label="停止">■</button><button class="translation-button" type="button" aria-expanded="false">訳</button></div><div class="translation-panel" hidden><p>${escapeHtml(japanese)}</p><button class="translation-speak-button" type="button" data-label="日本語を聞く" ${translation ? "" : "disabled"}><span>◉</span> 日本語を聞く</button></div></div>`;
  }

  function bindSpeechBlock(block, text, card, part) {
    if (!block) return;
    block.querySelector(".speech-play-button")?.addEventListener("click", () => speak(text, block, "english", clipFile(card, part)));
    block.querySelector(".translation-speak-button")?.addEventListener("click", () => speak(block.querySelector(".translation-panel p")?.textContent || "", block, "japanese", clipFile(card, `${part}ja`)));
    block.querySelector(".speech-stop-button")?.addEventListener("click", stopSpeech);
    block.querySelector(".translation-button")?.addEventListener("click", (event) => {
      const panel = block.querySelector(".translation-panel");
      panel.hidden = !panel.hidden;
      event.currentTarget.classList.toggle("on", !panel.hidden);
      event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
    });
  }

  // カード1枚を表示します。一覧から開いても「今日の練習」でも、同じ画面で前後に移動できます。
  function renderDeckCard() {
    const card = deck.cards[deck.index];
    if (!card) return;
    const total = deck.cards.length;
    const isLast = deck.index === total - 1;
    document.getElementById("practice-title").textContent = deck.title;
    document.getElementById("practice-back").dataset.go = deck.back;
    document.getElementById("session-progress").textContent = `${deck.index + 1} / ${total}`;
    document.getElementById("progress-fill").style.width = `${((deck.index + 1) / total) * 100}%`;
    document.getElementById("delete-card-button").hidden = !getCustomCards().some((item) => item.id === card.id);
    document.getElementById("deck-prev").disabled = deck.index === 0;
    document.getElementById("deck-next").innerHTML = isLast ? "完了 ✓" : "次へ <span>›</span>";
    const more = [notesMarkup(card), card.followUps?.length ? `<p class="more-label">このあと続きそうなひとこと</p><ul class="followup-list">${card.followUps.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>` : ""].join("");
    const view = document.getElementById("practice-card");
    view.innerHTML = `<div class="question-label">${card.no} · ${escapeHtml(card.category)} · 相手：${escapeHtml(card.partner || "—")}</div><p class="practice-title">${escapeHtml(card.title)}</p><h3 class="practice-question">${escapeHtml(card.question)}</h3>${speechBlockMarkup("deck-question", "相手のセリフを聞く", card.questionJa)}${card.answer ? `<div class="answer-box"><h3>あなたの返答例</h3><p>${highlightEnglish(card.answer, card.keyPhrases)}</p>${speechBlockMarkup("deck-answer", "返答例を聞く", card.answerJa)}</div>` : ""}${markButtonsMarkup(card)}${more ? `<details class="card-more"><summary>場面・コツ・続きのひとこと</summary>${more}</details>` : ""}`;
    bindMarkButtons(view);
    bindSpeechBlock(view.querySelector('[data-speech-block="deck-question"]'), card.question, card, "q");
    bindSpeechBlock(view.querySelector('[data-speech-block="deck-answer"]'), card.answer, card, "a");
    appendSavedAudio(view, card.id);
    if (speechSettings.autoPlay) speak(card.question, view.querySelector('[data-speech-block="deck-question"]'), "english", clipFile(card, "q"));
  }

  function openDeck(cards, index, title, back) {
    if (!cards.length) return;
    deck = { cards: [...cards], index, title, back };
    navigate("practice-screen");
    renderDeckCard();
    recordSession();
  }

  function startDailyPractice() {
    const cards = getCards();
    if (!cards.length) return;
    // 「今日の練習」は、まだ「覚えた」にしていないカードから優先して選びます。
    const shuffle = (list) => [...list].sort(() => Math.random() - 0.5);
    const todo = shuffle(cards.filter((card) => !hasMark(card.id, "done")));
    const done = shuffle(cards.filter((card) => hasMark(card.id, "done")));
    deck = { cards: [...todo, ...done].slice(0, Math.min(PRACTICE_SIZE, cards.length)), index: 0, title: "今日の練習", back: "home-screen" };
    renderDeckCard();
    recordSession();
  }

  function moveDeck(step) {
    const next = deck.index + step;
    if (next < 0) return;
    if (next >= deck.cards.length) {
      showToast(deck.back === "home-screen" ? "今日の練習が完了しました" : "最後のカードまで練習しました");
      navigate(deck.back);
      return;
    }
    stopSpeech();
    deck.index = next;
    renderDeckCard();
    window.scrollTo({ top: 0 });
  }

  // ── 連続ヒヤリング ─────────────────────────────
  // カードを「相手のセリフ → 考える時間 → 返答例（→ 日本語訳）」の順に、操作なしで流し続けます。

  // 1つの文章を読み上げ、終わったら次へ進むための待ち合わせ（Promise）を返します。
  function speakOnce(text, language, run) {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window) || !String(text).trim()) return resolve();
      const isJapanese = language === "japanese";
      const voice = isJapanese ? chooseJapaneseVoice() : chooseEnglishVoice();
      const chunks = splitSpeechChunks(text, language);
      let index = 0;
      const next = () => {
        if (run !== speechRun || index >= chunks.length) return resolve();
        const chunk = chunks[index++];
        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.voice = voice;
        utterance.lang = voice?.lang || (isJapanese ? "ja-JP" : "en-US");
        utterance.rate = speechSettings.rate;
        let finished = false;
        // 端末によっては終了の合図が来ないことがあるため、長すぎる場合は自動で次へ進みます。
        const guard = window.setTimeout(() => finish(), Math.max(8000, (chunk.length * (isJapanese ? 260 : 150)) / speechSettings.rate + 4000));
        function finish() {
          if (finished) return;
          finished = true;
          window.clearTimeout(guard);
          window.setTimeout(next, 150);
        }
        utterance.onend = finish;
        utterance.onerror = finish;
        window.speechSynthesis.speak(utterance);
      };
      next();
    });
  }

  const waitFor = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

  // 録音済みのカードは、全カードを1本につなげた音声（tools/generate_audio.py が作るトラック）を流し続け、
  // カードの切り替え・飛ばし・再開は「再生位置を動かす」だけで行います。
  // 新しく鳴らし始める動作がないので、iPhoneに止められず、画面を消しても音楽のように流れ続けます。
  const trackPlayer = new Audio();
  trackPlayer.preload = "auto";
  trackPlayer.preservesPitch = true;
  trackPlayer.webkitPreservesPitch = true;
  const listenTrack = () => window.AUDIO_TRACKS?.[speechSettings.listenMode] || null;
  const segmentOf = (card) => listenTrack()?.cards.find((segment) => segment.id === card?.id) || null;

  function seekTrack(seconds) {
    if (trackPlayer.readyState >= 1) trackPlayer.currentTime = seconds;
    else trackPlayer.addEventListener("loadedmetadata", () => { trackPlayer.currentTime = seconds; }, { once: true });
  }

  function listenCardChanged() {
    listen.part = "";
    saveListenPosition();
    updateMediaSession();
    renderListenCard();
  }

  function finishListening() {
    listen.playing = false;
    if (listen.mode === "track") trackPlayer.pause();
    releaseScreen();
    updateMediaSession();
    clearListenPosition();
    renderListenCard();
    showToast("最後のカードまで聞き終わりました");
  }

  // 再生位置に合わせて、今のカード・今読んでいる部分を画面に反映し、カードの区切りで次のカードへ位置を動かします。
  function syncTrack() {
    if (listen.mode !== "track" || !listen.playing || trackPlayer.seeking) return;
    const time = trackPlayer.currentTime;
    const current = segmentOf(listen.cards[listen.index]);
    if (!current || time < current.start - 0.3) return;
    if (time < current.end - 0.25) {
      const part = current.parts.find(([, begin, end]) => time >= begin && time < end)?.[0] || "";
      if (part !== listen.part) {
        listen.part = part;
        renderListenCard(part);
      }
      return;
    }
    // 今のカードが終わった → 並びの中の次のカードへ（そのまま続いていれば位置は動かしません）
    let next = listen.cards.findIndex((card, index) => {
      const segment = segmentOf(card);
      return index > listen.index && segment && time >= segment.start - 0.3 && time < segment.end - 0.25;
    });
    if (next < 0) {
      next = listen.cards.findIndex((card, index) => index > listen.index && (segmentOf(card)?.start ?? -1) >= time - 0.3);
      if (next < 0) {
        if (!speechSettings.listenLoop) return finishListening();
        next = 0;
      }
      seekTrack(segmentOf(listen.cards[next]).start);
    }
    listen.index = next;
    listenCardChanged();
  }
  trackPlayer.addEventListener("timeupdate", syncTrack);
  // 読み込み直後に速度が元に戻る端末があるため、読み込みのたびに速度を設定し直します。
  trackPlayer.addEventListener("loadedmetadata", () => { trackPlayer.playbackRate = speechSettings.rate; });
  trackPlayer.addEventListener("ended", () => {
    if (listen.mode !== "track" || !listen.playing) return;
    if (!speechSettings.listenLoop) return finishListening();
    listen.index = 0;
    seekTrack(segmentOf(listen.cards[0]).start);
    trackPlayer.play().catch(() => finishListening());
    listenCardChanged();
  });
  // イヤホンが外れたときなど、iPhoneが自分で一時停止した場合も画面の表示を合わせます。
  // 音声ファイルが読み込めなかったとき（ファイルが見つからない等）も、同じ立て直しを行います。
  trackPlayer.addEventListener("error", () => {
    if (listen.mode === "track" && listen.playing) recoverFromTrackFailure(trackPlayer.error);
  });

  // 連続ヒヤリング用の音声は毎日作り直され、古いファイルはやがて消えます。
  // 開いたままの画面が古いファイルを探して失敗した場合は、最新の内容に読み込み直します。
  // 聞いていた場所は保存済みなので、読み込み直したあと「続きから聞く」で再開できます。
  let recovering = false;
  async function recoverFromTrackFailure(error) {
    listen.playing = false;
    renderListenCard();
    updateMediaSession();
    if (recovering) return;
    recovering = true;
    const current = listenTrack()?.file || "";
    let changed = false;
    try {
      const latest = await (await fetch("audio-tracks.js", { cache: "no-store" })).text();
      changed = Boolean(current) && !latest.includes(current);
    } catch (_) { /* 通信できないときは判断できません */ }
    recovering = false;
    if (changed) {
      saveListenPosition();
      try { sessionStorage.setItem(RELOAD_NOTICE_KEY, "1"); } catch (_) { /* 保存できなくても読み込み直します */ }
      location.reload();
      return;
    }
    const kind = error?.name || (error?.code ? `コード${error.code}` : "不明");
    showToast(`再生できませんでした（${kind}）。電波の良い場所で、もう一度「▶ 再生」を押してください`);
  }

  trackPlayer.addEventListener("pause", () => {
    if (listen.mode !== "track" || !listen.playing || trackPlayer.ended) return;
    listen.playing = false;
    saveListenPosition();
    updateMediaSession();
    renderListenCard();
  });

  function playTrack() {
    const track = listenTrack();
    const segment = segmentOf(listen.cards[listen.index]);
    if (!track || !segment) return;
    const source = new URL(track.file, location.href).href;
    if (trackPlayer.src !== source) trackPlayer.src = source;
    const time = trackPlayer.currentTime;
    // 一時停止していたカードの途中からはそのまま再開し、それ以外はカードの頭から流します。
    if (trackPlayer.src !== source || time < segment.start || time >= segment.end) seekTrack(segment.start);
    trackPlayer.defaultPlaybackRate = speechSettings.rate;
    trackPlayer.playbackRate = speechSettings.rate;
    listen.playing = true;
    trackPlayer.play().catch((error) => recoverFromTrackFailure(error));
    updateMediaSession();
    renderListenCard();
  }

  // ── 録音がないカード（自分で追加したカードなど）だけの並びは、端末の読み上げで流します ──
  function listenSteps(card) {
    const mode = speechSettings.listenMode;
    const questionJa = card.questionJa && mode !== "en" ? [{ part: "questionJa", language: "japanese", text: card.questionJa }] : [];
    const answerJa = card.answerJa && mode !== "en" ? [{ part: "answerJa", language: "japanese", text: card.answerJa }] : [];
    const answer = card.answer ? [{ part: "think", wait: 3 }, { part: "answer", language: "english", text: card.answer }] : [];
    const question = [{ part: "question", language: "english", text: card.question }];
    if (mode === "reverse") return [...questionJa, ...question, ...(card.answer ? [...answerJa, ...answer] : [])];
    if (mode === "mix") return [...question, ...questionJa, ...(card.answer ? [answer[0], answer[1], ...answerJa] : [])];
    return [...question, ...answer, ...questionJa, ...answerJa];
  }

  async function runSpeechListen(run) {
    // 端末の読み上げは、止めた直後に始めると出だしが欠けやすいため、少し間を置きます。
    await waitFor(450);
    while (run === speechRun && listen.playing) {
      saveListenPosition();
      updateMediaSession();
      const steps = listenSteps(listen.cards[listen.index]);
      for (; listen.step < steps.length; listen.step += 1) {
        const step = steps[listen.step];
        renderListenCard(step.part);
        if (step.wait) await waitFor(step.wait * 1000);
        else await speakOnce(step.text, step.language, run);
        if (run !== speechRun) return;
      }
      renderListenCard();
      await waitFor(4000);
      if (run !== speechRun) return;
      listen.step = 0;
      if (listen.index + 1 < listen.cards.length) listen.index += 1;
      else if (speechSettings.listenLoop) listen.index = 0;
      else return finishListening();
    }
  }

  function renderListenCard(part = "") {
    const card = listen.cards[listen.index];
    if (!card) return;
    const total = listen.cards.length;
    document.getElementById("listen-back").dataset.go = listen.back;
    document.getElementById("listen-progress").textContent = `${listen.index + 1} / ${total}`;
    document.getElementById("listen-fill").style.width = `${((listen.index + 1) / total) * 100}%`;
    const toggle = document.getElementById("listen-toggle");
    toggle.innerHTML = listen.playing ? "❚❚ 一時停止" : "▶ 再生";
    toggle.classList.toggle("is-paused", !listen.playing);
    const line = (key, label, english, japanese) => `<div class="listen-line${part === key || part === `${key}Ja` ? " speaking" : ""}"><span class="listen-who">${label}</span><p>${escapeHtml(english)}</p>${japanese ? `<small>${escapeHtml(japanese)}</small>` : ""}</div>`;
    document.getElementById("listen-card").innerHTML = `<div class="question-label">${card.no} · ${escapeHtml(card.category)}</div><p class="practice-title">${escapeHtml(card.title)}</p>${line("question", `相手（${escapeHtml(card.partner || "—")}）`, card.question, card.questionJa)}<div class="listen-think${part === "think" ? " speaking" : ""}">…返答を考える時間…</div>${card.answer ? line("answer", "あなた", card.answer, card.answerJa) : ""}`;
  }

  function playListen() {
    stopSpeech();
    if (listen.mode === "track") return playTrack();
    // 端末の読み上げは少し後に始めるため、押した瞬間に無音の読み上げを1回入れて再生を許可させます（iPhone対策）。
    try {
      const primer = new SpeechSynthesisUtterance(" ");
      primer.volume = 0;
      window.speechSynthesis.speak(primer);
    } catch (_) { /* 読み上げ未対応の端末では何もしません */ }
    keepScreenOn(); // 端末の読み上げは画面が消えると止まるため、画面をつけたままにします
    listen.playing = true;
    updateMediaSession();
    runSpeechListen(speechRun);
  }

  // ロック画面やイヤホンのボタンに、今のカード名を出し、再生・一時停止・次へ・前へを効くようにします。
  function updateMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const card = listen.cards[listen.index];
    try {
      navigator.mediaSession.playbackState = listen.playing ? "playing" : "paused";
      if (card) navigator.mediaSession.metadata = new MediaMetadata({ title: `${card.no} ${card.title}`, artist: "DC English Coach", album: card.category });
    } catch (_) { /* 未対応の端末では何もしません */ }
  }

  function bindMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const actions = {
      play: () => { if (listen.cards.length && !listen.playing) playListen(); },
      pause: () => { if (listen.playing) pauseListen(); else stopSpeech(); },
      nexttrack: () => { if (listen.cards.length) skipListen(1); },
      previoustrack: () => { if (listen.cards.length) skipListen(-1); }
    };
    Object.entries(actions).forEach(([action, handler]) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch (_) { /* 未対応の操作は無視します */ }
    });
  }

  function pauseListen() {
    listen.playing = false;
    if (listen.mode === "track") trackPlayer.pause();
    stopSpeech();
    releaseScreen();
    updateMediaSession();
    saveListenPosition();
    renderListenCard();
  }

  // 録音済みのカードがあれば録音の1本で流し、録音がまだのカードは飛ばします。録音が1枚もなければ端末の読み上げで流します。
  function startListening(cards, back, index = 0, countAsSession = true) {
    if (!cards.length) return;
    const recorded = cards.filter((card) => segmentOf(card));
    const mode = recorded.length ? "track" : "speech";
    const list = mode === "track" ? recorded : cards;
    // 指定のカードが録音前なら、その次にある録音済みのカードから始めます
    const startId = cards.slice(Math.min(index, cards.length - 1)).find((card) => list.includes(card))?.id;
    const startIndex = Math.max(0, list.findIndex((card) => card.id === startId));
    navigate("listen-screen");
    listen = { cards: list, source: [...cards], index: startIndex, step: 0, part: "", playing: false, back, mode };
    if (mode === "track" && recorded.length < cards.length) showToast(`録音がまだの${cards.length - recorded.length}枚は飛ばして流します`);
    renderListenCard();
    playListen();
    if (countAsSession) recordSession();
  }

  function skipListen(step) {
    const total = listen.cards.length;
    listen.index = (listen.index + step + total) % total;
    listen.step = 0;
    if (listen.mode === "track") {
      seekTrack(segmentOf(listen.cards[listen.index]).start);
      listenCardChanged();
      return;
    }
    saveListenPosition();
    if (listen.playing) playListen();
    else renderListenCard();
  }

  // 「どの並びの、何枚目まで聞いたか」を端末に記録し、次回そのカードの頭から再開できるようにします。
  function saveListenPosition() {
    try {
      localStorage.setItem(LISTEN_KEY, JSON.stringify({ ids: listen.cards.map((card) => card.id), index: listen.index, back: listen.back }));
    } catch (_) { /* 保存できなくても再生は続けます */ }
  }

  function clearListenPosition() {
    localStorage.removeItem(LISTEN_KEY);
    renderResumeButton();
  }

  function readListenPosition() {
    try {
      const saved = JSON.parse(localStorage.getItem(LISTEN_KEY) || "null");
      if (!saved || !Array.isArray(saved.ids)) return null;
      const byId = new Map(getCards().map((card) => [card.id, card]));
      const currentId = saved.ids[saved.index];
      const cards = saved.ids.map((id) => byId.get(id)).filter(Boolean);
      if (!cards.length) return null;
      const index = Math.max(0, cards.findIndex((card) => card.id === currentId));
      return { cards, index, back: saved.back === "library-screen" ? "library-screen" : "home-screen" };
    } catch (_) {
      return null;
    }
  }

  function renderResumeButton() {
    const button = document.getElementById("home-resume-button");
    if (!button) return;
    const saved = readListenPosition();
    button.hidden = !saved;
    if (!saved) return;
    const card = saved.cards[saved.index];
    button.innerHTML = `<span class="button-icon">⏯</span><span class="resume-text">続きから聞く<small>${card.no} ${escapeHtml(card.title)}（${saved.index + 1} / ${saved.cards.length}）</small></span>`;
  }

  // 聞いている間は画面が自動で消えないようにします（対応している端末のみ）。
  async function keepScreenOn() {
    try {
      if ("wakeLock" in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => { wakeLock = null; });
      }
    } catch (_) { /* 未対応の端末では何もしません */ }
  }

  function releaseScreen() {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }

  // 誤タッチ防止の黒い画面。長押し（約1.5秒）で解除します。
  function bindScreenGuard() {
    const guard = document.getElementById("screen-guard");
    let timer = null;
    document.getElementById("listen-guard-button").addEventListener("click", () => { guard.hidden = false; });
    const cancel = () => { window.clearTimeout(timer); guard.classList.remove("holding"); };
    guard.addEventListener("pointerdown", () => {
      guard.classList.add("holding");
      timer = window.setTimeout(() => { guard.hidden = true; guard.classList.remove("holding"); }, 1500);
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach((name) => guard.addEventListener(name, cancel));
  }

  function bindListening() {
    document.getElementById("home-listen-button").addEventListener("click", () => {
      const cards = getCards();
      const todo = cards.filter((card) => !hasMark(card.id, "done"));
      startListening(todo.length ? todo : cards, "home-screen");
    });
    document.getElementById("library-listen-button").addEventListener("click", () => startListening(libraryCards, "library-screen"));
    document.getElementById("home-resume-button").addEventListener("click", () => {
      const saved = readListenPosition();
      if (saved) startListening(saved.cards, saved.back, saved.index);
    });
    document.getElementById("listen-toggle").addEventListener("click", () => (listen.playing ? pauseListen() : playListen()));
    document.getElementById("listen-prev").addEventListener("click", () => skipListen(-1));
    document.getElementById("listen-next").addEventListener("click", () => skipListen(1));
    document.getElementById("listen-rate").addEventListener("change", (event) => {
      speechSettings.rate = Number(event.target.value);
      trackPlayer.playbackRate = speechSettings.rate;
      saveSpeechSettings();
    });
    document.getElementById("listen-loop").addEventListener("change", (event) => { speechSettings.listenLoop = event.target.checked; saveSpeechSettings(); });
    // 聞き方（英語のみ／日本語訳をあとに／交互）ごとに別の1本なので、切り替えたら今のカードから聞き直します。
    document.getElementById("listen-mode").addEventListener("change", (event) => {
      speechSettings.listenMode = LISTEN_MODES[event.target.value] ? event.target.value : "en";
      saveSpeechSettings();
      if (currentScreen === "listen-screen" && listen.cards.length) {
        const current = listen.cards[listen.index];
        const wasPlaying = listen.playing;
        pauseListen();
        startListening(listen.source, listen.back, Math.max(0, listen.source.findIndex((card) => card.id === current.id)), false);
        if (!wasPlaying) pauseListen();
      }
    });
    // 画面が消えて再生が止まっていた場合は、画面を戻したときに今の部分から再開します。
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || currentScreen !== "listen-screen" || !listen.playing) return;
      if (listen.mode === "track") return syncTrack();
      if (!window.speechSynthesis?.speaking) playListen();
    });
    bindScreenGuard();
    bindMediaSession();
    document.getElementById("download-audio-button")?.addEventListener("click", downloadAllAudio);
  }

  // 左右にスワイプ（PCでは ← → キー）でも前後のカードに移動できます。
  function bindDeckGestures() {
    const area = document.getElementById("practice-card");
    let startX = 0;
    let startY = 0;
    area.addEventListener("touchstart", (event) => { startX = event.touches[0].clientX; startY = event.touches[0].clientY; }, { passive: true });
    area.addEventListener("touchend", (event) => {
      const dx = event.changedTouches[0].clientX - startX;
      const dy = event.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) moveDeck(dx < 0 ? 1 : -1);
    }, { passive: true });
    document.addEventListener("keydown", (event) => {
      if (currentScreen !== "practice-screen" || /input|textarea|select/i.test(event.target.tagName)) return;
      if (event.key === "ArrowRight") moveDeck(1);
      if (event.key === "ArrowLeft") moveDeck(-1);
    });
  }

  function saveCustomCard(card) {
    const custom = getCustomCards().filter((item) => item.id !== card.id);
    custom.push(card);
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
  }

  function saveFormCard(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name) => String(data.get(name) || "").trim();
    const card = { id: `custom-${Date.now()}`, title: text("title"), category: text("category"), partner: text("partner"), question: text("question"), questionJa: text("questionJa"), answer: text("answer"), answerJa: text("answerJa"), keyPhrases: [], scene: text("scene"), tip: text("tip"), followUps: text("followUps").split("\n").map((line) => line.trim()).filter(Boolean) };
    saveCustomCard(card);
    form.reset();
    renderStats();
    renderCategoryControls();
    showToast("カードを保存しました");
    navigate("library-screen");
  }

  function deleteSelectedCard() {
    const cardId = deck.cards[deck.index]?.id;
    if (!cardId || !getCustomCards().some((card) => card.id === cardId)) return;
    if (!window.confirm("この追加カードを削除しますか？")) return;
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(getCustomCards().filter((card) => card.id !== cardId)));
    renderCategoryControls();
    showToast("カードを削除しました");
    navigate("library-screen");
  }

  function openAudioDb() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return resolve(null);
      const request = indexedDB.open("aws-interview-coach-audio", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("recordings");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function saveRecording(cardId, blob) {
    const db = await openAudioDb();
    if (!db) return;
    await new Promise((resolve, reject) => { const tx = db.transaction("recordings", "readwrite"); tx.objectStore("recordings").put(blob, cardId); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  }

  async function getRecording(cardId) {
    const db = await openAudioDb();
    if (!db) return null;
    return new Promise((resolve, reject) => { const tx = db.transaction("recordings", "readonly"); const request = tx.objectStore("recordings").get(cardId); request.onsuccess = () => resolve(request.result || null); request.onerror = () => reject(request.error); });
  }

  async function appendSavedAudio(container, cardId) {
    try {
      const blob = await getRecording(cardId);
      if (!blob || !container.isConnected) return;
      const audio = document.createElement("audio");
      audio.controls = true;
      audio.className = "saved-audio";
      audio.src = URL.createObjectURL(blob);
      const label = document.createElement("p");
      label.className = "saved-audio-label";
      label.textContent = "あなたの録音";
      container.append(label, audio);
    } catch (_) { /* 録音再生は補助機能のため、失敗しても練習を続けられます。 */ }
  }

  async function openRecorder(cardId) {
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return showToast("このブラウザでは録音が使えません");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStream = stream;
      mediaRecorder = new MediaRecorder(stream);
      recordingChunks = [];
      recordingStartedAt = Date.now();
      document.getElementById("recording-modal").hidden = false;
      document.getElementById("recording-status").textContent = "話し終わったら「録音を終了」を押してください";
      document.getElementById("recording-timer").textContent = "00:00";
      recordingTimer = window.setInterval(() => {
        const seconds = Math.floor((Date.now() - recordingStartedAt) / 1000);
        document.getElementById("recording-timer").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
      }, 250);
      mediaRecorder.ondataavailable = (event) => { if (event.data.size) recordingChunks.push(event.data); };
      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        window.clearInterval(recordingTimer);
        const blob = new Blob(recordingChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        await saveRecording(cardId, blob);
        document.getElementById("recording-modal").hidden = true;
        showToast("録音を保存しました");
        if (currentScreen === "practice-screen") renderDeckCard();
      };
      mediaRecorder.start();
    } catch (error) {
      showToast(error.name === "NotAllowedError" ? "マイクの使用を許可してください" : "録音を開始できませんでした");
    }
  }

  function stopRecorder(cancel = false) {
    if (!mediaRecorder) return;
    if (cancel) { mediaRecorder.onstop = () => {}; mediaRecorder.stop(); recordingStream?.getTracks().forEach((track) => track.stop()); recordingStream = null; mediaRecorder = null; document.getElementById("recording-modal").hidden = true; window.clearInterval(recordingTimer); return; }
    mediaRecorder.stop();
    mediaRecorder = null;
  }

  function exportCards() {
    const data = JSON.stringify(getCustomCards(), null, 2);
    const blob = new Blob([data], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `aws-interview-coach-cards-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast("追加カードを書き出しました");
  }

  function importCards(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const cards = JSON.parse(reader.result);
        if (!Array.isArray(cards) || cards.some((card) => !card.id || !card.title || !card.question)) throw new Error("invalid");
        const defaults = new Set(window.DEFAULT_CARDS.map((card) => card.id));
        localStorage.setItem(CUSTOM_KEY, JSON.stringify(cards.filter((card) => !defaults.has(card.id))));
        renderStats();
        renderLibrary(currentFilter);
        showToast(`${cards.length}件のカードを読み込みました`);
      } catch (_) { showToast("JSONの形式を確認してください"); }
      event.target.value = "";
    };
    reader.readAsText(file);
  }

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-go]");
    if (!target) return;
    event.preventDefault();
    navigate(target.dataset.go, { filter: target.dataset.filter || undefined, mode: target.dataset.mode || undefined });
  });
  document.getElementById("filter-row").addEventListener("click", (event) => { const chip = event.target.closest("[data-filter]"); if (chip) renderLibrary(chip.dataset.filter); });
  document.getElementById("status-row").addEventListener("click", (event) => { const chip = event.target.closest("[data-status]"); if (chip) renderLibrary(currentFilter, chip.dataset.status); });
  document.getElementById("deck-prev").addEventListener("click", () => moveDeck(-1));
  document.getElementById("deck-next").addEventListener("click", () => moveDeck(1));
  document.getElementById("deck-record").addEventListener("click", () => openRecorder(deck.cards[deck.index]?.id));
  document.getElementById("library-play-button").addEventListener("click", () => openDeck(libraryCards, 0, "カード一覧", "library-screen"));
  document.getElementById("auto-play")?.addEventListener("change", (event) => { speechSettings.autoPlay = event.target.checked; saveSpeechSettings(); showToast(event.target.checked ? "カードを開くと自動で再生します" : "自動再生をオフにしました"); });
  bindDeckGestures();
  bindListening();
  document.getElementById("editor-form").addEventListener("submit", saveFormCard);
  document.getElementById("delete-card-button").addEventListener("click", deleteSelectedCard);
  document.getElementById("export-button").addEventListener("click", exportCards);
  document.getElementById("import-input").addEventListener("change", importCards);
  document.getElementById("cancel-recording").addEventListener("click", () => stopRecorder(true));
  document.getElementById("stop-recording").addEventListener("click", () => stopRecorder(false));
  document.getElementById("reset-progress-button").addEventListener("click", () => { if (window.confirm("練習履歴をリセットしますか？")) { localStorage.removeItem(PROGRESS_KEY); renderStats(); showToast("練習履歴をリセットしました"); } });
  document.getElementById("voice-select")?.addEventListener("change", (event) => { speechSettings.voiceName = event.target.value; saveSpeechSettings(); showToast("英語音声を設定しました"); });
  document.getElementById("japanese-voice-select")?.addEventListener("change", (event) => { speechSettings.japaneseVoiceName = event.target.value; saveSpeechSettings(); showToast("日本語音声を設定しました"); });
  document.getElementById("speech-rate")?.addEventListener("change", (event) => { stopSpeech(); speechSettings.rate = Number(event.target.value); saveSpeechSettings(); showToast("再生速度を設定しました"); });
  document.getElementById("font-size")?.addEventListener("change", (event) => { applyFontSize(event.target.value); localStorage.setItem(FONT_SIZE_KEY, event.target.value); showToast("文字サイズを変更しました"); });
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installPrompt = event; document.getElementById("install-button").hidden = false; });
  document.getElementById("install-button").addEventListener("click", async () => { if (!installPrompt) return; installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; document.getElementById("install-button").hidden = true; });
  applyFontSize(readFontSize());
  const versionLabel = document.getElementById("app-version");
  if (versionLabel) versionLabel.textContent = `アプリの版：${APP_VERSION}`;
  // 開いたまま長時間たったタブは、毎日更新される音声やカードと食い違うことがあります。
  // 3時間以上たってから画面に戻ったときは、再生中でなければ自動で最新の内容に読み込み直します。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || Date.now() - LOADED_AT < 3 * 60 * 60 * 1000) return;
    if (listen.playing || activeSpeechBlock || mediaRecorder) return;
    if (listen.cards.length) saveListenPosition();
    location.reload();
  });
  try {
    if (sessionStorage.getItem(RELOAD_NOTICE_KEY)) {
      sessionStorage.removeItem(RELOAD_NOTICE_KEY);
      window.setTimeout(() => showToast("音声が新しくなっていたので読み込み直しました。「続きから聞く」で再生してください"), 600);
    }
  } catch (_) { /* 表示できなくても問題ありません */ }
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js?v=dc13").catch(() => {});
  if ("speechSynthesis" in window) { window.speechSynthesis.addEventListener("voiceschanged", refreshVoiceOptions); refreshVoiceOptions(); }
  renderCategoryControls();
  renderStats();
  renderLibrary();
})();
