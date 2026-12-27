/**
 * Execution-spec builder: the pure translation from a published problem
 * manifest to the job payload a judge receives. It is shared kernel because
 * both the submission context (when it records what will run) and the judging
 * context (when it actually runs it) must derive byte-identical specs - the
 * custom-input digest check in `executeTask` depends on that equality.
 */

import type { DomainRules } from '../../domain/bridge.ts';

export function buildExecutionSpec(domain: DomainRules, manifest: any, purpose: string, input?: any) {
    if (input !== undefined) {
        if (purpose !== 'run') domain.fail('INPUT_ONLY_FOR_RUN', 400);
        if (manifest.mode === 'sql_query') domain.fail('SQL_CUSTOM_INPUT_UNSUPPORTED', 400);
        if (!domain.ALGORITHM_MODES.includes(manifest.mode)) domain.fail('CUSTOM_INPUT_UNSUPPORTED', 400);
        return {
            algorithm: manifest.algorithm,
            limits: manifest.limits,
            runKind: 'custom',
            customInput: domain.normalizeCustomInput(manifest.algorithm, input),
        };
    }
    const testcases =
        purpose === 'run'
            ? manifest.samples.map((s: any, i: number) => ({ id: `sample-${i + 1}`, ...s, hidden: false }))
            : manifest.testcases;
    return {
        algorithm: manifest.algorithm,
        sql: manifest.sql,
        ...(manifest.mode === 'system_design'
            ? {
                  systemDesign:
                      purpose === 'run'
                          ? domain.publicSystemDesignSpec(manifest.systemDesign)
                          : manifest.systemDesign,
              }
            : {}),
        ...(manifest.mode === 'design_pattern'
            ? {
                  designPattern:
                      purpose === 'run'
                          ? domain.publicDesignPatternSpec(manifest.designPattern)
                          : manifest.designPattern,
              }
            : {}),
        limits: manifest.limits,
        testcases,
    };
}
