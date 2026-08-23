(function () {
  "use strict";

  const CUSTOM_KEY = "aws-interview-coach-custom-cards";
  const PROGRESS_KEY = "aws-interview-coach-progress";
  const SPEECH_KEY = "aws-interview-coach-speech-settings";
  const FONT_SIZE_KEY = "aws-interview-coach-font-size";
  const SPEED_OPTIONS = [
    { value: "0.65", label: "0.65x かなりゆっくり" },
    { value: "0.78", label: "0.78x ゆっくり" },
    { value: "0.95", label: "0.95x 標準" },
    { value: "1.10", label: "1.10x やや速い" },
    { value: "1.25", label: "1.25x 速い" }
  ];
  const CLOUD_ENGLISH_VOICES = [
    { value: "marin", label: "女性寄り（Marin）" },
    { value: "cedar", label: "男性寄り（Cedar）" }
  ];
  const CLOUD_JAPANESE_VOICES = [
    { value: "marin", label: "女性寄り（Marin）" },
    { value: "cedar", label: "男性寄り（Cedar）" }
  ];
  const CLOUD_VOICE_NAMES = new Set(CLOUD_ENGLISH_VOICES.map((voice) => voice.value));
  const screens = [...document.querySelectorAll(".screen")];
  const toast = document.getElementById("toast");
  let currentScreen = "home-screen";
  let currentFilter = "All";
  let selectedCardId = null;
  let practiceCards = [];
  let practiceIndex = 0;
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
  let activeCloudAudio = null;
  let activeCloudAudioStop = null;
  let activeSpeechAbort = null;
  let speechWatchdog = null;
  let cloudAudioContext = null;
  const SILENT_AUDIO = "data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";

  const getCustomCards = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  };

  const normalizeCategory = (category) => ({
    STAR: "成功体験",
    Logistics: "先方からの質問",
    Basics: "先方からの質問"
  }[category] || category || "先方からの質問");
  const getCards = () => [...window.DEFAULT_CARDS, ...getCustomCards()].map((card) => ({ ...card, category: normalizeCategory(card.category) }));
  const getCard = (id) => getCards().find((card) => card.id === id);
  const getCardContent = (card) => ({ ...card, ...(window.TRANSLATIONS?.[card.id] || {}) });
  const escapeHtml = (value = "") => String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
  const keyPhraseTerms = [
    "a repeatable operating model", "a repeatable foundation", "a human review step", "high-density stacked storage", "the data showed a clear opportunity", "was becoming a serious financial issue", "was asked to take over", "full-width or half-width characters", "automatically transformed", "consumer-focused descriptions", "customer-specific order forms", "without sacrificing", "eliminating copy-and-paste work", "the following season", "to limit risk", "to maintain each brand's tone", "to protect customer trust", "to build a repeatable", "to make sure that", "to prevent", "to maintain", "to minimize", "to protect", "to improve", "rather than", "instead of", "not only", "but also", "in order to", "so that", "based on", "as a result", "at the same time", "in advance", "in detail", "even though", "while", "without", "including", "afterward", "was responsible for", "was able to", "was required to", "was expected to", "was becoming", "I learned that", "I found that", "I concluded that", "I made sure to", "I made a point of", "strong-selling", "slow-moving", "customer-facing", "hands-on", "in-house", "on the shop floor", "root cause", "trade-off", "follow-up", "step by step"
  ].sort((a, b) => b.length - a.length);
  const lpPhraseTerms = [
    "a reversible, well-controlled first step", "waiting for perfect information", "reduced dependence on vendors", "without adding internal headcount", "the actual user environment", "protecting product quality and service", "a practical operating process", "a reliable standard process", "a customer-facing approach", "the root cause", "took responsibility", "took ownership", "earned their trust", "customer trust", "human review", "continuous improvement", "manual handoff", "manual formatting work", "manual effort", "costs under control", "operational impact", "sales opportunity", "measurable results", "quality and service", "in-house", "hands-on"
  ];
  const lpKeywordTerms = ["repeatable", "reusable", "automated", "scalable", "stakeholders", "accuracy", "quality", "safety", "ownership"];
  const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const keyPhrasePattern = new RegExp(`(${[...keyPhraseTerms, ...lpPhraseTerms].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|")}|\\b(?:${lpKeywordTerms.map(escapeRegExp).join("|")})\\b)`, "gi");
  const buildCardKeyPhrasePattern = (phrases) => new RegExp(`(${[...phrases].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|")})`, "gi");
  const highlightEnglish = (value = "", cardPhrases) => {
    const pattern = cardPhrases?.length ? buildCardKeyPhrasePattern(cardPhrases) : keyPhrasePattern;
    return escapeHtml(value).replace(pattern, '<strong class="key-phrase">$1</strong>');
  };
  const keyPhraseLegendMarkup = '<p class="key-phrase-legend"><span>●</span> 赤太字は、英語で覚えたい表現とLPにつながる表現です。</p>';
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
      const cloudEnglishVoice = CLOUD_VOICE_NAMES.has(saved.cloudEnglishVoice) ? saved.cloudEnglishVoice : "cedar";
      const cloudJapaneseVoice = CLOUD_JAPANESE_VOICES.some((voice) => voice.value === saved.cloudJapaneseVoice) ? saved.cloudJapaneseVoice : "marin";
      return { voiceName: typeof saved.voiceName === "string" ? saved.voiceName : "", japaneseVoiceName: typeof saved.japaneseVoiceName === "string" ? saved.japaneseVoiceName : "", cloudEnglishVoice, cloudJapaneseVoice, rate: rate >= 0.65 && rate <= 1.3 ? rate : 0.78, sentencePause: saved.sentencePause === true, cloudTts: saved.cloudTts !== false };
    } catch (_) {
      return { voiceName: "", japaneseVoiceName: "", cloudEnglishVoice: "cedar", cloudJapaneseVoice: "marin", rate: 0.78, sentencePause: false, cloudTts: true };
    }
  }

  function cloudTtsEndpoint() {
    const endpoint = window.TTS_CONFIG?.endpoint;
    return typeof endpoint === "string" && /^https:\/\//.test(endpoint) ? endpoint.replace(/\/$/, "") : "";
  }

  function shouldUseCloudTts() {
    return Boolean(cloudTtsEndpoint() && window.TTS_CONFIG?.staticAudioReady === true);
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

  function cloudVoiceOptionsMarkup(voices) {
    return voices.map((voice) => `<option value="${voice.value}">${voice.label}</option>`).join("");
  }

  function refreshVoiceOptions() {
    const englishSelect = document.getElementById("voice-select");
    const japaneseSelect = document.getElementById("japanese-voice-select");
    const englishStatus = document.getElementById("voice-status");
    const japaneseStatus = document.getElementById("japanese-voice-status");
    const cloudStatus = document.getElementById("cloud-voice-status");
    const cloudToggle = document.getElementById("cloud-tts-toggle");
    const cloudEnglishSelect = document.getElementById("cloud-english-voice");
    const cloudJapaneseSelect = document.getElementById("cloud-japanese-voice");
    const cloudVoiceHelp = document.querySelector(".cloud-voice-help");
    if (!englishSelect && !japaneseSelect) return;
    const englishVoices = getEnglishVoices();
    if (englishSelect) {
      englishSelect.innerHTML = `<option value="">自動選択（おすすめ）</option>${englishVoices.map((voice) => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} (${escapeHtml(voice.lang)})</option>`).join("")}`;
      englishSelect.value = speechSettings.voiceName;
    }
    const japaneseVoices = preferredJapaneseVoices();
    if (japaneseSelect) {
      japaneseSelect.innerHTML = `<option value="">女性音声を自動選択（おすすめ）</option>${japaneseVoices.map((voice) => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} (${escapeHtml(voice.lang)})</option>`).join("")}`;
      japaneseSelect.value = speechSettings.japaneseVoiceName;
    }
    const rateSelect = document.getElementById("speech-rate");
    if (rateSelect) rateSelect.value = nearestSpeedValue(speechSettings.rate);
    const chosenEnglish = chooseEnglishVoice(englishVoices);
    const chosenJapanese = chooseJapaneseVoice();
    if (cloudToggle) { cloudToggle.checked = true; cloudToggle.disabled = true; }
    if (cloudEnglishSelect) { cloudEnglishSelect.innerHTML = cloudVoiceOptionsMarkup(CLOUD_ENGLISH_VOICES); cloudEnglishSelect.value = speechSettings.cloudEnglishVoice; cloudEnglishSelect.disabled = !cloudTtsEndpoint(); }
    if (cloudJapaneseSelect) { cloudJapaneseSelect.innerHTML = cloudVoiceOptionsMarkup(CLOUD_JAPANESE_VOICES); cloudJapaneseSelect.value = speechSettings.cloudJapaneseVoice; cloudJapaneseSelect.disabled = !cloudTtsEndpoint(); }
    if (cloudVoiceHelp) cloudVoiceHelp.textContent = "英語・日本語とも、聞きやすい固定AI音声を女性寄り／男性寄りから選べます。再生時に音声合成APIは呼び出しません。";
    if (cloudStatus) cloudStatus.textContent = shouldUseCloudTts() ? `事前収録AI音声を使用（英語: ${speechSettings.cloudEnglishVoice === "marin" ? "女性寄り" : "男性寄り"} ／ 日本語: ${speechSettings.cloudJapaneseVoice === "marin" ? "女性寄り" : "男性寄り"}）` : "固定AI音声を準備中です。現在は端末の予備音声を使用します。";
    if (englishStatus) englishStatus.textContent = chosenEnglish ? `端末の予備英語音声: ${chosenEnglish.name} (${chosenEnglish.lang})` : "端末の英語音声を読み込み中...";
    if (japaneseStatus) japaneseStatus.textContent = chosenJapanese ? `端末の予備日本語音声: ${chosenJapanese.name} (${chosenJapanese.lang})` : "女性の日本語音声が見つかりません。端末設定で日本語の女性音声を追加してください。";
  }

  function saveSpeechSettings() {
    localStorage.setItem(SPEECH_KEY, JSON.stringify(speechSettings));
    refreshVoiceOptions();
  }

  function nearestSpeedValue(rate) {
    return SPEED_OPTIONS.reduce((best, option) => Math.abs(Number(option.value) - rate) < Math.abs(Number(best.value) - rate) ? option : best, SPEED_OPTIONS[0]).value;
  }

  function speedOptionsMarkup() {
    return SPEED_OPTIONS.map((option) => `<option value="${option.value}">${option.label}</option>`).join("");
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

  function isIOSDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function getCloudAudioContext() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return null;
    if (!cloudAudioContext) cloudAudioContext = new Context();
    return cloudAudioContext;
  }

  function primeAudioPlayback() {
    if (!isIOSDevice()) return;
    const context = getCloudAudioContext();
    context?.resume?.().catch(() => {});
    const primer = new Audio(SILENT_AUDIO);
    primer.muted = true;
    const start = primer.play();
    if (!start?.then) return;
    start.then(() => {
      primer.pause();
      primer.removeAttribute("src");
    }).catch(() => {});
  }

  function stopSpeech() {
    speechRun += 1;
    clearSpeechWatchdog();
    if (speechStartTimer) {
      window.clearTimeout(speechStartTimer);
      speechStartTimer = null;
    }
    activeSpeechAbort?.abort();
    activeSpeechAbort = null;
    activeCloudAudioStop?.();
    activeCloudAudioStop = null;
    if (activeCloudAudio) {
      activeCloudAudio.pause();
      activeCloudAudio.removeAttribute("src");
      activeCloudAudio.load();
      activeCloudAudio = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    if (activeSpeechBlock) updateSpeechControls(activeSpeechBlock, false);
    activeSpeechBlock = null;
  }

  function navigate(screenId, options = {}) {
    stopSpeech();
    currentScreen = screenId;
    screens.forEach((screen) => screen.classList.toggle("active", screen.id === screenId));
    document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.go === screenId || (screenId !== "home-screen" && button.dataset.go === "library-screen" && ["detail-screen", "editor-screen"].includes(screenId))));
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (screenId === "library-screen") renderLibrary(options.filter || currentFilter);
    if (screenId === "practice-screen") startPractice(options.mode || "daily");
    if (screenId === "detail-screen" && selectedCardId) renderDetail(selectedCardId);
    if (screenId === "home-screen") renderStats();
  }

  function renderStats() {
    const progress = readProgress();
    document.getElementById("content-count").textContent = getCards().length;
    document.getElementById("session-count").textContent = progress.sessions;
    document.getElementById("streak-count").textContent = progress.streak;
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

  function renderLibrary(filter = "All") {
    currentFilter = filter;
    document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("selected", chip.dataset.filter === filter));
    const list = document.getElementById("card-list");
    const empty = document.getElementById("library-empty");
    const cards = getCards().filter((card) => filter === "All" || card.category === filter);
    list.innerHTML = cards.map((card) => {
      const hasAnswer = Boolean(card.answer);
      return `<button class="library-card" data-card-id="${escapeHtml(card.id)}"><div class="card-meta"><span class="tag">${escapeHtml(card.category)}</span><span class="tag lp">${escapeHtml(card.lp || "Personal")}</span></div><h3>${escapeHtml(card.title)}</h3><p>${escapeHtml(card.question)}</p><div class="card-footer"><span>${hasAnswer ? "英語回答あり" : "回答を追加できます"}</span><strong>練習する&nbsp;›</strong></div></button>`;
    }).join("");
    empty.hidden = cards.length !== 0;
    list.querySelectorAll("[data-card-id]").forEach((button) => button.addEventListener("click", () => {
      selectedCardId = button.dataset.cardId;
      navigate("detail-screen");
    }));
  }

  function starMarkup(card) {
    const rows = [["S", card.situation], ["T", card.task], ["A", card.action], ["R", card.result]].filter((row) => row[1]);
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
    activeCloudAudio = null;
    activeCloudAudioStop = null;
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
      return showToast("女性の日本語音声が見つかりません。端末設定で追加してください");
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
      const pause = !isJapanese && speechSettings.sentencePause ? 5000 : 90;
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

  function cloudChunks(text, language) {
    const sentences = splitSpeechChunks(text, language);
    if (!sentences.length) return [];
    const chunks = [];
    let current = "";
    for (const sentence of sentences) {
      if (current && current.length + sentence.length + 1 > 3400) { chunks.push(current); current = sentence; }
      else current = `${current}${current ? " " : ""}${sentence}`;
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function staticSpeaker(language) {
    const voice = language === "japanese" ? speechSettings.cloudJapaneseVoice : speechSettings.cloudEnglishVoice;
    return voice === "marin" ? "female" : "male";
  }

  const REFRESHED_ANSWER_AUDIO_VERSIONS = { "why-aws": "v13", "cost-rpa": "v13", "ec-master": "v13", "jl-license": "v13", "jl-direct-import": "v13", "logistics-cost-reduction": "v13", "outlet-growth": "v13", "staff-voice": "v13", "grip-file-transfer": "v13", "ec-image-automation": "v13", "chain-order-list": "v13", "ec-description-automation": "v13", "policy": "v2", "strength": "v2", "weakness": "v2" };
  function staticAudioUrl(audioKey, language) {
    if (!audioKey || !cloudTtsEndpoint()) return "";
    const matchedId = Object.keys(REFRESHED_ANSWER_AUDIO_VERSIONS).find((id) => audioKey === `${id}-answer` || audioKey === `${id}-answerJa` || audioKey.startsWith(`${id}-answer-sentence-`));
    const versionedKey = matchedId ? `${audioKey}-${REFRESHED_ANSWER_AUDIO_VERSIONS[matchedId]}` : audioKey;
    return `${cloudTtsEndpoint()}/audio/${encodeURIComponent(`${versionedKey}-${staticSpeaker(language)}`)}`;
  }

  function staticAudioDownloadUrls() {
    return window.DEFAULT_CARDS.flatMap((rawCard) => {
      const card = getCardContent(rawCard);
      const urls = [];
      if (card.question) urls.push(staticAudioUrl(`${card.id}-question`, "english"));
      if (card.answer) urls.push(staticAudioUrl(`${card.id}-answer`, "english"));
      if (card.question) splitSpeechChunks(card.question, "english").forEach((_, index) => urls.push(staticAudioUrl(`${card.id}-question-sentence-${index}`, "english")));
      const answerSentenceIndices = ENGLISH_SENTENCE_INDEX_OVERRIDES[`${card.id}-answer`] || (card.answer ? splitSpeechChunks(card.answer, "english").map((_, index) => index) : []);
      answerSentenceIndices.forEach((index) => urls.push(staticAudioUrl(`${card.id}-answer-sentence-${index}`, "english")));
      if (card.questionJa) urls.push(staticAudioUrl(`${card.id}-questionJa`, "japanese"));
      if (card.answerJa) urls.push(staticAudioUrl(`${card.id}-answerJa`, "japanese"));
      return urls.filter(Boolean);
    }).filter((url, index, urls) => urls.indexOf(url) === index);
  }

  async function downloadStaticAudio() {
    const button = document.getElementById("download-audio-button");
    const urls = staticAudioDownloadUrls();
    if (!urls.length || !("caches" in window)) return showToast("端末への保存に対応していません");
    stopSpeech();
    button.disabled = true;
    let completed = 0;
    const cache = await caches.open("interview-coach-audio-v1");
    const worker = async () => {
      while (urls.length) {
        const url = urls.shift();
        try {
          const cached = await cache.match(url);
          if (!cached) {
            const response = await fetch(url, { mode: "cors", cache: "force-cache" });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await cache.put(url, response);
          }
        } finally {
          completed += 1;
          button.textContent = `保存中… ${completed} / ${completed + urls.length}`;
        }
      }
    };
    try {
      await Promise.all([worker(), worker(), worker()]);
      button.textContent = "↓ 選択した音声を端末に保存";
      showToast("選択中の音声を端末に保存しました");
    } catch (_) {
      button.textContent = "↓ 選択した音声を端末に保存";
      showToast("一部を保存できませんでした。通信状態を確認して再度お試しください");
    } finally {
      button.disabled = false;
    }
  }

  // Plays one URL on a given <audio> element. Reusing the same element across a
  // sequence (rather than a fresh `new Audio()` per clip) matters on iPhone: once an
  // element has started playing inside the user's tap, iOS lets it keep playing new
  // sources from later timer callbacks, but a brand-new element played from a timer
  // (no direct tap in its call stack) gets silently blocked.
  function playOnAudioElement(audio, url, run, preservePitch) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let endWatchdog = null;
      const cleanup = (error = null) => {
        if (settled) return;
        settled = true;
        if (endWatchdog) window.clearTimeout(endWatchdog);
        audio.onended = null;
        audio.onerror = null;
        audio.onplaying = null;
        audio.onloadedmetadata = null;
        if (error) reject(error); else resolve();
      };
      const selectedRate = speechSettings.rate;
      audio.defaultPlaybackRate = selectedRate;
      audio.playbackRate = selectedRate;
      audio.preservesPitch = preservePitch;
      audio.webkitPreservesPitch = preservePitch;
      audio.onloadedmetadata = () => {
        audio.defaultPlaybackRate = selectedRate;
        audio.playbackRate = selectedRate;
      };
      audio.onended = () => cleanup();
      audio.onerror = () => cleanup(new Error("Audio playback failed"));
      audio.onplaying = () => {
        const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration * 1000 : 120_000;
        endWatchdog = window.setTimeout(() => cleanup(new Error("Audio playback timed out")), Math.max(15_000, Math.min(360_000, duration + 12_000)));
      };
      audio.src = url;
      if (run !== speechRun) return cleanup(new Error("Cancelled"));
      // Calling play directly inside the user's tap is important on iPhone.
      audio.play().catch((error) => cleanup(error));
    });
  }

  function playStaticAudio(url, run, preservePitch = false) {
    const audio = new Audio();
    audio.preload = "auto";
    const stop = () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
    activeCloudAudio = audio;
    activeCloudAudioStop = () => {
      stop();
      if (activeCloudAudio === audio) activeCloudAudio = null;
      activeCloudAudioStop = null;
    };
    if (run !== speechRun) { stop(); return Promise.resolve(); }
    return playOnAudioElement(audio, url, run, preservePitch).finally(() => {
      if (activeCloudAudio === audio) activeCloudAudio = null;
      if (activeCloudAudioStop) activeCloudAudioStop = null;
    });
  }

  function waitForSentencePause(run, milliseconds) {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (activeSpeechAbort?.timer === timer) activeSpeechAbort = null;
        resolve();
      }, milliseconds);
      activeSpeechAbort = { timer, abort: () => { window.clearTimeout(timer); resolve(); } };
    });
  }

  async function playStaticAudioSequence(urls, run, pauseMs = 5000) {
    const audio = new Audio();
    audio.preload = "auto";
    const stop = () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
    activeCloudAudio = audio;
    activeCloudAudioStop = () => {
      stop();
      activeCloudAudio = null;
      activeCloudAudioStop = null;
    };
    try {
      for (let index = 0; index < urls.length; index += 1) {
        if (run !== speechRun) return;
        await playOnAudioElement(audio, urls[index], run, true);
        if (run !== speechRun || index === urls.length - 1) return;
        await waitForSentencePause(run, pauseMs);
      }
    } finally {
      if (activeCloudAudio === audio) activeCloudAudio = null;
      if (activeCloudAudioStop) activeCloudAudioStop = null;
    }
  }

  // "why-aws-answer" was trimmed by removing 3 sentences from the middle of an
  // 11-sentence recording. Rather than waiting on a fresh OpenAI synthesis, sentence
  // -pause mode reconstructs the current (shorter) text from the sentence clips that
  // already exist for the untouched sentences, skipping the 3 that were cut (old
  // indices 7-9). Default (non-paused) playback deliberately does NOT use this: it
  // would mean 8 separate requests instead of 1, and the Cloudflare Worker's
  // per-isolate manifest cache is currently inconsistent across edge locations after
  // today's manifest edits, so some of those individual sentence requests can 404
  // unpredictably depending on which edge node serves them. A single request is far
  // less exposed to that. Revisit once the manifest cache has settled (or the Worker
  // has been redeployed) and OpenAI access is restored to regenerate v14 properly.
  const ENGLISH_SENTENCE_INDEX_OVERRIDES = { "why-aws-answer": [0, 1, 2, 3, 4, 5, 6, 10] };

  async function playWithStoredSpeech(text, audioKey, block, language, run) {
    const sentenceIndexOverride = language === "english" && speechSettings.sentencePause ? ENGLISH_SENTENCE_INDEX_OVERRIDES[audioKey] : null;
    if (sentenceIndexOverride) {
      const sentenceUrls = sentenceIndexOverride.map((index) => staticAudioUrl(`${audioKey}-sentence-${index}`, "english"));
      await playStaticAudioSequence(sentenceUrls, run, 5000);
      finishSpeech(run, block);
      return;
    }
    const url = staticAudioUrl(audioKey, language);
    if (!url) throw new Error("Static audio is not configured");
    if (language === "english" && speechSettings.sentencePause) {
      const sentenceUrls = splitSpeechChunks(text, "english").map((_, index) => staticAudioUrl(`${audioKey}-sentence-${index}`, "english"));
      await playStaticAudioSequence(sentenceUrls, run);
    } else {
      await playStaticAudio(url, run, true);
    }
    finishSpeech(run, block);
  }

  async function speak(text, block = null, language = "english", audioKey = "") {
    if (!String(text).trim()) return showToast("音読する文章がありません");
    stopSpeech();
    const run = speechRun;
    activeSpeechBlock = block;
    activeSpeechMode = language;
    updateSpeechControls(block, true);
    if (!audioKey || !shouldUseCloudTts()) return playWithBrowserSpeech(text, block, language, run);
    try {
      primeAudioPlayback();
      await playWithStoredSpeech(text, audioKey, block, language, run);
    } catch (error) {
      if (run !== speechRun || error.name === "AbortError") return;
      showToast("保存済み音声を再生できません。端末音声に切り替えます。");
      playWithBrowserSpeech(text, block, language, run);
    }
  }

  function speechBlockMarkup(id, label, translation, audioKey = "") {
    const hasTranslation = Boolean(translation);
    const japanese = translation || "日本語訳が未入力です。カード編集から追加できます。";
    return `<div class="speech-block" data-speech-block="${escapeHtml(id)}" data-audio-key="${escapeHtml(audioKey)}"><div class="speech-row"><button class="audio-button speech-play-button" type="button" data-label="${escapeHtml(label)}"><span>◉</span> ${escapeHtml(label)}</button><button class="speech-stop-button" type="button" disabled>■ 停止</button></div><div class="speech-options"><label class="speech-speed-label">速度<select class="speech-speed-select">${speedOptionsMarkup()}</select></label><label class="pause-mode-label"><input class="speech-pause-toggle" type="checkbox" ${speechSettings.sentencePause ? "checked" : ""} /> 文ごとに5秒ポーズ</label><button class="translation-button" type="button">日本語訳を表示</button></div><div class="translation-panel" hidden><div class="translation-label">日本語</div><p>${escapeHtml(japanese)}</p><button class="translation-speak-button" type="button" data-label="日本語訳を音読" ${hasTranslation ? "" : "disabled"}><span>◉</span> 日本語訳を音読</button></div></div>`;
  }

  function bindSpeechBlock(block, text, audioKey = "") {
    if (!block) return;
    const speedSelect = block.querySelector(".speech-speed-select");
    if (speedSelect) speedSelect.value = nearestSpeedValue(speechSettings.rate);
    block.querySelector(".speech-play-button")?.addEventListener("click", () => speak(text, block, "english", audioKey));
    block.querySelector(".translation-speak-button")?.addEventListener("click", () => {
      const translationText = block.querySelector(".translation-panel p")?.textContent || "";
      speak(translationText, block, "japanese", audioKey ? `${audioKey}Ja` : "");
    });
    block.querySelector(".speech-stop-button")?.addEventListener("click", stopSpeech);
    speedSelect?.addEventListener("change", (event) => {
      stopSpeech();
      speechSettings.rate = Number(event.target.value);
      saveSpeechSettings();
      showToast("再生速度を設定しました");
    });
    block.querySelector(".speech-pause-toggle")?.addEventListener("change", (event) => {
      stopSpeech();
      speechSettings.sentencePause = event.target.checked;
      saveSpeechSettings();
      showToast(event.target.checked ? "文ごと5秒ポーズを設定しました" : "文ごと5秒ポーズを解除しました");
    });
    block.querySelector(".translation-button")?.addEventListener("click", (event) => {
      const panel = block.querySelector(".translation-panel");
      const visible = panel.hidden;
      panel.hidden = !visible;
      event.currentTarget.textContent = visible ? "日本語訳を隠す" : "日本語訳を表示";
    });
  }

  function renderPracticeCard() {
    const card = getCardContent(practiceCards[practiceIndex]);
    if (!card) return;
    document.getElementById("session-progress").textContent = `${practiceIndex + 1} / ${practiceCards.length}`;
    document.getElementById("progress-fill").style.width = `${((practiceIndex + 1) / practiceCards.length) * 100}%`;
    const isDefault = window.DEFAULT_CARDS.some((item) => item.id === card.id);
    const questionAudioKey = isDefault ? `${card.id}-question` : "";
    const answerAudioKey = isDefault ? `${card.id}-answer` : "";
    document.getElementById("practice-card").innerHTML = `<div class="question-label">${escapeHtml(card.category)} · ${escapeHtml(card.lp || "PRACTICE")}</div><h3 class="practice-question">${escapeHtml(card.question)}</h3>${speechBlockMarkup("practice-question", "質問を英語で聞く", card.questionJa, questionAudioKey)}${card.answer ? `<div class="answer-box"><h3>YOUR KEY POINTS</h3>${keyPhraseLegendMarkup}<p>${highlightEnglish(card.answer, card.keyPhrases)}</p>${speechBlockMarkup("practice-answer", "模範回答を英語で聞く", card.answerJa, answerAudioKey)}</div>` : `<div class="answer-box"><h3>STARで話すメモ</h3>${starMarkup(card) || "<p>回答を自分の言葉で話してみましょう。</p>"}</div>`}`;
    const practiceCard = document.getElementById("practice-card");
    bindSpeechBlock(practiceCard.querySelector('[data-speech-block="practice-question"]'), card.question, questionAudioKey);
    bindSpeechBlock(practiceCard.querySelector('[data-speech-block="practice-answer"]'), card.answer, answerAudioKey);
    appendSavedAudio(practiceCard, card.id);
  }

  function startPractice(mode) {
    const cards = getCards();
    if (!cards.length) return;
    practiceCards = mode === "daily" ? [...cards].sort(() => Math.random() - 0.5).slice(0, Math.min(3, cards.length)) : cards;
    practiceIndex = 0;
    renderPracticeCard();
    recordSession();
  }

  function nextPracticeCard() {
    if (practiceIndex < practiceCards.length - 1) {
      practiceIndex += 1;
      renderPracticeCard();
      return;
    }
    showToast("今日の練習が完了しました");
    navigate("home-screen");
  }

  function renderDetail(id) {
    const rawCard = getCard(id);
    if (!rawCard) return;
    const card = getCardContent(rawCard);
    const isDefault = window.DEFAULT_CARDS.some((item) => item.id === card.id);
    const questionAudioKey = isDefault ? `${card.id}-question` : "";
    const answerAudioKey = isDefault ? `${card.id}-answer` : "";
    document.getElementById("detail-card").innerHTML = `<div class="card-meta"><span class="tag">${escapeHtml(card.category)}</span><span class="tag lp">${escapeHtml(card.lp || "Personal")}</span></div><h3>${escapeHtml(card.title)}</h3><div class="detail-section"><div class="section-label">QUESTION</div><p class="practice-question" style="font-size:19px;margin:0;color:var(--ink)">${escapeHtml(card.question)}</p>${speechBlockMarkup("detail-question", "質問を英語で聞く", card.questionJa, questionAudioKey)}</div>${card.answer ? `<div class="detail-section"><div class="section-label">ENGLISH ANSWER</div>${keyPhraseLegendMarkup}<p>${highlightEnglish(card.answer, card.keyPhrases)}</p>${speechBlockMarkup("detail-answer", "模範回答を英語で聞く", card.answerJa, answerAudioKey)}</div>` : ""}${starMarkup(card) ? `<div class="detail-section"><div class="section-label">STAR NOTES</div>${starMarkup(card)}</div>` : ""}${card.followUps?.length ? `<div class="detail-section"><div class="section-label">FOLLOW-UP QUESTIONS</div><ul class="followup-list">${card.followUps.map((question) => `<li>${escapeHtml(question)}</li>`).join("")}</ul></div>` : ""}<button class="primary-button" id="detail-record-button"><span class="button-icon">●</span>このカードで録音する</button>`;
    const detailCard = document.getElementById("detail-card");
    bindSpeechBlock(detailCard.querySelector('[data-speech-block="detail-question"]'), card.question, questionAudioKey);
    bindSpeechBlock(detailCard.querySelector('[data-speech-block="detail-answer"]'), card.answer, answerAudioKey);
    document.getElementById("detail-record-button").addEventListener("click", () => openRecorder(card.id));
    appendSavedAudio(document.getElementById("detail-card"), card.id);
    document.getElementById("delete-card-button").style.visibility = getCustomCards().some((item) => item.id === id) ? "visible" : "hidden";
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
    const card = { id: `custom-${Date.now()}`, title: data.get("title").trim(), question: data.get("question").trim(), questionJa: data.get("questionJa")?.trim() || "", category: data.get("category"), lp: data.get("lp").trim() || "Personal", situation: data.get("situation").trim(), task: data.get("task").trim(), action: data.get("action").trim(), result: data.get("result").trim(), answer: data.get("answer").trim(), answerJa: data.get("answerJa")?.trim() || "", followUps: data.get("followUps").split("\n").map((line) => line.trim()).filter(Boolean) };
    saveCustomCard(card);
    form.reset();
    renderStats();
    showToast("カードを保存しました");
    navigate("library-screen");
  }

  function deleteSelectedCard() {
    if (!selectedCardId || !getCustomCards().some((card) => card.id === selectedCardId)) return;
    if (!window.confirm("この追加カードを削除しますか？")) return;
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(getCustomCards().filter((card) => card.id !== selectedCardId)));
    selectedCardId = null;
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
        if (currentScreen === "practice-screen") renderPracticeCard();
        if (currentScreen === "detail-screen") renderDetail(cardId);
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
  document.getElementById("skip-button").addEventListener("click", nextPracticeCard);
  document.getElementById("start-answer-button").addEventListener("click", () => openRecorder(practiceCards[practiceIndex]?.id));
  document.getElementById("editor-form").addEventListener("submit", saveFormCard);
  document.getElementById("delete-card-button").addEventListener("click", deleteSelectedCard);
  document.getElementById("export-button").addEventListener("click", exportCards);
  document.getElementById("import-input").addEventListener("change", importCards);
  document.getElementById("cancel-recording").addEventListener("click", () => stopRecorder(true));
  document.getElementById("stop-recording").addEventListener("click", () => stopRecorder(false));
  document.getElementById("reset-progress-button").addEventListener("click", () => { if (window.confirm("練習履歴をリセットしますか？")) { localStorage.removeItem(PROGRESS_KEY); renderStats(); showToast("練習履歴をリセットしました"); } });
  document.getElementById("voice-select")?.addEventListener("change", (event) => { speechSettings.voiceName = event.target.value; saveSpeechSettings(); showToast("英語音声を設定しました"); });
  document.getElementById("japanese-voice-select")?.addEventListener("change", (event) => { speechSettings.japaneseVoiceName = event.target.value; saveSpeechSettings(); showToast("女性の日本語音声を設定しました"); });
  document.getElementById("cloud-tts-toggle")?.addEventListener("change", (event) => { speechSettings.cloudTts = event.target.checked; stopSpeech(); saveSpeechSettings(); showToast(event.target.checked ? "高品質AI音声をオンにしました" : "端末音声に切り替えました"); });
  document.getElementById("cloud-english-voice")?.addEventListener("change", (event) => { speechSettings.cloudEnglishVoice = CLOUD_VOICE_NAMES.has(event.target.value) ? event.target.value : "cedar"; stopSpeech(); saveSpeechSettings(); showToast(`英語を${speechSettings.cloudEnglishVoice === "marin" ? "女性寄り" : "男性寄り"}の固定音声に設定しました`); });
  document.getElementById("cloud-japanese-voice")?.addEventListener("change", (event) => { speechSettings.cloudJapaneseVoice = CLOUD_JAPANESE_VOICES.some((voice) => voice.value === event.target.value) ? event.target.value : "marin"; stopSpeech(); saveSpeechSettings(); showToast(`日本語を${speechSettings.cloudJapaneseVoice === "marin" ? "女性寄り" : "男性寄り"}の固定音声に設定しました`); });
  document.getElementById("download-audio-button")?.addEventListener("click", downloadStaticAudio);
  document.getElementById("speech-rate")?.addEventListener("change", (event) => { stopSpeech(); speechSettings.rate = Number(event.target.value); saveSpeechSettings(); showToast("再生速度を設定しました"); });
  document.getElementById("font-size")?.addEventListener("change", (event) => { applyFontSize(event.target.value); localStorage.setItem(FONT_SIZE_KEY, event.target.value); showToast("文字サイズを変更しました"); });
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installPrompt = event; document.getElementById("install-button").hidden = false; });
  document.getElementById("install-button").addEventListener("click", async () => { if (!installPrompt) return; installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; document.getElementById("install-button").hidden = true; });
  applyFontSize(readFontSize());
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js?v=static16").catch(() => {});
  if ("speechSynthesis" in window) { window.speechSynthesis.addEventListener("voiceschanged", refreshVoiceOptions); refreshVoiceOptions(); }
  renderStats();
  renderLibrary();
})();
