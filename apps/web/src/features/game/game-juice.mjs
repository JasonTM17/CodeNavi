/**
 * 200Lab-inspired tactile audio FX, procedural focus soundscapes, confetti burst,
 * warm incident-companion copy, and one-click rescue component suggestions.
 * Zero external assets; respects prefers-reduced-motion and Web Audio gesture rules.
 */
import { el, storage } from '../../core/ui/dom.mjs';

const SFX_STORAGE_KEY = 'codenavi.game.sfx';
const AMBIENT_VOL_KEY = 'codenavi.game.ambientVol';

let audioCtx = null;
let ambientNodes = null;
let ambientTrack = 'off';
let ambientVolume = 0.25;
const ambientListeners = new Set();
const crashStreaks = new Map();

try {
    const rawVol = Number(storage.get(AMBIENT_VOL_KEY));
    if (Number.isFinite(rawVol) && rawVol >= 0.05 && rawVol <= 1) ambientVolume = rawVol;
} catch {}

function reducedMotion() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;
}

function ensureAudioContext() {
    if (typeof window === 'undefined') return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        return audioCtx;
    } catch {
        return null;
    }
}

export function isSfxEnabled() {
    try {
        return storage.get(SFX_STORAGE_KEY) !== 'off';
    } catch {
        return true;
    }
}

export function setSfxEnabled(enabled) {
    try {
        storage.set(SFX_STORAGE_KEY, enabled ? 'on' : 'off');
    } catch {}
    notifyAmbient();
}

function tone(ctx, { freq, endFreq = null, type = 'sine', start = 0, duration = 0.12, gain = 0.05 }) {
    const now = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.linearRampToValueAtTime(gain, now + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
}

/** Play subtle procedural Web Audio feedback for game actions. */
export function playGameSfx(kind) {
    if (!isSfxEnabled()) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
        if (kind === 'place') {
            tone(ctx, { freq: 340, endFreq: 520, type: 'triangle', duration: 0.085, gain: 0.045 });
        } else if (kind === 'wire') {
            tone(ctx, { freq: 520, endFreq: 740, type: 'sine', duration: 0.07, gain: 0.038 });
            tone(ctx, { freq: 780, type: 'sine', start: 0.045, duration: 0.08, gain: 0.03 });
        } else if (kind === 'run') {
            tone(ctx, { freq: 440, endFreq: 554, type: 'sine', duration: 0.11, gain: 0.035 });
        } else if (kind === 'tap') {
            tone(ctx, { freq: 620, endFreq: 860, type: 'triangle', duration: 0.06, gain: 0.04 });
        } else if (kind === 'crash') {
            tone(ctx, { freq: 240, endFreq: 130, type: 'triangle', duration: 0.18, gain: 0.055 });
            tone(ctx, { freq: 165, endFreq: 98, type: 'sine', start: 0.1, duration: 0.22, gain: 0.045 });
        } else if (kind === 'survive' || kind === 'gold') {
            const notes = kind === 'gold' ? [523.25, 659.25, 783.99, 987.77, 1046.5] : [523.25, 659.25, 783.99, 1046.5];
            notes.forEach((f, i) => {
                tone(ctx, { freq: f, type: 'triangle', start: i * 0.065, duration: 0.22, gain: 0.042 });
            });
        }
    } catch {}
}

function stopAmbientNodes() {
    if (!ambientNodes) return;
    const old = ambientNodes;
    ambientNodes = null;
    try {
        for (const src of old.sources) {
            try { src.stop(); } catch {}
        }
        old.master?.disconnect();
    } catch {}
}

function buildNoiseBuffer(ctx, brown = false) {
    const len = ctx.sampleRate * 3;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i += 1) {
        const white = Math.random() * 2 - 1;
        if (brown) {
            last = (last + 0.02 * white) / 1.02;
            data[i] = last * 3.2;
        } else {
            last = 0.72 * last + 0.28 * white;
            data[i] = last * 0.85;
        }
    }
    return buf;
}

function notifyAmbient() {
    const snap = getAmbientState();
    for (const fn of ambientListeners) {
        try { fn(snap); } catch {}
    }
}

export function getAmbientState() {
    return { track: ambientTrack, volume: ambientVolume, sfx: isSfxEnabled() };
}

