// Phase 02 / BUG-UI-20 — safe Markdown renderer for OJ statements.
//
// Contract (unchanged by the Phase 2 upgrade):
// - output is built exclusively with el()/textContent — no HTML string sink,
//   so the static oracle in tests/web/no-dynamic-innerhtml.test.mjs stays green;
// - links only accept https:// and get rel="noopener noreferrer" target="_blank";
// - nothing from the input ever becomes markup: emphasis, headings, lists,
//   quotes and rules are recognised, but their payload is always text;
// - dom.mjs re-exports markdown + MARKDOWN_ALLOWED, so existing call sites keep
//   importing from `core/ui/dom.mjs` with the exact same names.
//
// Phase 2 additions (BUG-UI-20): `*italic*` / `_italic_` that never fire inside
// identifiers such as `snake_case` or inside inline code, ordered lists
// (`<ol class="cn-md-list">` alongside the bullet `<ul class="cn-md-list">`),
// merged `>` blockquotes, `---`/`***` rules, semantic heading tags
// (h2/h3/h4) that keep the cn-md-h1..cn-md-h4 class ladder, and a per-fence
// copy button (`cn-copy-code`) with a guarded clipboard write.
import { t } from '../i18n/i18n.mjs';
import { el } from './element.mjs';

/** Fenced-block copy affordance: label reverts after this delay. */
const COPY_RESET_MS = 1200;
const LIST_CLASS = 'cn-md-list';
const COPY_CLASS = 'cn-copy-code';
/** `#` → h2 … `###`/`####` → h4; the cn-md-hN class ladder is independent of the tag. */
const HEADING_TAGS = { 1: 'h2', 2: 'h3', 3: 'h4', 4: 'h4' };

/**
 * Whitelist description for the markdown() renderer (consumed by the e2e worker).
 * Output is built exclusively with el()/textContent — no HTML string assignment.
 */
export const MARKDOWN_ALLOWED =
    'p, h2.cn-md-h1 / h3.cn-md-h2 / h4.cn-md-h3 / h4.cn-md-h4 (semantic heading level), ' +
    'ul.cn-md-list, ol.cn-md-list, li, blockquote, hr, strong, em, code, ' +
    'pre.cn-pre plus button.cn-copy-code (fenced code + guarded copy affordance), ' +
    'table.cn-table.cn-md-table (thead/tr/th[scope=col], tbody/tr/td), ' +
    'a[href^="https://"] with rel="noopener noreferrer" target="_blank"; ' +
    'forbidden: script, img, svg, iframe, on* attributes, non-https URLs (javascript: etc.)';

const WORD_CHAR = /[\p{L}\p{N}_]/u;

const isWordChar = (ch) => typeof ch === 'string' && ch.length > 0 && WORD_CHAR.test(ch);

/**
 * Locate a single-marker emphasis run (`*x*` / `_x_`) starting at `start`.
 *
 * The marker must not touch an identifier character on its outside edge, so
 * `snake_case_value`, `snake_*a*_value` and `a*b` stay literal text while a
 * standalone `_x_` / `*x*` still italicizes. Scans also stop at a backtick so
 * emphasis can never swallow an inline-code span.
 */
function emphasisAt(src, start) {
    const marker = src[start];
    const before = src[start - 1];
    const first = src[start + 1];
    if (isWordChar(before)) return null;
    if (first === undefined || first === ' ' || first === '\t' || first === marker) return null;
    if (marker === '*' && (before === '*' || first === '*')) return null; // `**` belongs to <strong>
    for (let i = start + 1; i < src.length; i += 1) {
        const ch = src[i];
        if (ch === '`') return null;
        if (ch !== marker) continue;
        const next = src[i + 1];
        if (i > start + 1 && src[i - 1] !== ' ' && !isWordChar(next) && next !== marker) {
            return { text: src.slice(start + 1, i), end: i + 1 };
        }
        return null;
    }
    return null;
}

/** Render one line of inline markdown (emphasis, code span, strong, https link). */
function inline(target, source) {
    const src = String(source ?? '');
    let plain = '';
    let i = 0;
    const flushPlain = () => {
        if (!plain) return;
        target.append(document.createTextNode(plain));
        plain = '';
    };
    while (i < src.length) {
        const ch = src[i];
        if (ch === '`') {
            const end = src.indexOf('`', i + 1);
            if (end > i + 1) {
                flushPlain();
                target.append(el('code', { text: src.slice(i + 1, end) }));
                i = end + 1;
                continue;
            }
        } else if (ch === '*' && src[i + 1] === '*') {
            const end = src.indexOf('**', i + 2);
            if (end > i + 2) {
                flushPlain();
                target.append(el('strong', { text: src.slice(i + 2, end) }));
                i = end + 2;
                continue;
            }
        } else if (ch === '[') {
            // https-only links; anything else (javascript:, http:, ...) stays literal text.
            const link = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/.exec(src.slice(i));
            if (link) {
                flushPlain();
                const anchor = el('a', { text: link[1] });
                anchor.setAttribute('href', link[2]);
                anchor.setAttribute('rel', 'noopener noreferrer');
                anchor.setAttribute('target', '_blank');
                target.append(anchor);
                i += link[0].length;
                continue;
            }
        } else if (ch === '*' || ch === '_') {
            const emphasis = emphasisAt(src, i);
            if (emphasis) {
                flushPlain();
                target.append(el('em', { text: emphasis.text }));
                i = emphasis.end;
                continue;
            }
        }
        plain += ch;
        i += 1;
    }
    flushPlain();
    return target;
}

