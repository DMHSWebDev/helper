// Wordle-like game - Phase 1
// Basic board rendering, keyboard input, JSON word load, evaluation & messages

const ROWS = 6;
const COLS = 5;

const boardEl = document.getElementById('board');
const messageEl = document.getElementById('message');
const keyboardEl = document.getElementById('keyboard');

let wordsData = { solutions: [] };
// Built-in fallback so the game works when opened directly via file://
const FALLBACK_WORDS = {
    solutions: [
        'apple', 'brick', 'crane', 'dodge', 'eager', 'flame', 'globe', 'hover', 'ivory', 'jolly',
        'knead', 'lemon', 'mango', 'nylon', 'ocean', 'piano', 'queen', 'rival', 'slate', 'trace',
        'ultra', 'vivid', 'whale', 'xenon', 'yield', 'zesty'
    ]
};
let target = '';
let currentRow = 0;
let currentCol = 0;
let grid = Array.from({ length: ROWS }, () => Array(COLS).fill(''));
let locked = false;
let busy = false; // prevents input during async validation
const validityCache = {}; // in-memory cache for dictionary lookups
const DICT_API = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
// Keep the actual target out of the main thread by delegating to a Web Worker
let targetIndex = -1;
let worker = null;
let workerReady = false;

// Stats & persistence
const LS_STATS_KEY = 'wordle.stats.v1';
let stats = {
    games: 0,
    wins: 0,
    streak: 0,
    best: 0,
    guessCounts: [], // guesses taken on wins
    lastGuesses: null
};
let currentGuesses = 0; // guesses in the current round

function loadStats() {
    try {
        const raw = localStorage.getItem(LS_STATS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            stats = { ...stats, ...parsed };
        }
    } catch { }
}

function saveStats() {
    try {
        localStorage.setItem(LS_STATS_KEY, JSON.stringify(stats));
    } catch { }
}

function avg(arr) {
    if (!arr.length) return null;
    return Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100;
}

function renderStats() {
    const gamesEl = document.getElementById('statGames');
    const winsEl = document.getElementById('statWins');
    const streakEl = document.getElementById('statStreak');
    const bestEl = document.getElementById('statBest');
    const lastEl = document.getElementById('statLastGuesses');
    const avgEl = document.getElementById('statAvgGuesses');
    const curEl = document.getElementById('statCurrent');
    if (!gamesEl) return; // UI not present
    gamesEl.textContent = String(stats.games);
    winsEl.textContent = String(stats.wins);
    streakEl.textContent = String(stats.streak);
    bestEl.textContent = String(stats.best);
    lastEl.textContent = stats.lastGuesses == null ? '-' : String(stats.lastGuesses);
    const a = avg(stats.guessCounts);
    avgEl.textContent = a == null ? '-' : String(a);
    if (curEl) curEl.textContent = String(currentGuesses || 0);
}

function recordWin(guesses) {
    stats.games += 1;
    stats.wins += 1;
    stats.streak += 1;
    if (stats.streak > stats.best) stats.best = stats.streak;
    stats.lastGuesses = guesses;
    stats.guessCounts.push(guesses); // include in per-game average
    saveStats();
    renderStats();
}

function recordLoss() {
    stats.games += 1;
    stats.streak = 0;
    stats.lastGuesses = currentGuesses || ROWS;
    stats.guessCounts.push(stats.lastGuesses); // count toward average per game
    saveStats();
    renderStats();
}

function setMessage(msg) {
    messageEl.textContent = msg;
}

function makeBoard() {
    boardEl.innerHTML = '';
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const tile = document.createElement('div');
            tile.className = 'tile';
            tile.id = `tile-${r}-${c}`;
            tile.setAttribute('role', 'gridcell');
            boardEl.appendChild(tile);
        }
    }
}

function renderRow(row) {
    for (let c = 0; c < COLS; c++) {
        const el = document.getElementById(`tile-${row}-${c}`);
        el.textContent = grid[row][c];
        el.classList.toggle('filled', !!grid[row][c]);
    }
}

function buildKeyboard() {
    const rows = [
        'QWERTYUIOP',
        'ASDFGHJKL',
        'ENTERZXCVBNMDELETE'
    ];
    keyboardEl.innerHTML = '';
    rows.forEach(row => {
        for (const ch of row) {
            let label = ch;
            let classes = 'key';
            if (ch === 'E') {
                // Will handle entire word ENTER token later
            }
            if (ch === 'E' && row.includes('ENTER')) {
                continue;
            }
            if (ch === 'D' && row.includes('DELETE')) {
                continue;
            }
            if (row === 'ENTERZXCVBNMDELETE') {
                // Render as two special keys and letters between
                // We'll construct explicitly
                keyboardEl.appendChild(keyEl('ENTER', 'key wide', 'ENTER'));
                for (const m of 'ZXCVBNM') keyboardEl.appendChild(keyEl(m, 'key', m));
                keyboardEl.appendChild(keyEl('DEL', 'key wide', 'DELETE'));
                return;
            }
            keyboardEl.appendChild(keyEl(label, classes, label));
        }
    });
}

