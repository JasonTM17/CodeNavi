import { api, clientState } from '../../core/http/api.mjs';
import { setSession } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';

// IDs, modes and runtimes come from the Spring local seed profile. The browser
// loads public catalog detail from Spring and never imports the judge manifests.
const seedProblems = [
    { id: 1, label: 'Algorithm', mode: 'stdin_stdout', runtimeId: 'javascript' },
    { id: 33, label: 'SQL', mode: 'sql_query', runtimeId: 'postgresql' },
    { id: 65, label: 'Design Patterns', mode: 'design_pattern', runtimeId: 'javascript' },
    { id: 80, label: 'System Design', mode: 'system_design', runtimeId: 'sysdesign_sim' },
];
const terminal = new Set(['finished', 'canceled', 'cancelled']);
const lifecycleLabels = {
    queued: 'Đang chờ',
    running: 'Đang chấm',
    finished: 'Đã chấm',
    canceled: 'Đã hủy',
    cancelled: 'Đã hủy',
};
const recordIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const errorLabels = {
    INVALID_USERNAME: 'Tên đăng nhập không hợp lệ.',
    INVALID_PASSWORD_POLICY: 'Mật khẩu thử phải có ít nhất 12 ký tự và đạt yêu cầu của Spring.',
    INVALID_CREDENTIALS: 'Tên đăng nhập hoặc mật khẩu không đúng.',
    SESSION_REQUIRED: 'Phiên đã hết. Đăng nhập để xem lại kết quả.',
    JUDGE_UNAVAILABLE: 'Máy chấm của bài này chưa sẵn sàng.',
    TIMEOUT: 'Spring phản hồi chậm. Tải lại lịch sử để kiểm tra trạng thái trước khi gửi lượt mới.',
};
const ui = Object.fromEntries(
    ['status', 'auth', 'username', 'password', 'sign-in', 'register', 'sign-out',
        'workspace', 'problem', 'runtime', 'judge', 'source', 'run', 'submit', 'latest', 'history', 'refresh']
        .map((key) => [key, document.getElementById('spring-' + key)]),
);

const loadedProblems = new Map();
const drafts = new Map();
let previousProblem = null;
let activeWatch = null;
let mutating = false;

function controls() {
    const signedIn = Boolean(clientState.session?.authenticated);
    const available = signedIn && loadedProblems.has(ui.problem.value);
    ui.run.disabled = ui.submit.disabled = !available || mutating || activeWatch !== null;
    ui.problem.disabled = !available || mutating;
    ui.refresh.disabled = !signedIn || mutating;
    ui['sign-out'].disabled = mutating;
    ui['sign-in'].disabled = ui.register.disabled = mutating;
}

function status(message) {
    ui.status.textContent = message;
}

function showError(error) {
    if (error?.code === 'SESSION_REQUIRED' || error?.code === 'HTTP_401') {
        clearWorkspace();
        setSession(null);
        ui.auth.hidden = false;
        ui['sign-out'].hidden = true;
        status(errorLabels.SESSION_REQUIRED);
        controls();
        return;
    }
    status(errorLabels[error?.code] ?? 'Không thể hoàn tất thao tác với Spring. Hãy tải lại lịch sử trước khi gửi lại.');
}

function clearWorkspace() {
    activeWatch?.abort();
    activeWatch = null;
    previousProblem = null;
    loadedProblems.clear();
    drafts.clear();
    ui.source.value = '';
    ui.problem.replaceChildren();
    ui.history.replaceChildren();
    displayRecord(null);
    ui.workspace.hidden = true;
}

async function loadProblems() {
    const outcomes = await Promise.allSettled(seedProblems.map(async (fixture) => {
        const detail = await api('/catalog/problems/' + fixture.id);
        if (detail.docId !== fixture.id || detail.mode !== fixture.mode || !recordIdPattern.test(detail.activeRevisionId)) {
            throw new Error('Catalog seed mismatch');
        }
        return { ...fixture, title: detail.title, revisionId: detail.activeRevisionId };
    }));
    for (const outcome of outcomes) {
        if (outcome.status !== 'fulfilled') continue;
        const problem = outcome.value;
        loadedProblems.set(String(problem.id), problem);
        ui.problem.append(el('option', { value: String(problem.id), text: problem.label + ' · ' + problem.title }));
    }
    changeProblem();
    if (loadedProblems.size !== seedProblems.length) {
        status('Một số bài mẫu chưa có trong danh mục Spring local. Kiểm tra dữ liệu seed.');
    }
}

function changeProblem() {
    if (previousProblem !== null) drafts.set(previousProblem, ui.source.value);
    previousProblem = ui.problem.value;
    ui.source.value = drafts.get(previousProblem) ?? '';
    const problem = loadedProblems.get(previousProblem);
    ui.runtime.textContent = problem ? 'Môi trường chạy · ' + problem.runtimeId : '';
    controls();
}

function describe(record) {
    return record.verdict ?? lifecycleLabels[record.lifecycle] ?? 'Đang cập nhật';
}

