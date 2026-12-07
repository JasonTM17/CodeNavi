import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRuntimeConfig } from '../../backend/src/platform/config.ts';

test('production configuration fails closed and validates explicit operational controls', () => {
    assert.throws(
        () => loadRuntimeConfig({ NODE_ENV: 'production' }),
        /MONGO_URL is required/,
    );
    assert.throws(
        () =>
            loadRuntimeConfig({
                NODE_ENV: 'production',
                MONGO_URL: 'mongodb://example',
                CODENAVI_DEV_LOCAL: '1',
            }),
        /forbidden/,
    );
    assert.throws(
        () =>
            loadRuntimeConfig({
                NODE_ENV: 'production',
                MONGO_URL: 'mongodb://example',
                CODENAVI_BOOTSTRAP_ADMIN_EMAIL: 'admin@example.com',
            }),
        /must be configured together/,
    );
    assert.throws(() => loadRuntimeConfig({ PORT: '70000' }), /Invalid PORT/);

    const production = loadRuntimeConfig({
        NODE_ENV: 'production',
        MONGO_URL: 'mongodb://example',
        CODENAVI_BOOTSTRAP_ADMIN_EMAIL: 'admin@example.com',
        CODENAVI_BOOTSTRAP_ADMIN_PASSWORD: 'Correct-Horse-42!',
        CODENAVI_TRUST_PROXY: 'true',
    });
    assert.equal(production.production, true);
    assert.equal(production.secureCookies, true);
    assert.equal(production.trustProxy, true);
    assert.equal(production.host, '0.0.0.0');
    assert.equal(production.seedProblems, false);
    assert.equal(production.bootstrapAdmin?.email, 'admin@example.com');

    const development = loadRuntimeConfig({ CODENAVI_DEV_LOCAL: '1' });
    assert.equal(development.production, false);
    assert.equal(development.devLocal, true);
    assert.equal(development.secureCookies, false);
    assert.equal(development.seedProblems, true);
});

test('bootstrap admin password can come from a secret file without plaintext env', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-config-'));
    const secretPath = join(dir, 'bootstrap-password');
    writeFileSync(secretPath, 'File-Generated-Secret-42!\n', { mode: 0o600 });
    try {
        const config = loadRuntimeConfig({
            NODE_ENV: 'production',
            MONGO_URL: 'mongodb://example',
            CODENAVI_BOOTSTRAP_ADMIN_EMAIL: 'admin@example.com',
            CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: secretPath,
        });
        assert.equal(config.bootstrapAdmin?.password, 'File-Generated-Secret-42!');
        assert.throws(
            () => loadRuntimeConfig({
                NODE_ENV: 'production',
                MONGO_URL: 'mongodb://example',
                CODENAVI_BOOTSTRAP_ADMIN_EMAIL: 'admin@example.com',
                CODENAVI_BOOTSTRAP_ADMIN_PASSWORD: 'direct',
                CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: secretPath,
            }),
            /not both/,
        );
        assert.throws(
            () => loadRuntimeConfig({
                NODE_ENV: 'production',
                MONGO_URL: 'mongodb://example',
                CODENAVI_BOOTSTRAP_ADMIN_EMAIL: 'admin@example.com',
                CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE: join(dir, 'missing'),
            }),
            /Unable to read/,
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

