/**
 * Workspace header navigation bar (problem drawer, prev/next/random prefetch),
 * bookmark toggle, and optional Monaco editor loader.
 * Split from ./workspace-view.mjs (P10 / OVL-07).
 */
/**
 * Single-row workspace IDE bar (`.cn-work-header`): problem drawer + prev/next/
 * random navigation, timer, tutor trigger, bookmark, history link and the
 * controller-supplied action slot (run / submit / cancel / report).
 * The problem title, difficulty and progress pills live in the statement pane
 * identity block (./workspace-statement-pane.mjs), so this bar never has to
 * ellipsize a long Vietnamese title and stays 48px tall (BUG-UI-16).
 * Split from ./workspace-view.mjs (P10 / OVL-07).
 */
import { el, button, notice, toast } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { starGlyphs } from '../../core/state/state.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { clientState, guardedApi } from '../../core/http/api.mjs';
import { prefetchProblem } from '../../core/http/catalog-cache.mjs';
import {
    createProblemDrawer,
    fetchAllProblems,
    invalidateCatalog,
    pickAdjacentProblem,
    pickRandomProblem,
} from '../../components/problem-drawer.mjs';
import { errorMessage } from '../../core/i18n/i18n.mjs';
import { createTutorDrawer } from '../../components/tutor-drawer.mjs';
import { navigateInPlace } from './workspace-utils.mjs';

export function createWorkspaceHeader({
    main,
    base,
    pid,
    problem,
    isSysDesign,
    timer,
    live,
    tx,
    attrTx,
    onRelabel,
    onDispose,
    actions = [],
}) {
    let bookmarkBusy = false;
    const bookmark = button('★', async () => {
        if (bookmarkBusy || !live()) return;
        const target = !problem.bookmarked;
        bookmarkBusy = true;
        bookmark.disabled = true;
        try {
            const d = await guardedApi(main, `/catalog/problems/${pid}/bookmark`, { bookmarked: target });
            if (!live()) return;
            problem.bookmarked = typeof d?.bookmarked === 'boolean' ? d.bookmarked : target;
            invalidateCatalog();
            syncBookmarkUi();
        } catch (e) {
            if (!live()) return;
            notice(errorMessage(e), true);
        } finally {
            bookmarkBusy = false;
            if (live()) bookmark.disabled = !clientState.session?.user;
        }
    });
    function syncBookmarkUi() {
        const active = Boolean(problem.bookmarked);
        bookmark.textContent = active ? '★' : '☆';
        bookmark.classList.toggle('is-bookmarked', active);
        bookmark.setAttribute('aria-pressed', String(active));
        const label = active ? t('Bỏ lưu bài tập', 'Remove bookmark') : t('Lưu bài tập', 'Bookmark problem');
        bookmark.setAttribute('aria-label', label);
        bookmark.setAttribute('title', label);
    }
    onRelabel(syncBookmarkUi);
    syncBookmarkUi();
    bookmark.disabled = !clientState.session?.user;

    const historyLink = tx(el('a', { href: `${base}/history?problemId=${pid}`, class: 'cn-button small' }), 'Lịch sử', 'History');

    const problemDrawer = createProblemDrawer({
        currentProblemId: problem.problemId,
        currentMode: problem.mode,
        onNavigate: (targetId) => navigateInPlace(`/problems/${targetId}`),
    });
    onDispose(() => problemDrawer?.dispose());

    const drawerBtn = el('button', { type: 'button', class: 'cn-work-nav-btn', 'data-action': 'open-problem-drawer', onclick: () => problemDrawer?.open() });
    const drawerLabel = el('span');
    onRelabel(() => { drawerLabel.textContent = t('Danh sách', 'List'); });
    drawerBtn.append(icon('list', { size: 14 }), drawerLabel);
    attrTx(drawerBtn, 'aria-label', 'Mở danh sách bài tập', 'Open problem list');

    const navigateRelative = async (kind) => {
        try {
            const items = await fetchAllProblems();
            const target = kind === 'random' ? pickRandomProblem(items, problem.problemId) : pickAdjacentProblem(items, problem.problemId, kind);
            if (target) navigateInPlace(`/problems/${target.problemId}`);
        } catch {
            toast(t('Không tải được danh sách bài.', 'Could not load problem list.'), { kind: 'error' });
        }
    };
    const prefetchRelative = (kind) => {
        fetchAllProblems().then((items) => {
            const target = pickAdjacentProblem(items, problem.problemId, kind);
            if (target?.problemId) prefetchProblem(target.problemId);
        }).catch(() => {});
    };
    const makeNavBtn = (action, iconName, vi, en, kind, prefetch = false) => {
        const btn = el('button', {
            type: 'button',
            class: 'cn-work-nav-btn',
            'data-action': action,
            ...(prefetch ? { onpointerenter: () => prefetchRelative(kind), onfocus: () => prefetchRelative(kind) } : {}),
            onclick: () => navigateRelative(kind),
        }, [icon(iconName, { size: 14 })]);
        attrTx(btn, 'aria-label', vi, en);
        attrTx(btn, 'title', vi, en);
        return btn;
    };
    const prevBtn = makeNavBtn('prev-problem', 'chevronLeft', 'Bài trước', 'Previous problem', 'prev', true);
    const nextBtn = makeNavBtn('next-problem', 'chevronRight', 'Bài tiếp theo', 'Next problem', 'next', true);
    const randomBtn = makeNavBtn('random-problem', 'shuffle', 'Bài ngẫu nhiên', 'Random problem', 'random');

    const tutorDrawer = createTutorDrawer({ problem, mode: 'practice' });
    onDispose(() => tutorDrawer.dispose());

    const starPill = isSysDesign && problem.bestStars > 0
        ? el('span', { class: 'cn-star-pill earned', text: starGlyphs(problem.bestStars) })
        : null;

    // A `div`, not a `header`: in the single-row IDE shell this bar is mounted
    // inside the global `<header class="cn-topbar">`, and HTML forbids nesting a
    // `header` inside another one. The problem title now lives in the statement
    // pane, so this element is a toolbar group, not a banner landmark.
    const headerEl = el('div', { class: 'cn-work-header' }, [
        el('div', { class: 'cn-work-nav-group cn-ide-nav' }, [drawerBtn, prevBtn, nextBtn, randomBtn, starPill].filter(Boolean)),
        el(
            'div',
            { class: 'cn-actions cn-ide-actions' },
            [timer.timerBtn, timer.timerResetBtn, tutorDrawer.triggerBtn, bookmark, historyLink, ...actions].filter(Boolean),
        ),
        tutorDrawer.drawerEl,
    ]);

    return { headerEl, problemDrawer, tutorDrawer, navigateRelative };
}

