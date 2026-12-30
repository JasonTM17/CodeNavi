import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '../..');

test('tutor.css uses only .cn-tutor-* selectors and is imported in @layer features', () => {
    const css = readFileSync(resolve(root, 'apps/web/src/styles/design-system/features/tutor.css'), 'utf8');
    const facade = readFileSync(resolve(root, 'apps/web/src/styles/studios.css'), 'utf8');
    assert.match(facade, /@import\s+'\.\/design-system\/features\/tutor\.css'\s+layer\(features\);/);
    const selectors = [...new Set(css.match(/\.cn-[a-zA-Z0-9_-]+/g) || [])];
    assert.ok(selectors.length >= 6, 'expected tutor CSS classes');
    for (const sel of selectors) {
        assert.match(sel, /^\.cn-tutor-/, `unexpected non-scoped selector in tutor.css: ${sel}`);
    }
});

test('tutor-drawer.mjs is pure vanilla el() + AbortController with zero React/AntD', () => {
    const src = readFileSync(resolve(root, 'apps/web/src/components/tutor-drawer.mjs'), 'utf8');
    assert.match(src, /new AbortController\(\)/);
    assert.match(src, /activeController\?\.abort\(\)/);
    assert.match(src, /api\('\/tutor\/ask'/);
    assert.doesNotMatch(src, /from\s+['"](?:react|antd)/);
    assert.doesNotMatch(src, /innerHTML/);
});

test('pillarForProblemMode maps all 4 CodeNavi pillars cleanly', async () => {
    const prevLocation = globalThis.location;
    globalThis.location = { pathname: '/', search: '', hash: '', href: 'http://localhost/' };
    try {
        const { pillarForProblemMode } = await import('../../apps/web/src/components/tutor-drawer.mjs');
        assert.equal(pillarForProblemMode('stdin_stdout'), 'algorithm');
        assert.equal(pillarForProblemMode('function'), 'algorithm');
        assert.equal(pillarForProblemMode('class_sequence'), 'algorithm');
        assert.equal(pillarForProblemMode('sql_query'), 'sql');
        assert.equal(pillarForProblemMode('design_pattern'), 'patterns');
        assert.equal(pillarForProblemMode('system_design'), 'sysdesign');
    } finally {
        if (prevLocation === undefined) delete globalThis.location;
        else globalThis.location = prevLocation;
    }
});
