// ============================================
// Minna Cards — Japanese Vocabulary Quiz App
// ============================================

// --- Types ---

interface Word {
  id: number;
  english: string[];
  kana: string[];
  kanji: string | null;
  romaji: string[];
}

type QuizMode = "en-to-kana" | "kana-to-en";

interface QuizState {
  words: Word[];
  currentIndex: number;
  correctCount: number;
  firstTryCorrect: number;  // counts questions answered correctly on the first attempt
  missedWordIds: Set<number>; // tracks IDs of words that were missed/skipped
  seenWordIds: Set<number>;   // tracks IDs of unique words presented
  totalTarget: number;      // original word count chosen by user
  mode: QuizMode;
  isReviewPhase: boolean;   // true when all new words are done, reviewing missed ones
}

interface ChapterRange {
  chapters: number[];
  label: string;
}

// --- Constants ---

const CHAPTERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const CHAPTERS_PER_RANGE = 10;
const STUDY_PAGE_SIZE = 5;

// --- DOM Elements ---

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Element #${id} not found`);
  return el;
}

// Screens
const setupScreen = $("setup-screen");
const studyScreen = $("study-screen");
const quizScreen = $("quiz-screen");
const resultsScreen = $("results-screen");

// Setup
const chapterRangeTabs = $("chapter-range-tabs");
const chapterSelect = $("chapter-select");
const actionFork = $("action-fork");
const studyBtn = $("study-btn");
const quizBtn = $("quiz-btn");
const quizOptions = $("quiz-options");
const modeSelect = $("mode-select");
const wordCountInput = $("word-count-input") as HTMLInputElement;
const wordCountTotal = $("word-count-total");
const startBtn = $("start-btn") as HTMLButtonElement;

// Study
const studyBackBtn = $("study-back-btn");
const studyTitle = $("study-title");
const studyPageInfo = $("study-page-info");
const studyTableBody = $("study-table-body");
const studyPrevBtn = $("study-prev-btn") as HTMLButtonElement;
const studyNextBtn = $("study-next-btn") as HTMLButtonElement;

// Quiz
const quitBtn = $("quit-btn");
const progressText = $("progress-text");
const progressBarFill = $("progress-bar-fill");
const modeBadge = $("mode-badge");
const promptText = $("prompt-text");
const promptKanji = $("prompt-kanji");
const answerInput = $("answer-input") as HTMLInputElement;
const submitBtn = $("submit-btn");
const skipBtn = $("skip-btn");

// Result overlay
const resultOverlay = $("result-overlay");
const resultCard = $("result-card");
const resultIcon = $("result-icon");
const resultLabel = $("result-label");
const resultAnswer = $("result-answer");
const resultKanji = $("result-kanji");
const resultUserInput = $("result-user-input");
const resultAlts = $("result-alts");
const continueBtn = $("continue-btn");

// Results
const resultsScore = $("results-score");
const resultsDetail = $("results-detail");
const restartBtn = $("restart-btn");
const retryBtn = $("retry-btn");

// --- State ---

let selectedChapter: number | null = null;
let activeRangeIndex = 0;
let selectedMode: QuizMode = "en-to-kana";
const chapterWordCounts: Map<number, number> = new Map();
const chapterDataCache: Map<number, Word[]> = new Map();
let state: QuizState | null = null;

// Study state
let studyWords: Word[] = [];
let studyPage = 0;
let studyTotalPages = 0;

// --- Utility Functions ---

/** Fisher-Yates shuffle (in-place) */
function shuffleArray<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Load a chapter's vocabulary from JSON (with cache) */
async function loadChapter(chapter: number): Promise<Word[]> {
  if (chapterDataCache.has(chapter)) {
    return chapterDataCache.get(chapter)!;
  }
  const paddedNum = String(chapter).padStart(2, "0");
  const response = await fetch(`vocabulary/chapter-${paddedNum}.json`);
  if (!response.ok) {
    throw new Error(`Failed to load chapter ${chapter}`);
  }
  const data: Word[] = await response.json();
  chapterDataCache.set(chapter, data);
  return data;
}

