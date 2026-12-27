import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../apps/api/src/app.ts';
import { MetricsRegistry } from '../../apps/api/src/platform/observability/metrics.ts';
import { JUDGE_METRIC } from '../../apps/api/src/platform/observability/judge-metrics.ts';

/**
 * Queue age is the one O2 signal with a production emitter (m1): the judging
 * worker reports the claim, the composition root converts the enqueue instant
 * into seconds, and `/metrics` only shows the family once a sample exists.
 *
 * The submission goes through the real HTTP surface and the real worker loop
 * with the dev-local roster, so this covers the whole chain instead of the
 * helper alone.
 */
const BASE = '/codenavi/api/v1';

function client(origin: string) {
    let cookie = '';
    let csrfToken = '';
    return {
        async req(method: string, path: string, body?: unknown) {
            const headers: Record<string, string> = {};
            if (cookie) headers.Cookie = cookie;
            let payload: string | undefined;
            if (method === 'POST') {
                headers.Origin = origin;
                headers['Content-Type'] = 'application/json';
                if (csrfToken) headers['X-CodeNavi-CSRF'] = csrfToken;
                payload = JSON.stringify(body ?? {});
            }
            const response = await fetch(`${origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
            const setCookie = response.headers.get('set-cookie');
            if (setCookie) cookie = setCookie.split(';')[0];
            const text = await response.text();
            let json: any = null;
            try {
                json = JSON.parse(text);
            } catch {}
            return { status: response.status, json, text };
        },
        async session() {
            const response = await this.req('GET', `${BASE}/session`);
            assert.equal(response.status, 200, 'a dev-local session is created');
            csrfToken = response.json.csrfToken;
            return response.json;
        },
    };
}

async function pollFinished(c: ReturnType<typeof client>, recordId: string) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
        const response = await c.req('GET', `${BASE}/submissions/${recordId}`);
        if (response.json?.lifecycle === 'finished') return response.json;
        await delay(250);
    }
    return null;
}

test('a claimed task records its queue age and the family appears only after that sample', async () => {
    const metrics = new MetricsRegistry();
    const app = createApp({ devLocal: true, port: 0, worker: true, concurrency: 1, metrics });
    const info = await app.start();
    try {
        // Nothing can claim yet, so the family must not be advertised at all.
        const idle = metrics.renderPrometheus();
        for (const family of Object.values(JUDGE_METRIC)) {
            assert.ok(!idle.includes(family), `${family} must stay hidden before its first sample`);
        }

        const c = client(info.origin);
        await c.session();

        const problem = await c.req('GET', `${BASE}/problems/41`);
        assert.equal(problem.status, 200);
        const revision = await app.service.activeRevision('default', 41);
        const submitted = await c.req('POST', `${BASE}/submissions`, {
            problemId: 41,
            revisionId: problem.json.revisionId,
            runtimeId: 'sysdesign_sim',
            source: revision.manifest.referenceSolutions.sysdesign_sim,
            idempotencyKey: 'judge-queue-age-submit-1',
        });
        assert.equal(submitted.status, 202, 'the submission is admitted');

        const finished = await pollFinished(c, submitted.json.recordId);
        assert.ok(finished, 'the queued task is judged to completion');
        assert.equal(finished.verdict, 'AC', 'the reference solution is accepted');

        const exposition = metrics.renderPrometheus();
        assert.ok(exposition.includes(`# TYPE ${JUDGE_METRIC.QUEUE_AGE} gauge`), 'the family is defined by its sample');
        const line = exposition
            .split('\n')
            .find((row) => row.startsWith(`${JUDGE_METRIC.QUEUE_AGE}{mode="system_design",runtime="sysdesign_sim"} `));
        assert.ok(line, `queue age exists for the claimed route:\n${exposition}`);
        const ageSeconds = Number(line.split(' ').at(-1));
        assert.ok(Number.isFinite(ageSeconds) && ageSeconds >= 0, 'the gauge is a real, non-negative wait');

        // The attempt duration is the phase this layer can bracket honestly.
        const phaseCount = exposition
            .split('\n')
            .find((row) => row.startsWith(`${JUDGE_METRIC.PHASE_DURATION}_count{`)
                && row.includes('phase="total"')
                && row.includes('mode="system_design"')
                && row.includes('runtime="sysdesign_sim"'));
        assert.ok(phaseCount, `the attempt phase is recorded:\n${exposition}`);
        assert.equal(Number(phaseCount.split(' ').at(-1)), 1, 'exactly one attempt was timed');
        assert.ok(!/phase="(compile|run|check)"/.test(exposition), 'phases without executor timings stay hidden');

        // Families without an emitter stay hidden: no dashboard can read "no data" as healthy.
        assert.ok(!exposition.includes(JUDGE_METRIC.CLEANUP_UNCONFIRMED), 'cleanup is still unwired');
    } finally {
        await app.close();
    }
});
