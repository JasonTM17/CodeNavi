import type { Server } from 'node:http';
import type { Store } from '../platform/store.ts';
import type { MetricsRegistry, StructuredLogger } from '../platform/observability/index.ts';

export interface LifecycleOptions {
    store: Store;
    ownsStore: boolean;
    metrics: MetricsRegistry;
    logger: StructuredLogger;
    shutdownTimeoutMs: number;
    destroyService: () => Promise<void>;
    cleanups: Array<() => Promise<void> | void>;
}

export interface StartLifecycleOptions {
    server: Server;
    host: string;
    port: number;
    prepare: () => Promise<{ seeded?: any } | void>;
}

export interface StartedApp {
    port: number;
    origin: string;
    seeded?: any;
}

export interface AppLifecycle {
    isDraining(): boolean;
    requestStarted(): number;
    requestEnded(): number;
    start(options: StartLifecycleOptions): Promise<StartedApp>;
    close(): Promise<void>;
}

/**
 * Owns the HTTP server and store lifecycle for createApp: request draining,
 * listen/address reporting, idempotent close, cleanup ordering and owned-store
 * closing. Domain bootstrap and worker semantics stay in the injected hooks.
 */
export function createLifecycle(options: LifecycleOptions): AppLifecycle {
    const { store, ownsStore, metrics, logger, shutdownTimeoutMs, destroyService, cleanups } = options;
    let draining = false;
    let inflightRequests = 0;
    let closingPromise: Promise<void> | null = null;
    let activeServer: Server | null = null;
    const drainWaiters = new Set<() => void>();
    const notifyIfDrained = () => {
        if (inflightRequests === 0) {
            for (const wake of drainWaiters) wake();
            drainWaiters.clear();
        }
    };

    return {
        isDraining: () => draining,
        requestStarted: () => {
            inflightRequests += 1;
            return inflightRequests;
        },
        requestEnded: () => {
            inflightRequests = Math.max(0, inflightRequests - 1);
            notifyIfDrained();
            return inflightRequests;
        },
        async start({ server, host, port: listenPort, prepare }: StartLifecycleOptions): Promise<StartedApp> {
            activeServer = server;
            const prepared = await prepare();
            await new Promise<void>((resolveListen, rejectListen) => {
                server.once('error', rejectListen);
                server.listen(listenPort, host, () => {
                    server.removeListener('error', rejectListen);
                    resolveListen();
                });
            });
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : listenPort;
            metrics.setGauge('codenavi_ready_state', 1);
            return { port, origin: `http://${host}:${port}`, seeded: prepared?.seeded ?? null };
        },
        close() {
            if (closingPromise) return closingPromise;
            closingPromise = (async () => {
                const closeStart = Date.now();
                draining = true;
                metrics.setGauge('codenavi_ready_state', 0);
                logger.info('codenavi.shutdown.start', { inflightRequests, shutdownTimeoutMs });

                const server = activeServer;
                const serverListening = !!server && server.listening;
                const serverClosed = serverListening
                    ? new Promise<void>((done) => {
                          server!.close(() => done());
                          server!.closeIdleConnections?.();
                      })
                    : Promise.resolve();

                let timedOut = false;
                let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
                if (inflightRequests > 0 || serverListening) {
                    const drained = new Promise<void>((done) => {
                        if (inflightRequests === 0) {
                            done();
                            return;
                        }
                        drainWaiters.add(done);
                    });
                    const timeout = new Promise<void>((done) => {
                        timeoutTimer = setTimeout(() => {
                            timedOut = true;
                            done();
                        }, shutdownTimeoutMs);
                        timeoutTimer.unref?.();
                    });
                    await Promise.race([Promise.all([drained, serverClosed]), timeout]);
                    if (timeoutTimer) clearTimeout(timeoutTimer);
                    if (timedOut) {
                        logger.warn('codenavi.shutdown.timeout', { inflightRequests, shutdownTimeoutMs });
                        server?.closeAllConnections?.();
                        await Promise.race([serverClosed, new Promise<void>((done) => setTimeout(done, 500).unref?.())]);
                    }
                }

                await destroyService();
                for (const fn of cleanups.splice(0)) {
                    await fn();
                }
                if (ownsStore) await store.close();
                logger.info('codenavi.shutdown.done', { durationMs: Date.now() - closeStart, timedOut });
            })();
            return closingPromise;
        },
    };
}
