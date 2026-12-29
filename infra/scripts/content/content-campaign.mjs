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
const PATTERN_WORLD_ORDER = ['patterns-creational', 'patterns-structural', 'patterns-behavioral', 'patterns-resilience'];
const PILLAR_ORDER = ['system_design', 'design_pattern', 'algorithm', 'sql'];
const WORLD_TITLES = {
    'world-1-surge': 'Nền tảng',
    'world-2-bottleneck': 'Hệ thống tải cao',
    'world-3-chaos': 'World 3: Chaos & Multi-AZ Resilience',
    'world-4-ai': 'World 4: AI / RAG & Token Governance',
    'patterns-creational': 'Design Patterns · Creational',
    'patterns-structural': 'Design Patterns · Structural',
    'patterns-behavioral': 'Design Patterns · Behavioral',
    'patterns-resilience': 'Design Patterns · Resilience',
    'algo-1-foundations': 'Nền tảng thuật toán',
    'algo-2-advanced': 'Thuật toán nâng cao',
    'sql-1-analytics': 'SQL Analytics',
    'sql-2-advanced': 'SQL nâng cao',
};
const ALGORITHM_WORLDS = { foundations: 'algo-1-foundations', advanced: 'algo-2-advanced' };
const SQL_WORLDS = { analytics: 'sql-1-analytics', advanced: 'sql-2-advanced' };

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
    '13-global-static-download-hub': ['cdn', 'cache', 'origin-shield'],
    '14-search-autocomplete-burst': ['cache', 'read-replica', 'guardrails'],
    '15-notification-fanout-burst': ['queue', 'background-job', 'connection-pool'],
    '16-payment-webhook-storm': ['rate-limiting', 'backoff', 'queue', 'connection-pool'],
    '17-rolling-deploy-zero-downtime': ['rolling-deploy', 'health-check', 'multi-zone'],
    '18-multitenant-sharded-analytics': ['sharding', 'hot-shard', 'queue', 'failover'],
    '19-enterprise-vector-rag-scale': ['rag', 'vector-search', 'semantic-cache', 'model-routing'],
    '20-codereview-agent-fleet': ['agent-loop-cost', 'guardrails', 'multi-zone', 'token-cost'],
};

function catalogOf(track) {
    const path = join(PROBLEMS, track, 'catalog.json');
    if (!existsSync(path)) return [];
    return JSON.parse(readFileSync(path, 'utf8')).problems ?? [];
}

function problemOf(track, slug, file = 'problem.json') {
    const path = join(PROBLEMS, track, ...(file.includes('/') ? [file] : [slug, file]));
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
    for (const entry of catalogOf('algorithms')) {
        const manifest = problemOf('algorithms', entry.slug);
        const advanced = Number(entry.problemId) >= 68;
        const chapterId = advanced
            ? `${ALGORITHM_WORLDS.advanced}-c01`
            : `${ALGORITHM_WORLDS.foundations}-c0${Number(entry.problemId) <= 10 ? 1 : 2}`;
        levels.push({
            levelId: String(entry.problemId),
            pillar: 'algorithm',
            track: 'algorithms',
            slug: entry.slug,
            worldId: advanced ? ALGORITHM_WORLDS.advanced : ALGORITHM_WORLDS.foundations,
            chapterId,
            title: manifest?.title ?? entry.title,
            difficulty: manifest?.difficulty ?? 'medium',
            topics: (manifest?.tags ?? [])
                .filter((tag) => !['easy', 'medium', 'hard'].includes(String(tag).toLowerCase()))
                .slice(0, 4),
            budget: { hard: null, silver: null, gold: null },
            status: 'published',
        });
    }
    for (const entry of catalogOf('sql')) {
        const slug = entry.id ?? entry.slug;
        const manifest = problemOf('sql', slug, entry.manifest ?? `${slug}/manifest.json`);
        const advanced = Number(entry.problemId) >= 80;
        const chapterId = advanced
            ? `${SQL_WORLDS.advanced}-c01`
            : `${SQL_WORLDS.analytics}-c0${Number(entry.problemId) <= 30 ? 1 : 2}`;
        levels.push({
            levelId: String(entry.problemId),
            pillar: 'sql',
            track: 'sql',
            slug,
            worldId: advanced ? SQL_WORLDS.advanced : SQL_WORLDS.analytics,
            chapterId,
            title: manifest?.title ?? entry.title,
            difficulty: manifest?.difficulty ?? 'medium',
            topics: (manifest?.tags ?? []).slice(0, 4),
            budget: { hard: null, silver: null, gold: null },
            status: 'published',
        });
    }
    // World order follows the declared pillar order, then id (which encodes chapter order for
    // puzzle worlds). Levels inside a world stay numeric so chapters remain contiguous.
    const worldIds = [...new Set(levels.map((level) => level.worldId))].sort((a, b) => {
        const pillarA = levels.find((level) => level.worldId === a).pillar;
        const pillarB = levels.find((level) => level.worldId === b).pillar;
        if (pillarA !== pillarB) return PILLAR_ORDER.indexOf(pillarA) - PILLAR_ORDER.indexOf(pillarB);
        if (pillarA === 'design_pattern') {
            const rankA = PATTERN_WORLD_ORDER.indexOf(a);
            const rankB = PATTERN_WORLD_ORDER.indexOf(b);
            if (rankA !== -1 && rankB !== -1) return rankA - rankB;
            if (rankA !== -1) return -1;
            if (rankB !== -1) return 1;
        }
        return String(a).localeCompare(String(b));
    });
    const worldOrder = new Map(worldIds.map((id, index) => [id, index]));
    levels.sort(
        (a, b) =>
            worldOrder.get(a.worldId) - worldOrder.get(b.worldId) ||
            Number(a.levelId) - Number(b.levelId),
    );
    const chapters = [...new Set(levels.map((level) => level.chapterId))];
    for (const chapter of chapters) {
        const inChapter = levels.filter((level) => level.chapterId === chapter);
        inChapter.forEach((level, index) => {
            level.isBoss = index === inChapter.length - 1;
        });
    }
    // Group by pillar so world unlocking stays inside a campaign: stars earned on one
    // pillar must never gate another pillar's map, or the four pillars become one
    // invisible dependency.
    const worlds = worldIds.map((id) => ({
        id,
        pillar: levels.find((level) => level.worldId === id).pillar,
        title: WORLD_TITLES[id] ?? id,
        maxStars: levels.filter((level) => level.worldId === id).length * 3,
    }));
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
