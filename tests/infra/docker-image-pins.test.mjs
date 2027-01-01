// Supply-chain guard: every compose image reference must carry a registry digest and
// must match infra/docker/images.lock.json byte-for-byte, so neither the mutable tag
// nor the lock entry can be repointed upstream without failing here.
// It also guards the live audits under infra/release: their pins must be derived from the
// lock through infra/release/lib/image-pins.mjs, never re-typed as `sha256:<64 hex>` literals,
// and every lock key they ask for must exist in the lock.
// Finally it keeps packages/contracts/version-lock-v1.json on the shipped pins: the catalogue
// must name the lock's repository:tag and carry the lock's index digest, never its own copy.
// Offline by design: no network, no Docker daemon, no extra dependencies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import { lockedImageDigest, lockedImageKeys, lockedImageName } from '../../infra/release/lib/image-pins.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const COMPOSE_PATH = resolve(ROOT, 'infra/docker/compose.yaml');
const LOCK_PATH = resolve(ROOT, 'infra/docker/images.lock.json');
const VERSION_LOCK_PATH = resolve(ROOT, 'packages/contracts/version-lock-v1.json');
const RELEASE_DIR = resolve(ROOT, 'infra/release');
const IMAGE_PINS_MODULE = resolve(RELEASE_DIR, 'lib/image-pins.mjs');

const DIGEST = 'sha256:[0-9a-f]{64}';
// `repo:tag@sha256:<64 hex>` (registry hosts and namespaces allowed, no whitespace).
const PINNED_REF = new RegExp(`^[^\\s@]+@${DIGEST}$`);
const COMPOSE_DEFAULT = /^\$\{([A-Z0-9_]+):-([^}]*)\}$/;

const composeLines = readFileSync(COMPOSE_PATH, 'utf8').split('\n');
const lockText = readFileSync(LOCK_PATH, 'utf8');

function readLock() {
    try {
        return JSON.parse(lockText);
    } catch (error) {
        return assert.fail(`infra/docker/images.lock.json must parse as JSON: ${error.message}`);
    }
}

