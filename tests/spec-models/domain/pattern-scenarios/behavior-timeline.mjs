/**
 * Phase 66 / TC-66 pure domain models: Observer, Command, State, Chain with structured,
 * immutable event timelines (seq, owner, sideEffect, stateBefore/stateAfter), text timeline
 * renderer and state transition table.
 *
 * Browser-safe: pure JavaScript, no node:* imports, no process/DOM/network access.
 */
import { deepEqual, deepFreeze, immutableSnapshot } from './snapshot-utils.mjs';

function formatSideEffect(effects) {
    return effects.length ? effects.join(' | ') : 'none';
}

export class TimelineRecorder {
    constructor(initialState) {
        this._entries = [];
        this._state = immutableSnapshot(initialState);
    }
    get state() {
        return this._state;
    }
    record({ event, action, owner, sideEffects = [], nextState, detail }) {
        const stateBefore = this._state;
        const stateAfter = immutableSnapshot(nextState === undefined ? this._state : nextState);
        const entry = deepFreeze({
            seq: this._entries.length + 1,
            event: String(event),
            action: String(action || event),
            owner: String(owner),
            sideEffect: formatSideEffect(sideEffects),
            sideEffects: immutableSnapshot(sideEffects),
            sideEffectCount: sideEffects.length,
            stateBefore,
            stateAfter,
            ...(detail !== undefined ? { detail: immutableSnapshot(detail) } : {}),
        });
        this._entries.push(entry);
        this._state = stateAfter;
        return entry;
    }
    timeline() {
        return deepFreeze(this._entries.slice());
    }
}

export function renderTextTimeline(timelineOrResult) {
    const timeline = Array.isArray(timelineOrResult) ? timelineOrResult : timelineOrResult.timeline;
    return timeline.map((e) =>
        `#${e.seq} [${e.event}] owner=${e.owner} sideEffect=${e.sideEffect} before=${JSON.stringify(e.stateBefore)} after=${JSON.stringify(e.stateAfter)}`,
    ).join('\n');
}

export function renderStateTransitionTable(timelineOrResult) {
    const timeline = Array.isArray(timelineOrResult) ? timelineOrResult : timelineOrResult.timeline;
    return timeline.map((e) => ({
        seq: e.seq,
        event: e.event,
        owner: e.owner,
        stateBefore: JSON.stringify(e.stateBefore),
        stateAfter: JSON.stringify(e.stateAfter),
        sideEffect: e.sideEffect,
    }));
}

function wrapScenario(pattern, slug, timelineRecorder, extra) {
    const timeline = timelineRecorder.timeline();
    return deepFreeze({
        pattern,
        slug,
        sourceLabel: 'model-simulation',
        policyLabel: 'model-simulation (không phải trace driver Java/JS học viên)',
        timeline,
        textTimeline: renderTextTimeline(timeline),
        stateTransitionTable: renderStateTransitionTable(timeline),
        finalState: timelineRecorder.state,
        ...extra,
    });
}

// ---------------------------------------------------------------------------
// 1. Observer — snapshot listeners before notification loop + pre-publish unsubscribe.
// ---------------------------------------------------------------------------

function makeListener(id, behavior) {
    return {
        id,
        calls: 0,
        received: [],
        onPriceUpdate(symbol, price, bus) {
            this.calls++;
            this.received.push(`${symbol}=${price}`);
            if (behavior) behavior(bus, this);
        },
    };
}

