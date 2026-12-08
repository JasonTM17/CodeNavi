/**
 * Replay-safe contest projection contract.
 *
 * Standings are derived from authoritative submission records. There is no
 * score counter and no increment-on-callback. Projecting the same records
 * twice must be identical. A duplicate callback cannot double-count.
 *
 * Do not widen this file from feature modules. HTTP and UI consume these types.
 */

export const PENALTY_MINUTES = 20;
export const CONTEST_ID_PATTERN = /^[a-f0-9]{24}$/;
export const CONTEST_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type ContestStatus = 'draft' | 'published' | 'archived';
export type ContestVisibility = 'private' | 'public';
export type ContestPhase = 'upcoming' | 'live' | 'frozen' | 'ended';
export type StandingsView = 'public' | 'live';

export interface ContestProblemRef {
    problemId: number;
    label: string;
}

export interface ContestDoc {
    _id: string;
    domainId: string;
    slug: string;
    title: string;
    status: ContestStatus;
    visibility: ContestVisibility;
    startAt: Date;
    endAt: Date;
    freezeMinutes: number;
    ownerId: number;
    problems: ContestProblemRef[];
    createdAt: Date;
    updatedAt: Date;
}

export interface ContestRegistrationDoc {
    domainId: string;
    contestId: string;
    uid: number;
    displayName: string;
    registeredAt: Date;
}

/** Narrow record shape. Never include source, expected output, or hidden waves. */
export interface ContestRecordInput {
    recordId: string;
    uid: number;
    problemId: number;
    purpose: string;
    lifecycle: string;
    status: number;
    createdAt: string;
}

export interface ProjectedCell {
    problemId: number;
    label: string;
    solved: boolean;
    wrongBeforeAccept: number;
    pending: number;
    acceptedAt: string | null;
    minutes: number | null;
}

export interface ProjectedRow {
    uid: number;
    displayName: string;
    solved: number;
    penaltyMinutes: number;
    rank: number;
    problems: Record<string, ProjectedCell>;
}

export interface Standings {
    contestId: string;
    view: StandingsView;
    frozen: boolean;
    revealed: boolean;
    phase: ContestPhase;
    generatedAt: string;
    columns: ContestProblemRef[];
    rows: ProjectedRow[];
}

export interface PublicContestProblem {
    problemId: number;
    label: string;
    title: string;
}

export interface PublicContest {
    contestId: string;
    slug: string;
    title: string;
    status: ContestStatus;
    visibility: ContestVisibility;
    phase: ContestPhase;
    startAt: Date;
    endAt: Date;
    freezeAt: Date;
    freezeMinutes: number;
    ownerId: number;
    problems: PublicContestProblem[];
    registered: boolean;
    registrationCount: number;
    canManage: boolean;
}

export interface ProjectStandingsInput {
    contest: Pick<ContestDoc, '_id' | 'startAt' | 'endAt' | 'freezeMinutes' | 'problems'>;
    now: Date;
    view: StandingsView;
    registrations: Array<{ uid: number; displayName: string }>;
    records: ContestRecordInput[];
}
