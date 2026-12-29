#!/usr/bin/env node
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '../../..');

function walk(dir) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : full;
    });
}

const tests = walk(join(root, 'tests'))
    .filter((file) => /\.test\.(cjs|mjs|ts)$/.test(file) && !file.includes('.integration.'))
    .sort();

if (!tests.length) throw new Error('No CodeNavi test files found');

// Each file can start its own Chromium, Docker or Go process tree and asserts
// zero leaked temp dirs globally ($TEMP/codenavi-pattern-*), so run sequentially
// on every platform to avoid cross-suite contention.
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
