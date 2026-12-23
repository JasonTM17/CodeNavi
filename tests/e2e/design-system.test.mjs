import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const stylesRoot = resolve(root, 'apps/web/src/styles');
const designSystemRoot = resolve(stylesRoot, 'design-system');

const FACADES = {
    'tokens.css': [
        './design-system/tokens/primitives.css',
        './design-system/tokens/themes.css',
        './design-system/tokens/skins.css',
        './design-system/tokens/base.css',
    ],
    'layout.css': [
        './design-system/components/shell.css',
        './design-system/components/catalog.css',
        './design-system/components/workspace.css',
        './design-system/responsive/layout.css',
        './design-system/components/overlays.css',
        './design-system/components/command-palette.css',
        './design-system/components/shortcuts.css',
        './design-system/components/onboarding.css',
        './design-system/components/feedback.css',
        './design-system/responsive/overlays.css',
        './design-system/components/auth.css',
    ],
    'studios.css': [
        './design-system/features/system-design.css',
        './design-system/features/pattern-studio.css',
        './design-system/responsive/studios.css',
    ],
    'contests.css': [
        './design-system/features/contests.css',
        './design-system/features/leaderboard.css',
        './design-system/features/game.css',
        './design-system/responsive/contests.css',
        './design-system/responsive/game.css',
    ],
};

test('index.html keeps the legacy stylesheet URLs in cascade order', () => {
    const html = readFileSync(resolve(root, 'apps/web/index.html'), 'utf8');
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]
        .map((match) => match[1])
        .filter((href) => href.startsWith('/codenavi/src/styles/'));
    assert.deepEqual(
        links,
        Object.keys(FACADES).map((file) => `/codenavi/src/styles/${file}`),
    );
});

test('Design System facades contain only ordered imports to owned non-empty modules', () => {
    const visited = new Set();
    for (const [file, expectedImports] of Object.entries(FACADES)) {
        const facadePath = resolve(stylesRoot, file);
        const source = readFileSync(facadePath, 'utf8');
        const imports = [];
        for (const line of source.split('\n')) {
            const text = line.trim();
            if (!text || text.startsWith('/*')) continue;
            const match = /^@import '([^']+)';$/.exec(text);
            assert.ok(match, `${file} must contain only comments and @import rules: ${text}`);
            imports.push(match[1]);
        }
        assert.deepEqual(imports, expectedImports, `${file} cascade order must stay explicit`);

        for (const specifier of imports) {
            const target = resolve(stylesRoot, specifier);
            const ownedPath = relative(designSystemRoot, target);
            assert.ok(
                ownedPath && ownedPath !== '..' && !ownedPath.startsWith(`..${sep}`) && !isAbsolute(ownedPath),
                `${file} imports outside design-system/: ${specifier}`,
            );
            assert.ok(!visited.has(target), `Duplicate Design System module: ${specifier}`);
            visited.add(target);
            assert.ok(statSync(target).isFile(), `Missing Design System module: ${specifier}`);
            assert.ok(readFileSync(target, 'utf8').trim(), `Empty Design System module: ${specifier}`);
        }
    }
});
