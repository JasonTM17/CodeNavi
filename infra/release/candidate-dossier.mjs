#!/usr/bin/env node
/**
 * Release-candidate dossier generator for Phase 08 R1.
 *
 * It answers one question: is the tree in front of me a release candidate, or
 * only a working tree that looks like one? The answer is a JSON document plus a
 * boolean `releasable`, and every `false` carries the exact reason.
 *
 * Trust model (printed in the output as `trustModel`):
 *   `operator-attested-inputs; hashes verified, truth not independent`
 * This tool can prove that an evidence file exists and matches the hash the
 * operator declared. It cannot prove the operator actually ran that command in
 * that environment, and it never invents a PASS. Every input that is missing,
 * stale, unverifiable or internally inconsistent keeps `releasable` false.
 *
 * Rules this file keeps:
 *   - Read-only. It runs only `git rev-parse` / `git status` and reads files.
 *     No checkout, commit, stash, tag, fetch, index write (GIT_OPTIONAL_LOCKS=0)
 *     or config change happens here.
 *   - Minimal git environment. Git runs with an allowlisted environment that
 *     never inherits `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`,
 *     `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES` or any
 *     `GIT_CONFIG_*` override, so a hostile shell cannot point the inspection at
 *     a different (clean) tree. Global/system git config is neutralised.
 *   - Deterministic. No clock is read, no timestamp is emitted, every list has a
 *     fixed order, so two runs over the same tree are byte-identical.
 *   - No secrets. It never reads `.env*`, a secret value or any environment
 *     value into the output. Config appears by key name only. Errors print a
 *     stable code and a file basename, never file contents or a host path.
 *   - Explicit NOT_RUN. Image digests, gates, evidence and approvers that were
 *     not supplied or not verifiable are recorded as `NOT_RUN`, and none of them
 *     may pass silently.
 *
 * Usage:
 *   node infra/release/candidate-dossier.mjs [options]
 *
 * Options:
 *   --repo <dir>           Repository to inspect. Default: this checkout.
 *   --gates <file>         Gate evidence JSON (schema below). Optional.
 *   --evidence-root <dir>  Directory that all gate evidence paths resolve under.
 *                          Required for any PASS claim.
 *   --digests <file>       Built image digests JSON. Optional.
 *   --approvers <file>     Approver JSON list (schema below). Optional.
 *   --feature-flags <file> Feature-flag inventory JSON. Optional.
 *   --require-releasable   Exit 1 when `releasable` is false (for CI).
 *
 * Gate schema (`--gates`):
 *   { "gates": { "G1": { "status": "PASS",
 *                        "runAt": "2026-12-27T10:00:00.000Z",
 *                        "command": "npm run build && npm test",
 *                        "environment": "linux-x64 / Node 24",
 *                        "evidence": "gates/G1.log",
 *                        "evidenceSha256": "<64 lowercase hex>",
 *                        "reason": "optional note" } } }
 *   Status is one of PASS | FAIL | NOT_RUN | BLOCKED_CAPABILITY.
 *   A PASS is accepted only when it carries an ISO-8601 UTC `runAt`, a non-empty
 *   `command`, a relative `evidence` path that stays inside `--evidence-root`,
 *   and an `evidenceSha256` that matches the file on disk. Anything else is
 *   downgraded to NOT_RUN with a named reason: a claim is not evidence.
 *
 * Digests schema (`--digests`):
 *   { "web": "sha256:<64 lower hex>", "sandbox": "...", "sqlWorker": "...", "gateway": "..." }
 *
 * Approvers schema (`--approvers`):
 *   [ { "role": "operations" | "product-owner",
 *       "name": "...", "approvedAt": "2026-12-27T12:00:00.000Z" } ]
 *   Both roles are required, and no approval may predate the newest gate run.
 *
 * Feature flags schema (`--feature-flags`):
 *   [ { "key": "CONTEST_ENABLED", "state": "off", "owner": "..." } ]
 *   Key names and declared states only. Never put a value here.
 *
 * Exit codes: 0 dossier produced, 1 `--require-releasable` and not releasable,
 * 2 usage or input error.
 */

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

