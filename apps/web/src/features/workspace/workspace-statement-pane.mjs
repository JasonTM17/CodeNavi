/**
 * Workspace problem statement pane: LeetCode-style identity block (title,
 * difficulty, solved state, topic tags, bookmark slot), metadata spec strip,
 * description, constraints as compact monospaced bullets, SQL schema, and
 * sample blocks with copy / load-into-custom actions.
 * The identity block scrolls with the statement so the 48px IDE bar above it
 * never has to ellipsize a long localized title (BUG-UI-16).
 * Split from ./workspace-view.mjs (P10 / OVL-07).
 */
import { stringifyJson } from '../../core/state/state.mjs';
import { el, pre, markdown, toast, difficulty } from '../../core/ui/dom.mjs';
import { t, getLocale, MODE_LABELS } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { buildWorkspaceSpecStrip } from './workspace-metadata.mjs';
import {
    formatSqlSampleExpectedText,
    formatSqlSampleInputText,
    renderSqlSampleExpected,
    renderSqlSampleInput,
    renderSqlSchemaSection,
} from './sql-sample-view.mjs';

const SQL_CONSTRAINTS_VI =
    'Một truy vấn chỉ đọc; tối đa 65.536 byte mã SQL, 10.000 dòng kết quả và 4 MiB output. Giá trị integer có thể vượt 2^53; giữ độ chính xác decimal. Tuân theo kiểu và tên cột đã mô tả.';
const SQL_CONSTRAINTS_EN =
    'Single read-only query; up to 65,536 bytes of SQL, 10,000 result rows, and 4 MiB output. Integer values may exceed 2^53; preserve decimal precision. Match the described column names and types.';

export function formatCompactSampleValue(value, depth = 0) {
    if (typeof value === 'string') return value;
    if (value === null || typeof value !== 'object') return stringifyJson(value, 0);
    const singleLine = stringifyJson(value, 0);
    if (singleLine.length <= 64) return singleLine;
    const indent = '  '.repeat(depth);
    const childIndent = '  '.repeat(depth + 1);
    if (Array.isArray(value)) {
        const items = value.map((item) => `${childIndent}${formatCompactSampleValue(item, depth + 1)}`);
        return `[\n${items.join(',\n')}\n${indent}]`;
    }
    const entries = Object.entries(value).map(
        ([key, val]) => `${childIndent}${JSON.stringify(key)}: ${formatCompactSampleValue(val, depth + 1)}`,
    );
    return `{\n${entries.join(',\n')}\n${indent}}`;
}

/** Split a free-form constraints string into compact bullet lines. */
function constraintLines(text) {
    return String(text ?? '')
        .split(/\r?\n|•/)
        .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
        .filter(Boolean);
}

