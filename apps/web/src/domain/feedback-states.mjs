/**
 * Pure feedback-state contract for judge results, campaign unlocks, star retention,
 * Pattern Studio violations and System Design explanations.
 *
 * U5 requires every result surface to show the *real* state the server reported:
 * a queued/running attempt must not invent a progress percentage, a compile error
 * may only point at a line the payload proves, a system error must carry the
 * support code the server emitted, and a previous best star count can never be
 * lowered by a later run. Everything here is derived from fields the app already
 * receives (`codenavi`/record projections, `campaign.json`, engine previews), with
 * no DOM, no fetch, no clock read and no locale-global read. Copy is returned as
 * explicit vi/en pairs so a caller never has to guess which locale is active.
 *
 * The only import is the frozen game string table, used to label campaign worlds
 * in English; it carries no DOM, no mutable state and no active-locale read.
 */
import { GAME_STRINGS } from '../core/i18n/strings/game.mjs';

const STAR_LIMIT = 3;
const WORLD_UNLOCK_RATIO = 0.7;
const HINT_KEYS_SUFFIX = ':hints';
const SOLUTION_HINT_TIER = 'solution';
const SOLUTION_TIER_STAR_CAP = 1;

/** Verdict codes the judge plane can actually emit (`packages/contracts` VERDICTS). */
export const VERDICT_CODES = Object.freeze(['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE']);

const LIFECYCLE_COPY = Object.freeze({
    queued: {
        titleVi: 'Đang chờ máy chấm',
        titleEn: 'Waiting for the judge',
        nextActionVi: 'Mở lịch sử để theo dõi lượt chấm này.',
        nextActionEn: 'Open history to follow this attempt.',
        guidanceVi: 'Mã vẫn sửa được; kết quả tự cập nhật khi máy chấm nhận lượt.',
        guidanceEn: 'Your code stays editable; the result updates once the judge picks it up.',
    },
    preparing: {
        titleVi: 'Máy chấm đang chuẩn bị',
        titleEn: 'The judge is preparing',
        nextActionVi: 'Chờ máy chấm sẵn sàng; không nộp lặp.',
        nextActionEn: 'Wait for the judge; do not resubmit.',
        guidanceVi: 'Mã vẫn sửa được; kết quả tự cập nhật.',
        guidanceEn: 'Your code stays editable; the result updates automatically.',
    },
    compiling: {
        titleVi: 'Đang biên dịch',
        titleEn: 'Compiling',
        nextActionVi: 'Chờ biên dịch xong trước khi chạy lại.',
        nextActionEn: 'Wait for compilation before running again.',
        guidanceVi: 'Mã vẫn sửa được; kết quả tự cập nhật.',
        guidanceEn: 'Your code stays editable; the result updates automatically.',
    },
    checking: {
        titleVi: 'Đang kiểm tra',
        titleEn: 'Checking',
        nextActionVi: 'Chờ kiểm tra xong; không nộp lặp.',
        nextActionEn: 'Wait for the checks to finish; do not resubmit.',
        guidanceVi: 'Mã vẫn sửa được; kết quả tự cập nhật.',
        guidanceEn: 'Your code stays editable; the result updates automatically.',
    },
    running: {
        titleVi: 'Máy chấm đang chạy',
        titleEn: 'The judge is running',
        nextActionVi: 'Mở lịch sử để theo dõi lượt chấm này.',
        nextActionEn: 'Open history to follow this attempt.',
        guidanceVi: 'Mã vẫn sửa được; kết quả tự cập nhật.',
        guidanceEn: 'Your code stays editable; the result updates automatically.',
    },
    cancelling: {
        titleVi: 'Đang hủy và thu hồi tài nguyên',
        titleEn: 'Cancelling and reclaiming resources',
        nextActionVi: 'Chờ xác nhận thu hồi trước khi chấm lại.',
        nextActionEn: 'Wait for cleanup confirmation before rejudging.',
        guidanceVi: 'Máy chủ đã nhận yêu cầu hủy; bài chưa bị đánh sai.',
        guidanceEn: 'The server accepted the cancel request; the submission is not marked wrong.',
    },
    canceled: {
        titleVi: 'Đã hủy lượt chấm',
        titleEn: 'Attempt canceled',
        nextActionVi: 'Chạy lại khi sẵn sàng.',
        nextActionEn: 'Run again when ready.',
        guidanceVi: 'Lượt này không được tính điểm.',
        guidanceEn: 'This attempt does not count toward your score.',
    },
});

const DISCONNECTED_COPY = Object.freeze({
    titleVi: 'Mất kết nối',
    titleEn: 'Disconnected',
    nextActionVi: 'Thử kết nối lại.',
    nextActionEn: 'Reconnect.',
    guidanceVi: 'Chưa lấy được kết quả mới; mã đang sửa vẫn giữ nguyên và lượt cũ vẫn được theo dõi.',
    guidanceEn: 'The newest result could not be fetched; your draft stays as-is and the previous attempt is still tracked.',
});

function row({ code, kind, titleVi, titleEn, severity, nextActionVi, nextActionEn, guidanceVi, guidanceEn, supportCode = null, line = null, stars = null }) {
    return {
        code,
        kind,
        severity,
        titleVi,
        titleEn,
        nextAction: { vi: nextActionVi, en: nextActionEn },
        guidance: { vi: guidanceVi, en: guidanceEn },
        supportCode,
        line,
        stars,
    };
}

/** A line number is echoed only when the payload proves it; a message is never parsed. */
export function provenLine(result) {
    if (!result || typeof result !== 'object') return null;
    const candidates = [
        result.line,
        result.compileLine,
        result.compileError?.line,
        Array.isArray(result.diagnostics) ? result.diagnostics[0]?.line : null,
    ];
    for (const candidate of candidates) {
        let line = null;
        if (Number.isSafeInteger(candidate)) line = candidate;
        else if (typeof candidate === 'string' && /^\d+$/.test(candidate.trim())) line = Number(candidate.trim());
        if (line !== null && line >= 1) return line;
    }
    return null;
}

/** The support code is the technical token the server emitted; null when it emitted none. */
export function provenSupportCode(result) {
    if (!result || typeof result !== 'object') return null;
    const candidates = [result.supportCode, result.reasonCode, result.errorCode, result.code];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const token = candidate.trim();
        if (/^[A-Z][A-Z0-9_]*$/.test(token)) return token;
    }
    return null;
}

function provenStars(result) {
    const raw = result?.stars ?? result?.systemDesignPreview?.stars;
    return Number.isSafeInteger(raw) ? Math.min(STAR_LIMIT, Math.max(0, raw)) : null;
}