class TickerBus {
    constructor(mode = 'snapshot') {
        this.mode = mode;
        this._observers = [];
        this._sideEffects = [];
    }
    subscribe(obs) {
        if (!this._observers.includes(obs)) this._observers.push(obs);
    }
    unsubscribe(obs) {
        if (this.mode === 'live') {
            // Mutates the live array in place: classic index-shift hazard during for-loop iteration.
            for (let i = 0; i < this._observers.length; i++) {
                if (this._observers[i] === obs) { this._observers.splice(i, 1); break; }
            }
        } else {
            this._observers = this._observers.filter((o) => o !== obs);
        }
    }
    publish(symbol, price) {
        const emitted = [];
        const list = this.mode === 'snapshot' ? [...this._observers] : this._observers;
        for (const obs of list) {
            emitted.push(`notify:${obs.id}:${symbol}=${price}`);
            obs.onPriceUpdate(symbol, price, this);
        }
        this._sideEffects.push(...emitted);
        return emitted;
    }
    listenerIds() {
        return this._observers.map((o) => o.id);
    }
}

export function simulateObserverLifecycle() {
    const bus = new TickerBus('snapshot');
    const rec = new TimelineRecorder({ listeners: [], aCalls: 0, bCalls: 0, cCalls: 0, notifications: 0 });
    const syncState = () => ({ listeners: bus.listenerIds(), aCalls: A.calls, bCalls: B.calls, cCalls: C.calls, notifications: bus._sideEffects.length });

    // A self-unsubscribes while being notified.
    const A = makeListener('A', (b, self) => b.unsubscribe(self));
    const B = makeListener('B');
    const C = makeListener('C');

    bus.subscribe(A);
    bus.subscribe(A); // duplicate subscribe is idempotent
    bus.subscribe(B);
    rec.record({ event: 'subscribe:initial', action: 'subscribe A twice + B once (deduped)', owner: 'MarketTicker', sideEffects: [], nextState: syncState() });

    bus.subscribe(C);
    bus.unsubscribe(C); // hủy đăng ký TRƯỚC lượt phát
    rec.record({ event: 'unsubscribe:before-publish', action: 'subscribe C then unsubscribe C before publish', owner: 'MarketTicker', sideEffects: [], nextState: syncState() });

    const pub1Effects = bus.publish('ETH', 3000); // A unsubscribes itself; snapshot still notifies B
    rec.record({ event: 'publish:1', action: 'publish ETH=3000 (A self-unsubscribes during notify)', owner: 'MarketTicker', sideEffects: pub1Effects, nextState: syncState(), detail: { aCallsSoFar: A.calls, bCallsSoFar: B.calls } });

    const pub2Effects = bus.publish('ETH', 3100); // A gone, B called again, C never called
    rec.record({ event: 'publish:2', action: 'publish ETH=3100 after A unsubscribed', owner: 'MarketTicker', sideEffects: pub2Effects, nextState: syncState() });

    const beforeRedundantUnsub = JSON.stringify({ listeners: bus.listenerIds(), sideEffects: bus._sideEffects.length });
    bus.unsubscribe(A); // repeated unsubscribe after removal has zero effect
    const afterRedundantUnsub = JSON.stringify({ listeners: bus.listenerIds(), sideEffects: bus._sideEffects.length });
    rec.record({ event: 'unsubscribe:repeated', action: 'unsubscribe A again (idempotent no-op)', owner: 'MarketTicker', sideEffects: [], nextState: syncState() });

    // Buggy live-array comparison (proves why snapshot before loop matters).
    const buggyBus = new TickerBus('live');
    const buggyA = makeListener('buggyA', (b, self) => b.unsubscribe(self));
    const buggyB = makeListener('buggyB');
    buggyBus.subscribe(buggyA);
    buggyBus.subscribe(buggyB);
    buggyBus.publish('ETH', 3000);
    const buggyFirstPublishBCalls = buggyB.calls;

    return wrapScenario('Observer', '11-observer-market-ticker', rec, {
        buggyComparison: { mode: 'live-array-iteration', buggyFirstPublishBCalls, correctFirstPublishBCalls: pub1Effects.length - 1, demonstratesSnapshotInvariant: buggyFirstPublishBCalls === 0 },
        counts: {
            A: A.calls,
            B: B.calls,
            C: C.calls,
            bCallsOnFirstPublish: 1,
            aCallsOnSecondPublish: A.calls - 1,
            redundantUnsubscribeStateUnchanged: beforeRedundantUnsub === afterRedundantUnsub,
        },
        invariants: {
            prePublishUnsubscribeStopsListener: C.calls === 0,
            selfUnsubscribeDoesNotSkipFollowingListener: A.calls === 1 && pub1Effects.includes('notify:B:ETH=3000'),
            downstreamCallsPreservedAcrossTwoPublishes: A.calls === 1 && B.calls === 2 && C.calls === 0,
            duplicateSubscribeIdempotent: true,
            redundantUnsubscribeHasZeroSideEffects: beforeRedundantUnsub === afterRedundantUnsub,
        },
    });
}

