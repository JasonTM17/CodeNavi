/**
 * A13 web half: contest entry over HTTP (`POST /contests/{cid}/submissions`).
 *
 * `ContestSubmissionController` validates the contest window/registration in the
 * contest module, forwards the untouched `SubmissionRequestDto` to
 * `SubmissionService.submit(..., contestId)`, and answers `202` with
 * `SubmissionAcceptedResponse`. The request DTO accepts only
 * `problemId`, `revisionId`, `runtimeId`, `source` and `idempotencyKey`
 * (`@JsonAnySetter` rejects anything else), and the contest id travels in the
 * path — sending `contestId` in the body would be `UNEXPECTED_FIELD`.
 *
 * The learner's source comes from the same local draft the workspace writes
 * (`core/state/draft-store.mjs`), so a contest entry is the code they authored,
 * never a starter template silently submitted in their name.
 */
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { draftKey, readDraftRaw } from '../../core/state/draft-store.mjs';
import { el, uid } from '../../core/ui/dom.mjs';

/** Canonical contest-entry route; `null` when no usable contest id exists. */
export function contestSubmissionPath(contestId) {
    const id = String(contestId ?? '').trim();
    return id ? `/contests/${id}/submissions` : null;
}

/**
 * Build the exact `SubmissionRequestDto` body. Returns `null` instead of a
 * partially-filled payload so a click can never post an empty submission.
 */
export function contestSubmitBody({ problemId, revisionId, runtimeId, source, idempotencyKey } = {}) {
    const pid = Number(problemId);
    if (!Number.isSafeInteger(pid) || pid < 1) return null;
    if (typeof source !== 'string' || source.trim() === '') return null;
    const runtime = String(runtimeId ?? '').trim();
    const key = String(idempotencyKey ?? '').trim();
    if (!runtime || !key) return null;
    const revision = String(revisionId ?? '').trim();
    return {
        problemId: pid,
        ...(revision ? { revisionId: revision } : {}),
        runtimeId: runtime,
        source,
        idempotencyKey: key,
    };
}

const CODE_OUTCOMES = Object.freeze({
    CONTEST_NOT_FOUND: 'not-found',
    CONTEST_NOT_RUNNING: 'not-running',
    CONTEST_NOT_REGISTERED: 'not-registered',
    PROBLEM_NOT_IN_CONTEST: 'problem-not-in-contest',
    AUTHENTICATION_REQUIRED: 'session-required',
    SESSION_REQUIRED: 'session-required',
    CSRF: 'session-required',
    CSRF_INVALID: 'session-required',
});

const OUTCOME_CODES = Object.freeze({
    'not-found': 'CONTEST_NOT_FOUND',
    'not-running': 'CONTEST_ENTRY_NOT_RUNNING',
    'not-registered': 'CONTEST_NOT_REGISTERED',
    'problem-not-in-contest': 'PROBLEM_NOT_IN_CONTEST',
    'session-required': 'AUTHENTICATION_REQUIRED',
});

/**
 * Stable classification for the four contest-entry decisions plus auth/unknown.
 * The controller pins one status per decision (404/409/403/400), so an
 * unrecognised code still lands on its decision; a validation code (`INVALID_*`,
 * `UNEXPECTED_FIELD`) keeps its own catalogue copy instead.
 */
export function contestSubmitOutcome(error) {
    const code = String(error?.code ?? '');
    const mapped = CODE_OUTCOMES[code];
    if (mapped) return mapped;
    const status = Number(error?.status) || 0;
    if (code === 'UNEXPECTED_FIELD' || /^INVALID_[A-Z_]+$/.test(code)) return 'unknown';
    switch (status) {
        case 404: return 'not-found';
        case 409: return 'not-running';
        case 403: return 'not-registered';
        case 400: return 'problem-not-in-contest';
        case 401:
        case 419: return 'session-required';
        default: return 'unknown';
    }
}

/** Catalogue-backed learner copy for one failed contest entry. */
export function contestSubmitErrorMessage(error) {
    const outcome = contestSubmitOutcome(error);
    const catalogueCode = OUTCOME_CODES[outcome];
    if (catalogueCode) return errorMessage({ code: catalogueCode });
    return errorMessage(error);
}

/** One page-level single-flight gate: no overlapping contest entries. */
export function createSubmitGate() {
    let busy = false;
    return {
        begin() {
            if (busy) return false;
            busy = true;
            return true;
        },
        end() {
            busy = false;
        },
        isBusy: () => busy,
    };
}

/**
 * Choose the runtime whose saved draft is the learner's authored source.
 * Empty/whitespace drafts are skipped; no draft means "nothing to submit yet".
 */
export function contestDraftCandidate({ problem, session, readDraft = readDraftRaw } = {}) {
    if (!session?.user?.id || !problem || typeof problem !== 'object') return null;
    const runtimes = Array.isArray(problem.runtimes) ? problem.runtimes : [];
    for (const entry of runtimes) {
        const runtimeId = String(entry ?? '').trim();
        if (!runtimeId) continue;
        const key = draftKey(session, problem, runtimeId);
        if (!key) continue;
        let source = null;
        try {
            source = readDraft(key);
        } catch {
            source = null;
        }
        if (typeof source === 'string' && source.trim() !== '') return { runtimeId, source };
    }
    return null;
}

/**
 * Contest-entry controller shared by the contest detail page. Network, session
 * and CSRF plumbing stay in the injected `apiFn` (the view passes `guardedApi`).
 */
