import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CONTRACT_VERSION } from '@codenavi/contracts';
import type { CodeNaviService } from '../application/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../domain/validation.cjs');

export interface CatalogEntry {
    problemId: number;
    track: 'algorithms' | 'sql' | 'system-design' | 'design-patterns';
    slug: string;
    manifest: any;
}

const TRACK_SPECS: Array<{
    dir: 'algorithms' | 'sql' | 'system-design' | 'design-patterns';
    file: string;
}> = [
    { dir: 'algorithms', file: 'problem.json' },
    { dir: 'sql', file: 'manifest.json' },
    { dir: 'system-design', file: 'problem.json' },
    { dir: 'design-patterns', file: 'problem.json' },
];

export function loadCatalogManifests(problemsDir: string): CatalogEntry[] {
    const entries: CatalogEntry[] = [];
    let problemId = 1;
    for (const track of TRACK_SPECS) {
        const trackDir = join(problemsDir, track.dir);
        if (!existsSync(trackDir)) continue;
        const folders = readdirSync(trackDir, { withFileTypes: true })
            .filter((d) => d.isDirectory() && /^\d{2}-/.test(d.name))
            .map((d) => d.name)
            .sort();
        for (const slug of folders) {
            const filePath = join(trackDir, slug, track.file);
            if (!existsSync(filePath)) continue;
            const raw = JSON.parse(readFileSync(filePath, 'utf8'));
            const manifest = domain.validateManifest(raw);
            entries.push({ problemId: problemId++, track: track.dir, slug, manifest });
        }
    }
    return entries;
}

function deterministicRevisionId(problemId: number): string {
    return `00000000-0000-4000-8000-${String(problemId).padStart(12, '0')}`;
}

export interface SeedOptions {
    domainId?: string;
    ownerUid?: number;
    problemsDir: string;
    validateAll?: boolean;
    rosterGraceMs?: number;
}

// Containers for a split deployment start together, so a web-only tier can reach the seeder before
// the judging tier has written its first registration. Bounded wait, never an unbounded retry.
export const ROSTER_GRACE_MS = 15_000;

export async function seedDevCatalog(
    service: CodeNaviService,
    options: SeedOptions,
): Promise<{ seeded: number; total: number; tracks: Record<string, number> }> {
    const domainId = options.domainId || 'default';
    const ownerUid = options.ownerUid ?? 1;
    const entries = loadCatalogManifests(options.problemsDir);
    // Certification identity comes from the shared registry, not this process's roster. A tier that
    // only serves HTTP must publish the certificates the judging tier actually earned, otherwise a
    // split deployment seeds 67 problems nobody is allowed to submit against.
    let certified = await service.sharedCapabilityMap();
    const graceDeadline = Date.now() + (options.rosterGraceMs ?? 0);
    const refreshRoster = async () => {
        if (certified.size || Date.now() >= graceDeadline) return;
        await delay(Math.min(500, graceDeadline - Date.now()));
        certified = await service.sharedCapabilityMap();
    };
    const usable = (cap: any) => !!cap?.verified && !!cap?.cancellationSafe;
    const executesLocally = (mode: string, runtimeId: string) => usable(service.capabilities.get(`${mode}:${runtimeId}`));
    const tracks: Record<string, number> = {
        algorithms: 0,
        sql: 0,
        'system-design': 0,
        'design-patterns': 0,
    };
    let seeded = 0;

    for (const entry of entries) {
        tracks[entry.track] = (tracks[entry.track] || 0) + 1;
        const digest = domain.digest(entry.manifest);
        const existing = await service.activeRevision(domainId, entry.problemId);
        if (existing && existing.digest === digest) continue;

        await service.createProblemDoc(domainId, ownerUid, entry.manifest, {
            problemId: entry.problemId,
            hidden: entry.manifest.mode === 'system_design',
        });

        await refreshRoster();
        // Validation runs the reference and mutant solutions through the local roster, so it cannot
        // be handed to another process the way a published certificate can.
        const allRuntimesLocal = entry.manifest.runtimes.every((runtimeId: string) =>
            executesLocally(entry.manifest.mode, runtimeId),
        );

        if (
            entry.manifest.mode === 'system_design' &&
            allRuntimesLocal &&
            (options.validateAll !== false)
        ) {
            const draft = await service.createDraft(domainId, entry.problemId, ownerUid, entry.manifest);
            await service.validateDraft(domainId, entry.problemId, draft.revisionId, ownerUid);
            await service.publish(domainId, entry.problemId, draft.revisionId, ownerUid);
            seeded++;
            continue;
        }

        if (options.validateAll && allRuntimesLocal) {
            const draft = await service.createDraft(domainId, entry.problemId, ownerUid, entry.manifest);
            await service.validateDraft(domainId, entry.problemId, draft.revisionId, ownerUid);
            await service.publish(domainId, entry.problemId, draft.revisionId, ownerUid);
            seeded++;
            continue;
        }

        const runtimesCert: Record<string, any> = {};
        for (const runtimeId of entry.manifest.runtimes) {
            const cap = certified.get(`${entry.manifest.mode}:${runtimeId}`);
            if (!usable(cap)) continue;
            runtimesCert[runtimeId] = {
                executorVersion: cap.version,
                runtimeDigest: cap.runtimeDigest,
                referencePassed: true,
                mutantsRejected: true,
                evidenceRef: cap.evidenceRef,
            };
        }

        const now = new Date();
        const revisionId = deterministicRevisionId(entry.problemId);
        await service.revisions.updateOne(
            { _id: revisionId },
            {
                $setOnInsert: {
                    _id: revisionId,
                    domainId,
                    problemId: entry.problemId,
                    manifest: entry.manifest,
                    digest,
                    status: 'published',
                    createdBy: ownerUid,
                    createdAt: now,
                    publishedAt: now,
                    publishedBy: ownerUid,
                    controlEpoch: 1,
                    certificate: {
                        contractVersion: CONTRACT_VERSION,
                        manifestDigest: digest,
                        runtimes: runtimesCert,
                        validatedAt: now,
                        validatedBy: ownerUid,
                    },
                },
            },
            { upsert: true },
        );
        await service.publications.updateOne(
            { domainId, problemId: entry.problemId },
            {
                $set: {
                    domainId,
                    problemId: entry.problemId,
                    revisionId,
                    digest,
                    epoch: 1,
                    updatedAt: now,
                    updatedBy: ownerUid,
                },
            },
            { upsert: true },
        );
        await service.problems.updateOne(
            { domainId, docId: entry.problemId },
            { $set: { hidden: false, 'codenavi.managed': true, 'codenavi.epoch': 1 } },
        );
        seeded++;
    }

    return { seeded, total: entries.length, tracks };
}
