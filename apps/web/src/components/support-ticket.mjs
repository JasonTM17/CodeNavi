/**
 * Learner support tickets (plan 07.6): pure payload/validation rules plus a
 * DOM-free submit controller used by the workspace "report a problem" modal.
 *
 * Privacy contract: the create-ticket request carries the identifiers of what
 * the learner was looking at plus their own words, and nothing else.
 * `supportTicketPayload` assembles the body from an explicit key whitelist,
 * so a source/stdin/stdout/record field handed in by a caller is dropped
 * instead of forwarded. `normalizeSupportTicket` keeps only the id and status
 * the confirmation line shows.
 *
 * Idempotency: one key per report attempt. A failed attempt keeps its key so a
 * retry is the same request to the server; a created ticket clears it so the
 * next report is a new ticket, and a second submit while one is in flight is
 * refused before it reaches the network.
 */
import { uid } from '../core/ui/dom.mjs';
import { t, errorMessage } from '../core/i18n/i18n.mjs';

export const SUPPORT_TICKETS_PATH = '/support/tickets';

/** Server truncates at 500 code points (`TicketSummaryPolicy.MAX_SUMMARY_CODE_POINTS`). */
export const SUPPORT_SUMMARY_MAX = 500;

/**
 * The server accepts any slug matching `[a-z0-9][a-z0-9_-]{0,63}`
 * (`TicketStatusPolicy.CATEGORY_PATTERN`) and stores it as a triage bucket;
 * these are the buckets this surface offers, in the order they are listed.
 */
export const SUPPORT_CATEGORIES = Object.freeze([
    Object.freeze({ slug: 'bug_report', vi: 'Lỗi đề', en: 'Problem bug' }),
    Object.freeze({ slug: 'wrong_judgement', vi: 'Chấm sai', en: 'Wrong judgement' }),
    Object.freeze({ slug: 'other', vi: 'Khác', en: 'Other' }),
]);

export const DEFAULT_SUPPORT_CATEGORY = 'bug_report';

const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Localized option label for an offered category slug. */
export function supportCategoryLabel(category) {
    const entry = SUPPORT_CATEGORIES.find((item) => item.slug === category);
    return entry ? t(entry.vi, entry.en) : String(category ?? '');
}

/** Anything the server would reject falls back to the default bucket. */
export function supportTicketCategory(raw) {
    const value = String(raw ?? '').trim().toLowerCase();
    return CATEGORY_PATTERN.test(value) ? value : DEFAULT_SUPPORT_CATEGORY;
}

