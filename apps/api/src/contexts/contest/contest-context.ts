import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../platform/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const contestDomain = require('../../domain/contest.cjs');

const date = () => new Date();
const displayNameOf = (user: AuthUser) => String(user.name || `User ${user.id}`).slice(0, 120);

/**
 * Calls this context makes into other contexts. Each one is a candidate for a
 * network call once those contexts are extracted; none of them may write here.
 */
export interface ContestDeps {
    getProblemDoc(domainId: string, problemId: number): Promise<any>;
    canViewProblem(pdoc: any, user: AuthUser | null): boolean;
    activeRevision(domainId: string, problemId: number): Promise<any>;
    records: CollectionLike<any>;
    log(domainId: string, uid: number, action: string, subject: string): Promise<unknown>;
}

/**
 * Contest context. Owns `codenavi.contests`, `codenavi.contest.registrations` and
 * `codenavi.contest.clarifications`. Scoreboards are replays of authoritative
 * finished submit records — this context stores no score counters (ADR 0008).
 */
export class ContestContext {
    public readonly contests: CollectionLike<any>;
    public readonly contestRegistrations: CollectionLike<any>;
    public readonly contestClarifications: CollectionLike<any>;
    private readonly deps: ContestDeps;

    constructor(store: Store, deps: ContestDeps) {
        this.deps = deps;
        this.contests = store.collection('codenavi.contests');
        this.contestRegistrations = store.collection('codenavi.contest.registrations');
        this.contestClarifications = store.collection('codenavi.contest.clarifications');
    }

