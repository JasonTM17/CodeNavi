import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../domain/validation.cjs');

/**
 * In-process sliding-window limiter. Deliberately not shared-state: a
 * horizontally scaled service runs one per instance, and the durable guards
 * (submission quota, admission lock) live in the data plane instead.
 */
export class SlidingRateLimiter {
    private buckets = new Map<string, Array<{ at: number; expiresAt: number }>>();
    private checks = 0;
    private readonly now: () => number;

    constructor(now: () => number = Date.now) {
        this.now = now;
    }

    get bucketCount() {
        return this.buckets.size;
    }

    private sweep(now: number) {
        for (const [bucket, entries] of this.buckets) {
            const live = entries.filter((entry) => entry.expiresAt > now);
            if (live.length) this.buckets.set(bucket, live);
            else this.buckets.delete(bucket);
        }
    }

    check(key: string, windowSeconds: number, limit: number) {
        const now = this.now();
        const windowMs = windowSeconds * 1000;
        const cutoff = now - windowMs;
        const entries = (this.buckets.get(key) || []).filter((entry) => entry.expiresAt > now && entry.at > cutoff);
        if (entries.length >= limit) domain.fail('RATE_LIMITED', 429);
        entries.push({ at: now, expiresAt: now + windowMs });
        this.buckets.set(key, entries);
        this.checks += 1;
        if (this.checks % 1000 === 0) this.sweep(now);
    }
}
