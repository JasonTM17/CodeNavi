#!/usr/bin/env node
import { readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '../../..');

// Tests that invoke Docker / live container stacks or Spring+PG17 stacks are separated into
// --lane=docker so `npm test` (--lane=offline, default) remains runnable without live services.
const DOCKER_TEST_BASENAMES = new Set([
    'certification-scripts.test.mjs',
    'cutover-pg17-docker.test.mjs',
    'disaster-recovery-tc98.test.mjs',
    'isolation-limits-phase45.test.mjs',
    'job-v1-cross-stack-live.test.mjs',
    'judge-live-phase04.test.mjs',
    'linux-judge-parity-phase16.test.mjs',
    'python-sql-phase16.test.mjs',
    'spring-queue-phase47.test.mjs',
    'spring-session-phase10.test.mjs',
    'spring-worker-handoff-phase16.test.mjs',
    'sql-comparison-62-63.test.mjs',
    'sql-faults-phase49.test.mjs',
    'sql-pedagogy-live-docker.test.mjs',
    'sql-readonly-phase49.test.mjs',
    'sql-sysdesign-live-phase52.test.mjs',
    'tutor-ingest-queue-phase83.test.mjs',
]);

// Tests pinned to host-local Windows/JDK-25/Gradle/4-toolchain audits are separated into
// --lane=host so Ubuntu CI `checks` (no Java/Windows WMI/D:\gradle-home-fresh) runs offline suites cleanly.
const HOST_TOOLING_TEST_BASENAMES = new Set([
    'mobile-v1.test.mjs',
    'pattern-curriculum-69-ext.test.mjs',
    'pattern-curriculum-tc69.test.mjs',
    'pattern-strategy-tc64.test.mjs',
    'tc46-cross-language.test.mjs',
]);

function walk(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : full;
    });
}

const args = process.argv.slice(2);
const laneArg = args.find((arg) => arg.startsWith('--lane='));
const lane = laneArg ? laneArg.slice('--lane='.length) : 'offline';
const listOnly = args.includes('--list');

if (!['offline', 'docker', 'host', 'all'].includes(lane)) {
    console.error(`Invalid --lane value "${lane}". Expected one of: offline, docker, host, all.`);
    process.exit(2);
}

const allTests = walk(join(root, 'tests'))
    .filter((file) => /\.test\.(cjs|mjs|ts)$/.test(file) && !file.includes('.integration.'))
    .sort();

const tests = allTests.filter((file) => {
    const name = basename(file);
    const isDocker = DOCKER_TEST_BASENAMES.has(name);
    const isHost = HOST_TOOLING_TEST_BASENAMES.has(name);
    if (lane === 'docker') return isDocker;
    if (lane === 'host') return isHost;
    if (lane === 'offline') return !isDocker && !isHost;
    return true;
});

if (!tests.length) throw new Error(`No CodeNavi test files found for lane "${lane}"`);

if (listOnly) {
    console.log(JSON.stringify({
        lane,
        count: tests.length,
        total: allTests.length,
        dockerIsolated: DOCKER_TEST_BASENAMES.size,
        hostIsolated: HOST_TOOLING_TEST_BASENAMES.size,
    }));
    process.exit(0);
}

// Each file can start its own Chromium or Go process tree and asserts
// zero leaked temp dirs globally ($TEMP/codenavi-pattern-*), so run sequentially
// on every platform to avoid cross-suite contention.
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