export async function tryMountMonacoEditor({
    app,
    monacoHost,
    textarea,
    runtime,
    editorToolbar,
    editorGutter,
    fallbackFacade,
    live,
    getDraftSession,
    getSubmissionSession,
    onMounted,
}) {
    let instance = null;
    let monacoRef = null;
    try {
        const loaded = await window.HydroExports.loadMonaco([]);
        const monaco = loaded?.monaco;
        if (!monaco?.editor?.create) throw new Error('Monaco unavailable');
        if (!live() || clientState.sessionInvalid) return null;
        instance = monaco.editor.create(monacoHost, {
            value: fallbackFacade?.getValue?.() ?? '',
            language: { cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript', postgresql: 'sql', mysql: 'sql' }[runtime] || 'plaintext',
            theme: app.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
            automaticLayout: true,
            minimap: { enabled: editorToolbar.editorPrefs.minimap },
            fontSize: editorToolbar.editorPrefs.fontSize,
            fontFamily: getComputedStyle(app).getPropertyValue('--font-mono').trim(),
            fontLigatures: false,
            padding: { top: 12, bottom: 12 },
            renderLineHighlight: 'all',
            scrollBeyondLastLine: false,
            tabSize: 4,
        });
        if (!instance) throw new Error('Monaco create returned no instance');
        monacoRef = { monaco, instance };
        clientState.monacoInstance = monaco;
        const nextFacade = {
            getValue: () => instance.getValue(),
            setValue: (v) => instance.setValue(v),
            layout: () => instance.layout(),
            setLanguage: (l) => monaco.editor.setModelLanguage(instance.getModel(), l),
        };
        instance.onDidChangeModelContent(() => getDraftSession()?.saveDraft());
        instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => getSubmissionSession()?.submit('run'));
        instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Shift | monaco.KeyCode.Enter, () => getSubmissionSession()?.submit('submit'));
        editorToolbar.minimapButton.hidden = false;
        monacoHost.hidden = false;
        textarea.hidden = true;
        if (editorGutter) { editorGutter.surface.hidden = true; editorGutter.statusBar.hidden = true; }
        editorToolbar.applyZen();
        onMounted(monacoRef, nextFacade);
        return monacoRef;
    } catch {
        try { instance?.dispose?.(); } catch {}
        if (monacoRef && monacoRef.instance === instance) {
            if (clientState.monacoInstance === monacoRef.monaco) clientState.monacoInstance = null;
        } else if (clientState.monacoInstance && !clientState.sessionInvalid) {
            clientState.monacoInstance = null;
        }
        editorToolbar.minimapButton.hidden = true;
        monacoHost.hidden = true;
        textarea.hidden = false;
        if (editorGutter) { editorGutter.surface.hidden = false; editorGutter.statusBar.hidden = false; }
        clientState.editor = fallbackFacade;
        editorToolbar.applyZen();
        return null;
    }
}
