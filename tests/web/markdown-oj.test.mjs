/**
 * Phase 02 / BUG-UI-20 — markdown() must render real OJ statements.
 *
 * Every feature below is a Phase 2 upgrade, so each assertion fails on the
 * pre-fix renderer (which had no italic / <ol> / <blockquote> / <hr> / copy
 * affordance and flattened every heading to <h3>).
 *
 * Oracles:
 *  1. inline emphasis never false-positives on identifiers or inline code;
 *  2. ordered lists keep item order and parse inline markdown per item;
 *  3. `>` lines merge into one blockquote with inline markdown inside;
 *  4. `---` renders an <hr> without swallowing the next paragraph;
 *  5. headings map to semantic tags h2/h3/h4 while keeping cn-md-h1..h4;
 *  6. fenced blocks keep text verbatim and own a guarded cn-copy-code button;
 *  7. the XSS contract is unchanged (no anchors for unsafe schemes, no markup
 *     from input text, no on* attribute can appear);
 *  8. the module stays a dom.mjs-free, innerHTML-free leaf with a stable
 *     export surface.
 *
 * Offline and dependency-free: a tiny fake DOM (with listeners + selection)
 * covers the builders.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const UI_DIR = join(ROOT, 'apps/web/src/core/ui');

let markdownModule = null;
const load = async () => {
    markdownModule = markdownModule || (await import('../../apps/web/src/core/ui/markdown.mjs'));
    return markdownModule;
};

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
        this.listeners = new Map();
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

    addEventListener(type, handler) {
        const list = this.listeners.get(type) || [];
        list.push(handler);
        this.listeners.set(type, list);
    }

    /** Test-only helper: dispatch a synthetic click through the stored listeners. */
    dispatch(type) {
        for (const handler of this.listeners.get(type) || []) handler({ type, target: this });
    }
}

function makeFakeDom({ selected = [] } = {}) {
    const doc = {
        createElement: (tag) => new FakeElement(tag),
        createElementNS: (ns, tag) => new FakeElement(tag, ns),
        createTextNode: (value) => new FakeText(value),
        createRange: () => ({
            selectedNode: null,
            selectNodeContents(node) {
                this.selectedNode = node;
                selected.push(node);
            },
        }),
    };
    doc.body = doc.createElement('body');
    doc.documentElement = doc.createElement('html');
    return doc;
}