export function subscribeAmbient(fn) {
    ambientListeners.add(fn);
    return () => ambientListeners.delete(fn);
}

export function setAmbientVolume(next) {
    const clamped = Math.min(1, Math.max(0.05, Number(next) || 0.25));
    ambientVolume = clamped;
    try { storage.set(AMBIENT_VOL_KEY, String(clamped)); } catch {}
    if (ambientNodes?.master && audioCtx) {
        const scale = ambientTrack === 'lofi' ? 0.08 : 0.16;
        ambientNodes.master.gain.setTargetAtTime(clamped * scale, audioCtx.currentTime, 0.08);
    }
    notifyAmbient();
}

/** Procedural offline ambient focus audio: 'off' | 'rain' | 'brown' | 'lofi'. */
export function setAmbientTrack(track) {
    const next = ['off', 'rain', 'brown', 'lofi'].includes(track) ? track : 'off';
    stopAmbientNodes();
    ambientTrack = next;
    if (next === 'off') {
        notifyAmbient();
        return;
    }
    const ctx = ensureAudioContext();
    if (!ctx) {
        ambientTrack = 'off';
        notifyAmbient();
        return;
    }
    try {
        const master = ctx.createGain();
        const scale = next === 'lofi' ? 0.08 : 0.16;
        master.gain.setValueAtTime(0.0001, ctx.currentTime);
        master.gain.linearRampToValueAtTime(ambientVolume * scale, ctx.currentTime + 0.5);
        master.connect(ctx.destination);
        const sources = [];

        if (next === 'rain' || next === 'brown') {
            const src = ctx.createBufferSource();
            src.buffer = buildNoiseBuffer(ctx, next === 'brown');
            src.loop = true;
            const filter = ctx.createBiquadFilter();
            filter.type = next === 'rain' ? 'bandpass' : 'lowpass';
            filter.frequency.setValueAtTime(next === 'rain' ? 920 : 320, ctx.currentTime);
            filter.Q.setValueAtTime(next === 'rain' ? 0.65 : 0.7, ctx.currentTime);
            src.connect(filter);
            filter.connect(master);
            src.start();
            sources.push(src);
        } else if (next === 'lofi') {
            const filter = ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(620, ctx.currentTime);
            filter.connect(master);
            // Calm Fmaj9 warm pad (F3, A3, C4, E4, G4)
            [174.61, 220.0, 261.63, 329.63, 392.0].forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const voiceGain = ctx.createGain();
                osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
                osc.frequency.setValueAtTime(freq, ctx.currentTime);
                osc.detune.setValueAtTime((idx - 2) * 3.5, ctx.currentTime);
                voiceGain.gain.setValueAtTime(0.18, ctx.currentTime);
                osc.connect(voiceGain);
                voiceGain.connect(filter);
                osc.start();
                sources.push(osc);
            });
        }
        ambientNodes = { master, sources };
    } catch {
        ambientTrack = 'off';
    }
    notifyAmbient();
}

/** Lightweight confetti burst mounted strictly inside #cn-overlay-root. */
export function launchConfettiBurst({ stars = 1 } = {}) {
    if (typeof document === 'undefined' || typeof window === 'undefined' || reducedMotion()) return;
    const host = document.querySelector('#cn-overlay-root') || document.querySelector('#codenavi');
    if (!host) return;
    const canvas = el('canvas', { class: 'cn-juice-confetti', 'aria-hidden': 'true' });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth || 1024;
    const h = window.innerHeight || 768;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    host.append(canvas);

    const palette = stars >= 3
        ? ['#ffa116', '#f5b942', '#34d399', '#1b873f', '#f4f4f5']
        : ['#34d399', '#1b873f', '#5eead4', '#ffa116', '#a1a1aa'];
    const count = stars >= 3 ? 64 : 42;
    const particles = Array.from({ length: count }, (_, i) => {
        const angle = (-Math.PI / 2) + (Math.random() - 0.5) * 1.45;
        const speed = 5.5 + Math.random() * 8.5;
        return {
            x: w * (0.25 + (i % 2) * 0.5) + (Math.random() - 0.5) * 80,
            y: h * 0.34,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 2,
            size: 5 + Math.random() * 5,
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 0.24,
            color: palette[i % palette.length],
            life: 1,
        };
    });

    const start = performance.now();
    const duration = 1650;
    function tick(now) {
        const elapsed = now - start;
        if (elapsed >= duration || !canvas.isConnected) {
            canvas.remove();
            return;
        }
        ctx.clearRect(0, 0, w, h);
        const fade = elapsed > duration * 0.65 ? 1 - (elapsed - duration * 0.65) / (duration * 0.35) : 1;
        for (const p of particles) {
            p.x += p.vx;
            p.y += p.vy;
            p.vy += 0.26;
            p.vx *= 0.992;
            p.rot += p.vrot;
            ctx.save();
            ctx.globalAlpha = Math.max(0, fade);
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.62);
            ctx.restore();
        }
        requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
}

