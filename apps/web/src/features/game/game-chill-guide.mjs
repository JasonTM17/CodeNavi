/**
 * 200Lab Field Guide + live RPS/Cache estimator + procedural Focus Audio tab panels
 * for the Chill Lounge modal (split from ./game-chill-lounge.mjs to stay <= 600 LOC).
 */
import { el } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import {
    isSfxEnabled,
    setSfxEnabled,
    playGameSfx,
    getAmbientState,
    setAmbientTrack,
    setAmbientVolume,
} from './game-juice.mjs';

const PLAYBOOK_CARDS = Object.freeze([
    {
        tag: 'CDN + Blob',
        viTitle: 'Ảnh tĩnh làm sập Origin',
        enTitle: 'Static media floods Origin',
        viBody: 'Đặt DNS & CDN + Lưu trữ Blob trước máy chủ ứng dụng để gánh 80–95% tải ảnh/video tĩnh.',
        enBody: 'Place DNS & CDN + Object Storage in front of app servers to offload 80–95% of static assets.',
    },
    {
        tag: 'Redis Cache',
        viTitle: 'DB đọc quá tải / Stampede',
        enTitle: 'Read overload / Stampede',
        viBody: 'Thêm Redis Cache cho dữ liệu nóng và bật Singleflight Lock để chặn hàng nghìn request cùng lao vào DB.',
        enBody: 'Add Redis Cache for hot reads and enable Singleflight Lock to stop thundering-herd misses.',
    },
    {
        tag: 'PgBouncer',
        viTitle: 'Cạn Connection Pool DB',
        enTitle: 'DB connection pool exhausted',
        viBody: 'Nhiều replica App mở quá nhiều kết nối trực tiếp sẽ làm DB ngộp — đặt PgBouncer gom kết nối ở giữa.',
        enBody: 'Many app replicas exhaust raw DB sockets — multiplex connections through PgBouncer.',
    },
    {
        tag: 'Queue + Worker',
        viTitle: 'Bão ghi làm nghẽn IOPS',
        enTitle: 'Write spikes saturate IOPS',
        viBody: 'Tách tác vụ không cần phản hồi ngay sang Hàng đợi (Message Queue) + Worker Pool để làm mượt đỉnh tải.',
        enBody: 'Decouple non-blocking writes into a Message Queue + Worker Pool to smooth sudden spikes.',
    },
    {
        tag: 'Backoff + CB',
        viTitle: 'Bão Retry tự khuếch đại',
        enTitle: 'Self-inflicted retry storm',
        viBody: 'Tránh Retry ngay lập tức khi quá tải — chuyển sang Exponential Backoff và bật Circuit Breaker.',
        enBody: 'Never retry immediately under overload — switch to Exponential Backoff with Circuit Breaker.',
    },
    {
        tag: 'AI Governance',
        viTitle: 'Vỡ ngân sách Token AI',
        enTitle: 'AI token budget blowout',
        viBody: 'Bật Semantic Cache trên Redis (cắt ~52% lời gọi AI lặp) + Tiered Routing để giữ chi phí đạt 3★.',
        enBody: 'Enable Redis Semantic Cache (~52% fewer repeat LLM calls) + Tiered Routing for 3★ cost.',
    },
]);

const AMBIENT_TRACKS = Object.freeze([
    { id: 'off', vi: 'Tắt nhạc nền', en: 'Audio off', viSub: 'Yên tĩnh hoàn toàn', enSub: 'Complete silence' },
    { id: 'rain', vi: 'Mưa rơi dịu', en: 'Soft rain', viSub: 'Tiếng mưa lọc mềm giảm nhiễu', enSub: 'Gentle filtered rain ambience' },
    { id: 'brown', vi: 'Quán cà phê trầm', en: 'Deep cafe hum', viSub: 'Âm trầm ấm giúp tập trung sâu', enSub: 'Warm brown noise for deep focus' },
    { id: 'lofi', vi: 'Sóng tập trung', en: 'Warm Lo-Fi pad', viSub: 'Hợp âm Fmaj9 êm dịu nhẹ nhàng', enSub: 'Calm floating Fmaj9 synth pad' },
]);