function verdictRow(code, result) {
    const purpose = result?.purpose === 'run' ? 'run' : 'submit';
    // A run may carry a stars field on some payload; it never earns stars.
    const stars = purpose === 'run' ? null : provenStars(result);
    const line = provenLine(result);
    switch (code) {
        case 'AC':
            return row({
                code: 'AC',
                kind: 'verdict',
                severity: 'success',
                titleVi: stars === null ? 'Đạt (AC)' : `Đạt (AC) · ${stars} ★`,
                titleEn: stars === null ? 'Accepted (AC)' : `Accepted (AC) · ${stars} ★`,
                nextActionVi: purpose === 'run' ? 'Nộp bài để nhận sao.' : 'Mở bài tiếp theo.',
                nextActionEn: purpose === 'run' ? 'Submit to earn stars.' : 'Open the next problem.',
                guidanceVi:
                    purpose === 'run'
                        ? 'Lượt chạy không tính sao; chỉ cộng sao sau khi máy chủ xác nhận bài nộp.'
                        : 'Chỉ cộng sao sau khi máy chủ xác nhận; tiến độ cập nhật từ bài nộp này.',
                guidanceEn:
                    purpose === 'run'
                        ? 'A run earns no stars; stars are credited only after the server confirms a submit.'
                        : 'Stars are credited only after the server confirms; progress updates from this submission.',
                stars,
                line,
            });
        case 'WA':
            return row({
                code: 'WA',
                kind: 'verdict',
                severity: 'error',
                titleVi: 'Sai kết quả (WA)',
                titleEn: 'Wrong answer (WA)',
                nextActionVi: 'So sánh với ví dụ công khai rồi sửa thuật toán.',
                nextActionEn: 'Compare with the public samples, then fix the algorithm.',
                guidanceVi: 'Máy chấm không cho biết bộ test ẩn; đối chiếu ví dụ công khai để tìm chỗ lệch.',
                guidanceEn: 'The judge does not expose hidden tests; use the public samples to find the mismatch.',
                line,
            });
        case 'CE':
            return row({
                code: 'CE',
                kind: 'verdict',
                severity: 'error',
                titleVi: 'Lỗi biên dịch (CE)',
                titleEn: 'Compile error (CE)',
                nextActionVi: line === null ? 'Đọc thông báo biên dịch rồi chạy lại.' : `Sửa lỗi ở dòng ${line} rồi chạy lại.`,
                nextActionEn: line === null ? 'Read the compiler message, then run again.' : `Fix line ${line}, then run again.`,
                guidanceVi:
                    line === null
                        ? 'Máy chấm chưa chỉ ra dòng lỗi; đọc thông báo biên dịch trước khi chạy lại.'
                        : `Dòng ${line} báo lỗi biên dịch; chỉ sửa dòng đó trước khi chạy lại.`,
                guidanceEn:
                    line === null
                        ? 'The judge did not report a line number; read the compiler message before running again.'
                        : `Line ${line} reports the compile error; fix that line before running again.`,
                line,
            });
        case 'RE':
            return row({
                code: 'RE',
                kind: 'verdict',
                severity: 'error',
                titleVi: 'Lỗi khi chạy (RE)',
                titleEn: 'Runtime error (RE)',
                nextActionVi: 'Kiểm tra chỉ số mảng, chia cho 0 và kiểu dữ liệu.',
                nextActionEn: 'Check array bounds, division by zero and value types.',
                guidanceVi: 'Chương trình dừng bất thường; thử lại với ví dụ nhỏ nhất.',
                guidanceEn: 'The program stopped unexpectedly; retry with the smallest sample.',
                line,
            });
        case 'TLE':
            return row({
                code: 'TLE',
                kind: 'verdict',
                severity: 'warning',
                titleVi: 'Quá thời gian (TLE)',
                titleEn: 'Time limit exceeded (TLE)',
                nextActionVi: 'Giảm độ phức tạp hoặc bỏ vòng lặp lồng không cần thiết.',
                nextActionEn: 'Reduce complexity or drop unnecessary nested loops.',
                guidanceVi: 'Chạy đúng nhưng quá chậm; ước lượng số phép tính theo giới hạn đề.',
                guidanceEn: 'Correct but too slow; estimate the operation count against the stated limit.',
                line,
            });
        case 'MLE':
            return row({
                code: 'MLE',
                kind: 'verdict',
                severity: 'warning',
                titleVi: 'Quá giới hạn bộ nhớ (MLE)',
                titleEn: 'Memory limit exceeded (MLE)',
                nextActionVi: 'Giảm cấu trúc dữ liệu tạm hoặc dùng mảng thay vì đối tượng lớn.',
                nextActionEn: 'Shrink temporary structures or use arrays instead of large objects.',
                guidanceVi: 'Bộ nhớ đỉnh vượt giới hạn; kiểm tra mảng/đối tượng cấp phát trong vòng lặp.',
                guidanceEn: 'Peak memory exceeded the limit; inspect allocations inside loops.',
                line,
            });
        case 'OLE':
            return row({
                code: 'OLE',
                kind: 'verdict',
                severity: 'warning',
                titleVi: 'Quá giới hạn đầu ra (OLE)',
                titleEn: 'Output limit exceeded (OLE)',
                nextActionVi: 'Giảm lượng in ra, kể cả khi gỡ lỗi.',
                nextActionEn: 'Print less output, including debug statements.',
                guidanceVi: 'Chương trình in quá nhiều; bỏ các lệnh in thừa.',
                guidanceEn: 'The program printed too much; remove extra output.',
                line,
            });
        case 'SE': {
            const supportCode = provenSupportCode(result);
            return row({
                code: 'SE',
                kind: 'system',
                severity: 'error',
                titleVi: 'Lỗi hệ thống chấm (SE)',
                titleEn: 'Judge system error (SE)',
                nextActionVi: supportCode === null ? 'Kiểm tra lại trạng thái; không nộp lặp.' : 'Kiểm tra lại trạng thái và gửi mã hỗ trợ khi cần.',
                nextActionEn: supportCode === null ? 'Check the status; do not resubmit.' : 'Check the status and share the support code if it persists.',
                guidanceVi:
                    supportCode === null
                        ? 'Chưa thể chấm; bài chưa bị đánh sai. Kiểm tra lại trạng thái trước khi nộp lại.'
                        : `Chưa thể chấm; bài chưa bị đánh sai. Mã hỗ trợ: ${supportCode}.`,
                guidanceEn:
                    supportCode === null
                        ? 'The judge could not grade this; the submission is not marked wrong. Check the status before resubmitting.'
                        : `The judge could not grade this; the submission is not marked wrong. Support code: ${supportCode}.`,
                supportCode,
                line,
            });
        }
        default:
            return unknownRow();
    }
}

