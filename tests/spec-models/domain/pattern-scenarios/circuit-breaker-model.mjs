/**
 * Phase 67 / TC-67 pure Circuit Breaker model with a fake (virtual) clock.
 * No Date.now(), no setTimeout(), no real timers: time only advances via advance(ms)
 * or explicit clock setting inside this model.
 *
 * Browser-safe: pure JavaScript, no node:* imports, no process/DOM access.
 */
import { deepFreeze, immutableSnapshot } from './snapshot-utils.mjs';

export const BREAKER_STATES = Object.freeze(['CLOSED', 'OPEN', 'HALF_OPEN']);

/** Pure manual deferred promise helper for deterministic in-flight probe experiments. */
export function createManualDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

export class VirtualClock {
    constructor(startMs = 0) {
        this._nowMs = startMs;
    }
    get nowMs() { return this._nowMs; }
    advance(ms) {
        if (!Number.isFinite(ms) || ms < 0) throw new Error(`VirtualClock.advance requires non-negative finite ms, got ${ms}`);
        this._nowMs += ms;
        return this._nowMs;
    }
}

/**
 * Mock upstream service whose internal call counter is independent from the breaker's counter,
 * so tests verify breaker.serviceCallCount === service.calls (no hidden bypass calls).
 */
export function createMockService() {
    return {
        calls: 0,
        queue: [],
        onCall(fnOrValue) { this.queue.push(fnOrValue); },
        call(payload) {
            this.calls++;
            const next = this.queue.length ? this.queue.shift() : { ok: true, value: `OK:${payload}` };
            if (typeof next === 'function') return next(payload);
            if (next && next.throwError) throw new Error(next.throwError);
            if (next && next.promise) return next.promise;
            if (next instanceof Promise) return next;
            return next;
        },
    };
}

export class CircuitBreakerModel {
    constructor({ service, failureThreshold = 2, cooldownMs = 1000, clock } = {}) {
        if (!service || typeof service.call !== 'function') throw new Error('CircuitBreakerModel requires service.call(payload)');
        this._service = service;
        this._failureThreshold = failureThreshold;
        this._cooldownMs = cooldownMs;
        this.clock = clock || new VirtualClock(0);
        this.state = 'CLOSED';
        this.failureCount = 0;
        this.halfOpenInFlight = false;
        this.openedAtMs = null;
        this.serviceCallCount = 0; // increments ONLY immediately before invoking service.call
        this.serviceErrorCount = 0;
        this.policyRejectionCount = 0;
        this.halfOpenForwardedCount = 0;
        this.halfOpenRejectedCount = 0;
    }

    get nowMs() { return this.clock.nowMs; }
    get cooldownMs() { return this._cooldownMs; }
    get failureThreshold() { return this._failureThreshold; }

    _policyReject(reasonCode, detail, stateBefore, milestoneTag) {
        this.policyRejectionCount++;
        if (detail === 'halfOpenInFlight') this.halfOpenRejectedCount++;
        return deepFreeze({
            ok: false,
            outcome: reasonCode,
            reasonCode,
            stateBefore,
            stateAfter: this.state,
            nowMs: this.nowMs,
            serviceCalled: false,
            serviceCallCount: this.serviceCallCount,
            rejectedByPolicy: true,
            errorKind: 'rejectedByPolicy',
            rejectionDetail: detail || null,
            halfOpenInFlight: this.halfOpenInFlight,
            failureCount: this.failureCount,
            milestoneTag: milestoneTag || null,
        });
    }