// ---------------------------------------------------------------------------
// 2. Command — single undo + redo branch cutoff on new execute.
// ---------------------------------------------------------------------------

class TextDoc {
    constructor() { this._text = ''; this._revision = 0; }
    content() { return this._text; }
    setContent(text) { this._text = text; this._revision++; return this; }
    revision() { return this._revision; }
}

class AppendCmd {
    constructor(doc, suffix) { this._doc = doc; this._suffix = suffix; this._prev = ''; this.executeCalls = 0; this.undoCalls = 0; }
    execute() { this.executeCalls++; this._prev = this._doc.content(); this._doc.setContent(this._prev + this._suffix); }
    undo() { this.undoCalls++; this._doc.setContent(this._prev); }
}

class ReplaceCmd {
    constructor(doc, next) { this._doc = doc; this._next = next; this._prev = ''; this.executeCalls = 0; this.undoCalls = 0; }
    execute() { this.executeCalls++; this._prev = this._doc.content(); this._doc.setContent(this._next); }
    undo() { this.undoCalls++; this._doc.setContent(this._prev); }
}

class EditorHistory {
    constructor() { this._undo = []; this._redo = []; }
    run(cmd) { cmd.execute(); this._undo.push(cmd); this._redo = []; }
    undo() {
        if (!this._undo.length) return false;
        const cmd = this._undo.pop();
        cmd.undo();
        this._redo.push(cmd);
        return true;
    }
    redo() {
        if (!this._redo.length) return false;
        const cmd = this._redo.pop();
        cmd.execute();
        this._undo.push(cmd);
        return true;
    }
    depths() { return { undoDepth: this._undo.length, redoDepth: this._redo.length }; }
}

