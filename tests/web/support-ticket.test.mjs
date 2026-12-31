/**
 * 07.6 learner support tickets (web half, acceptance criterion 07.6).
 *
 * The ticket surface is exercised against an injected API: success, localized
 * failure, payload shape, and the double-submit/idempotency rules are pure.
 * A static read pins the surface to the house rules — `el()` builders, the
 * shared overlay helpers for focus/Escape, `aria-busy`, and `guardedApi`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

const {
    SUPPORT_CATEGORIES,
    SUPPORT_SUMMARY_MAX,
    SUPPORT_TICKETS_PATH,
    supportTicketPayload,
    supportTicketCategory,
    supportTicketId,
    supportTicketProblemId,
    supportTicketBinding,
    validateSupportSummary,
    supportSummaryIssueText,
    normalizeSupportTicket,
    supportTicketView,
    createSupportTicketController,
} = await import('../../apps/web/src/components/support-ticket.mjs');
const { setLocale, errorMessage } = await import('../../apps/web/src/core/i18n/i18n.mjs');

const PROBLEM_ID = 42;
const REVISION_ID = '11111111-2222-3333-4444-555555555555';
const RECORD_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const KEY = 'key-0001';

const binding = () => ({ problemId: PROBLEM_ID, revisionId: REVISION_ID, recordId: RECORD_ID });

/** A full submission record as the workspace holds it — source and I/O included. */
const FULL_RECORD = {
    problemId: PROBLEM_ID,
    revisionId: REVISION_ID,
    recordId: RECORD_ID,
    source: 'print("secret solution")',
    stdin: 'hidden sample stdin',
    stdout: 'hidden sample stdout',
    expected: 'hidden expected output',
    payload: { hiddenTest: [1, 2, 3] },
};

function apiError(code) {
    return Object.assign(new Error('API error'), { code });
}

test('payload carries identifiers and the learner text only, never source or I/O', () => {
    const body = supportTicketPayload({
        idempotencyKey: KEY,
        category: 'bug_report',
        summary: 'Sample constraint wording is ambiguous',
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
        recordId: RECORD_ID,
    });
    assert.deepEqual(body, {
        idempotencyKey: KEY,
        category: 'bug_report',
        summary: 'Sample constraint wording is ambiguous',
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
        recordId: RECORD_ID,
    });
    assert.deepEqual(Object.keys(body).sort(), [
        'category',
        'idempotencyKey',
        'problemId',
        'recordId',
        'revisionId',
        'summary',
    ]);
});

test('privacy: a full submission record cannot smuggle source, stdin/stdout or payload', () => {
    const body = supportTicketPayload({
        ...FULL_RECORD,
        idempotencyKey: KEY,
        category: 'wrong_judgement',
        summary: 'Verdict looks wrong for sample 2',
    });
    assert.equal(body.summary, 'Verdict looks wrong for sample 2', 'the learner words are the only prose');
    for (const field of ['source', 'stdin', 'stdout', 'expected', 'payload', 'record', 'hiddenTest']) {
        assert.equal(Object.hasOwn(body, field), false, `${field} must never reach the request body`);
    }
    // The serialized request is the proof the server would receive.
    const wire = JSON.stringify(body);
    for (const secret of ['secret solution', 'hidden sample stdin', 'hidden sample stdout', 'hidden expected output', 'hiddenTest']) {
        assert.equal(wire.includes(secret), false, `the request body leaked ${secret}`);
    }
    assert.deepEqual(Object.keys(body).sort(), [
        'category',
        'idempotencyKey',
        'problemId',
        'recordId',
        'revisionId',
        'summary',
    ]);
});

test('payload omits unusable identifiers and refuses empty required fields', () => {
    assert.deepEqual(supportTicketPayload({ idempotencyKey: KEY, category: 'bug_report', summary: 'x' }), {
        idempotencyKey: KEY,
        category: 'bug_report',
        summary: 'x',
    });
    const localOnly = supportTicketPayload({
        idempotencyKey: KEY,
        category: 'bug_report',
        summary: 'x',
        problemId: 7,
        revisionId: 'local-rev-1',
        recordId: 12,
    });
    assert.deepEqual(localOnly, { idempotencyKey: KEY, category: 'bug_report', summary: 'x', problemId: 7 });
    assert.equal(supportTicketPayload({ idempotencyKey: '', category: 'bug_report', summary: 'x' }), null);
    assert.equal(supportTicketPayload({ idempotencyKey: 'k'.repeat(129), category: 'bug_report', summary: 'x' }), null);
    assert.equal(supportTicketPayload({ idempotencyKey: KEY, category: 'bug_report', summary: '   ' }), null);
});

