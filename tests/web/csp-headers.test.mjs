/**
 * V3-P5 / PROF-06 — strict transport + content security policy at the edge.
 *
 * The web shell is now offline-clean (self-hosted woff2, zero inline script,
 * zero inline style, zero dynamic `innerHTML` sink), so the gateway can enforce a
 * policy with no `unsafe-inline` and no `unsafe-eval` for scripts. This oracle
 * pins the Caddyfile contract plus the two shell preconditions that make it
 * enforceable, and proves the checker is non-vacuous.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const CADDY = readFileSync(join(ROOT, 'infra/docker/gateway/Caddyfile'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'apps/web/index.html'), 'utf8');

function directiveMap(policy) {
    const map = new Map();
    for (const part of policy.split(';')) {
        const tokens = part.trim().split(/\s+/).filter(Boolean);
        if (!tokens.length) continue;
        map.set(tokens[0].toLowerCase(), tokens.slice(1));
    }
    return map;
}

/** The single strict policy the edge must serve (and the report-only twin must copy verbatim). */
function policiesIn(caddyfile) {
    const enforce = [...caddyfile.matchAll(/Content-Security-Policy\s+"([^"]+)"/g)].map((m) => m[1]);
    const report = [...caddyfile.matchAll(/Content-Security-Policy-Report-Only\s+"([^"]+)"/g)].map((m) => m[1]);
    return { enforce, report };
}

function scriptSourceViolations(policy) {
    const directives = directiveMap(policy);
    const problems = [];
    for (const name of ['script-src', 'script-src-elem', 'default-src']) {
        const values = directives.get(name);
        if (!values) continue;
        for (const value of values) {
            const lowered = value.toLowerCase();
            if (lowered.includes('unsafe-')) problems.push(`${name}: ${value}`);
            if (lowered === '*' || lowered.startsWith('*')) problems.push(`${name}: wildcard ${value}`);
            if (/^(?:https?|data|blob):/.test(lowered)) problems.push(`${name}: scheme source ${value}`);
            if (lowered.startsWith("'nonce-")) problems.push(`${name}: per-request nonce is not servable by a static gateway`);
        }
    }
    return problems;
}

const { enforce, report } = policiesIn(CADDY);
const POLICY = enforce[0] ?? '';

test('the gateway emits exactly one enforced policy and a report-only twin', () => {
    assert.equal(enforce.length, 1, `expected one enforced Content-Security-Policy, got ${enforce.length}`);
    assert.equal(report.length, 1, `expected one report-only policy, got ${report.length}`);
    assert.equal(report[0], POLICY, 'the rollback policy must be the enforced policy verbatim');
    assert.match(CADDY, /@csp_enforce\s+expression/, 'the enforced policy must be gated by an env expression');
    assert.match(CADDY, /@csp_report\s+expression/, 'the report-only twin must be gated by the same env switch');
    assert.match(CADDY, /CODENAVI_CSP_REPORT_ONLY/, 'the rollback switch must be an explicit env flag');
});

test('policy is self-only: no unsafe-inline/unsafe-eval, no third-party origin', () => {
    const directives = directiveMap(POLICY);
    assert.ok(directives.size >= 9, `expected the full policy, got ${directives.size} directives`);
    assert.deepEqual(directives.get('default-src'), ["'self'"]);
    assert.deepEqual(directives.get('script-src'), ["'self'"]);
    assert.deepEqual(directives.get('style-src'), ["'self'"]);
    assert.deepEqual(directives.get('font-src'), ["'self'"]);
    assert.deepEqual(directives.get('connect-src'), ["'self'"]);
    assert.deepEqual(directives.get('img-src'), ["'self'", 'data:']);
    assert.deepEqual(directives.get('form-action'), ["'self'"]);
    assert.deepEqual(directives.get('object-src'), ["'none'"]);
    assert.deepEqual(directives.get('base-uri'), ["'self'"]);
    assert.deepEqual(directives.get('frame-ancestors'), ["'none'"]);
    assert.deepEqual(scriptSourceViolations(POLICY), [], 'script sources must be self-only');
    assert.equal(POLICY.includes('unsafe-inline'), false, 'no unsafe-inline anywhere in the policy');
});

test('oracle is non-vacuous: unsafe-inline, wildcard and scheme script sources are refused', () => {
    const bad = [
        "default-src 'self'; script-src 'self' 'unsafe-inline'",
        "default-src 'self'; script-src *",
        "default-src 'self'; script-src https://cdn.example",
        "default-src 'self'; script-src 'nonce-abc123'",
        "default-src 'self'; script-src 'self' 'unsafe-eval'",
    ];
    for (const policy of bad) {
        assert.ok(scriptSourceViolations(policy).length > 0, `must refuse: ${policy}`);
    }
    assert.deepEqual(scriptSourceViolations("default-src 'self'; script-src 'self'"), []);
});

