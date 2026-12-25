import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * The shared typed error contract. It wraps the domain module's
 * `CodeNaviError` instead of redefining it, so `sendError` and every
 * `instanceof` check keep observing the same class identity.
 */
export interface DomainError extends Error {
    code: string;
    status: number;
}

export const DomainError = domain.CodeNaviError as new (code: string, status?: number) => DomainError;

export function isDomainError(error: unknown): error is DomainError {
    return error instanceof domain.CodeNaviError;
}

export function createDomainError(code: string, status = 400): DomainError {
    return new DomainError(code, status);
}

/**
 * Throws the shared domain error. An optional message preserves callers that
 * expose a human-readable message while keeping the same code/status contract.
 */
export function fail(code: string, status = 400, message?: string): never {
    if (message === undefined) return domain.fail(code, status) as never;
    const error = createDomainError(code, status);
    error.message = message;
    throw error;
}