/** Strip placeholder characters (～, ~, 〜) and normalize resulting spacing/punctuation */
function normalize(s: string): string {
  return s
    .replace(/[～~〜]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,?.!])/g, "$1")
    .replace(/,\s*,+/g, ",")
    .replace(/^\s*,\s*/, "")
    .trim();
}

/** Expand optional [bracket] parts into all combinations of variants */
function expandVariants(s: string): string[] {
  const match = /\[([^\]]*)\]/.exec(s);
  if (!match) {
    return [normalize(s)];
  }

  const before = s.slice(0, match.index);
  const content = match[1];
  const after = s.slice(match.index + match[0].length);

  const withContent = expandVariants(before + content + after);
  const withoutContent = expandVariants(before + after);

  return Array.from(new Set([...withContent, ...withoutContent]));
}

/** Remove all whitespace, including full-width spaces (U+3000) */
function stripSpaces(s: string): string {
  return s.replace(/\s/g, "");
}

/** All accepted Japanese spellings: kana entries + "/"-separated kanji forms */
function getJapaneseAnswers(word: Word): string[] {
  const kanjiForms = word.kanji
    ? word.kanji.split("/").map((k) => k.trim()).filter(Boolean)
    : [];
  return [...word.kana, ...kanjiForms];
}

/** Whether a kanji string contains kanji in its mandatory part (outside optional [...] segments) */
function hasMandatoryKanji(kanji: string): boolean {
  const parts = kanji.split("/").map((k) => k.trim()).filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every((part) => /\p{Script=Han}/u.test(part.replace(/\[[^\]]*\]/g, "")))
  );
}

/** Check if user's answer is correct */
function checkAnswer(input: string, word: Word, mode: QuizMode): boolean {
  const userAnswer = normalize(input);

  if (mode === "en-to-kana") {
    // Japanese has no spaces — ignore any (half- or full-width) the user typed
    const jpAnswer = stripSpaces(userAnswer);
    // Accept kana, or the kanji form an IME may have autocorrected to
    const matchesJapanese = getJapaneseAnswers(word).some((a) =>
      expandVariants(a).map(stripSpaces).includes(jpAnswer)
    );
    if (matchesJapanese) return true;

    // Silently accept romaji representation (case-insensitive, spaces stripped from both input and target)
    const lowerNoSpacesUser = stripSpaces(userAnswer.toLowerCase());
    return (word.romaji || []).some((r) =>
      expandVariants(r).map((v) => stripSpaces(v.toLowerCase())).includes(lowerNoSpacesUser)
    );
  } else {
    const lowerAnswer = userAnswer.toLowerCase();
    return word.english.some((e) => {
      const candidates = [e, e.replace(/\([^)]*\)/g, "")];
      return candidates.some((c) =>
        expandVariants(c).some((v) => {
          const lv = v.toLowerCase();
          return lv === lowerAnswer || (lv.startsWith("to ") && lv.slice(3) === lowerAnswer);
        })
      );
    });
  }
}

// --- Screen Navigation ---

function showScreen(screen: HTMLElement): void {
  [setupScreen, studyScreen, quizScreen, resultsScreen].forEach((s) => {
    s.classList.add("hidden");
  });
  screen.classList.remove("hidden");

  // Re-trigger fade animation
  screen.style.animation = "none";
  screen.offsetHeight; // force reflow
  screen.style.animation = "";
}

// --- Setup Screen Logic ---

function getChapterRanges(): ChapterRange[] {
  const ranges: ChapterRange[] = [];
  for (let i = 0; i < CHAPTERS.length; i += CHAPTERS_PER_RANGE) {
    const slice = CHAPTERS.slice(i, i + CHAPTERS_PER_RANGE);
    const first = slice[0];
    const last = slice[slice.length - 1];
    const label = first === last ? String(first) : `${first}–${last}`;
    ranges.push({ chapters: slice, label });
  }
  return ranges;
}

