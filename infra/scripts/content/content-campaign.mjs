#!/usr/bin/env node
// Generates content/game/campaign.json from the published catalogs, then checks the curve.
//
// The manifest is derived, never hand-maintained: if it disagreed with the directories on disk,
// the campaign map and the certification gate would drift apart silently. Levels that exist only
// as campaign slots (the Phase 8 expansion) stay `status: draft` and are never seeded.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const PROBLEMS = join(ROOT, 'content', 'problems');
const GAME = join(ROOT, 'content', 'game');
const OUT = join(GAME, 'campaign.json');
const CHECK = process.argv.includes('--check');

const WORLD_ORDER = ['world-1-surge', 'world-2-bottleneck', 'world-3-chaos', 'world-4-ai'];
const WORLD_TITLES = {
    'world-1-surge': 'Nền tảng',
    'world-2-bottleneck': 'Hệ thống tải cao',
    'world-3-chaos': 'World 3: Chaos & Multi-AZ Resilience',
    'world-4-ai': 'World 4: AI / RAG & Token Governance',
    'patterns-creational': 'Design Patterns · Creational',
    'patterns-structural': 'Design Patterns · Structural',
    'patterns-behavioral': 'Design Patterns · Behavioral',
    'patterns-resilience': 'Design Patterns · Resilience',
};

// Chapter split for the levels that exist today. Phase 8 adds the remaining chapters of the 13.
const CHAPTERS = {
    'world-1-surge': 'w1-c01',
    'world-2-bottleneck': 'w2-c01',
    'world-3-chaos': 'w3-c01',
    'world-4-ai': 'w4-c01',
};

const TOPIC_BY_SLUG = {
    '01-viral-blog-launch': ['cache', 'cdn', 'scale-out'],
    '02-media-feed-bandwidth': ['cdn', 'origin-shield', 'scale-out'],
    '03-cache-stampede-midnight': ['cache', 'queue', 'background-job'],
    '04-flash-sale-tsunami': ['queue', 'rate-limiting', 'scale-out'],
    '05-connection-pool-apocalypse': ['connection-pool', 'read-replica'],
    '06-order-outbox-reliability': ['queue', 'sharding'],
    '07-friday-primary-failover': ['failover', 'read-replica'],
    '08-hot-tenant-sharding': ['sharding', 'partitioning'],
    '09-global-realtime-leaderboard': ['queue', 'cache', 'multi-zone'],
    '10-rag-support-copilot': ['rag', 'vector-search', 'token-cost'],
    '11-prompt-flood-defense': ['guardrails', 'token-cost', 'model-routing'],
    '12-autonomous-agent-harness': ['agent-loop-cost', 'guardrails'],
};

function catalogOf(track) {
    const path = join(PROBLEMS, track, 'catalog.json');
    if (!existsSync(path)) return [];
    return JSON.parse(readFileSync(path, 'utf8')).problems ?? [];
}

function problemOf(track, slug) {
    const path = join(PROBLEMS, track, slug, 'problem.json');
    if (!existsSync(path)) return null;
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return null;
    }
}