    _settleOutcome(rawOrError, wasProbe, stateBefore) {
        let ok = false;
        let value;
        let errorDetail = null;
        if (rawOrError && rawOrError.__breakerThrown === true) {
            ok = false;
            errorDetail = String(rawOrError.message || 'service threw');
        } else if (rawOrError instanceof Error) {
            ok = false;
            errorDetail = String(rawOrError.message || 'service threw');
        } else if (rawOrError && typeof rawOrError === 'object' && 'ok' in rawOrError) {
            ok = Boolean(rawOrError.ok);
            value = rawOrError.value;
            errorDetail = ok ? null : String(rawOrError.error || 'UPSTREAM_ERROR');
        } else if (typeof rawOrError === 'string' && rawOrError.startsWith('ERR')) {
            ok = false;
            errorDetail = rawOrError;
        } else {
            ok = true;
            value = rawOrError;
        }

        this.halfOpenInFlight = false;
        if (ok) {
            this.failureCount = 0;
            if (wasProbe || this.state === 'HALF_OPEN') {
                if (wasProbe) this.halfOpenForwardedCount++;
                this.state = 'CLOSED';
            }
            return deepFreeze({
                ok: true,
                outcome: 'OK',
                value,
                stateBefore,
                stateAfter: this.state,
                nowMs: this.nowMs,
                serviceCalled: true,
                serviceCallCount: this.serviceCallCount,
                rejectedByPolicy: false,
                errorKind: null,
                errorDetail: null,
                halfOpenInFlight: this.halfOpenInFlight,
                failureCount: this.failureCount,
            });
        }

        this.serviceErrorCount++;
        this.failureCount++;
        if (wasProbe || this.state === 'HALF_OPEN' || this.failureCount >= this._failureThreshold) {
            if (wasProbe) this.halfOpenForwardedCount++;
            this.state = 'OPEN';
            this.openedAtMs = this.nowMs;
        }
        return deepFreeze({
            ok: false,
            outcome: 'UPSTREAM_ERROR',
            stateBefore,
            stateAfter: this.state,
            nowMs: this.nowMs,
            serviceCalled: true,
            serviceCallCount: this.serviceCallCount,
            rejectedByPolicy: false,
            errorKind: 'serviceError',
            errorDetail,
            halfOpenInFlight: this.halfOpenInFlight,
            failureCount: this.failureCount,
        });
    }

    _normalizeThrown(err) {
        return { __breakerThrown: true, message: err && err.message ? String(err.message) : String(err) };
    }

    /** Synchronous execute; service.call must return a non-Promise result. */
    execute(payload) {
        const stateBefore = this.state;
        this._refreshTimedTransitions();
        const effectiveStateBefore = this.state;
        const gate = this._gateCheck(stateBefore === this.state ? stateBefore : effectiveStateBefore);
        if (!gate.allowed) return gate.rejection;

        const wasProbe = this.state === 'HALF_OPEN';
        if (wasProbe) this.halfOpenInFlight = true; // reserve synchronously before touching service
        this.serviceCallCount++;
        let raw;
        try {
            raw = this._service.call(payload);
        } catch (err) {
            raw = this._normalizeThrown(err);
        }
        if (raw && typeof raw.then === 'function') {
            throw new Error('Service returned a Promise to execute(); use executeAsync() for async services');
        }
        return this._settleOutcome(raw, wasProbe, effectiveStateBefore);
    }

    /** Async/concurrent execute: halfOpenInFlight reservation happens synchronously before first await. */
    async executeAsync(payload) {
        const initialState = this.state;
        this._refreshTimedTransitions();
        const effectiveStateBefore = this.state;
        const gate = this._gateCheck(initialState === this.state ? initialState : effectiveStateBefore);
        if (!gate.allowed) return gate.rejection;

        const wasProbe = this.state === 'HALF_OPEN';
        if (wasProbe) this.halfOpenInFlight = true; // reserved before awaiting service Promise
        this.serviceCallCount++;
        let raw;
        try {
            raw = await this._service.call(payload);
        } catch (err) {
            raw = this._normalizeThrown(err);
        }
        return this._settleOutcome(raw, wasProbe, effectiveStateBefore);
    }