    async createIndexes() {
        await Promise.all([
            this.contests.createIndex({ domainId: 1, status: 1, startAt: -1 }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, uid: 1 }, { unique: true }),
            this.contestRegistrations.createIndex({ domainId: 1, contestId: 1, joinedAt: 1 }),
            this.contestClarifications.createIndex({ domainId: 1, contestId: 1, createdAt: -1 }),
        ]);
    }

    async createContest(domainId: string, uid: number, raw: any) {
        const input = contestDomain.validateContestPayload(raw);
        for (const problemId of input.problemIds) {
            const pdoc = await this.deps.getProblemDoc(domainId, problemId);
            const revision = pdoc ? await this.deps.activeRevision(domainId, problemId) : null;
            if (!pdoc || pdoc.hidden === true || !revision) {
                domain.fail('CONTEST_PROBLEM_UNAVAILABLE', 400);
            }
        }
        const now = date();
        const contest = {
            _id: randomUUID(),
            domainId,
            ...input,
            status: 'published',
            createdBy: uid,
            createdAt: now,
            updatedAt: now,
        };
        await this.contests.insertOne(contest);
        await this.deps.log(domainId, uid, 'contest.create', contest._id);
        return contestDomain.publicContest(contest, { participantCount: 0, canManage: true, now });
    }

    async listContests(domainId: string, user: AuthUser | null) {
        const [rows, total] = await Promise.all([
            this.contests
                .find({ domainId, status: 'published' })
                .sort({ startAt: -1 })
                .limit(100)
                .toArray(),
            this.contests.countDocuments({ domainId, status: 'published' }),
        ]);
        const contestIds = rows.map((contest: any) => contest._id);
        const registrations = contestIds.length
            ? await this.contestRegistrations
                  .find({ domainId, contestId: { $in: contestIds } })
                  .project({ contestId: 1, uid: 1 })
                  .toArray()
            : [];
        const participantCounts = new Map<string, number>();
        const registeredContestIds = new Set<string>();
        for (const registration of registrations) {
            participantCounts.set(registration.contestId, (participantCounts.get(registration.contestId) || 0) + 1);
            if (user?.id && registration.uid === user.id) registeredContestIds.add(registration.contestId);
        }
        const items = rows.map((contest: any) => contestDomain.publicContest(contest, {
            participantCount: participantCounts.get(contest._id) || 0,
            registered: registeredContestIds.has(contest._id),
            canManage: !!user && (user.permissions.rejudge || contest.createdBy === user.id),
        }));
        return { items, total };
    }

    async contestById(domainId: string, contestId: string) {
        contestDomain.validateContestId(contestId);
        const contest = await this.contests.findOne({ _id: contestId, domainId });
        if (!contest || contest.status === 'archived') domain.fail('CONTEST_NOT_FOUND', 404);
        return contest;
    }

    async contestDetail(domainId: string, contestId: string, user: AuthUser | null) {
        const contest = await this.contestById(domainId, contestId);
        const [participantCount, registration] = await Promise.all([
            this.contestRegistrations.countDocuments({ domainId, contestId: contest._id }),
            user?.id
                ? this.contestRegistrations.findOne({ domainId, contestId: contest._id, uid: user.id })
                : Promise.resolve(null),
        ]);
        const problems = await Promise.all(
            contest.problemIds.map(async (problemId: number) => {
                const [pdoc, revision] = await Promise.all([
                    this.deps.getProblemDoc(domainId, problemId),
                    this.deps.activeRevision(domainId, problemId),
                ]);
                const available = !!pdoc && !!revision && this.deps.canViewProblem(pdoc, user);
                return {
                    problemId,
                    available,
                    title: available ? revision.manifest.title : null,
                    mode: available ? revision.manifest.mode : null,
                    difficulty: available ? revision.manifest.difficulty : null,
                };
            }),
        );
        return {
            ...contestDomain.publicContest(contest, {
                participantCount,
                registered: !!registration,
                canManage: !!user && (user.permissions.rejudge || contest.createdBy === user.id),
            }),
            problems,
        };
    }

    async registerContest(domainId: string, contestId: string, user: AuthUser) {
        const contest = await this.contestById(domainId, contestId);
        if (!user.permissions.submit) domain.fail('PERMISSION_DENIED', 403);
        if (contestDomain.contestState(contest, date()) === 'ended') domain.fail('CONTEST_ENDED', 409);
        const now = date();
        await this.contestRegistrations.updateOne(
            { domainId, contestId: contest._id, uid: user.id },
            {
                $setOnInsert: {
                    domainId,
                    contestId: contest._id,
                    uid: user.id,
                    displayName: displayNameOf(user),
                    joinedAt: now,
                },
            },
            { upsert: true },
        );
        const registration = await this.contestRegistrations.findOne({
            domainId,
            contestId: contest._id,
            uid: user.id,
        });
        if (!registration) domain.fail('CONTEST_REGISTRATION_UNAVAILABLE', 500);
        const participantCount = await this.contestRegistrations.countDocuments({
            domainId,
            contestId: contest._id,
        });
        return {
            contestId: contest._id,
            registered: true,
            joinedAt: registration.joinedAt,
            participantCount,
        };
    }

    async archiveContest(domainId: string, contestId: string, uid: number, staff = false) {
        const contest = await this.contestById(domainId, contestId);
        if (!staff && contest.createdBy !== uid) domain.fail('PERMISSION_DENIED', 403);
        const result = await this.contests.updateOne(
            { _id: contest._id, domainId, status: 'published' },
            { $set: { status: 'archived', archivedAt: date(), updatedAt: date() } },
        );
        if (!result.matchedCount) domain.fail('CONTEST_NOT_FOUND', 404);
        await this.deps.log(domainId, uid, 'contest.archive', contest._id);
        return { contestId: contest._id, status: 'archived' };
    }

    async contestScoreboard(
        domainId: string,
        contestId: string,
        includeFrozenOut = false,
        now = date(),
    ) {
        const contest = await this.contestById(domainId, contestId);
        const registrations = await this.contestRegistrations
            .find({ domainId, contestId: contest._id })
            .sort({ joinedAt: 1, uid: 1 })
            .toArray();
        const records = await this.deps.records
            .find({
                domainId,
                pid: { $in: contest.problemIds },
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.createdAt': { $gte: contest.startAt, $lt: contest.endAt },
            })
            .project({ _id: 1, uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
        const board = contestDomain.computeScoreboard(contest, registrations, records, now, includeFrozenOut);
        return {
            ...board,
            projection: {
                authoritativeRecords: records.length,
                replaySafe: true,
                source: 'finished-submit-records',
            },
        };
    }

    async listClarifications(domainId: string, contestId: string, user: AuthUser | null) {
        const contest = await this.contestById(domainId, contestId);
        const registration = user?.id
            ? await this.contestRegistrations.findOne({ domainId, contestId: contest._id, uid: user.id })
            : null;
        const canManage = !!user && (user.permissions.rejudge || contest.createdBy === user.id);
        const items = await this.contestClarifications
            .find({ domainId, contestId: contest._id })
            .sort({ createdAt: -1, _id: -1 })
            .limit(100)
            .toArray();
        return {
            items,
            canManage,
            canAsk:
                !!user?.id &&
                contestDomain.contestState(contest, date()) === 'running' &&
                (!!registration || canManage),
        };
    }

    async createClarification(domainId: string, contestId: string, user: AuthUser, raw: any) {
        const input = contestDomain.validateClarificationPayload(raw);
        const contest = await this.contestById(domainId, contestId);
        const staff = user.permissions.rejudge || contest.createdBy === user.id;
        if (input.kind === 'announcement' && !staff) domain.fail('PERMISSION_DENIED', 403);
        const kind = staff ? input.kind : 'question';
        if (kind === 'question') {
            if (!user.permissions.submit) domain.fail('PERMISSION_DENIED', 403);
            if (contestDomain.contestState(contest, date()) !== 'running') domain.fail('CONTEST_NOT_RUNNING', 409);
            if (!staff) {
                const registration = await this.contestRegistrations.findOne({
                    domainId,
                    contestId: contest._id,
                    uid: user.id,
                });
                if (!registration) domain.fail('PERMISSION_DENIED', 403);
            }
        }
        const now = date();
        const clarification = {
            _id: randomUUID(),
            domainId,
            contestId: contest._id,
            uid: user.id,
            displayName: displayNameOf(user),
            kind,
            body: input.body,
            answer: null,
            answeredBy: null,
            answeredAt: null,
            createdAt: now,
            updatedAt: now,
        };
        await this.contestClarifications.insertOne(clarification);
        await this.deps.log(domainId, user.id, `contest.clarification.${kind}`, contest._id);
        return clarification;
    }

    async answerClarification(domainId: string, contestId: string, clarificationId: string, user: AuthUser, raw: any) {
        const input = contestDomain.validateClarificationPayload(raw, true);
        contestDomain.validateContestId(clarificationId);
        const contest = await this.contestById(domainId, contestId);
        if (!(user.permissions.rejudge || contest.createdBy === user.id)) domain.fail('PERMISSION_DENIED', 403);
        const clarification = await this.contestClarifications.findOne({
            _id: clarificationId,
            domainId,
            contestId: contest._id,
        });
        if (!clarification || clarification.kind !== 'question') domain.fail('CLARIFICATION_NOT_FOUND', 404);
        if (clarification.answer) {
            if (clarification.answer === input.answer) return clarification;
            domain.fail('CLARIFICATION_ALREADY_ANSWERED', 409);
        }
        const now = date();
        const answeredBy = displayNameOf(user);
        const result = await this.contestClarifications.updateOne(
            { _id: clarification._id, domainId, contestId: contest._id, answer: null },
            {
                $set: {
                    answer: input.answer,
                    answeredBy,
                    answeredAt: now,
                    updatedAt: now,
                },
            },
        );
        if (!result.matchedCount) domain.fail('CLARIFICATION_ALREADY_ANSWERED', 409);
        await this.deps.log(domainId, user.id, 'contest.clarification.answer', contest._id);
        return {
            ...clarification,
            answer: input.answer,
            answeredBy,
            answeredAt: now,
            updatedAt: now,
        };
    }
}
