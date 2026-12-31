#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const envPath = resolve(root, '.env');

function runStep(label, args) {
    console.log(`\n[local-judge-certification] ${label}`);
    const result = spawnSync(args[0], args.slice(1), { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`${label} failed with exit ${result.status}`);
}

runStep('certifying SQL execution evidence', [
    process.execPath,
    'infra/scripts/certify/certify-local-sql.mjs',
    '--defer-web',
]);
runStep('certifying Design Pattern execution evidence', [
    process.execPath,
    'infra/scripts/certify/certify-local-pattern.mjs',
    '--defer-web',
]);
runStep('certifying Algorithm execution evidence and activating Compose', [
    process.execPath,
    'infra/scripts/certify/certify-local-algorithm.mjs',
    '--skip-build',
]);

const envText = readFileSync(envPath, 'utf8');
const port = /^CODENAVI_HTTP_PORT=(.+)$/m.exec(envText)?.[1]?.trim() || '8080';
const response = await fetch(`http://127.0.0.1:${port}/codenavi/api/v1/judging/capabilities`);
if (!response.ok) throw new Error(`capability probe failed with HTTP ${response.status}`);
const capabilities = (await response.json()).capabilities || [];
const required = [
    ['stdin_stdout', 'cpp'],
    ['stdin_stdout', 'python'],
    ['function', 'java'],
    ['class_sequence', 'javascript'],
    ['sql_query', 'postgresql'],
    ['sql_query', 'mysql'],
    ['system_design', 'sysdesign_sim'],
    ['design_pattern', 'cpp'],
    ['design_pattern', 'python'],
    ['design_pattern', 'java'],
    ['design_pattern', 'javascript'],
];
const missing = required.filter(([mode, runtimeId]) =>
    !capabilities.some((entry) => entry.mode === mode && entry.runtimeId === runtimeId && entry.available));
if (missing.length) throw new Error(`missing certified capabilities: ${missing.map((x) => x.join('/')).join(', ')}`);
console.log(JSON.stringify({ status: 'pass', capabilities: capabilities.length, verified: required.map((x) => x.join('/')) }));
