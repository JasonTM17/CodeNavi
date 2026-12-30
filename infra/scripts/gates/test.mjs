#!/usr/bin/env node
import { readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '../../..');

// Tests that invoke Docker / live container stacks are separated into --lane=docker
// so `npm test` (--lane=offline, default) remains runnable without a Docker daemon.
const DOCKER_TEST_BASENAMES = new Set([
    'certification-scripts.test.mjs',
    'cutover-pg17-docker.test.mjs',
    'disaster-recovery-tc98.test.mjs',
    'python-sql-phase16.test.mjs',
    'sql-comparison-62-63.test.mjs',
    'sql-faults-phase49.test.mjs',
    'sql-pedagogy-live-docker.test.mjs',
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

if (!['offline', 'docker', 'all'].includes(lane)) {
    console.error(`Invalid --lane value "${lane}". Expected one of: offline, docker, all.`);
    process.exit(2);
}

const allTests = walk(join(root, 'tests'))
    .filter((file) => /\.test\.(cjs|mjs|ts)$/.test(file) && !file.includes('.integration.'))
    .sort();

const tests = allTests.filter((file) => {
    const isDocker = DOCKER_TEST_BASENAMES.has(basename(file));
    if (lane === 'docker') return isDocker;
    if (lane === 'offline') return !isDocker;
    return true;
});

if (!tests.length) throw new Error(`No CodeNavi test files found for lane "${lane}"`);

if (listOnly) {
    console.log(JSON.stringify({ lane, count: tests.length, total: allTests.length, dockerIsolated: DOCKER_TEST_BASENAMES.size }));
    process.exit(0);
}

// Each file can start its own Chromium or Go process tree and asserts
// zero leaked temp dirs globally ($TEMP/codenavi-pattern-*), so run sequentially
// on every platform to avoid cross-suite contention.
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