test('category and identifier normalization follow the server policy', () => {
    assert.equal(supportTicketCategory('BUG_REPORT'), 'bug_report');
    assert.equal(supportTicketCategory(' wrong_judgement '), 'wrong_judgement');
    assert.equal(supportTicketCategory('not a slug'), 'bug_report');
    assert.equal(supportTicketCategory(''), 'bug_report');
    assert.equal(supportTicketCategory(undefined), 'bug_report');
    assert.deepEqual(
        SUPPORT_CATEGORIES.map((entry) => entry.slug),
        ['bug_report', 'wrong_judgement', 'other'],
    );
    for (const entry of SUPPORT_CATEGORIES) {
        assert.match(entry.slug, /^[a-z0-9][a-z0-9_-]{0,63}$/, `${entry.slug} must satisfy TicketStatusPolicy.CATEGORY_PATTERN`);
    }
    assert.equal(supportTicketProblemId('42'), 42);
    assert.equal(supportTicketProblemId(0), null);
    assert.equal(supportTicketProblemId(4.5), null);
    assert.equal(supportTicketId(RECORD_ID), RECORD_ID);
    assert.equal(supportTicketId('nope'), null);
    assert.equal(supportTicketBinding(binding()), `#${PROBLEM_ID} · bản sửa 11111111 · bài nộp aaaaaaaa`);
});

test('summary validation is local, bounded and localized', () => {
    assert.deepEqual(validateSupportSummary('  hello  '), { ok: true, value: 'hello', reason: null });
    assert.deepEqual(validateSupportSummary(''), { ok: false, reason: 'SUMMARY_REQUIRED' });
    assert.deepEqual(validateSupportSummary('x'.repeat(SUPPORT_SUMMARY_MAX + 1)), { ok: false, reason: 'SUMMARY_TOO_LONG' });
    setLocale('en');
    assert.equal(supportSummaryIssueText('SUMMARY_REQUIRED'), 'Enter a short description.');
    assert.equal(supportSummaryIssueText('SUMMARY_TOO_LONG'), `Description is at most ${SUPPORT_SUMMARY_MAX} characters.`);
    setLocale('vi');
    assert.equal(supportSummaryIssueText('SUMMARY_REQUIRED'), 'Nhập mô tả ngắn.');
});

test('success: one created request, then the confirmation shows ticket id and status', async () => {
    const calls = [];
    const controller = createSupportTicketController({
        getBinding: binding,
        createKey: () => KEY,
        apiFn: async (path, body) => {
            calls.push({ path, body });
            return { id: RECORD_ID, status: 'open', internalNote: 'staff only', domainId: 'default', uid: 7 };
        },
    });
    setLocale('en');
    const state = await controller.submit({ category: 'bug_report', summary: 'Sample 2 is ambiguous' });
    setLocale('vi');
    assert.equal(state.phase, 'created');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, SUPPORT_TICKETS_PATH);
    assert.equal(SUPPORT_TICKETS_PATH, '/support/tickets');
    assert.deepEqual(calls[0].body, {
        idempotencyKey: KEY,
        category: 'bug_report',
        summary: 'Sample 2 is ambiguous',
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
        recordId: RECORD_ID,
    });
    assert.deepEqual(Object.keys(state.ticket), ['id', 'status'], 'the confirmation keeps only id and status');
    assert.deepEqual(normalizeSupportTicket({ id: RECORD_ID, status: 'open', internalNote: 'x' }), { id: RECORD_ID, status: 'open' });
    const view = supportTicketView(state);
    assert.equal(view.busy, false);
    assert.equal(view.locked, true);
    assert.equal(view.ticketId, RECORD_ID);
    assert.equal(view.ticketStatus, 'open');
    assert.equal(view.message, '');
    assert.equal(state.ticket.internalNote, undefined, 'internal notes never reach the learner surface');
});

test('failure: localized catalogue copy, no raw error text, and the attempt stays retryable', async () => {
    const calls = [];
    const controller = createSupportTicketController({
        getBinding: binding,
        createKey: () => KEY,
        apiFn: async (path, body) => {
            calls.push(body);
            throw apiError('RECORD_NOT_FOUND');
        },
    });
    for (const locale of ['vi', 'en']) {
        setLocale(locale);
        const state = await controller.submit({ category: 'bug_report', summary: 'Ticket please' });
        const view = supportTicketView(state);
        assert.equal(view.phase, 'failed');
        assert.equal(view.isError, true);
        assert.equal(view.ticketId, null);
        assert.equal(view.message, errorMessage({ code: 'RECORD_NOT_FOUND' }), 'copy comes from the error catalogue');
        assert.equal(view.message.includes('API error'), false, 'the thrown message is never shown');
        assert.equal(view.message.includes('undefined'), false);
    }
    setLocale('vi');
    const unknown = await controller.submit({ category: 'bug_report', summary: 'Ticket please' });
    assert.equal(unknown.phase, 'failed');
    assert.ok(supportTicketView(unknown).message.length > 0, 'an unknown code still yields catalogue copy');
    assert.equal(calls.length, 3);
});

