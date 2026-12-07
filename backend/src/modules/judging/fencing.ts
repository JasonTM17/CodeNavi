import { createRequire } from 'node:module';
import { STATUS } from '../../domain/constants.ts';
import { ObjectId } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

export const nativeStatus: Record<string, number> = {
    AC: STATUS.STATUS_ACCEPTED,
    WA: STATUS.STATUS_WRONG_ANSWER,
    CE: STATUS.STATUS_COMPILE_ERROR,
    RE: STATUS.STATUS_RUNTIME_ERROR,
    TLE: STATUS.STATUS_TIME_LIMIT_EXCEEDED,
    MLE: STATUS.STATUS_MEMORY_LIMIT_EXCEEDED,
    OLE: STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED,
    SE: STATUS.STATUS_SYSTEM_ERROR,
};

export const queueId = (rid: ObjectId, generation: number) =>
    new ObjectId(domain.digest(`${rid}:${generation}`).replace(/^sha256:/, '').slice(0, 24));

export const controllerKey = (rid: ObjectId | string, attemptId: string) => `${rid}:${attemptId}`;
