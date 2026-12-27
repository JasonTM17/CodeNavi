import { createHash } from 'node:crypto';

/**
 * Evidence identity helpers shared by every judge track. These are pure
 * platform primitives: track-local attestation rules stay in their executor
 * track, while the commit/SHA-256/digest vocabulary has one explicit home so
 * one track never imports another track's internal module.
 */
export function isSha256Identity(value: unknown): value is `sha256:${string}` {
    return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

export function isReleaseCommit(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
}

export function sha256EvidenceDigest(bytes: Uint8Array): `sha256:${string}` {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}
