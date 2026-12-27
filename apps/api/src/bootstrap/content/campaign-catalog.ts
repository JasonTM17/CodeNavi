import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CampaignLevel, CampaignManifest } from '../../platform/contracts/ports.ts';

const CAMPAIGN_TRACKS = [
    { dir: 'system-design', key: 'world', pillar: 'system_design', file: 'problem.json' },
    { dir: 'design-patterns', key: 'patternFamily', pillar: 'design_pattern', file: 'problem.json' },
    { dir: 'algorithms', key: null, pillar: 'algorithm', file: 'problem.json' },
    { dir: 'sql', key: null, pillar: 'sql', file: 'manifest.json' },
];

function fallbackWorld(track: (typeof CAMPAIGN_TRACKS)[number], entry: any, problemId: number) {
    if (track.key) {
        const key = String(entry?.[track.key] ?? `${track.dir}-default`);
        return { worldId: key, chapterId: `${key}-c01` };
    }
    if (track.pillar === 'algorithm') {
        const advanced = problemId >= 68;
        const worldId = advanced ? 'algo-2-advanced' : 'algo-1-foundations';
        const chapterId = advanced
            ? `${worldId}-c01`
            : `${worldId}-c0${problemId <= 10 ? 1 : 2}`;
        return { worldId, chapterId };
    }
    const advanced = problemId >= 80;
    const worldId = advanced ? 'sql-2-advanced' : 'sql-1-analytics';
    const chapterId = advanced ? `${worldId}-c01` : `${worldId}-c0${problemId <= 30 ? 1 : 2}`;
    return { worldId, chapterId };
}

/** A campaign world id is usable only as a non-empty string or a finite number. */
function normalizeWorldId(value: unknown): string | null {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed === '' ? null : trimmed;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return null;
}

/** Star budget: a positive integer, otherwise zero (never a negative or fractional gauge). */
function normalizeMaxStars(value: unknown): number {
    const stars = Math.trunc(Number(value));
    return Number.isFinite(stars) && stars > 0 ? stars : 0;
}

/**
 * Loads the campaign manifest. `content/game/campaign.json` is authoritative once Phase 5 has
 * generated it; until then (or if it is unreadable) the manifest is derived from the published
 * catalogs so existing levels stay addressable instead of silently disappearing from the map.
 */
export function campaignFromCatalogs(problemsDir: string, campaignFile?: string): CampaignManifest {
    if (campaignFile && existsSync(campaignFile)) {
        try {
            const manifest = JSON.parse(readFileSync(campaignFile, 'utf8'));
            if (Array.isArray(manifest?.worlds) && Array.isArray(manifest?.levels)) {
                return {
                    // The normalized fields come last: a world that carries a numeric id or a
                    // negative star count must not overwrite them through the spread.
                    worlds: manifest.worlds.flatMap((world: any) => {
                        const id = normalizeWorldId(world?.id);
                        if (id === null) return [];
                        return [{
                            ...world,
                            id,
                            maxStars: normalizeMaxStars(world?.maxStars),
                            title: typeof world?.title === 'string' && world.title.trim() ? world.title : id,
                        }];
                    }),
                    levels: manifest.levels.map((level: any) => ({
                        levelId: String(level.levelId),
                        worldId: String(level.worldId),
                        chapterId: String(level.chapterId),
                        isBoss: level.isBoss === true,
                        pillar: String(level.pillar),
                        ...(typeof level.title === 'string' ? { title: level.title } : {}),
                        ...(typeof level.difficulty === 'string' ? { difficulty: level.difficulty } : {}),
                        ...(Array.isArray(level.topics)
                            ? { topics: level.topics.filter((topic: unknown) => typeof topic === 'string').slice(0, 12) }
                            : {}),
                    })),
                };
            }
        } catch {
            // A malformed manifest falls back to the derivation rather than blanking the map.
        }
    }
    const levels: CampaignLevel[] = [];
    for (const track of CAMPAIGN_TRACKS) {
        const catalogPath = join(problemsDir, track.dir, 'catalog.json');
        if (!existsSync(catalogPath)) continue;
        let catalog: any;
        try {
            catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
        } catch {
            continue;
        }
        for (const entry of catalog?.problems ?? []) {
            const problemId = Number.isSafeInteger(entry?.problemId) ? entry.problemId : null;
            if (problemId === null) continue;
            const slug = String(entry.slug ?? entry.id ?? '');
            const manifestPath = join(problemsDir, track.dir, slug, track.file);
            let manifest: any = null;
            if (slug && existsSync(manifestPath)) {
                try {
                    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
                } catch {
                    manifest = null;
                }
            }
            const { worldId, chapterId } = fallbackWorld(track, entry, problemId);
            const tags = Array.isArray(manifest?.tags) ? manifest.tags : entry.tags;
            levels.push({
                levelId: String(problemId),
                worldId,
                chapterId,
                isBoss: false,
                pillar: track.pillar,
                ...(typeof (manifest?.title ?? entry.title) === 'string' ? { title: manifest?.title ?? entry.title } : {}),
                ...(typeof (manifest?.difficulty ?? entry.difficulty) === 'string'
                    ? { difficulty: manifest?.difficulty ?? entry.difficulty }
                    : {}),
                ...(Array.isArray(tags)
                    ? {
                          topics: tags
                              .filter((topic: unknown) => typeof topic === 'string')
                              .filter((topic: string) => topic !== 'easy' && topic !== 'medium' && topic !== 'hard')
                              .slice(0, 4),
                      }
                    : {}),
            });
        }
    }
    levels.sort((a, b) => Number(a.levelId) - Number(b.levelId));
    const worlds = [...new Set(levels.map((level) => level.worldId))].map((id) => ({
        id,
        maxStars: levels.filter((level) => level.worldId === id).length * 3,
        title: id,
        pillar: levels.find((level) => level.worldId === id)?.pillar,
    }));
    return { worlds, levels };
}
