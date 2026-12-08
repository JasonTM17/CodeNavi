import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike } from '../../repositories/store.ts';
import type { CodeNaviService } from '../core/codenavi-service.ts';
import { contestPhase, freezeInstant, projectStandings } from './project.ts';
import { CONTEST_SLUG_PATTERN } from './types.ts';
import type {
    ContestDoc,
    ContestProblemRef,
    ContestRecordInput,
    ContestVisibility,
    PublicContest,
    Standings,
    StandingsView,
} from './types.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const CREATE_KEYS = new Set(['title', 'slug', 'startAt', 'endAt', 'freezeMinutes', 'visibility', 'problemIds']);
const REQUIRED_KEYS = ['title', 'slug', 'startAt', 'endAt', 'problemIds'];
const MIN_DURATION_MS = 5 * 60 * 1000;
const MAX_DURATION_MS = 14 * 24 * 60 * 60 * 1000;
const MIN_FREEZE_MINUTES = 0;
const MAX_FREEZE_MINUTES = 180;
const MIN_PROBLEMS = 1;
const MAX_PROBLEMS = 26;

const newContestId = () => randomBytes(12).toString('hex');

function reject(code: string, status = 400): never {
    domain.fail(code, status);
    throw new Error(code);
}

function parseInstant(value: unknown): Date | null {
    if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null;
    const parsed = new Date(value);
    if (Number.isNaN(+parsed) || parsed.toISOString() !== value) return null;
    return parsed;
}

/**
 * Unmounted draft. Live contests are `apps/api/src/domain/contest.cjs` plus
 * `CodeNaviService`; do not register these routes in `app.ts`.
 *
 * Contest lifecycle and replay-safe standings projection.
 *
 * Contests are CodeNavi-owned entities: there is no second user system and no
 * score counter. Standings are always re-derived from authoritative submission
 * records through projectStandings (./project.ts), never incremented here.
 */
export class ContestService {
    private readonly core: CodeNaviService;
    private readonly contests: CollectionLike<ContestDoc>;
    private readonly registrations: CollectionLike<any>;

    constructor(core: CodeNaviService) {
        this.core = core;
        this.contests = core.store.collection('codenavi.contests');
        this.registrations = core.store.collection('codenavi.contest_registrations');
    }

    async initialize(): Promise<void> {
        await this.contests.createIndex({ domainId: 1, slug: 1 }, { unique: true });
        await this.contests.createIndex({ domainId: 1, startAt: -1 });
        await this.registrations.createIndex({ domainId: 1, contestId: 1, uid: 1 }, { unique: true });
    }

    async create(domainId: string, actor: AuthUser, body: unknown): Promise<PublicContest> {
        this.requireSignedIn(actor);
        if (!actor.permissions.author) reject('PERMISSION_DENIED', 403);

        const src: Record<string, unknown> = domain.plain(body) ? (body as Record<string, unknown>) : {};
        for (const key of Object.keys(src)) {
            if (!CREATE_KEYS.has(key)) reject('UNEXPECTED_FIELD', 400);
        }
        for (const key of REQUIRED_KEYS) {
            if (!Object.hasOwn(src, key) || src[key] === undefined) reject('INVALID_CONTEST', 400);
        }

        const rawTitle = src.title;
        const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
        if (title.length < 1 || title.length > 120 || CONTROL_CHARS.test(typeof rawTitle === 'string' ? rawTitle : '')) {
            reject('INVALID_CONTEST', 400);
        }

        const slug = src.slug;
        if (typeof slug !== 'string' || slug.length > 64 || !CONTEST_SLUG_PATTERN.test(slug)) {
            reject('INVALID_CONTEST', 400);
        }

        const startAt = parseInstant(src.startAt);
        const endAt = parseInstant(src.endAt);
        if (!startAt || !endAt || !(startAt.getTime() < endAt.getTime())) reject('INVALID_CONTEST', 400);
        const durationMs = endAt.getTime() - startAt.getTime();
        if (durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS) reject('INVALID_CONTEST_WINDOW', 400);

        const freezeRaw = src.freezeMinutes === undefined ? 0 : src.freezeMinutes;
        if (
            !Number.isSafeInteger(freezeRaw) ||
            (freezeRaw as number) < MIN_FREEZE_MINUTES ||
            (freezeRaw as number) > MAX_FREEZE_MINUTES ||
            (freezeRaw as number) * 60000 >= durationMs
        ) {
            reject('INVALID_CONTEST_WINDOW', 400);
        }
        const freezeMinutes = freezeRaw as number;

        const visibility: ContestVisibility = src.visibility === undefined ? 'public' : (src.visibility as ContestVisibility);
        if (visibility !== 'public' && visibility !== 'private') reject('INVALID_CONTEST', 400);

        const problemIds = src.problemIds;
        if (
            !Array.isArray(problemIds) ||
            problemIds.length < MIN_PROBLEMS ||
            problemIds.length > MAX_PROBLEMS ||
            !problemIds.every((id) => Number.isSafeInteger(id) && id >= 1) ||
            new Set(problemIds).size !== problemIds.length
        ) {
            reject('INVALID_CONTEST_PROBLEMS', 400);
        }

        const problems: ContestProblemRef[] = [];
        for (let i = 0; i < problemIds.length; i++) {
            const problemId = problemIds[i];
            const pdoc = await this.core.getProblemDoc(domainId, problemId);
            if (!pdoc || !this.core.canViewProblem(pdoc, actor)) reject('PROBLEM_NOT_FOUND', 404);
            const revision = await this.core.activeRevision(domainId, problemId);
            if (!revision || revision.status !== 'published') reject('PROBLEM_NOT_PUBLISHED', 404);
            problems.push({ problemId, label: String.fromCharCode(65 + i) });
        }

        if (await this.contests.findOne({ domainId, slug })) reject('CONTEST_SLUG_TAKEN', 409);

        const now = new Date();
        const doc: ContestDoc = {
            _id: newContestId(),
            domainId,
            slug,
            title,
            status: 'draft',
            visibility,
            startAt,
            endAt,
            freezeMinutes,
            ownerId: actor.id,
            problems,
            createdAt: now,
            updatedAt: now,
        };
        try {
            await this.contests.insertOne(doc);
        } catch (error: any) {
            if (error?.code === 11000) reject('CONTEST_SLUG_TAKEN', 409);
            throw error;
        }
        return this.toPublic(domainId, doc, actor);
    }