function renderRangeTabs(): void {
  const ranges = getChapterRanges();
  chapterRangeTabs.innerHTML = "";

  if (ranges.length <= 1) {
    chapterRangeTabs.classList.add("hidden");
    return;
  }

  chapterRangeTabs.classList.remove("hidden");
  ranges.forEach((range, index) => {
    const isActive = index === activeRangeIndex;
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = isActive ? "range-tab active" : "range-tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(isActive));
    tab.textContent = range.label;
    tab.addEventListener("click", () => selectRange(index));
    chapterRangeTabs.appendChild(tab);
  });
}

function renderChapterGrid(): void {
  const ranges = getChapterRanges();
  const currentChapters = ranges[activeRangeIndex]?.chapters ?? [];
  chapterSelect.innerHTML = "";

  currentChapters.forEach((ch) => {
    const isSelected = ch === selectedChapter;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = isSelected ? "chip selected" : "chip";
    chip.dataset.chapter = String(ch);
    chip.setAttribute("aria-label", `Chapter ${ch}`);
    chip.setAttribute("aria-pressed", String(isSelected));
    chip.innerHTML = `<span class="chip-text">${ch}</span>`;
    chip.addEventListener("click", () => selectChapter(ch));
    chapterSelect.appendChild(chip);
  });
}

function selectRange(rangeIndex: number): void {
  const ranges = getChapterRanges();
  if (rangeIndex < 0 || rangeIndex >= ranges.length) return;

  if (rangeIndex !== activeRangeIndex) {
    activeRangeIndex = rangeIndex;
    renderRangeTabs();
    renderChapterGrid();
  }

  const rangeChapters = ranges[rangeIndex].chapters;
  if (selectedChapter === null || !rangeChapters.includes(selectedChapter)) {
    selectChapter(rangeChapters[0]);
  }
}

function initSetupScreen(): void {
  renderRangeTabs();
  renderChapterGrid();

  // Mode chip listeners
  modeSelect.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const mode = (chip as HTMLElement).dataset.mode as QuizMode;
      selectMode(mode);
    });
  });

  // Fork buttons
  studyBtn.addEventListener("click", handleStudy);
  quizBtn.addEventListener("click", handleQuizFork);

  // Start button
  startBtn.addEventListener("click", handleStart);

  // Word count input validation
  wordCountInput.addEventListener("input", () => {
    validateSetup();
  });

  // Always start on Chapter 1
  if (CHAPTERS.length > 0) {
    selectChapter(CHAPTERS[0]);
  }
}

async function ensureChapterWordCount(chapter: number): Promise<void> {
  if (!chapterWordCounts.has(chapter)) {
    try {
      const words = await loadChapter(chapter);
      chapterWordCounts.set(chapter, words.length);
    } catch {
      chapterWordCounts.set(chapter, 0);
    }
  }

  if (selectedChapter === chapter) {
    updateWordCountForChapter(chapter);
    validateSetup();
  }
}

function selectChapter(chapter: number): void {
  selectedChapter = chapter;

  const ranges = getChapterRanges();
  const targetRangeIndex = ranges.findIndex((r) => r.chapters.includes(chapter));
  if (targetRangeIndex !== -1 && targetRangeIndex !== activeRangeIndex) {
    activeRangeIndex = targetRangeIndex;
    renderRangeTabs();
    renderChapterGrid();
  }

  // Update tile selection in place (preserves focus & CSS transitions)
  chapterSelect.querySelectorAll(".chip").forEach((chip) => {
    const ch = Number((chip as HTMLElement).dataset.chapter);
    const isSelected = ch === chapter;
    chip.classList.toggle("selected", isSelected);
    chip.setAttribute("aria-pressed", String(isSelected));
  });

  // Show the fork buttons, hide quiz options
  actionFork.classList.remove("hidden");
  quizOptions.classList.add("hidden");

  updateWordCountForChapter(chapter);
  ensureChapterWordCount(chapter);
}

function updateWordCountForChapter(chapter: number): void {
  const count = chapterWordCounts.get(chapter) || 0;
  wordCountInput.value = String(count);
  wordCountInput.max = String(count);
  wordCountTotal.textContent = `of ${count} words`;
}

function handleQuizFork(): void {
  // Show quiz options (mode, word count, start)
  quizOptions.classList.remove("hidden");
  validateSetup();
}