test('HSTS is conditional on a real HTTPS request and never sent over plain http', () => {
    const hstsLines = CADDY.split(/\r?\n/).filter((line) => line.includes('Strict-Transport-Security'));
    assert.equal(hstsLines.length, 2, 'exactly two HSTS lines: direct TLS and opted-in trusted proxy');
    for (const line of hstsLines) {
        assert.match(line, /@https_(?:direct|forwarded)/, 'HSTS must be attached to a matcher, not applied unconditionally');
        assert.match(line, /max-age=31536000/, 'HSTS max-age must be one year');
        assert.match(line, /includeSubDomains/, 'HSTS must cover subdomains');
    }
    assert.match(hstsLines[0], /@https_direct/);
    assert.match(hstsLines[1], /@https_forwarded/);
    assert.match(CADDY, /@https_direct\s+expression\s+\{http\.request\.scheme\} == "https"/, 'the direct matcher must test the request scheme');
    const forwarded = /@https_forwarded\s*\{([\s\S]*?)\n\s*\}/.exec(CADDY)?.[1] ?? '';
    assert.match(forwarded, /remote_ip\s+\{\$CODENAVI_TRUSTED_PROXY_CIDRS:\}/, 'trusted proxy CIDRs must default to empty');
    assert.match(forwarded, /header X-Forwarded-Proto https/, 'forwarded HSTS requires X-Forwarded-Proto https');
    assert.equal(/private_ranges/.test(CADDY), false, 'private_ranges must never be trusted implicitly for HSTS');
    assert.doesNotMatch(CADDY, /@https_request\b/, 'the ungated pre-C27 matcher must be gone');
});

test('C27 negative: untrusted client spoofing X-Forwarded-Proto never receives HSTS', () => {
    // Mirror the Caddyfile matcher semantics: direct TLS scheme OR (explicit trusted CIDR AND XFP=https).
    const hstsFor = ({ scheme, remoteIp, forwardedProto, trustedCidrs = '' }) => {
        if (scheme === 'https') return true;
        const trusted = trustedCidrs.split(/\s+/).filter(Boolean);
        if (trusted.length === 0) return false;
        const inCidr = trusted.some((cidr) => cidr === `${remoteIp}/32`);
        return inCidr && forwardedProto === 'https';
    };
    assert.equal(hstsFor({ scheme: 'http', remoteIp: '203.0.113.9', forwardedProto: 'https' }), false);
    assert.equal(hstsFor({ scheme: 'http', remoteIp: '10.0.0.5', forwardedProto: 'https' }), false, 'private IP alone is not trusted by default');
    assert.equal(hstsFor({ scheme: 'http', remoteIp: '203.0.113.9', forwardedProto: 'https', trustedCidrs: '10.0.0.5/32' }), false);
    assert.equal(hstsFor({ scheme: 'http', remoteIp: '10.0.0.5', forwardedProto: 'https', trustedCidrs: '10.0.0.5/32' }), true);
    assert.equal(hstsFor({ scheme: 'https', remoteIp: '203.0.113.9', forwardedProto: 'http' }), true);
});

test('C23/C27: origin baseline CSP matches the edge policy and rollback strips upstream headers', () => {
    const origin = readFileSync(join(ROOT, 'apps/server/app/src/main/kotlin/vn/codenavi/app/config/AntiAiSecurityHeadersFilter.kt'), 'utf8');
    const directives = POLICY.split(';').map((part) => part.trim()).filter(Boolean);
    for (const directive of directives) {
        const [name, ...values] = directive.split(/\s+/);
        assert.ok(origin.includes(name) && origin.includes(values.join(' ')), `origin CSP missing ${directive}`);
    }
    assert.match(origin, /Content-Security-Policy-Report-Only/);
    assert.match(origin, /Content-Security-Policy/);
    assert.match(origin, /cspReportOnly/);
    assert.match(CADDY, /header_down -Content-Security-Policy\b/);
    assert.match(CADDY, /header_down -Content-Security-Policy-Report-Only\b/);
    const compose = readFileSync(join(ROOT, 'infra/docker/compose.yaml'), 'utf8');
    const spring = compose.slice(compose.indexOf('\n  spring-server:'), compose.indexOf('\n  postgres:'));
    const gateway = compose.slice(compose.indexOf('\n  gateway:'), compose.indexOf('\n  spring-server:'));
    assert.match(gateway, /CODENAVI_CSP_REPORT_ONLY:\s*\$\{CODENAVI_CSP_REPORT_ONLY:-false\}/);
    assert.match(spring, /CODENAVI_CSP_REPORT_ONLY:\s*\$\{CODENAVI_CSP_REPORT_ONLY:-false\}/);
    const appYml = readFileSync(join(ROOT, 'apps/server/app/src/main/resources/application.yml'), 'utf8');
    assert.match(appYml, /csp-report-only:\s*\$\{CODENAVI_CSP_REPORT_ONLY:false\}/);
});

