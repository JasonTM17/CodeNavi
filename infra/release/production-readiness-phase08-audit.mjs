#!/usr/bin/env node
/**
 * Phase 08 production-readiness offline audit:
 *   1. digest-locked trial profile (synthetic fixture bundle + manifest + profile lock),
 *   2. restore outside the source environment (distinct temp directories outside the repo),
 *   3. read-only open verification before a write smoke test on a separate target directory.
 *
 * Scope label (printed in the output):
 *   LOCAL_TEMP_FILESYSTEM_RESTORE_OUTSIDE_REPO_SYNTHETIC_FIXTURE
 *
 * Trust boundary: this is a local filesystem drill over synthetic JSON fixtures in
 * freshly created `os.tmpdir()` directories, all removed in `finally`. It does not
 * touch a staging database, pgBackRest, PITR, Docker, a network socket, the
 * repository working tree, `plans/` or `.git`. Staging E12, E22 rollback while turns
 * are queued/two versions live, G7 owner signatures and Phase 98 evidence remain
 * NOT_RUN / PENDING_HUMAN and are recorded as explicit boundaries in the output.
 *
 * Determinism: no clock, wall duration, random value or host/temp path is emitted.
 * Only deterministic fixture content produces sha256 digests, counts and booleans.
 * Canonical JSON is sorted-key, LF-only with a trailing newline.
 *
 * CLI:
 *   node infra/release/production-readiness-phase08-audit.mjs [--out <file>] [--stdout]
 *   Default --out: infra/release/production-readiness-phase08-evidence-v1.json
 */
