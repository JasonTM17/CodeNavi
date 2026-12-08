import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const CONTEST_ID_PATTERN = /^[a-f0-9]{24}$/;
const CONTEST_ACTION_PATTERN = /^\/contests\/([^/]+)\/(publish|archive|register|standings)$/;
const CONTEST_ITEM_PATTERN = /^\/contests\/([^/]+)$/;

export interface ContestRouteContext {
    method: string;
    path: string;
    url: URL;
    user: AuthUser;
    domainId: string;
    readJsonBody: (maxBytes: number) => Promise<any>;
    sendJson: (status: number, body: unknown) => void;
    contests: {
        create(domainId: string, actor: AuthUser, body: unknown): Promise<unknown>;
        list(domainId: string, actor: AuthUser): Promise<unknown>;
        get(domainId: string, actor: AuthUser, contestId: string): Promise<unknown>;
        publish(domainId: string, actor: AuthUser, contestId: string): Promise<unknown>;
        archive(domainId: string, actor: AuthUser, contestId: string): Promise<unknown>;
        register(domainId: string, actor: AuthUser, contestId: string): Promise<unknown>;
        standings(domainId: string, actor: AuthUser, contestId: string, view: 'public' | 'live'): Promise<unknown>;
    };
}

/** Returns false for anything that is not a known contest route/method. */
export async function handleContestApi(ctx: ContestRouteContext): Promise<boolean> {
    const { method, path, url, user, domainId, readJsonBody, sendJson, contests } = ctx;

    // Longer action paths must be claimed before the single-contest path so
    // that a suffix such as /publish is never captured as a contest id.
    const action = CONTEST_ACTION_PATTERN.exec(path);
    if (action) {
        const contestId = action[1];
        if (!CONTEST_ID_PATTERN.test(contestId)) domain.fail('CONTEST_NOT_FOUND', 404);
        const operation = action[2];

        if (operation === 'standings') {
            if (method !== 'GET') return false;
            const requested = url.searchParams.get('view');
            const view = requested === null || requested === 'public'
                ? 'public'
                : requested === 'live' ? 'live' : null;
            if (view === null) domain.fail('INVALID_CONTEST_VIEW', 400);
            sendJson(200, await contests.standings(domainId, user, contestId, view));
            return true;
        }

        if (method !== 'POST') return false;
        const body = await readJsonBody(1024);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 0) {
            domain.fail('UNEXPECTED_FIELD', 400);
        }
        if (operation === 'publish') sendJson(200, await contests.publish(domainId, user, contestId));
        else if (operation === 'archive') sendJson(200, await contests.archive(domainId, user, contestId));
        else sendJson(200, await contests.register(domainId, user, contestId));
        return true;
    }

    if (path === '/contests') {
        if (method === 'GET') {
            sendJson(200, await contests.list(domainId, user));
            return true;
        }
        if (method === 'POST') {
            const body = await readJsonBody(64 * 1024);
            sendJson(201, await contests.create(domainId, user, body));
            return true;
        }
        return false;
    }

    const item = CONTEST_ITEM_PATTERN.exec(path);
    if (item && method === 'GET') {
        const contestId = item[1];
        if (!CONTEST_ID_PATTERN.test(contestId)) domain.fail('CONTEST_NOT_FOUND', 404);
        sendJson(200, await contests.get(domainId, user, contestId));
        return true;
    }

    return false;
}