function unknownRow() {
    return row({
        code: 'unknown',
        kind: 'unknown',
        severity: 'info',
        titleVi: 'Chưa có kết quả chấm',
        titleEn: 'No judge result yet',
        nextActionVi: 'Chạy lại hoặc nộp bài để lấy kết quả.',
        nextActionEn: 'Run or submit to get a result.',
        guidanceVi: 'Dữ liệu hiện tại không có mã kết quả hợp lệ; không suy diễn điểm.',
        guidanceEn: 'The current payload has no valid verdict code; no score is inferred.',
    });
}

function activeRow(code, result) {
    const copy = LIFECYCLE_COPY[code];
    return row({
        code,
        kind: 'pending',
        severity: code === 'canceled' ? 'info' : code === 'cancelling' ? 'warning' : 'pending',
        titleVi: copy.titleVi,
        titleEn: copy.titleEn,
        nextActionVi: copy.nextActionVi,
        nextActionEn: copy.nextActionEn,
        guidanceVi: copy.guidanceVi,
        guidanceEn: copy.guidanceEn,
        line: provenLine(result),
        stars: null,
    });
}

function disconnectedRow(result) {
    const recordId = typeof result?.recordId === 'string' && result.recordId.trim() ? result.recordId.trim() : null;
    return {
        ...row({
            code: 'disconnected',
            kind: 'connection',
            severity: 'warning',
            titleVi: DISCONNECTED_COPY.titleVi,
            titleEn: DISCONNECTED_COPY.titleEn,
            nextActionVi: DISCONNECTED_COPY.nextActionVi,
            nextActionEn: DISCONNECTED_COPY.nextActionEn,
            guidanceVi:
                recordId === null
                    ? DISCONNECTED_COPY.guidanceVi
                    : `${DISCONNECTED_COPY.guidanceVi} Lượt đang theo dõi: ${recordId}.`,
            guidanceEn:
                recordId === null
                    ? DISCONNECTED_COPY.guidanceEn
                    : `${DISCONNECTED_COPY.guidanceEn} Tracking attempt: ${recordId}.`,
        }),
        recordId,
    };
}

/**
 * Map the real record shape (`{ lifecycle, verdict, purpose, stars, reasonCode,
 * cleanupPending, recordId }`) or a synthetic connection state to one display row.
 * `options.disconnected` forces the offline row without needing a record.
 */
export function verdictState(result = {}, options = {}) {
    if (options?.disconnected === true) return disconnectedRow(result);
    if (!result || typeof result !== 'object') return disconnectedRow(result);
    if (result.offline === true || result.connection === 'disconnected') return disconnectedRow(result);
    const lifecycle = typeof result.lifecycle === 'string' ? result.lifecycle : null;
    if (result.cleanupPending === true) return activeRow('cancelling', result);
    if (lifecycle === 'cancelled') return activeRow('canceled', result);
    if (lifecycle === 'canceling' || lifecycle === 'cancelling' || result.cancelRequested === true) {
        return activeRow('cancelling', result);
    }
    if (lifecycle && Object.hasOwn(LIFECYCLE_COPY, lifecycle)) return activeRow(lifecycle, result);
    const verdict = typeof result.verdict === 'string' ? result.verdict.toUpperCase() : null;
    if (verdict && VERDICT_CODES.includes(verdict)) {
        // A verdict without a terminal lifecycle is still in flight; the lifecycle
        // owns the display so a stale verdict never pretends to be final.
        if (lifecycle !== null && lifecycle !== 'finished') return activeRow('running', result);
        return verdictRow(verdict, result);
    }
    return unknownRow();
}

/** Flat, locale-specific text for a row (the bilingual row stays the source of truth). */
export function rowText(state, locale = 'vi') {
    if (!state) return null;
    const english = locale === 'en';
    return {
        code: state.code,
        severity: state.severity,
        title: english ? state.titleEn : state.titleVi,
        nextAction: english ? state.nextAction.en : state.nextAction.vi,
        guidance: english ? state.guidance.en : state.guidance.vi,
    };
}

function clampStars(value) {
    return Number.isSafeInteger(value) ? Math.min(STAR_LIMIT, Math.max(0, value)) : null;
}

/**
 * Normalize the two real progression shapes into one map of level id -> stars:
 *  - `bestStarsByLevel` object keyed by level id, plus `${levelId}:hints` arrays
 *  - an array of `{ levelId | level | id, stars }` records
 */
function normalizeBest(input) {
    const stars = new Map();
    const hints = new Map();
    if (Array.isArray(input)) {
        for (const record of input) {
            const id = record?.levelId ?? record?.level ?? record?.id;
            const value = clampStars(record?.stars);
            if (id === undefined || id === null || value === null) continue;
            const key = String(id);
            stars.set(key, Math.max(stars.get(key) ?? 0, value));
            if (typeof record?.hintTier === 'string') {
                const entry = hints.get(key) ?? [];
                hints.set(key, [...new Set([...entry, record.hintTier])].sort());
            }
        }
        return { stars, hints };
    }
    if (!input || typeof input !== 'object') return { stars, hints };
    for (const [key, raw] of Object.entries(input)) {
        if (key.endsWith(HINT_KEYS_SUFFIX)) {
            const levelId = key.slice(0, -HINT_KEYS_SUFFIX.length);
            const tiers = Array.isArray(raw) ? raw.filter((tier) => typeof tier === 'string') : [];
            hints.set(levelId, [...new Set(tiers)].sort());
            continue;
        }
        const value = clampStars(raw);
        if (value === null) continue;
        stars.set(key, Math.max(stars.get(key) ?? 0, value));
    }
    return { stars, hints };
}

/**
 * Keep the highest star count ever earned per level. A later run with fewer stars
 * is recorded as `ignored`, never applied. Hints are unioned because an opened
 * solution tier caps the level at one star, and dropping that marker would
 * silently raise the awarded stars.
 */
export function retainBestStars(previous, incoming) {
    const prev = normalizeBest(previous);
    const next = normalizeBest(incoming);
    const levels = {};
    const hints = {};
    const changed = [];
    const ignored = [];
    for (const key of new Set([...prev.stars.keys(), ...next.stars.keys()])) {
        const before = prev.stars.get(key) ?? 0;
        const after = next.stars.get(key);
        levels[key] = Math.max(before, after ?? 0);
        if (after !== undefined && after > before) changed.push(key);
        if (after !== undefined && after < before) ignored.push(key);
    }
    for (const key of new Set([...prev.hints.keys(), ...next.hints.keys()])) {
        hints[key] = [...new Set([...(prev.hints.get(key) ?? []), ...(next.hints.get(key) ?? [])])].sort();
    }
    return { levels, hints, changed: changed.sort(), ignored: ignored.sort() };
}

