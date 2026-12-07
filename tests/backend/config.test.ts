import { test } from 'node:test';
import assert from 'node:assert/strict';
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
