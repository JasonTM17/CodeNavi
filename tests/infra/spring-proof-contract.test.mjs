/**
 * A29 static regression: the local proof/certify lanes must speak the canonical
 * v1 routes and the canonical worker transports.
 *
 * The ten legacy v1 aliases (`/session`, `/problems/{id}`, `/capabilities`, `/runs`, ...)
 * were retired in 526821e65, `sql_query:*` moved to `workers/sql`, and the
 * `-local-engine`/`-node` shims were deprecated in the Go runner. A proof script that
 * still calls an alias can only pass against the sealed legacy app, never against the
 * shipped Spring server, so this test fails on any reintroduction.
 *
 * Live execution of the proof matrix is NOT_RUN here (needs PG17 + MySQL + a built
 * Go runner + Chromium); run the documented local proof commands on the real stack.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { workerCommand, SQL_WORKER_PYTHON_PATH } from '../../infra/scripts/local/spring-worker-spawn.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT_DIRS = ['infra/scripts/local', 'infra/scripts/ops', 'infra/scripts/certify'];
const TOKEN = 'worker-token-for-a29-static-test';
const GO_RUNNER = resolve(ROOT, 'workers', 'go-runner', 'go-runner-under-test');
const SQL_PYTHON = resolve(ROOT, 'workers', 'sql', '.venv', 'python-under-test');

function scripts() {
    return SCRIPT_DIRS.flatMap((dir) => readdirSync(resolve(ROOT, dir))
        .filter((name) => /\.(mjs|cjs|sh|ts)$/.test(name))
        .map((name) => ({ rel: `${dir}/${name}`, text: readFileSync(resolve(ROOT, dir, name), 'utf8') })));
}

// Retired aliases, matched only as literal API paths a script could actually call.
const RETIRED_API_PATHS = [
    [/['"`]\/session['"`]/g, '/session (canonical: /auth/session)'],
    [/\/api\/v1\/session\b/g, '/codenavi/api/v1/session (canonical: /auth/session)'],
    [/['"`]\/capabilities['"`]/g, '/capabilities (canonical: /judging/capabilities)'],
    [/\/api\/v1\/capabilities\b/g, '/codenavi/api/v1/capabilities (canonical: /judging/capabilities)'],
    [/['"`]\/runs['"`]/g, '/runs (canonical: /submissions/runs)'],
    [/\/api\/v1\/runs\b/g, '/codenavi/api/v1/runs (canonical: /submissions/runs)'],
    [/\/api\/v1\/problems\/\$\{/g, '/codenavi/api/v1/problems/{id} (canonical: /catalog/problems/{id})'],
    [/['"`]\/problems\/\$\{/g, '/problems/{id} (canonical: /catalog/problems/{id})'],
];

test('no proof, ops or certify script calls a retired v1 route alias', () => {
    const offenders = [];
    for (const { rel, text } of scripts()) {
        for (const [pattern, expected] of RETIRED_API_PATHS) {
            for (const match of text.matchAll(pattern)) {
                const line = text.slice(0, match.index).split('\n').length;
                offenders.push(`${rel}:${line} -> ${match[0]} (${expected})`);
            }
        }
    }
    assert.deepEqual(offenders, [], `retired routes must not be reachable from proof lanes:\n${offenders.join('\n')}`);
});

test('the deprecated Go -local-engine/-node shims and the spring-judge-engine import are gone', () => {
    const offenders = [];
    for (const { rel, text } of scripts()) {
        for (const pattern of [/'-local-engine'/g, /'-node'/g, /spring-judge-engine\.mjs/g]) {
            for (const match of text.matchAll(pattern)) {
                const line = text.slice(0, match.index).split('\n').length;
                offenders.push(`${rel}:${line} -> ${match[0]}`);
            }
        }
    }
    assert.deepEqual(offenders, [], `deprecated shims must stay retired:\n${offenders.join('\n')}`);
});

test('the sql_query lanes are served by codenavi_sql pull-worker, never by the Go runner', () => {
    for (const dialect of ['postgresql', 'mysql']) {
        const spec = workerCommand({
            mode: 'sql_query', runtimeId: dialect, name: 'sql-' + dialect,
            springUrl: 'http://127.0.0.1:18080', token: TOKEN, goRunner: GO_RUNNER, sqlPython: SQL_PYTHON,
        });
        assert.equal(spec.transport, 'sql-pull-worker');
        assert.equal(spec.command, SQL_PYTHON);
        assert.deepEqual(spec.args, [
            '-m', 'codenavi_sql.cli', 'pull-worker',
            '--spring-url', 'http://127.0.0.1:18080',
            '--worker-id', 'sql-' + dialect,
            '--capability', `sql_query:${dialect}`,
            '--slots', '1',
            '--poll-seconds', '0.5',
        ]);
        assert.equal(spec.env.PYTHONPATH, SQL_WORKER_PYTHON_PATH);
        assert.equal(spec.env.CODENAVI_WORKER_TOKEN, TOKEN);
        assert.ok(!spec.args.includes('-local-engine'), 'no Go shim on the SQL lane');
    }
});

test('every other judged capability keeps the native Go runner argv', () => {
    for (const capability of [
        ['stdin_stdout', 'javascript'], ['stdin_stdout', 'python'], ['stdin_stdout', 'cpp'], ['stdin_stdout', 'java'],
        ['function', 'java'], ['class_sequence', 'javascript'], ['design_pattern', 'cpp'],
        ['system_design', 'sysdesign_sim'],
    ]) {
        const spec = workerCommand({
            mode: capability[0], runtimeId: capability[1], name: 'go-' + capability[1],
            springUrl: 'http://127.0.0.1:18080', token: TOKEN, goRunner: GO_RUNNER, sqlPython: SQL_PYTHON,
            ttlSeconds: 30, deadline: '20s',
        });
        assert.equal(spec.transport, 'go-runner');
        assert.equal(spec.command, GO_RUNNER);
        assert.deepEqual(spec.args, [
            '-worker-id', 'go-' + capability[1],
            '-spring-url', 'http://127.0.0.1:18080',
            '-token', TOKEN,
            '-capability', `${capability[0]}:${capability[1]}`,
            '-lease-ttl-seconds', '30',
            '-task-deadline', '20s',
        ]);
    }
});

test('a non-canonical sql capability or a missing SQL interpreter fails closed', () => {
    for (const runtimeId of ['sqlite', 'postgresql,my', '']) {
        assert.throws(() => workerCommand({
            mode: 'sql_query', runtimeId, name: 'sql', springUrl: 'http://127.0.0.1:18080',
            token: TOKEN, goRunner: GO_RUNNER, sqlPython: SQL_PYTHON,
        }), /sql_query capability must be|capability runtime is required/i);
    }
    assert.throws(() => workerCommand({
        mode: 'sql_query', runtimeId: 'postgresql', name: 'sql', springUrl: 'http://127.0.0.1:18080',
        token: TOKEN, goRunner: GO_RUNNER,
    }), /CN_LOCAL_SQL_PYTHON must be an absolute interpreter/);
    assert.throws(() => workerCommand({
        mode: 'stdin_stdout', runtimeId: 'cpp', name: 'go', springUrl: 'http://127.0.0.1:18080',
        token: TOKEN, sqlPython: SQL_PYTHON,
    }), /CN_LOCAL_GO_RUNNER must point to the built native runner/);
});
