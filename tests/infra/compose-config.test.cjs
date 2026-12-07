'use strict';
// Static deployment-shape regression; `docker compose config` remains the runtime gate.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const compose = readFileSync('infra/docker/compose.yaml', 'utf8');

test('mongo tmpfs size and mode stay in one compose mount entry', () => {
    assert.match(compose, /tmpfs:\s*\n\s*- ["']\/run\/codenavi-mongo:size=1m,mode=0700["']\s*\n/);
    assert.doesNotMatch(compose, /tmpfs:\s*\[[^\]\n]*\/run\/codenavi-mongo:size=1m,mode=0700[^\]\n]*\]/);
});

test('tmpfs mounts use explicit list entries rather than ambiguous flow scalars', () => {
    assert.doesNotMatch(compose, /tmpfs:\s*\[/);
    const entries = [...compose.matchAll(/^\s+- (["']?)(\/[^\s"']*)\1\s*$/gm)].map((match) => match[2]);
    for (const required of ['/data', '/config', '/tmp:size=128m', '/var/tmp:size=32m', '/run/codenavi-mongo:size=1m,mode=0700']) {
        assert.ok(entries.includes(required), `${required} missing`);
    }
});
