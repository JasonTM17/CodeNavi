/**
 * Phase 01 / BUG-UI-20 — markdown() lives in its own module.
 *
 * Oracles:
 *  1. `markdown` / `MARKDOWN_ALLOWED` resolve to the very same values from
 *     `core/ui/markdown.mjs` and the re-exporting `core/ui/dom.mjs`;
 *  2. `el` / `svgEl` / `SVG_NS` still resolve from `core/ui/dom.mjs`;
 *  3. a representative OJ sample still renders the safe `.cn-copy.cn-markdown`
 *     tree (headings, list, strong, code, fence, https-only link);
 *  4. no HTML-string sink and no import cycle back to dom.mjs.
 *
 * Offline and dependency-free: a tiny fake DOM covers the builders.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const UI_DIR = join(ROOT, 'apps/web/src/core/ui');
const readUi = (name) => readFileSync(join(UI_DIR, name), 'utf8');

class FakeText {
    constructor(value) {
        this.nodeType = 3;
        this.nodeName = '#text';
        this.textContent = String(value);
        this.children = [];
    }
}

class FakeElement {
    constructor(tag, ns = null) {
        this.nodeType = 1;
        this.nodeName = String(tag).toUpperCase();
        this.tagName = String(tag).toUpperCase();
        this.namespaceURI = ns;
        this.attributes = new Map();
        this.children = [];
        this.className = '';
        this.textContent = '';
        this.scope = '';
    }

    setAttribute(key, value) {
        this.attributes.set(String(key), String(value));
        if (key === 'class') this.className = String(value);
    }

    getAttribute(key) {
        return this.attributes.has(key) ? this.attributes.get(key) : null;
    }

    append(...nodes) {
        for (const node of nodes) {
            if (node === null || node === undefined) continue;
            this.children.push(node);
        }
    }

    replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
    }

    focus() {
        this.focused = true;
    }
}

function makeFakeDom() {
    const doc = {
        createElement: (tag) => new FakeElement(tag),
        createElementNS: (ns, tag) => new FakeElement(tag, ns),
        createTextNode: (value) => new FakeText(value),
    };
    doc.body = doc.createElement('body');
    doc.documentElement = doc.createElement('html');
    return doc;
}

const withDocument = (fn) => {
    const previous = globalThis.document;
    globalThis.document = makeFakeDom();
    try {
        return fn();
    } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
};

const find = (root, predicate, out = []) => {
    for (const child of root.children || []) {
        if (child && child.nodeType === 1) {
            if (predicate(child)) out.push(child);
            find(child, predicate, out);
        }
    }
    return out;
};

const byClass = (root, token) =>
    find(root, (node) => String(node.className || '').split(' ').includes(token));

const textOf = (node) =>
    node.nodeType === 3
        ? node.textContent
        : `${node.textContent || ''}${(node.children || []).map(textOf).join('')}`;

const SAMPLE = [
    '# Tiêu đề lớn',
    '',
    '## Mục con',
    '',
    'Đoạn văn có **in đậm**, `inline_code` và [tài liệu](https://example.com/spec).',
    '',
    '- mục một',
    '- mục hai',
    '',
    '```py',
    'def solve():',
    '    return 1',
    '```',
].join('\n');

test('markdown + MARKDOWN_ALLOWED are the same bindings through markdown.mjs and dom.mjs', async () => {
    const fromDedicated = await import('../../apps/web/src/core/ui/markdown.mjs');
    const fromDom = await import('../../apps/web/src/core/ui/dom.mjs');
    assert.equal(typeof fromDedicated.markdown, 'function', 'markdown.mjs exports markdown()');
    assert.equal(fromDom.markdown, fromDedicated.markdown, 'dom.mjs re-exports the same markdown()');
    assert.equal(
        fromDom.MARKDOWN_ALLOWED,
        fromDedicated.MARKDOWN_ALLOWED,
        'dom.mjs re-exports the same MARKDOWN_ALLOWED whitelist',
    );
    assert.deepEqual(
        Object.keys(fromDedicated).sort(),
        ['MARKDOWN_ALLOWED', 'markdown'],
        'markdown.mjs exports exactly the renderer and its whitelist',
    );
});

test('el, svgEl and SVG_NS still resolve from dom.mjs (import compatibility)', async () => {
    const fromDom = await import('../../apps/web/src/core/ui/dom.mjs');
    const fromElement = await import('../../apps/web/src/core/ui/element.mjs');
    assert.equal(typeof fromDom.el, 'function', 'dom.mjs keeps el()');
    assert.equal(typeof fromDom.svgEl, 'function', 'dom.mjs keeps svgEl()');
    assert.equal(fromDom.SVG_NS, 'http://www.w3.org/2000/svg', 'dom.mjs keeps SVG_NS');
    assert.equal(fromDom.el, fromElement.el, 'one el() binding, re-exported');
    assert.equal(fromDom.svgEl, fromElement.svgEl, 'one svgEl() binding, re-exported');
    assert.equal(fromDom.SVG_NS, fromElement.SVG_NS, 'one SVG_NS constant');
    assert.equal(typeof fromDom.markdown, 'function', 'mixed import from dom.mjs still works');
});

test('a representative markdown sample still renders the safe tree', async () => {
    const { markdown } = await import('../../apps/web/src/core/ui/markdown.mjs');
    withDocument(() => {
        const root = markdown(SAMPLE);
        assert.deepEqual(
            String(root.className).split(' '),
            ['cn-copy', 'cn-markdown'],
            'root keeps .cn-copy.cn-markdown',
        );

        const heading1 = byClass(root, 'cn-md-h1');
        assert.equal(heading1.length, 1, 'level-1 heading rendered as h2.cn-md-h1');
        assert.equal(heading1[0].tagName, 'H2', 'Phase 2 gives each heading its semantic level');
        assert.equal(textOf(heading1[0]), 'Tiêu đề lớn');

        const heading2 = byClass(root, 'cn-md-h2');
        assert.equal(heading2.length, 1, 'level-2 heading rendered');
        assert.equal(textOf(heading2[0]), 'Mục con');

        const paragraphs = find(root, (node) => node.tagName === 'P');
        assert.ok(paragraphs.length >= 1, 'paragraph text rendered');
        assert.ok(textOf(paragraphs[0]).includes('Đoạn văn có in đậm'), 'plain run preserved');

        const strong = find(root, (node) => node.tagName === 'STRONG');
        assert.equal(strong.length, 1);
        assert.equal(textOf(strong[0]), 'in đậm');

        const inlineCode = find(root, (node) => node.tagName === 'CODE');
        assert.equal(inlineCode.length, 1);
        assert.equal(textOf(inlineCode[0]), 'inline_code');

        const anchors = find(root, (node) => node.tagName === 'A');
        assert.equal(anchors.length, 1, 'the https link renders as an anchor');
        assert.equal(anchors[0].getAttribute('href'), 'https://example.com/spec');
        assert.equal(anchors[0].getAttribute('rel'), 'noopener noreferrer');
        assert.equal(anchors[0].getAttribute('target'), '_blank');
        assert.equal(textOf(anchors[0]), 'tài liệu');

        const lists = find(root, (node) => node.tagName === 'UL');
        assert.equal(lists.length, 1, 'single list wrapper');
        assert.equal(find(lists[0], (node) => node.tagName === 'LI').length, 2, 'both bullets rendered');

        const fences = byClass(root, 'cn-pre');
        assert.equal(fences.length, 1, 'fenced block renders as .cn-pre');
        assert.equal(textOf(fences[0]), 'def solve():\n    return 1', 'fence body kept verbatim');
    });
});

test('non-https links never become anchors', async () => {
    const { markdown } = await import('../../apps/web/src/core/ui/markdown.mjs');
    withDocument(() => {
        const root = markdown('[bấm](javascript:alert(1)) và [http](http://insecure.example)');
        assert.equal(find(root, (node) => node.tagName === 'A').length, 0, 'no anchor for unsafe schemes');
        const paragraphs = find(root, (node) => node.tagName === 'P');
        assert.ok(textOf(paragraphs[0]).includes('javascript:alert(1)'), 'unsafe URL stays literal text');
    });
});

test('markdown.mjs is a dom.mjs-free leaf consumer (cycle + sink guard)', () => {
    const source = readUi('markdown.mjs').replace(/\r\n/g, '\n');
    assert.equal(
        /from\s*'\.\/dom\.mjs'/.test(source),
        false,
        'markdown.mjs must not import dom.mjs (dom.mjs re-exports markdown, so that edge would be a cycle)',
    );
    assert.equal(/from\s*'\.\.\/ui\/dom\.mjs'/.test(source), false, 'no indirect dom.mjs import either');
    assert.ok(source.includes("from './element.mjs'"), 'markdown.mjs builds with el() from element.mjs');
    for (const sink of ['.innerHTML', '.outerHTML', '.insertAdjacentHTML', 'srcdoc']) {
        assert.equal(source.includes(sink), false, `markdown.mjs must not use ${sink}`);
    }

    const element = readUi('element.mjs').replace(/\r\n/g, '\n');
    const elementCode = element
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
    assert.equal(elementCode.includes('import'), false, 'element.mjs imports nothing (import-free leaf)');
    assert.equal(elementCode.includes('from '), false, 'element.mjs has no re-export edge either');

    const dom = readUi('dom.mjs').replace(/\r\n/g, '\n');
    assert.ok(dom.includes("export { markdown, MARKDOWN_ALLOWED } from './markdown.mjs';"), 'dom.mjs re-exports markdown');
    assert.ok(dom.includes("export { el, svgEl, SVG_NS } from './element.mjs';"), 'dom.mjs re-exports the builders');
    assert.equal(dom.includes('export function markdown'), false, 'markdown() left dom.mjs');
    for (const sink of ['.innerHTML', '.outerHTML', '.insertAdjacentHTML']) {
        assert.equal(dom.includes(sink), false, `dom.mjs must not regress to ${sink}`);
    }
});
