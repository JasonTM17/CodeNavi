import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { campaignFromCatalogs } from '../../apps/api/src/bootstrap/content/campaign-catalog.ts';

/**
 * The generated campaign manifest is read as-is by the game map, so the loader
 * owes it a normalized shape: string ids, a non-negative whole star budget and a
 * title. A world with no usable id is dropped instead of becoming "undefined".
 */
test('a readable campaign manifest keeps normalized worlds over raw fields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'codenavi-campaign-'));
    try {
        const file = join(dir, 'campaign.json');
        await writeFile(file, JSON.stringify({
            worlds: [
                { id: 7, maxStars: 12, title: 'Foundations', pillar: 'algorithm' },
                // A numeric id used to be stringified then overwritten by the spread.
                { id: 42, maxStars: -3, title: '' },
                // Fractional and string star counts normalize to a whole, non-negative budget.
                { id: ' advanced ', maxStars: 8.7, title: '  ' },
                { id: '', maxStars: 5 },
                { maxStars: 5 },
                null,
            ],
            levels: [
                { levelId: 1, worldId: 7, chapterId: 'c01', pillar: 'algorithm', isBoss: true, title: 'Two sum' },
                { levelId: 2, worldId: 7, chapterId: 'c01', pillar: 'algorithm' },
            ],
        }), 'utf8');

        const manifest = campaignFromCatalogs(dir, file);
        assert.deepEqual(
            manifest.worlds.map((world) => world.id),
            ['7', '42', 'advanced'],
            'numeric ids become strings, blank ids are dropped',
        );
        assert.deepEqual(manifest.worlds.map((world) => world.maxStars), [12, 0, 8]);
        assert.deepEqual(
            manifest.worlds.map((world) => world.title),
            ['Foundations', '42', 'advanced'],
            'a missing or blank title falls back to the id',
        );

        assert.deepEqual(
            manifest.levels.map((level) => [level.levelId, level.worldId, level.pillar, level.isBoss]),
            [['1', '7', 'algorithm', true], ['2', '7', 'algorithm', false]],
        );
        assert.equal(manifest.levels[0].title, 'Two sum');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('the committed campaign manifest still yields 12 worlds and 99 levels', () => {
    const campaign = fileURLToPath(new URL('../../content/game/campaign.json', import.meta.url));
    const manifest = campaignFromCatalogs(fileURLToPath(new URL('../../content', import.meta.url)), campaign);
    assert.equal(manifest.worlds.length, 12);
    assert.equal(manifest.levels.length, 99);
    assert.equal(manifest.levels.filter((level) => level.isBoss).length, 14, 'the certified content has fourteen boss levels');
    for (const world of manifest.worlds) {
        assert.equal(typeof world.id, 'string');
        assert.ok(world.id.length > 0);
        assert.ok(Number.isSafeInteger(world.maxStars) && world.maxStars > 0);
    }
});
