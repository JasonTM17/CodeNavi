/**
 * V3-P5 / PROF-06 - no string-to-HTML sink may reach a live DOM in the web client.
 *
 * Controller-verified inventory on `main`: 5 real dynamic sinks
 * (`graph-editor-controller.mjs` root + dispose, `simulation-labs-view.mjs`
 * tick table + unlocked panels + hypothesis outcome) all interpolated
 * engine/user data into an HTML string and assigned it through `innerHTML`.
 * Every one of them is an XSS primitive once any field stops being trusted
 * (node ids and types are user-authored; simulator summaries come from the
 * server), so they now build the tree with `createElement` / `createElementNS`
 * / `textContent`.
 *
 * Three oracles:
 *  1. static: no web source may contain a string-to-HTML sink (the scanner is
 *     proven non-vacuous on a synthetic sample);
 *  2. the shared `el()` guard in `core/ui/element.mjs` still refuses those keys;
 *  3. the two legacy string serializers the pinned Phase 72/73 harness reads
 *     stay pure (they return markup text and never touch a DOM).
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');

const STRING_HTML_SINKS = [
    ['innerHTML assignment', /\.innerHTML\s*=/],
    ['outerHTML assignment', /\.outerHTML\s*=/],
    ['insertAdjacentHTML(', /\.insertAdjacentHTML\s*\(/],
    ['document.write(', /document\.write\s*\(/],
    ['DOMParser', /new\s+DOMParser/],
    ['createContextualFragment(', /createContextualFragment\s*\(/],
    ['srcdoc assignment', /\.srcdoc\s*=/],
];

/** The single allowed home of the sink names: the `el()` guard in element.mjs. */
const GUARD_FILE = 'apps/web/src/core/ui/element.mjs';
const GUARD_MARKER = 'BLOCKED_EL_KEYS';

function sourceFiles(dir = SRC, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) sourceFiles(full, out);
        else if (/\.(?:mjs|js)$/.test(entry.name)) out.push(full);
    }
    return out;
}

/** Drop block/line comments so documentation about the banned sinks is not a hit. */
function codeOnly(text) {
    const out = [];
    let inBlock = false;
    for (const line of text.split(/\r?\n/)) {
        const trimmedStart = line.trimStart();
        if (inBlock) {
            if (trimmedStart.includes('*/')) inBlock = false;
            continue;
        }
        if (trimmedStart.startsWith('/*')) {
            inBlock = !trimmedStart.includes('*/');
            continue;
        }
        if (trimmedStart.startsWith('//')) continue;
        out.push(line);
    }
    return out;
}

function scanForStringHtmlSinks(sources) {
    const hits = [];
    for (const [file, text] of sources) {
        const rel = relative(ROOT, file).replaceAll('\\', '/');
        for (const line of codeOnly(text)) {
            for (const [name, pattern] of STRING_HTML_SINKS) {
                if (!pattern.test(line)) continue;
                // The guard const is the one place that must name these keys.
                if (rel === GUARD_FILE && line.includes(GUARD_MARKER)) continue;
                hits.push(`${rel}: ${name}`);
            }
        }
    }
    return hits;
}

test('static: no web source assigns HTML strings into a live DOM', () => {
    const sources = sourceFiles().map((file) => [file, readFileSync(file, 'utf8')]);
    assert.ok(sources.length > 100, `expected the whole web tree, scanned ${sources.length} files`);
    assert.deepEqual(scanForStringHtmlSinks(sources), [], 'string-to-HTML sinks must be replaced by DOM builders');
});

test('oracle is non-vacuous: the scanner flags every planted sink', () => {
    const planted = [
        'rootEl.innerHTML = `<div>${payload}</div>`;',
        'row.outerHTML = markup;',
        "list.insertAdjacentHTML('beforeend', html);",
        'document.write(markup);',
        'const parsed = new DOMParser().parseFromString(html, "text/html");',
        "const frag = range.createContextualFragment(html);",
        "iframe.srcdoc = html;",
    ].join('\n');
    const hits = scanForStringHtmlSinks([[join(SRC, 'components/system-design/graph-editor-controller.mjs'), planted]]);
    assert.equal(hits.length, 7, `every planted sink must be caught: ${hits.join(' | ')}`);
});

test('the el() builder still refuses the string-to-HTML keys', () => {
    const guard = readFileSync(join(SRC, 'core/ui/element.mjs'), 'utf8');
    const line = guard.split(/\r?\n/).find((candidate) => candidate.includes(GUARD_MARKER));
    assert.ok(line, 'core/ui/element.mjs must declare the BLOCKED_EL_KEYS guard');
    for (const key of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'srcdoc']) {
        assert.ok(line.includes(`'${key}'`), `guard must keep refusing ${key}`);
    }
});

test('the five converted sinks build with DOM/SVG builders instead of markup strings', () => {
    const read = (rel) => readFileSync(join(SRC, rel), 'utf8');
    const view = read('components/system-design/graph-editor-view.mjs');
    for (const needle of ["svgEl('line'", "el('button'", "el('div'"]) {
        assert.ok(view.includes(needle), `graph-editor-view.mjs must build nodes with ${needle}`);
    }
    const controller = read('components/system-design/graph-editor-controller.mjs');
    assert.ok(controller.includes("from './graph-editor-view.mjs'"), 'controller must delegate rendering to the view');
    assert.ok(controller.includes('rootEl.replaceChildren(rendered.root)'), 'controller must swap the tree, not markup');

    const labs = read('components/system-design/simulation-labs-view.mjs');
    for (const needle of ['doc.createElement', 'doc.createElementNS', 'textContent']) {
        assert.ok(labs.includes(needle), `simulation-labs-view.mjs must build nodes with ${needle}`);
    }
    assert.ok(labs.includes('root.replaceChildren('), 'labs view must swap the tree, not markup');
});

test('legacy string serializers stay pure (harness contract, no DOM touch)', async () => {
    assert.equal(typeof globalThis.document, 'undefined');
    const labs = await import('../../apps/web/src/components/system-design/simulation-labs-view.mjs');
    const hiddenTable = labs.renderTickTableHtml({ chartVisible: false });
    assert.equal(typeof hiddenTable, 'string');
    assert.ok(hiddenTable.includes('id="tick-table-unavailable"'), 'unavailable tick table keeps its id');
    const hiddenChart = labs.renderLoadQueueChartHtml({ visible: false });
    assert.ok(hiddenChart.includes('data-chart-visible="false"'), 'hidden chart keeps its data contract');
    assert.equal(typeof globalThis.document, 'undefined', 'serializers must not create a DOM');
});
