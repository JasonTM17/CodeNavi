'use strict';
// Static deployment-shape regression; `docker compose config` remains the runtime gate.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const compose = readFileSync('infra/docker/compose.yaml', 'utf8');

function serviceBlock(name) {
    const start = compose.indexOf(`\n  ${name}:`);
    assert.notEqual(start, -1, `service ${name} missing from compose.yaml`);
    const rest = compose.slice(start + 1);
    const end = rest.search(/\n {2}\S|\nnetworks:/);
    return rest.slice(0, end === -1 ? rest.length : end);
}

test('tmpfs mounts use explicit list entries rather than ambiguous flow scalars', () => {
    assert.doesNotMatch(compose, /tmpfs:\s*\[/);
    const entries = [...compose.matchAll(/^\s+- (["']?)(\/[^\s"']*)\1\s*$/gm)].map((match) => match[2]);
    for (const required of ['/data', '/config', '/tmp:size=128m', '/var/tmp:size=32m']) {
        assert.ok(entries.includes(required), `${required} missing`);
    }
});

test('spring-server runs non-root read-only with cap_drop ALL and connects to postgres over internal database network', () => {
    const spring = serviceBlock('spring-server');
    assert.match(spring, /context:\s*\.\.\/\.\.\/apps\/server/);
    assert.match(spring, /dockerfile:\s*Dockerfile/);
    assert.match(spring, /repo-web:\s*\.\.\/\.\.\/apps\/web/);
    assert.match(spring, /CODENAVI_WEB_DIR:\s*\/app\/web/);
    assert.match(spring, /CODENAVI_CONTENT_SEED_ON_STARTUP:/);
    assert.match(spring, /CODENAVI_OUTBOX_ENABLED:/);
    assert.match(spring, /CODENAVI_REQUEUE_SCHEDULER_ENABLED:/);
    assert.match(spring, /DEEPSEEK_API_KEY:/);
    assert.match(spring, /read_only:\s*true/);
    assert.match(spring, /cap_drop:\s*\[ALL\]/);
    assert.match(spring, /no-new-privileges:true/);
    assert.match(spring, /CODENAVI_PG_URL:/);
    assert.match(spring, /postgres:\s*\{condition:\s*service_healthy\}/);
    assert.match(spring, /networks:\s*\[[^\]]*\bdatabase\b/);

    const pg = serviceBlock('postgres');
    assert.match(pg, /postgres:17-bookworm@sha256:/);
    assert.match(pg, /--data-checksums/);
    assert.match(pg, /synchronous_commit=on/);
    assert.match(pg, /networks:\s*\[database\]/);
    assert.match(compose, /database:\s*\{internal:\s*true\}/);
    assert.match(compose, /control:\s*\{internal:\s*true\}/);
});

test('polyglot profile isolates redis-cache and mongo-projection behind --profile polyglot', () => {
    assert.match(serviceBlock('redis-cache'), /profiles:\s*\[[^\]]*\bpolyglot\b[^\]]*\]/, 'redis-cache');
    assert.match(serviceBlock('mongo-projection'), /profiles:\s*\[polyglot\]/, 'mongo-projection');
    const spring = serviceBlock('spring-server');
    assert.match(spring, /redis-cache:\s*\{condition:\s*service_healthy,\s*required:\s*false\}/);
});

test('optional judge dependencies and healthchecks cover spring-server and both judge workers', () => {
    const spring = serviceBlock('spring-server');
    assert.match(spring, /sandbox:\s*\{condition:\s*service_healthy,\s*required:\s*false\}/);
    assert.match(spring, /sql-worker:\s*\{condition:\s*service_healthy,\s*required:\s*false\}/);
    assert.match(spring, /healthcheck:/);

    const sandbox = serviceBlock('sandbox');
    assert.match(sandbox, /profiles:\s*\[judge\]/);
    assert.match(sandbox, /healthcheck:[\s\S]*\/sandbox\/healthcheck\.mjs/);

    const sql = serviceBlock('sql-worker');
    assert.match(sql, /profiles:\s*\[judge\]/);
    assert.match(sql, /healthcheck:[\s\S]*127\.0\.0\.1:8110\/healthz/);
    assert.match(sql, /Authorization':'Bearer '\+token/);
});

test('SQL worker keeps bind mounts and installs the Git and slot-root prerequisites used by the CLI', () => {
    const sql = serviceBlock('sql-worker');
    assert.ok(sql.includes('${CODENAVI_SQL_SLOT_ROOT:-/var/lib/codenavi-sql/slots}:${CODENAVI_SQL_SLOT_ROOT:-/var/lib/codenavi-sql/slots}'));
    assert.doesNotMatch(sql, /CODENAVI_SQL_SLOT_VOLUME|_sql_slots/);
    const dockerfile = readFileSync('workers/sql/Dockerfile', 'utf8');
    assert.match(dockerfile, /apt-get install -y --no-install-recommends git/);
    assert.match(dockerfile, /mkdir -p \/var\/lib\/codenavi-sql\/slots && chown -R 1000:1000 \/var\/lib\/codenavi-sql/);
    const cli = readFileSync('workers/sql/src/codenavi_sql/cli.py', 'utf8');
    assert.match(cli, /\["git", "rev-parse", "HEAD"\]/);
    assert.match(cli, /\["git", "status", "--porcelain=v1", "--untracked-files=all"\]/);
});