/** Install fake globals; returns a restore handle that puts every one of them back. */
function installGlobals(values) {
    const saved = new Map();
    for (const [name, value] of Object.entries(values)) {
        saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        if (value === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    return () => {
        for (const [name, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    };
}

/** Capture setTimeout/clearTimeout so a 1.2 s revert can be asserted deterministically. */
function swapTimers(fn) {
    const scheduled = [];
    const cleared = [];
    const nativeSetTimeout = globalThis.setTimeout;
    const nativeClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = (callback, delay) => {
        scheduled.push({ callback, delay });
        return scheduled.length;
    };
    globalThis.clearTimeout = (id) => {
        cleared.push(id);
    };
    try {
        fn({ scheduled, cleared });
    } finally {
        globalThis.setTimeout = nativeSetTimeout;
        globalThis.clearTimeout = nativeClearTimeout;
    }
    return { scheduled, cleared };
}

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

const allAttributes = (root, out = []) => {
    for (const child of root.children || []) {
        if (!child || child.nodeType !== 1) continue;
        for (const key of child.attributes.keys()) out.push([child.tagName, key]);
        allAttributes(child, out);
    }
    return out;
};

/**
 * Render one statement under a fake DOM + fake clipboard; `act(root)` runs
 * while the fakes are still installed, so clicks exercise the same globals the
 * real renderer would see.
 */
const render = async (source, { clipboard, windowStub, selected = [], act } = {}) => {
    const { markdown } = await load();
    const doc = makeFakeDom({ selected });
    const globals = { document: doc };
    if (clipboard !== undefined) globals.navigator = clipboard === null ? {} : { clipboard };
    if (windowStub !== undefined) globals.window = windowStub;
    const restore = installGlobals(globals);
    try {
        const root = markdown(source);
        return act ? await act(root) : root;
    } finally {
        restore();
    }
};

test('inline emphasis: identifiers stay literal, `_x_` and `*x*` italicize, `**b**` bolds', async () => {
    const root = await render(
        'snake_case_value và snake_*a*_value rồi _x_ với *a* và **b** và `_y_` giữ nguyên.',
    );
    const emphasis = find(root, (node) => node.tagName === 'EM');
    const strong = find(root, (node) => node.tagName === 'STRONG');
    const code = find(root, (node) => node.tagName === 'CODE');
    const paragraphText = textOf(find(root, (node) => node.tagName === 'P')[0]);

    assert.deepEqual(
        emphasis.map((node) => textOf(node)),
        ['x', 'a'],
        'only the standalone `_x_` and `*a*` runs become <em>',
    );
    assert.equal(paragraphText.includes('snake_case_value'), true, 'snake_case_value survives verbatim');
    assert.equal(paragraphText.includes('snake_*a*_value'), true, 'markers glued to an identifier stay literal');
    assert.equal(strong.length, 1, '`**b**` still renders one <strong>');
    assert.equal(textOf(strong[0]), 'b');
    assert.equal(code.length, 1, '`_y_` inside inline code is a code span, not emphasis');
    assert.equal(textOf(code[0]), '_y_', 'inline code content keeps its underscores');
    assert.equal(paragraphText.includes('`'), false, 'code delimiters are consumed, not printed');
});

test('ordered lists render <ol class="cn-md-list"> with item order and per-item inline code', async () => {
    const root = await render('1. bước một\n2. dùng `arr[0]` để đọc\n3. bước ba');
    const lists = find(root, (node) => node.tagName === 'OL');
    assert.equal(lists.length, 1, 'numeric lines become an ordered list');
    assert.equal(lists[0].className, 'cn-md-list', 'ol keeps the shared list class');
    assert.equal(find(root, (node) => node.tagName === 'P').length, 0, 'no literal "1." paragraph is left behind');
    const items = find(lists[0], (node) => node.tagName === 'LI');
    assert.equal(items.length, 3, 'one <li> per numeric line');
    assert.deepEqual(items.map(textOf), ['bước một', 'dùng arr[0] để đọc', 'bước ba'], 'item order is preserved');
    const code = find(items[1], (node) => node.tagName === 'CODE');
    assert.equal(code.length, 1, 'inline code inside an ordered item is parsed');
    assert.equal(textOf(code[0]), 'arr[0]');
});

test('bullets still render <ul class="cn-md-list"> and never mix into an <ol>', async () => {
    const root = await render('- mục một\n- mục hai\n\n1. bước một\n2. bước hai');
    const bullets = find(root, (node) => node.tagName === 'UL');
    const ordered = find(root, (node) => node.tagName === 'OL');
    assert.equal(bullets.length, 1, 'bullet run keeps its own <ul>');
    assert.equal(bullets[0].className, 'cn-md-list', 'ul keeps the shared list class');
    assert.equal(find(bullets[0], (node) => node.tagName === 'LI').length, 2);
    assert.equal(ordered.length, 1, 'the numeric run gets a separate <ol>');
    assert.equal(find(ordered[0], (node) => node.tagName === 'LI').length, 2, 'ordered items do not leak into the <ul>');
});

test('consecutive `>` lines merge into one blockquote with inline markdown inside', async () => {
    const root = await render('> giới hạn **1 ≤ n ≤ 10**\n> bộ nhớ `64 MB`\n\nĐoạn sau.');
    const quotes = find(root, (node) => node.tagName === 'BLOCKQUOTE');
    assert.equal(quotes.length, 1, 'two adjacent quote lines share one <blockquote>');
    assert.equal(textOf(quotes[0]).includes('≤'), true, 'quote payload rendered inside');
    assert.equal(find(quotes[0], (node) => node.tagName === 'STRONG').length, 1, 'bold parsed inside the quote');
    assert.equal(find(quotes[0], (node) => node.tagName === 'CODE').length, 1, 'code span parsed inside the quote');
    const quoteParagraphs = find(quotes[0], (node) => node.tagName === 'P');
    const outside = find(root, (node) => node.tagName === 'P').filter((node) => !quoteParagraphs.includes(node));
    assert.equal(outside.length, 1, 'the following paragraph is separate from the quote');
    assert.equal(textOf(outside[0]), 'Đoạn sau.');
});

test('`---` renders an <hr> and does not eat the following paragraph', async () => {
    const root = await render('Trước đó.\n\n---\n\nSau đó.');
    const rules = find(root, (node) => node.tagName === 'HR');
    assert.equal(rules.length, 1, '--- on its own line becomes <hr>');
    const paragraphs = find(root, (node) => node.tagName === 'P');
    assert.deepEqual(paragraphs.map(textOf), ['Trước đó.', 'Sau đó.'], 'both paragraphs survive around the rule');
    assert.equal(textOf(root).includes('---'), false, 'the marker itself is not printed');
});

test('headings keep the cn-md-hN ladder but use semantic h2/h3/h4 tags', async () => {
    const root = await render('# Một\n## Hai\n### Ba\n#### Bốn');
    const headings = find(root, (node) => ['H2', 'H3', 'H4'].includes(node.tagName));
    assert.deepEqual(
        headings.map((node) => [node.tagName, node.className]),
        [
            ['H2', 'cn-md-h1'],
            ['H3', 'cn-md-h2'],
            ['H4', 'cn-md-h3'],
            ['H4', 'cn-md-h4'],
        ],
        'level 1 = h2, level 2 = h3, levels 3/4 = h4, class ladder unchanged',
    );
    assert.equal(find(root, (node) => node.tagName === 'H1').length, 0, 'no h1 inside a statement');
});

test('fenced block keeps text verbatim and exposes a working copy button', async () => {
    const { t } = await import('../../apps/web/src/core/i18n/i18n.mjs');
    const source = 'def solve(nums):\n    return nums[0]  # *không* in nghiêng';
    const written = [];
    const { root, button, scheduled, cleared } = await render(`\`\`\`py\n${source}\n\`\`\``, {
        clipboard: { writeText: (text) => { written.push(text); return undefined; } },
        act: (tree) => {
            const preNodes = byClass(tree, 'cn-pre');
            assert.equal(preNodes.length, 1, 'fence renders one .cn-pre');
            assert.equal(preNodes[0].textContent, source, 'fence body is preserved verbatim');
            assert.equal(textOf(preNodes[0]), source, 'no emphasis/code parsing inside a fence');

            const buttons = byClass(tree, 'cn-copy-code');
            assert.equal(buttons.length, 1, 'exactly one copy affordance per fence');
            const copyButton = buttons[0];
            assert.equal(copyButton.tagName, 'BUTTON');
            assert.equal(copyButton.getAttribute('type'), 'button', 'copy control never submits a form');
            assert.equal(
                copyButton.getAttribute('aria-label'),
                t('Sao chép khối mã', 'Copy code block'),
                'localized aria-label',
            );
            assert.equal(
                preNodes[0].children.some((child) => child === copyButton),
                false,
                'button is not inside the verbatim <pre>',
            );

            const timers = swapTimers(({ scheduled, cleared }) => {
                copyButton.dispatch('click');
                assert.equal(copyButton.textContent, t('Đã sao chép', 'Copied'), 'label flips to the confirmation');
                assert.equal(scheduled.length, 1, 'the revert is scheduled once');
                assert.equal(scheduled[0].delay, 1200, 'revert delay is ~1.2 s');
                copyButton.dispatch('click');
                assert.equal(cleared.length, 1, 'a second click clears the pending revert instead of stacking it');
                assert.equal(scheduled.length, 2, 'the second click schedules its own single revert');
            });
            return { root: tree, button: copyButton, ...timers };
        },
    });
    assert.deepEqual(written, [source, source], 'clipboard receives the block text verbatim');
    scheduled[scheduled.length - 1].callback();
    assert.equal(button.textContent, t('Sao chép', 'Copy'), 'label reverts after the timer fires');
    assert.equal(byClass(root, 'cn-md-list').length, 0, 'fence content never leaks into a list');
});

test('copy button degrades to a text selection when the clipboard is missing or rejects', async () => {
    const selected = [];
    const selectionStub = {
        ranges: [],
        removeAllRanges() { this.ranges = []; },
        addRange(range) { this.ranges.push(range); },
    };
    const source = 'SELECT 1;';

    await render(`\`\`\`sql\n${source}\n\`\`\``, {
        clipboard: null,
        windowStub: { getSelection: () => selectionStub },
        selected,
        act: (root) => {
            const button = byClass(root, 'cn-copy-code')[0];
            assert.doesNotThrow(() => button.dispatch('click'), 'missing clipboard never throws');
        },
    });
    assert.equal(selected.length, 1, 'the <pre> contents are selected as a fallback');
    assert.equal(selected[0].textContent, source, 'fallback selects the block text');

    await render(`\`\`\`sql\n${source}\n\`\`\``, {
        clipboard: { writeText: () => Promise.reject(new Error('denied')) },
        windowStub: { getSelection: () => selectionStub },
        selected,
        act: async (root) => {
            const button = byClass(root, 'cn-copy-code')[0];
            assert.doesNotThrow(() => button.dispatch('click'), 'a rejected clipboard write never throws');
            await new Promise((done) => setImmediate(done));
        },
    });
    assert.equal(selected.length, 2, 'the rejection path falls back to selecting the block');
});

test('fence inside a statement without a follow-up paragraph still closes', async () => {
    const root = await render('Mô tả:\n\n```\nplain\n```');
    assert.equal(byClass(root, 'cn-pre').length, 1, 'unclosed-at-EOF fence is flushed');
    assert.equal(textOf(byClass(root, 'cn-pre')[0]), 'plain');
});

test('XSS contract: unsafe schemes, raw tags and on* attributes never become markup', async () => {
    const root = await render(
        '[bấm](javascript:alert(1)) và <img src=x onerror=alert(1)> và [onclick=alert(1)](https://ok.example/spec)',
    );
    assert.equal(find(root, (node) => node.tagName === 'IMG').length, 0, 'raw <img> stays text, never a node');
    const anchors = find(root, (node) => node.tagName === 'A');
    assert.equal(anchors.length, 1, 'only the https link renders an anchor');
    assert.equal(anchors[0].getAttribute('href'), 'https://ok.example/spec');
    assert.equal(anchors[0].getAttribute('rel'), 'noopener noreferrer');
    assert.equal(anchors[0].getAttribute('target'), '_blank');
    const paragraphText = textOf(find(root, (node) => node.tagName === 'P')[0]);
    assert.equal(paragraphText.includes('javascript:alert(1)'), true, 'javascript: URL stays literal text');
    assert.equal(paragraphText.includes('<img src=x onerror=alert(1)>'), true, 'raw tag text is preserved as text');
    assert.equal(textOf(anchors[0]), 'onclick=alert(1)', 'link text stays a text payload');
    const attributes = allAttributes(root);
    assert.deepEqual(attributes.filter(([, key]) => key.toLowerCase().startsWith('on')), [], 'no on* attribute anywhere');
    assert.equal(attributes.some(([tag]) => tag === 'SCRIPT'), false, 'no script node');
});

test('module contract: stable exports, leaf imports, no string-HTML sink, <= 400 LOC', async () => {
    const source = readFileSync(join(UI_DIR, 'markdown.mjs'), 'utf8').replace(/\r\n/g, '\n');
    const fromModule = await load();
    assert.deepEqual(
        Object.keys(fromModule).sort(),
        ['MARKDOWN_ALLOWED', 'markdown'],
        'export surface is still markdown + MARKDOWN_ALLOWED',
    );
    const imports = [...source.matchAll(/from\s*'([^']+)'/g)].map((match) => match[1]);
    assert.deepEqual(imports.sort(), ['../i18n/i18n.mjs', './element.mjs'], 'only i18n + element may be imported');
    for (const sink of ['.innerHTML', '.outerHTML', '.insertAdjacentHTML', 'srcdoc', 'document.write', 'DOMParser']) {
        assert.equal(source.includes(sink), false, `markdown.mjs must not use ${sink}`);
    }
    assert.ok(source.split('\n').length <= 400, `markdown.mjs must stay <= 400 LOC (is ${source.split('\n').length})`);
    assert.ok(source.includes("'hr'"), 'hr is built with el()');
    assert.ok(source.includes("'blockquote'"), 'blockquote is built with el()');
    for (const token of ['hr', 'blockquote', 'ol.cn-md-list']) {
        assert.ok(fromModule.MARKDOWN_ALLOWED.includes(token), `MARKDOWN_ALLOWED documents ${token}`);
    }
    assert.ok(
        fromModule.MARKDOWN_ALLOWED.endsWith(
            'forbidden: script, img, svg, iframe, on* attributes, non-https URLs (javascript: etc.)',
        ),
        'forbidden tail is preserved verbatim',
    );
});
