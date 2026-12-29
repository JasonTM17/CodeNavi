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
    const health = readFileSync('infra/docker/app/dispatcher-health.mjs', 'utf8');
    assert.match(health, /codenavi\.executor\.capabilities/);
    assert.match(health, /CODENAVI_INSTANCE_ID/);
});

test('the container entrypoint gates the session secret on the role that signs sessions', () => {
    const entry = readFileSync('infra/docker/app/web-entrypoint.mjs', 'utf8');
    assert.match(entry, /const servesHttp = role !== 'worker'/);
    assert.match(entry, /servesHttp \? await secret\('session_key'\)/);
    assert.match(entry, /worker\.ts/);
    assert.match(entry, /CODENAVI_SESSION_SECRET: sessionKey/);
});

test('judge evidence is shared while bootstrap, seed and session signing stay web-only', () => {
    const anchorStart = compose.indexOf('x-judge-environment: &judge-environment');
    const anchorEnd = compose.indexOf('\nservices:', anchorStart);
    assert.ok(anchorStart >= 0 && anchorEnd > anchorStart);
    const anchor = compose.slice(anchorStart, anchorEnd);
    for (const key of [
        'CODENAVI_SOURCE_COMMIT',
        'CODENAVI_GOJUDGE_URL',
        'CODENAVI_GOJUDGE_ATTESTATION',
        'CODENAVI_GOJUDGE_EVIDENCE_SHA256',
        'CODENAVI_PATTERN_GOJUDGE_URL',
        'CODENAVI_PATTERN_ATTESTATION',
        'CODENAVI_PATTERN_EVIDENCE_SHA256',
        'CODENAVI_RUNTIME_IMAGE_DIGEST',
        'CODENAVI_SQL_CERT',
        'CODENAVI_SQL_EVIDENCE_SHA256',
    ]) assert.match(anchor, new RegExp(`^  ${key}:`, 'm'), key);

    const web = serviceBlock('web');
    const dispatcher = serviceBlock('dispatcher');
    assert.match(web, /<<: \*judge-environment/);
    assert.match(web, /CODENAVI_SEED_PROBLEMS:/);
    assert.match(web, /CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE:/);
    assert.match(web, /secrets: \[mongo_app_password, bootstrap_admin_password, session_key, sql_token\]/);
    assert.match(dispatcher, /<<: \*judge-environment/);
    assert.match(dispatcher, /certificates:\/run\/codenavi-certificates:ro/);
    assert.doesNotMatch(dispatcher, /CODENAVI_SEED_PROBLEMS|CODENAVI_BOOTSTRAP_ADMIN|bootstrap_admin_password|session_key/);
});

test('optional judge dependencies and healthchecks cover both Node roles and both judge workers', () => {
    for (const name of ['web', 'dispatcher']) {
        const block = serviceBlock(name);
        assert.match(block, /sandbox: \{condition: service_healthy, required: false\}/, name);
        assert.match(block, /sql-worker: \{condition: service_healthy, required: false\}/, name);
        assert.match(block, /healthcheck:/, name);
    }
    assert.match(serviceBlock('sandbox'), /healthcheck:[\s\S]*\/sandbox\/healthcheck\.mjs/);
    const sql = serviceBlock('sql-worker');
    assert.match(sql, /healthcheck:[\s\S]*127\.0\.0\.1:8110\/healthz/);
    assert.match(sql, /Authorization':'Bearer '\+token/);
});

test('SQL worker keeps bind mounts and installs the Git and slot-root prerequisites used by the CLI', () => {
    const sql = serviceBlock('sql-worker');
    assert.ok(sql.includes('- ${CODENAVI_SQL_SLOT_ROOT}:${CODENAVI_SQL_SLOT_ROOT}'));
    assert.doesNotMatch(sql, /CODENAVI_SQL_SLOT_VOLUME|_sql_slots/);
    const dockerfile = readFileSync('workers/sql/Dockerfile', 'utf8');
    assert.match(dockerfile, /apt-get install -y --no-install-recommends git/);
    assert.match(dockerfile, /mkdir -p \/var\/lib\/codenavi-sql\/slots && chown -R 1000:1000 \/var\/lib\/codenavi-sql/);
    const cli = readFileSync('workers/sql/src/codenavi_sql/cli.py', 'utf8');
    assert.match(cli, /\["git", "rev-parse", "HEAD"\]/);
    assert.match(cli, /\["git", "status", "--porcelain=v1", "--untracked-files=all"\]/);
    const entrypoint = readFileSync('infra/docker/app/web-entrypoint.mjs', 'utf8');
    assert.match(entrypoint, /CODENAVI_SQL_ENDPOINT: process\.env\.CODENAVI_SQL_ENDPOINT \|\| 'http:\/\/sql-worker:8110'/);
});
