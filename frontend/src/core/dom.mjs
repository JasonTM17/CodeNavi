import { stringifyJson } from './state.mjs';
import { t } from './i18n.mjs';

export const SVG_NS = 'http://www.w3.org/2000/svg';

export const storage = {
    get(key) {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    },
    set(key, value) {
        try {
            localStorage.setItem(key, value);
            return true;
        } catch {
            return false;
        }
    },
};

export function el(tag, props = {}, children = []) {
    const n = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === 'text') n.textContent = value;
        else if (key === 'class') n.className = value;
        else if (key.startsWith('on')) n.addEventListener(key.slice(2), value);
        else if (key in n && !key.startsWith('aria')) n[key] = value;
        else n.setAttribute(key, value);
    }
    n.append(...children.filter(Boolean));
    return n;
}

export function svgEl(tag, attrs = {}) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        n.setAttribute(k, String(v));
    }
    return n;
}

export const button = (text, action, primary = false) =>
    el('button', {
        type: 'button',
        class: `cn-button${primary ? ' primary' : ''}`,
        text,
        onclick: action,
    });

export const pre = (value) =>
    el('pre', {
        class: 'cn-pre',
        text: typeof value === 'string' ? value : stringifyJson(value, 2),
    });

export function select(options, value, label) {
    return el(
        'select',
        { class: 'cn-select', 'aria-label': label },
        options.map(([key, text]) => el('option', { value: key, text, selected: key === value })),
    );
}

export function empty(title, description) {
    return el('div', { class: 'cn-empty' }, [
        el('h2', { text: title }),
        el('p', { text: description }),
    ]);
}

export function tags(values) {
    return el(
        'div',
        { class: 'cn-tags' },
        values.map((x) => el('span', { class: 'cn-tag', text: x })),
    );
}

export function difficulty(v) {
    return el('span', {
        class: `cn-difficulty ${v}`,
        text:
            {
                easy: t('Cơ bản', 'Easy'),
                medium: t('Trung bình', 'Medium'),
                hard: t('Nâng cao', 'Hard'),
            }[v] || v,
    });
}

export function showTable(headers, rows, hiddenColumns = []) {
    return el('div', { class: 'cn-table-wrap' }, [
        el('table', { class: 'cn-table' }, [
            el('thead', {}, [
                el(
                    'tr',
                    {},
                    headers.map((h, i) =>
                        el('th', {
                            text: h,
                            scope: 'col',
                            class: hiddenColumns.includes(i) ? 'cn-desktop-only' : '',
                        }),
                    ),
                ),
            ]),
            el('tbody', {}, rows),
        ]),
    ]);
}

export function markdown(text) {
    const container = el('div', { class: 'cn-copy cn-markdown' });
    const inline = (target, line) => {
        const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
        let offset = 0;
        for (const match of line.matchAll(pattern)) {
            target.append(document.createTextNode(line.slice(offset, match.index)));
            const strong = match[0].startsWith('**');
            target.append(
                el(strong ? 'strong' : 'code', {
                    text: match[0].slice(strong ? 2 : 1, strong ? -2 : -1),
                }),
            );
            offset = match.index + match[0].length;
        }
        target.append(document.createTextNode(line.slice(offset)));
        return target;
    };
    let paragraph = [];
    let code = null;
    let list = null;
    const flush = () => {
        if (paragraph.length) {
            container.append(inline(el('p'), paragraph.join(' ')));
            paragraph = [];
        }
        list = null;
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
        const heading = /^#{1,4}\s+(.+)$/.exec(line);
        if (heading) {
            flush();
            container.append(inline(el('h3'), heading[1]));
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

export function notice(message, error = false) {
    const n = document.querySelector('#cn-notice');
    if (!n) return;
    n.hidden = !message;
    n.textContent = message;
    n.classList.toggle('error', error);
}