export const SCHEMA_VERSION = 1;
export const TRUST_MODEL = 'operator-attested-inputs; hashes verified, truth not independent';
export const GATE_IDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'];
export const GATE_STATUSES = ['PASS', 'FAIL', 'NOT_RUN', 'BLOCKED_CAPABILITY'];
export const REQUIRED_APPROVER_ROLES = ['operations', 'product-owner'];
export const IMAGE_ROLES = ['web', 'sandbox', 'sqlWorker', 'gateway'];
export const NOT_RUN = 'NOT_RUN';

/**
 * Pillars are fixed here, not discovered from disk, so a missing or renamed
 * catalog is an input error instead of a silent zero. Each catalog entry points
 * at its problem manifest; the manifest's mode and runtimes are checked against
 * the contracts table and every unique problem/runtime pair is counted once.
 */
export const PILLARS = [
    {
        key: 'algorithms',
        catalog: 'content/problems/algorithms/catalog.json',
        allowedModes: contracts.ALGORITHM_MODES,
        manifestPath: (entry) => (typeof entry.slug === 'string' && entry.slug.trim() !== '' ? `${entry.slug}/problem.json` : null),
    },
    {
        key: 'sql',
        catalog: 'content/problems/sql/catalog.json',
        allowedModes: ['sql_query'],
        manifestPath: (entry) => (typeof entry.manifest === 'string' && entry.manifest.trim() !== '' ? entry.manifest : null),
    },
    {
        key: 'systemDesign',
        catalog: 'content/problems/system-design/catalog.json',
        allowedModes: ['system_design'],
        manifestPath: (entry) => (typeof entry.slug === 'string' && entry.slug.trim() !== '' ? `${entry.slug}/problem.json` : null),
    },
    {
        key: 'designPatterns',
        catalog: 'content/problems/design-patterns/catalog.json',
        allowedModes: ['design_pattern'],
        manifestPath: (entry) => (typeof entry.slug === 'string' && entry.slug.trim() !== '' ? `${entry.slug}/problem.json` : null),
    },
];

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const FEATURE_KEYS = ['CONTEST_ENABLED', 'C17_ENABLED', 'JUDGE_PROFILE_ENABLED', 'SMTP_ENABLED', 'OIDC_ENABLED'];

/** Env keys git legitimately needs; everything else is dropped on purpose. */
const GIT_ENV_ALLOWLIST = ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP'];

class DossierError extends Error {
    constructor(code, detail) {
        super(detail === undefined ? code : `${code}: ${detail}`);
        this.code = code;
        this.detail = detail;
    }
}

function fail(code, detail) {
    throw new DossierError(code, detail);
}

function usage() {
    console.error(
        'Usage: infra/release/candidate-dossier.mjs [--repo <dir>] [--gates <file>] '
        + '[--evidence-root <dir>] [--digests <file>] [--approvers <file>] '
        + '[--feature-flags <file>] [--require-releasable]',
    );
    process.exit(2);
}

function parseArgs(argv) {
    const options = { repo: resolve(import.meta.dirname, '../..'), requireReleasable: false };
    const valueFlags = {
        '--repo': 'repo',
        '--gates': 'gates',
        '--evidence-root': 'evidenceRoot',
        '--digests': 'digests',
        '--approvers': 'approvers',
        '--feature-flags': 'featureFlags',
    };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--require-releasable') {
            options.requireReleasable = true;
            continue;
        }
        const field = valueFlags[arg];
        if (!field) usage();
        const value = argv[index + 1];
        if (typeof value !== 'string' || value.startsWith('--')) usage();
        options[field] = resolve(value);
        index += 1;
    }
    return options;
}

function readJsonFile(path, code) {
    let raw;
    try {
        raw = readFileSync(path, 'utf8');
    } catch (error) {
        fail(`${code}-unreadable`, basename(path));
    }
    try {
        return JSON.parse(raw);
    } catch {
        fail(`${code}-invalid-json`, basename(path));
    }
}

