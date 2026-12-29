import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { serveStaticFile } from '../../platform/http/response.ts';
import type { HttpEdgeController } from '../types.ts';

export const DEFAULT_SPA_ROUTES: readonly RegExp[] = [
    /^\/codenavi$/,
    /^\/codenavi\/$/,
    /^\/codenavi\/problems\/\d+$/,
    /^\/codenavi\/contests$/,
    /^\/codenavi\/contests\/$/,
    /^\/codenavi\/contests\/[a-f0-9-]{36}$/,
    /^\/codenavi\/leaderboard$/,
    /^\/codenavi\/author$/,
    /^\/codenavi\/history$/,
    /^\/codenavi\/account$/,
    /^\/codenavi\/game$/,
    /^\/codenavi\/game\/level\/\d+$/,
];

/**
 * Standalone internal pages shipped next to the SPA entry. Each maps a public
 * URL to a fixed file in the frontend root, so no user-controlled path ever
 * reaches the filesystem and no SPA route is overloaded.
 */
export const STATIC_PAGES: Readonly<Record<string, string>> = Object.freeze({
    '/codenavi/design-system': 'design-system.html',
    '/codenavi/design-system.html': 'design-system.html',
});

const LEGACY_PROBLEM_PATH = /^\/problems\/(\d+)$/;

/**
 * Legacy unprefixed web links and old practice aliases redirect into the
 * canonical /codenavi SPA routes. API paths are never rewritten here.
 */
export function legacyWebRedirectTarget(pathname: string): string | null {
    if (
        pathname === '/codenavi/api' ||
        pathname.startsWith('/codenavi/api/') ||
        pathname === '/api' ||
        pathname.startsWith('/api/')
    ) {
        return null;
    }
    const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const problem = LEGACY_PROBLEM_PATH.exec(trimmed);
    if (problem) return `/codenavi/problems/${problem[1]}`;
    if (trimmed === '/problems' || trimmed === '/practice' || trimmed === '/codenavi/practice') return '/codenavi';
    return null;
}

export interface StaticControllerDeps {
    frontendDir: string;
    frontendSrcDir: string;
    frontendDistDir: string;
    devLocal: boolean;
    secureCookies: boolean;
    spaRoutes?: readonly RegExp[];
}

/**
 * Edge static-asset and SPA fallback controller. Enforces URI decoding and
 * root-containment checks against path traversal before serving files.
 */
export function createStaticController(deps: StaticControllerDeps): HttpEdgeController {
    const spaRoutes = deps.spaRoutes || DEFAULT_SPA_ROUTES;
    const assetCache = deps.devLocal ? 'no-store' : 'public, max-age=300';
    // One realpath per root per process: the answer cannot change while the server runs,
    // and a missing root (no `dist` build) is cached as null instead of retried per request.
    const realBaseCache = new Map<string, string | null>();
    const realBaseOf = (dir: string): string | null => {
        if (!realBaseCache.has(dir)) {
            try {
                realBaseCache.set(dir, realpathSync(dir));
            } catch {
                realBaseCache.set(dir, null);
            }
        }
        return realBaseCache.get(dir) ?? null;
    };

    return async function handleStaticRoutes(state) {
        const { res, pathname } = state;
        if (!pathname) return false;

        // Legacy unprefixed links redirect with 302 while preserving the query string.
        const legacyTarget = legacyWebRedirectTarget(pathname);
        if (legacyTarget) {
            const search = state.url?.search || '';
            res.writeHead(302, {
                Location: `${legacyTarget}${search}`,
                'Cache-Control': 'no-store',
            });
            res.end();
            return true;
        }

        if (pathname.startsWith('/codenavi/src/') || pathname.startsWith('/codenavi/assets/')) {
            const isAsset = pathname.startsWith('/codenavi/assets/');
            const baseDir = isAsset ? deps.frontendDistDir : deps.frontendSrcDir;
            const rawRel = isAsset
                ? pathname.slice('/codenavi/assets/'.length)
                : pathname.slice('/codenavi/src/'.length);
            let rel = rawRel;
            try {
                rel = decodeURIComponent(rawRel);
            } catch {
                res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Bad request');
                return true;
            }
            const resolved = resolve(baseDir, rel);
            if (!resolved.startsWith(baseDir + sep)) {
                res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Forbidden');
                return true;
            }
            // A lexical prefix check cannot see a link that points outside the root, so
            // the real path is verified too. A missing base (no build in this checkout)
            // and a missing file both answer 404 rather than leaking a filesystem error.
            const baseReal = realBaseOf(baseDir);
            if (!baseReal) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Not found');
                return true;
            }
            let real: string;
            try {
                real = realpathSync(resolved);
            } catch {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Not found');
                return true;
            }
            if (!real.startsWith(baseReal + sep)) {
                res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Forbidden');
                return true;
            }
            await serveStaticFile(res, real, assetCache, { hsts: deps.secureCookies });
            return true;
        }

        const page = STATIC_PAGES[pathname];
        if (page) {
            if (!deps.devLocal) return false;
            await serveStaticFile(res, resolve(deps.frontendDir, page), 'no-store', { hsts: deps.secureCookies });
            return true;
        }

        const matchesSpaRoute = (path: string) => spaRoutes.some((pattern) => pattern.test(path));
        if (matchesSpaRoute(pathname)) {
            await serveStaticFile(res, resolve(deps.frontendDir, 'index.html'), 'no-store', { hsts: deps.secureCookies });
            return true;
        }

        // Trailing-slash aliases of SPA routes canonicalize to the slash-free URL
        // while preserving the query string. API paths are dispatched before this
        // controller, so they are never touched here.
        if (pathname.length > 1 && pathname.endsWith('/')) {
            const canonical = pathname.slice(0, -1);
            if (matchesSpaRoute(canonical)) {
                const search = state.url?.search || '';
                res.writeHead(302, {
                    Location: `${canonical}${search}`,
                    'Cache-Control': 'no-store',
                });
                res.end();
                return true;
            }
        }

        return false;
    };
}
