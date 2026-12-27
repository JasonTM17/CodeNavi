/**
 * Phase 62 / Phase 63 — Public SQL comparison mismatch view and draft dialect switcher.
 *
 * Renders ONLY data present in the public view-model (never receives hidden tables).
 * All untrusted text goes through textContent. Detail toggles are native <button> elements
 * so Tab focus and Enter/Space activation work natively. Dialect <select> switching mutates
 * only client-side draft state — it never runs a query or discards another dialect's buffer.
 */

import {
    buildSqlComparisonExplanation,
    createDialectDraftState,
    updateDraftBuffer,
    switchDraftDialect,
    getActiveDraftBuffer,
    formatPublicCell,
} from '../domain/sql-learning/comparison-explanation.mjs';

function makeEl(doc, tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null) continue;
        if (key === 'text') node.textContent = String(value);
        else if (key === 'className') node.className = String(value);
        else if (key === 'hidden') node.hidden = Boolean(value);
        else if (key === 'value') node.value = String(value);
        else node.setAttribute(key, String(value));
    }
    for (const child of children) {
        if (child) node.append(child);
    }
    return node;
}

function dialectOptionLabel(d) {
    return d === 'postgresql' ? 'PostgreSQL (postgresql)' : 'MySQL (mysql)';
}

export function mountSqlComparisonView(container, options = {}) {
    if (!container || typeof container.ownerDocument?.createElement !== 'function') {
        throw new TypeError('SQL_COMPARISON_CONTAINER_REQUIRED');
    }
    const doc = container.ownerDocument;
    const draftOptions = options.draft ?? {};
    let draftState = createDialectDraftState({
        lessonId: draftOptions.lessonId ?? 'lesson-draft',
        supportedDialects: draftOptions.supportedDialects ?? ['postgresql', 'mysql'],
        initialDialect: draftOptions.initialDialect ?? 'postgresql',
        initialDrafts: draftOptions.initialDrafts ?? {},
    });

    let comparisonInput = options.comparisonInput ?? { dialect: 'postgresql', expected: null, actual: null, comparison: { mode: 'bag' } };
    let viewModel = options.viewModel ?? buildSqlComparisonExplanation(comparisonInput);
    let activeFilter = 'ALL';

    const root = makeEl(doc, 'section', {
        className: 'sql-comparison-view',
        'data-testid': 'sql-comparison-view',
        'data-dialect-profile': viewModel.dialectProfileId,
    });

    // --- Draft dialect switch bar ---
    const draftSection = makeEl(doc, 'section', { className: 'sql-draft-panel', 'data-testid': 'sql-draft-panel' });
    const dialectSelect = makeEl(doc, 'select', { id: 'sql-dialect-select', 'data-testid': 'sql-dialect-select', 'aria-label': 'Dialect cho bản nháp SQL' });
    for (const d of draftState.supportedDialects) {
        dialectSelect.append(makeEl(doc, 'option', { value: d, text: dialectOptionLabel(d) }));
    }
    const activeDialectLabel = makeEl(doc, 'span', { 'data-testid': 'active-dialect-label', text: draftState.activeDialect });
    const draftStatus = makeEl(doc, 'span', { 'data-testid': 'draft-status' });
    const draftTextarea = makeEl(doc, 'textarea', {
        id: 'sql-draft-textarea',
        'data-testid': 'sql-draft-textarea',
        rows: '7',
        'aria-label': 'SQL đang nháp',
    });

    const syncCurrentBufferFromTextarea = () => {
        draftState = updateDraftBuffer(draftState, {
            dialect: draftState.activeDialect,
            text: draftTextarea.value,
            selectionStart: draftTextarea.selectionStart,
            selectionEnd: draftTextarea.selectionEnd,
        });
    };

    const renderDraftControls = () => {
        selectSyncOptions();
        dialectSelect.value = draftState.activeDialect;
        activeDialectLabel.textContent = draftState.activeDialect;
        activeDialectLabel.setAttribute('data-active-dialect', draftState.activeDialect);
        draftStatus.textContent = `implicitExecutions=${draftState.implicitExecutions};switchCount=${draftState.switchCount}`;
        draftStatus.setAttribute('data-implicit-executions', String(draftState.implicitExecutions));
        draftStatus.setAttribute('data-switch-count', String(draftState.switchCount));
        draftStatus.setAttribute('data-last-error', draftState.lastError ?? '');
        root.setAttribute('data-active-dialect', draftState.activeDialect);
        root.setAttribute('data-implicit-executions', String(draftState.implicitExecutions));
    };

    const selectSyncOptions = () => {
        const existing = new Set([...dialectSelect.options].map((o) => o.value));
        for (const d of draftState.supportedDialects) {
            if (!existing.has(d)) dialectSelect.append(makeEl(doc, 'option', { value: d, text: dialectOptionLabel(d) }));
        }
    };

    const syncTextareaFromBuffer = (restoreSelection = true) => {
        const buf = getActiveDraftBuffer(draftState);
        draftTextarea.value = buf.text;
        if (restoreSelection) {
            const start = Math.max(0, Math.min(buf.text.length, buf.selectionStart));
            const end = Math.max(start, Math.min(buf.text.length, buf.selectionEnd));
            try {
                draftTextarea.setSelectionRange(start, end);
            } catch {
                // Selection restoration best-effort for input types that restrict it (textarea supports it).
            }
        }
    };

    draftTextarea.addEventListener('input', () => {
        syncCurrentBufferFromTextarea();
        renderDraftControls();
    });
    draftTextarea.addEventListener('blur', () => {
        syncCurrentBufferFromTextarea();
    });
    draftTextarea.addEventListener('select', () => {
        syncCurrentBufferFromTextarea();
    });
    dialectSelect.addEventListener('change', () => {
        switchDraftTo(dialectSelect.value);
    });

    function switchDraftTo(nextDialect) {
        syncCurrentBufferFromTextarea();
        draftState = switchDraftDialect(draftState, nextDialect);
        dialectSelect.value = draftState.activeDialect;
        syncTextareaFromBuffer(true);
        renderDraftControls();
        return draftState;
    }

    renderDraftControls();
    syncTextareaFromBuffer(true);
    draftSection.append(
        makeEl(doc, 'label', { for: 'sql-dialect-select', text: 'Dialect nháp: ' }),
        dialectSelect,
        activeDialectLabel,
        draftStatus,
        draftTextarea,
    );

    // --- Comparison summary + detail ---
    const comparisonSection = makeEl(doc, 'section', { className: 'sql-mismatch-panel', 'data-testid': 'sql-mismatch-panel' });
    root.append(draftSection, comparisonSection);
    container.replaceChildren(root);

    function renderMismatchItems(listEl) {
        listEl.replaceChildren();
        viewModel.mismatches.forEach((item, idx) => {
            if (activeFilter !== 'ALL' && item.reasonCode !== activeFilter) return;
            const detailId = `sql-mismatch-detail-${idx}`;
            const detail = makeEl(doc, 'div', { id: detailId, 'data-testid': 'sql-row-detail', hidden: true }, [
                makeEl(doc, 'p', { 'data-testid': 'mismatch-item-reason', text: item.reasonCode }),
                makeEl(doc, 'p', { 'data-testid': 'mismatch-item-message-vi', text: item.messageVi }),
                makeEl(doc, 'p', { 'data-testid': 'mismatch-item-message-en', text: item.messageEn }),
                makeEl(doc, 'p', {
                    'data-testid': 'mismatch-cell-values',
                    text: item.expectedCell !== null || item.actualCell !== null
                        ? `kỳ vọng: ${formatPublicCell(item.expectedCell)} | thực tế: ${formatPublicCell(item.actualCell)}`
                        : '',
                }),
            ]);
            const locationLabel = item.expectedRowIndex !== null && item.expectedRowIndex !== undefined
                ? `dòng công khai #${item.expectedRowIndex}${item.columnIndex !== null ? `, cột #${item.columnIndex}` : ''}`
                : item.actualRowIndex !== null && item.actualRowIndex !== undefined
                    ? `dòng thực tế công khai #${item.actualRowIndex}${item.columnIndex !== null ? `, cột #${item.columnIndex}` : ''}`
                    : 'mức schema/bảng';
            const toggle = makeEl(doc, 'button', {
                type: 'button',
                'data-testid': 'sql-row-detail-toggle',
                'data-reason-code': item.reasonCode,
                'aria-expanded': 'false',
                'aria-controls': detailId,
                text: `${item.reasonCode} · ${locationLabel}`,
            });
            toggle.addEventListener('click', () => {
                const expanded = toggle.getAttribute('aria-expanded') === 'true';
                toggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
                detail.hidden = expanded;
            });
            listEl.append(makeEl(doc, 'li', { className: 'sql-mismatch-item', 'data-reason-code': item.reasonCode }, [toggle, detail]));
        });
    }

    function renderPublicTable(testId, columns, rows) {
        const table = makeEl(doc, 'table', { 'data-testid': testId, className: 'sql-public-table' });
        const thead = makeEl(doc, 'thead');
        const headRow = makeEl(doc, 'tr');
        for (const col of columns) headRow.append(makeEl(doc, 'th', { text: col?.name ?? '' }));
        thead.append(headRow);
        const tbody = makeEl(doc, 'tbody');
        rows.forEach((row, rowIndex) => {
            const tr = makeEl(doc, 'tr', { 'data-public-row-index': String(rowIndex), 'data-row-index': String(rowIndex) });
            row.forEach((cell, colIndex) => {
                tr.append(makeEl(doc, 'td', {
                    'data-public-row-index': String(rowIndex),
                    'data-public-col-index': String(colIndex),
                    text: formatPublicCell(cell),
                }));
            });
            tbody.append(tr);
        });
        table.append(thead, tbody);
        return table;
    }

    function renderComparison() {
        comparisonSection.replaceChildren();
        root.setAttribute('data-dialect-profile', viewModel.dialectProfileId);

        const rules = viewModel.dialectProfile;
        const profileBadge = makeEl(doc, 'div', {
            'data-testid': 'comparison-dialect-profile',
            'data-dialect-profile': viewModel.dialectProfileId,
            text: `${rules.displayName} (profile=${viewModel.dialectProfileId}, dialect=${rules.manifestDialect})`,
        });
        const verdictEl = makeEl(doc, 'div', { 'data-testid': 'comparison-verdict', text: viewModel.verdict ?? 'NONE' });
        const reasonEl = makeEl(doc, 'div', { 'data-testid': 'comparison-reason-code', text: viewModel.comparisonReasonCode ?? 'NONE' });
        const categoryEl = makeEl(doc, 'div', { 'data-testid': 'comparison-category', text: viewModel.mismatchCategory ?? 'NONE' });
        const primaryReasonEl = makeEl(doc, 'div', { 'data-testid': 'primary-reason-code', text: viewModel.primaryReasonCode });
        const msgVi = makeEl(doc, 'p', { 'data-testid': 'comparison-message-vi', text: viewModel.messageVi });
        const msgEn = makeEl(doc, 'p', { 'data-testid': 'comparison-message-en', text: viewModel.messageEn });
        const rulesEl = makeEl(doc, 'div', {
            'data-testid': 'dialect-rules-summary',
            'data-collation': rules.collationRules.slotDatabaseCollation,
            'data-order-mode': rules.orderRules.mode,
            'data-decimal-precision': String(rules.decimalRules.contextPrecision),
            text: `Kiểu cột & Decimal(prec=${rules.decimalRules.contextPrecision}): ${rules.decimalRules.floatToleranceRule} NULL khác '' và 0. ${rules.collationRules.collationNoteVi}`,
        });
        const guideLink = makeEl(doc, 'a', { href: viewModel.guideHref, 'data-testid': 'comparison-guide-link', text: 'Hướng dẫn đối chiếu kết quả SQL' });
        comparisonSection.append(profileBadge, verdictEl, reasonEl, categoryEl, primaryReasonEl, msgVi, msgEn, rulesEl, guideLink);

        if (!viewModel.hasPublicComparison) {
            comparisonSection.append(makeEl(doc, 'p', {
                'data-testid': 'public-rows-withheld-notice',
                text: viewModel.hiddenRowsWithheld
                    ? 'Bảng dữ liệu riêng đã bị ẩn; không hiển thị giá trị hay chỉ số dòng riêng.'
                    : 'Không có bảng công khai để hiển thị cho trạng thái lỗi này.',
            }));
            return;
        }

        const filterSelect = makeEl(doc, 'select', { id: 'sql-mismatch-filter', 'data-testid': 'sql-mismatch-filter', 'aria-label': 'Lọc loại sai lệch' });
        filterSelect.append(makeEl(doc, 'option', { value: 'ALL', text: 'Tất cả loại sai lệch' }));
        for (const [code, count] of Object.entries(viewModel.mismatchTypeCounts).sort(([a], [b]) => a.localeCompare(b))) {
            filterSelect.append(makeEl(doc, 'option', { value: code, text: `${code} (${count})` }));
        }
        filterSelect.value = activeFilter;
        const listEl = makeEl(doc, 'ol', { 'data-testid': 'mismatch-items' });
        filterSelect.addEventListener('change', () => {
            activeFilter = filterSelect.value;
            renderMismatchItems(listEl);
        });

        const countsList = makeEl(doc, 'ul', { 'data-testid': 'mismatch-type-counts' });
        for (const [code, count] of Object.entries(viewModel.mismatchTypeCounts).sort(([a], [b]) => a.localeCompare(b))) {
            countsList.append(makeEl(doc, 'li', {
                'data-testid': 'mismatch-count',
                'data-reason-code': code,
                'data-count': String(count),
                text: `${code}: ${count}`,
            }));
        }

        renderMismatchItems(listEl);
        comparisonSection.append(
            makeEl(doc, 'label', { for: 'sql-mismatch-filter', text: 'Lọc loại sai lệch: ' }),
            filterSelect,
            countsList,
            listEl,
            makeEl(doc, 'h3', { text: 'Bảng kỳ vọng (công khai)' }),
            renderPublicTable('public-expected-table', viewModel.publicColumns, viewModel.publicExpectedRows),
            makeEl(doc, 'h3', { text: 'Bảng thực tế (công khai)' }),
            renderPublicTable('public-actual-table', viewModel.publicActualColumns, viewModel.publicActualRows),
        );
    }

    renderComparison();

    return {
        root,
        getViewModel: () => viewModel,
        getDraftState: () => draftState,
        switchDialect: (nextDialect) => switchDraftTo(nextDialect),
        setComparisonInput: (nextInput) => {
            comparisonInput = nextInput;
            viewModel = buildSqlComparisonExplanation(comparisonInput);
            activeFilter = 'ALL';
            renderComparison();
            return viewModel;
        },
        setViewModel: (nextVm) => {
            viewModel = nextVm;
            activeFilter = 'ALL';
            renderComparison();
            return viewModel;
        },
        destroy: () => root.remove(),
    };
}