/** Totals over a retained best-star map, with the server's solution-hint cap applied. */
export function starsSummary(retained) {
    const levels = retained?.levels && typeof retained.levels === 'object' ? retained.levels : retained && typeof retained === 'object' ? retained : {};
    const hints = retained?.hints && typeof retained.hints === 'object' ? retained.hints : {};
    let total = 0;
    let effectiveTotal = 0;
    let cleared = 0;
    let threeStar = false;
    let hinted = 0;
    let levelCount = 0;
    for (const [levelId, raw] of Object.entries(levels)) {
        const stars = clampStars(raw) ?? 0;
        levelCount += 1;
        total += stars;
        const capped = (hints[levelId] ?? []).includes(SOLUTION_HINT_TIER) ? Math.min(stars, SOLUTION_TIER_STAR_CAP) : stars;
        if (capped !== stars) hinted += 1;
        effectiveTotal += capped;
        if (stars > 0) cleared += 1;
        if (stars === STAR_LIMIT) threeStar = true;
    }
    return { levels: levelCount, total, effectiveTotal, hinted, cleared, threeStar, maxPossible: levelCount * STAR_LIMIT };
}

function retainedStarsOf(progress) {
    const retained = retainBestStars({}, progress?.bestStarsByLevel ?? progress?.stars ?? {});
    return retained;
}

function effectiveStarsOf(retained, levelId) {
    const stars = clampStars(retained.levels[levelId] ?? 0) ?? 0;
    const tiers = retained.hints[levelId] ?? [];
    return tiers.includes(SOLUTION_HINT_TIER) ? Math.min(stars, SOLUTION_TIER_STAR_CAP) : stars;
}

function worldTitleEn(world) {
    const pair = world?.id ? GAME_STRINGS[`world.${world.id}`] : null;
    return Array.isArray(pair) && typeof pair[1] === 'string' && pair[1].trim() ? pair[1] : world?.title ?? '';
}

/**
 * Human text for the next world's unlock condition, mirroring the authoritative
 * server rule in `apps/api/src/domain/progression.cjs`: 70% of the stars available
 * in the same-pillar worlds before it. Returns null when nothing is locked: the
 * first world, an already-opened world, or a threshold already met.
 */
export function unlockCriteria(level, progress = {}) {
    const campaign = level?.campaign ?? progress?.campaign ?? null;
    if (!campaign || !Array.isArray(campaign.worlds) || campaign.worlds.length === 0) return null;
    const worldId = level?.worldId ?? null;
    const index = campaign.worlds.findIndex((world) => world?.id === worldId);
    if (index <= 0) return null;
    const target = campaign.worlds[index];
    const previouslyUnlocked = Array.isArray(progress.previouslyUnlocked) ? progress.previouslyUnlocked : [];
    if (previouslyUnlocked.includes(worldId)) return null;
    const retained = retainedStarsOf(progress);
    const gateWorlds = campaign.worlds.slice(0, index).filter((world) => !target?.pillar || !world?.pillar || world.pillar === target.pillar);
    let earned = 0;
    let possible = 0;
    for (const world of gateWorlds) {
        const levelsOfWorld = (campaign.levels ?? []).filter((candidate) => candidate?.worldId === world.id);
        if (levelsOfWorld.length > 0) {
            for (const candidate of levelsOfWorld) {
                possible += STAR_LIMIT;
                earned += effectiveStarsOf(retained, candidate.levelId);
            }
        } else {
            possible += Number(world.maxStars) || 0;
        }
    }
    if (possible <= 0) return null;
    const requiredStars = Math.ceil(possible * WORLD_UNLOCK_RATIO);
    if (earned >= requiredStars) return null;
    const missingStars = requiredStars - earned;
    const previousTitlesVi = gateWorlds.map((world) => world.title).join(' + ');
    const previousTitlesEn = gateWorlds.map((world) => worldTitleEn(world)).join(' + ');
    return {
        locked: true,
        worldId,
        worldTitle: target.title,
        worldTitleEn: worldTitleEn(target),
        earnedStars: earned,
        possibleStars: possible,
        requiredStars,
        missingStars,
        textVi: `Cần ${requiredStars}/${possible} ★ ở ${previousTitlesVi} (hiện có ${earned} ★, thiếu ${missingStars} ★) để mở ${target.title}.`,
        textEn: `Earn ${requiredStars}/${possible} stars in ${previousTitlesEn} (${earned} now, ${missingStars} short) to unlock ${worldTitleEn(target)}.`,
    };
}

/** Lines of the checked source, used to translate a proven line/column into offsets. */
function sourceLinesOf(options) {
    if (Array.isArray(options?.sourceLines)) return options.sourceLines.map((line) => String(line));
    if (typeof options?.source === 'string') return options.source.split('\n');
    return null;
}

function provenSpanOf(check, lines) {
    const raw = check?.span && typeof check.span === 'object' ? check.span : check?.location && typeof check.location === 'object' ? check.location : null;
    const startLine = Number.isSafeInteger(check?.startLine) ? check.startLine : Number.isSafeInteger(raw?.startLine) ? raw.startLine : null;
    const startColumn = Number.isSafeInteger(check?.startColumn) ? check.startColumn : Number.isSafeInteger(raw?.startColumn) ? raw.startColumn : null;
    const endLine = Number.isSafeInteger(check?.endLine) ? check.endLine : Number.isSafeInteger(raw?.endLine) ? raw.endLine : null;
    const endColumn = Number.isSafeInteger(check?.endColumn) ? check.endColumn : Number.isSafeInteger(raw?.endColumn) ? raw.endColumn : null;
    if (startLine === null && !Number.isSafeInteger(raw?.startOffset)) return null;
    const span = {
        startLine,
        startColumn,
        endLine,
        endColumn,
        startOffset: Number.isSafeInteger(raw?.startOffset) ? raw.startOffset : null,
        endOffset: Number.isSafeInteger(raw?.endOffset) ? raw.endOffset : null,
        lineText: null,
    };
    if (
        lines &&
        startLine !== null &&
        startColumn !== null &&
        startLine >= 1 &&
        startLine <= lines.length &&
        startColumn >= 1 &&
        startColumn <= lines[startLine - 1].length + 1
    ) {
        const lineStarts = [];
        let offset = 0;
        for (const line of lines) {
            lineStarts.push(offset);
            offset += line.length + 1;
        }
        span.startOffset = lineStarts[startLine - 1] + startColumn - 1;
        span.lineText = lines[startLine - 1];
        if (endLine !== null && endColumn !== null && endLine >= startLine && endLine <= lines.length && endColumn >= 1) {
            span.endOffset = lineStarts[endLine - 1] + endColumn - 1;
        } else if (endLine === null) {
            span.endOffset = null;
        }
    }
    return span;
}

