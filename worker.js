// worker.js - holds the secret and evaluates guesses

let solutions = [];
let idx = -1;
let secret = '';

self.addEventListener('message', (e) => {
    const msg = e.data || {};
    if (msg.type === 'init') {
        solutions = Array.isArray(msg.solutions) ? msg.solutions : [];
        idx = typeof msg.index === 'number' ? msg.index : -1;
        secret = solutions[idx] || '';
        self.postMessage({ type: 'ready' });
    } else if (msg.type === 'guess') {
        const guess = (msg.guess || '').toLowerCase();
        const result = evaluate(guess, secret);
        const win = guess === secret;
        self.postMessage({ type: 'result', result, win });
    } else if (msg.type === 'reveal') {
        self.postMessage({ type: 'reveal', word: secret });
    }
});

// Return array of statuses per position: 'correct' | 'present' | 'absent'
function evaluate(guess, target) {
    const COLS = 5;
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
