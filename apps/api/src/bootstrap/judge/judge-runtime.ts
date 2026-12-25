// The executor roster lives in one place so the monolith and the judging tier certify the same
// capabilities. Two rosters is how a split deployment starts silently dropping one problem type.
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';
import type { Store } from '../../platform/store.ts';
import { CodeNaviService } from '../../application/codenavi-service.ts';
import { registerAlgorithmExecutors, type AlgorithmPluginConfig } from '../../executors/algorithm-executor.ts';
import { registerPatternExecutors, type PatternPluginConfig } from '../../executors/pattern-executor.ts';
import { registerSqlExecutors, type SqlConfig } from '../../executors/sql-executor.ts';
import { registerSysDesignExecutor } from '../../executors/sysdesign-executor.ts';

export interface JudgeRosterConfig {
    devLocal?: boolean;
    goJudge?: AlgorithmPluginConfig;
    patternJudge?: PatternPluginConfig;
    sql?: SqlConfig;
}

export async function registerJudgeRoster(registry: ExecutorRegistryPort, config: JudgeRosterConfig = {}) {
    const cleanups: Array<() => Promise<void> | void> = [];
    cleanups.push(await registerSysDesignExecutor(registry));
    cleanups.push(
        await registerAlgorithmExecutors(registry, {
            ...(config.goJudge || {}),
            devLocal: config.devLocal,
        }),
    );
    cleanups.push(
        await registerPatternExecutors(registry, {
            ...(config.patternJudge || {}),
            devLocal: config.devLocal,
        }),
    );
    if (config.sql?.certificateFile) {
        cleanups.push(await registerSqlExecutors(registry, config.sql));
    }
    return cleanups;
}

export interface JudgeRuntimeOptions {
    service?: ConstructorParameters<typeof CodeNaviService>[1];
    roster?: JudgeRosterConfig;
    log?: (line: string) => void;
}

/**
 * The judging tier's whole lifecycle in one object, so the shipped entrypoint, a test and a
 * container signal handler all drain the same way: stop advertising, release leases, then close.
 * Keeping it here instead of inline in worker.ts is what makes the drain observable on Windows,
 * where a signal cannot be delivered to a child process at all.
 */
export async function createJudgeRuntime(store: Store, options: JudgeRuntimeOptions = {}) {
    const service = new CodeNaviService(store, options.service ?? { worker: true });
    await service.initialize();
    const cleanups = await registerJudgeRoster(service, options.roster ?? {});
    let drained = false;
    return {
        service,
        store,
        advertise() {
            const local = service.listCapabilities();
            return {
                store: store.kind,
                pid: process.pid,
                capabilities: local.length,
                keys: local.map((entry) => `${entry.mode}:${entry.runtimeId}`).sort(),
            };
        },
        async drain(signal: string) {
            if (drained) return { signal, released: 0, alreadyDrained: true };
            drained = true;
            const releasing = cleanups.splice(0);
            options.log?.(JSON.stringify({ event: 'codenavi.judge.closing', signal, releasing: releasing.length }));
            for (const cleanup of releasing) await cleanup();
            await service.destroy();
            return { signal, released: releasing.length };
        },
    };
}