function keyEl(text, className, value) {
    const btn = document.createElement('button');
    btn.className = className;
    btn.textContent = text;
    btn.dataset.key = value;
    btn.addEventListener('click', () => handleKey(value));
    return btn;
}

function handleKey(key) {
    if (locked || busy) return;
    if (key === 'ENTER') return onEnter();
    if (key === 'BACKSPACE' || key === 'DELETE' || key === 'DEL') return onBackspace();
    if (/^[a-zA-Z]$/.test(key)) {
        onLetter(key.toLowerCase());
    }
}

function onLetter(ch) {
    if (currentCol >= COLS) return;
    grid[currentRow][currentCol] = ch;
    currentCol++;
    renderRow(currentRow);
}

function onBackspace() {
    if (currentCol === 0) return;
    currentCol--;
    grid[currentRow][currentCol] = '';
    renderRow(currentRow);
}

async function onEnter() {
    if (currentCol < COLS) {
        setMessage('Not enough letters');
        return;
    }
    const guess = grid[currentRow].join('');
    busy = true;
    setMessage('Checking dictionary…');
    const valid = await isValidWord(guess);
    if (!valid) {
        setMessage('Not in dictionary');
        busy = false;
        return;
    }
    setMessage('');
    lockRow();
    // This submission counts as a guess
    currentGuesses = currentRow + 1;
    renderStats();
    const { result, win } = await workerEvaluate(guess);
    paintResult(currentRow, result);
    updateKeyboardColors(result);

    if (win) {
        setMessage('You got it!');
        locked = true;
        recordWin(currentRow + 1);
        busy = false;
        return;
    }

    currentRow++;
    currentCol = 0;
    if (currentRow >= ROWS) {
        const reveal = await workerReveal();
        setMessage(`Out of tries. The word was ${reveal.toUpperCase()}`);
        locked = true;
        recordLoss();
    }
    busy = false;
}

function lockRow() {
    // Placeholder for flip animations later
}

async function isValidWord(w) {
    // Quick checks
    if (!/^[a-z]{5}$/.test(w)) return false;

    // If it's in our known lists, accept immediately
    if (wordsData.solutions.includes(w)) return true;

    // Check caches
    if (w in validityCache) return validityCache[w];
    const lsKey = `dict:${w}`;
    const cached = localStorage.getItem(lsKey);
    if (cached !== null) {
        const ok = cached === '1';
        validityCache[w] = ok;
        return ok;
    }

    // Online check against free dictionary API
    try {
        const resp = await fetch(DICT_API + w, { mode: 'cors' });
        const ok = resp.ok; // 200 = found, 404 = not found
        validityCache[w] = ok;
        localStorage.setItem(lsKey, ok ? '1' : '0');
        return ok;
    } catch (e) {
        // Offline/blocked: allow to keep the game playable
        setMessage('Dictionary offline; allowing any 5-letter word');
        validityCache[w] = true;
        return true;
    }
}

// Return array of statuses per position: 'correct' | 'present' | 'absent'
function evaluateGuess(guess, target) {
    const res = Array(COLS).fill('absent');
    const tArr = target.split('');
    const gArr = guess.split('');

    // First pass: mark correct and remove from pool
    const pool = {};
    for (let i = 0; i < COLS; i++) {
        if (gArr[i] === tArr[i]) {
            res[i] = 'correct';
            tArr[i] = null; // consumed
        }
    }
    // Count remaining letters in target
    for (const ch of tArr) {
        if (!ch) continue;
        pool[ch] = (pool[ch] || 0) + 1;
    }
    // Second pass: present if available in pool
    for (let i = 0; i < COLS; i++) {
        if (res[i] === 'correct') continue;
        const ch = gArr[i];
        if (pool[ch] > 0) {
            res[i] = 'present';
            pool[ch]--;
        }
    }
    return res;
}

function paintResult(row, result) {
    for (let c = 0; c < COLS; c++) {
        const el = document.getElementById(`tile-${row}-${c}`);
        el.classList.remove('correct', 'present', 'absent');
        el.classList.add(result[c]);
    }
}

function updateKeyboardColors(result) {
    // Prefer highest precedence: correct > present > absent
    const precedence = { absent: 0, present: 1, correct: 2 };
    for (let c = 0; c < COLS; c++) {
        const ch = grid[currentRow][c].toUpperCase();
        const status = result[c];
        const btn = [...keyboardEl.querySelectorAll('[data-key]')]
            .find(b => b.dataset.key === ch || (b.dataset.key.length === 1 && b.dataset.key.toUpperCase() === ch));
        if (!btn) continue;
        const current = btn.dataset.status || 'unknown';
        if (precedence[status] > precedence[current] || current === 'unknown') {
            btn.dataset.status = status;
            btn.classList.remove('correct', 'present', 'absent');
            btn.classList.add(status);
        }
    }
}