/**
 * Ordered Pattern Studio violations from the real sanitized preview
 * (`designPatternPreview.structuralChecks[]` = `{ ruleId, kind, passed, message }`).
 * The public contract carries no source location, so a span is echoed only when
 * the payload proves one (or a caller-supplied source resolves a proven line +
 * column); a free-text message is never parsed into a line number.
 */
export function patternViolations(result, options = {}) {
    const checks = Array.isArray(result?.designPatternPreview?.structuralChecks) ? result.designPatternPreview.structuralChecks : [];
    const lines = sourceLinesOf(options);
    const violations = [];
    checks.forEach((check, index) => {
        if (!check || check.passed !== false) return;
        violations.push({
            ruleId: typeof check.ruleId === 'string' ? check.ruleId : null,
            kind: typeof check.kind === 'string' ? check.kind : null,
            reasonCode: typeof check.reasonCode === 'string' ? check.reasonCode : null,
            message: typeof check.message === 'string' ? check.message : '',
            span: provenSpanOf(check, lines),
            index,
        });
    });
    violations.sort((left, right) => {
        const leftLine = left.span?.startLine ?? Number.POSITIVE_INFINITY;
        const rightLine = right.span?.startLine ?? Number.POSITIVE_INFINITY;
        if (leftLine !== rightLine) return leftLine - rightLine;
        const leftColumn = left.span?.startColumn ?? Number.POSITIVE_INFINITY;
        const rightColumn = right.span?.startColumn ?? Number.POSITIVE_INFINITY;
        if (leftColumn !== rightColumn) return leftColumn - rightColumn;
        return left.index - right.index;
    });
    return violations;
}

const LOWER_IS_BETTER = Object.freeze({
    p95LatencyMs: true,
    p99LatencyMs: true,
    costUsd: true,
    stars: false,
    availabilityPct: false,
    throughputRps: false,
});

function metricDelta(metric, current, previous) {
    const curr = Number(current);
    const prev = Number(previous);
    if (!Number.isFinite(curr) || !Number.isFinite(prev)) return null;
    const diff = curr - prev;
    const tolerance = metric === 'availabilityPct' ? 0.005 : metric === 'costUsd' ? 0.5 : 0.05;
    const direction = Math.abs(diff) < tolerance ? 'same' : (diff > 0) !== LOWER_IS_BETTER[metric] ? 'better' : 'worse';
    return { metric, current: curr, previous: prev, diff, direction };
}

function bottleneckOf(preview) {
    const load = Array.isArray(preview?.nodeLoad) ? preview.nodeLoad : [];
    const node =
        load.find((entry) => entry && entry.overloaded === true) ??
        load.find((entry) => entry && entry.nodeId === preview?.bottleneckNodeId) ??
        load.find((entry) => entry && String(entry.nodeId) === String(preview?.bottleneckNodeId));
    if (!node) {
        const nodeId = typeof preview?.bottleneckNodeId === 'string' ? preview.bottleneckNodeId : null;
        if (nodeId === null) return null;
        return { nodeId, type: null, peakRps: null, capacityRps: null, peakUtilization: null, droppedRpsTotal: null, overloaded: null };
    }
    return {
        nodeId: node.nodeId,
        type: node.type ?? null,
        peakRps: Number.isFinite(node.peakRps) ? node.peakRps : null,
        capacityRps: Number.isFinite(node.capacityRps) ? node.capacityRps : null,
        peakUtilization: Number.isFinite(node.peakUtilization) ? node.peakUtilization : null,
        droppedRpsTotal: Number.isFinite(node.droppedRpsTotal) ? node.droppedRpsTotal : null,
        overloaded: typeof node.overloaded === 'boolean' ? node.overloaded : null,
    };
}

function previousMetricsOf(previous) {
    if (!previous || typeof previous !== 'object') return null;
    const preview = previous.systemDesignPreview && typeof previous.systemDesignPreview === 'object' ? previous.systemDesignPreview : previous;
    const summary = preview.summary && typeof preview.summary === 'object' ? preview.summary : {};
    return {
        stars: Number.isSafeInteger(preview.stars) ? preview.stars : Number.isSafeInteger(previous.stars) ? previous.stars : null,
        p95LatencyMs: Number.isFinite(summary.p95LatencyMs) ? summary.p95LatencyMs : null,
        p99LatencyMs: Number.isFinite(summary.p99LatencyMs) ? summary.p99LatencyMs : null,
        costUsd: Number.isFinite(preview.monthlyCostUsd) ? preview.monthlyCostUsd : null,
        availabilityPct: Number.isFinite(summary.availability) ? summary.availability * 100 : null,
        throughputRps: Number.isFinite(summary.throughputRps) ? summary.throughputRps : null,
    };
}

function signed(value, decimals = 0) {
    const abs = decimals > 0 ? Math.abs(value).toFixed(decimals) : String(Math.round(Math.abs(value)));
    return `${value < 0 ? '−' : '+'}${abs}`;
}

function tone(word) {
    return word === 'better' ? ' (better)' : word === 'worse' ? ' (worse)' : '';
}

/**
 * Bottleneck + delta explanation for a System Design result, derived from the
 * sanitized preview (`stars`, `monthlyCostUsd`, `bottleneckNodeId`, `summary`,
 * `nodeLoad`). The delta compares against the previous finished run the surface
 * holds; with no previous run it stays null rather than inventing a baseline.
 */
