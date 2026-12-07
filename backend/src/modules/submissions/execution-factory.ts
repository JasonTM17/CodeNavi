import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Builds the execution payload sent across the judge boundary.
 *
 * This pure factory is shared by submission admission, rejudge, draft
 * validation, and the judge orchestrator. It is the contract seam where a
 * future microservice must produce byte-for-byte equivalent payloads.
 */
export function buildExecutionPayload(manifest: any, purpose: string, input?: any) {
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