function selectMode(mode: QuizMode): void {
  selectedMode = mode;

  modeSelect.querySelectorAll(".chip").forEach((chip) => {
    const m = (chip as HTMLElement).dataset.mode;
    chip.classList.toggle("selected", m === mode);
  });

  validateSetup();
}

function validateSetup(): void {
  const count = Number(wordCountInput.value);
  const maxCount = chapterWordCounts.get(selectedChapter || 0) || 0;
  const valid =
    selectedChapter !== null && count > 0 && count <= maxCount;

  startBtn.disabled = !valid;
}

// --- Study Logic ---

async function handleStudy(): Promise<void> {
  if (selectedChapter === null) return;

  const words = await loadChapter(selectedChapter);
  studyWords = words;
  studyPage = 0;
  studyTotalPages = Math.ceil(words.length / STUDY_PAGE_SIZE);

  studyTitle.textContent = `Chapter ${selectedChapter} — Study`;

  showScreen(studyScreen);
  renderStudyPage();
}

/** Append Japanese text with <wbr> hints at natural phrase/variant boundaries */
function appendJapaneseWithBreaks(container: HTMLElement, text: string): void {
  let segmentStart = 0;

  const flush = (end: number): void => {
    if (end > segmentStart) {
      if (container.childNodes.length > 0) {
        container.appendChild(document.createElement("wbr"));
      }
      container.appendChild(document.createTextNode(text.slice(segmentStart, end)));
      segmentStart = end;
    }
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "[") {
      flush(i);
    } else if (ch === "]" || ch === "/" || (ch === "、" && text[i + 1] !== "]")) {
      flush(i + 1);
    }
  }
  flush(text.length);
}

function renderStudyPage(): void {
  const start = studyPage * STUDY_PAGE_SIZE;
  const end = Math.min(start + STUDY_PAGE_SIZE, studyWords.length);
  const pageWords = studyWords.slice(start, end);

  // Update page info
  studyPageInfo.textContent = `${studyPage + 1} / ${studyTotalPages}`;

  // Update button states
  studyPrevBtn.disabled = studyPage === 0;
  if (studyPage >= studyTotalPages - 1) {
    studyNextBtn.textContent = "Exit";
  } else {
    studyNextBtn.textContent = "Next \u2192";
  }

  // Render rows
  studyTableBody.innerHTML = "";
  pageWords.forEach((word) => {
    const tr = document.createElement("tr");

    const englishTd = document.createElement("td");
    englishTd.className = "english-cell";
    englishTd.textContent = word.english.join(", ");

    const japaneseTd = document.createElement("td");
    japaneseTd.className = "japanese-cell";

    const kanaText = document.createElement("div");
    kanaText.className = "kana-text";
    appendJapaneseWithBreaks(kanaText, word.kana.join(", "));
    japaneseTd.appendChild(kanaText);

    if (word.kanji) {
      const kanjiText = document.createElement("div");
      kanjiText.className = "kanji-text";
      appendJapaneseWithBreaks(kanjiText, word.kanji);
      japaneseTd.appendChild(kanjiText);
    }

    tr.appendChild(englishTd);
    tr.appendChild(japaneseTd);
    studyTableBody.appendChild(tr);
  });
}

function studyPrevPage(): void {
  if (studyPage > 0) {
    studyPage--;
    renderStudyPage();
  }
}

function studyNextPage(): void {
  if (studyPage < studyTotalPages - 1) {
    studyPage++;
    renderStudyPage();
  } else {
    handleQuit();
  }
}

// --- Quiz Logic ---

async function handleStart(): Promise<void> {
  if (selectedChapter === null) return;

  const count = Number(wordCountInput.value);
  const words = await loadChapter(selectedChapter);

  // Shuffle and slice to the desired count
  const shuffled = shuffleArray([...words]).slice(0, count);

  state = {
    words: shuffled,
    currentIndex: 0,
    correctCount: 0,
    firstTryCorrect: 0,
    missedWordIds: new Set(),
    seenWordIds: new Set(),
    totalTarget: count,
    mode: selectedMode,
    isReviewPhase: false,
  };

  // Set mode badge
  modeBadge.textContent = selectedMode === "en-to-kana" ? "A→あ" : "あ→A";

  showScreen(quizScreen);
  showWord();
}

