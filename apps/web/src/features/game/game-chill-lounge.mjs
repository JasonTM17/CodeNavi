/**
 * 200Lab-inspired Chill Lounge & System Design Field Guide modal (#cn-chill-lounge).
 * Mounts inside #cn-overlay-root with focus trap, scroll lock, inert background,
 * 3 accessible tabs (60s Box Breathing + 15s Server Rescue mini-game,
 * 200Lab Field Guide + calculator, and procedural Focus Audio).
 */
import { el, storage } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { createFocusTrap, lockBackgroundScroll, setBackgroundInert } from '../../core/ui/overlay.mjs';
import { setModal } from '../../core/interactions/shortcuts.mjs';
import {
    isSfxEnabled,
    setSfxEnabled,
    playGameSfx,
    getAmbientState,
    subscribeAmbient,
    launchConfettiBurst,
} from './game-juice.mjs';
import { createGuideAndAudioPanels } from './game-chill-guide.mjs';

const BEST_SCORE_KEY = 'codenavi.chill.bestScore';

const BREATH_PHASES = Object.freeze([
    { cls: 'is-inhale', vi: 'Hít vào chậm', en: 'Breathe in' },
    { cls: 'is-hold', vi: 'Giữ nhẹ hơi', en: 'Hold gently' },
    { cls: 'is-exhale', vi: 'Thở ra đều', en: 'Breathe out' },
    { cls: 'is-rest', vi: 'Thả lỏng vai', en: 'Rest & release' },
]);

const RESCUE_NODES = Object.freeze(['CDN', 'WAF', 'LB', 'API', 'Redis', 'Queue', 'PgPool', 'DB', 'LLM']);

const CHILL_LABELS = Object.freeze({
    breathTitle: ['Thở hộp 4-4-4-4', '4-4-4-4 Box Breathing'],
    breathDesc: ['Nhịp thở giúp hạ nhịp tim và lấy lại tỉnh táo chỉ sau 3 chu kỳ.', 'Steady breathing lowers stress and sharpens focus in 3 cycles.'],
    rescueTitle: ['Mini-game 15s: Dập sự cố 502', '15s Mini-Game: Cool the 502s'],
    scoreLbl: ['Điểm', 'Score'],
    timeLbl: ['Còn lại', 'Time'],
    bestLbl: ['Kỷ lục', 'Best'],
    calcTitle: ['Ước lượng nhanh RPS & Cache', 'Quick RPS & Cache Estimator'],
    rpsLbl: ['Tổng lưu lượng (RPS)', 'Total traffic (RPS)'],
    readLbl: ['Tỉ lệ đọc (%)', 'Read ratio (%)'],
    cacheLbl: ['Trúng Cache (%)', 'Cache hit (%)'],
    ambientTitle: ['Âm thanh tập trung', 'Ambient Focus Audio'],
    volLbl: ['Âm lượng nền', 'Ambient volume'],
    sfxTitle: ['Hiệu ứng âm thanh game', 'Game tactile sound FX'],
    sfxDesc: ['Âm thanh nhẹ khi đặt khối, nối dây, chạy mô phỏng và ăn sao.', 'Subtle audio cues when placing blocks, wiring, running, and earning stars.'],
});

let singleton = null;