function sha256Hex(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

function isIsoUtcTimestamp(value) {
    return typeof value === 'string'
        && ISO_UTC_PATTERN.test(value)
        && Number.isFinite(Date.parse(value));
}

/** A 64-hex digest, and explicitly not the all-zero placeholder. */
function isRealSha256(value) {
    return typeof value === 'string' && SHA256_PATTERN.test(value) && !/^0{64}$/.test(value);
}

/**
 * Minimal git environment: allowlisted OS keys plus our own GIT_* values.
 * Nothing named GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE/GIT_OBJECT_DIRECTORY/
 * GIT_ALTERNATE_OBJECT_DIRECTORIES/GIT_CONFIG_* can leak in from the caller.
 */
function minimalGitEnv() {
    const env = {};
    for (const key of GIT_ENV_ALLOWLIST) {
        if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    env.GIT_CONFIG_NOSYSTEM = '1';
    // An empty GIT_CONFIG_GLOBAL makes git read no global config at all, so a
    // hostile $HOME/.gitconfig (core.worktree, include.path) cannot apply.
    env.GIT_CONFIG_GLOBAL = '';
    env.GIT_TERMINAL_PROMPT = '0';
    env.GIT_OPTIONAL_LOCKS = '0';
    return env;
}

/** One read-only git invocation with the minimal environment. */
function git(repo, args) {
    const result = spawnSync(
        'git',
        ['-C', repo, '-c', 'core.quotepath=false', '-c', 'color.ui=never', ...args],
        { encoding: 'utf8', windowsHide: true, env: minimalGitEnv() },
    );
    if (result.error) fail('git-unavailable');
    if (result.status !== 0) fail(`git-command-failed-${args[0]}`);
    return result.stdout;
}

function readCandidate(repo) {
    let probe;
    try {
        probe = git(repo, ['rev-parse', '--is-inside-work-tree', '--show-toplevel']);
    } catch {
        fail('not-a-git-work-tree');
    }
    const [inside, topLevel] = probe.trim().split(/\r?\n/);
    if (inside !== 'true' || typeof topLevel !== 'string' || topLevel === '') {
        fail('not-a-git-work-tree');
    }

    const commit = git(repo, ['rev-parse', '--verify', 'HEAD']).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) fail('invalid-head-commit');

    const branch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    // GIT_OPTIONAL_LOCKS=0 (set in git()) keeps this from refreshing the index on disk.
    const status = parseStatus(git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all']));

    return {
        commit,
        branch,
        detached: branch === 'HEAD',
        worktree: status,
    };
}

/**
 * `-z` separates records by NUL. A record starts with two status characters and
 * a space; a rename source follows as a bare path. Only the leading record is
 * counted so a rename is one entry, not two.
 */
function parseStatus(output) {
    const fields = output.split('\0').filter((field) => field.length > 0);
    let tracked = 0;
    let untracked = 0;
    for (const field of fields) {
        const status = field.slice(0, 2);
        if (!/^(?:[ MADRCUT?!][ MADRCUT?!])$/.test(status) || field[2] !== ' ') continue;
        if (status === '??') untracked += 1;
        else tracked += 1;
    }
    const entries = tracked + untracked;
    return { dirty: entries > 0, entries, tracked, untracked };
}

function readLockfile(repo) {
    const relative = 'package-lock.json';
    const absolute = resolve(repo, relative);
    if (!existsSync(absolute)) {
        return { path: relative, status: NOT_RUN, sha256: NOT_RUN, reason: 'missing-lockfile' };
    }
    let bytes;
    try {
        bytes = readFileSync(absolute);
    } catch {
        fail('lockfile-unreadable', basename(relative));
    }
    return { path: relative, status: 'PRESENT', sha256: sha256Hex(bytes) };
}

function readManifest(path, pillarKey, problemId) {
    let raw;
    try {
        raw = readFileSync(path, 'utf8');
    } catch {
        fail('manifest-unreadable', `${pillarKey}:${problemId}`);
    }
    try {
        return JSON.parse(raw);
    } catch {
        fail('manifest-invalid-json', `${pillarKey}:${problemId}`);
    }
}

/**
 * Count unique problem/runtime pairs from manifests referenced by each catalog.
 * A runtime is accepted only when the contracts table approves it for that
 * manifest's mode; unknown modes, duplicate IDs/runtimes, missing manifests and
 * numbered problem folders absent from the catalog are input errors, never a
 * silent zero or a uniform multiplication by one mode's runtime list.
 */
export function readContent(repo, modeRuntimes = contracts.MODE_RUNTIMES) {
    const pillars = {};
    let problems = 0;
    let algorithmPairs = 0;
    for (const pillar of PILLARS) {
        const absolute = resolve(repo, pillar.catalog);
        if (!existsSync(absolute)) fail('missing-catalog', pillar.key);
        const catalog = readJsonFile(absolute, `catalog-${pillar.key}`);
        if (!Array.isArray(catalog?.problems)) fail('catalog-problems-not-a-list', pillar.key);
        const listed = catalog.problems.length;
        if (catalog.count !== listed) fail('catalog-count-mismatch', pillar.key);
        if (!modeRuntimes || typeof modeRuntimes !== 'object' || Array.isArray(modeRuntimes)) {
            fail('mode-runtimes-invalid');
        }
        const pillarRoot = resolve(repo, dirname(pillar.catalog));
        const seenProblemIds = new Set();
        const seenManifests = new Set();
        const distinctRuntimes = new Set();
        let pairCount = 0;
        for (const entry of catalog.problems) {
            const problemId = entry?.problemId;
            if (!Number.isSafeInteger(problemId) || problemId < 1) {
                fail('catalog-problem-id-invalid', pillar.key);
            }
            if (seenProblemIds.has(problemId)) {
                fail('catalog-duplicate-problem-id', `${pillar.key}:${problemId}`);
            }
            seenProblemIds.add(problemId);

            const relative = pillar.manifestPath(entry);
            if (relative === null) fail('catalog-manifest-missing', `${pillar.key}:${problemId}`);
            const resolved = resolveEvidenceTarget(pillarRoot, relative);
            if (resolved.error) fail('manifest-path-rejected', `${pillar.key}:${problemId}`);
            if (seenManifests.has(resolved.relative)) {
                fail('catalog-duplicate-problem', `${pillar.key}:${problemId}`);
            }
            seenManifests.add(resolved.relative);
            if (!existsSync(resolved.path)) fail('missing-manifest', `${pillar.key}:${problemId}`);

            const manifest = readManifest(resolved.path, pillar.key, problemId);
            if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
                fail('manifest-shape-invalid', `${pillar.key}:${problemId}`);
            }
            const mode = manifest.mode;
            if (typeof mode !== 'string' || !contracts.EXECUTION_MODES.includes(mode)
                || !Object.hasOwn(modeRuntimes, mode)) {
                fail('manifest-mode-invalid', `${pillar.key}:${problemId}`);
            }
            if (!pillar.allowedModes.includes(mode)) {
                fail('manifest-mode-pillar-mismatch', `${pillar.key}:${problemId}`);
            }
            if (entry.mode !== undefined && entry.mode !== mode) {
                fail('manifest-mode-mismatch', `${pillar.key}:${problemId}`);
            }
            const allowed = contracts.runtimesForMode(mode, modeRuntimes);
            if (!Array.isArray(manifest.runtimes) || manifest.runtimes.length === 0) {
                fail('manifest-runtimes-invalid', `${pillar.key}:${problemId}`);
            }
            const seenRuntimes = new Set();
            for (const runtime of manifest.runtimes) {
                if (typeof runtime !== 'string' || runtime === '') {
                    fail('manifest-runtimes-invalid', `${pillar.key}:${problemId}`);
                }
                if (seenRuntimes.has(runtime)) {
                    fail('manifest-runtime-duplicate', `${pillar.key}:${problemId}`);
                }
                seenRuntimes.add(runtime);
                if (!allowed.includes(runtime)) {
                    fail('manifest-runtime-not-approved', `${pillar.key}:${problemId}`);
                }
            }
            for (const runtime of seenRuntimes) distinctRuntimes.add(runtime);
            pairCount += seenRuntimes.size;
        }

        const listedFolders = new Set([...seenManifests].map((relative) => relative.split('/')[0]));
        const numberedFolders = readdirSync(pillarRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
            .map((entry) => entry.name)
            .sort();
        for (const folder of numberedFolders) {
            if (!listedFolders.has(folder)) fail('catalog-missing-problem', `${pillar.key}:${folder}`);
        }

        pillars[pillar.key] = { problems: listed, runtimes: distinctRuntimes.size, pairs: pairCount };
        problems += listed;
        if (pillar.key === 'algorithms') algorithmPairs = pairCount;
    }
    return { version: `${problems}/${algorithmPairs}`, problems, algorithmPairs, pillars };
}

function readGates(path) {
    if (path === undefined) return { supplied: false, gates: {} };
    const document = readJsonFile(path, 'gates');
    if (!document || typeof document.gates !== 'object' || Array.isArray(document.gates)) {
        fail('gates-shape-invalid');
    }
    for (const key of Object.keys(document.gates)) {
        if (!GATE_IDS.includes(key)) fail('gates-unknown-id', key);
    }
    return { supplied: true, gates: document.gates };
}

/**
 * Resolve an evidence path under the evidence root. Absolute paths, drive
 * letters, UNC paths, empty segments, `.`/`..` and any result that escapes the
 * root are rejected before a single byte is read.
 */
function resolveEvidenceTarget(root, evidence) {
    if (typeof evidence !== 'string' || evidence.trim() === '') return { error: 'evidence-path-rejected' };
    const value = evidence.trim();
    if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('\\\\') || value.startsWith('//')) {
        return { error: 'evidence-path-rejected' };
    }
    const normalized = value.replaceAll('\\', '/');
    const segments = normalized.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
        return { error: 'evidence-path-rejected' };
    }
    const rootAbsolute = resolve(root);
    const target = resolve(rootAbsolute, normalized);
    if (target !== rootAbsolute && !target.startsWith(`${rootAbsolute}${sep}`)) {
        return { error: 'evidence-path-rejected' };
    }
    return { path: target, relative: normalized };
}