import { createHash } from 'node:crypto';
import {
    closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
    readdirSync, readSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const EVIDENCE_PATH = 'infra/release/production-readiness-phase08-evidence-v1.json';
export const SCOPE_LABEL = 'LOCAL_TEMP_FILESYSTEM_RESTORE_OUTSIDE_REPO_SYNTHETIC_FIXTURE';
export const BUNDLE_ID = 'phase08-synthetic-trial-bundle';
export const PROFILE_ID = 'phase08-digest-locked-trial-profile';
export const MANIFEST_NAME = 'manifest.json';
export const PROFILE_FILE_NAME = 'trial-profile.json';
export const MARKER_PATH = 'write-probe/marker.json';
export const MARKER_RECORD_ID = 'phase08-write-probe-001';
export const PHASE_ORDER = ['digest-lock', 'restore-outside-source', 'read-only-verification', 'separate-write-probe'];

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (value[key] !== undefined) out[key] = canonicalize(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJsonStringify(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function sha256Hex(input) {
    return createHash('sha256').update(input).digest('hex');
}

function pathKey(value) {
    const resolved = resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(parent, candidate) {
    const rel = relative(resolve(parent), resolve(candidate));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function safeRelativePath(value) {
    if (typeof value !== 'string' || value.trim() === '' || value !== value.trim()) return null;
    if (isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith('\\\\') || value.startsWith('//')) return null;
    const normalized = value.replaceAll('\\', '/');
    const segments = normalized.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
    return normalized;
}

function resolveInside(root, relativePath) {
    const normalized = safeRelativePath(relativePath);
    if (normalized === null) return null;
    const rootAbsolute = resolve(root);
    const target = resolve(rootAbsolute, normalized);
    if (target !== rootAbsolute && !target.startsWith(`${rootAbsolute}${sep}`)) return null;
    return target;
}

/* -------------------------------------------------------------------------- */
/* Synthetic fixture bundle and digest-locked trial profile                   */
/* -------------------------------------------------------------------------- */

// Paths deliberately avoid route-like segments so the compat route-evidence
// scanner never mistakes fixture names for API route references.
const FIXTURE_DEFINITIONS = [
    {
        path: 'trial-fixture/problem-defs/01-synthetic-alpha.json',
        document: {
            problemId: 9001,
            slug: '01-synthetic-alpha',
            mode: 'function',
            title: 'Synthetic Alpha',
            synthetic: true,
            sample: { input: '1 2', output: '3' },
        },
    },
    {
        path: 'trial-fixture/problem-defs/02-synthetic-beta.json',
        document: {
            problemId: 9002,
            slug: '02-synthetic-beta',
            mode: 'sql_query',
            title: 'Synthetic Beta',
            synthetic: true,
            dialect: 'postgresql',
            schema: 'CREATE TABLE synthetic_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);',
        },
    },
    {
        path: 'trial-fixture/problem-defs/03-synthetic-gamma.json',
        document: {
            problemId: 9003,
            slug: '03-synthetic-gamma',
            mode: 'system_design',
            title: 'Synthetic Gamma',
            synthetic: true,
            components: ['synthetic-gateway', 'synthetic-store'],
        },
    },
    {
        path: 'trial-fixture/records/synthetic-record-001.json',
        document: {
            recordId: 'synthetic-record-001',
            problemId: 9001,
            verdict: 'AC',
            stars: 3,
            synthetic: true,
        },
    },
    {
        path: 'trial-fixture/accounts/synthetic-owner.json',
        document: {
            username: 'phase08-synthetic-owner',
            displayName: 'Phase 08 Synthetic Owner',
            synthetic: true,
        },
    },
];

export function syntheticFixtureFiles() {
    return FIXTURE_DEFINITIONS.map(({ path, document }) => {
        const text = canonicalJsonStringify(document);
        const bytes = Buffer.from(text, 'utf8');
        return { path, text, bytes: bytes.length, sha256: sha256Hex(bytes) };
    });
}

function writeTextFile(filePath, text) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, text, { encoding: 'utf8' });
}

/**
 * Creates the synthetic bundle in `bundleDir`: deterministic JSON fixture files
 * plus `manifest.json` listing path, byte size and sha256 for each file.
 */
export function writeSyntheticBundle(bundleDir) {
    const files = syntheticFixtureFiles();
    for (const file of files) {
        const abs = resolveInside(bundleDir, file.path);
        if (abs === null) throw new Error('unsafe-fixture-path');
        writeTextFile(abs, file.text);
    }
    const manifest = {
        schemaVersion: 1,
        bundleId: BUNDLE_ID,
        fileCount: files.length,
        totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
        files: files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
    };
    const manifestText = canonicalJsonStringify(manifest);
    const manifestBytes = Buffer.from(manifestText, 'utf8');
    const manifestSha256 = sha256Hex(manifestBytes);
    writeTextFile(join(bundleDir, MANIFEST_NAME), manifestText);
    return { manifest, manifestText, manifestSha256, files };
}

export function computeProfileSha256(profile) {
    const { profileSha256: _ignored, ...body } = profile;
    return sha256Hex(Buffer.from(canonicalJsonStringify(body), 'utf8'));
}

/**
 * Builds the trial profile from `manifest.json` on disk: locks the manifest
 * digest, every file digest and the profile self digest (excluding `profileSha256`).
 */
export function buildTrialProfile(bundleDir) {
    const manifestAbs = join(bundleDir, MANIFEST_NAME);
    const manifestBytes = readFileSync(manifestAbs);
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const body = {
        schemaVersion: 1,
        profileId: PROFILE_ID,
        scopeLabel: SCOPE_LABEL,
        manifestPath: MANIFEST_NAME,
        manifestSha256: sha256Hex(manifestBytes),
        fileCount: manifest.files.length,
        totalBytes: manifest.totalBytes,
        files: manifest.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
    };
    return { ...body, profileSha256: sha256Hex(Buffer.from(canonicalJsonStringify(body), 'utf8')) };
}

function verificationOutcome(overrides = {}) {
    return {
        ok: false,
        reason: null,
        field: null,
        path: null,
        expectedSha256: null,
        observedSha256: null,
        expectedBytes: null,
        observedBytes: null,
        profileSha256: null,
        manifestSha256: null,
        fileCountVerified: 0,
        totalBytesVerified: 0,
        verifiedDigests: { profileSha256: false, manifestSha256: false, fileDigests: 0 },
        perFile: [],
        ...overrides,
    };
}

/**
 * Verifies a trial profile against a bundle directory. Rejection order:
 *   profile shape -> profile self digest -> manifest digest -> manifest shape
 *   -> every fixture file digest/size against the profile lock -> manifest lock
 *   entries match the profile lock.
 * Every rejection returns an exact machine-readable `reason` and `field`.
 */
export function verifyTrialProfile(profile, bundleDir) {
    const base = {
        profileSha256: typeof profile?.profileSha256 === 'string' ? profile.profileSha256 : null,
        manifestSha256: typeof profile?.manifestSha256 === 'string' ? profile.manifestSha256 : null,
    };
    const reject = (reason, field, extra = {}) => verificationOutcome({ ...base, reason, field, ...extra });

    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return reject('profile-shape-invalid', 'profile');
    if (profile.schemaVersion !== 1) return reject('profile-shape-invalid', 'schemaVersion');
    if (profile.profileId !== PROFILE_ID) return reject('profile-shape-invalid', 'profileId');
    if (profile.scopeLabel !== SCOPE_LABEL) return reject('profile-shape-invalid', 'scopeLabel');
    if (safeRelativePath(profile.manifestPath) !== MANIFEST_NAME) return reject('profile-shape-invalid', 'manifestPath');
    if (!SHA256_HEX.test(profile.manifestSha256 || '')) return reject('profile-shape-invalid', 'manifestSha256');
    if (!SHA256_HEX.test(profile.profileSha256 || '')) return reject('profile-shape-invalid', 'profileSha256');
    if (!Array.isArray(profile.files) || profile.files.length === 0) return reject('profile-shape-invalid', 'files');
    if (profile.fileCount !== profile.files.length) return reject('profile-shape-invalid', 'fileCount');

    let expectedTotalBytes = 0;
    const seenPaths = new Set();
    for (let index = 0; index < profile.files.length; index += 1) {
        const entry = profile.files[index];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return reject('profile-shape-invalid', `files[${index}]`);
        const normalized = safeRelativePath(entry.path);
        if (normalized === null) return reject('profile-shape-invalid', `files[${index}].path`);
        if (seenPaths.has(normalized)) return reject('profile-shape-invalid', `files[${index}].path`);
        seenPaths.add(normalized);
        if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) return reject('profile-shape-invalid', `files[${index}].bytes`);
        if (!SHA256_HEX.test(entry.sha256 || '')) return reject('profile-shape-invalid', `files[${index}].sha256`);
        expectedTotalBytes += entry.bytes;
    }
    if (profile.totalBytes !== expectedTotalBytes) return reject('profile-shape-invalid', 'totalBytes');

    const recomputedProfileSha = computeProfileSha256(profile);
    if (recomputedProfileSha !== profile.profileSha256) {
        return reject('profile-digest-mismatch', 'profileSha256', {
            expectedSha256: recomputedProfileSha,
            observedSha256: profile.profileSha256,
        });
    }

    const manifestAbs = resolveInside(bundleDir, profile.manifestPath);
    if (manifestAbs === null) return reject('manifest-unreadable', 'manifestPath');
    let manifestBytes;
    try {
        manifestBytes = readFileSync(manifestAbs);
    } catch {
        return reject('manifest-unreadable', 'manifestPath', {
            verifiedDigests: { profileSha256: true, manifestSha256: false, fileDigests: 0 },
        });
    }
    const observedManifestSha = sha256Hex(manifestBytes);
    if (observedManifestSha !== profile.manifestSha256) {
        return reject('manifest-digest-mismatch', 'manifestSha256', {
            expectedSha256: profile.manifestSha256,
            observedSha256: observedManifestSha,
            verifiedDigests: { profileSha256: true, manifestSha256: false, fileDigests: 0 },
        });
    }

    let manifest;
    try {
        manifest = JSON.parse(manifestBytes.toString('utf8'));
    } catch {
        return reject('manifest-invalid-json', 'manifestPath', {
            verifiedDigests: { profileSha256: true, manifestSha256: true, fileDigests: 0 },
        });
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
        || manifest.schemaVersion !== 1 || manifest.bundleId !== BUNDLE_ID
        || !Array.isArray(manifest.files)) {
        return reject('manifest-shape-invalid', 'manifest', {
            verifiedDigests: { profileSha256: true, manifestSha256: true, fileDigests: 0 },
        });
    }

    let bytesVerified = 0;
    const perFile = [];
    for (let index = 0; index < profile.files.length; index += 1) {
        const locked = profile.files[index];
        const abs = resolveInside(bundleDir, locked.path);
        const partialDigests = { profileSha256: true, manifestSha256: true, fileDigests: index };
        if (abs === null) {
            return reject('profile-shape-invalid', `files[${index}].path`, { path: locked.path, verifiedDigests: partialDigests });
        }
        let bytes;
        try {
            bytes = readFileSync(abs);
        } catch {
            return reject('fixture-file-missing', `files[${index}].path`, { path: locked.path, verifiedDigests: partialDigests });
        }
        if (bytes.length !== locked.bytes) {
            return reject('file-size-mismatch', `files[${index}].bytes`, {
                path: locked.path,
                expectedBytes: locked.bytes,
                observedBytes: bytes.length,
                verifiedDigests: partialDigests,
            });
        }
        const digest = sha256Hex(bytes);
        if (digest !== locked.sha256) {
            return reject('file-digest-mismatch', `files[${index}].sha256`, {
                path: locked.path,
                expectedSha256: locked.sha256,
                observedSha256: digest,
                verifiedDigests: partialDigests,
            });
        }
        bytesVerified += bytes.length;
        perFile.push({ path: locked.path, bytes: locked.bytes, sha256: locked.sha256, verified: true });
    }

    if (manifest.fileCount !== profile.fileCount) {
        return reject('manifest-lock-mismatch', 'manifest.fileCount', {
            verifiedDigests: { profileSha256: true, manifestSha256: true, fileDigests: perFile.length },
        });
    }
    if (manifest.totalBytes !== profile.totalBytes) {
        return reject('manifest-lock-mismatch', 'manifest.totalBytes', {
            verifiedDigests: { profileSha256: true, manifestSha256: true, fileDigests: perFile.length },
        });
    }
    if (manifest.files.length !== profile.files.length) {
        return reject('manifest-lock-mismatch', 'manifest.files', {
            verifiedDigests: { profileSha256: true, manifestSha256: true, fileDigests: perFile.length },
        });
    }
    for (let index = 0; index < profile.files.length; index += 1) {
        const locked = profile.files[index];
        const listed = manifest.files[index];
        const verifiedDigests = { profileSha256: true, manifestSha256: true, fileDigests: perFile.length };
        if (!listed || typeof listed !== 'object' || Array.isArray(listed)) {
            return reject('manifest-lock-mismatch', `manifest.files[${index}]`, { path: locked.path, verifiedDigests });
        }
        if (listed.path !== locked.path) {
            return reject('manifest-lock-mismatch', `manifest.files[${index}].path`, { path: locked.path, verifiedDigests });
        }
        if (listed.bytes !== locked.bytes) {
            return reject('manifest-lock-mismatch', `manifest.files[${index}].bytes`, { path: locked.path, verifiedDigests });
        }
        if (listed.sha256 !== locked.sha256) {
            return reject('manifest-lock-mismatch', `manifest.files[${index}].sha256`, { path: locked.path, verifiedDigests });
        }
    }

    return verificationOutcome({
        ok: true,
        profileSha256: profile.profileSha256,
        manifestSha256: profile.manifestSha256,
        fileCountVerified: perFile.length,
        totalBytesVerified: bytesVerified,
        verifiedDigests: { profileSha256: true, manifestSha256: true, fileDigests: perFile.length },
        perFile,
    });
}

/* -------------------------------------------------------------------------- */
/* Restore copy, snapshots, read-only open and separate write probe           */
/* -------------------------------------------------------------------------- */

export function copyLockedBundle(sourceDir, targetDir, profile) {
    if (pathKey(sourceDir) === pathKey(targetDir)) throw new Error('copy-target-must-differ-from-source');
    mkdirSync(targetDir, { recursive: true });
    let copied = 0;
    for (const entry of profile.files) {
        const from = resolveInside(sourceDir, entry.path);
        const to = resolveInside(targetDir, entry.path);
        if (from === null || to === null) throw new Error('unsafe-bundle-path');
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
        copied += 1;
    }
    const manifestFrom = resolveInside(sourceDir, profile.manifestPath);
    const manifestTo = resolveInside(targetDir, profile.manifestPath);
    if (manifestFrom === null || manifestTo === null) throw new Error('unsafe-manifest-path');
    mkdirSync(dirname(manifestTo), { recursive: true });
    copyFileSync(manifestFrom, manifestTo);
    return copied;
}

export function snapshotDirectory(dir) {
    const root = resolve(dir);
    const entries = [];
    const walk = (current, prefix) => {
        const children = readdirSync(current, { withFileTypes: true })
            .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
        for (const child of children) {
            const abs = join(current, child.name);
            const rel = prefix === '' ? child.name : `${prefix}/${child.name}`;
            if (child.isDirectory()) {
                walk(abs, rel);
            } else if (child.isFile()) {
                const info = statSync(abs);
                const bytes = readFileSync(abs);
                entries.push({
                    path: rel,
                    bytes: info.size,
                    sha256: sha256Hex(bytes),
                    mtimeMs: info.mtimeMs,
                });
            }
        }
    };
    if (existsSync(root)) walk(root, '');
    entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    const contentList = entries.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
    const treeDigest = sha256Hex(Buffer.from(canonicalJsonStringify(contentList), 'utf8'));
    return {
        fileCount: entries.length,
        totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
        treeDigest,
        entries,
    };
}

export function summarizeSnapshot(snapshot) {
    return {
        fileCount: snapshot.fileCount,
        totalBytes: snapshot.totalBytes,
        treeDigest: snapshot.treeDigest,
    };
}

export function compareSnapshots(before, after) {
    const beforeMap = new Map(before.entries.map((entry) => [entry.path, entry]));
    const afterMap = new Map(after.entries.map((entry) => [entry.path, entry]));
    const addedPaths = [];
    const removedPaths = [];
    const changedPaths = [];
    const mtimeChangedPaths = [];
    for (const [path, entry] of afterMap) {
        const previous = beforeMap.get(path);
        if (!previous) {
            addedPaths.push(path);
            continue;
        }
        if (previous.sha256 !== entry.sha256 || previous.bytes !== entry.bytes) changedPaths.push(path);
        if (previous.mtimeMs !== entry.mtimeMs) mtimeChangedPaths.push(path);
    }
    for (const path of beforeMap.keys()) {
        if (!afterMap.has(path)) removedPaths.push(path);
    }
    addedPaths.sort();
    removedPaths.sort();
    changedPaths.sort();
    mtimeChangedPaths.sort();
    return {
        identical: addedPaths.length === 0 && removedPaths.length === 0
            && changedPaths.length === 0 && mtimeChangedPaths.length === 0,
        addedPaths,
        removedPaths,
        changedPaths,
        mtimeChangedPaths,
        beforeFileCount: before.fileCount,
        afterFileCount: after.fileCount,
        beforeTreeDigest: before.treeDigest,
        afterTreeDigest: after.treeDigest,
    };
}

function readFileReadOnly(absPath) {
    const fd = openSync(absPath, 'r');
    try {
        const chunks = [];
        const buffer = Buffer.alloc(65536);
        let bytesRead = 0;
        for (;;) {
            const count = readSync(fd, buffer, 0, buffer.length, null);
            if (count <= 0) break;
            chunks.push(Buffer.from(buffer.subarray(0, count)));
            bytesRead += count;
        }
        return { bytes: Buffer.concat(chunks, bytesRead), bytesRead };
    } finally {
        closeSync(fd);
    }
}

/**
 * Opens every restored fixture file with a read-only descriptor (`r`), verifies
 * size and sha256 against the profile lock, and compares snapshots before/after
 * (file list, content hashes, byte sizes and mtimes) to prove zero writes.
 */
export function performReadOnlyVerification(targetDir, profile) {
    const before = snapshotDirectory(targetDir);
    const failures = [];
    let filesOpened = 0;
    let bytesRead = 0;
    let hashesVerified = 0;
    for (let index = 0; index < profile.files.length; index += 1) {
        const locked = profile.files[index];
        const abs = resolveInside(targetDir, locked.path);
        if (abs === null || !existsSync(abs)) {
            failures.push({ index, path: locked.path, reason: 'missing' });
            continue;
        }
        const { bytes, bytesRead: count } = readFileReadOnly(abs);
        filesOpened += 1;
        bytesRead += count;
        const digest = sha256Hex(bytes);
        if (digest === locked.sha256 && bytes.length === locked.bytes) {
            hashesVerified += 1;
        } else {
            failures.push({ index, path: locked.path, reason: digest !== locked.sha256 ? 'sha256-mismatch' : 'size-mismatch' });
        }
    }
    const after = snapshotDirectory(targetDir);
    const comparison = compareSnapshots(before, after);
    const allHashesMatchLock = failures.length === 0 && hashesVerified === profile.files.length;
    return {
        ok: allHashesMatchLock,
        mode: 'read-only',
        openFlag: 'r',
        filesOpened,
        bytesRead,
        hashesVerified,
        allHashesMatchLock,
        failures,
        writesPerformed: 0,
        before,
        after,
        comparison,
        noMutationObserved: comparison.identical === true && allHashesMatchLock,
    };
}

/**
 * Copies the read-only restore target into a separate write-probe directory,
 * writes one synthetic marker record (`flag: 'wx'`) there and reads it back.
 * The read-only restore target itself is never passed to a write call.
 */
export function performWriteProbe(readOnlyDir, writeProbeDir, profile) {
    const copiedLockedFileCount = copyLockedBundle(readOnlyDir, writeProbeDir, profile);
    const writeProbeLockBeforeMarker = verifyTrialProfile(profile, writeProbeDir);
    const markerText = canonicalJsonStringify({
        schemaVersion: 1,
        kind: 'phase08-write-probe-marker',
        recordId: MARKER_RECORD_ID,
        synthetic: true,
        scopeLabel: SCOPE_LABEL,
        restoredFileCount: profile.fileCount,
        restoredTotalBytes: profile.totalBytes,
    });
    const markerAbs = resolveInside(writeProbeDir, MARKER_PATH);
    if (markerAbs === null) throw new Error('unsafe-marker-path');
    mkdirSync(dirname(markerAbs), { recursive: true });
    writeFileSync(markerAbs, markerText, { encoding: 'utf8', flag: 'wx' });
    const markerExists = existsSync(markerAbs);
    const readBack = markerExists ? readFileSync(markerAbs, 'utf8') : null;
    const markerSha256 = sha256Hex(Buffer.from(markerText, 'utf8'));
    const readBackSha256 = readBack === null ? null : sha256Hex(Buffer.from(readBack, 'utf8'));
    const markerAbsentInReadOnlyTarget = !existsSync(resolveInside(readOnlyDir, MARKER_PATH));
    const readOnlyReverify = verifyTrialProfile(profile, readOnlyDir);
    return {
        copiedLockedFileCount,
        writeProbeLockBeforeMarker: writeProbeLockBeforeMarker.ok === true,
        markerPath: MARKER_PATH,
        markerRecordId: MARKER_RECORD_ID,
        markerSha256,
        markerWritten: true,
        markerExists,
        markerReadBackMatches: readBack === markerText && readBackSha256 === markerSha256,
        markerAbsentInReadOnlyTarget,
        readOnlyTargetStillVerifiesAgainstLock: readOnlyReverify.ok === true,
    };
}

/* -------------------------------------------------------------------------- */
/* Offline drill orchestration                                                */
/* -------------------------------------------------------------------------- */

function negativeControlRecord(tamperedField, tamperedPath, result) {
    return {
        tampered: true,
        tamperedField,
        tamperedPath,
        rejected: result.ok === false,
        reason: result.reason,
        field: result.field,
        reportedPath: result.path,
        lockedDigestsVerifiedBeforeRejection: result.verifiedDigests,
    };
}

/**
 * Runs the complete offline drill in fresh `os.tmpdir()` directories (origin,
 * tamper, restore, write-probe) and removes them in `finally`. Returns only
 * deterministic content: no temp paths, no clocks, no random values.
 */
export function runOfflineDrill(options = {}) {
    const repoRoot = resolve(options.repoRoot || REPO_ROOT);
    const tempPrefix = options.tempPrefix || 'codenavi-phase08-';
    const tempDirs = [];
    let result;

    const makeTemp = (label) => {
        const dir = mkdtempSync(join(tmpdir(), `${tempPrefix}${label}-`));
        tempDirs.push(dir);
        return dir;
    };

    try {
        const originRoot = makeTemp('origin');
        const tamperRoot = makeTemp('tamper');
        const restoreRoot = makeTemp('restore');
        const writeProbeRoot = makeTemp('writeprobe');
        const originBundleDir = join(originRoot, 'bundle');
        const originProfilePath = join(originRoot, PROFILE_FILE_NAME);

        // 1. Synthetic origin bundle + digest-locked trial profile.
        const bundleInfo = writeSyntheticBundle(originBundleDir);
        const profile = buildTrialProfile(originBundleDir);
        writeTextFile(originProfilePath, canonicalJsonStringify(profile));
        const originBefore = snapshotDirectory(originRoot);

        const originalVerification = verifyTrialProfile(profile, originBundleDir);
        const lockedTotalDigests = originalVerification.verifiedDigests.fileDigests
            + (originalVerification.verifiedDigests.profileSha256 ? 1 : 0)
            + (originalVerification.verifiedDigests.manifestSha256 ? 1 : 0);

        // Negative controls on copies only; the origin bundle/profile are never modified.
        const profileDigestTamperCopy = structuredClone(profile);
        profileDigestTamperCopy.files[1].sha256 = 'f'.repeat(64);
        const profileDigestTamperWithoutRehashResult = verifyTrialProfile(profileDigestTamperCopy, originBundleDir);

        const profileTamperRehashed = structuredClone(profile);
        profileTamperRehashed.files[1].sha256 = sha256Hex(Buffer.from('phase08-tampered-digest', 'utf8'));
        profileTamperRehashed.profileSha256 = computeProfileSha256(profileTamperRehashed);
        const profileDigestTamperWithRehashResult = verifyTrialProfile(profileTamperRehashed, originBundleDir);

        const manifestDigestTamperRehashed = structuredClone(profile);
        manifestDigestTamperRehashed.manifestSha256 = '1'.repeat(64);
        manifestDigestTamperRehashed.profileSha256 = computeProfileSha256(manifestDigestTamperRehashed);
        const manifestDigestTamperWithRehashResult = verifyTrialProfile(manifestDigestTamperRehashed, originBundleDir);

        const manifestTamperDir = join(tamperRoot, 'manifest-byte-tamper');
        copyLockedBundle(originBundleDir, manifestTamperDir, profile);
        const manifestTamperPath = resolveInside(manifestTamperDir, MANIFEST_NAME);
        const manifestOriginalText = readFileSync(manifestTamperPath, 'utf8');
        const manifestTamperedText = manifestOriginalText.replace(BUNDLE_ID, `${BUNDLE_ID.slice(0, -1)}X`);
        if (manifestTamperedText === manifestOriginalText) throw new Error('manifest-tamper-no-op');
        writeFileSync(manifestTamperPath, manifestTamperedText, 'utf8');
        const manifestByteTamperResult = verifyTrialProfile(profile, manifestTamperDir);

        const fixtureTamperDir = join(tamperRoot, 'fixture-byte-tamper');
        copyLockedBundle(originBundleDir, fixtureTamperDir, profile);
        const fixtureTamperPath = resolveInside(fixtureTamperDir, profile.files[0].path);
        const fixtureOriginalText = readFileSync(fixtureTamperPath, 'utf8');
        const fixtureTamperedText = fixtureOriginalText.replace('9001', '9002');
        if (fixtureTamperedText === fixtureOriginalText) throw new Error('fixture-tamper-no-op');
        writeFileSync(fixtureTamperPath, fixtureTamperedText, 'utf8');
        const fixtureByteTamperResult = verifyTrialProfile(profile, fixtureTamperDir);

        const negativeControls = {
            profileDigestTamperWithoutRehash: negativeControlRecord('files[1].sha256', profile.files[1].path, profileDigestTamperWithoutRehashResult),
            profileDigestTamperWithRehash: negativeControlRecord('files[1].sha256', profile.files[1].path, profileDigestTamperWithRehashResult),
            manifestDigestTamperWithRehash: negativeControlRecord('manifestSha256', null, manifestDigestTamperWithRehashResult),
            manifestByteTamper: negativeControlRecord('manifest.json', MANIFEST_NAME, manifestByteTamperResult),
            fixtureByteTamper: negativeControlRecord('files[0].sha256', profile.files[0].path, fixtureByteTamperResult),
        };

        // 2. Restore outside the source environment: distinct temp target dir.
        const restoredCopiedFileCount = copyLockedBundle(originBundleDir, restoreRoot, profile);
        const restoredVerification = verifyTrialProfile(profile, restoreRoot);
        const restoredSnapshot = snapshotDirectory(restoreRoot);
        const originAfterRestore = snapshotDirectory(originRoot);
        const originAfterRestoreComparison = compareSnapshots(originBefore, originAfterRestore);
        const originOutsideRepo = !isPathInside(repoRoot, originRoot);
        const restoreOutsideRepo = !isPathInside(repoRoot, restoreRoot);
        const writeProbeOutsideRepo = !isPathInside(repoRoot, writeProbeRoot);
        const hashMatchPercent = restoredVerification.ok
            ? Math.round((restoredVerification.fileCountVerified / profile.fileCount) * 100)
            : 0;

        // 3. Read-only open verification on the restored target BEFORE any write probe.
        const readOnly = performReadOnlyVerification(restoreRoot, profile);
        const readOnlyPhaseCompleted = readOnly.ok === true && readOnly.noMutationObserved === true;
        const readOnlyBaselineSnapshot = readOnly.after;

        // 4. Write smoke test only on a separate write-probe target copy.
        const writeProbe = performWriteProbe(restoreRoot, writeProbeRoot, profile);
        const readOnlyAfterWriteProbe = snapshotDirectory(restoreRoot);
        const readOnlyPostWriteComparison = compareSnapshots(readOnlyBaselineSnapshot, readOnlyAfterWriteProbe);
        const originAfterAll = snapshotDirectory(originRoot);
        const originFinalComparison = compareSnapshots(originBefore, originAfterAll);

        result = {
            schemaVersion: 1,
            phase: 8,
            title: 'Phase 08 readiness drill — digest-locked trial profile, restore outside source environment, read-only verification before separate-target write',
            scopeLabel: SCOPE_LABEL,
            phaseOrder: [...PHASE_ORDER],
            scope: {
                label: SCOPE_LABEL,
                fixtureKind: 'synthetic-json-files-only',
                storage: 'local-temp-filesystem',
                realSecretsOrPersonalDataIncluded: false,
                realDatabaseUsed: false,
                dockerUsed: false,
                networkUsed: false,
                stagingEnvironmentUsed: false,
            },
            fixture: {
                bundleId: BUNDLE_ID,
                profileId: PROFILE_ID,
                manifestPath: MANIFEST_NAME,
                manifestSha256: bundleInfo.manifestSha256,
                profileSha256: profile.profileSha256,
                fileCount: profile.fileCount,
                totalBytes: profile.totalBytes,
                files: profile.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
            },
            digestLock: {
                originalProfileAccepted: originalVerification.ok === true,
                originalProfileReason: originalVerification.reason,
                originalProfileField: originalVerification.field,
                lockedDigestsVerified: {
                    profileSha256: originalVerification.verifiedDigests.profileSha256,
                    manifestSha256: originalVerification.verifiedDigests.manifestSha256,
                    fileSha256: originalVerification.verifiedDigests.fileDigests,
                    total: lockedTotalDigests,
                },
                originalFileCountVerified: originalVerification.fileCountVerified,
                originalTotalBytesVerified: originalVerification.totalBytesVerified,
                negativeControls,
            },
            restoreOutsideSource: {
                scopeLabel: SCOPE_LABEL,
                sourceOriginOutsideRepo: originOutsideRepo,
                restoredTargetOutsideRepo: restoreOutsideRepo,
                sourceAndTargetDistinct: pathKey(originRoot) !== pathKey(restoreRoot)
                    && pathKey(originBundleDir) !== pathKey(restoreRoot),
                lockedFileCountExpected: profile.fileCount,
                lockedFileCountRestored: restoredVerification.fileCountVerified,
                lockedBytesExpected: profile.totalBytes,
                lockedBytesRestored: restoredVerification.totalBytesVerified,
                lockedFilesCopiedIntoRestoreTarget: restoredCopiedFileCount,
                filesWithMatchingSha256: restoredVerification.verifiedDigests.fileDigests,
                hashMatchPercent,
                manifestRestored: restoredVerification.verifiedDigests.manifestSha256 === true,
                restoredManifestDigestMatchesLock: restoredVerification.manifestSha256 === profile.manifestSha256
                    && restoredVerification.verifiedDigests.manifestSha256 === true,
                restoredProfileLockAccepted: restoredVerification.ok === true,
                allLockedHashesMatchLock: restoredVerification.ok === true
                    && restoredVerification.fileCountVerified === profile.fileCount
                    && restoredVerification.totalBytesVerified === profile.totalBytes,
                sourceFileCountMatchesTarget: originalVerification.fileCountVerified === restoredVerification.fileCountVerified,
                sourceBytesMatchTarget: originalVerification.totalBytesVerified === restoredVerification.totalBytesVerified,
                restoredTargetTreeDigest: restoredSnapshot.treeDigest,
                restoredTargetFileCountIncludingManifest: restoredSnapshot.fileCount,
                restoredTargetBytesIncludingManifest: restoredSnapshot.totalBytes,
                sourceOriginFileCountSnapshot: originBefore.fileCount,
                sourceOriginTreeDigest: originBefore.treeDigest,
                sourceOriginUnchangedAfterRestore: originAfterRestoreComparison.identical === true,
                sourceOriginAddedPathsAfterRestore: originAfterRestoreComparison.addedPaths.length,
                sourceOriginRemovedPathsAfterRestore: originAfterRestoreComparison.removedPaths.length,
                sourceOriginChangedPathsAfterRestore: originAfterRestoreComparison.changedPaths.length,
                sourceOriginMtimeChangedPathsAfterRestore: originAfterRestoreComparison.mtimeChangedPaths.length,
                sourceOriginUntouchedThroughAllPhases: originFinalComparison.identical === true,
                sourceOriginAddedPathsAfterAllPhases: originFinalComparison.addedPaths.length,
                sourceOriginRemovedPathsAfterAllPhases: originFinalComparison.removedPaths.length,
                sourceOriginChangedPathsAfterAllPhases: originFinalComparison.changedPaths.length,
                sourceOriginMtimeChangedPathsAfterAllPhases: originFinalComparison.mtimeChangedPaths.length,
            },
            readOnlyVerification: {
                executedBeforeWriteProbe: readOnlyPhaseCompleted === true,
                mode: readOnly.mode,
                openFlag: readOnly.openFlag,
                filesOpenedReadOnly: readOnly.filesOpened,
                bytesRead: readOnly.bytesRead,
                hashesVerifiedAgainstLock: readOnly.hashesVerified,
                allHashesMatchLock: readOnly.allHashesMatchLock === true,
                snapshotBefore: summarizeSnapshot(readOnly.before),
                snapshotAfter: summarizeSnapshot(readOnly.after),
                fileListUnchanged: readOnly.comparison.addedPaths.length === 0 && readOnly.comparison.removedPaths.length === 0,
                contentHashesUnchanged: readOnly.comparison.changedPaths.length === 0,
                mtimeUnchanged: readOnly.comparison.mtimeChangedPaths.length === 0,
                snapshotIdentical: readOnly.comparison.identical === true,
                writesPerformed: 0,
                noMutationObserved: readOnly.noMutationObserved === true,
            },
            writeProbe: {
                executedAfterReadOnlyVerification: readOnlyPhaseCompleted === true,
                writeProbeTargetOutsideRepo: writeProbeOutsideRepo,
                writeProbeTargetDistinctFromReadOnlyTarget: pathKey(writeProbeRoot) !== pathKey(restoreRoot),
                restoredFilesCopiedIntoWriteProbe: writeProbe.copiedLockedFileCount,
                writeProbeTargetVerifiesAgainstLockBeforeMarker: writeProbe.writeProbeLockBeforeMarker === true,
                markerPath: writeProbe.markerPath,
                markerRecordId: writeProbe.markerRecordId,
                markerSha256: writeProbe.markerSha256,
                markerWritten: writeProbe.markerWritten === true,
                markerExists: writeProbe.markerExists === true,
                markerReadBackMatches: writeProbe.markerReadBackMatches === true,
                markerAbsentInReadOnlyTarget: writeProbe.markerAbsentInReadOnlyTarget === true,
                readOnlyTargetStillVerifiesAgainstLock: writeProbe.readOnlyTargetStillVerifiesAgainstLock === true,
                readOnlyTargetSnapshotBeforeWrite: summarizeSnapshot(readOnlyBaselineSnapshot),
                readOnlyTargetSnapshotAfterWrite: summarizeSnapshot(readOnlyAfterWriteProbe),
                readOnlyTargetFileListUnchanged: readOnlyPostWriteComparison.addedPaths.length === 0
                    && readOnlyPostWriteComparison.removedPaths.length === 0,
                readOnlyTargetHashesUnchanged: readOnlyPostWriteComparison.changedPaths.length === 0,
                readOnlyTargetMtimeUnchanged: readOnlyPostWriteComparison.mtimeChangedPaths.length === 0,
                readOnlyTargetUnchangedAfterWriteProbe: readOnlyPostWriteComparison.identical === true,
            },
            targetSemantics: {
                sourceOrigin: 'Origin trial fixture directory outside the repository; read-only during copy and verification, then compared unchanged.',
                readOnlyRestoreTarget: 'Distinct restore target directory opened read-only with digest verification; no write is issued in this phase.',
                separateWriteProbeTarget: 'Separate copy directory reserved for the synthetic marker write smoke test; never the read-only restore target.',
            },
            tempDirectories: {
                count: tempDirs.length,
                createdUnderSystemTempDir: tempDirs.every((dir) => pathKey(dirname(resolve(dir))) === pathKey(tmpdir())),
                allOutsideRepo: tempDirs.every((dir) => !isPathInside(repoRoot, dir)),
                allDistinct: new Set(tempDirs.map((dir) => pathKey(dir))).size === tempDirs.length,
                allRemovedAfterFinally: false,
            },
            boundaries: {
                scopeLabel: SCOPE_LABEL,
                stagingE12: 'NOT_RUN_STAGING_E12',
                e22RollbackQueuedTurnsTwoVersions: 'NOT_RUN_E22',
                phase98: 'NOT_RUN_PHASE_98',
                springLive: 'NOT_RUN_SPRING_LIVE',
                externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
                githubActionsCi: 'NOT_RUN_CI',
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                g7OwnerSignatures: 'PENDING_HUMAN',
                pgBackRestPitrStagingPg17: 'NOT_RUN',
                httpRestoreAcceptancePrepareVerify: 'NOT_RUN_REQUIRES_RUNNING_ORIGIN_AND_ADMIN_PASSWORD',
            },
        };

        const checks = {
            digestLockAcceptsOriginalProfile: result.digestLock.originalProfileAccepted
                && result.digestLock.lockedDigestsVerified.total === profile.fileCount + 2,
            digestLockRejectsProfileDigestTamper:
                negativeControls.profileDigestTamperWithoutRehash.rejected
                && negativeControls.profileDigestTamperWithoutRehash.reason === 'profile-digest-mismatch'
                && negativeControls.profileDigestTamperWithoutRehash.field === 'profileSha256',
            digestLockRejectsRehashedFileDigestTamper:
                negativeControls.profileDigestTamperWithRehash.rejected
                && negativeControls.profileDigestTamperWithRehash.reason === 'file-digest-mismatch'
                && negativeControls.profileDigestTamperWithRehash.field === 'files[1].sha256',
            digestLockRejectsRehashedManifestDigestTamper:
                negativeControls.manifestDigestTamperWithRehash.rejected
                && negativeControls.manifestDigestTamperWithRehash.reason === 'manifest-digest-mismatch'
                && negativeControls.manifestDigestTamperWithRehash.field === 'manifestSha256',
            digestLockRejectsManifestByteTamper:
                negativeControls.manifestByteTamper.rejected
                && negativeControls.manifestByteTamper.reason === 'manifest-digest-mismatch'
                && negativeControls.manifestByteTamper.field === 'manifestSha256',
            digestLockRejectsFixtureByteTamper:
                negativeControls.fixtureByteTamper.rejected
                && negativeControls.fixtureByteTamper.reason === 'file-digest-mismatch'
                && negativeControls.fixtureByteTamper.field === 'files[0].sha256',
            restoreOutsideSourceAllHashesMatchLock: result.restoreOutsideSource.allLockedHashesMatchLock
                && result.restoreOutsideSource.hashMatchPercent === 100,
            restoreOutsideSourceCountsAndBytesMatch: result.restoreOutsideSource.sourceFileCountMatchesTarget
                && result.restoreOutsideSource.sourceBytesMatchTarget,
            restoreOutsideSourceLeavesOriginUntouched: result.restoreOutsideSource.sourceOriginUnchangedAfterRestore
                && result.restoreOutsideSource.sourceOriginUntouchedThroughAllPhases,
            readOnlyOpenVerificationPassed: result.readOnlyVerification.executedBeforeWriteProbe
                && result.readOnlyVerification.allHashesMatchLock,
            readOnlyPhaseNoMutation: result.readOnlyVerification.noMutationObserved,
            writeProbeExecutedAfterReadOnly: result.writeProbe.executedAfterReadOnlyVerification,
            writeProbeMarkerReadBackMatches: result.writeProbe.markerWritten
                && result.writeProbe.markerExists && result.writeProbe.markerReadBackMatches,
            writeProbeOnSeparateTarget: result.writeProbe.writeProbeTargetDistinctFromReadOnlyTarget
                && result.writeProbe.writeProbeTargetOutsideRepo,
            originalRestoreTargetUnchangedAfterWriteProbe: result.writeProbe.readOnlyTargetUnchangedAfterWriteProbe
                && result.writeProbe.readOnlyTargetStillVerifiesAgainstLock
                && result.writeProbe.markerAbsentInReadOnlyTarget,
            allTempDirectoriesOutsideRepoAndDistinct: result.tempDirectories.allOutsideRepo
                && result.tempDirectories.allDistinct && result.tempDirectories.createdUnderSystemTempDir,
        };
        result.checks = checks;
        result.checksPassed = Object.values(checks).every((value) => value === true);
    } finally {
        for (const dir of tempDirs) {
            rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }
        if (result) {
            result.tempDirectories.allRemovedAfterFinally = tempDirs.every((dir) => !existsSync(dir));
        }
    }
    return canonicalize(result);
}

export async function runAudit(options = {}) {
    const drill = runOfflineDrill(options);
    return canonicalize(drill);
}

function parseCliArgs(argv) {
    const options = { out: resolve(REPO_ROOT, EVIDENCE_PATH), stdout: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--out') {
            const value = argv[index + 1];
            if (typeof value !== 'string' || value.startsWith('--')) throw new Error('--out requires a path');
            options.out = resolve(process.cwd(), value);
            options.stdout = false;
            index += 1;
        } else if (arg === '--stdout') {
            options.stdout = true;
            options.out = null;
        } else {
            throw new Error(`Unknown CLI argument: ${arg}`);
        }
    }
    return options;
}

const invokedDirectly = typeof process.argv[1] === 'string'
    && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
    const args = parseCliArgs(process.argv.slice(2));
    const evidence = await runAudit();
    const text = canonicalJsonStringify(evidence);
    if (args.stdout || args.out === null) {
        process.stdout.write(text);
    } else {
        mkdirSync(dirname(args.out), { recursive: true });
        writeFileSync(args.out, text, 'utf8');
    }
}