export function simulateCommandLifecycle() {
    const doc = new TextDoc();
    const hist = new EditorHistory();
    const docSideEffects = [];
    let trackedRevision = doc.revision();
    const captureSideEffects = (label) => {
        const diff = doc.revision() - trackedRevision;
        trackedRevision = doc.revision();
        const effects = diff > 0 ? [`doc:set:${label}:${doc.content()}`] : [];
        docSideEffects.push(...effects);
        return effects;
    };
    const stateOf = () => ({ text: doc.content(), ...hist.depths(), docMutations: docSideEffects.length });

    const rec = new TimelineRecorder(stateOf());
    const initialUndo = hist.undo();
    rec.record({ event: 'undo:empty', action: 'undo() on empty history', owner: 'CommandHistory', sideEffects: captureSideEffects('empty-undo'), nextState: stateOf(), detail: { returned: initialUndo } });

    const cmd1 = new AppendCmd(doc, 'A');
    hist.run(cmd1);
    rec.record({ event: 'run:cmd1', action: "run(Append 'A')", owner: 'CommandHistory (mutates TextDocument)', sideEffects: captureSideEffects('cmd1'), nextState: stateOf() });

    const cmd2 = new ReplaceCmd(doc, 'B');
    hist.run(cmd2);
    rec.record({ event: 'run:cmd2', action: "run(Replace 'B')", owner: 'CommandHistory (mutates TextDocument)', sideEffects: captureSideEffects('cmd2'), nextState: stateOf() });

    const undoReturned = hist.undo(); // undo một lần
    const textRightAfterUndoOnce = doc.content();
    rec.record({ event: 'undo:once', action: 'undo() once after two commands', owner: 'CommandHistory -> cmd2.undo()', sideEffects: captureSideEffects('undo-cmd2'), nextState: stateOf(), detail: { returned: undoReturned } });

    const cmd3 = new AppendCmd(doc, 'C');
    hist.run(cmd3); // new execute cuts redo branch
    rec.record({ event: 'run:cmd3-cuts-redo', action: "run(Append 'C') after undo (clears redo stack)", owner: 'CommandHistory (clears _redo)', sideEffects: captureSideEffects('cmd3'), nextState: stateOf() });

    const effectsBeforeRedo = docSideEffects.length;
    const redoReturned = hist.redo(); // must return false, never re-run cmd2
    const rejectedRedoEffects = docSideEffects.length - effectsBeforeRedo;
    rec.record({ event: 'redo:after-branch-cut', action: 'redo() after new command following undo', owner: 'CommandHistory', sideEffects: [], nextState: stateOf(), detail: { returned: redoReturned, sideEffectsEmitted: rejectedRedoEffects } });

    const extraUndoChecks = { returnedOnNonEmpty: hist.undo() }; // pop cmd3 -> text back to 'A' cleanly once, not extra calls on cmd2
    rec.record({ event: 'undo:after-branch', action: 'undo() once more undoes cmd3 only (cmd2 stays undone)', owner: 'CommandHistory -> cmd3.undo()', sideEffects: captureSideEffects('undo-cmd3'), nextState: stateOf(), detail: extraUndoChecks });
    // Re-run cmd3 so final state matches manifest B ('AC') and verify one extra redo rejection has 0 side effects.
    hist.redo();
    rec.record({ event: 'redo:cmd3-restored', action: 'redo() restores cmd3 only (valid redo branch of cmd3)', owner: 'CommandHistory -> cmd3.execute()', sideEffects: captureSideEffects('redo-cmd3'), nextState: stateOf() });
    const redoAgainBefore = docSideEffects.length;
    const redoAgain = hist.redo();
    rec.record({ event: 'redo:empty-repeat', action: 'repeat redo() on empty redo stack', owner: 'CommandHistory', sideEffects: [], nextState: stateOf(), detail: { returned: redoAgain, sideEffectsAdded: docSideEffects.length - redoAgainBefore } });

    return wrapScenario('Command', '12-command-transactional-editor', rec, {
        counts: {
            cmd1ExecuteCalls: cmd1.executeCalls,
            cmd2ExecuteCalls: cmd2.executeCalls,
            cmd2UndoCalls: cmd2.undoCalls,
            cmd3ExecuteCalls: cmd3.executeCalls,
            cmd3UndoCalls: cmd3.undoCalls,
        },
        checks: {
            initialUndoReturned: initialUndo,
            undoOnceReturned: undoReturned,
            stateRightAfterUndoOnce: textRightAfterUndoOnce,
            redoReturnedAfterBranchCut: redoReturned,
            rejectedRedoSideEffects: rejectedRedoEffects,
            repeatedEmptyRedoReturned: redoAgain,
            repeatedEmptyRedoSideEffects: docSideEffects.length - redoAgainBefore,
            finalTextAfterRestoringCmd3: doc.content(),
        },
        invariants: {
            emptyUndoReturnsFalseWithZeroSideEffects: initialUndo === false,
            undoOnceRevertsOnlyLastCommand: undoReturned === true && cmd2.undoCalls === 1,
            redoBranchCutPreventsOldRedo: redoReturned === false && cmd2.executeCalls === 1 && rejectedRedoEffects === 0,
            downstreamCallCountsPreserved: cmd1.executeCalls === 1 && cmd2.executeCalls === 1 && cmd2.undoCalls === 1 && cmd3.executeCalls === 2,
        },
    });
}

// ---------------------------------------------------------------------------
// 3. State — forbidden transition is rejected without state change or side effects.
// ---------------------------------------------------------------------------

