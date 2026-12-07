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

export type RoleName = 'guest' | 'learner' | 'author' | 'reviewer' | 'contestManager' | 'moderator' | 'admin';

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
    manageContests: boolean;
    moderate: boolean;
    manageUsers: boolean;
}

const base = {
    view: true,
    viewProblem: true,
    viewHidden: false,
    submit: false,
    author: false,
    publish: false,
    rejudge: false,
    readRecordCode: false,
    readProblemData: false,
    manageContests: false,
    moderate: false,
    manageUsers: false,
} satisfies RolePermissions;

export const ROLE_PERMISSIONS: Record<RoleName, RolePermissions> = {
    guest: { ...base },
    learner: { ...base, submit: true },
    author: {
        ...base,
        viewHidden: true,
        submit: true,
        author: true,
        publish: true,
        readProblemData: true,
    },
    reviewer: {
        ...base,
        viewHidden: true,
        submit: true,
        publish: true,
        readProblemData: true,
    },
    contestManager: {
        ...base,
        submit: true,
        manageContests: true,
    },
    moderator: {
        ...base,
        submit: true,
        moderate: true,
        manageUsers: true,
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
        manageContests: true,
        moderate: true,
        manageUsers: true,
    },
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
        permissions: { ...ROLE_PERMISSIONS[role] },
    };
}