    async list(domainId: string, actor: AuthUser): Promise<{ items: PublicContest[] }> {
        const docs = await this.contests.find({ domainId }).sort({ startAt: -1 }).toArray();
        const registrations = await this.registrations.find({ domainId, uid: actor.id }).toArray();
        const registeredIds = new Set(registrations.map((r: any) => String(r.contestId)));
        const items: PublicContest[] = [];
        for (const doc of docs) {
            if (!this.isVisible(doc, actor, registeredIds.has(doc._id))) continue;
            items.push(await this.toPublic(domainId, doc, actor));
        }
        return { items };
    }

    async get(domainId: string, actor: AuthUser, contestId: string): Promise<PublicContest> {
        const doc = await this.loadVisible(domainId, actor, contestId);
        return this.toPublic(domainId, doc, actor);
    }

    async publish(domainId: string, actor: AuthUser, contestId: string): Promise<PublicContest> {
        const doc = await this.loadVisible(domainId, actor, contestId);
        if (!this.canManage(doc, actor)) reject('PERMISSION_DENIED', 403);
        if (doc.status !== 'draft') reject('CONTEST_IMMUTABLE', 409);
        await this.assertPublishedProblems(domainId, doc);
        const updated = await this.contests.findOneAndUpdate(
            { domainId, _id: contestId, status: 'draft' },
            { $set: { status: 'published', updatedAt: new Date() } },
            { returnDocument: 'after' },
        );
        if (!updated) reject('CONTEST_IMMUTABLE', 409);
        return this.toPublic(domainId, updated, actor);
    }

    async archive(domainId: string, actor: AuthUser, contestId: string): Promise<PublicContest> {
        const doc = await this.loadVisible(domainId, actor, contestId);
        if (!this.canManage(doc, actor)) reject('PERMISSION_DENIED', 403);
        if (doc.status !== 'published') reject('CONTEST_IMMUTABLE', 409);
        const updated = await this.contests.findOneAndUpdate(
            { domainId, _id: contestId, status: 'published' },
            { $set: { status: 'archived', updatedAt: new Date() } },
            { returnDocument: 'after' },
        );
        if (!updated) reject('CONTEST_IMMUTABLE', 409);
        return this.toPublic(domainId, updated, actor);
    }

    async register(
        domainId: string,
        actor: AuthUser,
        contestId: string,
    ): Promise<{ contestId: string; registered: true }> {
        this.requireSignedIn(actor);
        const doc = await this.loadVisible(domainId, actor, contestId);
        const now = new Date();
        if (doc.status !== 'published' || now.getTime() >= doc.endAt.getTime()) {
            reject('CONTEST_CLOSED', 409);
        }
        const existing = await this.registrations.findOne({ domainId, contestId, uid: actor.id });
        if (existing) return { contestId, registered: true };
        const displayName = (String(actor.name ?? '').trim().slice(0, 64) || 'User') as string;
        try {
            await this.registrations.insertOne({
                domainId,
                contestId,
                uid: actor.id,
                displayName,
                registeredAt: now,
            });
        } catch (error: any) {
            if (error?.code !== 11000) throw error;
        }
        return { contestId, registered: true };
    }