/** A positive problem id, else null (never a string or a float). */
export function supportTicketProblemId(raw) {
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * A UUID-shaped id, else null. Revision and record ids arrive from the
 * catalogue/submission records; a malformed local id must never turn a
 * report into a 400 response.
 */
export function supportTicketId(raw) {
    const value = String(raw ?? '').trim();
    return UUID_PATTERN.test(value) ? value : null;
}

/**
 * The exact create-ticket body: `{ idempotencyKey, category, summary }`
 * plus `problemId` / `revisionId` / `recordId` when they are usable.
 * Returns null when a required field is missing so no malformed request ships.
 */
export function supportTicketPayload({ idempotencyKey, category, summary, problemId, revisionId, recordId } = {}) {
    const key = String(idempotencyKey ?? '').trim();
    const text = String(summary ?? '').trim();
    if (!key || key.length > 128) return null;
    if (!text) return null;
    const body = {
        idempotencyKey: key,
        category: supportTicketCategory(category),
        summary: text,
    };
    const problem = supportTicketProblemId(problemId);
    if (problem !== null) body.problemId = problem;
    const revision = supportTicketId(revisionId);
    if (revision !== null) body.revisionId = revision;
    const record = supportTicketId(recordId);
    if (record !== null) body.recordId = record;
    return body;
}

/** Field-level check before a request is built. */
export function validateSupportSummary(raw) {
    const value = String(raw ?? '').trim();
    if (!value) return { ok: false, reason: 'SUMMARY_REQUIRED' };
    if (value.length > SUPPORT_SUMMARY_MAX) return { ok: false, reason: 'SUMMARY_TOO_LONG' };
    return { ok: true, value, reason: null };
}

/** Inline validation copy (form labels/validation text only). */
export function supportSummaryIssueText(reason) {
    if (reason === 'SUMMARY_TOO_LONG') {
        return t(
            `Mô tả tối đa ${SUPPORT_SUMMARY_MAX} ký tự.`,
            `Description is at most ${SUPPORT_SUMMARY_MAX} characters.`,
        );
    }
    return t('Nhập mô tả ngắn.', 'Enter a short description.');
}

/** Read-only line naming what the report is attached to. */
export function supportTicketBinding(binding = {}) {
    const problem = supportTicketProblemId(binding.problemId);
    const revision = supportTicketId(binding.revisionId);
    const record = supportTicketId(binding.recordId);
    const parts = [];
    if (problem !== null) parts.push(`#${problem}`);
    if (revision) parts.push(`${t('bản sửa', 'revision')} ${revision.slice(0, 8)}`);
    if (record) parts.push(`${t('bài nộp', 'submission')} ${record.slice(0, 8)}`);
    return parts.join(' · ');
}

/** Only the public fields the confirmation line renders (no notes, no domain). */
export function normalizeSupportTicket(raw) {
    return {
        id: String(raw?.id ?? '').trim(),
        status: String(raw?.status ?? '').trim(),
    };
}

/** Localized failure copy; the raw thrown text never reaches the UI. */
export function supportTicketErrorText(e) {
    return errorMessage({ code: e?.code });
}

/**
 * Presentation for the three visible states. Pure so the copy is testable
 * without a DOM: `busy` drives the aria-busy/disabled controls, `ticketId` +
 * `ticketStatus` drive the success line, `message` carries localized failure
 * or validation text.
 */
export function supportTicketView(state = {}) {
    const phase = state.phase || 'idle';
    const busy = phase === 'submitting';
    const ticket = phase === 'created' ? state.ticket : null;
    return {
        phase,
        busy,
        locked: busy || phase === 'created',
        submitLabel: busy ? t('Đang gửi…', 'Sending…') : t('Gửi', 'Send'),
        ticketId: ticket ? ticket.id : null,
        ticketStatus: ticket ? ticket.status : null,
        message:
            phase === 'failed'
                ? String(state.message ?? '')
                : phase === 'invalid'
                  ? supportSummaryIssueText(state.reason)
                  : '',
        isError: phase === 'failed' || phase === 'invalid',
    };
}

/**
 * Submit controller. `apiFn(path, body)` is injected (the workspace passes
 * `guardedApi`, so CSRF/session refresh stays on the shared path).
 */
export function createSupportTicketController({
    apiFn,
    getBinding = () => ({}),
    createKey = () => uid(''),
    path = SUPPORT_TICKETS_PATH,
} = {}) {
    if (typeof apiFn !== 'function') throw new TypeError('support ticket controller needs an api function');
    let state = { phase: 'idle' };
    let pendingKey = null;
    const listeners = new Set();

    const publish = (next) => {
        state = next;
        for (const fn of listeners) {
            try {
                fn(state);
            } catch {}
        }
        return state;
    };

    function submit(form = {}) {
        if (state.phase === 'submitting' || state.phase === 'created') {
            return { ...state, ignored: true };
        }
        const checked = validateSupportSummary(form.summary);
        if (!checked.ok) return publish({ phase: 'invalid', reason: checked.reason });
        if (!pendingKey) pendingKey = String(createKey() ?? '');
        // Binding first, explicit fields last: a caller's binding object can
        // never overwrite the learner's own words or the attempt key.
        const payload = supportTicketPayload({
            ...getBinding(),
            idempotencyKey: pendingKey,
            category: form.category,
            summary: checked.value,
        });
        if (!payload) return publish({ phase: 'invalid', reason: 'SUMMARY_REQUIRED' });
        publish({ phase: 'submitting' });
        return Promise.resolve()
            .then(() => apiFn(path, payload))
            .then((ticket) => {
                pendingKey = null;
                return publish({ phase: 'created', ticket: normalizeSupportTicket(ticket) });
            })
            .catch((e) =>
                publish({
                    phase: 'failed',
                    code: String(e?.code ?? 'UNKNOWN'),
                    message: supportTicketErrorText(e),
                }),
            );
    }

    return {
        submit,
        reset() {
            pendingKey = null;
            return publish({ phase: 'idle' });
        },
        subscribe(fn) {
            if (typeof fn !== 'function') return () => {};
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        getState: () => state,
    };
}
