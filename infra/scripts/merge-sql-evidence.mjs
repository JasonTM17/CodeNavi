#!/usr/bin/env node
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { validateSqlCertificate } from '../../apps/api/src/modules/judges/sql-executor.ts';

const [postgresFile, mysqlFile, outFile] = process.argv.slice(2);
if (!postgresFile || !mysqlFile || !outFile) {
    throw new Error('Usage: merge-sql-evidence.mjs postgres-native.json mysql-native.json output.json');
}

const reports = {};
const dialects = {};
let sourceCommit;
for (const [dialect, file] of [
    ['postgresql', postgresFile],
    ['mysql', mysqlFile],
]) {
    const bytes = await readFile(file);
    const raw = JSON.parse(bytes.toString('utf8'));
    sourceCommit ??= raw.sourceCommit;
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    const report = validateSqlCertificate(bytes, { sourceCommit, evidenceSha256: digest });
    if (report.dialect !== dialect || !report.dialects[dialect]) {
        throw new Error('The two native reports must identify their exact dialects');
    }
    reports[dialect] = report;
    dialects[dialect] = report.dialects[dialect];
}

const result = { contractVersion: 1, gate: 'sql-native', passed: true, sourceCommit, sourceTreeVerified: true, dialects, reports };
const text = `${JSON.stringify(result, null, 2)}\n`;
await mkdir(dirname(resolve(outFile)), { recursive: true });
await writeFile(outFile, text, { flag: 'wx', mode: 0o600 });
console.log(
    JSON.stringify({
        sourceCommit,
        evidenceSha256: `sha256:${createHash('sha256').update(text).digest('hex')}`,
        file: resolve(outFile),
    }),
);