function displayRecord(record, output = ui.latest) {
    if (record) {
        Object.assign(output.dataset, {
            recordId: record.recordId,
            lifecycle: record.lifecycle,
            verdict: record.verdict ?? '',
        });
    } else {
        delete output.dataset.recordId;
        delete output.dataset.lifecycle;
        delete output.dataset.verdict;
    }
    if (output === ui.latest) {
        output.textContent = record
            ? (record.purpose === 'run' ? 'Run' : 'Submit') + ' · ' + describe(record)
            : 'Chưa có lượt chấm.';
    }
}

async function readHistory({ selectNewest = false } = {}) {
    const session = clientState.session;
    const records = await api('/submissions?limit=40');
    if (session !== clientState.session) return;
    if (!Array.isArray(records)) throw new Error('Invalid Spring history');
    const entries = records.filter((record) => recordIdPattern.test(record?.recordId));
    ui.history.replaceChildren(...entries.map((record) => {
        const row = el('tr', {}, [
            el('td', { text: '#' + record.pid }),
            el('td', { text: record.purpose === 'run' ? 'Run' : 'Submit' }),
            el('td', { text: describe(record) }),
        ]);
        displayRecord(record, row);
        return row;
    }));
    if (selectNewest) {
        const latest = entries[0] ?? null;
        displayRecord(latest);
        if (latest && !terminal.has(latest.lifecycle)) void observe(latest.recordId);
    }
}

async function observe(recordId) {
    if (!recordIdPattern.test(recordId)) throw new Error('Invalid Spring record');
    activeWatch?.abort();
    const watch = new AbortController();
    activeWatch = watch;
    const signal = AbortSignal.any([watch.signal, AbortSignal.timeout(180_000)]);
    controls();
    try {
        signal.throwIfAborted();
        for (;;) {
            const record = await api('/submissions/' + recordId, undefined, { signal, timeoutMs: 8_000 });
            if (record.recordId !== recordId) throw new Error('Spring returned a different record');
            displayRecord(record);
            if (terminal.has(record.lifecycle)) {
                status('Kết quả đã lưu trên Spring.');
                await readHistory();
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, 400));
            signal.throwIfAborted();
        }
    } catch (error) {
        if (!watch.signal.aborted) showError(error);
    } finally {
        if (activeWatch === watch) activeWatch = null;
        controls();
    }
}

async function showSession(session) {
    setSession(session);
    ui.auth.hidden = Boolean(session.authenticated);
    ui['sign-out'].hidden = !session.authenticated;
    if (!session.authenticated) {
        clearWorkspace();
        status('Đăng nhập hoặc tạo một tài khoản thử để bắt đầu.');
        return;
    }
    ui.workspace.hidden = false;
    status('Đã kết nối với Spring local.');
    await Promise.all([loadProblems(), readHistory({ selectNewest: true })]);
}

ui.auth.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (mutating) return;
    mutating = true;
    controls();
    try {
        await api(event.submitter === ui.register ? '/auth/register' : '/auth/login', {
            username: ui.username.value,
            password: ui.password.value,
        });
        const session = await api('/auth/session');
        if (!session.authenticated || !session.csrfToken) throw new Error('Spring session cookie missing');
        await showSession(session);
    } catch (error) {
        showError(error);
    } finally {
        ui.password.value = '';
        mutating = false;
        controls();
    }
});

ui['sign-out'].addEventListener('click', async () => {
    if (mutating) return;
    mutating = true;
    controls();
    try {
        await api('/auth/logout', {});
        await showSession({ authenticated: false });
    } catch (error) {
        showError(error);
    } finally {
        mutating = false;
        controls();
    }
});

ui.judge.addEventListener('submit', async (event) => {
    event.preventDefault();
    const problem = loadedProblems.get(ui.problem.value);
    if (mutating || activeWatch || !clientState.session?.authenticated || !problem) return;
    const purpose = event.submitter === ui.submit ? 'submit' : 'run';
    mutating = true;
    controls();
    status('Đang gửi lượt chấm đến Spring…');
    try {
        const record = await api(purpose === 'run' ? '/runs' : '/submissions', {
            problemId: problem.id,
            mode: problem.mode,
            runtimeId: problem.runtimeId,
            revisionId: problem.revisionId,
            source: ui.source.value,
            idempotencyKey: crypto.randomUUID(),
        });
        displayRecord({ ...record, purpose });
        void observe(record.recordId).catch(showError);
    } catch (error) {
        showError(error);
    } finally {
        mutating = false;
        controls();
    }
});

ui.problem.addEventListener('change', changeProblem);
ui.refresh.addEventListener('click', () => {
    void readHistory({ selectNewest: !activeWatch }).catch(showError);
});

if (['127.0.0.1', '[::1]', 'localhost'].includes(location.hostname)) {
    try {
        await showSession(await api('/auth/session'));
    } catch (error) {
        showError(error);
    } finally {
        controls();
    }
} else {
    status('Trang này chỉ mở trên máy local.');
}