function updateProgress(): void {
  if (!state) return;

  const pct = Math.round((state.correctCount / state.totalTarget) * 100);
  progressBarFill.style.width = `${pct}%`;

  const word = state.words[state.currentIndex];
  const isReviewWord = state.isReviewPhase || (word && state.missedWordIds.has(word.id));

  if (isReviewWord) {
    progressText.textContent = `Review • ${state.correctCount} of ${state.totalTarget}`;
    progressText.classList.add("review-mode");
  } else {
    progressText.textContent = `${state.correctCount} of ${state.totalTarget}`;
    progressText.classList.remove("review-mode");
  }
}

function showWord(): void {
  if (!state) return;

  const word = state.words[state.currentIndex];
  state.seenWordIds.add(word.id);

  updateProgress();

  // Set prompt based on mode
  if (state.mode === "en-to-kana") {
    // Show English, user types kana
    promptText.textContent = word.english.join(" / ");
    answerInput.placeholder = "Type the kana...";
  } else {
    // Show kana, user types English
    promptText.textContent = word.kana.join(" / ");
    answerInput.placeholder = "Type in English...";
  }

  // Show kanji as supplement (in en-to-kana, hide it when the mandatory part has no kanji so it doesn't spoil the answer)
  if (word.kanji && (state.mode !== "en-to-kana" || hasMandatoryKanji(word.kanji))) {
    promptKanji.textContent = word.kanji;
    promptKanji.style.display = "";
  } else {
    promptKanji.textContent = "";
    promptKanji.style.display = "none";
  }

  // Clear and focus input
  answerInput.value = "";
  answerInput.focus();

  // Ensure overlay is hidden
  resultOverlay.classList.add("hidden");
}

function handleSubmit(): void {
  if (!state) return;

  // Empty input = skip
  if (answerInput.value.trim() === "") {
    handleSkip();
    return;
  }

  const rawInput = answerInput.value;
  const word = state.words[state.currentIndex];
  const isCorrect = checkAnswer(rawInput, word, state.mode);

  if (isCorrect) {
    if (!state.missedWordIds.has(word.id)) {
      state.firstTryCorrect++;
    }
    state.correctCount++;
    updateProgress();
  } else {
    if (!state.missedWordIds.has(word.id)) {
      state.missedWordIds.add(word.id);
    }
    // Re-queue the word at a random position among remaining words
    requeueWord(word);
  }

  showResult(isCorrect, word, rawInput);
}

function handleSkip(): void {
  if (!state) return;

  const word = state.words[state.currentIndex];
  if (!state.missedWordIds.has(word.id)) {
    state.missedWordIds.add(word.id);
  }
  // Skip = wrong answer, re-queue
  requeueWord(word);
  showResult(false, word, null);
}

function requeueWord(word: Word): void {
  if (!state) return;

  const remaining = state.words.length - state.currentIndex - 1;
  if (remaining > 0) {
    // Insert at a random position among the remaining words
    const insertOffset = 1 + Math.floor(Math.random() * remaining);
    const insertPos = state.currentIndex + insertOffset;
    state.words.splice(insertPos, 0, { ...word });
  } else {
    // No remaining words — just push to the end
    state.words.push({ ...word });
  }
}