    async standings(
        domainId: string,
        actor: AuthUser,
        contestId: string,
        view: StandingsView,
    ): Promise<Standings> {
        const doc = await this.loadVisible(domainId, actor, contestId);
        if (view === 'live' && !this.canManage(doc, actor)) reject('PERMISSION_DENIED', 403);

        const registrations = await this.registrations.find({ domainId, contestId }).toArray();
        const records = await this.core.records
            .find({ domainId, pid: { $in: doc.problems.map((p) => p.problemId) } })
            .project({ code: 0, judgeTexts: 0, compilerTexts: 0, testCases: 0 })
            .toArray();
        const inputs: ContestRecordInput[] = records
            .filter((record: any) => record?.codenavi)
            .map((record: any) => {
                const created = record.codenavi.createdAt;
                const createdDate = created instanceof Date ? created : new Date(created);
                return {
                    recordId: String(record._id),
                    uid: record.uid,
                    problemId: record.pid,
                    purpose: String(record.codenavi.purpose ?? ''),
                    lifecycle: String(record.codenavi.lifecycle ?? ''),
                    status: record.status,
                    createdAt: Number.isFinite(+createdDate) ? createdDate.toISOString() : '',
                };
            });
        return projectStandings({
            contest: {
                _id: doc._id,
                startAt: doc.startAt,
                endAt: doc.endAt,
                freezeMinutes: doc.freezeMinutes,
                problems: doc.problems,
            },
            now: new Date(),
            view,
            registrations: registrations.map((r: any) => ({ uid: r.uid, displayName: r.displayName })),
            records: inputs,
        });
    }

    private requireSignedIn(actor: AuthUser): void {
        if (!(actor && actor.id > 0 && actor.role !== 'guest')) reject('AUTHENTICATION_REQUIRED', 401);
    }

    private canManage(doc: ContestDoc, actor: AuthUser): boolean {
        return (actor.id === doc.ownerId && actor.permissions.publish) || actor.permissions.rejudge;
    }

    private isVisible(doc: ContestDoc, actor: AuthUser, registered: boolean): boolean {
        if (actor.permissions.rejudge) return true;
        if (doc.status === 'draft') return doc.ownerId === actor.id;
        if (doc.visibility === 'public') return true;
        return doc.ownerId === actor.id || registered;
    }

    private async loadVisible(domainId: string, actor: AuthUser, contestId: string): Promise<ContestDoc> {
        const doc = await this.contests.findOne({ domainId, _id: contestId });
        if (!doc) reject('CONTEST_NOT_FOUND', 404);
        const registration = await this.registrations.findOne({ domainId, contestId, uid: actor.id });
        if (!this.isVisible(doc, actor, !!registration)) reject('CONTEST_NOT_FOUND', 404);
        return doc;
    }

    private async assertPublishedProblems(domainId: string, doc: ContestDoc): Promise<void> {
        for (const problem of doc.problems) {
            const revision = await this.core.activeRevision(domainId, problem.problemId);
            if (!revision || revision.status !== 'published') reject('PROBLEM_NOT_PUBLISHED', 404);
        }
    }

    private async problemTitles(domainId: string, problems: ContestProblemRef[]): Promise<Map<number, string>> {
        const titles = new Map<number, string>();
        for (const problem of problems) {
            const revision = await this.core.activeRevision(domainId, problem.problemId);
            const title = revision?.manifest?.title;
            titles.set(
                problem.problemId,
                typeof title === 'string' && title.length > 0 ? title : `Problem ${problem.problemId}`,
            );
        }
        return titles;
    }

    private async toPublic(domainId: string, doc: ContestDoc, actor: AuthUser): Promise<PublicContest> {
        const [registration, registrationCount, titles] = await Promise.all([
            this.registrations.findOne({ domainId, contestId: doc._id, uid: actor.id }),
            this.registrations.countDocuments({ domainId, contestId: doc._id }),
            this.problemTitles(domainId, doc.problems),
        ]);
        return {
            contestId: doc._id,
            slug: doc.slug,
            title: doc.title,
            status: doc.status,
            visibility: doc.visibility,
            phase: contestPhase(doc, new Date()),
            startAt: doc.startAt,
            endAt: doc.endAt,
            freezeAt: freezeInstant(doc),
            freezeMinutes: doc.freezeMinutes,
            ownerId: doc.ownerId,
            problems: doc.problems.map((problem) => ({
                problemId: problem.problemId,
                label: problem.label,
                title: titles.get(problem.problemId) ?? `Problem ${problem.problemId}`,
            })),
            registered: !!registration,
            registrationCount,
            canManage: this.canManage(doc, actor),
        };
    }
}
