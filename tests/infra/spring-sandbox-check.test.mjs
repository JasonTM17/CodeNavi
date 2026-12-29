import assert from 'node:assert/strict';
import test from 'node:test';
import { checkLocalSandbox } from '../../infra/scripts/local/spring-sandbox-check.mjs';

for (const missing of ['cpu', 'output', 'cancel', 'transport', 'cleanup']) {
    test('local judge refuses to enable execution on failed ' + missing + ' check', async () => {
        let disposed = 0;
        const client = {
            async compile() { return {}; },
            async run(_artifact, input, _limits, signal) {
                if (input === 'ready') return { verdict: 'OK', stdout: 'ready' };
                if (input === missing) return { verdict: 'OK' };
                if (input === 'cpu') return { verdict: 'TLE' };
                if (input === 'output') return { verdict: 'OLE' };
                if (missing === 'cancel') return { verdict: 'OK' };
                if (missing === 'transport') throw new Error('transport lost');
                return new Promise((_, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                });
            },
            async dispose() {
                disposed++;
                if (missing === 'cleanup') throw new Error('cleanup failed');
            },
        };
        const expected = missing === 'cleanup' ? /cleanup failed/ :
            ['cpu', 'output'].includes(missing) ? /limit checks failed/ : /confirm cancellation/;
        await assert.rejects(checkLocalSandbox(client), expected);
        assert.equal(disposed, 1);
    });
}