function showResult(correct: boolean, word: Word, userInput?: string | null): void {
  // Style the result card
  resultCard.classList.remove("correct", "wrong");
  resultCard.classList.add(correct ? "correct" : "wrong");

  resultIcon.textContent = correct ? "✓" : "✗";
  resultLabel.textContent = correct ? "Correct!" : "Incorrect";

  // Show the correct answer(s)
  if (state?.mode === "en-to-kana") {
    resultAnswer.textContent = word.kana.join(" / ");
  } else {
    resultAnswer.textContent = word.english.join(" / ");
  }

  // Show kanji
  if (word.kanji) {
    resultKanji.textContent = word.kanji;
    resultKanji.style.display = "";
  } else {
    resultKanji.textContent = "";
    resultKanji.style.display = "none";
  }

  // Show user input if incorrect
  if (correct) {
    resultUserInput.classList.add("hidden");
    resultUserInput.style.display = "none";
    resultUserInput.textContent = "";
  } else {
    resultUserInput.style.display = "";
    if (userInput && userInput.trim().length > 0) {
      resultUserInput.className = "result-user-input";
      resultUserInput.textContent = "You typed: ";
      const typedSpan = document.createElement("span");
      typedSpan.className = "typed-text";
      typedSpan.textContent = userInput.trim();
      resultUserInput.appendChild(typedSpan);
    } else {
      resultUserInput.className = "result-user-input skipped";
      resultUserInput.textContent = "You skipped this question";
    }
  }

  // Show prompt reference (English in en-to-kana, Kana in kana-to-en)
  let referenceText = "";

  if (state?.mode === "en-to-kana" && word.english.length > 0) {
    referenceText = `English: ${word.english.join(", ")}`;
  } else if (state?.mode === "kana-to-en" && word.kana.length > 0) {
    referenceText = `Kana: ${word.kana.join(", ")}`;
  }

  if (referenceText) {
    resultAlts.textContent = referenceText;
    resultAlts.style.display = "";
  } else {
    resultAlts.textContent = "";
    resultAlts.style.display = "none";
  }

  // Show overlay
  resultOverlay.classList.remove("hidden");

  // Re-trigger animation
  resultCard.style.animation = "none";
  resultCard.offsetHeight;
  resultCard.style.animation = "";

  // Delay focus so the Enter keyup doesn't immediately trigger Continue
  setTimeout(() => continueBtn.focus(), 50);
}

function handleContinue(): void {
  if (!state) return;

  state.currentIndex++;

  // Check if quiz is over
  if (state.currentIndex >= state.words.length) {
    showResults();
    return;
  }

  // Check if we're entering review phase
  // (all original new words have been shown)
  if (state.seenWordIds.size >= state.totalTarget && !state.isReviewPhase) {
    state.isReviewPhase = true;
  }

  showWord();
}

function showResults(): void {
  if (!state) return;

  resultsScore.textContent = `${state.firstTryCorrect} / ${state.totalTarget}`;

  const pct = Math.round((state.firstTryCorrect / state.totalTarget) * 100);
  let message = "";
  if (pct === 100) message = "Perfect! すごい！🎉";
  else if (pct >= 80) message = "Great job! がんばった！💪";
  else if (pct >= 60) message = "Good effort! もうちょっと！📚";
  else message = "Keep practicing! ファイト！🔥";

  resultsDetail.textContent = `${pct}% — ${message}`;

  showScreen(resultsScreen);
}

function handleQuit(): void {
  state = null;
  showScreen(setupScreen);
}

// --- Event Listeners ---

function initQuizListeners(): void {
  // Submit answer
  submitBtn.addEventListener("click", handleSubmit);
  skipBtn.addEventListener("click", handleSkip);

  // Enter to submit OR continue
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (!resultOverlay.classList.contains("hidden")) {
        // Result is showing — continue
        handleContinue();
      } else if (!quizScreen.classList.contains("hidden")) {
        // Quiz is active — submit
        handleSubmit();
      }
    }
  });

  // Continue button
  continueBtn.addEventListener("click", handleContinue);

  // Quit button
  quitBtn.addEventListener("click", handleQuit);

  // Restart button
  restartBtn.addEventListener("click", handleQuit);

  // Retry button
  retryBtn.addEventListener("click", handleStart);
}

function initStudyListeners(): void {
  studyBackBtn.addEventListener("click", handleQuit);
  studyPrevBtn.addEventListener("click", studyPrevPage);
  studyNextBtn.addEventListener("click", studyNextPage);

  // Arrow keys to browse pages (stops on first/last page without exiting)
  document.addEventListener("keydown", (e) => {
    if (studyScreen.classList.contains("hidden")) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      studyPrevPage();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (studyPage < studyTotalPages - 1) {
        studyNextPage();
      }
    }
  });
}

// --- Init ---

function init(): void {
  initSetupScreen();
  initQuizListeners();
  initStudyListeners();
}

init();