function readEvidenceHash(root, evidence) {
    const resolved = resolveEvidenceTarget(root, evidence);
    if (resolved.error) return { error: resolved.error };
    let info;
    try {
        info = lstatSync(resolved.path);
    } catch {
        return { error: 'evidence-unreadable' };
    }
    // Reads the real file only: a symlink is rejected rather than followed.
    if (!info.isFile()) return { error: 'evidence-path-rejected' };
    try {
        return { sha256: sha256Hex(readFileSync(resolved.path)), relative: resolved.relative };
    } catch {
        return { error: 'evidence-unreadable' };
    }
}

/**
 * Gate normalisation. A PASS must prove itself: command + ISO `runAt` + a
 * relative evidence path inside the root whose sha256 equals `evidenceSha256`.
 * Every failure is a named reason and a NOT_RUN result. Non-PASS statuses are
 * preserved as declared, with their reason recorded.
 */
function normaliseGates(source, evidenceRoot) {
    const gates = {};
    const reasons = [];
    const rootProblem = !source.supplied ? null
        : typeof evidenceRoot !== 'string' ? 'evidence-root-not-supplied'
            : !existsSync(evidenceRoot) ? 'evidence-root-not-supplied'
                : !lstatSync(evidenceRoot).isDirectory() ? 'evidence-root-unreadable'
                    : null;
    if (rootProblem) reasons.push(rootProblem);
    let newestRunAt = null;
    for (const [id, entry] of Object.entries(source.gates)) {
        if (isIsoUtcTimestamp(entry?.runAt)) {
            if (newestRunAt === null || Date.parse(entry.runAt) > Date.parse(newestRunAt)) newestRunAt = entry.runAt;
        }
    }

    const downgrade = (id, declared, entry, reason, recordReason = true) => {
        gates[id] = {
            status: NOT_RUN,
            declaredStatus: declared,
            runAt: typeof entry?.runAt === 'string' ? entry.runAt : NOT_RUN,
            command: typeof entry?.command === 'string' ? entry.command : NOT_RUN,
            environment: typeof entry?.environment === 'string' ? entry.environment : NOT_RUN,
            evidence: typeof entry?.evidence === 'string' ? entry.evidence : NOT_RUN,
            evidenceSha256: typeof entry?.evidenceSha256 === 'string' ? entry.evidenceSha256 : NOT_RUN,
            evidenceVerified: false,
            reason,
        };
        if (recordReason) reasons.push(`gate-${id}-${reason}`);
    };

    for (const id of GATE_IDS) {
        const entry = source.gates[id];
        if (entry === undefined) {
            gates[id] = {
                status: NOT_RUN,
                declaredStatus: NOT_RUN,
                runAt: NOT_RUN,
                command: NOT_RUN,
                environment: NOT_RUN,
                evidence: NOT_RUN,
                evidenceSha256: NOT_RUN,
                evidenceVerified: NOT_RUN,
                reason: 'no-evidence-supplied',
            };
            reasons.push(`gate-${id}-not-run`);
            continue;
        }
        const declared = entry?.status;
        if (!GATE_STATUSES.includes(declared)) fail('gate-status-invalid', id);
        if (declared !== 'PASS') {
            gates[id] = {
                status: declared,
                declaredStatus: declared,
                runAt: typeof entry.runAt === 'string' ? entry.runAt : NOT_RUN,
                command: typeof entry.command === 'string' ? entry.command : NOT_RUN,
                environment: typeof entry.environment === 'string' ? entry.environment : NOT_RUN,
                evidence: typeof entry.evidence === 'string' ? entry.evidence : NOT_RUN,
                evidenceSha256: typeof entry.evidenceSha256 === 'string' ? entry.evidenceSha256 : NOT_RUN,
                evidenceVerified: NOT_RUN,
                reason: typeof entry.reason === 'string' && entry.reason.trim() !== '' ? entry.reason.trim() : NOT_RUN,
            };
            reasons.push(`gate-${id}-${declared === 'BLOCKED_CAPABILITY' ? 'blocked-capability' : declared.toLowerCase()}`);
            continue;
        }

        const command = typeof entry.command === 'string' ? entry.command.trim() : '';
        const evidence = typeof entry.evidence === 'string' ? entry.evidence.trim() : '';
        if (command === '' || evidence === '') {
            downgrade(id, 'PASS', entry, 'pass-without-evidence');
            continue;
        }
        if (!isIsoUtcTimestamp(entry.runAt)) {
            downgrade(id, 'PASS', entry, 'runat-invalid');
            continue;
        }
        if (!isRealSha256(entry.evidenceSha256)) {
            downgrade(id, 'PASS', entry, 'evidence-sha-invalid');
            continue;
        }
        if (rootProblem) {
            downgrade(id, 'PASS', entry, rootProblem, false);
            continue;
        }
        const observed = readEvidenceHash(evidenceRoot, evidence);
        if (observed.error) {
            downgrade(id, 'PASS', entry, observed.error);
            continue;
        }
        if (observed.sha256 !== entry.evidenceSha256) {
            downgrade(id, 'PASS', entry, 'evidence-hash-mismatch');
            continue;
        }
        gates[id] = {
            status: 'PASS',
            declaredStatus: 'PASS',
            runAt: entry.runAt,
            command: command,
            environment: typeof entry.environment === 'string' && entry.environment.trim() !== '' ? entry.environment.trim() : NOT_RUN,
            evidence: observed.relative,
            evidenceSha256: entry.evidenceSha256,
            evidenceVerified: true,
            reason: typeof entry.reason === 'string' && entry.reason.trim() !== '' ? entry.reason.trim() : NOT_RUN,
        };
    }
    return { gates, reasons, newestRunAt };
}