function build() {
    const levels = [];
    for (const entry of catalogOf('system-design')) {
        const worldId = WORLD_ORDER.includes(entry.world) ? entry.world : WORLD_ORDER[0];
        const sla = problemOf('system-design', entry.slug)?.systemDesign?.sla ?? {};
        levels.push({
            levelId: String(entry.problemId),
            pillar: 'system_design',
            track: 'system-design',
            slug: entry.slug,
            worldId,
            chapterId: CHAPTERS[worldId],
            title: entry.title,
            difficulty: entry.difficulty,
            topics: TOPIC_BY_SLUG[entry.slug] ?? [],
            budget: {
                hard: sla.hardBudgetUsd ?? entry.hardBudgetUsd ?? null,
                silver: sla.silverBudgetUsd ?? entry.silverBudgetUsd ?? null,
                gold: sla.goldBudgetUsd ?? entry.goldBudgetUsd ?? null,
            },
            status: 'published',
        });
    }
    for (const entry of catalogOf('design-patterns')) {
        levels.push({
            levelId: String(entry.problemId),
            pillar: 'design_pattern',
            track: 'design-patterns',
            slug: entry.slug,
            worldId: `patterns-${entry.patternFamily ?? 'mixed'}`,
            chapterId: `patterns-${entry.patternFamily ?? 'mixed'}-c01`,
            title: entry.title,
            difficulty: entry.difficulty,
            topics: [entry.patternFamily ?? 'pattern'],
            budget: { hard: null, silver: null, gold: null },
            status: 'published',
        });
    }
    levels.sort((a, b) => Number(a.levelId) - Number(b.levelId));
    const chapters = [...new Set(levels.map((level) => level.chapterId))].sort();
    for (const chapter of chapters) {
        const inChapter = levels.filter((level) => level.chapterId === chapter);
        inChapter.forEach((level, index) => {
            level.isBoss = index === inChapter.length - 1;
        });
    }
    const worlds = [...new Set(levels.map((level) => level.worldId))].map((id) => ({
        id,
        pillar: levels.find((level) => level.worldId === id).pillar,
        title: WORLD_TITLES[id] ?? id,
        maxStars: levels.filter((level) => level.worldId === id).length * 3,
    }));
    // Group by pillar so world unlocking stays inside a campaign: stars earned on patterns
    // must never gate the system-design map, or the two pillars become one invisible dependency.
    worlds.sort((a, b) => (a.pillar === b.pillar ? a.id.localeCompare(b.id) : a.pillar.localeCompare(b.pillar)));
    return {
        contractVersion: 1,
        generator: 'infra/scripts/content/content-campaign.mjs',
        totals: { worlds: worlds.length, chapters: chapters.length, levels: levels.length },
        rules: { worldUnlockStarRatio: 0.7, dailyRunQuota: 100, timezone: 'Asia/Ho_Chi_Minh', solutionHintStarCap: 1 },
        worlds,
        levels,
    };
}

const manifest = build();
const serialized = `${JSON.stringify(manifest, null, 2)}\n`;

if (CHECK) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (current !== serialized) {
        console.error('CAMPAIGN_STALE content/game/campaign.json does not match the catalogs on disk; run node infra/scripts/content/content-campaign.mjs');
        process.exit(1);
    }
} else {
    mkdirSync(GAME, { recursive: true });
    writeFileSync(OUT, serialized);
}

// Curve check: within a chapter exactly one boss closes it, and the published difficulty must
// not go backwards. Absolute budgets are deliberately not compared across levels - a later
// level is allowed (and often wants) a tighter ceiling, so cost only has to be monotonic
// *within* a level, which the certifier's threshold gate already enforces.
const DIFFICULTY_ORDER = { easy: 0, medium: 1, hard: 2 };
const failures = [];
const byChapter = {};
for (const level of manifest.levels) (byChapter[level.chapterId] ||= []).push(level);
for (const [chapter, levels] of Object.entries(byChapter)) {
    const bosses = levels.filter((level) => level.isBoss);
    if (bosses.length !== 1) failures.push(`${chapter}: expected exactly one boss, found ${bosses.length}`);
    if (bosses[0] !== levels[levels.length - 1]) failures.push(`${chapter}: the boss must be the last level`);
    let previousDifficulty = -1;
    for (const level of levels) {
        // Only the authored system-design chapters promise a rising difficulty curve. Pattern
        // chapters follow the pattern family's pedagogical order, where an easy pattern can
        // legitimately come after a hard one.
        if (level.pillar !== 'system_design') continue;
        const rank = DIFFICULTY_ORDER[level.difficulty] ?? -1;
        if (rank < previousDifficulty) failures.push(`${level.slug}: difficulty ${level.difficulty} follows a harder level`);
        previousDifficulty = Math.max(previousDifficulty, rank);
    }
}

if (failures.length) {
    console.error(`CAMPAIGN_CURVE_FAILED ${failures.length} issue(s)`);
    for (const failure of failures.slice(0, 20)) console.error(`  ${failure}`);
    process.exit(1);
}
console.log(
    `CAMPAIGN_OK worlds=${manifest.totals.worlds} chapters=${manifest.totals.chapters} levels=${manifest.totals.levels}${CHECK ? ' check=stale-free' : ''}`,
);