export function createGuideAndAudioPanels() {
    const calc = { rps: 4500, readPct: 90, cachePct: 80 };
    const rpsValEl = el('strong', { class: 'cn-chill-mono' });
    const readValEl = el('strong', { class: 'cn-chill-mono' });
    const cacheValEl = el('strong', { class: 'cn-chill-mono' });
    const outCacheRps = el('strong', { class: 'cn-chill-stat-val' });
    const outDbRead = el('strong', { class: 'cn-chill-stat-val' });
    const outDbWrite = el('strong', { class: 'cn-chill-stat-val' });
    const outAppCount = el('strong', { class: 'cn-chill-stat-val' });
    const calcInsight = el('p', { class: 'cn-chill-insight' });

    const rpsSlider = el('input', {
        type: 'range', min: '500', max: '20000', step: '500', value: String(calc.rps), class: 'cn-chill-range',
        oninput: (ev) => { calc.rps = Number(ev.target.value); paintCalculator(); },
    });
    const readSlider = el('input', {
        type: 'range', min: '50', max: '98', step: '2', value: String(calc.readPct), class: 'cn-chill-range',
        oninput: (ev) => { calc.readPct = Number(ev.target.value); paintCalculator(); },
    });
    const cacheSlider = el('input', {
        type: 'range', min: '0', max: '95', step: '5', value: String(calc.cachePct), class: 'cn-chill-range',
        oninput: (ev) => { calc.cachePct = Number(ev.target.value); paintCalculator(); },
    });

    const calcCard = el('section', { class: 'cn-chill-card' }, [
        el('div', { class: 'cn-chill-card-head' }, [
            el('h3', { class: 'cn-chill-card-title', 'data-i18n-chill': 'calcTitle' }),
            el('span', { class: 'cn-chill-meta', text: '200Lab Back-of-the-Envelope' }),
        ]),
        el('div', { class: 'cn-chill-sliders' }, [
            el('label', { class: 'cn-chill-slider-row' }, [
                el('div', { class: 'cn-chill-slider-head' }, [el('span', { 'data-i18n-chill': 'rpsLbl' }), rpsValEl]),
                rpsSlider,
            ]),
            el('label', { class: 'cn-chill-slider-row' }, [
                el('div', { class: 'cn-chill-slider-head' }, [el('span', { 'data-i18n-chill': 'readLbl' }), readValEl]),
                readSlider,
            ]),
            el('label', { class: 'cn-chill-slider-row' }, [
                el('div', { class: 'cn-chill-slider-head' }, [el('span', { 'data-i18n-chill': 'cacheLbl' }), cacheValEl]),
                cacheSlider,
            ]),
        ]),
        el('div', { class: 'cn-chill-calc-grid' }, [
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { text: 'Cache RPS' }), outCacheRps]),
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { text: 'DB Read' }), outDbRead]),
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { text: 'DB Write' }), outDbWrite]),
            el('div', { class: 'cn-chill-mini-stat' }, [el('span', { text: 'App (~650/n)' }), outAppCount]),
        ]),
        calcInsight,
    ]);

    const playbookList = el('div', { class: 'cn-chill-playbook' });
    const guidePanel = el('div', {
        id: 'cn-chill-panel-guide',
        class: 'cn-chill-panel-body',
        role: 'tabpanel',
        'aria-labelledby': 'cn-chill-tab-guide',
        hidden: true,
    }, [calcCard, playbookList]);

    const trackBtns = new Map();
    const trackGrid = el('div', { class: 'cn-chill-audio-grid' }, AMBIENT_TRACKS.map((tr) => {
        const titleNode = el('strong', { class: 'cn-chill-audio-title' });
        const subNode = el('span', { class: 'cn-chill-audio-sub' });
        const btn = el('button', {
            type: 'button',
            class: 'cn-chill-audio-card',
            'aria-pressed': 'false',
            onclick: () => setAmbientTrack(tr.id),
        }, [titleNode, subNode]);
        trackBtns.set(tr.id, { btn, tr, titleNode, subNode });
        return btn;
    }));
    const volValEl = el('strong', { class: 'cn-chill-mono' });
    const volSlider = el('input', {
        type: 'range', min: '10', max: '100', step: '5', value: String(Math.round(getAmbientState().volume * 100)),
        class: 'cn-chill-range',
        oninput: (ev) => setAmbientVolume(Number(ev.target.value) / 100),
    });
    const sfxToggleBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        onclick: () => {
            const next = !isSfxEnabled();
            setSfxEnabled(next);
            if (next) playGameSfx('survive');
        },
    });
    const audioPanel = el('div', {
        id: 'cn-chill-panel-audio',
        class: 'cn-chill-panel-body',
        role: 'tabpanel',
        'aria-labelledby': 'cn-chill-tab-audio',
        hidden: true,
    }, [
        el('section', { class: 'cn-chill-card' }, [
            el('div', { class: 'cn-chill-card-head' }, [
                el('h3', { class: 'cn-chill-card-title', 'data-i18n-chill': 'ambientTitle' }),
                el('span', { class: 'cn-chill-meta', text: 'Web Audio · Offline' }),
            ]),
            trackGrid,
            el('label', { class: 'cn-chill-slider-row' }, [
                el('div', { class: 'cn-chill-slider-head' }, [el('span', { 'data-i18n-chill': 'volLbl' }), volValEl]),
                volSlider,
            ]),
        ]),
        el('section', { class: 'cn-chill-card cn-chill-sfx-row' }, [
            el('div', {}, [
                el('h3', { class: 'cn-chill-card-title', 'data-i18n-chill': 'sfxTitle' }),
                el('p', { class: 'cn-chill-note', 'data-i18n-chill': 'sfxDesc' }),
            ]),
            sfxToggleBtn,
        ]),
    ]);

    function paintCalculator() {
        const readRps = Math.round(calc.rps * (calc.readPct / 100));
        const writeRps = Math.max(0, calc.rps - readRps);
        const cacheRps = Math.round(readRps * (calc.cachePct / 100));
        const dbReadRps = Math.max(0, readRps - cacheRps);
        const appServers = Math.max(1, Math.ceil(calc.rps / 650));
        rpsValEl.textContent = `${calc.rps.toLocaleString('en-US')} RPS`;
        readValEl.textContent = `${calc.readPct}%`;
        cacheValEl.textContent = `${calc.cachePct}%`;
        outCacheRps.textContent = `${cacheRps.toLocaleString('en-US')}`;
        outDbRead.textContent = `${dbReadRps.toLocaleString('en-US')}`;
        outDbWrite.textContent = `${writeRps.toLocaleString('en-US')}`;
        outAppCount.textContent = `${appServers}×`;
        const relief = readRps > 0 && dbReadRps > 0 ? (readRps / dbReadRps).toFixed(1) : '∞';
        if (writeRps >= 900) {
            calcInsight.textContent = t(
                `Tải ghi ${writeRps.toLocaleString('en-US')} RPS khá cao — nên đệm qua Message Queue + Worker Pool để bảo vệ Primary DB.`,
                `Write load of ${writeRps.toLocaleString('en-US')} RPS is heavy — buffer through a Message Queue + Worker Pool.`,
            );
        } else if (calc.cachePct >= 70) {
            calcInsight.textContent = t(
                `Tỉ lệ trúng Cache ${calc.cachePct}% giúp giảm tới ${relief}× tải đọc xuống DB, giữ p95 cực thấp với chi phí nhỏ.`,
                `${calc.cachePct}% cache hit rate cuts DB read load by ${relief}×, keeping p95 low on a lean budget.`,
            );
        } else {
            calcInsight.textContent = t(
                `DB đang gánh ${dbReadRps.toLocaleString('en-US')} RPS đọc — thêm Redis Cache hoặc Read Replica để chia tải ngay.`,
                `DB is absorbing ${dbReadRps.toLocaleString('en-US')} read RPS — add Redis Cache or a Read Replica to offload it.`,
            );
        }
    }

    function paintAudio() {
        const st = getAmbientState();
        for (const { btn, tr, titleNode, subNode } of trackBtns.values()) {
            const on = st.track === tr.id;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-pressed', String(on));
            titleNode.textContent = t(tr.vi, tr.en);
            subNode.textContent = t(tr.viSub, tr.enSub);
        }
        volSlider.value = String(Math.round(st.volume * 100));
        volValEl.textContent = `${Math.round(st.volume * 100)}%`;
        sfxToggleBtn.textContent = st.sfx ? t('Đang bật (Bấm để tắt)', 'On (Click to mute)') : t('Đang tắt (Bấm để bật)', 'Muted (Click to enable)');
        sfxToggleBtn.setAttribute('aria-pressed', String(st.sfx));
    }

    function paintPlaybook() {
        playbookList.replaceChildren(...PLAYBOOK_CARDS.map((card) => el('article', { class: 'cn-chill-play-card' }, [
            el('div', { class: 'cn-chill-play-head' }, [
                el('strong', { text: t(card.viTitle, card.enTitle) }),
                el('span', { class: 'cn-chill-play-tag', text: card.tag }),
            ]),
            el('p', { text: t(card.viBody, card.enBody) }),
        ])));
    }

    return { guidePanel, audioPanel, paintCalculator, paintAudio, paintPlaybook };
}
