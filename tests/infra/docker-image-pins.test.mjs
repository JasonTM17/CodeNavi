// Supply-chain guard: every compose image reference must carry a registry digest and
// must match infra/docker/images.lock.json byte-for-byte, so neither the mutable tag
// nor the lock entry can be repointed upstream without failing here.
// Offline by design: no network, no Docker daemon, no extra dependencies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const COMPOSE_PATH = resolve(ROOT, 'infra/docker/compose.yaml');
const LOCK_PATH = resolve(ROOT, 'infra/docker/images.lock.json');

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
