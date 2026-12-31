/**
 * Workspace secondary tabs (architecture blueprint, editorial, inline submission history)
 * and pillar learning extension wiring (SQL comparison, Algorithm step player, Pattern curriculum).
 * Split from ./workspace-view.mjs (P10 / OVL-07).
 */
import { el, button, pre, empty, tags, showTable, markdown } from '../../core/ui/dom.mjs';
import { t, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, clientState } from '../../core/http/api.mjs';
import { createPatternBlueprint } from '../../components/pattern-studio.mjs';
import { mountSqlComparisonView } from '../../components/sql-comparison.mjs';
import { createStepPlayer, tableRows } from '../../domain/algorithm-learning/step-player.mjs';
import { createCurriculumSession, getCrossDomainScenario } from '../../domain/pattern-scenarios/curriculum-exploration.mjs';
import { normalizeSubmissionList } from '../../core/state/state.mjs';
import { recordBadge } from './result-labels.mjs';

export const WORKSPACE_PILLAR_MODULES = Object.freeze({
    mountSqlComparisonView,
    createStepPlayer,
    tableRows,
    createCurriculumSession,
    getCrossDomainScenario,
});

export function createWorkspaceSecondaryTabs({
    problem,
    pid,
    isSysDesign,
    isPattern,
    getLocale,
    localized,
    viewSignal,
    live,
    tx,
    onRelabel,
    onDispose,
}) {
    let blueprint = null;

    const tabArchContent = el('div', {
        class: 'cn-left-tab-pane',
        id: 'cn-left-panel-arch',
        role: 'tabpanel',
        'aria-labelledby': 'cn-left-tab-arch',
        hidden: true,
    });
    if (isPattern && problem.designPattern) {
        blueprint = createPatternBlueprint(problem, getLocale);
        tabArchContent.append(blueprint);
        onDispose(() => {
            blueprint?.dispose?.();
            blueprint = null;
        });
    } else if (isSysDesign && problem.systemDesign) {
        const sd = problem.systemDesign;
        const waves = Array.isArray(sd.publicWaves) ? sd.publicWaves : [];
        const wavesHeading = tx(el('h3'), 'Đợt tải công khai (Public Waves)', 'Public Traffic Waves');
        const allowedHeading = tx(el('h3'), 'Linh kiện được phép', 'Allowed Components');
        tabArchContent.append(
            el('h2', { text: sd.worldTitle || 'System Design Blueprint' }),
            el('p', { class: 'cn-copy', text: sd.scenarioBrief || '' }),
            wavesHeading,
            el('div', { class: 'cn-sd-waves' }, waves.map((w) => {
                const waveMeta = el('p', { class: 'cn-result-meta' });
                onRelabel(() => {
                    waveMeta.textContent = `${w.rps} ${t('RPS', 'RPS')} · ${t('Tĩnh', 'Static')} ${Math.round((w.staticRatio ?? 0) * 100)}% · ${t('Đọc', 'Read')} ${Math.round((w.readRatio ?? 0.85) * 100)}%${w.aiRatio ? ` · ${t('AI', 'AI')} ${Math.round(w.aiRatio * 100)}%` : ''}`;
                });
                return el('div', { class: 'cn-sample' }, [
                    el('strong', { text: w.title || w.id || 'Wave' }),
                    waveMeta,
                ]);
            })),
            allowedHeading,
            tags((sd.allowedComponents || []).map((c) => (typeof c === 'string' ? c : c.type || c.id))),
        );
    } else {
        const executionHeading = tx(el('h2'), 'Đặc tả thực thi', 'Execution Contract');
        const executionMeta = el('p', { class: 'cn-result-meta' });
        onRelabel(() => {
            executionMeta.textContent = `${t('Chế độ:', 'Mode:')} ${MODE_LABELS[problem.mode] || problem.mode} · ${t('Môi trường:', 'Runtimes:')} ${problem.runtimes.map((r) => RUNTIME_LABELS[r] || r).join(', ')}`;
        });
        tabArchContent.append(
            executionHeading,
            executionMeta,
            problem.limits
                ? pre(problem.limits)
                : tx(el('p', { class: 'cn-result-meta' }), 'Giới hạn mặc định.', 'Standard limits.'),
        );
    }

    const tabEditorialContent = el('div', {
        class: 'cn-left-tab-pane',
        id: 'cn-left-panel-editorial',
        role: 'tabpanel',
        'aria-labelledby': 'cn-left-tab-editorial',
        hidden: true,
    });
    if (problem.editorial && (problem.editorial.vi || problem.editorial.en)) {
        const editorialMarkdown = el('div', { class: 'cn-editorial-markdown' });
        onRelabel(() => {
            editorialMarkdown.replaceChildren(markdown(localized(problem.editorial)));
        });
        tabEditorialContent.append(
            tx(el('h2'), 'Phân tích & Lời giải tham khảo', 'Editorial & Approach'),
            editorialMarkdown,
        );
    } else if (isPattern && problem.designPattern?.tradeoffs) {
        tabEditorialContent.append(
            tx(el('h2'), 'Hướng dẫn kiến trúc mẫu', 'Pattern Guidance'),
            el('p', { class: 'cn-copy', text: localized(problem.designPattern.tradeoffs.whenToUse) }),
        );
    } else if (isSysDesign && problem.systemDesign) {
        tabEditorialContent.append(
            tx(el('h2'), 'Chiến lược đạt Gold Budget', 'Gold Budget Strategy'),
            el('p', { class: 'cn-copy', text: problem.systemDesign.scenarioBrief || '' }),
        );
    } else {
        const editorialEmpty = empty('', '');
        const [editorialTitle, editorialDesc] = editorialEmpty.children;
        tx(editorialTitle, 'Chưa mở khóa Editorial', 'Editorial unavailable');
        tx(editorialDesc, 'Hãy phân tích ràng buộc và kiểm tra với Run/Submit trước.', 'Analyze constraints and test with Run/Submit before.');
        tabEditorialContent.append(editorialEmpty);
    }

    const tabHistoryContent = el('div', {
        class: 'cn-left-tab-pane',
        id: 'cn-left-panel-history',
        role: 'tabpanel',
        'aria-labelledby': 'cn-left-tab-history',
        hidden: true,
    });
    let historyLoaded = false;
    let inlineHistoryData = null;

    function renderInlineHistory() {
        if (!clientState.session?.user) {
            tabHistoryContent.replaceChildren(empty(t('Đăng nhập để xem lịch sử', 'Sign in to view history'), ''));
            return;
        }
        if (!inlineHistoryData) {
            tabHistoryContent.replaceChildren(el('p', { class: 'cn-result-meta', text: t('Đang tải…', 'Loading…') }));
            return;
        }
        if (!inlineHistoryData.length) {
            tabHistoryContent.replaceChildren(empty(t('Chưa có bài nộp cho bài này', 'No submissions yet'), ''));
            return;
        }
        tabHistoryContent.replaceChildren(
            showTable(
                [t('Môi trường', 'Runtime'), t('Chạy/Nộp', 'Run/Submit'), t('Kết quả', 'Verdict')],
                inlineHistoryData.slice(0, 10).map((r) =>
                    el('tr', {}, [
                        el('td', { text: RUNTIME_LABELS[r.runtimeId] || r.runtimeId }),
                        el('td', { text: r.purpose === 'run' ? t('Run', 'Run') : t('Submit', 'Submit') }),
                        el('td', {}, [recordBadge(r)]),
                    ]),
                ),
            ),
            el('div', { class: 'cn-inline-history-link' }, [
                el('a', {
                    href: `${base}/history?problemId=${pid}`,
                    class: 'cn-button small',
                    text: t('Mở toàn bộ lịch sử →', 'Open full history →'),
                }),
            ]),
        );
    }

    async function loadInlineHistory() {
        if (!live()) return;
        if (!clientState.session?.user) {
            historyLoaded = false;
            renderInlineHistory();
            return;
        }
        tabHistoryContent.replaceChildren(el('p', { class: 'cn-result-meta', text: t('Đang tải…', 'Loading…') }));
        try {
            const data = await api(`/submissions?problemId=${pid}`, undefined, { signal: viewSignal });
            if (!live()) return;
            if (clientState.sessionInvalid) {
                historyLoaded = false;
                inlineHistoryData = null;
                tabHistoryContent.replaceChildren(el('p', { class: 'cn-result-meta', text: errorMessage({ code: 'SESSION_CHANGED' }) }));
                return;
            }
            inlineHistoryData = normalizeSubmissionList(data, { problemId: pid }).items;
            historyLoaded = true;
            renderInlineHistory();
        } catch (e) {
            if (!live()) return;
            inlineHistoryData = null;
            historyLoaded = false;
            tabHistoryContent.replaceChildren(
                el('div', { class: 'cn-inline-history-error' }, [
                    el('p', { class: 'cn-result-meta', text: errorMessage(e) }),
                    button(t('Thử lại', 'Retry'), () => { loadInlineHistory().catch(() => {}); }),
                ]),
            );
        }
    }

    return {
        tabArchContent,
        tabEditorialContent,
        tabHistoryContent,
        renderInlineHistory,
        loadInlineHistory,
        isHistoryLoaded: () => historyLoaded,
        hasInlineHistoryData: () => Boolean(inlineHistoryData),
        invalidateHistory: () => { historyLoaded = false; },
        refreshBlueprint: () => blueprint?.refresh?.(),
        pillarModules: WORKSPACE_PILLAR_MODULES,
    };
}
