// Phase 01 / BUG-UI-20 — safe Markdown renderer, extracted from core/ui/dom.mjs.
//
// Contract (unchanged by this move):
// - output is built exclusively with el()/textContent — no HTML string sink,
//   so the static oracle in tests/web/no-dynamic-innerhtml.test.mjs stays green;
// - links only accept https:// and get rel="noopener noreferrer" target="_blank";
// - dom.mjs re-exports markdown + MARKDOWN_ALLOWED, so existing call sites keep
//   importing from `core/ui/dom.mjs` with the exact same names.
//
// Phase 2 upgrades the renderer (nested lists, inline emphasis, OJ notation).
import { el } from './element.mjs';

/**
 * String-only mirror of dom.mjs pre(): markdown code fences always join lines
 * into one string, so the '.cn-pre' markup stays byte-identical while the
 * module keeps a single dependency (element.mjs) and therefore no import cycle
 * back to dom.mjs.
 */
const pre = (value) => el('pre', { class: 'cn-pre', text: String(value) });

/**
 * Whitelist description for the markdown() renderer (consumed by the e2e worker).
 * Output is built exclusively with el()/textContent — no HTML string assignment.
 */
export const MARKDOWN_ALLOWED =
    'p, h3, ul, li, strong, code, pre, table.cn-table (thead/tr/th[scope=col], tbody/tr/td), ' +
    'a[href^="https://"] with rel="noopener noreferrer" target="_blank"; ' +
    'forbidden: script, img, svg, iframe, on* attributes, non-https URLs (javascript: etc.)';

export function markdown(text) {
    const container = el('div', { class: 'cn-copy cn-markdown' });
    const inline = (target, line) => {
        const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https:\/\/[^\s)]+\))/g;
        let offset = 0;
        for (const match of line.matchAll(pattern)) {
            target.append(document.createTextNode(line.slice(offset, match.index)));
            const token = match[0];
            if (token.startsWith('**')) {
                target.append(el('strong', { text: token.slice(2, -2) }));
            } else if (token.startsWith('`')) {
                target.append(el('code', { text: token.slice(1, -1) }));
            } else {
                // https-only links; anything else (javascript:, http:, ...) stays literal text.
                const link = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(token);
                const anchor = el('a', { text: link[1] });
                anchor.setAttribute('href', link[2]);
                anchor.setAttribute('rel', 'noopener noreferrer');
                anchor.setAttribute('target', '_blank');
                target.append(anchor);
            }
            offset = match.index + token.length;
        }
        target.append(document.createTextNode(line.slice(offset)));
        return target;
    };
    let paragraph = [];
    let code = null;
    let list = null;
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
    const flushText = () => {
        if (paragraph.length) {
            container.append(inline(el('p'), paragraph.join(' ')));
            paragraph = [];
        }
        list = null;
    };
    const flush = () => {
        flushTable();
        flushText();
    };
    for (const line of String(text || '').split('\n')) {
        if (line.trim().startsWith('```')) {
            flush();
            if (code !== null) {
                container.append(pre(code.join('\n')));
                code = null;
            } else {
                code = [];
            }
            continue;
        }
        if (code !== null) {
            code.push(line);
            continue;
        }
        if (line.trim().startsWith('|')) {
            flushText();
            tableLines = tableLines || [];
            tableLines.push(line);
            continue;
        }
        flushTable();
        const heading = /^(#{1,4})\s+(.+)$/.exec(line);
        if (heading) {
            flush();
            container.append(inline(el('h3', { class: `cn-md-h${heading[1].length}` }), heading[2]));
            continue;
        }
        const item = /^\s*[-*]\s+(.+)$/.exec(line);
        if (item) {
            if (paragraph.length) flush();
            if (!list) {
                list = el('ul');
                container.append(list);
            }
            list.append(inline(el('li'), item[1]));
            continue;
        }
        if (!line.trim()) {
            flush();
            continue;
        }
        if (list) list = null;
        paragraph.push(line);
    }
    flush();
    if (code !== null) container.append(pre(code.join('\n')));
    return container;
}
