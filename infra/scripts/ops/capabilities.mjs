#!/usr/bin/env node
import { accessSync, constants } from 'node:fs';
import { spawnSync } from 'node:child_process';

const command = (bin, args = []) => {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000 });
    return {
        available: !r.error && r.status === 0,
        exitCode: r.status,
        version: (r.stdout || r.stderr || '').split('\n')[0].slice(0, 160),
    };
};

let writableCgroup = false;
try {
    accessSync('/sys/fs/cgroup', constants.W_OK);
    writableCgroup = true;
} catch {}

const report = {
    at: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    python: command('python3', ['--version']),
    docker: command('docker', ['info', '--format', '{{.ServerVersion}}']),
    java: command('javac', ['-version']),
    cpp: command('g++', ['--version']),
    writableCgroup,
};
report.nativeJudgeGate = report.docker.available
    ? 'requires sandbox runtime verification'
    : 'blocked: Docker daemon unavailable; no unsandboxed fallback';
console.log(JSON.stringify(report, null, 2));
if (process.argv.includes('--require-docker') && !report.docker.available) process.exitCode = 2;