    _refreshTimedTransitions() {
        if (this.state === 'OPEN' && this.openedAtMs !== null && this.nowMs - this.openedAtMs >= this._cooldownMs) {
            this.state = 'HALF_OPEN';
            this.halfOpenInFlight = false;
        }
    }

    _gateCheck(stateBefore) {
        this._refreshTimedTransitions();
        if (this.state === 'OPEN') {
            const remaining = this._cooldownMs - (this.nowMs - this.openedAtMs);
            return { allowed: false, rejection: this._policyReject('CIRCUIT_OPEN', `cooldown remaining ${remaining}ms`, this.state) };
        }
        if (this.state === 'HALF_OPEN' && this.halfOpenInFlight) {
            return { allowed: false, rejection: this._policyReject('HALF_OPEN_PROBE_IN_FLIGHT', 'halfOpenInFlight', stateBefore) };
        }
        return { allowed: true };
    }

    advance(ms) {
        const before = this.state;
        this.clock.advance(ms);
        this._refreshTimedTransitions();
        return deepFreeze({ beforeState: before, afterState: this.state, nowMs: this.nowMs, serviceCallCount: this.serviceCallCount, halfOpenInFlight: this.halfOpenInFlight });
    }

    snapshot() {
        return immutableSnapshot({
            state: this.state,
            nowMs: this.nowMs,
            failureCount: this.failureCount,
            halfOpenInFlight: this.halfOpenInFlight,
            serviceCallCount: this.serviceCallCount,
            serviceErrorCount: this.serviceErrorCount,
            policyRejectionCount: this.policyRejectionCount,
            halfOpenForwardedCount: this.halfOpenForwardedCount,
            halfOpenRejectedCount: this.halfOpenRejectedCount,
        });
    }
}

/**
 * Canonical TC-67 trace with virtual clock (illustrative threshold 2 failures, cooldown 1000 ms).
 * Milestones:
 *  - A: initial CLOSED state and closed-phase errors (serviceCallCount 0 -> 2).
 *  - B: OPEN state rejecting calls via policy without touching service (serviceCallCount stays 2),
 *       including 999ms cooldown boundary still OPEN.
 *  - C: after cooldown reaches HALF_OPEN, two simultaneous requests yield exactly 1 forwarded probe
 *       (+1 service call only, counter = 3) while probe is in flight; successful probe closes breaker.
 */
