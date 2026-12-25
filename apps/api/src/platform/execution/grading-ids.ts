import { createRequire } from 'node:module';
import { ObjectId } from '../store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Deterministic identity helpers shared by the submission and judging
 * contexts. `queueId` makes queue insertion idempotent per (record, generation)
 * and `rejudge` reuses it as the history document id, so both sides must derive
 * it the same way.
 */
export const queueId = (rid: ObjectId, generation: number) =>
    new ObjectId(domain.digest(`${rid}:${generation}`).replace(/^sha256:/, '').slice(0, 24));

export const controllerKey = (rid: ObjectId | string, attemptId: string) => `${rid}:${attemptId}`;

export const ignoringDuplicateKey = async (write: () => Promise<unknown>) => {
    try {
        await write();
    } catch (error: any) {
        if (error?.code !== 11000) throw error;
    }
};