export function createWorkspaceStatementPane({
    problem,
    base,
    isSqlQuery,
    supportsCustom,
    getRuntime,
    localized,
    copyText,
    runKind,
    customInput,
    getLayout,
    getDraftSession,
    setAvailability,
    syncQuickSampleActive,
    tx,
    attrTx,
    onRelabel,
    onTagClick = null,
    bookmarkSlot = null,
}) {
    const sqlSampleRenderers = [];
    const renderAllSqlSamples = () => {
        for (const renderFn of sqlSampleRenderers) renderFn();
    };

    const problemDescriptionHeading = tx(el('h2'), 'Mô tả', 'Description');
    const statementMarkdown = el('div', { class: 'cn-problem-markdown' });
    onRelabel(() => {
        statementMarkdown.replaceChildren(markdown(localized(problem.statement)));
    });

    // Identity block: `1. Two Sum` + difficulty + solved state + topic tags.
    const statementTitle = el('h1', { class: 'cn-statement-title' });
    const syncTitle = () => {
        statementTitle.textContent = `${problem.problemId}. ${displayProblemTitle(problem.title)}`;
    };
    syncTitle();
    onRelabel(syncTitle);

    const difficultyPill = difficulty(problem.difficulty);
    onRelabel(() => {
        difficultyPill.textContent = {
            easy: t('Cơ bản', 'Easy'),
            medium: t('Trung bình', 'Medium'),
            hard: t('Nâng cao', 'Hard'),
        }[problem.difficulty] || problem.difficulty;
    });

    const statusProg = problem.progress || 'unattempted';
    const statusPill = statusProg === 'solved' || statusProg === 'attempted'
        ? el('span', { class: `cn-pill ${statusProg === 'solved' ? 'is-ok' : 'is-warn'}` })
        : null;
    const syncStatus = () => {
        if (statusPill) statusPill.textContent = statusProg === 'solved' ? t('✓ Đã giải', '✓ Solved') : t('◔ Đã thử', '◔ Attempted');
    };
    syncStatus();
    onRelabel(syncStatus);

    const tagRow = el('div', { class: 'cn-tags' });
    const syncTags = () => {
        const chips = [el('span', { class: 'cn-tag', text: MODE_LABELS[problem.mode] || problem.mode })];
        for (const tag of problem.tags || []) {
            if (!onTagClick) {
                chips.push(el('span', { class: 'cn-tag', text: tag }));
                continue;
            }
            const chip = el('button', { type: 'button', class: 'cn-tag', 'data-tag': tag, text: tag, onclick: () => onTagClick(tag) });
            attrTx(chip, 'aria-label', `Lọc bài theo chủ đề ${tag}`, `Filter problems by topic ${tag}`);
            chips.push(chip);
        }
        tagRow.replaceChildren(...chips);
    };
    onRelabel(syncTags);

    const statementMeta = el(
        'div',
        { class: 'cn-statement-meta' },
        [difficultyPill, statusPill, bookmarkSlot].filter(Boolean),
    );
    const statementHead = el('div', { class: 'cn-statement-head' }, [statementTitle, statementMeta, tagRow]);

    const specStripSlot = el('div', { class: 'cn-work-spec-host' });
    const syncSpecStrip = () => {
        specStripSlot.replaceChildren(
            buildWorkspaceSpecStrip({
                problem,
                modeLabel: MODE_LABELS[problem.mode] || problem.mode,
                historyHref: `${base}/history?problemId=${problem.problemId}`,
                t,
            }),
        );
    };
    onRelabel(syncSpecStrip);

    const tabProblemContent = el(
        'div',
        {
            class: 'cn-left-tab-pane',
            id: 'cn-left-panel-problem',
            role: 'tabpanel',
            'aria-labelledby': 'cn-left-tab-problem',
        },
        [
            statementHead,
            specStripSlot,
            problemDescriptionHeading,
            statementMarkdown,
        ],
    );

    if (problem.constraints) {
        const constraintsHeading = tx(el('h3'), 'Giới hạn', 'Constraints');
        const constraintsList = el('ul', { class: 'cn-copy' });
        const syncConstraints = () => {
            const text =
                getLocale() === 'en' && problem.constraints === SQL_CONSTRAINTS_VI
                    ? SQL_CONSTRAINTS_EN
                    : problem.constraints;
            constraintsList.replaceChildren(...constraintLines(text).map((line) => el('li', { text: line })));
        };
        syncConstraints();
        onRelabel(syncConstraints);
        tabProblemContent.append(constraintsHeading, constraintsList);
    }

    if (problem.sqlSchema) {
        const schemaHeading = tx(el('h3'), 'Lược đồ dữ liệu', 'Database schema');
        const schemaHost = el('div', { class: 'cn-sql-schema-host' });
        const syncSchema = () => {
            schemaHost.replaceChildren(renderSqlSchemaSection(problem.sqlSchema, { t }));
        };
        onRelabel(syncSchema);
        tabProblemContent.append(schemaHeading, schemaHost);
    }

    function formatSampleInput(sample) {
        const runtime = getRuntime();
        if (isSqlQuery) return formatSqlSampleInputText(sample?.input, runtime);
        return problem.mode === 'stdin_stdout'
            ? String(sample?.input ?? '')
            : stringifyJson(sample?.input ?? [], 2);
    }

    function formatSampleExpected(sample) {
        const runtime = getRuntime();
        if (isSqlQuery) return formatSqlSampleExpectedText(sample?.expected, runtime);
        return typeof sample?.expected === 'string'
            ? sample.expected
            : stringifyJson(sample?.expected ?? null, 2);
    }

    function loadSampleIntoCustom(sample, sampleIndex = -1) {
        if (!supportsCustom) return;
        const index =
            sampleIndex >= 0 ? sampleIndex : (Array.isArray(problem.samples) ? problem.samples.indexOf(sample) : -1);
        // BUG-UI-11: the run label comes from the layout controller's single
        // intent source, so this path must move the intent instead of writing the
        // transport flag behind its back (`runKind.value` alone left the button
        // saying "Chạy mẫu" while the request carried custom input).
        if (getLayout()?.setRunIntent) getLayout().setRunIntent({ mode: 'custom' });
        else runKind.value = 'custom';
        customInput.value = formatSampleInput(sample);
        syncQuickSampleActive(index);
        getLayout()?.activateConsoleTab('testcase');
        setAvailability();
        getDraftSession()?.flushCustomInput();
        if (window.matchMedia('(max-width: 740px)').matches) {
            getLayout()?.setMobilePanel('editor');
        }
        customInput.focus();
        toast(t('Đã nạp ví dụ vào dữ liệu tùy chọn', 'Loaded example into custom input'), {
            kind: 'success',
            timeout: 2200,
        });
    }

    (problem.samples || []).forEach((s, i) => {
        const sampleHeading = tx(el('h3'), `Ví dụ ${i + 1}`, `Example ${i + 1}`);
        const inputLabel = tx(el('strong'), 'Đầu vào', 'Input');
        const expectedLabel = tx(el('strong'), 'Kết quả', 'Expected');
        const copyInBtn = el('button', {
            type: 'button',
            class: 'cn-sample-btn',
            onclick: () => copyText(formatSampleInput(s), 'Đã chép đầu vào', 'Input copied'),
        });
        tx(copyInBtn, 'Sao chép', 'Copy');
        attrTx(
            copyInBtn,
            'aria-label',
            `Sao chép đầu vào ví dụ ${i + 1}`,
            `Copy input for example ${i + 1}`,
        );
        const copyOutBtn = el('button', {
            type: 'button',
            class: 'cn-sample-btn',
            onclick: () => copyText(formatSampleExpected(s), 'Đã chép kết quả mẫu', 'Expected output copied'),
        });
        tx(copyOutBtn, 'Sao chép', 'Copy');
        attrTx(
            copyOutBtn,
            'aria-label',
            `Sao chép kết quả mẫu ví dụ ${i + 1}`,
            `Copy expected output for example ${i + 1}`,
        );
        const useSampleBtn = supportsCustom
            ? el('button', {
                  type: 'button',
                  class: 'cn-sample-btn',
                  onclick: () => loadSampleIntoCustom(s, i),
              })
            : null;
        if (useSampleBtn) {
            tx(useSampleBtn, 'Dùng làm test tùy chọn', 'Use as custom input');
            attrTx(
                useSampleBtn,
                'aria-label',
                `Dùng ví dụ ${i + 1} làm dữ liệu tùy chọn`,
                `Use example ${i + 1} as custom input`,
            );
        }
        const inputNode = isSqlQuery
            ? el('div', { class: 'cn-sql-sample-host' })
            : pre(formatCompactSampleValue(s.input));
        const expectedNode = isSqlQuery
            ? el('div', { class: 'cn-sql-sample-host' })
            : pre(formatCompactSampleValue(s.expected));
        if (isSqlQuery) {
            const syncSqlSample = () => {
                const runtime = getRuntime();
                inputNode.replaceChildren(renderSqlSampleInput(s.input, { dialect: runtime, t }));
                expectedNode.replaceChildren(renderSqlSampleExpected(s.expected, { dialect: runtime, t }));
            };
            sqlSampleRenderers.push(syncSqlSample);
            onRelabel(syncSqlSample);
        }
        tabProblemContent.append(
            el('section', { class: 'cn-sample' }, [
                el('div', { class: 'cn-sample-head' }, [sampleHeading, useSampleBtn]),
                el('div', { class: 'cn-sample-block-head' }, [inputLabel, copyInBtn]),
                inputNode,
                el('div', { class: 'cn-sample-block-head' }, [expectedLabel, copyOutBtn]),
                expectedNode,
                s.explanation ? el('p', { class: 'cn-sample-explanation', text: s.explanation }) : null,
            ]),
        );
    });

    return {
        tabProblemContent,
        renderAllSqlSamples,
        loadSampleIntoCustom,
    };
}
