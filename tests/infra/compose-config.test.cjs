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

function serviceBlock(name) {
    const start = compose.indexOf(`\n  ${name}:`);
    assert.notEqual(start, -1, `service ${name} missing from compose.yaml`);
    const rest = compose.slice(start + 1);
    const end = rest.search(/\n {2}\S/);
    return rest.slice(0, end === -1 ? rest.length : end);
}

test('the judging tier shares the web image so the two roles cannot drift apart', () => {
    const usesAnchor = [...compose.matchAll(/^ {4}build: \*app-build$/gm)].map((m) => m[0]);
    assert.equal(usesAnchor.length, 2, 'both Node roles must build from the same anchored target');
    assert.match(compose, /^x-app-build: &app-build$/m);
});

test('the dispatcher holds neither the signing secret nor a route to the gateway', () => {
    const dispatcher = serviceBlock('dispatcher');
    assert.match(dispatcher, /profiles: \[split\]/);
    assert.match(dispatcher, /CODENAVI_ROLE: worker/);
    assert.doesNotMatch(dispatcher, /secrets: \[[^\]]*session_key/);
    assert.doesNotMatch(dispatcher, /networks: \[[^\]]*frontend/);
    assert.doesNotMatch(dispatcher, /ports:/);
});

test('the dispatcher is health-checked through its own registry heartbeats', () => {
    const dispatcher = serviceBlock('dispatcher');
    assert.match(dispatcher, /CODENAVI_INSTANCE_ID: dispatcher/);
    assert.match(dispatcher, /dispatcher-health\.mjs/);
    const health = readFileSync('infra/docker/dispatcher-health.mjs', 'utf8');
    assert.match(health, /codenavi\.executor\.capabilities/);
    assert.match(health, /CODENAVI_INSTANCE_ID/);
});

test('the container entrypoint gates the session secret on the role that signs sessions', () => {
    const entry = readFileSync('infra/docker/web-entrypoint.mjs', 'utf8');
    assert.match(entry, /const servesHttp = role !== 'worker'/);
    assert.match(entry, /servesHttp \? await secret\('session_key'\)/);
    assert.match(entry, /worker\.ts/);
    assert.match(entry, /CODENAVI_SESSION_SECRET: sessionKey/);
});
