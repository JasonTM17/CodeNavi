import { api } from './api.mjs';
import { applyPolledRecord, boundedDelay } from '../state/state.mjs';

function sleep(ms, signal) {
    return new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
            clearTimeout(timer);
            signal?.removeEventListener('abort', done);
            resolve();
        }
        signal?.addEventListener('abort', done, { once: true });
    });
}

/**
 * Poll GET /submissions/:recordId until the record reaches a terminal
 * lifecycle ('finished' | 'canceled') or the signal aborts. `onUpdate(current,
 * error)` fires on every accepted record and on poll failures (with backoff
 * via boundedDelay). Resolves with the latest accepted record (or null).
 * Adopted by the workspace view in phase 03.
 */
export async function pollRecord(recordId, { onUpdate, signal, intervalMs = 800, maxAttempts = 8 } = {}) {
    let current = null;
    let lost = 0;
    while (!signal?.aborted) {
        try {
            const incoming = await api(`/submissions/${recordId}`, undefined, {
                signal,
                timeoutMs: 45000,
            });
            const next =
                current === null && incoming?.recordId === recordId
                    ? incoming
                    : applyPolledRecord(current, recordId, incoming);
            if (next !== current) {
                current = next;
                lost = 0;
                onUpdate?.(current, null);
            }
            if (current && ['finished', 'canceled'].includes(current.lifecycle)) return current;
            await sleep(intervalMs, signal);
        } catch (e) {
            if (signal?.aborted) break;
            lost += 1;
            onUpdate?.(current, e);
            if (lost >= maxAttempts) break;
            await sleep(boundedDelay(lost), signal);
        }
    }
    return current;
}