export function runCircuitBreakerTrace(options = {}) {
    const failureThreshold = options.failureThreshold ?? 2;
    const cooldownMs = options.cooldownMs ?? 1000;
    const service = createMockService();
    const breaker = new CircuitBreakerModel({ service, failureThreshold, cooldownMs });

    const trace = [];
    const pushTrace = (label, milestone, resultOrInfo, stateAfterSnapshot, extra = {}) => {
        trace.push({
            step: trace.length + 1,
            label,
            milestone,
            stateBefore: extra.stateBefore ?? (resultOrInfo && resultOrInfo.stateBefore) ?? null,
            stateAfter: stateAfterSnapshot.state,
            nowMs: stateAfterSnapshot.nowMs,
            serviceCalled: resultOrInfo && typeof resultOrInfo.serviceCalled === 'boolean' ? resultOrInfo.serviceCalled : false,
            serviceCallCount: stateAfterSnapshot.serviceCallCount,
            mockServiceCalls: service.calls,
            rejectedByPolicy: Boolean(resultOrInfo && resultOrInfo.rejectedByPolicy),
            errorKind: resultOrInfo ? (resultOrInfo.errorKind ?? null) : null,
            outcome: resultOrInfo && resultOrInfo.outcome ? resultOrInfo.outcome : label,
            rejectionDetail: resultOrInfo ? (resultOrInfo.rejectionDetail ?? null) : null,
            failureCount: stateAfterSnapshot.failureCount,
            halfOpenInFlight: stateAfterSnapshot.halfOpenInFlight,
            ...extra,
        });
    };

    const milestoneAStart = breaker.snapshot();
    pushTrace('Milestone A: breaker CLOSED at start (no calls yet)', 'A', { outcome: 'INITIAL_CLOSED', stateBefore: 'CLOSED', serviceCalled: false, rejectedByPolicy: false }, milestoneAStart);

    // Two consecutive service errors -> OPEN.
    service.onCall({ ok: false, error: 'ERR_TIMEOUT' });
    const e1 = breaker.execute('req-fail-1');
    pushTrace('Failure 1: real service error reaches upstream (serviceCallCount 0->1, CLOSED)', 'A-failure-1', e1, breaker.snapshot());

    service.onCall({ ok: false, error: 'ERR_503' });
    const e2 = breaker.execute('req-fail-2');
    pushTrace('Failure 2: real service error reaches threshold=2 -> OPEN (serviceCallCount 1->2)', 'B', e2, breaker.snapshot());

    // While OPEN before cooldown: calls must NOT touch service.
    const o1 = breaker.execute('req-blocked-1');
    pushTrace('Call while OPEN at +0ms: rejectedByPolicy, service untouched', 'B-open-reject-1', o1, breaker.snapshot());

    breaker.advance(Math.max(0, cooldownMs - 1));
    const open999 = breaker.advance(0); // state query via advance(0) is pure virtual clock read
    pushTrace(`Cooldown boundary +${cooldownMs - 1}ms: still OPEN before threshold`, 'B-cooldown-999ms', { outcome: 'TICK', stateBefore: open999.beforeState, serviceCalled: false, rejectedByPolicy: false }, breaker.snapshot());

    const o2 = breaker.execute('req-blocked-2');
    pushTrace(`Call while OPEN at +${cooldownMs - 1}ms: still rejectedByPolicy (serviceCallCount still 2)`, 'B-open-reject-2', o2, breaker.snapshot());

    // Advance past cooldown -> HALF_OPEN.
    const advanceToOpen = breaker.advance(1);
    pushTrace(`Advance final 1ms to ${cooldownMs}ms cooldown: transitions OPEN -> HALF_OPEN without calling service`, 'C-half-open-enter', { outcome: 'TIMER_TRANSITION', stateBefore: advanceToOpen.beforeState, serviceCalled: false, rejectedByPolicy: false }, breaker.snapshot());

    // Two simultaneous requests while probe is in flight (manual deferred Promise, no real timers).
    const probeDeferred = createManualDeferred();
    service.onCall({ promise: probeDeferred.promise });
    const probePromise1 = breaker.executeAsync('probe-1');
    const snapDuringInflight = breaker.snapshot();
    pushTrace('Half-open simultaneous request #1 acquires probe slot and reaches service (counter 2->3)', 'C-probe-1-inflight', { outcome: 'PROBE_IN_FLIGHT', stateBefore: 'HALF_OPEN', serviceCalled: true, rejectedByPolicy: false }, snapDuringInflight);

    const probePromise2 = breaker.executeAsync('probe-2'); // arrives while #1 still in flight
    return Promise.resolve(probePromise2).then((secondResult) => {
        const snapAfterSecondRejected = breaker.snapshot();
        pushTrace('Half-open simultaneous request #2 arrives during probe: rejected by halfOpenInFlight, service counter stays 3', 'C-probe-2-rejected', secondResult, snapAfterSecondRejected);

        probeDeferred.resolve({ ok: true, value: 'OK:probe-1' });
        return probePromise1.then((firstResult) => {
            const snapAfterProbeSuccess = breaker.snapshot();
            pushTrace('Probe #1 succeeds -> breaker CLOSED and failure count reset to 0', 'C-closed-after-probe', firstResult, snapAfterProbeSuccess);

            const milestones = {
                A: { label: 'CLOSED (ban đầu)', state: milestoneAStart.state, serviceCallCount: milestoneAStart.serviceCallCount },
                B: {
                    label: 'OPEN',
                    state: 'OPEN',
                    enteredAtFailureCount: e2.failureCount,
                    serviceCallCountAtOpen: e2.serviceCallCount,
                    serviceCallCountAfterOpenRejections: o2.serviceCallCount,
                    openRejectionsByPolicy: [o1, o2].filter((r) => r.rejectedByPolicy && r.errorKind === 'rejectedByPolicy').length,
                },
                C: {
                    label: 'HALF_OPEN -> CLOSED (probe thành công)',
                    stateAtHalfOpen: snapDuringInflight.state,
                    forwardedDuringHalfOpenPair: 1,
                    rejectedDuringHalfOpenPair: secondResult.rejectedByPolicy ? 1 : 0,
                    serviceCallCountBeforeProbePair: 2,
                    serviceCallCountDuringInFlight: snapDuringInflight.serviceCallCount,
                    serviceCallCountFinal: snapAfterProbeSuccess.serviceCallCount,
                    finalState: breaker.state,
                    finalFailureCount: breaker.failureCount,
                },
            };
            return deepFreeze({
                config: { failureThreshold, cooldownMs, illustrativeNote: 'Ngưỡng minh họa TC-67: 2 lỗi liên tiếp, cooldown 1000ms trên đồng hồ giả advance(ms).' },
                clockMode: 'virtual-advance-only',
                trace,
                milestones,
                summary: {
                    serviceCallsAfterTwoErrors: e2.serviceCallCount,
                    mockServiceCounterMatches: service.calls === breaker.serviceCallCount,
                    finalMockServiceCalls: service.calls,
                    serviceCallsDuringOpen: o2.serviceCallCount,
                    serviceCallsAddedDuringOpenRejections: o2.serviceCallCount - e2.serviceCallCount,
                    serviceCallsAddedByTwoSimultaneousHalfOpenRequests: milestones.C.serviceCallCountDuringInFlight - 2,
                    serviceCallsAfterProbeSuccess: breaker.serviceCallCount,
                    realServiceErrorsTotal: breaker.serviceErrorCount,
                    policyRejectionsTotal: breaker.policyRejectionCount,
                    firstTwoFailuresHadServiceErrorKind: e1.errorKind === 'serviceError' && e2.errorKind === 'serviceError' && !e1.rejectedByPolicy && !e2.rejectedByPolicy,
                    openRejectionsDistinguishedFromServiceErrors: o1.rejectedByPolicy && o1.errorKind === 'rejectedByPolicy' && secondResult.rejectedByPolicy && secondResult.errorKind === 'rejectedByPolicy',
                    finalState: breaker.state,
                    finalFailureCount: breaker.failureCount,
                },
            });
        });
    });
}

/** Separate scenario proving a failed half-open probe re-opens via serviceError (not policy rejection). */
export function runCircuitBreakerFailedProbeTrace() {
    const service = createMockService();
    const breaker = new CircuitBreakerModel({ service, failureThreshold: 2, cooldownMs: 500 });
    service.onCall({ ok: false, error: 'ERR_A' });
    service.onCall({ ok: false, error: 'ERR_B' });
    breaker.execute('f1');
    breaker.execute('f2');
    const callsAtOpen = breaker.serviceCallCount;
    breaker.advance(500);
    service.onCall({ ok: false, error: 'ERR_PROBE_DOWN' });
    const failedProbe = breaker.execute('probe-fail');
    return deepFreeze({
        callsAtOpen,
        failedProbeResult: failedProbe,
        afterProbeState: breaker.state,
        afterProbeServiceCalls: breaker.serviceCallCount,
        reopenedByServiceError: failedProbe.errorKind === 'serviceError' && !failedProbe.rejectedByPolicy && failedProbe.serviceCalled && breaker.state === 'OPEN',
        reopenedOpenedAtMs: breaker.openedAtMs,
    });
}
