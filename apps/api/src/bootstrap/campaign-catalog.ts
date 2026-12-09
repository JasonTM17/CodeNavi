import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CampaignLevel, CampaignManifest } from '../platform/ports.ts';

const CAMPAIGN_TRACKS = [
    { dir: 'system-design', key: 'world', pillar: 'system_design' },
    { dir: 'design-patterns', key: 'patternFamily', pillar: 'design_pattern' },
];

/**
 * Derives the campaign manifest from the published problem catalogs so the progression spine
 * has something to project before Phase 5 ships the explicit `content/game/campaign.json`.
 * Chapters and bosses are placeholders here on purpose: one chapter per world, no boss. When
 * the real manifest exists it is used instead, and the derived fallback keeps existing levels
 * addressable rather than silently dropping them.
 */
export function campaignFromCatalogs(problemsDir: string): CampaignManifest {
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
            levels.push({ levelId: String(problemId), worldId, chapterId: `${worldId}-c01`, isBoss: false, pillar: track.pillar });
        }
    }
    levels.sort((a, b) => Number(a.levelId) - Number(b.levelId));
    const worlds = [...new Set(levels.map((level) => level.worldId))].map((id) => ({
        id,
        maxStars: levels.filter((level) => level.worldId === id).length * 3,
    }));
    return { worlds, levels };
}