// `image:` only ever appears inside a `services:` entry, so the nearest two-space
// `name:` header above the line owns it.
function imageEntries() {
    const entries = [];
    let service = '(unknown service)';
    for (const [index, raw] of composeLines.entries()) {
        const line = raw.replace(/\r$/, '');
        const header = /^ {2}([A-Za-z0-9_.-]+):$/.exec(line);
        if (header) service = header[1];
        const image = /^ {4}image:(.*)$/.exec(line);
        if (image) entries.push({ service, line: index + 1, value: image[1].trim().replace(/^(['"])(.*)\1$/, '$2') });
    }
    return entries;
}

test('every compose.yaml image reference is digest-pinned', () => {
    const entries = imageEntries();
    assert.ok(entries.length >= 9, `compose.yaml must expose the stack image references (found ${entries.length})`);
    for (const entry of entries) {
        const composeDefault = COMPOSE_DEFAULT.exec(entry.value);
        const reference = composeDefault ? composeDefault[2] : entry.value;
        assert.match(
            reference,
            PINNED_REF,
            `service ${entry.service} (compose.yaml:${entry.line}) image must be repo:tag@${DIGEST}, got: ${entry.value}`,
        );
    }
});

test('every compose image default is byte-identical to infra/docker/images.lock.json', () => {
    const lock = readLock();
    for (const entry of imageEntries()) {
        const composeDefault = COMPOSE_DEFAULT.exec(entry.value);
        assert.ok(
            composeDefault,
            `service ${entry.service} (compose.yaml:${entry.line}) image must use the \${KEY:-default} form: ${entry.value}`,
        );
        const [, key, value] = composeDefault;
        assert.equal(
            lock.images[key],
            value,
            `images.lock.json images.${key} must equal the compose default of service ${entry.service}: lock=${lock.images[key]} compose=${value}`,
        );
    }
});

test('infra/docker/images.lock.json keeps registry provenance and digest form', () => {
    const lock = readLock();
    for (const field of ['resolvedAt', 'source', 'verified']) {
        assert.equal(typeof lock[field], 'string', `images.lock.json ${field} must stay present`);
        assert.ok(lock[field].length > 0, `images.lock.json ${field} must not be empty`);
    }
    const entries = Object.entries(lock.images ?? {});
    assert.ok(entries.length >= 10, `images.lock.json must lock the whole stack (found ${entries.length})`);
    for (const [key, value] of entries) {
        assert.match(key, /^[A-Z0-9_]+$/, `images.lock.json image key ${key} must be an env-var name`);
        assert.match(value, new RegExp(`^[^@]+@${DIGEST}$`), `images.lock.json ${key} must be digest-pinned, got: ${value}`);
    }
});

// --- version-lock-v1 catalogue gate -------------------------------------------------------
// packages/contracts/version-lock-v1.json is the catalogue that contract tests, the Android app
// and the design/token audits read. It used to describe images the stack never shipped
// (`postgres:17.12@sha256:00bac32e...`, `python:3.12.16-slim-bookworm@sha256:632b142d...`) while
// compose.yaml and images.lock.json shipped `postgres:17-bookworm` and `python:3.12-slim-bookworm`.
// The owner ruling of 2027-01-01 is to mirror the shipping pins and keep them equal, so derive
// every expectation from the lock and name the exact field that drifted.
const VERSION_LOCK_ENTRIES = [
    {
        label: 'postgresAndHa.postgresql',
        key: 'CODENAVI_POSTGRES_IMAGE',
        nameField: 'dockerImage',
        digestField: 'imageIndexSha256',
        manifestField: 'linuxAmd64ManifestSha256',
    },
    {
        label: 'workers.python',
        key: 'PYTHON_IMAGE',
        nameField: 'dockerBaseImage',
        digestField: 'imageIndexSha256',
        manifestField: 'linuxAmd64ManifestSha256',
    },
];

function versionLock() {
    let text;
    try {
        text = readFileSync(VERSION_LOCK_PATH, 'utf8');
    } catch (error) {
        return assert.fail(`packages/contracts/version-lock-v1.json must stay readable: ${error.message}`);
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        return assert.fail(`packages/contracts/version-lock-v1.json must parse as JSON: ${error.message}`);
    }
}

function versionLockSection(entry) {
    const lock = versionLock();
    const section = entry.label === 'workers.python' ? lock.workers?.python : lock.postgresAndHa?.postgresql;
    assert.equal(
        typeof section,
        'object',
        `version-lock-v1.json must keep ${entry.label} (${entry.nameField}/${entry.digestField})`,
    );
    assert.ok(section !== null, `version-lock-v1.json must keep ${entry.label}`);
    return section;
}

test('version-lock-v1.json names the repository:tag images.lock.json pins', () => {
    for (const entry of VERSION_LOCK_ENTRIES) {
        const section = versionLockSection(entry);
        const expected = lockedImageName(entry.key);
        assert.equal(
            section[entry.nameField],
            expected,
            `version-lock-v1.json ${entry.label}.${entry.nameField} must name the image ${entry.key} pins: version-lock=${section[entry.nameField]} images.lock=${expected}`,
        );
        assert.doesNotMatch(
            String(section[entry.nameField]),
            /@sha256:/,
            `version-lock-v1.json ${entry.label}.${entry.nameField} must stay a repo:tag (${entry.digestField} carries the digest)`,
        );
        assert.match(
            String(section[entry.nameField]),
            /^[^@\s]+$/,
            `version-lock-v1.json ${entry.label}.${entry.nameField} must be a repository:tag, got: ${section[entry.nameField]}`,
        );
    }
});

test('version-lock-v1.json carries the exact digest images.lock.json pins', () => {
    for (const entry of VERSION_LOCK_ENTRIES) {
        const section = versionLockSection(entry);
        const expected = lockedImageDigest(entry.key);
        assert.equal(
            section[entry.digestField],
            expected,
            `version-lock-v1.json ${entry.label}.${entry.digestField} must equal images.lock.json images.${entry.key} digest: version-lock=${section[entry.digestField]} images.lock=${expected}`,
        );
        assert.match(
            String(section[entry.digestField]),
            new RegExp(`^${DIGEST}$`),
            `version-lock-v1.json ${entry.label}.${entry.digestField} must stay a ${DIGEST} digest`,
        );
        // The per-platform manifest is resolved from the registry, not from the lock, so only its
        // form is checkable offline: it must be a digest and must not be the multi-arch index.
        assert.match(
            String(section[entry.manifestField]),
            new RegExp(`^${DIGEST}$`),
            `version-lock-v1.json ${entry.label}.${entry.manifestField} must stay a ${DIGEST} digest`,
        );
        assert.notEqual(
            section[entry.manifestField],
            section[entry.digestField],
            `version-lock-v1.json ${entry.label}.${entry.manifestField} must be the linux/amd64 manifest digest, not the ${entry.key} index digest`,
        );
    }
});

// `repo:tag@sha256:<64 hex>` typed into an audit is exactly the drift this lane removed:
// those literals described images the product does not ship. Resolve pins through the shared
// reader instead (code only - evidence JSON, docs and the reader module itself are exempt).
const LITERAL_DIGEST = /sha256:[0-9a-f]{64}/;

function releaseCodeFiles(dir = RELEASE_DIR) {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) return releaseCodeFiles(full);
        return entry.isFile() && entry.name.endsWith('.mjs') ? [full] : [];
    });
}

test('no infra/release module re-hard-codes a sha256 image digest', () => {
    const offenders = [];
    for (const file of releaseCodeFiles()) {
        if (file === IMAGE_PINS_MODULE) continue;
        for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
            if (LITERAL_DIGEST.test(line)) offenders.push(`${relative(ROOT, file)}:${index + 1}`);
        }
    }
    assert.deepEqual(
        offenders,
        [],
        `pin images through infra/release/lib/image-pins.mjs (lockedImageRef/lockedImageDigest); literal digests found: ${offenders.join(', ')}`,
    );
});

// A `lockedImage*(<key>)` call is how an audit asks the lock for a pin; the key must be a
// literal so the ask is auditable, and it must exist in the lock.
const LOCKED_KEY_CALL = /lockedImage(?:Ref|Digest|Name)\(/g;
const LOCKED_KEY_LITERAL = /lockedImage(?:Ref|Digest|Name)\(\s*'([A-Z0-9_]+)'/g;

test('every lock key an infra/release module asks for exists in images.lock.json', () => {
    const keys = lockedImageKeys();
    const referenced = new Set();
    const dynamic = [];
    // The reader module declares these helpers; every other module that calls them is an audit ask.
    for (const file of releaseCodeFiles().filter((candidate) => candidate !== IMAGE_PINS_MODULE)) {
        const text = readFileSync(file, 'utf8');
        const where = relative(ROOT, file);
        const calls = [...text.matchAll(LOCKED_KEY_CALL)].length;
        const literals = [...text.matchAll(LOCKED_KEY_LITERAL)];
        for (const [, key] of literals) referenced.add(key);
        if (calls !== literals.length) dynamic.push(where);
    }
    assert.deepEqual(dynamic, [], `derive every pin from a literal lock key so the ask is auditable: ${dynamic.join(', ')}`);
    assert.ok(referenced.size >= 3, `infra/release must derive the shipped engine pins from the lock (found ${referenced.size} keys)`);
    for (const key of ['CODENAVI_POSTGRES_IMAGE', 'CODENAVI_MYSQL_IMAGE', 'PYTHON_IMAGE']) {
        assert.ok(referenced.has(key), `infra/release must ask the lock for ${key}`);
    }
    const missing = [...referenced].filter((key) => !keys.includes(key)).sort();
    assert.deepEqual(missing, [], `keys asked for by infra/release but absent from images.lock.json: ${missing.join(', ')}`);
    for (const key of referenced) {
        assert.match(lockedImageDigest(key), new RegExp(`^${DIGEST}$`), `${key} must resolve to a pinned digest`);
    }
    assert.ok(keys.length >= 10, `images.lock.json must stay the full-stack SSOT (found ${keys.length} keys)`);
});

// --- Python test-code pin gate --------------------------------------------------------------
// The SQL worker suites and the tutor-index suites boot real engines, so their refs are shipping
// pins too. They must resolve them through tests/support/docker_image_lock.py - the Python twin of
// infra/release/lib/image-pins.mjs - because they used to carry their own `postgres:17@sha256:00bac32e...`,
// `mysql:8.4@sha256:40cbe63f...` and tag-less `postgres@sha256:00bac32e...` literals while the lock
// ships `postgres:17-bookworm` and `mysql:8.4`. Synthetic refs the unit tests build on purpose
// (`"postgres:17@sha256:" + "a" * 64`) never close the literal with the hex digits, so they are
// not pins and stay allowed. The reader module itself is the only exemption.
const PY_READER = resolve(ROOT, 'tests/support/docker_image_lock.py');
const PY_PIN_LITERAL = /["'](?:postgres|mysql)[^"'\s@]*@sha256:[0-9a-f]{64}["']/;
const PY_READER_IMPORT = /from docker_image_lock import locked_image_(?:ref|digest)/;
const PY_LOCK_ASK = /locked_image_(?:ref|digest|name)\(\s*"([A-Z0-9_]+)"/g;

// Every suite that boots an engine, the lock key it must ask for and the symbol it keeps, so the
// rest of each file (and any future reader) sees the same `PINNED_IMAGES` / `PG17_IMAGE` shape.
const PY_DERIVED_PINS = [
    {
        file: 'tests/sql/test_tc63_sql_curriculum_dual_dialect.py',
        symbol: 'PINNED_IMAGES',
        keys: ['CODENAVI_SQL_SANDBOX_PG_IMAGE', 'CODENAVI_SQL_SANDBOX_MYSQL_IMAGE'],
    },
    {
        file: 'tests/sql/test_sql_defect_regressions.py',
        symbol: 'PINNED_IMAGES',
        keys: ['CODENAVI_SQL_SANDBOX_PG_IMAGE', 'CODENAVI_SQL_SANDBOX_MYSQL_IMAGE'],
    },
    { file: 'workers/tutor-index/tests/pg_harness.py', symbol: 'PG17_IMAGE', keys: ['POSTGRES_IMAGE'] },
    { file: 'workers/tutor-index/tests/test_tc93.py', symbol: 'PG17_IMAGE', keys: ['POSTGRES_IMAGE'] },
];

function pythonTestFiles() {
    const files = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = resolve(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && entry.name.endsWith('.py')) files.push(full);
        }
    };
    walk(resolve(ROOT, 'tests'));
    for (const entry of readdirSync(resolve(ROOT, 'workers'), { withFileTypes: true })) {
        const testsDir = resolve(ROOT, 'workers', entry.name, 'tests');
        if (entry.isDirectory() && existsSync(testsDir) && statSync(testsDir).isDirectory()) walk(testsDir);
    }
    return files;
}

test('Python test code derives engine pins from images.lock.json', () => {
    const readerText = readFileSync(PY_READER, 'utf8');
    assert.match(
        readerText,
        /images\.lock\.json/,
        'tests/support/docker_image_lock.py must be the reader of infra/docker/images.lock.json',
    );
    for (const helper of ['locked_image_ref', 'locked_image_digest', 'locked_image_keys']) {
        assert.match(readerText, new RegExp(`def ${helper}\\(`), `the lock reader must expose ${helper}`);
    }
    assert.match(
        readerText,
        /sha256:\[0-9a-f\]\{64\}/,
        'the lock reader must reject a reference without a sha256:<64 hex> digest instead of falling back to a tag',
    );

    const offenders = [];
    for (const file of pythonTestFiles()) {
        if (file === PY_READER) continue;
        for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
            if (PY_PIN_LITERAL.test(line)) offenders.push(`${relative(ROOT, file)}:${index + 1}`);
        }
    }
    assert.deepEqual(
        offenders,
        [],
        `resolve engine pins through tests/support/docker_image_lock.py (locked_image_ref/locked_image_digest); literal engine pins found: ${offenders.join(', ')}`,
    );

    const lockKeys = lockedImageKeys();
    for (const entry of PY_DERIVED_PINS) {
        const text = readFileSync(resolve(ROOT, entry.file), 'utf8');
        assert.match(text, PY_READER_IMPORT, `${entry.file} must import the images.lock.json reader`);
        assert.match(text, new RegExp(`\\b${entry.symbol} = `), `${entry.file} must keep the ${entry.symbol} symbol`);
        for (const key of entry.keys) {
            assert.match(
                text,
                new RegExp(`locked_image_ref\\(\\s*"${key}"\\s*\\)`),
                `${entry.file} must derive a pin from ${key} through the lock reader`,
            );
            assert.ok(lockKeys.includes(key), `${entry.file} asks for ${key}, which images.lock.json must declare`);
            assert.match(lockedImageDigest(key), new RegExp(`^${DIGEST}$`), `${key} must resolve to a pinned digest`);
        }
    }

    const asked = new Set();
    for (const file of pythonTestFiles()) {
        for (const [, key] of readFileSync(file, 'utf8').matchAll(PY_LOCK_ASK)) asked.add(key);
    }
    assert.ok(asked.size >= 3, `Python test code must ask the lock for the shipped engine pins (found ${asked.size} keys)`);
    const missing = [...asked].filter((key) => !lockKeys.includes(key)).sort();
    assert.deepEqual(missing, [], `keys asked for by Python test code but absent from images.lock.json: ${missing.join(', ')}`);
    for (const key of ['CODENAVI_SQL_SANDBOX_PG_IMAGE', 'CODENAVI_SQL_SANDBOX_MYSQL_IMAGE', 'POSTGRES_IMAGE']) {
        assert.ok(asked.has(key), `Python test code must ask the lock for ${key}`);
    }
});