export function systemDesignExplanation(result, previous = null) {
    const preview = result?.systemDesignPreview && typeof result.systemDesignPreview === 'object' ? result.systemDesignPreview : result ?? {};
    const summary = preview.summary && typeof preview.summary === 'object' ? preview.summary : {};
    const verdict = typeof result?.verdict === 'string' ? result.verdict : null;
    const passed = verdict === 'AC' || preview.sloMet === true;
    const stars = Number.isSafeInteger(preview.stars) ? preview.stars : Number.isSafeInteger(result?.stars) ? result.stars : null;
    const current = {
        stars,
        p95LatencyMs: Number.isFinite(summary.p95LatencyMs) ? summary.p95LatencyMs : null,
        p99LatencyMs: Number.isFinite(summary.p99LatencyMs) ? summary.p99LatencyMs : null,
        costUsd: Number.isFinite(preview.monthlyCostUsd) ? preview.monthlyCostUsd : null,
        availabilityPct: Number.isFinite(summary.availability) ? summary.availability * 100 : null,
        throughputRps: Number.isFinite(summary.throughputRps) ? summary.throughputRps : null,
    };
    const previousMetrics = previousMetricsOf(previous);
    const delta = {};
    for (const metric of Object.keys(LOWER_IS_BETTER)) {
        const curr = current[metric];
        const prev = previousMetrics ? previousMetrics[metric] : null;
        delta[metric] = curr === null || prev === null ? null : metricDelta(metric, curr, prev);
    }
    const bottleneck = bottleneckOf(preview);
    const bottleneckVi =
        bottleneck === null
            ? 'Không có nút nghẽn trong các đợt công khai.'
            : bottleneck.peakRps === null
              ? `Nút nghẽn: ${bottleneck.nodeId}.`
              : `Nút nghẽn: ${bottleneck.nodeId} (nhận ${bottleneck.peakRps}/${bottleneck.capacityRps} req/s · rơi ${bottleneck.droppedRpsTotal} req/s).`;
    const bottleneckEn =
        bottleneck === null
            ? 'No bottleneck node in the public waves.'
            : bottleneck.peakRps === null
              ? `Bottleneck: ${bottleneck.nodeId}.`
              : `Bottleneck: ${bottleneck.nodeId} (received ${bottleneck.peakRps}/${bottleneck.capacityRps} req/s · dropped ${bottleneck.droppedRpsTotal} req/s).`;
    const segmentsVi = [];
    const segmentsEn = [];
    if (delta.p95LatencyMs) {
        segmentsVi.push(`${signed(delta.p95LatencyMs.diff)} ms p95${delta.p95LatencyMs.direction === 'better' ? ' (tốt hơn)' : delta.p95LatencyMs.direction === 'worse' ? ' (xấu hơn)' : ''}`);
        segmentsEn.push(`${signed(delta.p95LatencyMs.diff)} ms p95${tone(delta.p95LatencyMs.direction)}`);
    }
    if (delta.costUsd) {
        segmentsVi.push(`${signed(delta.costUsd.diff)} $/tháng${delta.costUsd.direction === 'better' ? ' (tốt hơn)' : delta.costUsd.direction === 'worse' ? ' (xấu hơn)' : ''}`);
        segmentsEn.push(`${signed(delta.costUsd.diff)} $/mo${tone(delta.costUsd.direction)}`);
    }
    if (delta.stars) {
        segmentsVi.push(`${signed(delta.stars.diff)} ★${delta.stars.direction === 'better' ? ' (tốt hơn)' : delta.stars.direction === 'worse' ? ' (xấu hơn)' : ''}`);
        segmentsEn.push(`${signed(delta.stars.diff)} ★${tone(delta.stars.direction)}`);
    }
    if (delta.availabilityPct) segmentsVi.push(`${signed(delta.availabilityPct.diff, 2)} điểm % khả dụng`);
    if (delta.availabilityPct) segmentsEn.push(`${signed(delta.availabilityPct.diff, 2)} points of availability`);
    if (delta.throughputRps) segmentsVi.push(`${signed(delta.throughputRps.diff)} RPS`);
    if (delta.throughputRps) segmentsEn.push(`${signed(delta.throughputRps.diff)} RPS`);
    const compared = segmentsVi.length > 0;
    const deltaVi = compared ? `So với lần chạy trước: ${segmentsVi.join(' · ')}.` : 'Chưa có lần chạy trước để so sánh.';
    const deltaEn = compared ? `Versus the previous run: ${segmentsEn.join(' · ')}.` : 'No previous run to compare against.';
    const directions = Object.values(delta)
        .filter(Boolean)
        .map((entry) => entry.direction);
    const netBetter = directions.length === 0 ? null : directions.includes('worse') ? false : directions.includes('better') ? true : null;
    return {
        verdict,
        passed,
        reasonCode: typeof result?.reasonCode === 'string' ? result.reasonCode : null,
        stars,
        bottleneck,
        current,
        previous: previousMetrics,
        delta,
        netBetter,
        summary: {
            vi: `${bottleneckVi} ${deltaVi}`,
            en: `${bottleneckEn} ${deltaEn}`,
        },
    };
}
// --- Phase 31 operation feedback transition table (pure, deterministic) ---

export const OPERATION_FEEDBACK_CORE_STATES = Object.freeze([
    'loading',
    'empty',
    'session-error',
    'offline',
    'stale',
    'rate-limited',
    'unknown-outcome',
]);

export const OPERATION_FEEDBACK_EXTRA_STATES = Object.freeze(['forbidden', 'conflict', 'service-error']);
export const OPERATION_FEEDBACK_OPERATIONS = Object.freeze(['catalog-read', 'problem-read', 'run', 'submit', 'bookmark-write']);

