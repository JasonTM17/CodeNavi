import { components } from './components.ts';
import { systemPaths } from './system.ts';
import { identityPaths } from './identity.ts';
import { auditPaths } from './audit.ts';
import { judgingPaths } from './judging.ts';
import { leaderboardPaths } from './leaderboard.ts';
import { catalogPaths } from './catalog.ts';
import { submissionPaths } from './submission.ts';
import { contestPaths } from './contest.ts';
import { authoringPaths } from './authoring.ts';
import { gamePaths } from './game.ts';

/** Compose the complete OpenAPI 3.1.0 document from domain-owned path modules. */
export function buildOpenApiDocument() {
    return {
        openapi: '3.1.0',
        info: {
            title: 'CodeNavi API',
            version: '1.0.0',
            description:
                'Standalone modular-monolith HTTP API for CodeNavi (algorithm, SQL, design-pattern, and system-design judging, authoring, contests, game campaign, and operational probes).',
        },
        servers: [{ url: '/', description: 'Current origin' }],
        tags: [
            { name: 'System', description: 'Liveness, readiness, metrics, and contract discovery.' },
            { name: 'Identity', description: 'Sessions, local credentials, email verification, OIDC, and user status.' },
            { name: 'Catalog', description: 'Published problem discovery and learner bookmarks.' },
            { name: 'Submissions', description: 'Idempotent run/submit admission, history, cancellation, and rejudge.' },
            { name: 'Judging', description: 'Shared executor capability advertisement and operations overview.' },
            { name: 'Authoring', description: 'Draft problem revisions, validation, publishing, import, and export.' },
            { name: 'Contests', description: 'Contest lifecycle, registration, scoreboard replay, and clarifications.' },
            { name: 'Leaderboard', description: 'Replay-derived practice leaderboard.' },
            { name: 'Game', description: 'Campaign progression map, profile, daily run budget, and hints.' },
            { name: 'Audit', description: 'Read-only staff operational audit trail.' },
        ],
        components,
        paths: {
            ...systemPaths,
            ...identityPaths,
            ...auditPaths,
            ...judgingPaths,
            ...leaderboardPaths,
            ...catalogPaths,
            ...submissionPaths,
            ...contestPaths,
            ...authoringPaths,
            ...gamePaths,
        },
    };
}
