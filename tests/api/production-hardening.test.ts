import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, SlidingRateLimiter } from '../../apps/api/src/app.ts';

const EXPECTED_CSP: Record<string, readonly string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    'font-src': ["'self'", 'https://fonts.gstatic.com'],
    'img-src': ["'self'", 'data:'],
    'connect-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'frame-ancestors': ["'none'"],
    'form-action': ["'self'"],
};

function parseCsp(header: string | null, label: string): Map<string, Set<string>> {
    assert.ok(header, `${label}: missing Content-Security-Policy`);
    const directives = new Map<string, Set<string>>();
    for (const rawDirective of header.split(';')) {
        const directive = rawDirective.trim();
        if (!directive) continue;
        const [name, ...sources] = directive.split(/\s+/);
        assert.equal(directives.has(name), false, `${label}: duplicate CSP directive ${name}`);
        assert.ok(sources.length > 0, `${label}: CSP directive ${name} has no sources`);
        assert.equal(new Set(sources).size, sources.length, `${label}: duplicate source in ${name}`);
        directives.set(name, new Set(sources));
    }
    return directives;
}

function assertCsp(header: string | null, label: string) {
    const directives = parseCsp(header, label);
    assert.deepEqual(
        [...directives.keys()].sort(),
        Object.keys(EXPECTED_CSP).sort(),
        `${label}: exact CSP directive set`,
    );
    for (const [name, expectedSources] of Object.entries(EXPECTED_CSP)) {
        assert.deepEqual(
            [...(directives.get(name) || [])].sort(),
            [...expectedSources].sort(),
            `${label}: exact ${name} sources`,
        );
    }
    const scriptSrc = directives.get('script-src') || new Set<string>();
    assert.equal(scriptSrc.has("'unsafe-eval'"), false, `${label}: script-src must not allow unsafe-eval`);
    assert.equal(scriptSrc.has("'unsafe-inline'"), false, `${label}: script-src must not allow unsafe-inline`);
}

function assertSecurityHeaders(res: Response, label: string) {
    assertCsp(res.headers.get('content-security-policy'), label);
    assert.equal(res.headers.get('x-frame-options'), 'DENY', label);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', label);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer', label);
    assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/, label);
    assert.match(res.headers.get('permissions-policy') || '', /payment=\(\)/, label);
    assert.match(res.headers.get('permissions-policy') || '', /usb=\(\)/, label);
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin', label);
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin', label);
    assert.equal(res.headers.get('strict-transport-security'), null, `${label}: HSTS must be opt-in`);
    assert.match(res.headers.get('x-request-id') || '', /^[0-9a-f]{16}$/, label);
}

test('security headers and request ids cover redirects, API, static assets, errors, and 404 responses', async () => {
    const app = createApp({ devLocal: false, seedProblems: false, worker: false, port: 0 });
    const info = await app.start();
    try {
        const root = await fetch(`${info.origin}/`, { redirect: 'manual' });
        assert.equal(root.status, 302);
        assertSecurityHeaders(root, 'root redirect');

        const health = await fetch(`${info.origin}/healthz`);
        assert.equal(health.status, 200);
        assertSecurityHeaders(health, 'healthz');
        assert.equal(health.headers.get('cache-control'), 'no-store');

        const ready = await fetch(`${info.origin}/readyz`);
        assert.equal(ready.status, 200);
        assertSecurityHeaders(ready, 'readyz');

        const session = await fetch(`${info.origin}/codenavi/api/v1/session`);
        assert.equal(session.status, 200);
        assertSecurityHeaders(session, 'session api');

        const html = await fetch(`${info.origin}/codenavi`);
        assert.equal(html.status, 200);
        assertSecurityHeaders(html, 'spa html');

        const asset = await fetch(`${info.origin}/codenavi/src/main.mjs`);
        assert.equal(asset.status, 200);
        assertSecurityHeaders(asset, 'static javascript');

        const apiError = await fetch(`${info.origin}/codenavi/api/v1/problems/999999`);
        assert.equal(apiError.status, 404);
        assertSecurityHeaders(apiError, 'api error');

        const missing = await fetch(`${info.origin}/missing-route`);
        assert.equal(missing.status, 404);
        assertSecurityHeaders(missing, 'plain 404');
    } finally {
        await app.close();
    }
});