test('cache policy: ES modules are edge-cached with a bounded policy, HTML is never cached', () => {
    const staticBlock = /@static_assets\s*\{([\s\S]*?)\}/.exec(CADDY)?.[1] ?? '';
    assert.match(staticBlock, /path \*\.js \*\.css/, 'the static matcher must keep its extension scope');
    assert.match(staticBlock, /\*\.mjs/, 'ES modules must be covered by the static matcher (LBUG-06)');
    assert.equal(
        staticBlock.includes('*.html'),
        false,
        'HTML must stay out of the asset matcher so the shell keeps its no-store/ETag policy',
    );
    assert.match(
        CADDY,
        /header @static_assets Cache-Control "public, max-age=3600, stale-while-revalidate=86400"/,
        'the bounded cache policy stays in force while the immutable upgrade is blocked',
    );
});

test('objective: content-hashed artifacts are immutable at the edge', { todo: 'BLOCKED: tests/infra/edge-compression.test.mjs:58,61 pins the pre-v3 bounded policy and forbids `immutable`; needs an owner decision on that out-of-lane oracle' }, () => {
    assert.match(CADDY, /path_regexp hashed/, 'the edge needs a content-hash matcher');
    assert.match(CADDY, /header @hashed_assets Cache-Control "public, max-age=31536000, immutable"/, 'hashed artifacts must be immutable');
    assert.match(CADDY, /header @unhashed_assets Cache-Control "no-cache, must-revalidate"/, 'unhashed artifacts must revalidate');
    const infraOracle = readFileSync(join(ROOT, 'tests/infra/edge-compression.test.mjs'), 'utf8');
    assert.doesNotMatch(infraOracle, /must not use immutable for unhashed assets/, 'the blocking assertion must be retired first');
});

test('shell preconditions: no inline script/style, no eval/Function in the web tree', () => {
    assert.equal(/<script[^>]*>[\s\S]*?<\/script>/.test(INDEX_HTML.replace(/<script[^>]*>\s*<\/script>/g, '')), false);
    const scripts = INDEX_HTML.match(/<script\b[^>]*>/g) ?? [];
    for (const tag of scripts) {
        assert.match(tag, /src=/, `every script tag must be an external module, got ${tag}`);
        assert.equal(/\bstyle\b/.test(tag), false, 'script tags must not carry inline attributes');
    }
    assert.equal(/<style\b/i.test(INDEX_HTML), false, 'no inline <style> block');
    const scans = [];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (/\.(?:mjs|js)$/.test(entry.name)) scans.push(full);
        }
    };
    walk(join(ROOT, 'apps/web/src'));
    const offenders = [];
    for (const file of scans) {
        const text = readFileSync(file, 'utf8');
        if (/\beval\s*\(/.test(text)) offenders.push(`${file}: eval()`);
        if (/new Function\s*\(/.test(text)) offenders.push(`${file}: new Function()`);
        if (/new Worker\s*\(/.test(text)) offenders.push(`${file}: new Worker()`);
    }
    assert.deepEqual(offenders, [], 'script-src self + no unsafe-eval needs a eval/Function/Worker-free tree');
});

test('B14: built dist/index.html stays free of inline script/importmap blocks under enforced CSP', () => {
    const distHtmlPath = join(ROOT, 'apps/web/dist/index.html');
    assert.equal(existsSync(distHtmlPath), true, 'apps/web/dist/index.html must exist after web build');
    const distHtml = readFileSync(distHtmlPath, 'utf8');
    assert.equal(/<script\s+type="importmap"/i.test(distHtml), false, 'inline importmap is forbidden under script-src self');
    assert.equal(
        /<script[^>]*>[\s\S]*?<\/script>/.test(distHtml.replace(/<script[^>]*>\s*<\/script>/g, '')),
        false,
        'dist/index.html must contain zero inline script bodies',
    );
    assert.equal(/<style\b/i.test(distHtml), false, 'dist/index.html must contain zero inline style blocks');
    const scripts = distHtml.match(/<script\b[^>]*>/g) ?? [];
    assert.ok(scripts.length >= 1, 'dist/index.html must load at least one external script');
    for (const tag of scripts) {
        assert.match(tag, /src="\/codenavi\/src\/[^"]+\.[0-9a-f]{20}\.(?:mjs|js)"/, `dist script must be external hashed: ${tag}`);
    }
});
