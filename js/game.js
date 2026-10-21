// ============================================================
// Bobby Carrot 3: Evolution — HTML5 Game Engine
// Mobile rules plus PC rules verified from the preserved EXE; see docs/QUICK_ALIGNMENT_REVIEW.zh-CN.md.
// ============================================================

const CFG = { TILE_SIZE: 32, ANIM_SPEED: 500, IDLE_TIME: 3000 };
const DSZ = CFG.TILE_SIZE;

// === BC3 Tile IDs (verified against javasrc/a.java) ===
// 0-6:   Solid walls (impassable)
// 7-17:  Walkable ground
// 18:    Start  19: Exit
// 20-23: Shore / dive gate tiles. On land they are ordinary walkable
//        floor; their direction only controls entering/exiting water.
//        20=water DOWN, 21=water LEFT, 22=water UP, 23=water RIGHT
// 24:    Star → 25  25: Star collected (ground)
// 26-29: Carousel L  30-31: Carousel straight
// 32:    Carousel switch ON  33: OFF
// 34:    Trap trigger (stepped on → becomes active trap 35)
// 35:    Active trap (instant death)
// 36:    Key red    37: Key gray    38: Key yellow
// 39:    Lock red   40: Lock gray   41: Lock yellow
// 42:    Dive equipment → permanent, becomes 7
// 43:    Non-walkable bank/edge tile
// 44:    Water (empty, passable only when diving or with leaf entity)
// 45:    Magic leaf → at load: map→44 + create leaf entity
// 46:    Leaf ON tile (water with leaf, passable with entity)
// 47:    Water switch (swaps 46↔47, 48↔49, 50↔51)
// 48:    Water current DOWN  49: UP  50: RIGHT  51: LEFT
// 52:    Underwater star → becomes 44
//
// Leaf entity system: tile 45 → separate entity array, map becomes 44.
// Collision checks leafEntities FIRST, then water tiles.

const DIR = { LEFT: 0, UP: 1, RIGHT: 2, DOWN: 3 };
const VEC = [[-1, 0], [0, -1], [1, 0], [0, 1]];
const LEAF_DIR = { LEFT: 0, RIGHT: 1, UP: 2, DOWN: 3, STOP: 4 };
const LEAF_VEC = [[-1, 0], [1, 0], [0, -1], [0, 1], [0, 0]];
const PC_BANK_BLOCKED = {
    14: [DIR.LEFT], 15: [DIR.UP], 16: [DIR.RIGHT], 17: [DIR.DOWN],
    86: [DIR.RIGHT, DIR.DOWN], 87: [DIR.LEFT, DIR.DOWN],
    94: [DIR.RIGHT, DIR.UP], 95: [DIR.LEFT, DIR.UP]
};

// BC3 legend: single-char tile mapping for rows-format levels
// Style matches BC2 (ref/js/game.js): uppercase=locks/special, lowercase=keys/directions
const BC3_LEGEND = {
    '#': 0, '.': 7, ' ': 7,                         // wall, ground (aliases)
    '@': 18, 'F': 19,                                // start, exit
    '*': 24, '$': 52,                                // star, underwater star
    'W': 20, 'A': 21, 'E': 22, 'Q': 23,             // shore gates ↓←↑→
    '1': 26, '2': 27, '3': 28, '4': 29,             // carousel curved
    'H': 30, 'V': 31,                                // carousel straight ↔↕
    'X': 32, 'x': 33,                                // carousel switch ON/OFF
    't': 34, 'T': 35,                                // trap off/on
    's': 36, 'g': 37, 'c': 38,                       // keys: red/yellow/green
    'S': 39, 'G': 40, 'C': 41,                       // locks: red/yellow/green
    'D': 42, 'B': 43,                                // dive equipment, bank
    '~': 44, 'L': 45, 'O': 46, 'Z': 47,             // water, leaf, leaf-on-water, water switch
    'd': 48, 'u': 49, 'r': 50, 'l': 51,             // water currents ↓↑→←
    'egg': 62, 'egg-used': 63,                      // PC: egg-laying ground -> egg, blocks re-entry
};

// ============================================================
// SaveManager
// ============================================================
const SaveManager = {
    KEY: 'bobby3_save_v1', data: {},
    // Keep all old scores intact. Changed PC rules have independent records.
    recordKey(lvl) { return LEVEL_META[lvl]?.ruleset === 'pc' ? `${lvl}@pc-1` : lvl; },
    init() { const s = localStorage.getItem(this.KEY); if (s) { try { this.data = JSON.parse(s); } catch { this.data = {}; } } },
    submit(lvl, time, steps, history) {
        const key = this.recordKey(lvl);
        const old = this.data[key];
        if (!old || steps < old.steps || (steps === old.steps && time < old.time)) {
            this.data[key] = { passed: true, time, steps, history, date: Date.now(), ruleset: LEVEL_META[lvl]?.ruleset || 'mobile' };
            localStorage.setItem(this.KEY, JSON.stringify(this.data));
        }
    },
    get(lvl) { return this.data[this.recordKey(lvl)] || null; }
};
SaveManager.init();

// ============================================================
// Assets
// ============================================================
const Assets = {
    imgs: {},
    sources: {
        tileset: 'src/tileset.png', pcTiles: 'src/pc_tiles.jpg', tide: 'src/tile_tide.png',
        idle: 'src/bobby_idle.png',
        move_l: 'src/bobby_left.png', move_r: 'src/bobby_right.png',
        move_u: 'src/bobby_up.png', move_d: 'src/bobby_down.png',
        death: 'src/bobby_death.png', win: 'src/bobby_fade.png',
        dive: 'src/bobby_dive.png',
        hud: 'src/hud.png'
    },
    load: async function () {
        await Promise.all(Object.keys(this.sources).map(k => new Promise(r => {
            const img = new Image(); img.src = this.sources[k];
            img.onload = () => { this.imgs[k] = img; r(); };
            img.onerror = () => { console.warn('Miss:', k); r(); };
        })));
    }
};

