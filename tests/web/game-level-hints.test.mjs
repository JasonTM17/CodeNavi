/**
 * BUG-UI-05 / BUG-UI-08 regressions.
 *
 * - Code game levels now mount the shared `hintPanel.root` (the same node the
 *   panel keeps updating in `paintStars()` / `refresh()`), exactly like the
 *   pattern and system-design branches. Source-level assertion plus the
 *   component's own root class; a rendered full level view needs the API/catalog
 *   stack, so that is deliberately NOT_RUN here.
 * - Pattern Studio list items carry one decorative marker span and an
 *   unprefixed text node, so the browser disc is the only bullet. Rendered
 *   against a fake document, including the locale refresh path.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

class FakeClassList {
    constructor() { this.set = new Set(); }
    add(...names) { for (const name of names) this.set.add(name); }
    remove(...names) { for (const name of names) this.set.delete(name); }
    contains(name) { return this.set.has(name); }
}

function createFakeElement(tag) {
    return {
        tagName: String(tag).toUpperCase(),
        attributes: new Map(),
        children: [],
        listeners: new Map(),
        className: '',
        textContent: '',
        hidden: false,
        clientWidth: 0,
        clientHeight: 0,
        isConnected: false,
        classList: new FakeClassList(),
        style: {},
        dataset: {},
        setAttribute(key, value) {
            this.attributes.set(String(key), String(value));
            if (key === 'class') this.className = String(value);
        },
        getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; },
        removeAttribute(key) { this.attributes.delete(key); },
        hasAttribute(key) { return this.attributes.has(key); },
        addEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            list.push({ fn });
            this.listeners.set(type, list);
        },
        removeEventListener() {},
        append(...nodes) {
            for (const node of nodes) {
                if (node === null || node === undefined) continue;
                if (typeof node === 'object') node.isConnected = true;
                this.children.push(node);
            }
        },
        replaceChildren(...nodes) {
            this.children = [];
            this.append(...nodes);
        },
        remove() {},
        contains() { return false; },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        focus() {},
    };
}

async function withFakeDocument(run) {
    const previous = globalThis.document;
    globalThis.document = {
        activeElement: null,
        createElement(tag) { const node = createFakeElement(tag); node.ownerDocument = globalThis.document; return node; },
        createElementNS(ns, tag) { const node = createFakeElement(tag); node.namespaceURI = ns; node.ownerDocument = globalThis.document; return node; },
        addEventListener() {},
        removeEventListener() {},
    };
    try {
        return await run();
    } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
}

function findByClass(node, className) {
    if (!node || typeof node !== 'object') return null;
    const classes = String(node.className || '').split(/\s+/).filter(Boolean);
    if (classes.includes(className)) return node;
    for (const child of node.children || []) {
        const found = findByClass(child, className);
        if (found) return found;
    }
    return null;
}

test('level-view mounts hintPanel.root in the isCode branch between codeArena.panel and note', () => {
    const source = read('features/game/level-view.mjs');
    const mountLine = source.split('\n').find((line) => line.includes('codeArena.panel'));
    assert.ok(mountLine, 'the mounted child list is still a single readable expression');
    assert.match(
        mountLine,
        /isCode\s*\?\s*\[[^\]]*codeArena\.panel,\s*hintPanel\.root,\s*note[^\]]*\]/,
        'isCode mounts [header, subBar, codeArena.panel, hintPanel.root, note]',
    );
    const codeBranch = mountLine.slice(mountLine.indexOf('isCode'), mountLine.indexOf('sysDesignArena.phoneBar'));
    assert.equal(
        (codeBranch.match(/hintPanel\.root/g) || []).length,
        1,
        'the code branch mounts exactly one hint panel (no duplicate dock)',
    );
    assert.equal(codeBranch.includes('patternArena.panel'), false, 'the code branch does not borrow the pattern panel');
    assert.match(
        mountLine,
        /isPattern\s*\?\s*\[[^\]]*patternArena\.panel,\s*hintPanel\.root,\s*note[^\]]*\]/,
        'pattern levels keep their existing hint panel mount',
    );
    assert.match(
        mountLine,
        /\[[^\]]*boardHost,\s*subBar,\s*sysDesignArena\.phoneBar,\s*hintPanel\.root,\s*note\][^\]]*\.filter\(Boolean\)/,
        'system-design levels keep their phone-bar + hint panel + filter(Boolean) order',
    );
});

test('level-view keeps the hint panel re-parenting path and the shared hint panel root', () => {
    const source = read('features/game/level-view.mjs');
    assert.match(
        source,
        /if \(hintPanel\.root\.parentElement !== node\) node\.insertBefore\(hintPanel\.root, note\);/,
        'closing the phone sheet still returns the panel to its home node',
    );
    assert.match(source, /hintPanel = createHintPanel\(\{/, 'the panel is created for every level');
    assert.match(source, /paintStars\(\);/, 'stars repaint still runs after the panel exists');
    const hintPanelSource = read('features/game/hint-panel.mjs');
    assert.match(
        hintPanelSource,
        /const root = el\('section', \{ class: 'cn-game-hints'/,
        'the mounted node is the shared .cn-game-hints component used on levels 41/53',
    );
});

test('pattern blueprint list items use one aria-hidden marker span and unprefixed text', () => {
    return withFakeDocument(async () => {
        const { createPatternBlueprint } = await import('../../apps/web/src/components/pattern-studio/blueprint.mjs');
        let locale = 'vi';
        const problem = {
            designPattern: {
                patternName: { vi: 'Strategy', en: 'Strategy' },
                patternFamily: '',
                antiPattern: { name: { vi: 'Rẽ nhánh', en: 'Branching' }, smell: { vi: 'Mùi', en: 'Smell' }, symptoms: [{ vi: 'Giá hardcode', en: 'Hardcoded price' }, { vi: 'Câu lệnh if dày', en: 'Dense if statements' }] },
                tradeoffs: { whenToUse: { vi: 'Khi cần', en: 'When needed' }, pros: ['Dễ mở rộng'], cons: ['Thêm lớp'] },
                umlGraph: { nodes: [], edges: [] },
                sequenceSteps: [],
            },
        };
        const explorer = createPatternBlueprint(problem, () => locale);

        const assertList = (className, glyph) => {
            const list = findByClass(explorer, className);
            assert.ok(list, `.cn-ps-list ${className} is rendered`);
            assert.equal(list.tagName, 'UL');
            for (const li of list.children) {
                assert.equal(li.tagName, 'LI');
                assert.equal(li.children.length, 2, 'each item is [marker span, text node]');
                const [marker, text] = li.children;
                assert.equal(marker.tagName, 'SPAN');
                assert.equal(marker.className, 'cn-ps-marker');
                assert.equal(marker.getAttribute('aria-hidden'), 'true');
                assert.equal(marker.textContent, glyph, 'the glyph stays a visual marker');
                assert.equal(typeof text, 'string', 'the value is the li text node');
                assert.equal(text.startsWith(glyph), false, `text node must not repeat the ${glyph} glyph`);
                assert.equal(text.startsWith(`• `) || text.startsWith('+ ') || text.startsWith('− '), false);
                assert.ok(text.length > 0);
            }
        };
        assertList('symptoms', '•');
        assertList('pros', '+');
        assertList('cons', '−');

        locale = 'en';
        explorer.refresh();
        const symptoms = findByClass(explorer, 'symptoms');
        assert.equal(symptoms.children[0].children[1], 'Hardcoded price', 'refresh rewrites the text node, not the marker');
        assert.equal(symptoms.children[0].children[0].className, 'cn-ps-marker', 'refresh rebuilds the marker span, never a prefixed text node');
        assert.equal(symptoms.children[0].children[1].startsWith('•'), false, 'refreshed text stays unprefixed');
    });
});