function readBestScore() {
    try {
        const n = Number(storage.get(BEST_SCORE_KEY));
        return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch {
        return 0;
    }
}

function writeBestScore(score) {
    try {
        storage.set(BEST_SCORE_KEY, String(Math.max(0, Math.floor(score))));
    } catch {}
}

function mountChillModal() {
    const host = document.querySelector('#cn-overlay-root') || document.querySelector('#codenavi');
    let isOpen = false;
    let activeTab = 'relax';
    let openerEl = null;
    let trap = null;
    let scrollLock = null;
    let inertGuard = null;

    let breathTimer = null;
    let breathRunning = false;
    let breathPhaseIdx = 0;
    let breathSecLeft = 4;
    let breathCycles = 0;

    let gameTimer = null;
    let spawnTimer = null;
    let gameRunning = false;
    let gameTimeLeft = 15;
    let gameScore = 0;
    let gameCombo = 0;
    let bestScore = readBestScore();
    const activeHot = new Set();

    const titleEl = el('h2', { id: 'cn-chill-title', class: 'cn-chill-title' });
    const subEl = el('p', { class: 'cn-chill-sub' });
    const closeBtn = el('button', {
        type: 'button',
        class: 'cn-chill-close',
        onclick: () => close({ restoreFocus: true }),
    }, [icon('x', { size: 18 })]);

    const tabDefs = [
        { id: 'relax', vi: 'Giải tỏa 60s', en: '60s De-stress', iconName: 'coffee' },
        { id: 'guide', vi: 'Sổ tay 200Lab', en: '200Lab Guide', iconName: 'bookOpen' },
        { id: 'audio', vi: 'Nhạc tập trung', en: 'Focus Audio', iconName: 'volume2' },
    ];
    const tabBtns = new Map();
    const tabList = el('div', { class: 'cn-chill-tabs', role: 'tablist' }, tabDefs.map((def) => {
        const btn = el('button', {
            type: 'button',
            class: 'cn-chill-tab',
            role: 'tab',
            id: `cn-chill-tab-${def.id}`,
            'aria-controls': `cn-chill-panel-${def.id}`,
            'aria-selected': 'false',
            onclick: () => switchTab(def.id),
        });
        tabBtns.set(def.id, { btn, def });
        return btn;
    }));

    const breathOrb = el('div', { class: 'cn-chill-orb', 'aria-hidden': 'true' });
    const breathPhaseLabel = el('strong', { class: 'cn-chill-breath-phase' });
    const breathCountLabel = el('span', { class: 'cn-chill-breath-sec' });
    const breathMeta = el('span', { class: 'cn-chill-meta' });
    const breathToggleBtn = el('button', {
        type: 'button',
        class: 'cn-button small cn-chill-btn-primary',
        onclick: () => (breathRunning ? stopBreathing() : startBreathing()),
    });
    const breathCard = el('section', { class: 'cn-chill-card cn-chill-breath-card' }, [
        el('div', { class: 'cn-chill-card-head' }, [
            el('h3', { class: 'cn-chill-card-title', 'data-i18n-chill': 'breathTitle' }),
            breathMeta,
        ]),
        el('div', { class: 'cn-chill-breath-stage' }, [
            el('div', { class: 'cn-chill-orb-wrap' }, [breathOrb, breathCountLabel]),
            el('div', { class: 'cn-chill-breath-copy' }, [
                breathPhaseLabel,
                el('p', { class: 'cn-chill-note', 'data-i18n-chill': 'breathDesc' }),
                breathToggleBtn,
            ]),
        ]),
    ]);

    const rescueScoreEl = el('strong', { class: 'cn-chill-stat-val' });
    const rescueBestEl = el('strong', { class: 'cn-chill-stat-val' });
    const rescueTimeEl = el('strong', { class: 'cn-chill-stat-val' });
    const rescueStatusEl = el('p', { class: 'cn-chill-note', role: 'status', 'aria-live': 'polite' });
    const rescueStartBtn = el('button', {
        type: 'button',
        class: 'cn-button small cn-chill-btn-primary',
        onclick: () => (gameRunning ? stopRescueGame(false) : startRescueGame()),
    });
    const rescueTiles = RESCUE_NODES.map((name, idx) => el('button', {
        type: 'button',
        class: 'cn-chill-tile',
        'data-tile': String(idx),
        onclick: () => handleTileHit(idx),
    }, [
        el('span', { class: 'cn-chill-tile-name', text: name }),
        el('span', { class: 'cn-chill-tile-state', text: 'OK' }),
    ]));
    const rescueCard = el('section', { class: 'cn-chill-card' }, [
        el('div', { class: 'cn-chill-card-head' }, [
            el('h3', { class: 'cn-chill-card-title', 'data-i18n-chill': 'rescueTitle' }),
            rescueStartBtn,
        ]),
        el('div', { class: 'cn-chill-mini-stats' }, [
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { 'data-i18n-chill': 'scoreLbl' }), rescueScoreEl]),
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { 'data-i18n-chill': 'timeLbl' }), rescueTimeEl]),
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { 'data-i18n-chill': 'bestLbl' }), rescueBestEl]),
        ]),
        el('div', { class: 'cn-chill-grid' }, rescueTiles),
        rescueStatusEl,
    ]);
    const relaxPanel = el('div', {
        id: 'cn-chill-panel-relax',
        class: 'cn-chill-panel-body',
        role: 'tabpanel',
        'aria-labelledby': 'cn-chill-tab-relax',
    }, [breathCard, rescueCard]);

    const { guidePanel, audioPanel, paintCalculator, paintAudio, paintPlaybook } = createGuideAndAudioPanels();

    const panel = el('section', {
        id: 'cn-chill-lounge',
        class: 'cn-chill-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'cn-chill-title',
        tabindex: '-1',
    }, [
        el('header', { class: 'cn-chill-head' }, [
            el('div', { class: 'cn-chill-head-copy' }, [titleEl, subEl]),
            closeBtn,
        ]),
        tabList,
        el('div', { class: 'cn-chill-scroll' }, [relaxPanel, guidePanel, audioPanel]),
    ]);

    const backdrop = el('div', { class: 'cn-backdrop cn-chill-backdrop', onclick: () => close({ restoreFocus: true }) });
    const overlay = el('div', { class: 'cn-chill-overlay', hidden: true }, [backdrop, panel]);
    host?.append(overlay);

    function paintBreathing() {
        const phase = BREATH_PHASES[breathPhaseIdx];
        breathOrb.className = `cn-chill-orb${breathRunning ? ` ${phase.cls}` : ''}`;
        breathPhaseLabel.textContent = breathRunning ? t(phase.vi, phase.en) : t('Sẵn sàng nghỉ 60 giây', 'Ready for a 60s reset');
        breathCountLabel.textContent = breathRunning ? `${breathSecLeft}s` : '4·4';
        breathMeta.textContent = t(`${breathCycles} chu kỳ`, `${breathCycles} cycles`);
        breathToggleBtn.textContent = breathRunning ? t('Tạm dừng', 'Pause') : t('Bắt đầu thở 4-4-4-4', 'Start 4-4-4-4 breathing');
    }

    function stopBreathing() {
        clearInterval(breathTimer);
        breathTimer = null;
        breathRunning = false;
        paintBreathing();
    }

    function startBreathing() {
        stopBreathing();
        breathRunning = true;
        breathPhaseIdx = 0;
        breathSecLeft = 4;
        paintBreathing();
        breathTimer = setInterval(() => {
            breathSecLeft -= 1;
            if (breathSecLeft <= 0) {
                breathPhaseIdx = (breathPhaseIdx + 1) % BREATH_PHASES.length;
                if (breathPhaseIdx === 0) breathCycles += 1;
                breathSecLeft = 4;
            }
            paintBreathing();
        }, 1000);
    }

    function paintRescueTiles() {
        rescueTiles.forEach((tile, idx) => {
            const hot = activeHot.has(idx);
            tile.classList.toggle('is-hot', hot);
            const st = tile.querySelector('.cn-chill-tile-state');
            if (st) st.textContent = hot ? '502!' : 'OK';
        });
        rescueScoreEl.textContent = String(gameScore);
        rescueTimeEl.textContent = `${gameTimeLeft}s`;
        rescueBestEl.textContent = String(bestScore);
        rescueStartBtn.textContent = gameRunning ? t('Dừng', 'Stop') : t('Chơi 15s', 'Play 15s');
    }

    function spawnSpike() {
        if (!gameRunning) return;
        const maxActive = gameTimeLeft <= 6 ? 3 : 2;
        if (activeHot.size >= maxActive) {
            const oldest = activeHot.values().next().value;
            if (oldest !== undefined) activeHot.delete(oldest);
        }
        const free = [];
        for (let i = 0; i < RESCUE_NODES.length; i += 1) {
            if (!activeHot.has(i)) free.push(i);
        }
        if (free.length) activeHot.add(free[Math.floor(Math.random() * free.length)]);
        paintRescueTiles();
    }

    function stopRescueGame(finished) {
        clearInterval(gameTimer);
        clearInterval(spawnTimer);
        gameTimer = null;
        spawnTimer = null;
        gameRunning = false;
        activeHot.clear();
        if (finished) {
            const isRecord = gameScore > bestScore;
            if (isRecord) {
                bestScore = gameScore;
                writeBestScore(bestScore);
                playGameSfx('gold');
                launchConfettiBurst({ stars: 3 });
                rescueStatusEl.textContent = t(`Kỷ lục mới: ${gameScore} điểm! Đầu óc tỉnh táo hẳn rồi nhé.`, `New personal best: ${gameScore} pts! Mind refreshed.`);
            } else {
                playGameSfx('survive');
                rescueStatusEl.textContent = t(`Hết giờ: ${gameScore} điểm · Kỷ lục ${bestScore}. Quay lại phá đảo màn thôi!`, `Time's up: ${gameScore} pts · Best ${bestScore}. Ready to crush the level!`);
            }
        }
        paintRescueTiles();
    }

    function startRescueGame() {
        stopRescueGame(false);
        gameRunning = true;
        gameTimeLeft = 15;
        gameScore = 0;
        gameCombo = 0;
        rescueStatusEl.textContent = t('Bấm nhanh vào các nút đỏ 502 để làm mát hệ thống!', 'Tap glowing 502 nodes fast to cool them down!');
        spawnSpike();
        paintRescueTiles();
        spawnTimer = setInterval(spawnSpike, 720);
        gameTimer = setInterval(() => {
            gameTimeLeft -= 1;
            if (gameTimeLeft <= 0) {
                gameTimeLeft = 0;
                stopRescueGame(true);
            } else {
                paintRescueTiles();
            }
        }, 1000);
    }

    function handleTileHit(idx) {
        if (!gameRunning) return;
        if (activeHot.has(idx)) {
            activeHot.delete(idx);
            gameCombo += 1;
            const mult = gameCombo >= 6 ? 3 : gameCombo >= 3 ? 2 : 1;
            gameScore += 10 * mult;
            playGameSfx('tap');
            rescueStatusEl.textContent = mult > 1
                ? t(`Combo ×${mult}! Đã hạ nhiệt ${RESCUE_NODES[idx]}`, `Combo ×${mult}! Cooled down ${RESCUE_NODES[idx]}`)
                : t(`Đã hạ nhiệt ${RESCUE_NODES[idx]} (+10)`, `Cooled ${RESCUE_NODES[idx]} (+10)`);
            spawnSpike();
        } else {
            gameCombo = 0;
        }
        paintRescueTiles();
    }

    function paintCopy() {
        titleEl.textContent = t('Góc thư giãn & Sổ tay 200Lab', 'Chill Lounge & 200Lab Field Guide');
        subEl.textContent = t('Nghỉ 60 giây khi căng thẳng, chơi mini-game hạ nhiệt hoặc tra nhanh mẹo kiến trúc.', 'Take a 60s breather, cool down with a mini-game, or skim 200Lab design patterns.');
        closeBtn.setAttribute('aria-label', t('Đóng góc thư giãn', 'Close chill lounge'));
        for (const { btn, def } of tabBtns.values()) {
            btn.replaceChildren(icon(def.iconName, { size: 15 }), el('span', { text: t(def.vi, def.en) }));
        }
        panel.querySelectorAll('[data-i18n-chill]').forEach((node) => {
            const pair = CHILL_LABELS[node.getAttribute('data-i18n-chill')];
            if (pair) node.textContent = t(pair[0], pair[1]);
        });
        paintPlaybook();
        if (!gameRunning && !rescueStatusEl.textContent) {
            rescueStatusEl.textContent = t('Bấm "Chơi 15s" để xả stress nhẹ giữa hai màn khó!', 'Hit "Play 15s" for a quick brain reset between tough levels!');
        }
        paintBreathing();
        paintRescueTiles();
        paintCalculator();
        paintAudio();
    }

    function switchTab(nextId) {
        activeTab = ['relax', 'guide', 'audio'].includes(nextId) ? nextId : 'relax';
        for (const [id, { btn }] of tabBtns.entries()) {
            const on = id === activeTab;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', String(on));
            btn.setAttribute('tabindex', on ? '0' : '-1');
        }
        relaxPanel.hidden = activeTab !== 'relax';
        guidePanel.hidden = activeTab !== 'guide';
        audioPanel.hidden = activeTab !== 'audio';
    }

    function onKeydown(event) {
        if (!isOpen || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close({ restoreFocus: true });
    }

    function open({ opener = null, tab = 'relax' } = {}) {
        openerEl = opener || document.activeElement;
        paintCopy();
        switchTab(tab);
        if (isOpen) return;
        isOpen = true;
        overlay.hidden = false;
        setModal('chill-lounge', true);
        scrollLock = lockBackgroundScroll();
        inertGuard = setBackgroundInert(overlay);
        trap = createFocusTrap(panel, { scope: 'document' });
        trap.activate();
        document.addEventListener('keydown', onKeydown, true);
        closeBtn.focus({ preventScroll: true });
    }

    function close({ restoreFocus = false } = {}) {
        if (!isOpen) return;
        isOpen = false;
        stopBreathing();
        stopRescueGame(false);
        overlay.hidden = true;
        document.removeEventListener('keydown', onKeydown, true);
        trap?.deactivate();
        trap = null;
        inertGuard?.restore();
        inertGuard = null;
        scrollLock?.restore();
        scrollLock = null;
        setModal('chill-lounge', false);
        if (restoreFocus && openerEl?.isConnected) openerEl.focus?.({ preventScroll: true });
    }

    const unsubAudio = subscribeAmbient(() => { if (isOpen) paintAudio(); });
    paintCopy();
    switchTab('relax');

    return { open, close, refresh: paintCopy, dispose() { close(); unsubAudio(); overlay.remove(); } };
}

