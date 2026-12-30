import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '../..');

test('B13: compose.yaml and go-runner Dockerfile mount read-only content/problems and verify readiness', () => {
    const compose = readFileSync(join(ROOT, 'infra/docker/compose.yaml'), 'utf8');
    const goBlockMatch = compose.match(/  go-runner:\r?\n([\s\S]*?)(?:\r?\n  [a-z0-9-]+:|\r?\nnetworks:)/);
    assert.ok(goBlockMatch, 'compose.yaml must define go-runner service');
    const goBlock = goBlockMatch[1];

    assert.match(goBlock, /CODENAVI_CONTENT_ROOT:\s*\/app\/content\/problems/, 'go-runner CODENAVI_CONTENT_ROOT must point to /app/content/problems');
    assert.match(goBlock, /\.\.\/\.\.\/content\/problems:\/app\/content\/problems:ro/, 'go-runner must mount content/problems read-only');
    assert.match(goBlock, /healthcheck:/, 'go-runner must define a healthcheck');
    assert.match(goBlock, /\/app\/content\/problems\/algorithms\/catalog\.json/, 'go-runner healthcheck must verify mounted catalog presence');

    const dockerfile = readFileSync(join(ROOT, 'workers/go-runner/Dockerfile'), 'utf8');
    assert.match(dockerfile, /ENV CODENAVI_CONTENT_ROOT=\/app\/content\/problems/);
    assert.match(dockerfile, /mkdir -p \/app\/content\/problems/);
});

test('B13: Go readiness probe passes on valid content root, fails closed on empty root and wrong digest', () => {
    const res = spawnSync(
        'go',
        ['-C', 'workers/go-runner', 'test', './cmd/go-runner', '-run', '^TestContentRootReadiness$', '-count=1', '-v'],
        { cwd: ROOT, encoding: 'utf8' },
    );
    assert.equal(res.status, 0, `TestContentRootReadiness failed:\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /PASS:\s+TestContentRootReadiness/);
});
