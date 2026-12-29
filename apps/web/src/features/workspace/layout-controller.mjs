import { el, button, storage as defaultStorage } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { createSplitPane } from '../../components/split-pane.mjs';
import { clampInt } from './workspace-utils.mjs';

const CONSOLE_SPLIT_KEY = 'codenavi.consoleSplit';

/**
 * Workspace layout controller: owns left tabs, vertical console split/collapse,
 * console tabs, mobile pane switching, and horizontal split pane lifecycle.
 * All owned listeners are torn down idempotently through one AbortController.
 */
export function createWorkspaceLayoutController({
    isSysDesign,
    supportsCustom,
    problem,
    showArchTab = Boolean(isSysDesign || problem?.designPattern),
    tabProblemContent,
    tabArchContent,
    tabEditorialContent,
    tabHistoryContent,
    runKind,
    customPanel,
    resultBox,
    resultStatus,
    quickSampleButtons,
    loadSampleIntoCustom,
    onHistoryTabActivated = () => {},
    onAvailabilityChange = () => {},
    onEditorLayout = () => {},
    tx,
    attrTx,
    onRelabel,
    storageRef = defaultStorage,
    createSplitPaneFn = createSplitPane,
}) {
    const listenerController = new AbortController();
    const { signal } = listenerController;
    let disposed = false;
    let split = null;

    // ---------------------------------------------------------------- Left tabs
    const leftTabsMeta = [
        { id: 'problem', label: () => t('Đề bài', 'Problem'), pane: tabProblemContent },
        showArchTab
            ? { id: 'arch', label: () => t('Kiến trúc / UML', 'Architecture / UML'), pane: tabArchContent }
            : null,
        { id: 'editorial', label: () => t('Lời giải', 'Editorial'), pane: tabEditorialContent },
        { id: 'history', label: () => t('Lịch sử', 'History'), pane: tabHistoryContent },
    ].filter(Boolean);
    if (!showArchTab && tabArchContent) {
        tabArchContent.hidden = true;
    }
    let activeLeftTab = 'problem';
    const leftTabButtons = new Map();
    const leftTabBar = attrTx(
        el('div', { class: 'cn-left-tabs', role: 'tablist' }),
        'aria-label',
        'Nội dung bài tập',
        'Problem content',
    );
    function activateLeftTab(id, { focus = false } = {}) {
        activeLeftTab = id;
        for (const m of leftTabsMeta) {
            const on = m.id === activeLeftTab;
            m.pane.hidden = !on;
            const b = leftTabButtons.get(m.id);
            if (!b) continue;
            b.classList.toggle('active', on);
            b.setAttribute('aria-selected', String(on));
            b.setAttribute('tabindex', on ? '0' : '-1');
        }
        if (activeLeftTab === 'history') onHistoryTabActivated();
        if (focus) leftTabButtons.get(activeLeftTab)?.focus();
    }
    function onLeftTabKeydown(event, index) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        let next = index;
        if (event.key === 'ArrowLeft') next = (index - 1 + leftTabsMeta.length) % leftTabsMeta.length;
        else if (event.key === 'ArrowRight') next = (index + 1) % leftTabsMeta.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = leftTabsMeta.length - 1;
        activateLeftTab(leftTabsMeta[next].id, { focus: true });
    }
    for (const [index, item] of leftTabsMeta.entries()) {
        const btn = el('button', {
            type: 'button',
            role: 'tab',
            id: `cn-left-tab-${item.id}`,
            class: `cn-left-tab${item.id === activeLeftTab ? ' active' : ''}`,
            'aria-selected': String(item.id === activeLeftTab),
            'aria-controls': item.pane.id,
            tabindex: item.id === activeLeftTab ? '0' : '-1',
            'data-left-tab': item.id,
            'data-action': 'switch-left-tab',
            text: item.label(),
            onclick: () => activateLeftTab(item.id),
            onkeydown: (event) => onLeftTabKeydown(event, index),
        });
        onRelabel(() => {
            btn.textContent = item.label();
        });
        leftTabButtons.set(item.id, btn);
        leftTabBar.append(btn);
    }

    const statement = el('article', { class: 'cn-statement' }, [
        leftTabBar,
        tabProblemContent,
        showArchTab ? tabArchContent : null,
        tabEditorialContent,
        tabHistoryContent,
    ].filter(Boolean));

    // -------------------------------------------------------------- Console split
    const defaultConsoleSplitPct = supportsCustom ? 42 : 30;
    let consoleSplitPct = clampInt(storageRef.get(CONSOLE_SPLIT_KEY), 22, 68, defaultConsoleSplitPct);
    let consoleCollapsed = false;
    let activeConsoleTab = 'result';
    const consoleEl = el('div', { class: 'cn-console' });
    const consoleSep = !isSysDesign
        ? el(
              'div',
              {
                  class: 'cn-console-separator',
                  role: 'separator',
                  tabindex: '0',
                  'aria-orientation': 'horizontal',
                  'aria-valuemin': '22',
                  'aria-valuemax': '68',
                  'aria-valuenow': String(consoleSplitPct),
              },
              [el('div', { class: 'cn-console-grip' })],
          )
        : null;
    if (consoleSep) {
        attrTx(
            consoleSep,
            'aria-label',
            'Kéo hoặc dùng phím mũi tên lên/xuống để đổi chiều cao bảng kết quả',
            'Drag or use up/down arrow keys to resize the console panel',
        );
    }
    const consoleToggleBtn = !isSysDesign
        ? el('button', {
              type: 'button',
              class: 'cn-button small ghost cn-console-toggle',
              'aria-expanded': 'true',
              onclick: () => {
                  consoleCollapsed = !consoleCollapsed;
                  applyConsoleHeight();
                  onEditorLayout();
              },
          })
        : null;
    if (consoleToggleBtn) {
        onRelabel(() => {
            consoleToggleBtn.textContent = consoleCollapsed
                ? t('▲ Mở kết quả', '▲ Expand console')
                : t('▼ Thu gọn', '▼ Collapse');
            consoleToggleBtn.setAttribute(
                'aria-label',
                consoleCollapsed
                    ? t('Mở rộng bảng kết quả', 'Expand console panel')
                    : t('Thu gọn bảng kết quả để tối đa hóa trình soạn thảo', 'Collapse console to maximize editor'),
            );
        });
    }
    function applyConsoleHeight() {
        if (isSysDesign) return;
        consoleEl.classList.toggle('is-collapsed', consoleCollapsed);
        consoleEl.style.flex = consoleCollapsed ? '0 0 auto' : `0 1 ${consoleSplitPct}%`;
        if (consoleSep) {
            consoleSep.hidden = consoleCollapsed;
            consoleSep.setAttribute('aria-valuenow', String(consoleSplitPct));
        }
        if (consoleToggleBtn) {
            consoleToggleBtn.setAttribute('aria-expanded', String(!consoleCollapsed));
            consoleToggleBtn.textContent = consoleCollapsed
                ? t('▲ Mở kết quả', '▲ Expand console')
                : t('▼ Thu gọn', '▼ Collapse');
        }
    }

    let consoleTabTestcase = null;
    let consoleTabResult = null;
    const quickSampleBar =
        supportsCustom && Array.isArray(problem.samples) && problem.samples.length > 0
            ? el(
                  'div',
                  { id: 'cn-console-samples', class: 'cn-sample-quick', hidden: true },
                  problem.samples.map((s, i) => {
                      const b = el('button', {
                          type: 'button',
                          class: 'cn-sample-quick-btn',
                          'aria-pressed': 'false',
                          onclick: () => loadSampleIntoCustom(s, i),
                      });
                      tx(b, `Ví dụ ${i + 1}`, `Case ${i + 1}`);
                      quickSampleButtons.push(b);
                      return b;
                  }),
              )
            : null;

    function syncConsoleTabs() {
        if (!supportsCustom) return;
        const testcaseActive = activeConsoleTab === 'testcase';
        const resultActive = activeConsoleTab === 'result';
        consoleTabTestcase?.classList.toggle('active', testcaseActive);
        consoleTabResult?.classList.toggle('active', resultActive);
        consoleTabTestcase?.setAttribute('aria-selected', String(testcaseActive));
        consoleTabResult?.setAttribute('aria-selected', String(resultActive));
        if (consoleTabTestcase) consoleTabTestcase.setAttribute('tabindex', testcaseActive ? '0' : '-1');
        if (consoleTabResult) consoleTabResult.setAttribute('tabindex', resultActive ? '0' : '-1');
        const showCustom = testcaseActive && runKind.value === 'custom';
        if (quickSampleBar) quickSampleBar.hidden = !showCustom;
        customPanel.hidden = !showCustom;
        resultBox.hidden = !resultActive;
    }

    function activateConsoleTab(tab, { focus = false } = {}) {
        activeConsoleTab = tab;
        if (tab === 'testcase') runKind.value = 'custom';
        syncConsoleTabs();
        onAvailabilityChange();
        if (focus) (tab === 'testcase' ? consoleTabTestcase : consoleTabResult)?.focus();
    }
    function onConsoleTabKeydown(event, index) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        let next = index;
        if (event.key === 'ArrowLeft') next = (index - 1 + 2) % 2;
        else if (event.key === 'ArrowRight') next = (index + 1) % 2;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = 1;
        activateConsoleTab(next === 0 ? 'testcase' : 'result', { focus: true });
    }
    consoleTabTestcase = supportsCustom
        ? el('button', {
              type: 'button',
              role: 'tab',
              id: 'cn-console-tab-testcase',
              class: 'cn-console-tab',
              'aria-controls': 'cn-console-testcase cn-console-samples',
              'aria-selected': 'false',
              tabindex: '-1',
              onclick: () => activateConsoleTab('testcase'),
              onkeydown: (event) => onConsoleTabKeydown(event, 0),
          })
        : null;
    if (consoleTabTestcase) tx(consoleTabTestcase, 'Testcase', 'Testcase');
    consoleTabResult = supportsCustom
        ? el('button', {
              type: 'button',
              role: 'tab',
              id: 'cn-console-tab-result',
              class: 'cn-console-tab active',
              'aria-controls': 'cn-console-result',
              'aria-selected': 'true',
              tabindex: '0',
              onclick: () => activateConsoleTab('result'),
              onkeydown: (event) => onConsoleTabKeydown(event, 1),
          })
        : null;
    if (consoleTabResult) tx(consoleTabResult, 'Kết quả', 'Test Result');
    syncConsoleTabs();

    const consoleTabsEl = supportsCustom
        ? attrTx(
              el('div', { class: 'cn-console-tabs', role: 'tablist' }, [
                  consoleTabTestcase,
                  consoleTabResult,
              ]),
              'aria-label',
              'Bảng điều khiển',
              'Console',
          )
        : null;
    const consoleHead = supportsCustom
        ? el('div', { class: 'cn-console-head' }, [
              consoleTabsEl,
              el('div', { class: 'cn-run-input-select' }, [runKind]),
          ])
        : null;
    consoleEl.append(
        ...[
            consoleHead,
            quickSampleBar,
            supportsCustom ? customPanel : null,
            resultBox,
            resultStatus,
        ].filter(Boolean),
    );

    let editorColumnRef = null;
    let panelsRef = null;
    let tabStatement = null;
    let tabEditor = null;
    let mobileTabs = null;

    function setMobilePanel(panel) {
        if (!panelsRef || !tabStatement || !tabEditor) return;
        panelsRef.dataset.panel = panel;
        const statementOn = panel !== 'editor';
        tabStatement.classList.toggle('active', statementOn);
        tabEditor.classList.toggle('active', !statementOn);
        tabStatement.setAttribute('aria-selected', String(statementOn));
        tabEditor.setAttribute('aria-selected', String(!statementOn));
        tabStatement.setAttribute('tabindex', statementOn ? '0' : '-1');
        tabEditor.setAttribute('tabindex', statementOn ? '-1' : '0');
        if (!statementOn) onEditorLayout();
    }

    function attachWorkspacePanels(editorColumn) {
        editorColumnRef = editorColumn;
        if (!isSysDesign) applyConsoleHeight();
        if (consoleSep) {
            let draggingConsole = false;
            const onMove = (ev) => {
                if (!draggingConsole) return;
                const rect = editorColumnRef.getBoundingClientRect();
                if (rect.height <= 120) return;
                const pct = Math.round(((rect.bottom - ev.clientY) / rect.height) * 100);
                consoleSplitPct = Math.min(68, Math.max(22, pct));
                applyConsoleHeight();
                onEditorLayout();
            };
            const onUp = () => {
                if (!draggingConsole) return;
                draggingConsole = false;
                storageRef.set(CONSOLE_SPLIT_KEY, String(consoleSplitPct));
            };
            consoleSep.addEventListener(
                'pointerdown',
                (ev) => {
                    draggingConsole = true;
                    consoleSep.setPointerCapture?.(ev.pointerId);
                    ev.preventDefault();
                },
                { signal },
            );
            consoleSep.addEventListener('pointermove', onMove, { signal });
            consoleSep.addEventListener('pointerup', onUp, { signal });
            consoleSep.addEventListener('pointercancel', onUp, { signal });
            const applyKeySplit = (next) => {
                consoleSplitPct = Math.min(68, Math.max(22, next));
                applyConsoleHeight();
                storageRef.set(CONSOLE_SPLIT_KEY, String(consoleSplitPct));
                onEditorLayout();
            };
            consoleSep.addEventListener(
                'keydown',
                (ev) => {
                    const step = ev.shiftKey ? 8 : 3;
                    if (ev.key === 'ArrowUp') {
                        applyKeySplit(consoleSplitPct + step);
                        ev.preventDefault();
                    } else if (ev.key === 'ArrowDown') {
                        applyKeySplit(consoleSplitPct - step);
                        ev.preventDefault();
                    } else if (ev.key === 'Home') {
                        applyKeySplit(22);
                        ev.preventDefault();
                    } else if (ev.key === 'End') {
                        applyKeySplit(68);
                        ev.preventDefault();
                    }
                },
                { signal },
            );
            consoleSep.addEventListener(
                'dblclick',
                () => {
                    consoleSplitPct = defaultConsoleSplitPct;
                    applyConsoleHeight();
                    storageRef.set(CONSOLE_SPLIT_KEY, String(consoleSplitPct));
                    onEditorLayout();
                },
                { signal },
            );
        }

        statement.id = 'cn-panel-statement';
        editorColumn.id = 'cn-panel-editor';
        panelsRef = el(
            'div',
            { class: `cn-workspace${isSysDesign ? ' sysdesign' : ''}`, 'data-panel': 'statement' },
            [statement, editorColumn],
        );

        tabStatement = button('', () => setMobilePanel('statement'));
        tabStatement.setAttribute('role', 'tab');
        tabStatement.id = 'cn-mobile-tab-statement';
        tabStatement.setAttribute('aria-selected', 'true');
        tabStatement.setAttribute('aria-controls', 'cn-panel-statement');
        tabStatement.setAttribute('tabindex', '0');
        tx(tabStatement, 'Nội dung', 'Content');
        tabEditor = button('', () => setMobilePanel('editor'));
        tabEditor.setAttribute('role', 'tab');
        tabEditor.id = 'cn-mobile-tab-editor';
        tabEditor.setAttribute('aria-selected', 'false');
        tabEditor.setAttribute('aria-controls', 'cn-panel-editor');
        tabEditor.setAttribute('tabindex', '-1');
        if (!statement.hasAttribute('role')) statement.setAttribute('role', 'tabpanel');
        if (!statement.hasAttribute('aria-labelledby')) statement.setAttribute('aria-labelledby', tabStatement.id);
        if (!editorColumn.hasAttribute('role')) editorColumn.setAttribute('role', 'tabpanel');
        if (!editorColumn.hasAttribute('aria-labelledby')) editorColumn.setAttribute('aria-labelledby', tabEditor.id);
        onRelabel(() => {
            tabEditor.textContent = isSysDesign
                ? t('Sơ đồ kiến trúc', 'Architecture Canvas')
                : t('Trình soạn', 'Editor');
        });
        mobileTabs = attrTx(
            el(
                'div',
                {
                    class: 'cn-mobile-tabs',
                    role: 'tablist',
                    onkeydown: (event) => {
                        if (event.altKey || event.ctrlKey || event.metaKey) return;
                        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                        const currentOn = panelsRef.dataset.panel === 'editor' ? 1 : 0;
                        let next = currentOn;
                        if (event.key === 'ArrowLeft') next = (currentOn - 1 + 2) % 2;
                        else if (event.key === 'ArrowRight') next = (currentOn + 1) % 2;
                        else if (event.key === 'Home') next = 0;
                        else if (event.key === 'End') next = 1;
                        event.preventDefault();
                        setMobilePanel(next === 0 ? 'statement' : 'editor');
                        (next === 0 ? tabStatement : tabEditor).focus();
                    },
                },
                [tabStatement, tabEditor],
            ),
            'aria-label',
            'Chuyển khung làm việc',
            'Switch workspace pane',
        );
        return { panels: panelsRef, mobileTabs };
    }

    function mountSplitPane() {
        if (!panelsRef || !editorColumnRef) return null;
        if (split) return split;
        split = createSplitPaneFn({
            container: panelsRef,
            first: statement,
            second: editorColumnRef,
            defaultRatio: isSysDesign ? 0.25 : 0.42,
            ...(isSysDesign ? { storageKey: 'codenavi.split.sysdesign' } : {}),
            onRatio: () => onEditorLayout(),
        });
        return split;
    }

    function showConsoleResult() {
        if (consoleCollapsed) {
            consoleCollapsed = false;
            applyConsoleHeight();
        }
        activeConsoleTab = 'result';
        syncConsoleTabs();
    }

    function setConsoleTabFromRunKind() {
        if (runKind.value === 'custom') activeConsoleTab = 'testcase';
        else if (activeConsoleTab === 'testcase') activeConsoleTab = 'result';
        syncConsoleTabs();
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        try {
            listenerController.abort();
        } catch {}
        try {
            split?.dispose?.();
        } catch (e) {
            console.error(e);
        }
        split = null;
    }

    return {
        statement,
        leftTabButtons,
        consoleEl,
        consoleSep,
        consoleToggleBtn,
        activateLeftTab,
        activateConsoleTab,
        syncConsoleTabs,
        applyConsoleHeight,
        setConsoleTabFromRunKind,
        showConsoleResult,
        setMobilePanel,
        attachWorkspacePanels,
        mountSplitPane,
        refreshSplit: () => split?.refresh?.(),
        getActiveLeftTab: () => activeLeftTab,
        getActiveConsoleTab: () => activeConsoleTab,
        getPanels: () => panelsRef,
        getConsoleSplitPct: () => consoleSplitPct,
        isConsoleCollapsed: () => consoleCollapsed,
        dispose,
    };
}
