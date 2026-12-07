import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const contestDomain = require('../../domain/contest.cjs');

const date = () => new Date();

/**
 * Narrow platform capabilities consumed by the contest bounded context.
 *
 * This interface is intentionally smaller than CodeNaviService: contest code
 * may read problem visibility/revision state and append audit events, but it
 * does not own submissions, executor capability state, or queue lifecycle.
 */
export interface ContestServiceDeps {
    contests: CollectionLike<any>;
    contestRegistrations: CollectionLike<any>;
    contestClarifications: CollectionLike<any>;
    records: CollectionLike<any>;
    getProblemDoc(domainId: string, problemId: number): Promise<any>;
    activeRevision(domainId: string, problemId: number): Promise<any>;
    canViewProblem(pdoc: any, user: AuthUser | null): boolean;
    log(domainId: string, uid: number, action: string, subject: string): Promise<void>;
}

/**
 * Live contest application service preserving the production API/data model.
 *
 * The neighbouring draft ContestService is a future stricter lifecycle model;
 * this service is the current bounded-context owner for mounted contest API
 * behavior. Keeping it separate makes the extraction seam explicit while the
 * two models are reconciled.
 */
export class LiveContestService {
    private readonly contests: CollectionLike<any>;
    private readonly contestRegistrations: CollectionLike<any>;
    private readonly contestClarifications: CollectionLike<any>;
    private readonly records: CollectionLike<any>;
    private readonly deps: ContestServiceDeps;

    constructor(deps: ContestServiceDeps) {
        this.deps = deps;
        this.contests = deps.contests;
        this.contestRegistrations = deps.contestRegistrations;
        this.contestClarifications = deps.contestClarifications;
        this.records = deps.records;
    }

    private async getProblemDoc(domainId: string, problemId: number) {
        return this.deps.getProblemDoc(domainId, problemId);
    }

    private async activeRevision(domainId: string, problemId: number) {
        return this.deps.activeRevision(domainId, problemId);
    }

    private canViewProblem(pdoc: any, user: AuthUser | null): boolean {
        return this.deps.canViewProblem(pdoc, user);
    }

    private async log(domainId: string, uid: number, action: string, subject: string) {
        return this.deps.log(domainId, uid, action, subject);
    }

    async createContest(domainId: string, uid: number, raw: any) {
        const input = contestDomain.validateContestPayload(raw);
        for (const problemId of input.problemIds) {
            const pdoc = await this.getProblemDoc(domainId, problemId);
            const revision = pdoc ? await this.activeRevision(domainId, problemId) : null;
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
        await this.log(domainId, uid, 'contest.create', contest._id);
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
                    this.getProblemDoc(domainId, problemId),
                    this.activeRevision(domainId, problemId),
                ]);
                const available = !!pdoc && !!revision && this.canViewProblem(pdoc, user);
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
                    displayName: String(user.name || `User ${user.id}`).slice(0, 120),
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
        await this.log(domainId, uid, 'contest.archive', contest._id);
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
        const records = await this.records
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
            displayName: String(user.name || `User ${user.id}`).slice(0, 120),
            kind,
            body: input.body,
            answer: null,
            answeredBy: null,
            answeredAt: null,
            createdAt: now,
            updatedAt: now,
        };
        await this.contestClarifications.insertOne(clarification);
        await this.log(domainId, user.id, `contest.clarification.${kind}`, contest._id);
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
        const answeredBy = String(user.name || `User ${user.id}`).slice(0, 120);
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
        await this.log(domainId, user.id, 'contest.clarification.answer', contest._id);
        return {
            ...clarification,
            answer: input.answer,
            answeredBy,
            answeredAt: now,
            updatedAt: now,
        };
    }

}
