import { createHash, randomUUID } from 'node:crypto';
import type { AuthUser } from '../../../domain/constants.ts';
import type { ContestRecordReadPort } from '../../../platform/contracts/ports.ts';
import type { Store } from '../../../platform/store.ts';
import { ContestRepository } from '../repository/contest-repository.ts';
import domain, { contest as contestDomain } from '../../../domain/bridge.ts';

const date = () => new Date();
const displayNameOf = (user: AuthUser) => String(user.name || `User ${user.id}`).slice(0, 120);

function isoOrNull(value: any): string | null {
    if (value instanceof Date) return Number.isFinite(+value) ? value.toISOString() : null;
    if (typeof value === 'string') {
        const parsed = new Date(value);
        return Number.isFinite(+parsed) ? parsed.toISOString() : null;
    }
    return null;
}

function recordStateKey(record: any): string {
    const context = record?.codenavi || {};
    return [
        String(record?._id ?? ''),
        String(record?.uid ?? ''),
        String(record?.pid ?? ''),
        isoOrNull(context.createdAt) ?? '',
        String(context.purpose ?? ''),
        String(context.lifecycle ?? ''),
        String(context.verdict ?? ''),
        String(context.generation ?? ''),
        isoOrNull(context.updatedAt) ?? '',
        isoOrNull(context.judgeAt) ?? '',
    ].join('|');
}

function registrationStateKey(registration: any): string {
    return [
        String(registration?.uid ?? ''),
        typeof registration?.displayName === 'string' ? registration.displayName : '',
        isoOrNull(registration?.joinedAt) ?? '',
    ].join('|');
}

/**
 * Versioned freeze-cache key: deterministic over the contest window/update
 * state, the audience projection, and the authoritative record/registration
 * state. Public-frozen and staff-live views can never share a version, and a
 * rejudge, registration or contest state change invalidates it.
 */
function scoreboardFreezeVersion(
    contest: any,
    registrations: any[],
    records: any[],
    board: any,
    projection: 'public_frozen' | 'staff_live',
): string {
    const contestState = [
        String(contest._id ?? ''),
        projection,
        String(contest.status ?? ''),
        isoOrNull(contest.startAt) ?? '',
        isoOrNull(contest.freezeAt) ?? '',
        isoOrNull(contest.endAt) ?? '',
        isoOrNull(contest.updatedAt) ?? isoOrNull(contest.createdAt) ?? '',
        String(contest.penaltyMinutes ?? ''),
        Array.isArray(contest.problemIds) ? contest.problemIds.map(String).join(',') : '',
        board?.frozen === true ? '1' : '0',
        isoOrNull(board?.cutoffAt) ?? '',
    ].join('|');
    const recordKeys = (Array.isArray(records) ? records : []).map(recordStateKey).sort();
    const registrationKeys = (Array.isArray(registrations) ? registrations : []).map(registrationStateKey).sort();
    const digest = createHash('sha256')
        .update([contestState, recordKeys.join('\n'), registrationKeys.join('\n')].join('\n\n'))
        .digest('hex');
    return `fv1:${projection}:${String(contest._id ?? '')}:${digest}`;
}

/**
 * Calls this context makes into other contexts. Each one is a candidate for a
 * network call once those contexts are extracted; none of them may write here.
 */
export interface ContestDeps {
    getProblemDoc(domainId: string, problemId: number): Promise<any>;
    canViewProblem(pdoc: any, user: AuthUser | null): boolean;
    activeRevision(domainId: string, problemId: number): Promise<any>;
    records: ContestRecordReadPort;
    log(domainId: string, uid: number, action: string, subject: string): Promise<unknown>;
}

/**
 * Contest context. Owns `codenavi.contests`, `codenavi.contest.registrations` and
 * `codenavi.contest.clarifications`. Scoreboards are replays of authoritative
 * finished submit records — this context stores no score counters (ADR 0008).
 *
 * Use-case logic lives here; every collection construction and query is
 * delegated to the repository. The collection getters below exist only for
 * compatibility with the composition root.
 */
export class ContestContext {
    public readonly repository: ContestRepository;
    private readonly deps: ContestDeps;

