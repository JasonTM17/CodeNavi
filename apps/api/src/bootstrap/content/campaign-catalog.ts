import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CampaignLevel, CampaignManifest } from '../../platform/contracts/ports.ts';

const CAMPAIGN_TRACKS = [
    { dir: 'system-design', key: 'world', pillar: 'system_design' },
    { dir: 'design-patterns', key: 'patternFamily', pillar: 'design_pattern' },
];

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
                    worlds: manifest.worlds.map((world) => ({ id: String(world.id), maxStars: Number(world.maxStars) || 0, ...world })),
                    levels: manifest.levels.map((level) => ({
                        levelId: String(level.levelId),
                        worldId: String(level.worldId),
                        chapterId: String(level.chapterId),
                        isBoss: level.isBoss === true,
                        pillar: String(level.pillar),
                        ...(typeof level.title === 'string' ? { title: level.title } : {}),
                        ...(typeof level.difficulty === 'string' ? { difficulty: level.difficulty } : {}),
                        ...(Array.isArray(level.topics)
                            ? { topics: level.topics.filter((topic) => typeof topic === 'string').slice(0, 12) }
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
            const worldId = String(entry[track.key] ?? `${track.dir}-default`);
            levels.push({
                levelId: String(problemId),
                worldId,
                chapterId: `${worldId}-c01`,
                isBoss: false,
                pillar: track.pillar,
                ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
                ...(typeof entry.difficulty === 'string' ? { difficulty: entry.difficulty } : {}),
                ...(Array.isArray(entry.topics || entry.tags)
                    ? { topics: (entry.topics || entry.tags).filter((topic) => typeof topic === 'string').slice(0, 12) }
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
