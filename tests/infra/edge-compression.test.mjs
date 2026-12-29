import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..');

const caddyfiles = [
    {
        name: 'Caddyfile',
        path: resolve(repoRoot, 'infra/docker/gateway/Caddyfile'),
        requiredRoutes: ['reverse_proxy web:8888'],
    },
    {
        name: 'Caddyfile.postgres',
        path: resolve(repoRoot, 'infra/docker/gateway/Caddyfile.postgres'),
        requiredRoutes: [
            'reverse_proxy /codenavi/api/* spring-server:8080',
            'reverse_proxy /system/* spring-server:8080',
            'reverse_proxy /healthz spring-server:8080',
            'reverse_proxy /readyz spring-server:8080',
            'reverse_proxy spring-server:8080',
        ],
    },
];

for (const cfg of caddyfiles) {
    test(`${cfg.name} enables zstd/gzip compression and preserves routes`, () => {
        const content = readFileSync(cfg.path, 'utf8');
        assert.match(content, /^\s*encode zstd gzip\s*$/m, `${cfg.name} must enable encode zstd gzip`);
        assert.match(content, /^\s*redir \/ \/codenavi 302\s*$/m, `${cfg.name} must preserve root redirect`);
        for (const route of cfg.requiredRoutes) {
            assert.ok(content.includes(route), `${cfg.name} must preserve route: ${route}`);
        }
    });

    test(`${cfg.name} scopes static asset caching away from APIs and index.html`, () => {
        const content = readFileSync(cfg.path, 'utf8');

        // Must define @static_assets excluding API/system/health paths and matching only static extensions
        assert.match(content, /@static_assets\s*\{/, `${cfg.name} must define @static_assets matcher`);
        assert.match(
            content,
            /not path \/codenavi\/api\/\*/,
            `${cfg.name} @static_assets must exclude /codenavi/api/*`,
        );
        assert.match(
            content,
            /path \*\.js \*\.css/,
            `${cfg.name} @static_assets must scope to static asset extensions`,
        );
        assert.doesNotMatch(
            content,
            /path[^\n]*\*\.html|path[^\n]*index\.html/,
            `${cfg.name} must not cache mutable HTML files`,
        );

        // Must use bounded Cache-Control without immutable (web bundle is unhashed)
        assert.match(
            content,
            /header @static_assets Cache-Control "public, max-age=3600, stale-while-revalidate=86400"/,
            `${cfg.name} must set bounded Cache-Control on @static_assets only`,
        );
        assert.doesNotMatch(content, /immutable/i, `${cfg.name} must not use immutable for unhashed assets`);

        // Must never strip Vary or set global/API public Cache-Control
        assert.doesNotMatch(content, /header\s+-Vary/i, `${cfg.name} must never strip Vary header`);
        assert.doesNotMatch(
            content,
            /^\s*header\s+Cache-Control\b/m,
            `${cfg.name} must not set unscoped Cache-Control`,
        );
    });
}