test('HSTS is enabled with secure cookies on API, HTML and static assets', async () => {
    const app = createApp({ devLocal: false, seedProblems: false, worker: false, port: 0, secureCookies: true });
    const info = await app.start();
    try {
        for (const path of ['/healthz', '/codenavi', '/codenavi/src/main.mjs']) {
            const res = await fetch(`${info.origin}${path}`);
            assert.equal(res.status, 200, path);
            assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains', path);
        }

        const session = await fetch(`${info.origin}/codenavi/api/v1/session`);
        assert.equal(session.status, 200, 'session api');
        assert.equal(
            session.headers.get('strict-transport-security'),
            'max-age=31536000; includeSubDomains',
            'session api HSTS',
        );
        const headersWithGetSetCookie = session.headers as Headers & { getSetCookie?: () => string[] };
        const setCookies =
            typeof headersWithGetSetCookie.getSetCookie === 'function'
                ? headersWithGetSetCookie.getSetCookie()
                : session.headers.get('set-cookie')
                  ? [session.headers.get('set-cookie') as string]
                  : [];
        assert.equal(setCookies.length, 1, 'session response must set exactly one session cookie');
        const [cookiePair, ...attributeParts] = setCookies[0].split(';').map((part) => part.trim());
        const [cookieName, ...cookieValueParts] = cookiePair.split('=');
        assert.equal(cookieName, 'codenavi_sid');
        assert.ok(cookieValueParts.join('=').length > 0, 'session cookie value must not be empty');
        const cookieAttributes = new Map(
            attributeParts.map((attribute) => {
                const [name, ...valueParts] = attribute.split('=');
                return [name.toLowerCase(), valueParts.join('=')];
            }),
        );
        assert.equal(cookieAttributes.has('secure'), true, `Set-Cookie must include Secure: ${setCookies[0]}`);
        assert.equal(cookieAttributes.has('httponly'), true, `Set-Cookie must include HttpOnly: ${setCookies[0]}`);
        assert.equal(cookieAttributes.get('samesite')?.toLowerCase(), 'lax', `Set-Cookie must include SameSite=Lax: ${setCookies[0]}`);
        assert.equal(cookieAttributes.get('path'), '/', `Set-Cookie must scope Path=/`);
    } finally {
        await app.close();
    }
});

test('rate limiter expires idle buckets automatically without weakening active windows', async () => {
    let now = 1000;
    const limiter = new SlidingRateLimiter(() => now);
    for (let index = 0; index < 1000; index += 1) await limiter.check(`expired-${index}`, 60, 100);
    assert.equal(limiter.bucketCount, 1000);

    now += 61000;
    for (let index = 0; index < 1000; index += 1) await limiter.check(`live-${index}`, 60, 2000);
    assert.equal(limiter.bucketCount, 1000);

    await limiter.check('windowed', 30, 1);
    await assert.rejects(limiter.check('windowed', 30, 1), (error: any) => error?.code === 'RATE_LIMITED');
    now += 30001;
    await limiter.check('windowed', 30, 1);
});

test('unknown internal failures use a safe error envelope without leaking implementation details', async () => {
    const app = createApp({ devLocal: true, seedProblems: false, worker: false, port: 0 });
    const info = await app.start();
    try {
        app.service.catalog = async () => {
            throw Object.assign(new Error('mongodb password secret'), { code: 'db_down' });
        };
        const res = await fetch(`${info.origin}/codenavi/api/v1/problems`);
        assert.equal(res.status, 500);
        const body = await res.text();
        assert.equal(JSON.parse(body).error.code, 'INTERNAL_ERROR');
        assert.equal(body.includes('mongodb password secret'), false);
        assert.equal(body.includes('db_down'), false);
        assertSecurityHeaders(res, 'internal error envelope');
    } finally {
        await app.close();
    }
});