/** Best-effort fallback when the clipboard is unavailable: select the block text. */
function selectBlockText(node) {
    try {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        if (typeof document.createRange !== 'function' || typeof window.getSelection !== 'function') return;
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        if (!selection) return;
        selection.removeAllRanges();
        selection.addRange(range);
    } catch {
        // selection is a nicety; a copy affordance must never throw into the view
    }
}

/**
 * Fenced code block: verbatim <pre class="cn-pre"> plus a self-contained copy
 * button. The button owns its label and its single reset timer (cleared on a
 * second click and never shared), and every clipboard touch is guarded so a
 * missing/denied clipboard degrades to a text selection instead of an error.
 */
function codeBlock(source) {
    const preNode = el('pre', { class: 'cn-pre', text: source });
    const button = el('button', {
        type: 'button',
        class: COPY_CLASS,
        'aria-label': t('Sao chép khối mã', 'Copy code block'),
        text: t('Sao chép', 'Copy'),
    });
    let resetTimer = null;
    const onCopy = () => {
        if (resetTimer !== null) {
            clearTimeout(resetTimer);
            resetTimer = null;
            button.textContent = t('Sao chép', 'Copy');
        }
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : null;
        if (!clipboard || typeof clipboard.writeText !== 'function') {
            selectBlockText(preNode);
            return;
        }
        const confirm = () => {
            button.textContent = t('Đã sao chép', 'Copied');
            if (resetTimer !== null) clearTimeout(resetTimer);
            resetTimer = setTimeout(() => {
                resetTimer = null;
                button.textContent = t('Sao chép', 'Copy');
            }, COPY_RESET_MS);
        };
        try {
            const written = clipboard.writeText(source);
            if (written && typeof written.then === 'function') written.then(confirm, () => selectBlockText(preNode));
            else confirm();
        } catch {
            selectBlockText(preNode);
        }
    };
    // Fake DOMs in unit tests may not expose listeners: guard instead of crash.
    if (typeof button.addEventListener === 'function') button.addEventListener('click', onCopy);
    return [preNode, button];
}

export function markdown(text) {
    const container = el('div', { class: 'cn-copy cn-markdown' });
    let paragraph = [];
    let quote = [];
    let list = null; // { ordered, node } — the list currently collecting items
    let fence = null;
    let tableLines = null;
    const parseRow = (line) =>
        line
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => cell.trim());
    const isSeparator = (cells) => cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
    const flushTable = () => {
        if (!tableLines) return;
        const rows = tableLines.map(parseRow);
        tableLines = null;
        if (!rows.length) return;
        const [header, ...rest] = rows;
        const body = rest.length && isSeparator(rest[0]) ? rest.slice(1) : rest;
        container.append(
            el('div', { class: 'cn-table-wrap' }, [
                el('table', { class: 'cn-table cn-md-table' }, [
                    el('thead', {}, [
                        el(
                            'tr',
                            {},
                            header.map((cell) => inline(el('th', { scope: 'col' }), cell)),
                        ),
                    ]),
                    el(
                        'tbody',
                        {},
                        body.map((cells) => el('tr', {}, cells.map((cell) => inline(el('td'), cell)))),
                    ),
                ]),
            ]),
        );
    };
    const flushParagraph = () => {
        if (!paragraph.length) return;
        container.append(inline(el('p'), paragraph.join(' ')));
        paragraph = [];
    };
    const flushQuote = () => {
        if (!quote.length) return;
        container.append(el('blockquote', {}, [inline(el('p'), quote.join(' '))]));
        quote = [];
    };
    const closeList = () => {
        list = null;
    };
    const flush = () => {
        flushTable();
        flushParagraph();
        flushQuote();
        closeList();
    };
    const listItem = (ordered, content) => {
        flushParagraph();
        flushQuote();
        if (!list || list.ordered !== ordered) {
            list = { ordered, node: el(ordered ? 'ol' : 'ul', { class: LIST_CLASS }) };
            container.append(list.node);
        }
        list.node.append(inline(el('li'), content));
    };
    for (const line of String(text || '').split('\n')) {
        if (line.trim().startsWith('```')) {
            flush();
            if (fence !== null) {
                container.append(...codeBlock(fence.join('\n')));
                fence = null;
            } else {
                fence = [];
            }
            continue;
        }
        if (fence !== null) {
            fence.push(line);
            continue;
        }
        if (line.trim().startsWith('|')) {
            flushParagraph();
            flushQuote();
            closeList();
            tableLines = tableLines || [];
            tableLines.push(line);
            continue;
        }
        flushTable();
        const heading = /^(#{1,4})\s+(.+)$/.exec(line);
        if (heading) {
            flush();
            const level = heading[1].length;
            container.append(inline(el(HEADING_TAGS[level], { class: `cn-md-h${level}` }), heading[2]));
            continue;
        }
        if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
            flush();
            container.append(el('hr'));
            continue;
        }
        const orderedItem = /^\s*\d+[.)]\s+(.+)$/.exec(line);
        if (orderedItem) {
            listItem(true, orderedItem[1]);
            continue;
        }
        const bulletItem = /^\s*[-*+]\s+(.+)$/.exec(line);
        if (bulletItem) {
            listItem(false, bulletItem[1]);
            continue;
        }
        const quoted = /^\s*>\s?(.*)$/.exec(line);
        if (quoted) {
            flushParagraph();
            closeList();
            quote.push(quoted[1]);
            continue;
        }
        if (!line.trim()) {
            flush();
            continue;
        }
        closeList();
        flushQuote();
        paragraph.push(line);
    }
    flush();
    if (fence !== null) container.append(...codeBlock(fence.join('\n')));
    return container;
}
