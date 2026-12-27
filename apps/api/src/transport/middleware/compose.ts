import type { NextFn } from '../types.ts';

export type Middleware<T> = (ctx: T, next: NextFn) => Promise<void>;

/**
 * Onion-style async middleware composer (guards against calling next() twice).
 */
export function composeMiddleware<T>(middlewares: readonly Middleware<T>[], terminal: (ctx: T) => Promise<void>) {
    return async function runPipeline(ctx: T): Promise<void> {
        let lastIndex = -1;
        async function dispatch(index: number): Promise<void> {
            if (index <= lastIndex) {
                throw new Error('Middleware called next() multiple times');
            }
            lastIndex = index;
            if (index >= middlewares.length) {
                await terminal(ctx);
                return;
            }
            const mw = middlewares[index];
            await mw(ctx, () => dispatch(index + 1));
        }
        await dispatch(0);
    };
}
