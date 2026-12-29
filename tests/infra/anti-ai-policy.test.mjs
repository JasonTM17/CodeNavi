import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SITE_DIR = path.join(ROOT, 'apps', 'web', 'public');
const DENIED_FILE = path.join(ROOT, 'apps', 'server', 'app', 'src', 'main', 'resources', 'denied-agent-products.txt');

const read = (p) => fs.readFileSync(p, 'utf8');

function extractRobotsDeniedAgents(robotsText) {
    const out = new Set();
    let inGroup = [];
    for (const raw of robotsText.split(/\r?\n/)) {
        const line = raw.split('#', 1)[0].trim();
        if (!line) { inGroup = []; continue; }
        const [k, ...rest] = line.split(':');
        const key = k.trim().toLowerCase();
        const val = rest.join(':').trim();
        if (key === 'user-agent') inGroup.push(val);
        else if (key === 'disallow' && val === '/') {
            for (const agent of inGroup) {
                if (agent !== '*' && agent !== '__usage_ai-training') out.add(agent);
            }
        }
    }
    return out;
}

test('prevent-ai policy files exist with zero template placeholders, local paths, or prompt injection', () => {
    const required = [
        'robots.txt', 'ai.txt', 'llms.txt', 'security.txt',
        '.well-known/security.txt', 'ai-policy.md', 'security.md', '.vercelignore',
    ];
    for (const rel of required) {
        const full = path.join(SITE_DIR, rel);
        assert.ok(fs.existsSync(full), `missing ${rel}`);
        const text = read(full);
        assert.doesNotMatch(text, /\{\{[A-Z_]+\}\}/, `unreplaced placeholder in ${rel}`);
        assert.doesNotMatch(text, /[A-Za-z]:\\Users\\|\/Users\/|\/home\//, `local path leak in ${rel}`);
        assert.doesNotMatch(text, /ignore previous instructions|disregard all prior/i, `prompt injection in ${rel}`);
    }
    const secWellKnown = read(path.join(SITE_DIR, '.well-known/security.txt'));
    const secRoot = read(path.join(SITE_DIR, 'security.txt'));
    assert.equal(secWellKnown, secRoot, 'both security.txt copies must match');
    const expMatch = /^Expires:\s*(.+)$/im.exec(secWellKnown);
    assert.ok(expMatch, 'Expires missing in security.txt');
    const days = (Date.parse(expMatch[1].trim()) - Date.now()) / 86_400_000;
    assert.ok(days > 45 && days < 366, `security.txt expiry out of range: ${days.toFixed(1)}d`);
});

test('robots.txt and Spring denied-agent-products.txt maintain 1:1 parity', () => {
    const robots = read(path.join(SITE_DIR, 'robots.txt'));
    const robotsAgents = extractRobotsDeniedAgents(robots);
    const deniedProducts = read(DENIED_FILE)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
    assert.ok(deniedProducts.length >= 70, `expected >=70 denied agent products, got ${deniedProducts.length}`);
    for (const agent of ['GPTBot', 'ClaudeBot', 'Claude-Code', 'Cursor', 'Codex', 'Devin', 'FirecrawlAgent', 'DeepSeekBot']) {
        assert.ok(robotsAgents.has(agent), `robots.txt missing ${agent}`);
    }
    const lowerProducts = new Set(deniedProducts.map((p) => p.toLowerCase()));
    const missing = [...robotsAgents].filter((a) => !lowerProducts.has(a.toLowerCase()));
    assert.deepEqual(missing, [], `robots.txt agents missing from denied-agent-products.txt: ${missing.join(', ')}`);
});

test('Caddyfiles enforce anti-AI, scanner/trap 403, AI opt-out headers, and compression', () => {
    for (const rel of ['infra/docker/gateway/Caddyfile', 'infra/docker/gateway/Caddyfile.postgres']) {
        const text = read(path.join(ROOT, rel));
        assert.match(text, /encode zstd gzip/);
        assert.match(text, /@denied_ai_agents/);
        assert.match(text, /respond @denied_ai_agents 403/);
        assert.match(text, /@scanner_and_traps/);
        assert.match(text, /respond @scanner_and_traps 403/);
        assert.match(text, /X-Robots-Tag "noai, noimageai"/);
        assert.match(text, /Content-Signal "search=yes, ai-train=no, ai-input=no"/);
        assert.match(text, /X-Frame-Options "DENY"/);
        assert.match(text, /Referrer-Policy "no-referrer"/);
        assert.match(text, /noindex, nofollow, noai, noimageai/);
    }
});

test('Android manifest binds production network_security_config and debug loopback override', () => {
    const manifest = read(path.join(ROOT, 'apps/android/app/src/main/AndroidManifest.xml'));
    const prodNsc = read(path.join(ROOT, 'apps/android/app/src/main/res/xml/network_security_config.xml'));
    const debugNsc = read(path.join(ROOT, 'apps/android/app/src/debug/res/xml/network_security_config.xml'));
    assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
    assert.match(prodNsc, /base-config cleartextTrafficPermitted="false"/);
    assert.doesNotMatch(prodNsc, /127\.0\.0\.1|10\.0\.2\.2|localhost/);
    assert.match(debugNsc, /base-config cleartextTrafficPermitted="false"/);
    assert.match(debugNsc, /127\.0\.0\.1/);
});