test('double submit is refused in flight, and a retry reuses the same idempotency key', async () => {
    const bodies = [];
    let settle;
    let call = 0;
    const controller = createSupportTicketController({
        getBinding: binding,
        createKey: () => KEY,
        apiFn: (path, body) => {
            bodies.push(body);
            call += 1;
            if (call === 1) return new Promise((resolve, reject) => { settle = { resolve, reject }; });
            return Promise.reject(apiError('HTTP_500'));
        },
    });
    const first = controller.submit({ category: 'wrong_judgement', summary: 'Wrong verdict' });
    const second = controller.submit({ category: 'wrong_judgement', summary: 'Wrong verdict' });
    assert.equal(second.ignored, true, 'a second click while sending is dropped before the network');
    assert.equal(supportTicketView(controller.getState()).busy, true);
    // The request itself is issued in a microtask, after the synchronous guard.
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(bodies.length, 1, 'exactly one request leaves the client');
    settle.reject(apiError('HTTP_500'));
    await first;
    assert.equal(supportTicketView(controller.getState()).phase, 'failed');

    const retry = await controller.submit({ category: 'wrong_judgement', summary: 'Wrong verdict' });
    assert.equal(bodies.length, 2, 'the retry reaches the server');
    assert.equal(bodies[0].idempotencyKey, bodies[1].idempotencyKey, 'a retry is the same attempt to the server');
    assert.equal(retry.phase, 'failed');
});

test('a created ticket clears the key so the next report is a new ticket', async () => {
    const keys = [];
    let n = 0;
    const controller = createSupportTicketController({
        getBinding: binding,
        createKey: () => (keys.push(`key-${n++}`), keys[keys.length - 1]),
        apiFn: async () => ({ id: RECORD_ID, status: 'open' }),
    });
    await controller.submit({ category: 'bug_report', summary: 'First' });
    assert.equal(keys.length, 1);
    const state = await controller.submit({ category: 'bug_report', summary: 'Second' });
    assert.equal(state.ignored, true, 'the finished form cannot file a second ticket');
    controller.reset();
    const next = await controller.submit({ category: 'bug_report', summary: 'Second' });
    assert.equal(keys.length, 2, 'a fresh attempt gets its own key');
    assert.notEqual(keys[0], keys[1]);
    assert.equal(next.phase, 'created');
});

test('an empty or oversized summary never reaches the network', async () => {
    const bodies = [];
    const controller = createSupportTicketController({
        getBinding: binding,
        createKey: () => KEY,
        apiFn: async (path, body) => { bodies.push(body); return { id: RECORD_ID, status: 'open' }; },
    });
    const empty = controller.submit({ category: 'bug_report', summary: '   ' });
    assert.equal(empty.phase, 'invalid');
    assert.equal(bodies.length, 0);
    assert.equal(supportTicketView(empty).message, supportSummaryIssueText('SUMMARY_REQUIRED'));
    const oversized = controller.submit({ category: 'bug_report', summary: 'x'.repeat(SUPPORT_SUMMARY_MAX + 1) });
    assert.equal(oversized.phase, 'invalid');
    assert.equal(bodies.length, 0);
    assert.equal(supportTicketView(oversized).isError, true);
});

test('static: the dialog follows the house DOM/a11y/API rules', () => {
    const modal = read('components/support-ticket-modal.mjs');
    for (const needle of [
        "from '../core/ui/dom.mjs'",
        'createFocusTrap',
        'setBackgroundInert',
        'lockBackgroundScroll',
        "event?.key !== 'Escape'",
        "'aria-modal': 'true'",
        "'aria-busy'",
        "from '../core/http/api.mjs'",
        'guardedApi',
        'setModal',
    ]) {
        assert.ok(modal.includes(needle), `support-ticket-modal.mjs must keep ${needle}`);
    }
    assert.equal(/\.innerHTML|\.outerHTML|insertAdjacentHTML|srcdoc/.test(modal), false, 'no string-to-HTML sink');
    assert.equal(/err\.message|error\.message/.test(modal), false, 'no raw error text in the dialog');

    const controllerSource = read('components/support-ticket.mjs');
    assert.ok(controllerSource.includes('errorMessage({ code: e?.code })'), 'failures resolve through the catalogue');
    assert.ok(controllerSource.includes('SUPPORT_SUMMARY_MAX = 500'), 'summary bound mirrors the server policy');

    const workspace = read('features/workspace/workspace-view.mjs');
    assert.ok(workspace.includes('createSupportTicketModal'), 'the workspace mounts the report dialog');
    assert.ok(workspace.includes('supportTicketTrigger'), 'the workspace header owns the trigger');
    assert.ok(
        workspace.includes('apiFn: (path, body) => guardedApi(main, path, body)'),
        'the report call keeps the CSRF/session-refresh path',
    );
    assert.match(workspace, /recordId: submissionSession\?\.getCurrent\(\)\?\.recordId/, 'the binding reads the live submission');
    const header = read('features/workspace/workspace-header-nav.mjs');
    assert.match(header, /actions = \[\]/, 'the header accepts the report trigger');
    assert.match(header, /historyLink, \.\.\.actions/, 'the trigger renders in the header action row');
});