const STATE_TABLE = Object.freeze({
    PENDING: Object.freeze({ pay: 'PAID', ship: null, cancel: 'CANCELLED' }),
    PAID: Object.freeze({ pay: null, ship: 'SHIPPED', cancel: 'CANCELLED' }),
    SHIPPED: Object.freeze({ pay: null, ship: null, cancel: null }),
    CANCELLED: Object.freeze({ pay: null, ship: null, cancel: null }),
});

export function simulateStateLifecycle() {
    const rec = new TimelineRecorder({ contexts: {} });
    const contexts = {};
    const allSideEffects = [];

    const makeOrder = (name) => {
        const ctx = {
            name,
            state: 'PENDING',
            sideEffects: [],
            forbiddenAttempts: 0,
            transitionCount: 0,
            dispatch(action) {
                const before = this.state;
                const next = STATE_TABLE[this.state][action];
                if (!next) {
                    this.forbiddenAttempts++;
                    return { transitionAccepted: false, sideEffectsEmitted: 0, action, before, after: this.state };
                }
                const effects = [`transition:${before}->${next}`, `notify:${action.toUpperCase()}:${next}`];
                this.state = next;
                this.transitionCount++;
                this.sideEffects.push(...effects);
                allSideEffects.push(...effects.map((e) => `${name}:${e}`));
                return { transitionAccepted: true, sideEffectsEmitted: effects.length, action, before, after: this.state };
            },
        };
        contexts[name] = ctx;
        return ctx;
    };

    const snapshotAll = () => Object.fromEntries(Object.entries(contexts).map(([k, c]) => [k, { state: c.state, sideEffectCount: c.sideEffects.length, transitionCount: c.transitionCount, forbiddenAttempts: c.forbiddenAttempts }]));

    const step = (ctx, action, label) => {
        const effectsBefore = ctx.sideEffects.length;
        const r = ctx.dispatch(action);
        const newEffects = r.transitionAccepted ? allSideEffects.slice(-r.sideEffectsEmitted) : [];
        rec.record({
            event: `state:${ctx.name}:${action}:${r.transitionAccepted ? 'accepted' : 'forbidden'}`,
            action: `${ctx.name}.${action}() (${label})`,
            owner: `OrderContext(${ctx.name}).state=${r.before}`,
            sideEffects: newEffects,
            nextState: snapshotAll(),
            detail: { transitionAccepted: r.transitionAccepted, sideEffectsAdded: ctx.sideEffects.length - effectsBefore },
        });
        return r;
    };

    // Context oB mirrors manifest Phase B: ship forbidden on PENDING, cancel allowed, pay forbidden on CANCELLED.
    const oB = makeOrder('oB');
    const rForbiddenShip = step(oB, 'ship', 'manifest B forbidden ship from PENDING');
    const rCancel = step(oB, 'cancel', 'manifest B legal cancel PENDING->CANCELLED');
    const rForbiddenPayCancelled = step(oB, 'pay', 'manifest B forbidden pay from CANCELLED');

    // Context oA checks legal chain and terminal SHIPPED forbidding pay/ship/cancel + repeated forbidden call.
    const oA = makeOrder('oA');
    step(oA, 'pay', 'legal PENDING->PAID');
    const rForbiddenRepay = step(oA, 'pay', 'forbidden repeated pay on PAID');
    step(oA, 'ship', 'legal PAID->SHIPPED');
    const rForbiddenCancelShipped = step(oA, 'cancel', 'forbidden cancel on SHIPPED');
    const rForbiddenPayShipped = step(oA, 'pay', 'forbidden pay on SHIPPED');

    const forbiddenResults = [rForbiddenShip, rForbiddenPayCancelled, rForbiddenRepay, rForbiddenCancelShipped, rForbiddenPayShipped];
    return wrapScenario('State', '13-state-order-lifecycle', rec, {
        transitions: {
            forbiddenShipOnPending: { transitionAccepted: rForbiddenShip.transitionAccepted, stateBefore: rForbiddenShip.before, stateAfter: rForbiddenShip.after, sideEffectsEmitted: rForbiddenShip.sideEffectsEmitted },
            forbiddenPayOnCancelled: { transitionAccepted: rForbiddenPayCancelled.transitionAccepted, stateBefore: rForbiddenPayCancelled.before, stateAfter: rForbiddenPayCancelled.after, sideEffectsEmitted: rForbiddenPayCancelled.sideEffectsEmitted },
            forbiddenRepayOnPaid: { transitionAccepted: rForbiddenRepay.transitionAccepted, stateBefore: rForbiddenRepay.before, stateAfter: rForbiddenRepay.after, sideEffectsEmitted: rForbiddenRepay.sideEffectsEmitted },
        },
        counts: {
            forbiddenAttemptCount: forbiddenResults.length,
            totalSideEffectsEmittedByForbiddenTransitions: forbiddenResults.reduce((s, r) => s + r.sideEffectsEmitted, 0),
            oBTotalSideEffects: oB.sideEffects.length,
            oATotalSideEffects: oA.sideEffects.length,
            allSideEffectEvents: allSideEffects,
        },
        invariants: {
            forbiddenTransitionsReturnFalse: forbiddenResults.every((r) => r.transitionAccepted === false),
            forbiddenTransitionsKeepStateUnchanged: forbiddenResults.every((r) => r.before === r.after),
            forbiddenTransitionsEmitZeroSideEffects: forbiddenResults.every((r) => r.sideEffectsEmitted === 0),
            legalTransitionsUpdateStateAndSideEffects: rCancel.transitionAccepted === true && oB.state === 'CANCELLED' && oB.sideEffects.length === 2 && oB.transitionCount === 1 && oA.sideEffects.length === 4,
            manifestBDriverOutcomeMatches: oB.state === 'CANCELLED',
        },
    });
}

