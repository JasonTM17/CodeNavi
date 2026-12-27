/**
 * Static contract for the domain facade (`validation.cjs`).
 *
 * The implementation stays plain CommonJS so it runs under a bare node loader and
 * can be required from `.cjs` modules and tests; this declaration is only what the
 * TypeScript side sees. The load-bearing property is `fail(...): never`: the guard
 * style used across services is
 *
 *     const capability = this.judge.localCapability(mode, runtimeId);
 *     if (!capability?.verified) domain.fail('CAPABILITY_UNAVAILABLE', 503);
 *     capability.execute(...)              // valid only because fail never returns
 *
 * Without a declared contract the facade is `any`, so every guard leaks an
 * `undefined` into the code that follows and the checker cannot protect it.
 *
 * Keep the member list identical to `validation.cjs`;
 * `tests/api/domain-contract.test.ts` fails when the two drift apart.
 */

declare class CodeNaviError extends Error {
    constructor(code: string, status?: number);
    readonly code: string;
    readonly status: number;
}

declare const domainFacade: {
    CodeNaviError: typeof CodeNaviError;

    /** Throws a `CodeNaviError`; declared `never` so guards narrow the value they rejected. */
    fail(code: string, status?: number): never;

    plain(value: unknown): boolean;
    string(value: unknown, name: string, max?: number): string;
    boundedJson(value: unknown, max?: number): string;
    digest(value: unknown): string;
    isCustomRun(context: unknown): boolean;
    normalizeCustomInput(spec: unknown, input: unknown): any;
    tokenHash(token: unknown): string;
    newLease(): string;
    literalSearchPattern(value: string): string;
    revisionPageCursor(domainId: string, problemId: number, revision: any): string;
    parseRevisionPage(domainId: string, problemId: number, options?: any): { pageSize: number; before: any };
    /** The one canonical revision-id shape; callers must not re-declare the regex. */
    REVISION_ID_PATTERN: RegExp;
    apiJson(value: unknown): Buffer;
    assertSameOrigin(request: unknown, sessionToken: unknown, suppliedToken: unknown): void;
    validateLimits(limits: unknown): any;
    validateManifest(manifest: unknown): any;

    publicProblem(revision: unknown, nativeProblem: unknown, state?: unknown): any;
    publicRecord(record: unknown, includeSource?: boolean): any;
    publicSqlRunPreview(feedback: unknown, manifest: unknown, runtimeId: string, purpose: string): any;
    sanitizeResult(result: unknown): any;
    publicSystemDesignSpec(raw: unknown): any;
    publicDesignPatternSpec(raw: unknown): any;
    sanitizeSystemDesignPreview(value: unknown): any;
    sanitizeDesignPatternPreview(value: unknown): any;
    sanitizeCustomRunResult(result: unknown, context: unknown): any;

    claimFilter(recordId: unknown, domainId: string, generation: number, now: unknown): any;
    fenceFilter(identity: any, now: unknown, sequence: number): any;
    mayFinalize(state: unknown, identity: any, now: unknown, sequence: number): boolean;
    certificateValid(revision: unknown, capabilities: unknown): boolean;
    certificateValidForRuntime(revision: unknown, runtimeId: string, capabilities: unknown): boolean;
    assertImportPath(name: unknown): string;

    MODES: readonly string[];
    ALGORITHM_MODES: readonly string[];
    ACTIVE: readonly string[];
    TERMINAL: readonly string[];
    MAX_MANIFEST_BYTES: number;
    MAX_SOURCE_BYTES: number;
};

export = domainFacade;
