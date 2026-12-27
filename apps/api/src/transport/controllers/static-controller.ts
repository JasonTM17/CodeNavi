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

    return async function handleStaticRoutes(state) {
        const { res, pathname } = state;
        if (!pathname) return false;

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
            await serveStaticFile(res, resolved, assetCache, { hsts: deps.secureCookies });
            return true;
        }

        const page = STATIC_PAGES[pathname];
        if (page) {
            await serveStaticFile(res, resolve(deps.frontendDir, page), 'no-store', { hsts: deps.secureCookies });
            return true;
        }

        if (spaRoutes.some((pattern) => pattern.test(pathname))) {
            await serveStaticFile(res, resolve(deps.frontendDir, 'index.html'), 'no-store', { hsts: deps.secureCookies });
            return true;
        }

        return false;
    };
}