    constructor(store: Store, deps: ContestDeps) {
        this.deps = deps;
        this.repository = new ContestRepository(store, { records: deps.records });
    }

    async createIndexes() {
        return this.repository.createIndexes();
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
        await this.repository.insertContest(contest);
        await this.deps.log(domainId, uid, 'contest.create', contest._id);
        return contestDomain.publicContest(contest, { participantCount: 0, canManage: true, now });
    }

    async listContests(domainId: string, user: AuthUser | null) {
        const { rows, total } = await this.repository.publishedContestsPage(domainId);
        const contestIds = rows.map((contest: any) => contest._id);
        const registrations = await this.repository.findRegistrationProjections(domainId, contestIds);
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
        const contest = await this.repository.findContestById(domainId, contestId);
        if (!contest || contest.status === 'archived') domain.fail('CONTEST_NOT_FOUND', 404);
        return contest;
    }

    async contestDetail(domainId: string, contestId: string, user: AuthUser | null) {
        const contest = await this.contestById(domainId, contestId);
        const [participantCount, registration] = await Promise.all([
            this.repository.countRegistrations(domainId, contest._id),
            user?.id
                ? this.repository.findRegistration(domainId, contest._id, user.id)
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
        await this.repository.upsertRegistration(domainId, contest._id, user.id, displayNameOf(user), now);
        const registration = await this.repository.findRegistration(domainId, contest._id, user.id);
        if (!registration) domain.fail('CONTEST_REGISTRATION_UNAVAILABLE', 500);
        const participantCount = await this.repository.countRegistrations(domainId, contest._id);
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
        const result = await this.repository.archiveContest(domainId, contest._id, date(), date());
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
        const registrations = await this.repository.scoreboardRegistrations(domainId, contest._id);
        const records = await this.repository.scoreboardRecords(domainId, contest);
        const board = contestDomain.computeScoreboard(contest, registrations, records, now, includeFrozenOut);
        const projection = includeFrozenOut ? 'staff_live' : 'public_frozen';
        return {
            ...board,
            freezeVersion: scoreboardFreezeVersion(contest, registrations, records, board, projection),
            projection: {
                authoritativeRecords: records.length,
                replaySafe: true,
                source: 'finished-submit-records',
                mode: projection,
            },
        };
    }

    async listClarifications(domainId: string, contestId: string, user: AuthUser | null) {
        const contest = await this.contestById(domainId, contestId);
        const registration = user?.id
            ? await this.repository.findRegistration(domainId, contest._id, user.id)
            : null;
        const canManage = !!user && (user.permissions.rejudge || contest.createdBy === user.id);
        const allItems = await this.repository.findClarifications(domainId, contest._id);
        const items = allItems.filter(
            (item: any) => canManage || item.kind === 'announcement' || (!!user?.id && item.uid === user.id),
        );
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
                const registration = await this.repository.findRegistration(domainId, contest._id, user.id);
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
        await this.repository.insertClarification(clarification);
        await this.deps.log(domainId, user.id, `contest.clarification.${kind}`, contest._id);
        return clarification;
    }

    async answerClarification(domainId: string, contestId: string, clarificationId: string, user: AuthUser, raw: any) {
        const input = contestDomain.validateClarificationPayload(raw, true);
        contestDomain.validateContestId(clarificationId);
        const contest = await this.contestById(domainId, contestId);
        if (!(user.permissions.rejudge || contest.createdBy === user.id)) domain.fail('PERMISSION_DENIED', 403);
        const clarification = await this.repository.findClarification(domainId, contest._id, clarificationId);
        if (!clarification || clarification.kind !== 'question') domain.fail('CLARIFICATION_NOT_FOUND', 404);
        if (clarification.answer) {
            if (clarification.answer === input.answer) return clarification;
            domain.fail('CLARIFICATION_ALREADY_ANSWERED', 409);
        }
        const now = date();
        const answeredBy = displayNameOf(user);
        const result = await this.repository.answerClarification(domainId, contest._id, clarification._id, {
            answer: input.answer,
            answeredBy,
            answeredAt: now,
            updatedAt: now,
        });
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