function attachEvents() {
    document.addEventListener('keydown', (e) => {
        // Ignore typing in inputs/textareas
        const t = e.target;
        const tag = t && t.tagName;
        if (t && (t.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return;
        if (locked) return;
        let key = e.key;
        if (key === 'Enter') key = 'ENTER';
        if (key === 'Backspace') key = 'BACKSPACE';
        if (key.length === 1 && /^[a-zA-Z]$/.test(key)) key = key.toUpperCase();
        handleKey(key);
    });

    // New Game button
    const newBtn = document.getElementById('newGameBtn');
    if (newBtn) newBtn.addEventListener('click', () => newGame());

    // Reset Stats button
    const resetBtn = document.getElementById('resetStatsBtn');
    if (resetBtn) resetBtn.addEventListener('click', () => {
        // Clear stats
        stats = { games: 0, wins: 0, streak: 0, best: 0, guessCounts: [], lastGuesses: null };
        currentGuesses = 0;
        saveStats();
        renderStats();
    });
}

async function loadWords() {
    try {
        const resp = await fetch('words.json');
        if (!resp.ok) throw new Error('Failed to load words.json');
        wordsData = await resp.json();
    } catch (err) {
        console.error(err);
        // Fallback so game can run without a server
        wordsData = FALLBACK_WORDS;
        setMessage('Offline mode: using built-in word list');
    }
}

function pickTargetIndex() {
    const list = wordsData.solutions;
    targetIndex = Math.floor(Math.random() * list.length);
}

function initWorker() {
    return new Promise((resolve) => {
        try {
            worker = new Worker('worker.js');
        } catch (e) {
            console.warn('Worker not available, falling back to main thread', e);
            // Fallback: keep target in main thread (less secure)
            const list = wordsData.solutions;
            target = list[targetIndex];
            workerReady = false;
            resolve();
            return;
        }
        const onMsg = (e) => {
            const msg = e.data || {};
            if (msg.type === 'ready') {
                workerReady = true;
                worker.removeEventListener('message', onMsg);
                resolve();
            }
        };
        worker.addEventListener('message', onMsg);
        worker.postMessage({ type: 'init', solutions: wordsData.solutions, index: targetIndex });
    });
}

function workerEvaluate(guess) {
    return new Promise((resolve) => {
        if (!worker || !workerReady) {
            // Fallback to local evaluation
            const result = evaluateGuess(guess, target);
            resolve({ result, win: guess === target });
            return;
        }
        const handler = (e) => {
            const msg = e.data || {};
            if (msg.type === 'result') {
                worker.removeEventListener('message', handler);
                resolve(msg);
            }
        };
        worker.addEventListener('message', handler);
        worker.postMessage({ type: 'guess', guess });
    });
}

function workerReveal() {
    return new Promise((resolve) => {
        if (!worker || !workerReady) {
            resolve(target || '');
            return;
        }
        const handler = (e) => {
            const msg = e.data || {};
            if (msg.type === 'reveal') {
                worker.removeEventListener('message', handler);
                resolve(msg.word);
            }
        };
        worker.addEventListener('message', handler);
        worker.postMessage({ type: 'reveal' });
    });
}

async function init() {
    makeBoard();
    buildKeyboard();
    attachEvents();
    await loadWords();
    pickTargetIndex();
    await initWorker();
    loadStats();
    renderStats();
    setMessage('Guess the 5-letter word');
}

init();

// Utility: start a new round
function clearBoardUI() {
    // clear tiles
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const el = document.getElementById(`tile-${r}-${c}`);
            if (!el) continue;
            el.textContent = '';
            el.classList.remove('filled', 'correct', 'present', 'absent');
        }
    }
    // clear keyboard
    document.querySelectorAll('#keyboard [data-key]').forEach(btn => {
        btn.classList.remove('correct', 'present', 'absent');
        btn.dataset.status = '';
    });
}

async function newGame() {
    locked = false;
    busy = false;
    currentRow = 0;
    currentCol = 0;
    grid = Array.from({ length: ROWS }, () => Array(COLS).fill(''));
    currentGuesses = 0;
    clearBoardUI();
    setMessage('New round. Guess the 5-letter word');
    // reseed target and re-init worker or fallback target
    pickTargetIndex();
    if (worker && workerReady) {
        worker.postMessage({ type: 'init', solutions: wordsData.solutions, index: targetIndex });
    } else {
        // fallback main-thread target
        const list = wordsData.solutions;
        target = list[targetIndex];
    }
    renderStats();
}
