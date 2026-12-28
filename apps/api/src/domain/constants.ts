export const STATUS = Object.freeze({
    STATUS_WAITING: 0,
    STATUS_ACCEPTED: 1,
    STATUS_WRONG_ANSWER: 2,
    STATUS_TIME_LIMIT_EXCEEDED: 3,
    STATUS_MEMORY_LIMIT_EXCEEDED: 4,
    STATUS_OUTPUT_LIMIT_EXCEEDED: 5,
    STATUS_RUNTIME_ERROR: 6,
    STATUS_COMPILE_ERROR: 7,
    STATUS_SYSTEM_ERROR: 8,
    STATUS_CANCELED: 9,
    STATUS_JUDGING: 20,
    STATUS_FETCHED: 22,
    STATUS_IGNORED: 30,
});

export type RoleName = 'guest' | 'learner' | 'author' | 'reviewer' | 'admin';

/** Roles that keep the legacy four-role permission map; reviewer is declared separately below. */
export type LegacyRoleName = Exclude<RoleName, 'reviewer'>;

export interface RolePermissions {
    view: boolean;
    viewProblem: boolean;
    viewHidden: boolean;
    submit: boolean;
    author: boolean;
    publish: boolean;
    rejudge: boolean;
    readRecordCode: boolean;
    readProblemData: boolean;
}

export const ROLE_PERMISSIONS: Record<LegacyRoleName, RolePermissions> = {
    guest: {
        view: true,
        viewProblem: true,
        viewHidden: false,
        submit: false,
        author: false,
        publish: false,
        rejudge: false,
        readRecordCode: false,
        readProblemData: false,
    },
    learner: {
        view: true,
        viewProblem: true,
        viewHidden: false,
        submit: true,
        author: false,
        publish: false,
        rejudge: false,
        readRecordCode: false,
        readProblemData: false,
    },
    author: {
        view: true,
        viewProblem: true,
        viewHidden: true,
        submit: true,
        author: true,
        publish: true,
        rejudge: false,
        readRecordCode: false,
        readProblemData: true,
    },
    admin: {
        view: true,
        viewProblem: true,
        viewHidden: true,
        submit: true,
        author: true,
        publish: true,
        rejudge: true,
        readRecordCode: true,
        readProblemData: true,
    },
};

/**
 * Least-privilege editorial reviewer: can inspect hidden problem metadata and
 * review revision metadata/preview/list, but never authors, publishes, archives,
 * restores, runs admin/staff operations, or reads raw judge manifests.
 */
export const REVIEWER_PERMISSIONS: RolePermissions = {
    view: true,
    viewProblem: true,
    viewHidden: true,
    submit: false,
    author: false,
    publish: false,
    rejudge: false,
    readRecordCode: false,
    readProblemData: false,
};

export interface AuthUser {
    id: number;
    name: string;
    role: RoleName;
    permissions: RolePermissions;
}

export function buildUser(id: number, name: string, role: RoleName): AuthUser {
    return {
        id,
        name,
        role,
        permissions: { ...(role === 'reviewer' ? REVIEWER_PERMISSIONS : ROLE_PERMISSIONS[role]) },
    };
}
