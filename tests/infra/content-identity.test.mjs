import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadCatalogManifests } from '../../apps/api/src/bootstrap/content/problem-seeder.ts';

/**
 * Content identity gate. `problemId` used to be assigned by directory position, which
 * meant adding a level silently renumbered every published problem behind it and
 * orphaned the records, bookmarks and revisions that already referenced those ids.
 * These cases pin the opposite property: stamped ids are authoritative, insertion is
 * identity-preserving, and the pre-stamping positional order still falls out unchanged.
 */

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PROBLEMS = join(ROOT, 'content', 'problems');
const TRACKS = ['algorithms', 'sql', 'system-design', 'design-patterns'];

function idsByTrack(entries) {
    const out = {};
    for (const entry of entries) (out[entry.track] ||= []).push(entry.problemId);
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.sort((a, b) => a - b)]));
}

function freshCopy() {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-identity-'));
    cpSync(PROBLEMS, join(dir, 'problems'), { recursive: true });
    return dir;
}

test('every catalog entry stamps an explicit problemId and the set is exactly 1..99', () => {
    const entries = loadCatalogManifests(PROBLEMS);
    assert.equal(entries.length, 99);
    const ids = entries.map((entry) => entry.problemId).sort((a, b) => a - b);
    assert.deepEqual(ids, Array.from({ length: 99 }, (_, index) => index + 1));

    const ranges = idsByTrack(entries);
    assert.deepEqual(ranges.algorithms, [...Array.from({ length: 20 }, (_, i) => i + 1), ...Array.from({ length: 12 }, (_, i) => i + 68)]);
    assert.deepEqual(ranges.sql, [...Array.from({ length: 20 }, (_, i) => i + 21), ...Array.from({ length: 12 }, (_, i) => i + 80)]);
    assert.deepEqual(ranges['system-design'], [...Array.from({ length: 12 }, (_, i) => i + 41), ...Array.from({ length: 8 }, (_, i) => i + 92)]);
    assert.deepEqual(ranges['design-patterns'], Array.from({ length: 15 }, (_, i) => i + 53));

    for (const track of TRACKS) {
        const catalog = JSON.parse(readFileSync(join(PROBLEMS, track, 'catalog.json'), 'utf8'));
        for (const entry of catalog.problems) {
            assert.ok(Number.isSafeInteger(entry.problemId), `${track}/${entry.slug ?? entry.id} misses problemId`);
        }
    }
});

test('inserting a level between two published ones shifts no existing id', () => {
    const dir = freshCopy();
    try {
        const before = loadCatalogManifests(join(dir, 'problems'));
        const trackDir = join(dir, 'problems', 'system-design');
        cpSync(join(trackDir, '05-connection-pool-apocalypse'), join(trackDir, '05-inserted-probe'), { recursive: true });

        const after = loadCatalogManifests(join(dir, 'problems'));
        assert.equal(after.length, before.length + 1);

        const beforeIds = new Map(before.map((entry) => [`${entry.track}/${entry.slug}`, entry.problemId]));
        for (const entry of before) {
            const match = after.find((candidate) => `${candidate.track}/${candidate.slug}` === `${entry.track}/${entry.slug}`);
            assert.equal(match.problemId, beforeIds.get(`${entry.track}/${entry.slug}`), `id moved for ${entry.slug}`);
        }
        const inserted = after.find((entry) => entry.slug === '05-inserted-probe');
        assert.equal(inserted.problemId, 100, 'an unstamped level must land above the stamped range');
        assert.deepEqual(
            after.map((entry) => entry.problemId).sort((a, b) => a - b),
            Array.from({ length: 100 }, (_, index) => index + 1),
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('removing the stamps falls back to the original positional order', () => {
    const dir = freshCopy();
    try {
        for (const track of TRACKS) {
            const path = join(dir, 'problems', track, 'catalog.json');
            const catalog = JSON.parse(readFileSync(path, 'utf8'));
            for (const entry of catalog.problems) delete entry.problemId;
            writeFileSync(path, JSON.stringify(catalog, null, 2) + '\n');
        }
        const entries = loadCatalogManifests(join(dir, 'problems'));
        assert.deepEqual(
            entries.map((entry) => entry.problemId),
            Array.from({ length: 99 }, (_, index) => index + 1),
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a duplicated problemId fails the seed instead of silently aliasing two problems', () => {
    const dir = freshCopy();
    try {
        const path = join(dir, 'problems', 'system-design', 'catalog.json');
        const catalog = JSON.parse(readFileSync(path, 'utf8'));
        catalog.problems[1].problemId = catalog.problems[0].problemId;
        writeFileSync(path, JSON.stringify(catalog, null, 2) + '\n');
        assert.throws(() => loadCatalogManifests(join(dir, 'problems')), /Duplicate problemId/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