function readDigests(path) {
    if (path === undefined) {
        return {
            source: NOT_RUN,
            digests: Object.fromEntries(IMAGE_ROLES.map((role) => [role, NOT_RUN])),
            reasons: ['image-digests-not-recorded'],
        };
    }
    const document = readJsonFile(path, 'digests');
    if (!document || typeof document !== 'object' || Array.isArray(document)) fail('digests-shape-invalid');
    const digests = {};
    const reasons = [];
    for (const role of IMAGE_ROLES) {
        const value = document[role];
        if (value === undefined) {
            digests[role] = NOT_RUN;
            reasons.push(`image-digest-not-recorded-${role}`);
            continue;
        }
        if (typeof value !== 'string' || !DIGEST_PATTERN.test(value) || !isRealSha256(value.slice('sha256:'.length))) {
            fail('invalid-image-digest', role);
        }
        digests[role] = value;
    }
    for (const key of Object.keys(document)) {
        if (!IMAGE_ROLES.includes(key)) fail('digests-unknown-role', key);
    }
    return { source: 'operator-supplied', digests, reasons };
}

function readApprovers(path, newestRunAt) {
    if (path === undefined) return { approvers: [], reasons: ['no-approver-supplied'] };
    const document = readJsonFile(path, 'approvers');
    if (!Array.isArray(document)) fail('approvers-shape-invalid');
    const approvers = [];
    let invalid = false;
    for (const entry of document) {
        const role = typeof entry?.role === 'string' ? entry.role.trim() : '';
        const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
        const approvedAt = typeof entry?.approvedAt === 'string' ? entry.approvedAt.trim() : '';
        if (role === '' || name === '' || !isIsoUtcTimestamp(approvedAt)) {
            invalid = true;
            continue;
        }
        approvers.push({ role, name, approvedAt });
    }
    if (invalid || approvers.length === 0) fail('approvers-shape-invalid');
    const reasons = [];
    for (const role of REQUIRED_APPROVER_ROLES) {
        if (!approvers.some((entry) => entry.role === role)) reasons.push(`approver-${role}-missing`);
    }
    if (newestRunAt !== null && approvers.some((entry) => Date.parse(entry.approvedAt) < Date.parse(newestRunAt))) {
        reasons.push('approvers-predate-gates');
    }
    return { approvers, reasons };
}