// ============================================================
// Game
// ============================================================
const Game = {
    canvas: null, ctx: null, frameTick: 0,

    state: {
        currentLevel: '1-1', ruleset: 'mobile', mapData: [], width: 16, height: 16,
        bobby: { gridX: 0, gridY: 0, direction: DIR.DOWN },
        animation: { isActive: false, type: 'IDLE', timer: 0, px0: 0, py0: 0, px1: 0, py1: 0 },
        starsCollected: 0, starsTotal: 0,
        keys: { r: 0, y: 0, b: 0 },
        isDive: false,      // has dive equipment (permanent)
        isDiving: false,    // currently underwater
        isOnMagicLeaf: false,  // set by canMove when destination has leaf entity
        justEnteredWater: false,
        leafEntities: [],   // [{x, y, fromX, fromY, dir, dist}] - separate from map
        onLeafIndex: -1,    // index into leafEntities, -1 = not on leaf
        pendingLeafPush: null,
        actionQueue: [], replayStack: [], inputHistory: '',
        lastInputTime: 0, stepCount: 0, lastMoveDir: null, gameTime: 0,
        isPaused: false, timeScale: 1, gameMode: 'PLAY',
        pendingMove: null, exitAnimFrame: 0,
        isSliding: false, slideDx: 0, slideDy: 0,
        pendingDiving: null,  // D4: deferred diving state (null/true/false)
        isFinalizing: false,  // D3: re-entry guard for water push
        bumpTimer: 0, pendingUnlock: null, hasEggs: false
    },
    showTestLevels: false,
    inputKeys: { up: false, down: false, left: false, right: false },

    // === Helpers ===
    isOneWay(id) { return id >= 20 && id <= 23; },
    // Water tiles: 44 (empty water), 46 (leaf ON), 47 (water switch),
    // 48-51 (water currents), 52 (underwater star)
    // Tile 43 is a non-walkable bank/edge tile.
    // Tile 45 is converted to a separate leaf entity during level load.
    isWater(id) { return id === 44 || id === 46 || id === 47 || (id >= 48 && id <= 52); },
    isSolid(id) { return !this.isLandWalkable(id) && !this.isWater(id) && id !== 45; },
    isLandWalkable(id) {
        if (this.state.ruleset === 'pc') return PC_TILE_TYPES[id] === 1 || (id >= 26 && id <= 31) || (id >= 39 && id <= 41);
        return id >= 7 && id <= 42;
    },
    dirFromDelta(dx, dy) { return dx === -1 ? DIR.LEFT : dx === 1 ? DIR.RIGHT : dy === -1 ? DIR.UP : DIR.DOWN; },
    leafDirFromDelta(dx, dy) { return dx === -1 ? LEAF_DIR.LEFT : dx === 1 ? LEAF_DIR.RIGHT : dy === -1 ? LEAF_DIR.UP : LEAF_DIR.DOWN; },

    canCarouselExit(id, dir) {
        if (id === 26) return dir === DIR.RIGHT || dir === DIR.DOWN;
        if (id === 27) return dir === DIR.LEFT  || dir === DIR.DOWN;
        if (id === 28) return dir === DIR.LEFT  || dir === DIR.UP;
        if (id === 29) return dir === DIR.RIGHT || dir === DIR.UP;
        if (id === 30) return dir === DIR.LEFT  || dir === DIR.RIGHT;
        if (id === 31) return dir === DIR.UP    || dir === DIR.DOWN;
        return true;
    },
    canCarouselEnter(id, dir) {
        if (id === 26) return dir === DIR.LEFT  || dir === DIR.UP;
        if (id === 27) return dir === DIR.RIGHT || dir === DIR.UP;
        if (id === 28) return dir === DIR.RIGHT || dir === DIR.DOWN;
        if (id === 29) return dir === DIR.LEFT  || dir === DIR.DOWN;
        if (id === 30) return dir === DIR.LEFT  || dir === DIR.RIGHT;
        if (id === 31) return dir === DIR.UP    || dir === DIR.DOWN;
        return true;
    },

    // === Save ===
    exportSave() {
        const d = localStorage.getItem(SaveManager.KEY);
        if (!d) { alert('No save data!'); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([d], { type: 'application/json' }));
        a.download = `bobby3_save_${new Date().toISOString().slice(0, 10)}.json`; a.click();
    },
    importSave(el) {
        const f = el.files[0]; if (!f) return;
        const r = new FileReader();
        r.onload = e => {
            try { JSON.parse(e.target.result); if (confirm('Overwrite save?')) { localStorage.setItem(SaveManager.KEY, e.target.result); SaveManager.init(); this.renderMenu(); alert('Imported!'); } }
            catch { alert('Invalid file!'); } el.value = '';
        }; r.readAsText(f);
    },

    resizeGameViewport() {
        const c = document.getElementById('game-container');
        if (!c || !this.canvas) return;
        const { width, height } = this.state; if (!width || !height) return;
        const rawW = width * DSZ, rawH = height * DSZ;
        const maxW = Math.floor(window.innerWidth * 0.96);
        const maxH = Math.floor((window.innerHeight - 160) * 0.96);
        let scale = Math.min(maxW / rawW, Math.max(160, maxH) / rawH);
        scale = Math.min(3, Math.max(0.5, scale));
        if (Math.abs(scale - 1) < 0.08) scale = 1;
        if (Math.abs(scale - 2) < 0.15) scale = 2;
        if (Math.abs(scale - 3) < 0.15) scale = 3;
        const w = Math.floor(rawW * scale), h = Math.floor(rawH * scale);
        c.style.width = w + 'px'; c.style.height = h + 'px';
        this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
        this.canvas.width = rawW; this.canvas.height = rawH;
        if (this.ctx) this.ctx.imageSmoothingEnabled = false;
    },

    async init() {
        this.canvas = document.getElementById('gameCanvas');
        this.ctx = this.canvas.getContext('2d');
        this.ctx.imageSmoothingEnabled = false;
        this.renderMenu(); await Assets.load(); this.bindInputEvents();
        this.lastFrameTime = performance.now();
        requestAnimationFrame(this.gameLoop.bind(this));
        window.addEventListener('resize', () => this.resizeGameViewport());
    },

    getLevelIds(includeTests = this.showTestLevels) {
        return LEVEL_ORDER.filter(id => includeTests || !LEVEL_META[id].test);
    },
    toggleTestLevels(show) {
        this.showTestLevels = show;
        this.renderMenu();
    },

    renderMenu() {
        const grid = document.getElementById('level-grid'); grid.innerHTML = '';
        let lp = '';
        for (const id of this.getLevelIds()) {
            const meta = LEVEL_META[id];
            if (meta.group !== lp) { lp = meta.group; const h = document.createElement('div'); h.className = 'pack-header'; h.textContent = meta.groupLabel; grid.appendChild(h); }
            const rec = SaveManager.get(id);
            const card = document.createElement('div');
            card.className = `lvl-card ${rec ? 'passed' : ''}`;
            card.title = meta.source || meta.label;
            let html = `<div class="lvl-num">${meta.label}</div>`;
            if (rec) {
                html += `<div class="lvl-stats">${rec.steps} · ${(rec.time/1000).toFixed(1)}s</div>`;
                if (rec.history) html += `<div class="lvl-replay" data-id="${id}" title="Replay">▶</div>`;
            }
            card.innerHTML = html;
            // Click on replay button starts replay; click on card starts play
            const replayBtn = card.querySelector('.lvl-replay');
            if (replayBtn) {
                replayBtn.onclick = (e) => { e.stopPropagation(); this.startLevel(id, 'REPLAY', rec.history); };
            }
            card.onclick = () => this.startLevel(id);
            grid.appendChild(card);
        }
    },
    showMenu() {
        this.state.gameMode = 'MENU'; this.state.isPaused = false;
        this.state.animation.isActive = false; this.state.actionQueue = [];
        document.getElementById('menu-screen').classList.remove('hidden');
        document.getElementById('game-screen').classList.add('hidden');
        document.getElementById('overlay').classList.add('hidden');
        this.renderMenu();
    },

    startLevel(id, mode = 'PLAY', replay = '') {
        const s = this.state;
        s.currentLevel = id; s.gameMode = mode;
        s.stepCount = 0; s.lastMoveDir = null; s.gameTime = 0; s.isPaused = false;
        document.getElementById('btn-pause').innerText = 'II';
        s.inputHistory = ''; s.isDive = false; s.isDiving = false; s.isOnMagicLeaf = false; s.justEnteredWater = false; s.isSliding = false; s.slideDx = 0; s.slideDy = 0; s.leafEntities = []; s.onLeafIndex = -1; s.pendingLeafPush = null;
        s.animation.isActive = false; s.animation.type = 'IDLE'; s.animation.timer = 0;
        s.lastInputTime = 0; s.exitAnimFrame = 0;
        s.pendingDiving = null; s.isFinalizing = false; s.bumpTimer = 0; s.pendingUnlock = null;
        this.tideFrame = 0; this.frameTick = 0;
        this.inputKeys = { up: false, down: false, left: false, right: false };
        s.actionQueue = []; s.replayStack = [];
        document.getElementById('menu-screen').classList.add('hidden');
        document.getElementById('game-screen').classList.remove('hidden');
        document.getElementById('overlay').classList.add('hidden');
        if (!LEVELS[id]) { alert('Missing!'); this.showMenu(); return; }
        try { this.parseLevel(LEVELS[id], id); } catch (e) { console.error(e); alert(`${id}: ${e.message}`); this.showMenu(); return; }
        if (mode === 'REPLAY' && replay) s.replayStack = replay.split('');
        this.updateHUD();
    },
    restart() { this.startLevel(this.state.currentLevel); },
    nextLevel() { const ids = this.getLevelIds(this.showTestLevels || LEVEL_META[this.state.currentLevel]?.test); const i = ids.indexOf(this.state.currentLevel); this.startLevel(ids[(i+1)%ids.length]); },

    // --- Multi-format level parser (BC2 style) ---

    // Entry point: dispatches by type
    parseLevel(entry, id) {
        this.state.ruleset = (typeof entry === 'object' && entry.ruleset) || LEVEL_META[id]?.ruleset || 'mobile';
        if (!['pc', 'mobile'].includes(this.state.ruleset)) throw new Error('Unknown ruleset');
        if (typeof entry === 'string') {
            // Classic hex string: "00000100aabb..." — width=16, offset=4
            const bytes = this._decodeHex(entry);
            const payload = bytes.length - 4;
            if (payload < 0 || payload % 16 !== 0) throw new Error(`Hex level ${id} bad length`);
            return this._parseLevelBytes(bytes, { width: 16, height: payload / 16, dataOffset: 4, levelId: id });
        }
        if (!entry || typeof entry !== 'object') throw new Error('Level must be hex string or object');
        if (Array.isArray(entry.rows)) return this._parseLevelRows(entry, id);
        if (entry.hex) {
            // Object hex: { hex, width?, height?, dataOffset? }
            const bytes = this._decodeHex(entry.hex);
            const width = Number(entry.width) || 16;
            const dataOffset = Number(entry.dataOffset ?? 0);
            const payload = bytes.length - dataOffset;
            const height = entry.height != null ? Number(entry.height) : Math.floor(payload / width);
            if (payload !== width * height) throw new Error(`Size mismatch: payload=${payload}, w*h=${width*height}`);
            return this._parseLevelBytes(bytes, { width, height, dataOffset, levelId: id });
        }
        throw new Error('Object level needs hex or rows');
    },

    // Core: builds mapData from byte array with given dimensions
    _parseLevelBytes(bytes, { width, height, dataOffset, levelId }) {
        const s = this.state;
        s.width = width; s.height = height;
        s.mapData = []; s.starsTotal = 0; s.starsCollected = 0; s.hasEggs = false; s.lastMoveDir = null;
        s.keys = { r: 0, y: 0, b: 0 }; s.isDive = false; s.isDiving = false;
        s.isOnMagicLeaf = false; s.justEnteredWater = false;
        s.isSliding = false; s.slideDx = 0; s.slideDy = 0;
        s.leafEntities = []; s.onLeafIndex = -1; s.pendingLeafPush = null;
        s.pendingDiving = null; s.isFinalizing = false; s.bumpTimer = 0; s.pendingUnlock = null;
        let found = false;
        for (let y = 0; y < height; y++) {
            const row = [];
            for (let x = 0; x < width; x++) {
                const tid = bytes[dataOffset + y * width + x];
                row.push(tid);
                if (tid === 18) { s.bobby.gridX = x; s.bobby.gridY = y; s.bobby.direction = DIR.DOWN; found = true; }
                if (tid === 24 || tid === 52 || tid === 62) s.starsTotal++;
                if (tid === 62) s.hasEggs = true;
            }
            s.mapData.push(row);
        }
        if (!found) throw new Error(`${levelId}: no START tile (@)`);
        // Leaf entity init (Java: n()): tile 45 → map 44 + separate entity
        for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++)
                if (s.mapData[y][x] === 45) {
                    s.leafEntities.push({ x, y, fromX: x, fromY: y, dir: LEAF_DIR.STOP, dist: 0 });
                    s.mapData[y][x] = 44;
                }
        this.canvas.width = width * DSZ; this.canvas.height = height * DSZ;
        this.ctx.imageSmoothingEnabled = false; this.resizeGameViewport();
    },

    // Text-based rows format: { rows: ["#.#", ".@."], legend?: {...} }
    _parseLevelRows(entry, levelId) {
        const rows = entry.rows;
        if (!Array.isArray(rows) || rows.length === 0) throw new Error('rows must be non-empty array');
        const height = rows.length;
        const legend = Object.assign({}, BC3_LEGEND, entry.legend || {});
        const ids = [];
        let width = null;
        for (let y = 0; y < height; y++) {
            if (typeof rows[y] !== 'string') throw new Error(`rows[${y}] not string`);
            const start = ids.length;
            for (let x = 0; x < rows[y].length; x++) {
                const ch = rows[y][x];
                if (ch === '{') {
                    // Multi-char code: {XX}
                    const end = rows[y].indexOf('}', x);
                    if (end < 0) throw new Error(`Unclosed { at (${x},${y})`);
                    const code = rows[y].substring(x + 1, end);
                    if (!(code in legend)) throw new Error(`Unknown code '${code}' at (${x},${y})`);
                    ids.push(legend[code]);
                    x = end; // skip to closing }
                } else {
                    if (!(ch in legend)) throw new Error(`Unknown char '${ch}' at (${x},${y})`);
                    ids.push(legend[ch]);
                }
            }
            const cells = ids.length - start;
            if (width === null) width = cells;
            if (!cells || cells !== width) throw new Error(`rows[${y}] is empty or not rectangular`);
        }
        if (ids.some(id => !Number.isInteger(id) || id < 0 || id > 95)) throw new Error('Invalid tile ID');
        return this._parseLevelBytes(new Uint8Array(ids), { width, height, dataOffset: 0, levelId });
    },

    _decodeHex(hex) {
        const clean = hex.replace(/\s+/g, '');
        if (!clean || clean.length % 2 || !/^[0-9a-f]+$/i.test(clean)) throw new Error('Invalid hex map');
        return new Uint8Array(clean.match(/.{2}/g).map(b => parseInt(b, 16)));
    },

    // === Game loop ===
    scheduleFrame() { requestAnimationFrame(this.gameLoop.bind(this)); },
    gameLoop(ts) {
        const dt = ts - this.lastFrameTime; this.lastFrameTime = ts;
        if (this.state.gameMode === 'MENU') { this.scheduleFrame(); return; }
        if (!this.state.isPaused && !['DEAD', 'WON'].includes(this.state.gameMode)) {
            const gdt = dt * this.state.timeScale;
            if (this.state.gameMode === 'PLAY' && this.state.animation.type !== 'WIN') this.state.gameTime += gdt;
            const leafBusy = this.leafIsCarryingBobby();
            if (!this.state.animation.isActive && !this.state.actionQueue.length) {
                // Only accept player input when Bobby is not being carried by a leaf.
                if (this.state.gameMode === 'PLAY' && !this.state.isSliding && !leafBusy) {
                    const k = this.inputKeys;
                    if (k.up) this.queueMove(0,-1); else if (k.down) this.queueMove(0,1);
                    else if (k.left) this.queueMove(-1,0); else if (k.right) this.queueMove(1,0);
                } else if (this.state.gameMode === 'REPLAY' && this.state.replayStack.length && !leafBusy) {
                    const c = this.state.replayStack.shift();
                    this.queueMove(c==='l'?-1:c==='r'?1:0, c==='u'?-1:c==='d'?1:0);
                }
            }
            if (!this.state.animation.isActive && !leafBusy && this.state.actionQueue.length) {
                const a = this.state.actionQueue.shift();
                if (a.type === 'MOVE') this.executeMove(a.dx, a.dy, a.isManual, a.recordChar);
            }
            if (this.state.animation.isActive) this.updateAnimation(gdt);
            this.updateLeafEntities(gdt);
            // D9: bump timer countdown
            if (this.state.bumpTimer > 0) this.state.bumpTimer = Math.max(0, this.state.bumpTimer - gdt / 16);
        }
        this.render(); this.updateHUD();
        this.scheduleFrame();
    },

    queueMove(dx, dy) {
        if (!['PLAY', 'REPLAY'].includes(this.state.gameMode) || this.state.isPaused) return;
        this.state.lastInputTime = Date.now();
        this.state.bobby.direction = dx===-1?DIR.LEFT:dx===1?DIR.RIGHT:dy===-1?DIR.UP:DIR.DOWN;
        this.state.actionQueue.push({ type:'MOVE', dx, dy, isManual:true, recordChar: dx===-1?'l':dx===1?'r':dy===-1?'u':'d' });
    },

    // ================================================================
    // MOVEMENT — Core collision logic (mirrors Java b(dx,dy))
    // ================================================================

    // Check if Bobby can move in direction (dx,dy).
    // Sets s.pendingDiving (D4: deferred), s.isOnMagicLeaf as side effects.
    // Returns true if movement is allowed.
    canMoveJava(dx, dy) {
        const s = this.state;
        const nx = s.bobby.gridX + dx, ny = s.bobby.gridY + dy;
        if (nx < 0 || ny < 0 || nx >= s.width || ny >= s.height) return false;

        const curId = s.mapData[s.bobby.gridY][s.bobby.gridX];
        const nxtId = s.mapData[ny][nx];
        const dir = this.dirFromDelta(dx, dy);
        s.isOnMagicLeaf = false;
        s.pendingDiving = null; // D4: reset pending state

        if (!s.isDiving) {
            if (curId >= 26 && curId <= 31 && !this.canCarouselExit(curId, dir)) return false;

            let enteringWater = false;
            if (this.isOneWay(curId)) {
                const gateMatches =
                    (curId === 20 && dy === 1) ||
                    (curId === 21 && dx === -1) ||
                    (curId === 22 && dy === -1) ||
                    (curId === 23 && dx === 1);
                if (gateMatches) {
                    if (this.hasLeafAt(nx, ny)) { s.isOnMagicLeaf = true; return true; }
                    enteringWater = s.isDive;
                    // D9: bump animation when no dive equipment
                    if (!s.isDive) { s.bumpTimer = 32; }
                }
            }

            if (!enteringWater) {
                if (this.hasLeafAt(nx, ny)) { s.isOnMagicLeaf = true; return true; }
                if (!this.isLandWalkable(nxtId)) return false;
                if (nxtId >= 26 && nxtId <= 31 && !this.canCarouselEnter(nxtId, dir)) return false;
                if (nxtId === 39 && s.keys.r <= 0) return false;
                if (nxtId === 40 && s.keys.y <= 0) return false;
                if (nxtId === 41 && s.keys.b <= 0) return false;
                return true;
            }

            if (this.isOneWay(nxtId)) {
                const canSurface =
                    (nxtId === 20 && dy === -1) ||
                    (nxtId === 21 && dx === 1) ||
                    (nxtId === 22 && dy === 1) ||
                    (nxtId === 23 && dx === -1);
                if (canSurface) s.pendingDiving = false; // D4: deferred surfacing
                return canSurface;
            }

            if (!this.isWater(nxtId) || this.leafBlocksWaterAt(nx, ny)) return false;
            if (!this.canEnterCurrentTile(nxtId, dx, dy)) return false;
            s.pendingDiving = true; // D4: deferred diving
            return true;
        }

        if (curId >= 48 && curId <= 51 && !this.canExitCurrentTile(curId, dx, dy)) return false;

        if (this.isOneWay(nxtId)) {
            const canSurface =
                (nxtId === 20 && dy === -1) ||
                (nxtId === 21 && dx === 1) ||
                (nxtId === 22 && dy === 1) ||
                (nxtId === 23 && dx === -1);
            if (canSurface) s.pendingDiving = false; // D4: deferred surfacing
            return canSurface;
        }

        if (!this.isWater(nxtId) || this.leafBlocksWaterAt(nx, ny)) return false;
        return this.canEnterCurrentTile(nxtId, dx, dy);
    },

    canExitCurrentTile(id, dx, dy) {
        return (id === 51 && dx === -1) || (id === 50 && dx === 1) ||
               (id === 49 && dy === -1) || (id === 48 && dy === 1);
    },
    canEnterCurrentTile(id, dx, dy) {
        if (id === 51) return dx !== 1;
        if (id === 50) return dx !== -1;
        if (id === 49) return dy !== 1;
        if (id === 48) return dy !== -1;
        return true;
    },

    canMove(dx, dy) {
        return this.state.ruleset === 'pc' ? this.canMovePC(dx, dy) : this.canMoveJava(dx, dy);
    },

    // PC movement decision, EXE VA 0x50FBEF..0x510456. Keep mobile rules separate.
    canMovePC(dx, dy) {
        const s = this.state, x = s.bobby.gridX, y = s.bobby.gridY;
        const nx = x + dx, ny = y + dy;
        s.pendingDiving = null; s.pendingUnlock = null; s.isOnMagicLeaf = false;
        if (nx < 0 || ny < 0 || nx >= s.width || ny >= s.height) return false;
        const cur = s.mapData[y][x], next = s.mapData[ny][nx], dir = this.dirFromDelta(dx, dy);
        const leaf = this.hasLeafAt(nx, ny);
        if (leaf && s.isDiving) return false;
        if (cur >= 26 && cur <= 31 && !this.canCarouselExit(cur, dir)) return false;
        if (!leaf && PC_BANK_BLOCKED[cur]?.includes(dir)) return false;
        const gateDir = {20: DIR.DOWN, 21: DIR.LEFT, 22: DIR.UP, 23: DIR.RIGHT};
        if (!leaf && gateDir[cur] === dir) {
            if (s.isDive) { s.pendingDiving = this.isWater(next); return true; }
            s.bumpTimer = 32;
        }
        if (this.isOneWay(next) && gateDir[next] === (dir + 2) % 4) {
            s.pendingDiving = false; return true;
        }
        // Unlike the mobile implementation, this PC branch does not reject
        // entering a current against its direction; arrival still forces movement.
        if (s.isDiving) return PC_TILE_TYPES[next] === 2 && !this.leafBlocksWaterAt(nx, ny);
        if (PC_TILE_TYPES[next] === 1) return true;
        if (next >= 26 && next <= 31) return this.canCarouselEnter(next, dir);
        const key = {39: 'r', 40: 'y', 41: 'b'}[next];
        if (key && s.keys[key] > 0) {
            // PC opens the lock first and returns without moving or consuming the key.
            s.pendingUnlock = {x: nx, y: ny};
            return false;
        }
        if (leaf) { s.isOnMagicLeaf = true; return true; }
        return false;
    },

    // Check if there's a leaf entity at grid position (x,y)
    // Leaf entities are tracked separately from the map (Java: a(int,int))
    hasLeafAt(x, y) {
        return this.state.leafEntities.some(l => l.x === x && l.y === y && l.dist === 0 && l.dir === LEAF_DIR.STOP);
    },
    // Get leaf entity index at position
    getLeafAt(x, y) {
        return this.state.leafEntities.findIndex(l => l.x === x && l.y === y && l.dist === 0 && l.dir === LEAF_DIR.STOP);
    },
    // D1: incomingDir >= 0 → leaf-to-leaf check (same direction = no collision)
    // D7: removed origin cell blocking (Java doesn't block origin)
    leafBlocksWaterAt(x, y, ignoreIndex = -1, incomingDir = -1) {
        return this.state.leafEntities.some((leaf, i) => {
            if (i === ignoreIndex) return false;
            if (leaf.x === x && leaf.y === y) {
                // D1: Two leaves moving in the same direction don't block each other
                if (incomingDir >= 0 && leaf.dir === incomingDir && leaf.dist > 0) return false;
                return true;
            }
            // D7: Java does NOT check origin cell — only destination
            return false;
        });
    },
    leafIsCarryingBobby() {
        const i = this.state.onLeafIndex;
        const leaf = this.state.leafEntities[i];
        return !!leaf && leaf.dist > 0;
    },
    canLeafMoveTo(index, nx, ny, dir) {
        const s = this.state;
        if (nx < 0 || ny < 0 || nx >= s.width || ny >= s.height) return false;
        const tile = s.mapData[ny][nx];
        const [dx, dy] = LEAF_VEC[dir];
        if (!this.isWater(tile) || !this.canEnterCurrentTile(tile, dx, dy)) return false;
        // D1: pass dir for direction-aware leaf-to-leaf collision
        if (this.leafBlocksWaterAt(nx, ny, index, dir)) return false;
        // D6: use pendingDiving || isDiving to match Java's W || bx dual-flag check
        const diving = s.isDiving || s.pendingDiving === true;
        if (diving && s.onLeafIndex !== index && s.bobby.gridX === nx && s.bobby.gridY === ny) return false;
        return true;
    },
    tryStartLeafMove(index, dir) {
        const leaf = this.state.leafEntities[index];
        if (!leaf || leaf.dist > 0 || dir === LEAF_DIR.STOP) return false;
        const [dx, dy] = LEAF_VEC[dir];
        const nx = leaf.x + dx, ny = leaf.y + dy;
        if (!this.canLeafMoveTo(index, nx, ny, dir)) return false;
        leaf.fromX = leaf.x;
        leaf.fromY = leaf.y;
        leaf.x = nx;
        leaf.y = ny;
        leaf.dir = dir;
        leaf.dist = DSZ;
        if (this.state.onLeafIndex === index) {
            this.state.bobby.gridX = nx;
            this.state.bobby.gridY = ny;
        }
        return true;
    },
    currentAllowsLeafPush(tile, dir) {
        return !((tile === 48 && dir === LEAF_DIR.UP) ||
                 (tile === 49 && dir === LEAF_DIR.DOWN) ||
                 (tile === 50 && dir === LEAF_DIR.LEFT) ||
                 (tile === 51 && dir === LEAF_DIR.RIGHT));
    },
    currentLeafDir(tile) {
        if (tile === 51) return LEAF_DIR.LEFT;
        if (tile === 50) return LEAF_DIR.RIGHT;
        if (tile === 49) return LEAF_DIR.UP;
        if (tile === 48) return LEAF_DIR.DOWN;
        return LEAF_DIR.STOP;
    },
    // D8: leaf push direction uses current input (not locked at arrival)
    getCurrentInputLeafDir() {
        const k = this.inputKeys;
        if (k.left) return LEAF_DIR.LEFT;
        if (k.right) return LEAF_DIR.RIGHT;
        if (k.up) return LEAF_DIR.UP;
        if (k.down) return LEAF_DIR.DOWN;
        return -1; // no input held
    },

    updateLeafEntities(gdt) {
        const s = this.state;
        const carryingBefore = s.onLeafIndex;
        const speed = DSZ / 500; // ~500ms per tile, matches Java 2px/tick at 32 ticks/sec

        if (s.pendingLeafPush) {
            const { index, dir: arrivalDir } = s.pendingLeafPush;
            const leaf = s.leafEntities[index];
            if (leaf && leaf.dist === 0) {
                // D8: use current input direction, fall back to arrival direction
                let pushDir = this.getCurrentInputLeafDir();
                if (pushDir === -1) pushDir = arrivalDir;
                if (pushDir >= 0) {
                    const tile = s.mapData[leaf.y][leaf.x];
                    if (!this.currentAllowsLeafPush(tile, pushDir) || !this.tryStartLeafMove(index, pushDir)) {
                        if (s.onLeafIndex === index) s.onLeafIndex = -1;
                    }
                }
            }
            s.pendingLeafPush = null;
        }

        for (let i = 0; i < s.leafEntities.length; i++) {
            const leaf = s.leafEntities[i];
            if (leaf.dist > 0) {
                leaf.dist = Math.max(0, leaf.dist - gdt * speed);
                if (leaf.dist > 0) continue;
                leaf.dist = 0;
                leaf.fromX = leaf.x;
                leaf.fromY = leaf.y;
            }

            const tile = s.mapData[leaf.y][leaf.x];
            const forcedDir = this.currentLeafDir(tile);
            if (forcedDir !== LEAF_DIR.STOP) {
                if (!this.tryStartLeafMove(i, forcedDir)) leaf.dir = LEAF_DIR.STOP;
            } else if (leaf.dir !== LEAF_DIR.STOP) {
                if (!this.tryStartLeafMove(i, leaf.dir)) leaf.dir = LEAF_DIR.STOP;
            }
        }

        const carriedLeaf = s.leafEntities[carryingBefore];
        if (carryingBefore >= 0 && (!carriedLeaf || carriedLeaf.dir === LEAF_DIR.STOP || carriedLeaf.dist === 0)) {
            s.onLeafIndex = -1;
        }
    },


    // ================================================================
    // executeMove — attempts to move Bobby
    // ================================================================
    executeMove(dx, dy, isManual, rec) {
        const s = this.state;
        if (!['PLAY', 'REPLAY'].includes(s.gameMode) || s.isPaused) return;
        const nx = s.bobby.gridX + dx, ny = s.bobby.gridY + dy;
        const moveDir = this.dirFromDelta(dx, dy);
        s.bobby.direction = moveDir;

        // Boundary check
        if (nx < 0 || nx >= s.width || ny < 0 || ny >= s.height) {
            if (!isManual) s.isSliding = false;
            return;
        }

        // Collision check (sets s.isDiving, s.isOnMagicLeaf as side effects)
        if (!this.canMove(dx, dy)) {
            if (s.pendingUnlock) {
                const {x, y} = s.pendingUnlock;
                s.mapData[y][x] = 7; s.pendingUnlock = null;
                if (isManual && s.gameMode === 'PLAY' && rec) s.inputHistory += rec;
            }
            if (!isManual) s.isSliding = false;
            return;
        }

        if (isManual) {
            s.stepCount++;  // BC2 style: count every manual move (not just direction changes)
            if (s.gameMode === 'PLAY' && rec) s.inputHistory += rec;
        }
        s.lastMoveDir = moveDir;

        const a = s.animation;
        a.isActive = true; a.type = 'MOVE'; a.timer = 0;
        a.px0 = s.bobby.gridX * DSZ; a.py0 = s.bobby.gridY * DSZ;
        a.px1 = nx * DSZ; a.py1 = ny * DSZ;
        s.pendingMove = { x: nx, y: ny, dx, dy, isManual };
    },

    getAnimSpeed() {
        return CFG.ANIM_SPEED;
    },

    // === Finalize move (called when animation completes) ===
    // Mirrors Java P() function (called at aw==16, midpoint)
    // D13: In Java, P() fires at animation midpoint. We fire at end for simplicity,
    //       but with D2 classic speed the timing is closer to Java's ~500ms midpoint.
    finalizeMove() {
        const s = this.state;
        // D3: re-entry guard for immediate water push
        if (s.isFinalizing) return;
        s.isFinalizing = true;

        const { x, y, dx, dy, isManual } = s.pendingMove;
        const ox = s.bobby.gridX, oy = s.bobby.gridY;
        const oldTile = s.mapData[oy][ox];

        // Clear leaf tracking (will be re-set if arriving at a leaf)
        s.onLeafIndex = -1;

        // --- Leave-side effects ---

        // Trap trigger (34): when Bobby LEAVES, it becomes active trap (35)
        if (oldTile === 34) {
            s.mapData[oy][ox] = 35;
        }

        // Carousel rotation on leave (26-31)
        if (oldTile >= 26 && oldTile <= 29) s.mapData[oy][ox] = 26 + (oldTile - 26 + 1) % 4;
        else if (oldTile === 30) s.mapData[oy][ox] = 31;
        else if (oldTile === 31) s.mapData[oy][ox] = 30;

        // Update Bobby position
        s.bobby.gridX = x; s.bobby.gridY = y;
        const tid = s.mapData[y][x];

        // D4: Apply deferred diving state (Java: W = bx at animation midpoint)
        if (s.pendingDiving !== null) {
            s.isDiving = s.pendingDiving;
            s.pendingDiving = null;
        }

        // --- Arrive-side effects (mirrors Java P()) ---

        // Carousel switch (32): rotate ALL carousels globally
        if (tid === 32) this.rotateAllCarousels();

        // Water switch (47): swap 46↔47 and 48↔49, 50↔51
        if (tid === 47) this.waterSwitch();

        // Dive equipment (42): permanent pickup
        if (tid === 42) { s.isDive = true; s.mapData[y][x] = 7; }

        // Keys (36-38): pickup
        if (tid === 36) { s.keys.r = s.ruleset === 'pc' ? 1 : s.keys.r + 1; s.mapData[y][x] = 7; }
        if (tid === 37) { s.keys.y = s.ruleset === 'pc' ? 1 : s.keys.y + 1; s.mapData[y][x] = 7; }
        if (tid === 38) { s.keys.b = s.ruleset === 'pc' ? 1 : s.keys.b + 1; s.mapData[y][x] = 7; }

        // Locks (39-41): consume key
        if (tid === 39) { if (s.ruleset !== 'pc') s.keys.r--; s.mapData[y][x] = 7; }
        if (tid === 40) { if (s.ruleset !== 'pc') s.keys.y--; s.mapData[y][x] = 7; }
        if (tid === 41) { if (s.ruleset !== 'pc') s.keys.b--; s.mapData[y][x] = 7; }

        // Stars (24): collect → 25
        if (tid === 24) { s.starsCollected++; s.mapData[y][x] = 25; }

        // Underwater star (52): collect → 44 (no dive equipment check in Java!)
        if (tid === 52) { s.starsCollected++; s.mapData[y][x] = 44; }
        // PC egg leaves tile 63: it may be left, but cannot be entered again.
        if (tid === 62) { s.starsCollected++; s.mapData[y][x] = 63; }

        // Magic leaf entity: Bobby arrived at a leaf position
        // Map tile is 44 (water), but leaf entity exists here
        // Set onLeafIndex so game loop can handle leaf push
        const leafIdx = this.getLeafAt(x, y);
        if (leafIdx >= 0) {
            s.onLeafIndex = leafIdx;
            // D8: store arrival dir as fallback; actual dir decided in updateLeafEntities
            s.pendingLeafPush = { index: leafIdx, dir: this.leafDirFromDelta(dx, dy) };
        }

        // Active trap (35): instant death
        if (tid === 35) { s.isFinalizing = false; this.triggerAnimation('DEATH'); return; }

        // Exit (19): win if all stars collected
        if (tid === 19 && s.starsCollected >= s.starsTotal) { s.isFinalizing = false; this.triggerAnimation('WIN'); return; }

        // D3: Water current (48-51) — immediate push (Java: same-tick in af())
        // Unlike old code which queued to actionQueue, we execute immediately
        // to match Java's af() behavior where the push happens in the same frame.
        if (tid >= 48 && tid <= 51 && s.isDiving) {
            const pdx = tid === 50 ? 1 : tid === 51 ? -1 : 0;
            const pdy = tid === 48 ? 1 : tid === 49 ? -1 : 0;
            if (this.canMove(pdx, pdy)) {
                const nx2 = s.bobby.gridX + pdx, ny2 = s.bobby.gridY + pdy;
                s.bobby.direction = this.dirFromDelta(pdx, pdy);
                const a = s.animation;
                a.isActive = true; a.type = 'MOVE'; a.timer = 0;
                a.px0 = s.bobby.gridX * DSZ; a.py0 = s.bobby.gridY * DSZ;
                a.px1 = nx2 * DSZ; a.py1 = ny2 * DSZ;
                s.pendingMove = { x: nx2, y: ny2, dx: pdx, dy: pdy, isManual: false };
                s.isFinalizing = false;
                return; // new animation started; finalizeMove will be called again when it completes
            }
        }

        // Clear per-move flags
        s.justEnteredWater = false;
        s.isOnMagicLeaf = false;
        s.animation.isActive = false;
        s.isFinalizing = false;
    },

    // Water switch (tile 47): swap 46↔47 AND reverse currents 48↔49, 50↔51
    // Mirrors Java w() function which calls b(byte) on every tile
    waterSwitch() {
        const map = this.state.mapData;
        for (let y = 0; y < this.state.height; y++)
            for (let x = 0; x < this.state.width; x++) {
                const t = map[y][x];
                if (t===46) map[y][x]=47; else if (t===47) map[y][x]=46;
                else if (t===48) map[y][x]=49; else if (t===49) map[y][x]=48;
                else if (t===50) map[y][x]=51; else if (t===51) map[y][x]=50;
            }
    },

    rotateAllCarousels() {
        const map = this.state.mapData;
        for (let y = 0; y < this.state.height; y++)
            for (let x = 0; x < this.state.width; x++) {
                const t = map[y][x];
                if (t>=26&&t<=29) map[y][x]=26+(t-26+1)%4;
                else if (t===30) map[y][x]=31; else if (t===31) map[y][x]=30;
                else if (t===32) map[y][x]=33; else if (t===33) map[y][x]=32;
            }
    },

    // === Animation ===
    triggerAnimation(type) {
        this.state.animation.isActive = true;
        this.state.animation.type = type;
        this.state.animation.timer = 0;
    },
    updateAnimation(gdt) {
        const a = this.state.animation; a.timer += gdt;
        if (a.type === 'MOVE') { if (a.timer >= this.getAnimSpeed()) this.finalizeMove(); }
        else if (a.type === 'DEATH') {
            if (a.timer > 800) { a.isActive = false; a.type = 'IDLE'; this.state.gameMode = 'DEAD'; this.state.actionQueue = []; this.showMsg('Failed','You hit a trap!',true,false); }
        }
        else if (a.type === 'WIN') {
            if (a.timer > 900) {
                a.isActive = false;
                if (this.state.gameMode === 'PLAY') SaveManager.submit(this.state.currentLevel, this.state.gameTime, this.state.stepCount, this.state.inputHistory);
                this.state.gameMode = 'WON'; this.state.actionQueue = [];
                this.renderMenu(); this.showMsg('Success!','Level complete!',false,true);
            }
        }
    },

    // === Rendering ===
    render() {
        const ctx = this.ctx, s = this.state;
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
        if (!s.mapData.length) return;

        const ts = Assets.imgs.tileset, tide = Assets.imgs.tide;
        const allStars = s.starsCollected >= s.starsTotal;

        // Tide: 3-frame cycle, update every 8 game ticks (not every frame!)
        if (this.frameTick % 8 === 0) this.tideFrame = ((this.tideFrame || 0) + 1) % 3;
        if (allStars && this.frameTick % 10 === 0) s.exitAnimFrame = (s.exitAnimFrame + 1) % 4;

        for (let y = 0; y < s.height; y++) {
            for (let x = 0; x < s.width; x++) {
                const id = s.mapData[y][x];
                const px = x * DSZ, py = y * DSZ;

                if (ts) {
                    // Tile 45 has transparent areas - draw water (44) underneath first
                    if (id === 45) {
                        ctx.drawImage(ts, (44 % 8) * 32, (44 >> 3) * 32, 32, 32, px, py, DSZ, DSZ);
                    }
                    // Exit animation: row 6, cols 5-7
                    if (id === 19 && allStars && s.exitAnimFrame > 0) {
                        ctx.drawImage(ts, (s.exitAnimFrame + 4) * 32, 6 * 32, 32, 32, px, py, DSZ, DSZ);
                    } else {
                        // Raw PC IDs 53..55 must not alias the mobile exit animation frames.
                        const terrain = id >= 53 ? Assets.imgs.pcTiles : ts;
                        if (terrain) ctx.drawImage(terrain, (id % 8) * 32, (id >> 3) * 32, 32, 32, px, py, DSZ, DSZ);
                    }
                }

                // Tide overlay (2 cols x 4 rows, 32x32)
                if (id >= 48 && id <= 51 && tide && (this.tideFrame || 0) > 0) {
                    ctx.drawImage(tide, ((this.tideFrame || 0) - 1) * 32, (id - 48) * 32, 32, 32, px, py, DSZ, DSZ);
                }
            }
        }

        // Draw leaf entities on top of water tiles
        if (ts) {
            for (const leaf of s.leafEntities) {
                let lpx = leaf.x * DSZ, lpy = leaf.y * DSZ;
                if (leaf.dist > 0) {
                    if (leaf.dir === LEAF_DIR.LEFT) lpx += leaf.dist;
                    else if (leaf.dir === LEAF_DIR.RIGHT) lpx -= leaf.dist;
                    else if (leaf.dir === LEAF_DIR.UP) lpy += leaf.dist;
                    else if (leaf.dir === LEAF_DIR.DOWN) lpy -= leaf.dist;
                }
                // Tile 45 in tileset: col=5, row=5 → sx=160, sy=160
                ctx.drawImage(ts, (45 % 8) * 32, (45 >> 3) * 32, 32, 32, Math.round(lpx), Math.round(lpy), DSZ, DSZ);
            }
        }

        this.drawBobby();
        this.frameTick++;
    },

    drawBobby() {
        const ctx = this.ctx, s = this.state, a = s.animation;
        let img = null, frame = 0;
        let drawX = s.bobby.gridX * DSZ, drawY = s.bobby.gridY * DSZ;

        if (a.isActive && a.type === 'MOVE') {
            const p = Math.min(a.timer / this.getAnimSpeed(), 1);
            drawX = a.px0 + (a.px1 - a.px0) * p;
            drawY = a.py0 + (a.py1 - a.py0) * p;

            if (s.isDiving && Assets.imgs.dive) {
                // Dive sprite: 8 frames, 2 per direction (dir*2 + sub)
                img = Assets.imgs.dive;
                frame = s.bobby.direction * 2 + (Math.floor(p * 8) % 2);
            } else {
                const d = s.bobby.direction, rf = Math.min(Math.floor(p * 8), 7);
                if (d === DIR.LEFT)       { img = Assets.imgs.move_l; frame = (rf+4)%8; }
                else if (d === DIR.RIGHT) { img = Assets.imgs.move_r; frame = (rf+4)%8; }
                else if (d === DIR.UP)    { img = Assets.imgs.move_u; frame = rf; }
                else                      { img = Assets.imgs.move_d; frame = rf; }
            }
        } else if (a.isActive && a.type === 'DEATH') {
            img = Assets.imgs.death; frame = Math.min(Math.floor(a.timer / 100), 7);
        } else if (a.isActive && a.type === 'WIN') {
            img = Assets.imgs.win; frame = Math.min(Math.floor(a.timer / 100), 7);
        } else {
            const leaf = s.leafEntities[s.onLeafIndex];
            if (leaf && leaf.dist > 0) {
                drawX = leaf.x * DSZ;
                drawY = leaf.y * DSZ;
                if (leaf.dir === LEAF_DIR.LEFT) drawX += leaf.dist;
                else if (leaf.dir === LEAF_DIR.RIGHT) drawX -= leaf.dist;
                else if (leaf.dir === LEAF_DIR.UP) drawY += leaf.dist;
                else if (leaf.dir === LEAF_DIR.DOWN) drawY -= leaf.dist;
            }
            // Standing / idle
            if (s.isDiving && Assets.imgs.dive) {
                img = Assets.imgs.dive; frame = s.bobby.direction * 2;
            } else if (s.lastInputTime === 0) {
                img = Assets.imgs.idle; frame = 0;
            } else if (Date.now() - s.lastInputTime > CFG.IDLE_TIME) {
                img = Assets.imgs.idle; frame = Math.floor(Date.now() / 200) % 3;
            } else {
                const d = s.bobby.direction;
                if (d === DIR.LEFT)       { img = Assets.imgs.move_l; frame = 3; }
                else if (d === DIR.RIGHT) { img = Assets.imgs.move_r; frame = 3; }
                else if (d === DIR.UP)    { img = Assets.imgs.move_u; frame = 7; }
                else                      { img = Assets.imgs.move_d; frame = 7; }
            }
        }

        if (!img) return;
        const fw = 32, fh = img === Assets.imgs.dive ? 38 : 48;
        const ox = (DSZ - fw) / 2, oy = DSZ - fh;
        ctx.drawImage(img, frame * fw, 0, fw, fh, Math.floor(drawX + ox), Math.floor(drawY + oy), fw, fh);

        // D9: bump animation — "?" indicator when hitting shore gate without dive equipment
        if (this.state.bumpTimer > 0) {
            ctx.save();
            ctx.font = 'bold 16px monospace';
            ctx.fillStyle = '#FFD700';
            ctx.textAlign = 'center';
            ctx.fillText('?', Math.floor(drawX + DSZ / 2), Math.floor(drawY - 4));
            ctx.restore();
        }
    },

    // === Input ===
    bindInputEvents() {
        const set = (k, v) => {
            // Preserve a quick tap even when press and release fall between game ticks.
            if (v && !this.inputKeys[k] && !this.state.animation.isActive &&
                !this.state.isSliding && !this.state.actionQueue.length &&
                !this.state.leafEntities.some(leaf => leaf.dist > 0)) {
                const delta = {up:[0,-1], down:[0,1], left:[-1,0], right:[1,0]}[k];
                this.queueMove(...delta);
            }
            this.inputKeys[k] = v;
        };
        window.onkeydown = e => {
            if (e.key==='r'||e.key==='R') { e.preventDefault(); this.restart(); return; }
            if (this.state.animation.type === 'DEATH') return;
            // Task 2: interrupt replay on direction key press
            const isDir = e.key==='w'||e.key==='ArrowUp'||e.key==='s'||e.key==='ArrowDown'||e.key==='a'||e.key==='ArrowLeft'||e.key==='d'||e.key==='ArrowRight';
            if (isDir && this.state.gameMode === 'REPLAY') {
                this.state.gameMode = 'PLAY';
                this.state.replayStack = [];
                this.state.inputHistory = '';
                this.state.stepCount = 0;
                this.state.gameTime = 0;
            }
            if (e.key==='w'||e.key==='ArrowUp') set('up',true);
            if (e.key==='s'||e.key==='ArrowDown') set('down',true);
            if (e.key==='a'||e.key==='ArrowLeft') set('left',true);
            if (e.key==='d'||e.key==='ArrowRight') set('right',true);
            if (e.key==='Escape') this.togglePause();
        };
        window.onkeyup = e => {
            if (e.key==='w'||e.key==='ArrowUp') set('up',false);
            if (e.key==='s'||e.key==='ArrowDown') set('down',false);
            if (e.key==='a'||e.key==='ArrowLeft') set('left',false);
            if (e.key==='d'||e.key==='ArrowRight') set('right',false);
        };
        const bind = (id, key) => {
            const b = document.getElementById(id); if (!b) return;
            b.ontouchstart = e => { e.preventDefault(); set(key,true); };
            b.ontouchend = e => { e.preventDefault(); set(key,false); };
            b.onmousedown = () => set(key,true); b.onmouseup = () => set(key,false);
            // Keyboard and assistive activation can emit click without a mouse press.
            b.onclick = e => { if (e.detail === 0) { set(key,true); set(key,false); } };
        };
        bind('btn-up','up'); bind('btn-down','down'); bind('btn-left','left'); bind('btn-right','right');
    },

    // Speed toggle: 1x (500ms, original Java speed) → 2x → 4x → 1x
    toggleSpeed() {
        const s = this.state;
        s.timeScale = s.timeScale === 1 ? 2 : s.timeScale === 2 ? 4 : 1;
        document.getElementById('btn-speed').innerText = 'x' + s.timeScale;
    },
    togglePause() {
        if (!['PLAY', 'REPLAY'].includes(this.state.gameMode)) return;
        if (this.state.animation.isActive && this.state.animation.type !== 'MOVE') return;
        this.state.isPaused = !this.state.isPaused;
        const btn = document.getElementById('btn-pause');
        btn.innerText = this.state.isPaused ? '▶' : 'II';
        if (this.state.isPaused) {
            document.getElementById('overlay').classList.remove('hidden');
            document.getElementById('msg-title').innerText = 'Paused';
            document.getElementById('msg-text').innerText = 'Game paused';
            const b1 = document.getElementById('btn-retry');
            b1.innerText = 'Continue'; b1.onclick = () => this.togglePause();
            b1.style.display = 'inline-block';
            document.getElementById('btn-next').style.display = 'none';
        } else { document.getElementById('overlay').classList.add('hidden'); this.lastFrameTime = performance.now(); }
        btn.blur();
    },

    // Task 3: Draw key/gem sprite from hud.png onto a canvas element
    _drawKeySprite(canvasId, hudImg, sx, sy, sw, sh, isOn) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        canvas.classList.toggle('on', isOn);
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (isOn) {
            ctx.drawImage(hudImg, sx, sy, sw, sh, 0, 0, sw, sh);
        } else {
            // Draw grayed-out version
            ctx.globalAlpha = 0.3;
            ctx.drawImage(hudImg, sx, sy, sw, sh, 0, 0, sw, sh);
            ctx.globalAlpha = 1;
        }
    },

    updateHUD() {
        const s = this.state;
        const meta = LEVEL_META[s.currentLevel];
        document.getElementById('disp-level').innerText = `${s.ruleset === 'pc' ? 'PC ' : ''}${meta?.label || s.currentLevel}`;
        const collectibleIcon = document.getElementById('collectible-icon');
        if (collectibleIcon) collectibleIcon.innerText = s.hasEggs ? '🥚' : '★';
        document.getElementById('disp-stars').innerText = `${s.starsCollected}/${s.starsTotal}`;
        const dot = (id,n) => { const el = document.getElementById(id); if (el) el.classList.toggle('on', n>0); };
        // D10: Key sprites from hud.png (Java: a.java lines 1486-1499)
        // Tile 36 → red(cy)   → hud.png (82,0) 15×25  → HUD: k-r
        // Tile 38 → green(ay)  → hud.png (67,0) 15×25  → HUD: k-g
        // Tile 37 → yellow(aY) → hud.png (52,0) 15×25  → HUD: k-y
        // Tile 42 → dive(an)   → hud.png (97,0) 27×32  → HUD: k-dive
        const hud = Assets.imgs.hud;
        if (hud) {
            this._drawKeySprite('k-r', hud, 82, 0, 15, 25, s.keys.r > 0);
            this._drawKeySprite('k-g', hud, 67, 0, 15, 25, s.keys.b > 0);
            this._drawKeySprite('k-y', hud, 52, 0, 15, 25, s.keys.y > 0);
            this._drawKeySprite('k-dive', hud, 97, 0, 27, 32, s.isDive);
        } else {
            // Fallback: CSS dots if hud.png not loaded
            dot('k-r',s.keys.r); dot('k-g',s.keys.y); dot('k-y',s.keys.b); dot('k-dive',s.isDive?1:0);
        }
        document.getElementById('disp-steps').innerText = s.stepCount;
        const sec = Math.floor(s.gameTime / 1000);
        document.getElementById('disp-time').innerText = `${Math.floor(sec/60).toString().padStart(2,'0')}:${(sec%60).toString().padStart(2,'0')}`;
        // Task 2: replay badge
        const badge = document.getElementById('replay-badge');
        if (badge) badge.classList.toggle('hidden', s.gameMode !== 'REPLAY');
    },

    showMsg(t,txt,retry,next) {
        document.getElementById('overlay').classList.remove('hidden');
        document.getElementById('msg-title').innerText = t;
        document.getElementById('msg-text').innerText = txt;
        document.getElementById('btn-retry').style.display = retry?'inline-block':'none';
        document.getElementById('btn-next').style.display = next?'inline-block':'none';
        document.getElementById('btn-retry').innerText = 'Retry';
        document.getElementById('btn-retry').onclick = () => this.restart();
    }
};

window.app = Game;
window.onload = () => Game.init();
