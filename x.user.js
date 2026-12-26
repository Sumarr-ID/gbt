// ==UserScript==
// @name         Chess.com Style Analyzer v3 (Stockfish 19 WASM)
// @namespace    https://github.com/Sumarr-ID/chess-analyzer
// @version      3.2.0
// @description  Analisis papan catur lokal dengan Stockfish 19 Lite WASM, panah dan badge SVG. Untuk latihan/review, bukan bantuan saat bermain melawan manusia.
// @author       Sumarr-ID
// @license      GPL-3.0-or-later
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      unpkg.com
// @connect      cdn.jsdelivr.net
// ==/UserScript==

(function () {
    'use strict';

    // =========================================================================
    // 1. KONSTANTA & UTILITAS PAPAN
    // =========================================================================
    const FILES = 'abcdefgh';
    const START_BOARD = 'rnbqkbnrpppppppp................................PPPPPPPPRNBQKBNR'.split('');
    const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
    const MATE_SCORE = 30000;

    const idx = (f, r) => (7 - r) * 8 + f;
    const fileOf = (i) => i % 8;
    const rankOf = (i) => 7 - Math.floor(i / 8);
    const sqName = (i) => FILES[fileOf(i)] + (rankOf(i) + 1);
    const sqFromName = (s) => idx(FILES.indexOf(s[0]), Number(s[1]) - 1);
    const colorOf = (ch) => (ch === '.' ? null : (ch === ch.toUpperCase() ? 'w' : 'b'));
    const other = (c) => (c === 'w' ? 'b' : 'w');
    const sameBoard = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

    function parseUci(m) {
        if (!m || m.length < 4 || m === '(none)' || m === '0000') return null;
        return { from: sqFromName(m.slice(0, 2)), to: sqFromName(m.slice(2, 4)), promo: m[4] || '' };
    }

    function applyUci(board, uci) {
        const mv = parseUci(uci);
        if (!mv) return board.slice();
        const b = board.slice();
        const pc = b[mv.from];
        const isPawn = pc === 'P' || pc === 'p', isKing = pc === 'K' || pc === 'k';
        if (isPawn && fileOf(mv.from) !== fileOf(mv.to) && b[mv.to] === '.') b[idx(fileOf(mv.to), rankOf(mv.from))] = '.';
        if (isKing && Math.abs(fileOf(mv.to) - fileOf(mv.from)) === 2) {
            const rank = rankOf(mv.from), kingSide = fileOf(mv.to) > fileOf(mv.from);
            b[idx(kingSide ? 5 : 3, rank)] = b[idx(kingSide ? 7 : 0, rank)];
            b[idx(kingSide ? 7 : 0, rank)] = '.';
        }
        b[mv.to] = mv.promo ? (colorOf(pc) === 'w' ? mv.promo.toUpperCase() : mv.promo.toLowerCase()) : pc;
        b[mv.from] = '.';
        return b;
    }

    function boardToFen(board, turn, rights, ep) {
        const rows = [];
        for (let r = 0; r < 8; r++) {
            let s = '', empty = 0;
            for (let f = 0; f < 8; f++) {
                const ch = board[r * 8 + f];
                if (ch === '.') { empty++; }
                else { if (empty) s += empty; empty = 0; s += ch; }
            }
            if (empty) s += empty;
            rows.push(s);
        }
        return rows.join('/') + ' ' + turn + ' ' + (rights || '-') + ' ' + (ep || '-') + ' 0 1';
    }

    function kingAttacked(board, color) {
        const king = color === 'w' ? 'K' : 'k';
        const k = board.indexOf(king);
        if (k < 0) return false;
        const kf = fileOf(k), kr = rankOf(k);
        const enemy = (ch, set) => ch !== '.' && colorOf(ch) !== color && set.indexOf(ch.toLowerCase()) >= 0;
        const pr = color === 'w' ? kr + 1 : kr - 1;
        for (const df of [-1, 1]) {
            const f = kf + df;
            if (f >= 0 && f < 8 && pr >= 0 && pr < 8 && enemy(board[idx(f, pr)], 'p')) return true;
        }
        for (const [df, dr] of [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]]) {
            const f = kf + df, r = kr + dr;
            if (f >= 0 && f < 8 && r >= 0 && r < 8 && enemy(board[idx(f, r)], 'n')) return true;
        }
        for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
            if (!df && !dr) continue;
            const f = kf + df, r = kr + dr;
            if (f >= 0 && f < 8 && r >= 0 && r < 8 && enemy(board[idx(f, r)], 'k')) return true;
        }
        const rays = [[1,0,'rq'],[-1,0,'rq'],[0,1,'rq'],[0,-1,'rq'],[1,1,'bq'],[1,-1,'bq'],[-1,1,'bq'],[-1,-1,'bq']];
        for (const [df, dr, set] of rays) {
            let f = kf + df, r = kr + dr;
            while (f >= 0 && f < 8 && r >= 0 && r < 8) {
                const ch = board[idx(f, r)];
                if (ch !== '.') { if (enemy(ch, set)) return true; break; }
                f += df; r += dr;
            }
        }
        return false;
    }

    function attacksSquare(board, from, to) {
        if (from === to || from < 0 || from > 63 || to < 0 || to > 63) return false;
        const pc = board[from];
        if (!pc || pc === '.') return false;
        const kind = pc.toLowerCase(), color = colorOf(pc);
        const ff = fileOf(from), fr = rankOf(from), tf = fileOf(to), tr = rankOf(to);
        const df = tf - ff, dr = tr - fr;
        if (kind === 'p') return tr === fr + (color === 'w' ? 1 : -1) && Math.abs(df) === 1;
        if (kind === 'n') return (Math.abs(df) === 1 && Math.abs(dr) === 2) || (Math.abs(df) === 2 && Math.abs(dr) === 1);
        if (kind === 'k') return Math.max(Math.abs(df), Math.abs(dr)) === 1;
        const slide = (sf, sr) => {
            let f = ff + sf, r = fr + sr;
            while (f >= 0 && f < 8 && r >= 0 && r < 8) {
                if (f === tf && r === tr) return true;
                if (board[idx(f, r)] !== '.') return false;
                f += sf; r += sr;
            }
            return false;
        };
        if ((kind === 'b' || kind === 'q') && Math.abs(df) === Math.abs(dr) && df !== 0) return slide(Math.sign(df), Math.sign(dr));
        if ((kind === 'r' || kind === 'q') && ((df === 0) !== (dr === 0))) return slide(Math.sign(df), Math.sign(dr));
        return false;
    }

    function attackersOf(board, sq, color) {
        const out = [];
        for (let i = 0; i < 64; i++) {
            const ch = board[i];
            if (ch !== '.' && colorOf(ch) === color && attacksSquare(board, i, sq)) out.push(i);
        }
        return out;
    }

    function materialOf(board, color) {
        let m = 0;
        for (const c of board) if (c !== '.' && colorOf(c) === color) m += PIECE_VALUE[c.toLowerCase()] || 0;
        return m;
    }

    // =========================================================================
    // 2. SKOR, WIN%, AKURASI & 12 KLASIFIKASI CHESS.COM
    // =========================================================================
    function lineScore(l) {
        if (l.mate !== null && l.mate !== undefined) return l.mate > 0 ? MATE_SCORE - l.mate : -MATE_SCORE + Math.abs(l.mate);
        return l.cp === null || l.cp === undefined ? 0 : l.cp;
    }

    function winPct(cp) {
        const c = Math.max(-1000, Math.min(1000, cp));
        return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
    }

    function moveAccuracy(winLoss) {
        const a = 103.1668 * Math.exp(-0.04354 * Math.max(0, winLoss)) - 3.1669;
        return Math.max(0, Math.min(100, a));
    }

    const REVIEW_CLASSES = ['brilliant', 'great', 'best', 'excellent', 'good', 'book', 'tricky', 'forced', 'inaccuracy', 'mistake', 'miss', 'blunder'];

    /**
     * Klasifikasi 12 kategori Chess.com untuk langkah yang sudah dimainkan:
     * brilliant, great, best, excellent, good, book, tricky, forced, inaccuracy, mistake, miss, blunder
     */
    function classifyMoveFull(boardBefore, playedUci, bestUci, lines, opts = {}) {
        if (!playedUci) return 'good';
        const mv = parseUci(playedUci);
        if (!mv) return 'good';
        const pc = boardBefore[mv.from];
        if (!pc || pc === '.') return 'good';

        // Book/Forced tidak ditebak dari jumlah MultiPV. Harus ada opening DB /
        // generator langkah legal yang benar; jika belum tersedia, jangan beri label palsu.

        const l0 = lines && lines[0];
        if (!l0) return 'good';

        // Cek langkah persis sama dengan best engine
        if (playedUci === bestUci) {
            // Cek Brilliant: pengorbanan material >= 2 tapi win tetap bagus & tidak sedang menang telak
            const w0 = winPct(lineScore(l0));
            if (w0 >= 45 && w0 < 95 && l0.mate === null && l0.pv && l0.pv.length >= 2) {
                try {
                    const b2 = applyUci(applyUci(boardBefore, l0.pv[0]), l0.pv[1]);
                    const my = colorOf(pc), opp = other(my);
                    const gave = (materialOf(boardBefore, my) - materialOf(boardBefore, opp)) -
                                 (materialOf(b2, my) - materialOf(b2, opp));
                    if (gave >= 2) return 'brilliant';
                } catch (e) {}
            }
            // Cek Great: mate dalam 2 langkah
            if (l0.mate > 0 && l0.mate <= 2) return 'great';
            // Cek Great: kemenangan mutlak atau satu-satunya langkah yang menyelamatkan
            if (l0.mate > 0 && l0.mate <= 5) return 'great';
            return 'best';
        }

        // Cari langkah yang dimainkan di daftar lines
        const played = lines.find(l => l.move === playedUci);
        // MultiPV hanya memuat beberapa kandidat. Langkah yang tidak masuk daftar
        // bukan otomatis blunder; hasilnya belum cukup untuk memberi label akurat.
        if (!played) return 'good';

        const bestWin = winPct(lineScore(l0));
        const playedWin = winPct(lineScore(played));
        const loss = Math.max(0, bestWin - playedWin);
        const acc = moveAccuracy(loss);

        // Miss: sebelumnya ada mate 1-3 tapi tidak diambil
        if (l0.mate > 0 && l0.mate <= 3 && loss >= 5) return 'miss';
        // Miss: ada kesempatan menang besar (win > 75%) tapi jadi turun drastis
        if (bestWin >= 80 && playedWin <= 60 && loss >= 15) return 'miss';

        // Blunder / Mistake / Inaccuracy berdasarkan loss win%
        if (loss >= 25 || acc < 35) return 'blunder';
        if (loss >= 12 || acc < 55) return 'mistake';
        if (loss >= 5 || acc < 75) return 'inaccuracy';

        // Tricky: langkah alternatif yang hanya menyisakan 1 balasan bagus untuk lawan
        if (opts.tricky && loss >= 1.5 && loss <= 6 && playedWin >= 45) return 'tricky';

        // Excellent / Good
        if (loss <= 1.2 && acc >= 92) return 'excellent';
        return 'good';
    }

    // =========================================================================
    // 3. ADAPTER PAPAN
    // =========================================================================
    function isVisible(r) { return r.width >= 120 && r.height >= 120 && r.bottom > 0 && r.right > 0; }

    function readChessCom() {
        const el = document.querySelector('wc-chess-board, chess-board');
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (!isVisible(rect)) return null;
        const flipped = el.classList.contains('flipped');
        const board = new Array(64).fill('.');
        const cw = rect.width / 8, ch = rect.height / 8;
        let count = 0;
        for (const p of el.querySelectorAll('.piece')) {
            let code = null, sq = null;
            for (const c of p.classList) {
                if (/^[wb][pnbrqk]$/.test(c)) code = c;
                else {
                    const m = /^square-([1-8])([1-8])$/.exec(c);
                    if (m) sq = [Number(m[1]) - 1, Number(m[2]) - 1];
                }
            }
            const ds = p.getAttribute('data-square') || p.getAttribute('data-sq');
            if (!sq && ds && /^[a-h][1-8]$/.test(ds)) sq = [FILES.indexOf(ds[0]), Number(ds[1]) - 1];
            if (!code) {
                const dp = p.getAttribute('data-piece');
                if (dp && /^[wb][pnbrqk]$/i.test(dp)) code = dp.toLowerCase();
            }
            if (!sq && cw > 0 && ch > 0) {
                const r = p.getBoundingClientRect();
                const col = Math.floor((r.left + r.width / 2 - rect.left) / cw);
                const row = Math.floor((r.top + r.height / 2 - rect.top) / ch);
                if (col >= 0 && col < 8 && row >= 0 && row < 8) sq = [flipped ? 7 - col : col, flipped ? 7 - row : row];
            }
            if (!code || !sq) continue;
            board[idx(sq[0], sq[1])] = code[0] === 'w' ? code[1].toUpperCase() : code[1];
            count++;
        }
        if (count < 2) return null;
        const last = [];
        for (const h of el.querySelectorAll('.highlight')) {
            for (const c of h.classList) {
                const m = /^square-([1-8])([1-8])$/.exec(c);
                if (m) last.push(idx(Number(m[1]) - 1, Number(m[2]) - 1));
            }
        }
        return { board, last: last.length === 2 ? last : [], bottom: flipped ? 'b' : 'w', flipped, el, rect, kind: 'chess.com' };
    }

    function readLichess() {
        let cb = document.querySelector('.main-board cg-board') || document.querySelector('cg-board');
        if (!cb) return null;
        const rect = cb.getBoundingClientRect();
        if (!isVisible(rect)) return null;
        const wrap = cb.closest('.cg-wrap');
        const flipped = !!(wrap && wrap.classList.contains('orientation-black'));
        const cw = rect.width / 8, ch = rect.height / 8;
        const toIdx = (el) => {
            const r = el.getBoundingClientRect();
            const c = Math.floor((r.left + r.width / 2 - rect.left) / cw);
            const rw = Math.floor((r.top + r.height / 2 - rect.top) / ch);
            if (c < 0 || c > 7 || rw < 0 || rw > 7) return -1;
            return flipped ? (7 - rw) * 8 + (7 - c) : rw * 8 + c;
        };
        const board = new Array(64).fill('.');
        const roles = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };
        let count = 0;
        for (const p of cb.querySelectorAll('piece')) {
            const cl = p.classList;
            if (cl.contains('ghost') || cl.contains('dragging')) return null;
            if (cl.contains('fading')) continue;
            const white = cl.contains('white'), black = cl.contains('black');
            let role = null;
            for (const c of cl) if (roles[c]) role = roles[c];
            if (!role || white === black) continue;
            const i = toIdx(p);
            if (i < 0) continue;
            board[i] = white ? role.toUpperCase() : role;
            count++;
        }
        if (count < 2) return null;
        const last = [];
        for (const s of cb.querySelectorAll('square.last-move')) {
            const i = toIdx(s);
            if (i >= 0) last.push(i);
        }
        return { board, last: last.length === 2 ? last : [], bottom: flipped ? 'b' : 'w', flipped, el: cb, rect, kind: 'lichess' };
    }

    function readBoard() {
        try { return readChessCom() || readLichess(); } catch (e) { return null; }
    }

    // =========================================================================
    // 4. TRACKER POSISI
    // =========================================================================
    class PositionTracker {
        reset() {
            this.prev = null; this.turn = null; this.turnGuessed = false;
            this.lost = { K: false, Q: false, k: false, q: false }; this.ep = '-';
        }
        constructor() { this.reset(); }
        observe(board, last, bottom) {
            const atStart = sameBoard(board, START_BOARD);
            if (atStart) { this.reset(); this.turn = 'w'; }
            else if (this.prev && !sameBoard(this.prev, board)) {
                let w = false, b = false;
                for (let i = 0; i < 64; i++) {
                    if (board[i] !== '.' && board[i] !== this.prev[i]) {
                        if (colorOf(board[i]) === 'w') w = true; else b = true;
                    }
                }
                const mover = w === b ? null : (w ? 'w' : 'b');
                if (mover) this.turn = other(mover);
                let changed = 0;
                for (let i = 0; i < 64; i++) if (board[i] !== this.prev[i]) changed++;
                if (changed > 4) this.lost = { K: false, Q: false, k: false, q: false };
            }
            if (last && last.length === 2) {
                const occ = last.filter(i => board[i] !== '.');
                if (occ.length === 1) this.turn = other(colorOf(board[occ[0]]));
            }
            if (!this.turn) { this.turn = bottom || 'w'; this.turnGuessed = true; }
            if (kingAttacked(board, other(this.turn))) {
                if (kingAttacked(board, this.turn)) return null;
                this.turn = other(this.turn);
                this.turnGuessed = true;
            }
            const need = { K: [60, 'K', 63, 'R'], Q: [60, 'K', 56, 'R'], k: [4, 'k', 7, 'r'], q: [4, 'k', 0, 'r'] };
            let rights = '';
            for (const key of ['K', 'Q', 'k', 'q']) {
                const [ki, kc, ri, rc] = need[key];
                if (board[ki] !== kc || board[ri] !== rc) this.lost[key] = true;
                if (!this.lost[key]) rights += key;
            }
            this.ep = '-';
            if (last && last.length === 2) {
                for (const [a, b] of [[last[0], last[1]], [last[1], last[0]]]) {
                    const pc = board[b];
                    if ((pc === 'P' || pc === 'p') && fileOf(a) === fileOf(b) && Math.abs(rankOf(a) - rankOf(b)) === 2 && board[a] === '.') {
                        const mid = idx(fileOf(a), (rankOf(a) + rankOf(b)) / 2);
                        if ((pc === 'P') === (this.turn === 'b')) this.ep = sqName(mid);
                    }
                }
            }
            this.prev = board.slice();
            return { fen: boardToFen(board, this.turn, rights, this.ep), turn: this.turn, turnGuessed: this.turnGuessed };
        }
    }

    function inferMove(prev, cur) {
        let w = false, b = false;
        for (let i = 0; i < 64; i++) {
            if (cur[i] !== '.' && cur[i] !== prev[i]) {
                if (colorOf(cur[i]) === 'w') w = true; else b = true;
            }
        }
        const mover = w === b ? null : (w ? 'w' : 'b');
        if (!mover) return null;
        const froms = [], tos = [];
        for (let i = 0; i < 64; i++) {
            if (prev[i] !== '.' && colorOf(prev[i]) === mover && prev[i] !== cur[i]) froms.push(i);
            if (cur[i] !== '.' && colorOf(cur[i]) === mover && cur[i] !== prev[i]) tos.push(i);
        }
        for (const f of froms) {
            for (const t of tos) {
                if (f === t) continue;
                const pc = prev[f];
                let promo = '';
                if ((pc === 'P' || pc === 'p') && (rankOf(t) === 7 || rankOf(t) === 0) && cur[t].toLowerCase() !== 'p') promo = cur[t].toLowerCase();
                const uci = sqName(f) + sqName(t) + promo;
                if (sameBoard(applyUci(prev, uci), cur)) return uci;
            }
        }
        return null;
    }

    // =========================================================================
    // 5. ENGINE STOCKFISH 19 WASM
    // =========================================================================
    const SF_URLS = [
        ['https://unpkg.com/stockfish@19.0.2/bin/stockfish-19-lite-single.js', 'https://unpkg.com/stockfish@19.0.2/bin/stockfish-19-lite-single.wasm'],
        ['https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/stockfish-19-lite-single.js', 'https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/stockfish-19-lite-single.wasm']
    ];

    function gmFetch(url, type) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest === 'function') {
                GM_xmlhttpRequest({
                    method: 'GET', url, responseType: type === 'text' ? 'text' : 'arraybuffer', timeout: 120000,
                    onload: (r) => (r.status >= 200 && r.status < 300 && r.response ? resolve(r.response) : reject(new Error('HTTP ' + r.status))),
                    onerror: () => reject(new Error('Network error')),
                    ontimeout: () => reject(new Error('Timeout'))
                });
            } else {
                fetch(url).then(r => r.ok ? (type === 'text' ? r.text() : r.arrayBuffer()) : Promise.reject(new Error('HTTP ' + r.status))).then(resolve, reject);
            }
        });
    }

    async function bootStockfish(onStatus) {
        const cacheKey = 'sf19_cache_v31';
        let jsText = null, wasmBuf = null;
        try {
            const cached = GM_getValue(cacheKey, null);
            if (cached && cached.js && cached.wasm) {
                jsText = cached.js;
                const bin = atob(cached.wasm);
                wasmBuf = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) wasmBuf[i] = bin.charCodeAt(i);
            }
        } catch (e) {}

        if (!jsText || !wasmBuf) {
            onStatus('Downloading Stockfish...');
            let err = [];
            for (const [jsUrl, wasmUrl] of SF_URLS) {
                try {
                    jsText = await gmFetch(jsUrl, 'text');
                    wasmBuf = await gmFetch(wasmUrl, 'bin');
                    break;
                } catch (e) { err.push(String(e)); }
            }
            if (!jsText || !wasmBuf) throw new Error('Gagal download: ' + err.join(', '));
            try {
                let binStr = '';
                const u8 = new Uint8Array(wasmBuf);
                for (let i = 0; i < u8.length; i += 8192) binStr += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
                GM_setValue(cacheKey, { js: jsText, wasm: btoa(binStr) });
            } catch (e) {}
        }

        onStatus('Starting engine...');
        const wasmUrl = URL.createObjectURL(new Blob([wasmBuf], { type: 'application/wasm' }));
        const jsUrl = URL.createObjectURL(new Blob([jsText], { type: 'text/javascript' })) + '#' + encodeURIComponent(wasmUrl);
        const worker = new Worker(jsUrl);
        let lineCb = null;
        worker.addEventListener('message', (e) => { if (typeof e.data === 'string' && lineCb) lineCb(e.data); });

        const waitFor = (pred, ms) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Engine timeout')), ms);
            const prev = lineCb;
            lineCb = (l) => { if (prev) prev(l); if (pred(l)) { clearTimeout(timer); lineCb = prev; resolve(l); } };
        });

        const uciOk = waitFor(l => l.trim() === 'uciok', 15000);
        worker.postMessage('uci');
        await uciOk;
        worker.postMessage('setoption name Hash value 64');
        worker.postMessage('setoption name Threads value 1');
        const ready = waitFor(l => l.trim() === 'readyok', 10000);
        worker.postMessage('isready');
        await ready;

        return {
            worker,
            async analyze(fen, depth = 13, multipv = 4) {
                return new Promise((resolve, reject) => {
                    const lines = new Map();
                    worker.postMessage('setoption name MultiPV value ' + multipv);
                    worker.postMessage('position fen ' + fen);
                    const timer = setTimeout(() => { worker.postMessage('stop'); reject(new Error('Timeout')); }, 15000);
                    const handler = (l) => {
                        if (l.startsWith('info ') && l.includes(' score ')) {
                            const t = l.split(/\s+/);
                            let mpv = 1, cp = null, mate = null, pv = [], d = 0;
                            for (let i = 0; i < t.length; i++) {
                                if (t[i] === 'multipv') mpv = Number(t[i + 1]);
                                else if (t[i] === 'depth') d = Number(t[i + 1]);
                                else if (t[i] === 'cp') cp = Number(t[i + 1]);
                                else if (t[i] === 'mate') mate = Number(t[i + 1]);
                                else if (t[i] === 'pv') { pv = t.slice(i + 1); break; }
                            }
                            if (pv.length) lines.set(mpv, { multipv: mpv, cp, mate, pv, depth: d, move: pv[0] });
                        } else if (l.startsWith('bestmove')) {
                            clearTimeout(timer);
                            lineCb = null;
                            const best = l.split(/\s+/)[1];
                            const list = Array.from(lines.values()).sort((a, b) => a.multipv - b.multipv);
                            resolve({ best, lines: list });
                        }
                    };
                    lineCb = handler;
                    worker.postMessage('go depth ' + depth);
                });
            }
        };
    }

    // =========================================================================
    // 6. OVERLAY GAYA CHESS.COM (PATH PANAH MENYATU + BELOK KUDA + 12 BADGE)
    // =========================================================================
    const COLORS = {
        brilliant: '#1baca6',   // teal
        great: '#5c8bb0',       // biru
        best: '#81b64c',        // hijau
        excellent: '#96bc4b',   // hijau muda
        good: '#95af8a',        // hijau pucat
        book: '#a88865',        // coklat
        tricky: '#f7c631',      // kuning
        forced: '#60a5fa',      // biru terang
        inaccuracy: '#f7c631',  // kuning
        mistake: '#e58f2a',     // oranye
        miss: '#ff7769',        // merah muda
        blunder: '#fa412d',     // merah
        alt: '#4ea8de',         // biru panah alternatif
        threat: '#e53935'       // merah ancaman
    };

    const ICONS = {
        brilliant: '!!',
        great: '!',
        best: '★',
        excellent: '✓',
        good: '✓',
        book: '📖',
        tricky: '?!',
        forced: '➤',
        inaccuracy: '?!',
        mistake: '?',
        miss: '✗',
        blunder: '??'
    };

    const DARK_TEXT_CLASSES = new Set(['tricky', 'inaccuracy', 'mistake']); // ikon gelap di lingkaran kuning

    const SVGNS = 'http://www.w3.org/2000/svg';
    const ovHost = document.createElement('div');
    ovHost.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:2147483000;';
    const ovSvg = document.createElementNS(SVGNS, 'svg');
    ovSvg.setAttribute('viewBox', '0 0 8 8');
    ovSvg.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;';
    ovHost.appendChild(ovSvg);

    let ovBoardEl = null, ovRaf = 0;
    function ovEnsureMounted() { if (!ovHost.isConnected) document.documentElement.appendChild(ovHost); }
    function ovPosition() {
        if (!ovBoardEl || !ovBoardEl.isConnected) { ovHost.style.width = '0'; ovHost.style.height = '0'; return; }
        const r = ovBoardEl.getBoundingClientRect();
        ovHost.style.left = r.left + 'px';
        ovHost.style.top = r.top + 'px';
        ovHost.style.width = r.width + 'px';
        ovHost.style.height = r.height + 'px';
    }
    function ovClear() {
        while (ovSvg.firstChild) ovSvg.removeChild(ovSvg.firstChild);
        if (ovRaf) { cancelAnimationFrame(ovRaf); ovRaf = 0; }
    }
    function elSvg(tag, attrs) {
        const e = document.createElementNS(SVGNS, tag);
        for (const k in attrs) e.setAttribute(k, attrs[k]);
        ovSvg.appendChild(e);
        return e;
    }

    /** Koordinat tengah kotak di viewBox 0..8 */
    function cellCenter(sq, flipped) {
        const f = fileOf(sq), r = rankOf(sq);
        return [(flipped ? 7 - f : f) + 0.5, (flipped ? r : 7 - r) + 0.5];
    }

    /**
     * Panah menyatu Chess.com: satu path batang + kepala segitiga.
     * Jika `knight` true dan langkah membentuk L (dx/dy = 1,2), gambar belok 2 segmen.
     */
    function ovDrawArrow(from, to, flipped, color, thickness, opacity, opts = {}) {
        const [fx, fy] = cellCenter(from, flipped);
        const [tx, ty] = cellCenter(to, flipped);
        const dx = tx - fx, dy = ty - fy;
        const absDx = Math.abs(dx), absDy = Math.abs(dy);
        const isKnight = opts.knight || (Math.abs(absDx - 1) < 0.01 && Math.abs(absDy - 2) < 0.01) || (Math.abs(absDx - 2) < 0.01 && Math.abs(absDy - 1) < 0.01);

        const headLen = thickness * 2.1;
        const headHalf = thickness * 1.35;

        function addArrowHead(x1, y1, x2, y2) {
            const ddx = x2 - x1, ddy = y2 - y1;
            const len = Math.hypot(ddx, ddy) || 1;
            const ux = ddx / len, uy = ddy / len;
            const bx = x2 - ux * headLen, by = y2 - uy * headLen;
            const px = -uy, py = ux;
            elSvg('polygon', {
                points: `${x2},${y2} ${bx + px * headHalf},${by + py * headHalf} ${bx - px * headHalf},${by - py * headHalf}`,
                fill: color, opacity: opacity, stroke: 'rgba(0,0,0,0.25)', 'stroke-width': 0.02
            });
            return { bx, by };
        }

        if (isKnight) {
            // Langkah L-shape: belok di sumbu dengan jarak terpanjang dulu, atau sebaliknya (pilih yang lebih alami)
            const firstVertical = absDy >= absDx;
            const cornerX = firstVertical ? fx : tx;
            const cornerY = firstVertical ? ty : fy;
            // Batang 2 segmen
            const p1 = `M ${fx} ${fy} L ${cornerX} ${cornerY} L ${tx} ${ty}`;
            elSvg('path', {
                d: p1, fill: 'none', stroke: color,
                'stroke-width': thickness, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
                opacity
            });
            // Kepala di ujung
            addArrowHead(cornerX, cornerY, tx, ty);
        } else {
            // Lurus / diagonal: satu path menyatu
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len, uy = dy / len;
            const startGap = 0.30, endGap = headLen;
            const lx1 = fx + ux * startGap, ly1 = fy + uy * startGap;
            const lx2 = tx - ux * endGap, ly2 = ty - uy * endGap;

            elSvg('line', {
                x1: lx1, y1: ly1, x2: lx2, y2: ly2,
                stroke: color, 'stroke-width': thickness, 'stroke-linecap': 'round', opacity
            });
            // Kepala segitiga mulus
            const px = -uy, py = ux;
            const bx = lx2, by = ly2;
            elSvg('polygon', {
                points: `${tx},${ty} ${bx + px * headHalf},${by + py * headHalf} ${bx - px * headHalf},${by - py * headHalf}`,
                fill: color, opacity, stroke: 'rgba(0,0,0,0.25)', 'stroke-width': 0.02
            });
        }
    }

    /** Badge bulat klasifikasi Chess.com (ukuran ~0.38 cell, pojok kanan atas kotak tujuan) */
    function ovDrawBadge(sq, flipped, cls) {
        const color = COLORS[cls] || COLORS.best;
        const [cx0, cy0] = cellCenter(sq, flipped);
        const cx = cx0 + 0.28, cy = cy0 - 0.28, rad = 0.21;
        elSvg('circle', { cx, cy, r: rad, fill: color, stroke: '#ffffff', 'stroke-width': 0.035 });

        const dark = DARK_TEXT_CLASSES.has(cls) || cls === 'book';
        const fg = dark ? '#292524' : '#ffffff';
        const text = (value, size = 0.27) => {
            const e = elSvg('text', {
                x: cx, y: cy + size * 0.34, 'text-anchor': 'middle',
                'font-size': size, 'font-weight': 900, fill: fg,
                'font-family': 'Arial, sans-serif', 'pointer-events': 'none'
            });
            e.textContent = value;
        };
        const path = (d, width = 0.075) => elSvg('path', {
            d, fill: 'none', stroke: fg, 'stroke-width': width,
            'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            'pointer-events': 'none'
        });
        // Shapes are vector-drawn so Android fonts/emoji cannot change their appearance.
        switch (cls) {
            case 'best':
                elSvg('path', { d: `M ${cx} ${cy-rad*.58} L ${cx+rad*.17} ${cy-rad*.17} L ${cx+rad*.58} ${cy-rad*.12} L ${cx+rad*.28} ${cy+rad*.15} L ${cx+rad*.37} ${cy+rad*.55} L ${cx} ${cy+rad*.34} L ${cx-rad*.37} ${cy+rad*.55} L ${cx-rad*.28} ${cy+rad*.15} L ${cx-rad*.58} ${cy-rad*.12} L ${cx-rad*.17} ${cy-rad*.17} Z`, fill: fg, stroke: 'none' });
                break;
            case 'excellent':
                path(`M ${cx-rad*.55} ${cy} l ${rad*.34} ${rad*.34} l ${rad*.78} ${-rad*.82}`, 0.095);
                break;
            case 'good':
                path(`M ${cx-rad*.55} ${cy} l ${rad*.34} ${rad*.34} l ${rad*.78} ${-rad*.82}`, 0.095);
                break;
            case 'miss':
                path(`M ${cx-rad*.42} ${cy-rad*.42} L ${cx+rad*.42} ${cy+rad*.42} M ${cx+rad*.42} ${cy-rad*.42} L ${cx-rad*.42} ${cy+rad*.42}`, 0.09);
                break;
            case 'book':
                path(`M ${cx} ${cy-rad*.43} Q ${cx-rad*.35} ${cy-rad*.58} ${cx-rad*.63} ${cy-rad*.36} L ${cx-rad*.63} ${cy+rad*.42} Q ${cx-rad*.3} ${cy+rad*.2} ${cx} ${cy+rad*.46} Q ${cx+rad*.3} ${cy+rad*.2} ${cx+rad*.63} ${cy+rad*.42} L ${cx+rad*.63} ${cy-rad*.36} Q ${cx+rad*.35} ${cy-rad*.58} ${cx} ${cy-rad*.43} Z`, 0.055);
                path(`M ${cx} ${cy-rad*.4} L ${cx} ${cy+rad*.43}`, 0.045);
                break;
            case 'forced':
                path(`M ${cx-rad*.45} ${cy} L ${cx+rad*.4} ${cy} M ${cx+rad*.08} ${cy-rad*.32} L ${cx+rad*.42} ${cy} L ${cx+rad*.08} ${cy+rad*.32}`, 0.085);
                break;
            default:
                text(ICONS[cls] || '!');
        }
    }

    function ovRender(boardEl, flipped, panahList, badgeInfo, threats) {
        ovEnsureMounted();
        ovBoardEl = boardEl;
        ovClear();
        ovPosition();
        if (!boardEl || !boardEl.isConnected) return;

        // Gambar panah alternatif dulu (biru), lalu panah utama (hijau) paling atas
        if (panahList && panahList.length) {
            for (let i = panahList.length - 1; i >= 0; i--) {
                const p = panahList[i];
                const isMain = i === 0;
                const col = COLORS[p.cls] || COLORS.best;
                ovDrawArrow(p.from, p.to, flipped, col, isMain ? 0.20 : 0.13, isMain ? 0.95 : 0.78, { knight: p.knight });
            }
        }

        // Panah ancaman merah tebal
        if (threats && threats.length) {
            for (const th of threats) {
                ovDrawArrow(th.from, th.to, flipped, COLORS.threat, 0.15, 0.85);
            }
        }

        // Badge klasifikasi (hanya saat bidak sudah mendarat)
        if (badgeInfo) {
            ovDrawBadge(badgeInfo.to, flipped, badgeInfo.cls);
        }

        const loop = () => {
            if (!ovBoardEl || !ovBoardEl.isConnected) { ovClear(); return; }
            ovPosition();
            ovRaf = requestAnimationFrame(loop);
        };
        ovRaf = requestAnimationFrame(loop);
    }

    // =========================================================================
    // 7. UI TOMBOL ON/OFF
    // =========================================================================
    const uiHost = document.createElement('div');
    uiHost.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483500;font-family:system-ui,Arial,sans-serif;';
    const uiBox = document.createElement('div');
    uiBox.style.cssText = 'background:#262421;color:#f0f0f0;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.5);padding:8px 10px;display:flex;align-items:center;gap:8px;font-size:13px;user-select:none;';
    const uiToggle = document.createElement('button');
    uiToggle.style.cssText = 'all:unset;cursor:pointer;padding:4px 10px;border-radius:6px;font-weight:700;font-size:12px;background:#81b64c;color:#111;';
    const uiSpeed = document.createElement('button');
    uiSpeed.style.cssText = 'all:unset;cursor:pointer;padding:4px 8px;border-radius:6px;font-weight:700;font-size:11px;background:#3b82f6;color:#fff;';
    const uiStatus = document.createElement('span');
    uiStatus.style.cssText = 'opacity:.85;font-size:12px;';
    uiBox.appendChild(uiToggle);
    uiBox.appendChild(uiSpeed);
    uiBox.appendChild(uiStatus);
    uiHost.appendChild(uiBox);

    let enabled = GM_getValue('cc_analyzer_enabled_v3', true);
    let engine = null, engineLoading = false, engineError = '';
    let lastSig = '', lastAnalyzedSig = '', busy = false;
    const SPEED_MODES = [
        { id: 'instant', label: 'Instant', depth: 7, multipv: 2 },
        { id: 'fast', label: 'Fast', depth: 9, multipv: 3 },
        { id: 'normal', label: 'Normal', depth: 13, multipv: 4 },
        { id: 'deep', label: 'Deep', depth: 17, multipv: 4 }
    ];
    let speedIndex = Math.max(0, SPEED_MODES.findIndex(x => x.id === GM_getValue('cc_analyzer_speed_v32', 'instant')));
    const speedMode = () => SPEED_MODES[speedIndex];

    function refreshUI() {
        uiToggle.textContent = enabled ? 'Analisis: ON' : 'Analisis: OFF';
        uiToggle.style.background = enabled ? '#81b64c' : '#555';
        uiToggle.style.color = enabled ? '#111' : '#ddd';
        uiSpeed.textContent = speedMode().label;
        uiSpeed.title = 'Ganti kecepatan analisis';
        if (!enabled) uiStatus.textContent = '';
        else if (engineError) uiStatus.textContent = 'Error';
        else if (engineLoading) uiStatus.textContent = 'Memuat...';
        else if (engine) uiStatus.textContent = 'Siap';
        else uiStatus.textContent = 'Menunggu papan';
    }
    function setStatus(s) { if (enabled && !engineError) uiStatus.textContent = s; }

    uiSpeed.addEventListener('click', () => {
        speedIndex = (speedIndex + 1) % SPEED_MODES.length;
        GM_setValue('cc_analyzer_speed_v32', speedMode().id);
        lastAnalyzedSig = '';
        ovClear();
        refreshUI();
    });

    uiToggle.addEventListener('click', () => {
        enabled = !enabled;
        GM_setValue('cc_analyzer_enabled_v3', enabled);
        if (!enabled) { ovClear(); lastSig = ''; }
        else { lastSig = ''; }
        refreshUI();
    });

    // =========================================================================
    // 8. LOOP UTAMA ANALISIS + BADGE SETELAH MENDARAT + PANAH BELOK KUDA
    // =========================================================================
    const tracker = new PositionTracker();
    let lastBoardSaved = null;
    let lastBestForPrev = null;
    let lastLinesForPrev = null;
    let lastLegalForPrev = null;

    function computeThreats(board, turn) {
        const opp = other(turn);
        const out = [];
        const seen = new Set();
        for (let i = 0; i < 64; i++) {
            const pc = board[i];
            if (!pc || pc === '.' || colorOf(pc) !== turn || pc.toLowerCase() === 'k') continue;
            const att = attackersOf(board, i, opp);
            if (!att.length) continue;
            const val = PIECE_VALUE[pc.toLowerCase()] || 0;
            const lowest = Math.min(...att.map(a => PIECE_VALUE[board[a].toLowerCase()] || 0));
            if (lowest < val || att.length > 1) {
                for (const a of att) {
                    const key = a + '-' + i;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out.push({ from: a, to: i });
                }
            }
        }
        out.sort((a, b) => (PIECE_VALUE[board[b.to].toLowerCase()] || 0) - (PIECE_VALUE[board[a.to].toLowerCase()] || 0));
        return out.slice(0, 3);
    }

    function buildPanahFromLines(board, lines) {
        const panahList = [];
        if (!lines || !lines.length) return panahList;
        const seen = new Set();
        const top = lines.slice(0, 3);
        for (let i = 0; i < top.length; i++) {
            const l = top[i];
            const mv = parseUci(l.move);
            if (!mv || seen.has(l.move)) continue;
            seen.add(l.move);
            const pc = board[mv.from];
            const isKnight = pc && (pc === 'N' || pc === 'n');
            panahList.push({
                from: mv.from, to: mv.to,
                cls: i === 0 ? 'best' : 'alt',
                knight: !!isKnight
            });
        }
        return panahList;
    }

    async function tickLoop() {
        if (!enabled) return;

        // Baca papan lebih dahulu, bahkan saat engine masih menganalisis.
        // Begitu posisi berubah, panah lama langsung dihapus.
        const rd = readBoard();
        if (!rd) {
            ovClear();
            lastSig = '';
            lastAnalyzedSig = '';
            return;
        }

        const obs = tracker.observe(rd.board, rd.last, rd.bottom);
        if (!obs) return;

        const sig = rd.board.join('') + obs.turn + (rd.flipped ? 'f' : 'n');
        if (sig !== lastSig) {
            lastSig = sig;
            ovClear();
        }

        // Jangan mulai analisis baru jika engine sedang sibuk.
        // Posisi terbaru tetap akan diproses pada putaran berikutnya.
        if (busy || sig === lastAnalyzedSig) return;

        busy = true;
        try {
            if (!engine) {
                engineLoading = true;
                engineError = '';
                refreshUI();
                engine = await bootStockfish(setStatus);
                engineLoading = false;
                refreshUI();
            }

            const mode = speedMode();
            setStatus(mode.label + '...');
            const res = await engine.analyze(obs.fen, mode.depth, mode.multipv);

            // Periksa ulang papan. Jangan tampilkan hasil posisi yang sudah berubah.
            const fresh = readBoard();
            if (!fresh || !sameBoard(fresh.board, rd.board)) return;

            const freshSig = fresh.board.join('') + obs.turn + (fresh.flipped ? 'f' : 'n');
            if (freshSig !== lastSig) return;

            const lines = res.lines;
            if (!lines.length) {
                lastAnalyzedSig = sig;
                setStatus('Siap');
                return;
            }

            // Deteksi langkah baru yang dimainkan sejak analisis posisi sebelumnya.
            let badgeInfo = null;
            if (lastBoardSaved && !sameBoard(lastBoardSaved, rd.board) && lastBestForPrev) {
                const played = inferMove(lastBoardSaved, rd.board);
                if (played) {
                    const mv = parseUci(played);
                    if (mv) {
                        const cls = classifyMoveFull(lastBoardSaved, played, lastBestForPrev, lastLinesForPrev, {
                            legalCount: null,
                            isBook: false,
                            tricky: false
                        });
                        badgeInfo = { to: mv.to, cls };
                    }
                }
            }

            const panahList = buildPanahFromLines(rd.board, lines);
            const threats = computeThreats(rd.board, obs.turn);
            ovRender(rd.el, rd.flipped, panahList, badgeInfo, threats);

            lastBoardSaved = rd.board.slice();
            lastBestForPrev = res.best;
            lastLinesForPrev = lines;
            lastAnalyzedSig = sig;
            setStatus('Siap');
        } catch (e) {
            engineError = String(e);
            setStatus('Error');
        } finally {
            busy = false;
        }
    }

    function tick() {
        if (enabled) {
            try { tickLoop(); } catch (e) {}
        }
        setTimeout(tick, 100);
    }

    // =========================================================================
    // 9. INIT
    // =========================================================================
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => document.body.appendChild(uiHost));
    } else {
        document.body.appendChild(uiHost);
    }
    refreshUI();
    setTimeout(tick, 250);

})();