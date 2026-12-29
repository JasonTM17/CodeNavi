import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function hasBash() {
    try {
        execFileSync('bash', ['--version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

test('pg-backup.sh enforces safety contracts and atomic dump + sha256 manifest', () => {
    const script = read('infra/scripts/ops/pg-backup.sh');
    assert.match(script, /^set -euo pipefail/m);
    assert.match(script, /^umask 077/m);
    assert.match(script, /pg_dump\b[\s\S]*-Fc/);
    assert.match(script, /--no-owner/);
    assert.match(script, /--no-acl/);
    assert.match(script, /pg_restore\s+--list/);
    assert.match(script, /sha256sum/);
    assert.doesNotMatch(script, /rm\s+-rf?\s+.*\.env/i);
    assert.doesNotMatch(script, /PGPASSWORD\s*=\s*['"][^'"]+['"]/);
});

test('pg-restore.sh enforces sha256 verification, strict pg_restore, and post-restore checks', () => {
    const script = read('infra/scripts/ops/pg-restore.sh');
    assert.match(script, /^set -euo pipefail/m);
    assert.match(script, /^umask 077/m);
    assert.match(script, /sha256sum\s+--check\s+--strict/);
    assert.match(script, /pg_restore\b[\s\S]*--clean/);
    assert.match(script, /--if-exists/);
    assert.match(script, /--exit-on-error/);
    assert.match(script, /--no-owner/);
    assert.match(script, /--no-acl/);
    assert.match(script, /platform\.immutable_unaccent|immutable_unaccent/);
    assert.match(script, /flyway_schema_history/);
    assert.doesNotMatch(script, /localhost:5432|127\.0\.0\.1:5432/);
    assert.doesNotMatch(script, /rm\s+-rf?\s+.*\.env/i);
});

test('pg-backup.sh and pg-restore.sh pass bash -n syntax check when bash is available', (t) => {
    if (!hasBash()) {
        t.skip('bash is not available in this environment');
        return;
    }
    for (const rel of ['infra/scripts/ops/pg-backup.sh', 'infra/scripts/ops/pg-restore.sh']) {
        execFileSync('bash', ['-n', rel], { cwd: ROOT, stdio: 'pipe' });
    }
});

test('CI workflow includes spring-pg17 job with read-only permissions, pinned SHAs, and preserves existing jobs', () => {
    const workflow = read('.github/workflows/ci.yml');
    assert.match(workflow, /^\s{2}spring-pg17:/m);
    assert.match(workflow, /permissions:\s*\n\s+contents:\s*read/);
    assert.match(workflow, /\.\/gradlew --no-daemon --max-workers=2 test :architecture-tests:test :contract-tests:test :app:integrationTest :app:bootJar/);
    for (const job of ['checks', 'browser', 'mongo', 'spring-pg17']) {
        assert.match(workflow, new RegExp(`^\\s{2}${job}:`, 'm'), `missing CI job ${job}`);
    }
    const usesLines = workflow.split(/\r?\n/).filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
    for (const line of usesLines) {
        assert.match(line.trim(), /^(?:-\s+)?uses:\s+[^@\s]+@[0-9a-f]{40}$/, `action must be pinned to a full commit SHA: ${line.trim()}`);
    }
});