const FB_SPEC = Object.freeze({
    idle: {
        titleVi: 'Sẵn sàng', titleEn: 'Idle',
        messageVi: 'Chưa có thao tác nào đang chạy.', messageEn: 'No operation is running.',
        safeAction: 'none', actionLabelVi: 'Không có', actionLabelEn: 'None', hasPrimaryButton: false,
        supportCode: null, retryEnabled: false, error: false,
    },
    ready: {
        titleVi: 'Đã nhận phản hồi máy chủ', titleEn: 'Server response received',
        messageVi: 'Hiển thị dữ liệu hoặc kết quả do máy chủ xác nhận.', messageEn: 'Showing data or results confirmed by the server.',
        safeAction: 'none', actionLabelVi: 'Không có', actionLabelEn: 'None', hasPrimaryButton: false,
        supportCode: null, retryEnabled: false, error: false,
    },
    loading: {
        titleVi: 'Đang tải', titleEn: 'Loading',
        messageVi: 'Đang chờ máy chủ phản hồi; mã nháp vẫn giữ nguyên.', messageEn: 'Waiting for the server; your draft stays unchanged.',
        safeAction: 'wait', actionLabelVi: 'Đang chờ', actionLabelEn: 'Waiting', hasPrimaryButton: false,
        supportCode: null, retryEnabled: false, error: false,
    },
    empty: {
        titleVi: 'Trống hợp lệ', titleEn: 'Valid empty state',
        messageVi: 'Không có bản ghi nào khớp — không phải lỗi mất quyền hay lỗi mạng.', messageEn: 'No matching records — not a permission or network error.',
        safeAction: 'adjust-filter', actionLabelVi: 'Đặt lại bộ lọc', actionLabelEn: 'Reset filters', hasPrimaryButton: true,
        supportCode: null, retryEnabled: false, error: false,
    },
    'session-error': {
        titleVi: 'Lỗi phiên (401)', titleEn: 'Session error (401)',
        messageVi: 'Phiên đăng nhập hết hạn hoặc bị thu hồi; chưa lưu bất kỳ thay đổi mới nào.', messageEn: 'Session expired or revoked; no new change was saved.',
        safeAction: 'reauthenticate', actionLabelVi: 'Đăng nhập lại', actionLabelEn: 'Sign in again', hasPrimaryButton: true,
        supportCode: 'SESSION_REQUIRED', retryEnabled: false, error: true,
    },
    offline: {
        titleVi: 'Ngoại tuyến hoặc mất kết nối', titleEn: 'Offline or disconnected',
        messageVi: 'Không kết nối được máy chủ; mã nháp và lượt đang theo dõi được giữ nguyên.', messageEn: 'Cannot reach the server; your draft and tracked attempt stay intact.',
        safeAction: 'retry', actionLabelVi: 'Thử lại khi có mạng', actionLabelEn: 'Retry when online', hasPrimaryButton: true,
        supportCode: 'NETWORK_OFFLINE', retryEnabled: true, error: true,
    },
    stale: {
        titleVi: 'Dữ liệu cũ (chưa làm mới được)', titleEn: 'Stale data (refresh failed)',
        messageVi: 'Đang xem bản đã lưu trước đó và có nhãn cũ; chưa phải số liệu mới nhất.', messageEn: 'Viewing previously saved data with a stale label; not the latest data.',
        safeAction: 'refresh-stale', actionLabelVi: 'Làm mới dữ liệu', actionLabelEn: 'Refresh data', hasPrimaryButton: true,
        supportCode: 'STALE_DATA', retryEnabled: true, error: true,
    },
    'rate-limited': {
        titleVi: 'Bị giới hạn tần suất (429)', titleEn: 'Rate limited (429)',
        messageVi: 'Gửi quá nhanh; hệ thống không tự thử lại liên tục và tôn trọng thời gian chờ.', messageEn: 'Too many requests; no automatic retry loop and cooldown is respected.',
        safeAction: 'retry-after-cooldown', actionLabelVi: 'Thử lại sau khi hết hạn chờ', actionLabelEn: 'Retry after cooldown', hasPrimaryButton: true,
        supportCode: 'RATE_LIMITED', retryEnabled: true, error: true,
    },
    'unknown-outcome': {
        titleVi: 'Chưa rõ kết quả lệnh ghi', titleEn: 'Unknown write outcome',
        messageVi: 'Mất phản hồi sau khi gửi; lệnh có thể đã tới máy chủ. Khóa nút thử lại mù cho tới khi kiểm tra lịch sử.', messageEn: 'Response lost after sending; the write may have reached the server. Blind retry stays locked until history is checked.',
        safeAction: 'check-history', actionLabelVi: 'Kiểm tra lịch sử trước', actionLabelEn: 'Check history first', hasPrimaryButton: true,
        supportCode: 'OUTCOME_UNKNOWN', retryEnabled: false, error: true,
    },
    forbidden: {
        titleVi: 'Mất quyền truy cập (403)', titleEn: 'Permission denied (403)',
        messageVi: 'Không đủ quyền; không hiển thị lại dữ liệu trước đó đã bị mất quyền.', messageEn: 'Insufficient permission; previously visible data is not shown again.',
        safeAction: 'back-to-catalog', actionLabelVi: 'Quay về bài công khai', actionLabelEn: 'Back to public problems', hasPrimaryButton: true,
        supportCode: 'FORBIDDEN', retryEnabled: false, error: true,
    },
    conflict: {
        titleVi: 'Xung đột phiên bản hoặc idempotency (409)', titleEn: 'Version or idempotency conflict (409)',
        messageVi: 'Dữ liệu hoặc khóa gửi trên máy chủ đã thay đổi; chưa ghi đè bằng bản cũ.', messageEn: 'Server data or idempotency key state changed; older payload is not written over it.',
        safeAction: 'reload-and-review', actionLabelVi: 'Tải bản mới nhất để đối chiếu', actionLabelEn: 'Reload latest to compare', hasPrimaryButton: true,
        supportCode: 'CONFLICT', retryEnabled: false, error: true,
    },
    'service-error': {
        titleVi: 'Dịch vụ tạm thời chưa sẵn sàng (503/5xx)', titleEn: 'Service temporarily unavailable (503/5xx)',
        messageVi: 'Máy chủ báo lỗi hạ tầng; không ghi nhận thành công giả và giữ nguyên mã nháp.', messageEn: 'Infrastructure error reported; no fake success and your draft is preserved.',
        safeAction: 'retry', actionLabelVi: 'Thử lại sau', actionLabelEn: 'Try again later', hasPrimaryButton: true,
        supportCode: 'SERVICE_UNAVAILABLE', retryEnabled: true, error: true,
    },
});

const FB_RECONCILED_MISSING_ROW = Object.freeze({
    titleVi: 'Đã đối soát: máy chủ chưa nhận lệnh',
    titleEn: 'Reconciled: server has no prior command',
    state: 'reconciled-missing',
    safeAction: 'retry',
    actionLabelVi: 'Thử lại bằng tay',
    actionLabelEn: 'Manual retry',
    supportCode: 'RECONCILED_NOT_FOUND',
    messageVi: 'Đã kiểm lịch sử không thấy lệnh ghi; có thể thử lại bằng tay với cùng khóa idempotency.',
    messageEn: 'History check found no write; manual retry with the same idempotency key is now safe.',
    showRetryButton: true,
    retryDisabled: false,
    autoRetry: false,
    isSuccess: false,
    fakeSuccess: false,
    error: true,
    isCoreState: false,
    hasSafeActionButton: true,
    preservesDraft: true,
    controls: Object.freeze([
        Object.freeze({ action: 'retry', labelVi: 'Thử lại bằng tay', labelEn: 'Manual retry', disabled: false, primary: true }),
    ]),
});

function fbOperationIsWrite(operation) {
    return operation === 'run' || operation === 'submit' || operation === 'bookmark-write';
}

function fbDescribeState(operation, state) {
    const spec = FB_SPEC[state];
    if (!spec) throw new Error('Unknown feedback state: ' + state);
    const retryDisabled = Boolean(spec.error && !spec.retryEnabled);
    const controls = [];
    if (spec.hasPrimaryButton) {
        controls.push(Object.freeze({ action: spec.safeAction, labelVi: spec.actionLabelVi, labelEn: spec.actionLabelEn, disabled: false, primary: true }));
    }
    if (spec.error && spec.safeAction !== 'retry') {
        controls.push(Object.freeze({ action: 'retry', labelVi: 'Thử lại', labelEn: 'Retry', disabled: retryDisabled, primary: false }));
    }
    return Object.freeze({
        operation,
        state,
        isCoreState: OPERATION_FEEDBACK_CORE_STATES.includes(state),
        titleVi: spec.titleVi,
        titleEn: spec.titleEn,
        messageVi: spec.messageVi,
        messageEn: spec.messageEn,
        safeAction: spec.safeAction,
        actionLabelVi: spec.actionLabelVi,
        actionLabelEn: spec.actionLabelEn,
        supportCode: spec.supportCode,
        error: spec.error,
        isSuccess: state === 'ready',
        fakeSuccess: false,
        autoRetry: false,
        preservesDraft: true,
        hasSafeActionButton: spec.hasPrimaryButton,
        showRetryButton: Boolean(spec.error),
        retryDisabled,
        controls: Object.freeze(controls),
    });
}

