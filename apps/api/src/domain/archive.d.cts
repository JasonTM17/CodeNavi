/**
 * Static contract for `archive.cjs`, the bounded single-manifest ZIP importer
 * (see ADR 0014). `readManifestZip` returns the parsed manifest, which callers
 * validate with `domain.validateManifest`; the archive layer only owns framing,
 * checksum and path safety.
 *
 * Keep the member list identical to `archive.cjs`; `tests/api/domain-contract.test.ts`
 * fails when the two drift apart.
 */

declare const archiveRules: {
    readManifestZip(buffer: unknown): any;
    crc32(buffer: unknown): number;
    MAX_ARCHIVE: number;
};

export = archiveRules;