/** Track consecutive crashes per level for warm, stress-relieving coach copy. */
export function recordLevelOutcome(levelKey, survived) {
    const key = String(levelKey || 'default');
    if (survived) {
        crashStreaks.set(key, 0);
        return 0;
    }
    const next = (crashStreaks.get(key) || 0) + 1;
    crashStreaks.set(key, next);
    return next;
}

const COMPANION_BY_REASON = Object.freeze({
    ORIGIN_BANDWIDTH_EXHAUSTED: [
        'Máy chủ gốc vừa "đổ mồ hôi hột" vì gánh ảnh tĩnh — gắn thêm DNS & CDN để chia lửa nhé!',
        'Origin is sweating under static media — drop a DNS & CDN in front to share the load!',
    ],
    CONN_POOL_EXHAUSTED: [
        'Database đang "nghẹt thở" vì quá nhiều kết nối mở cùng lúc — thả PgBouncer vào là nhẹ tênh!',
        'The database is gasping for connections — add PgBouncer and watch it breathe again!',
    ],
    CACHE_STAMPEDE_OVERLOAD: [
        'Cả đám request cùng lao vào DB lúc cache hết hạn — bật Singleflight Lock trên Redis là êm ngay!',
        'A thundering herd hit your DB on cache expiry — enable Singleflight Lock on Redis!',
    ],
    RETRY_STORM_CASCADE: [
        'Retry dồn dập làm hệ thống tự "tấn công" chính mình — chuyển sang Exponential Backoff + Circuit Breaker nhé!',
        'Immediate retries turned a hiccup into a storm — switch to Exponential Backoff + Circuit Breaker!',
    ],
    DB_WRITE_IOPS_SATURATED: [
        'Lượt ghi ập vào DB nhanh quá mức chịu tải — đặt Hàng đợi + Worker đệm phía trước để làm mượt sóng!',
        'Write spikes flooded the DB — buffer them with a Message Queue + Worker Pool!',
    ],
    TOKEN_BUDGET_BLOWOUT: [
        'Hóa đơn token AI vừa tăng vọt — bật Semantic Cache trên Redis và Tiered Routing để tiết kiệm hơn nửa!',
        'AI token spend spiked — toggle Semantic Cache on Redis and Tiered Routing to slash costs!',
    ],
    BOT_FLOOD_UNMITIGATED: [
        'Làn sóng bot đang quấy phá cổng vào — dựng tường Bảo vệ WAF chặn ngay ở biên!',
        'A bot flood stormed the gate — place a Guardrail WAF at the edge to filter it out!',
    ],
    BUDGET_EXCEEDED: [
        'Kiến trúc rất khỏe nhưng hơi "sang tay" vượt trần ngân sách — tinh gọn bớt tier/replica để ăn 3★ nhé!',
        'Strong architecture, just over budget — trim a tier or replica to lock in 3★!',
    ],
});

