/**
 * Single reader for infra/docker/images.lock.json.
 *
 * The lock is the SSOT for the container images this project ships and the images its live
 * audits boot. Audits used to hard-code `repo:tag@sha256:...` literals, which drifted from the
 * lock (and from compose) without anything failing: `python-sql-phase16` and
 * `sql-readonly-phase49` pinned `postgres:17@sha256:00bac32e...` while the lock and
 * compose.yaml ship `postgres:17-bookworm@sha256:1eff563f...`, so their committed evidence
 * described an image the product does not ship. Resolve every pin through this module instead,
 * and let `tests/infra/docker-image-pins.test.mjs` fail on a literal pin that reappears.
 *
 * Fail-closed by design: a missing key, a non-string value or a reference without a 40/64-hex
 * digest throws here rather than silently falling back to a mutable tag. No network, no Docker,
 * no cwd assumptions - the lock is resolved from this module's location unless a root is given.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..', '..');
export const LOCK_RELATIVE_PATH = path.join('infra', 'docker', 'images.lock.json');

const DIGEST = /^(?:[0-9a-f]{64}|sha256:[0-9a-f]{64})$/;

function readLock(root) {
    const lockPath = path.join(root, LOCK_RELATIVE_PATH);
    let text;
    try {
        text = fs.readFileSync(lockPath, 'utf8');
    } catch (error) {
        throw new Error(`Cannot read ${LOCK_RELATIVE_PATH}: ${error.message}`);
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new Error(`${LOCK_RELATIVE_PATH} must parse as JSON: ${error.message}`);
    }
}

const cache = new Map();

function images(root) {
    const key = path.resolve(root);
    if (!cache.has(key)) {
        const lock = readLock(key);
        if (!lock || typeof lock.images !== 'object' || lock.images === null) {
            throw new Error(`${LOCK_RELATIVE_PATH} must expose an "images" object`);
        }
        cache.set(key, lock.images);
    }
    return cache.get(key);
}

/** Full pinned reference (`repo:tag@sha256:<64 hex>`) for a lock key, e.g. `POSTGRES_IMAGE`. */
export function lockedImageRef(key, root = DEFAULT_ROOT) {
    const ref = images(root)[key];
    if (typeof ref !== 'string' || !ref.trim()) {
        throw new Error(`Missing lock entry "${key}" in ${LOCK_RELATIVE_PATH}`);
    }
    const trimmed = ref.trim();
    const at = trimmed.lastIndexOf('@');
    if (at <= 0 || !DIGEST.test(trimmed.slice(at + 1))) {
        throw new Error(`Lock entry "${key}" is not digest-pinned: ${trimmed}`);
    }
    return trimmed;
}

/** Digest only (`sha256:<64 hex>`) for a lock key. */
export function lockedImageDigest(key, root = DEFAULT_ROOT) {
    const ref = lockedImageRef(key, root);
    return ref.slice(ref.lastIndexOf('@') + 1);
}

/** Repository and tag without the digest (`repo:tag`) for a lock key. */
export function lockedImageName(key, root = DEFAULT_ROOT) {
    const ref = lockedImageRef(key, root);
    return ref.slice(0, ref.lastIndexOf('@'));
}

/** Every key the lock declares, sorted - lets a gate name what it is allowed to pin. */
export function lockedImageKeys(root = DEFAULT_ROOT) {
    return Object.keys(images(root)).sort();
}