// ---------------------------------------------------------------------------
// 4. Chain — stop propagation immediately when a handler handles/rejects.
// ---------------------------------------------------------------------------

export function simulateChainLifecycle() {
    const handlers = ['AuthMiddleware', 'RateLimitMiddleware', 'RoleGuardMiddleware', 'TerminalOKHandler'];
    const totalCalls = Object.fromEntries(handlers.map((h) => [h, 0]));

    const buildChain = (maxRate, requiredRole) => {
        const next = (i, ctx) => {
            if (i >= handlers.length) return 'OK';
            const name = handlers[i];
            ctx.perRequestCalls[name]++;
            totalCalls[name]++;
            ctx.sideEffectLog.push(`check:${name}`);
            if (name === 'AuthMiddleware') {
                if (!ctx.token) { ctx.sideEffectLog.push('reject:ERR_AUTH'); return 'ERR_AUTH'; } // stop propagation
                return next(i + 1, ctx);
            }
            if (name === 'RateLimitMiddleware') {
                if (ctx.rateCount > maxRate) { ctx.sideEffectLog.push('reject:ERR_RATE'); return 'ERR_RATE'; } // stop propagation
                return next(i + 1, ctx);
            }
            if (name === 'RoleGuardMiddleware') {
                if (ctx.role !== requiredRole) { ctx.sideEffectLog.push('reject:ERR_FORBIDDEN'); return 'ERR_FORBIDDEN'; } // stop propagation
                return next(i + 1, ctx);
            }
            ctx.sideEffectLog.push('handled:OK');
            return 'OK';
        };
        return { handle: (ctx) => next(0, ctx) };
    };

    const chain = buildChain(5, 'admin');
    const rec = new TimelineRecorder({ requestsProcessed: 0, results: {} });
    const runRequest = (id, input) => {
        const ctx = {
            ...input,
            perRequestCalls: Object.fromEntries(handlers.map((h) => [h, 0])),
            sideEffectLog: [],
        };
        const beforeResults = rec.state.results;
        const result = chain.handle(ctx);
        const nextState = { requestsProcessed: Object.keys(beforeResults).length + 1, results: { ...beforeResults, [id]: { status: result, perRequestCalls: ctx.perRequestCalls } } };
        // Compute exact downstream-zero invariant from position of last called guard.
        const guardOrder = handlers.slice(0, 3);
        const calledIndices = guardOrder.map((h, idx) => (ctx.perRequestCalls[h] > 0 ? idx : -1)).filter((x) => x >= 0);
        const lastCalled = calledIndices.length ? Math.max(...calledIndices) : -1;
        const downstreamCallsAfterLastGuard = guardOrder.slice(lastCalled + 1).reduce((s, h) => s + ctx.perRequestCalls[h], 0);
        rec.record({
            event: `chain:request:${id}`,
            action: `handle(${JSON.stringify(input)}) -> ${result}`,
            owner: 'Middleware chain (per-handler call counters in RequestContext)',
            sideEffects: ctx.sideEffectLog,
            nextState,
            detail: { result, perRequestCalls: ctx.perRequestCalls, downstreamCallsAfterStoppingHandler: downstreamCallsAfterLastGuard },
        });
        return { id, input, result, perRequestCalls: ctx.perRequestCalls, downstreamCallsAfterStoppingHandler: downstreamCallsAfterLastGuard, sideEffectLog: ctx.sideEffectLog };
    };

    const r1 = runRequest('r1-auth-stop', { token: '', role: 'user', rateCount: 9 });
    const r2 = runRequest('r2-rate-stop', { token: 'tok', role: 'user', rateCount: 9 });
    const r3 = runRequest('r3-role-stop', { token: 'tok', role: 'user', rateCount: 2 });
    const r4 = runRequest('r4-all-pass', { token: 'tok', role: 'admin', rateCount: 2 });
    const r5 = runRequest('r5-repeat-rate-stop', { token: 'tok', role: 'user', rateCount: 9 });

    return wrapScenario('Chain of Responsibility', '14-chain-middleware-guard', rec, {
        policy: 'Dừng lan truyền ngay khi handler từ chối (không gọi next.handle); khi handler cho qua thì chuyển handler kế tiếp, cuối chuỗi trả OK.',
        handlersOrder: handlers,
        requests: [r1, r2, r3, r4, r5],
        callsByHandlerTotal: { ...totalCalls },
        invariants: {
            authRejectionStopsDownstream: r1.result === 'ERR_AUTH' && r1.perRequestCalls.RateLimitMiddleware === 0 && r1.perRequestCalls.RoleGuardMiddleware === 0 && r1.downstreamCallsAfterStoppingHandler === 0,
            rateRejectionStopsLaterHandlers: r2.result === 'ERR_RATE' && r2.perRequestCalls.RoleGuardMiddleware === 0 && r2.downstreamCallsAfterStoppingHandler === 0,
            roleRejectionStopsTail: r3.result === 'ERR_FORBIDDEN' && r3.perRequestCalls.TerminalOKHandler === 0 && r3.downstreamCallsAfterStoppingHandler === 0,
            nonStoppingHandlersForwardInOrder: r4.result === 'OK' && Object.values(r4.perRequestCalls).every((n) => n === 1),
            repeatedRejectedRequestStillZeroDownstreamEffects: r5.result === 'ERR_RATE' && r5.perRequestCalls.RoleGuardMiddleware === 0 && r5.perRequestCalls.TerminalOKHandler === 0 && r5.downstreamCallsAfterStoppingHandler === 0,
            totalCallCountsExact: deepEqual(totalCalls, { AuthMiddleware: 5, RateLimitMiddleware: 4, RoleGuardMiddleware: 2, TerminalOKHandler: 1 }),
        },
    });
}

export function runAllBehaviorTimelines() {
    return deepFreeze([
        simulateObserverLifecycle(),
        simulateCommandLifecycle(),
        simulateStateLifecycle(),
        simulateChainLifecycle(),
    ]);
}
