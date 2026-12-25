import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * The limiter contract every transport surface codes against. The in-process
 * implementation answers synchronously and the Mongo-backed one returns a
 * promise, so call sites always `await` and never branch on the store kind.
 */
export interface RateLimiter {
    check(key: string, windowSeconds: number, limit: number): Promise<void>;
}

/**
 * In-process sliding-window limiter. Deliberately not shared-state: a
 * horizontally scaled service runs one per instance, and the durable guards
 * (submission quota, admission lock) live in the data plane instead.
 */
export class SlidingRateLimiter implements RateLimiter {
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

    async check(key: string, windowSeconds: number, limit: number): Promise<void> {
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

/**
 * Mongo-backed sliding-window limiter preserving exact per-key sliding semantics
 * across processes. Each key is a single document whose entries array holds [ts, nonce]
 * pairs; a pipeline update atomically filters expired entries and appends the new entry
 * only when the live count is below the limit, so concurrent writers in separate
 * processes cannot over-admit. Admission is decided by nonce membership in the stored
 * array, which is collision-free even for same-millisecond concurrent checks.
 */
export class MongoSlidingRateLimiter implements RateLimiter {
    private readonly collection: any;
    private readonly now: () => number;

    constructor(collection: any, now: () => number = Date.now) {
        this.collection = collection;
        this.now = now;
    }

    async check(key: string, windowSeconds: number, limit: number): Promise<void> {
        const now = this.now();
        const windowMs = windowSeconds * 1000;
        const cutoff = now - windowMs;
        const nonce = randomBytes(8).toString('hex');
        const pipeline = [
            {
                $set: {
                    entries: {
                        $let: {
                            vars: {
                                live: {
                                    $filter: {
                                        input: { $ifNull: ['$entries', []] },
                                        as: 'entry',
                                        cond: { $gt: [{ $arrayElemAt: ['$$entry', 0] }, cutoff] },
                                    },
                                },
                            },
                            in: {
                                $cond: [
                                    { $lt: [{ $size: '$$live' }, limit] },
                                    { $concatArrays: ['$$live', [[now, nonce]]] },
                                    '$$live',
                                ],
                            },
                        },
                    },
                    expiresAt: new Date(now + windowMs),
                },
            },
        ];
        let updated: any;
        try {
            updated = await this.collection.findOneAndUpdate(
                { _id: key },
                pipeline,
                { upsert: true, returnDocument: 'after' },
            );
        } catch (error: any) {
            // Concurrent first-use upsert in another process can lose the insert race
            // with a duplicate-key error; retry once — the winner's document now exists
            // and the retry is a plain atomic update on it.
            if (error?.code !== 11000) throw error;
            updated = await this.collection.findOneAndUpdate(
                { _id: key },
                pipeline,
                { upsert: false, returnDocument: 'after' },
            );
        }
        const entries = updated?.entries || [];
        const admitted = entries.some((entry: any) => Array.isArray(entry) && entry[1] === nonce);
        if (!admitted) domain.fail('RATE_LIMITED', 429);
    }
}

/** Collection the Mongo-backed limiter owns; declared in DATA_OWNERSHIP for the boundary gate. */
export const RATE_LIMIT_COLLECTION = 'codenavi.ratelimits';