export function openChillLounge(options = {}) {
    if (!singleton) singleton = mountChillModal();
    singleton.open(options);
}

/** Compact reusable HUD controls (SFX toggle + Chill Lounge button) for Game Map & Levels. */
export function createGameLoungeControls({ compact = false, iconOnly = false } = {}) {
    const sfxBtn = el('button', {
        type: 'button',
        class: 'cn-button small cn-chill-hud-btn',
        'data-action': 'game-sfx-toggle',
        onclick: () => {
            const next = !isSfxEnabled();
            setSfxEnabled(next);
            if (next) playGameSfx('place');
        },
    });
    const dot = el('span', { class: 'cn-chill-live-dot', 'aria-hidden': 'true', hidden: true });
    const chillLabel = iconOnly ? null : el('span', { class: 'cn-chill-hud-label' });
    const chillBtn = el('button', {
        type: 'button',
        class: `cn-button small cn-chill-hud-btn${compact ? ' is-compact' : ''}${iconOnly ? ' is-icon-only' : ''}`,
        'data-action': 'game-chill-open',
        onclick: () => openChillLounge({ opener: chillBtn, tab: 'relax' }),
    }, [icon('coffee', { size: 14 }), chillLabel, dot].filter(Boolean));

    const root = el('div', { class: 'cn-chill-hud-group' }, [sfxBtn, chillBtn]);

    function sync() {
        const st = getAmbientState();
        sfxBtn.replaceChildren(icon(st.sfx ? 'volume2' : 'volumeX', { size: 14 }));
        sfxBtn.setAttribute('aria-pressed', String(st.sfx));
        const sfxText = st.sfx ? t('Tắt âm thanh hiệu ứng', 'Mute sound FX') : t('Bật âm thanh hiệu ứng', 'Enable sound FX');
        sfxBtn.setAttribute('aria-label', sfxText);
        sfxBtn.setAttribute('title', sfxText);
        const chillTip = t('Góc thư giãn · Sổ tay 200Lab', 'Chill Lounge · 200Lab Guide');
        if (chillLabel) chillLabel.textContent = compact ? t('Thư giãn', 'Chill') : t('Góc thư giãn · 200Lab', 'Chill Lounge · 200Lab');
        chillBtn.setAttribute('aria-label', chillTip);
        chillBtn.setAttribute('title', chillTip);
        dot.hidden = st.track === 'off';
    }
    const unsub = subscribeAmbient(sync);
    sync();

    return {
        root,
        open: (tab = 'relax') => openChillLounge({ opener: chillBtn, tab }),
        refresh: () => { sync(); singleton?.refresh?.(); },
        dispose: () => unsub(),
    };
}