export function buildOperationFeedbackTransitionTable() {
    const states = ['loading', 'empty', 'session-error', 'offline', 'stale', 'rate-limited', 'unknown-outcome', 'forbidden', 'conflict', 'service-error'];
    const rows = [];
    for (const operation of OPERATION_FEEDBACK_OPERATIONS) {
        for (const state of states) rows.push(fbDescribeState(operation, state));
    }
    const events = ['START_LOAD', 'LOAD_OK', 'LOAD_EMPTY', 'STALE_REFRESH_FAIL', 'SESSION_401', 'FORBIDDEN_403', 'OFFLINE', 'RATE_429', 'CONFLICT_409', 'SERVICE_503', 'TIMEOUT', 'RECONCILED_FOUND', 'RECONCILED_MISSING'];
    const fromStates = [...new Set(['idle', 'ready', 'reconciled-missing', ...states])];
    const edges = [];
    for (const operation of OPERATION_FEEDBACK_OPERATIONS) {
        for (const from of fromStates) {
            for (const event of events) {
                const next = nextOperationFeedback(operation, from, event);
                if (next) edges.push(Object.freeze({ operation, from, event, to: next.to }));
            }
        }
    }
    return Object.freeze({
        operations: OPERATION_FEEDBACK_OPERATIONS,
        coreStates: OPERATION_FEEDBACK_CORE_STATES,
        extraStates: OPERATION_FEEDBACK_EXTRA_STATES,
        rows: Object.freeze(rows),
        edges: Object.freeze(edges),
    });
}

export function nextOperationFeedback(operation, from, event) {
    if (!OPERATION_FEEDBACK_OPERATIONS.includes(operation)) return null;
    const knownFrom = from === 'reconciled-missing' || Object.prototype.hasOwnProperty.call(FB_SPEC, from);
    if (!knownFrom) return null;
    const nonLoadingFrom = from !== 'loading' && from !== 'unknown-outcome';
    let to = null;
    switch (event) {
        case 'START_LOAD':
            if (nonLoadingFrom) to = 'loading';
            break;
        case 'LOAD_OK':
            if (from === 'loading' || from === 'stale' || from === 'reconciled-missing') to = 'ready';
            break;
        case 'LOAD_EMPTY':
            if (from === 'loading') to = 'empty';
            break;
        case 'STALE_REFRESH_FAIL':
            if (from === 'loading' || from === 'stale') to = 'stale';
            break;
        case 'SESSION_401':
            if (from === 'loading' || from === 'ready' || from === 'stale') to = 'session-error';
            break;
        case 'FORBIDDEN_403':
            if (from === 'loading' || from === 'ready' || from === 'stale') to = 'forbidden';
            break;
        case 'OFFLINE':
            if (from === 'loading') to = 'offline';
            else if (from === 'stale') to = 'stale';
            break;
        case 'RATE_429':
            if (from === 'loading') to = 'rate-limited';
            break;
        case 'CONFLICT_409':
            if (fbOperationIsWrite(operation) && from === 'loading') to = 'conflict';
            break;
        case 'SERVICE_503':
            if (from === 'loading') to = 'service-error';
            break;
        case 'TIMEOUT':
            if (from === 'loading') to = fbOperationIsWrite(operation) ? 'unknown-outcome' : 'offline';
            break;
        case 'RECONCILED_FOUND':
            if (from === 'unknown-outcome') to = 'ready';
            break;
        case 'RECONCILED_MISSING':
            if (from === 'unknown-outcome') {
                return Object.freeze({ ...FB_RECONCILED_MISSING_ROW, operation, from, to: 'reconciled-missing' });
            }
            break;
        default:
            return null;
    }
    if (!to) return null;
    const base = fbDescribeState(operation, to);
    return Object.freeze({
        ...base,
        from,
        to,
        requiresServerVerdict: event === 'RECONCILED_FOUND' && fbOperationIsWrite(operation),
    });
}

export function classifyOperationFailure({ operation = 'catalog-read', code = null, httpStatus = null, isOffline = false, timeoutAfterWrite = false } = {}) {
    const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
    let state = 'service-error';
    if (c === 'SESSION_REQUIRED' || c === 'UNAUTHORIZED' || c === 'HTTP_401' || c === 'HTTP_419' || httpStatus === 401) state = 'session-error';
    else if (c === 'FORBIDDEN' || c === 'PERMISSION_DENIED' || c === 'HTTP_403' || httpStatus === 403) state = 'forbidden';
    else if (c === 'CONFLICT' || c === 'VERSION_CONFLICT' || c === 'IDEMPOTENCY_CONFLICT' || c === 'HTTP_409' || httpStatus === 409) state = 'conflict';
    else if (c === 'RATE_LIMITED' || c === 'TOO_MANY_REQUESTS' || c === 'HTTP_429' || httpStatus === 429) state = 'rate-limited';
    else if (c === 'TIMEOUT' || timeoutAfterWrite) state = fbOperationIsWrite(operation) ? 'unknown-outcome' : 'offline';
    else if (isOffline || c === 'NETWORK_OFFLINE' || c === 'TYPEERROR') state = 'offline';
    const supportCode =
        provenSupportCode({ supportCode: c }) || (Number.isInteger(httpStatus) ? `HTTP_${httpStatus}` : null) || FB_SPEC[state].supportCode || 'SERVICE_ERROR';
    return Object.freeze({
        ...fbDescribeState(operation, state),
        supportCode,
    });
}

export function planPostWriteTimeoutRecovery({ operation = 'submit' } = {}) {
    const isWrite = fbOperationIsWrite(operation);
    const base = fbDescribeState(operation, isWrite ? 'unknown-outcome' : 'offline');
    return Object.freeze({
        ...base,
        fakeSuccessAllowed: false,
        blindRetryAllowed: false,
        nextEvent: isWrite ? 'CHECK_HISTORY_FIRST' : 'RETRY_READ',
        requireSameIdempotencyKeyOnConfirmedRetry: isWrite,
        retryLockedUntilReconciled: isWrite,
    });
}