function readFeatureFlags(path) {
    if (path === undefined) {
        return {
            source: 'inventory-default',
            flags: FEATURE_KEYS.map((key) => ({ key, state: NOT_RUN })),
            reasons: ['feature-flags-not-recorded'],
        };
    }
    const document = readJsonFile(path, 'feature-flags');
    if (!Array.isArray(document)) fail('feature-flags-shape-invalid');
    const flags = [];
    for (const entry of document) {
        const key = typeof entry?.key === 'string' ? entry.key.trim() : '';
        const state = typeof entry?.state === 'string' ? entry.state.trim() : '';
        if (key === '' || state === '') fail('feature-flags-shape-invalid');
        flags.push({ key, state });
    }
    return { source: 'operator-supplied', flags, reasons: [] };
}

export function buildDossier(options) {
    const candidate = readCandidate(options.repo);
    const lockfile = readLockfile(options.repo);
    const content = readContent(options.repo, options.modeRuntimes);
    const gateSource = readGates(options.gates);
    const gateResult = normaliseGates(gateSource, options.evidenceRoot);
    const imageResult = readDigests(options.digests);
    const approverResult = readApprovers(options.approvers, gateResult.newestRunAt);
    const flagResult = readFeatureFlags(options.featureFlags);

    const reasons = [];
    if (candidate.worktree.dirty) {
        reasons.push(`worktree-dirty-${candidate.worktree.entries}-entries`);
    }
    if (candidate.detached) reasons.push('branch-detached');
    if (lockfile.status !== 'PRESENT') reasons.push('lockfile-missing');
    reasons.push(...imageResult.reasons);
    reasons.push(...gateResult.reasons);
    reasons.push(...approverResult.reasons);
    reasons.push(...flagResult.reasons);

    const releasable = reasons.length === 0;

    return {
        schemaVersion: SCHEMA_VERSION,
        trustModel: TRUST_MODEL,
        candidate: {
            commit: candidate.commit,
            branch: candidate.branch,
            detached: candidate.detached,
            worktree: candidate.worktree,
        },
        lockfile,
        content,
        images: {
            source: imageResult.source,
            digests: imageResult.digests,
        },
        featureFlags: {
            source: flagResult.source,
            flags: flagResult.flags,
        },
        gates: {
            supplied: gateSource.supplied,
            results: gateResult.gates,
        },
        approvers: approverResult.approvers,
        requiredApprovers: REQUIRED_APPROVER_ROLES,
        releasable,
        reasons,
    };
}

function main() {
    const options = parseArgs(process.argv.slice(2));
    let dossier;
    try {
        dossier = buildDossier(options);
    } catch (error) {
        if (error instanceof DossierError) {
            console.error(`CANDIDATE_DOSSIER_FAIL: ${error.code}${error.detail ? `: ${error.detail}` : ''}`);
            process.exit(2);
        }
        console.error('CANDIDATE_DOSSIER_FAIL: unexpected-error');
        process.exit(2);
    }
    process.stdout.write(`${JSON.stringify(dossier, null, 2)}\n`);
    if (options.requireReleasable && dossier.releasable !== true) process.exit(1);
}

const invokedDirectly = typeof process.argv[1] === 'string'
    && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();