export function createContestSubmitController({
    contestId,
    getSession = () => null,
    apiFn,
    fetchProblem,
    readDraft = readDraftRaw,
    createId = () => uid('contest-submit'),
    onAccepted = () => {},
    onMessage = () => {},
} = {}) {
    if (typeof apiFn !== 'function') throw new TypeError('createContestSubmitController requires apiFn');
    if (typeof fetchProblem !== 'function') throw new TypeError('createContestSubmitController requires fetchProblem');
    const path = contestSubmissionPath(contestId);
    const gate = createSubmitGate();
    // Idempotency memory in the shape the workspace uses: the same contest
    // problem + runtime + source keeps one key across retries of the same
    // attempt, so a timed-out-but-accepted request cannot submit twice. Editing
    // the code changes the fingerprint and therefore the key.
    let pendingKey = null;
    let pendingFingerprint = null;

    function notify(message) {
        if (!message) return;
        try { onMessage(message, true); } catch {}
    }

    async function submit(problem) {
        if (!path) {
            const message = contestSubmitErrorMessage({ code: 'CONTEST_NOT_FOUND', status: 404 });
            notify(message);
            return { ok: false, outcome: 'not-found', message };
        }
        if (!gate.begin()) {
            notify(t('Đang nộp một bài khác cho contest. Vui lòng chờ hoàn tất.', 'Another contest submission is in flight. Wait for it to finish.'));
            return { ok: false, busy: true };
        }
        try {
            const detail = await fetchProblem(Number(problem?.problemId));
            const candidate = contestDraftCandidate({ problem: detail, session: getSession(), readDraft });
            if (!candidate) {
                const message = t(
                    'Bạn chưa có bản nháp cho bài này. Mở bài, viết mã, rồi quay lại nộp cho contest.',
                    'You have no saved draft for this problem. Open it, write your code, then come back to submit.',
                );
                notify(message);
                return { ok: false, missingDraft: true, message };
            }
            const pid = Number(detail?.problemId ?? problem?.problemId);
            const revisionId = String(detail?.revisionId ?? detail?.activeRevisionId ?? '').trim();
            const fingerprint = `${pid}|${revisionId}|${candidate.runtimeId}|${candidate.source}`;
            if (!pendingKey || pendingFingerprint !== fingerprint) {
                pendingKey = String(createId());
                pendingFingerprint = fingerprint;
            }
            const body = contestSubmitBody({
                problemId: pid,
                revisionId,
                runtimeId: candidate.runtimeId,
                source: candidate.source,
                idempotencyKey: pendingKey,
            });
            if (!body) {
                const message = contestSubmitErrorMessage({ code: 'HTTP_400', status: 400 });
                notify(message);
                return { ok: false, outcome: 'problem-not-in-contest', message };
            }
            const accepted = await apiFn(path, body);
            const recordId = accepted?.recordId;
            if (!recordId) {
                const message = t(
                    'Máy chủ đã nhận yêu cầu nhưng không trả về mã bài nộp. Bảng điểm sẽ được tải lại.',
                    'The server accepted the request without a record id. Refresh the scoreboard.',
                );
                notify(message);
                return { ok: false, outcome: 'invalid-response', message };
            }
            const result = {
                ok: true,
                recordId: String(recordId),
                contestId: accepted?.contestId ?? String(contestId),
                runtimeId: body.runtimeId,
            };
            try { onAccepted(result); } catch {}
            pendingKey = null;
            pendingFingerprint = null;
            return result;
        } catch (error) {
            const message = contestSubmitErrorMessage(error);
            notify(message);
            return {
                ok: false,
                outcome: contestSubmitOutcome(error),
                message,
                status: Number(error?.status) || 0,
            };
        } finally {
            gate.end();
        }
    }

    return { submit, isBusy: gate.isBusy, path };
}

/**
 * A contest row may offer an entry only while the contest is running, the
 * learner is registered, and the problem is actually available. The controller
 * still rejects those cases server-side (409/403/400); this only keeps the
 * action off rows that could never succeed.
 */
export function contestEntryAllowed(detail, problem) {
    if (!detail || typeof detail !== 'object') return false;
    if (String(detail.state ?? '') !== 'running') return false;
    if (detail.registered !== true) return false;
    if (!problem || typeof problem !== 'object' || problem.available === false) return false;
    const problemId = Number(problem.problemId);
    return Number.isSafeInteger(problemId) && problemId >= 1;
}

/**
 * Row action for `problemList()`. The button disables itself before the request
 * leaves the browser, so a double click or two keystrokes cannot open a second
 * entry; the controller's own gate also blocks a click on a different row.
 */
export function createContestSubmitButton({ problem, submit }) {
    const buttonEl = el('button', {
        type: 'button',
        class: 'cn-button small cn-contest-submit',
        text: t('Nộp bài', 'Submit'),
        'aria-label': t(`Nộp bài #${problem.problemId} cho contest`, `Submit problem #${problem.problemId} to the contest`),
    });
    let inflight = false;
    buttonEl.addEventListener('click', async () => {
        if (inflight || buttonEl.disabled) return;
        inflight = true;
        buttonEl.disabled = true;
        buttonEl.setAttribute('aria-busy', 'true');
        try {
            await submit(problem);
        } finally {
            inflight = false;
            buttonEl.disabled = false;
            buttonEl.removeAttribute('aria-busy');
        }
    });
    return buttonEl;
}