export function buildCompanionMessage({ reason, isSurvived, stars, crashStreak, locale }) {
    const en = locale === 'en';
    if (isSurvived) {
        if (stars >= 3) {
            return en
                ? 'Zero alerts, Gold budget locked — on-call engineers sleep peacefully tonight!'
                : 'Hệ thống chạy êm ru, giữ trọn ngân sách Gold — trực on-call đêm nay ngủ ngon rồi!';
        }
        return en
            ? 'It stood up to the spike! Want 3★ Gold? Trim unused capacity or tighten caching.'
            : 'Hệ thống trụ vững rồi! Muốn săn 3★ Vàng? Thử tinh gọn tier hoặc tận dụng cache thêm nhé.';
    }
    if (crashStreak >= 2) {
        return en
            ? `Crash #${crashStreak} — don't sweat it! Even senior architects blow up staging before hitting 3★. Grab a free Nudge or take a 60s chill break.`
            : `Lần sập thứ ${crashStreak} rồi — đừng căng thẳng! Kiến trúc sư kỳ cựu cũng làm sập staging vài bận trước khi đạt 3★. Thử mở Gợi ý nhỏ (miễn phí) hoặc nghỉ xả hơi 60 giây nhé.`;
    }
    const pair = COMPANION_BY_REASON[reason];
    if (pair) return en ? pair[1] : pair[0];
    return en
        ? 'Every crash is telemetry in disguise — click the overloaded node below to see what buckled first.'
        : 'Mỗi lần sập là một manh mối quý — bấm vào nút quá tải bên dưới để tìm điểm nghẽn đầu tiên nhé.';
}

const RESCUE_BY_REASON = Object.freeze({
    ORIGIN_BANDWIDTH_EXHAUSTED: ['dns_cdn', 'object_storage'],
    CONN_POOL_EXHAUSTED: ['pgbouncer_pooler'],
    CACHE_STAMPEDE_OVERLOAD: ['redis_cache'],
    BOT_FLOOD_UNMITIGATED: ['guardrail_waf', 'api_gateway'],
    DB_WRITE_IOPS_SATURATED: ['message_queue', 'worker_pool'],
    QUEUE_BACKLOG_OVERFLOW: ['worker_pool'],
    VECTOR_INDEX_MISSING: ['vector_db'],
    LLM_ROUTER_MISSING: ['llm_router'],
    SLA_LATENCY_EXCEEDED: ['redis_cache', 'dns_cdn', 'load_balancer'],
    SLA_ERROR_RATE_EXCEEDED: ['load_balancer', 'redis_cache'],
});

/** Suggest one real allowed missing component that directly helps the failure reason. */
export function suggestRescueComponent(reason, topology, allowedComponents) {
    const candidates = RESCUE_BY_REASON[reason];
    if (!candidates?.length) return null;
    const allowed = Array.isArray(allowedComponents) ? new Set(allowedComponents) : null;
    const existing = new Set((Array.isArray(topology?.nodes) ? topology.nodes : []).map((n) => n.type));
    for (const type of candidates) {
        if (allowed && !allowed.has(type)) continue;
        if (!existing.has(type)) return type;
    }
    return null;
}

/** Play SFX + confetti and return verdict companion metadata for a level run/submit. */
export function handleLevelOutcomeFeedback({ levelId, record, problem, rawTopology, locale, onOpenChill }) {
    const isFinished = record?.lifecycle === 'finished';
    if (!isFinished) return {};
    const preview = record?.systemDesignPreview;
    const isSurvived = record?.verdict === 'AC' || preview?.sloMet === true;
    const stars = Number(preview?.stars ?? record?.stars ?? (isSurvived ? 1 : 0));
    const crashStreak = recordLevelOutcome(levelId, isSurvived);
    if (isSurvived) {
        playGameSfx(stars >= 3 ? 'gold' : 'survive');
        launchConfettiBurst({ stars });
    } else {
        playGameSfx('crash');
    }
    const reason = record?.reasonCode || preview?.waves?.find((w) => !w.passed)?.reasonCode || '';
    let parsedTopology = null;
    if (typeof rawTopology === 'string') {
        try { parsedTopology = JSON.parse(rawTopology); } catch {}
    }
    const allowed = Array.isArray(problem?.systemDesign?.allowedComponents)
        ? problem.systemDesign.allowedComponents.map((c) => (typeof c === 'string' ? c : (c?.type || c?.kind || c?.id))).filter(Boolean)
        : null;
    return {
        companionText: buildCompanionMessage({ reason, isSurvived, stars, crashStreak, locale }),
        rescueType: !isSurvived ? suggestRescueComponent(reason, parsedTopology, allowed) : null,
        crashStreak,
        onOpenChill,
    };
}

