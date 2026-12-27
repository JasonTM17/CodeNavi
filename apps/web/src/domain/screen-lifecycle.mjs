/**
 * Screen lifecycle controller (Phase 33 design handoff).
 *
 * Pure, DOM-agnostic lifecycle library shared by route screens. Separates the
 * four explicit phases `unmounted -> mounted -> rendered -> disposed` and keeps
 * `mount`, `render`, `attachListeners` and `dispose` strictly separated:
 * - listeners/timers/polling/observers/editors/widgets can only be registered
 *   inside an active phase (`mounted` or `rendered`);
 * - one owner disposes every owned resource: this screen controller, on route
 *   leave (`dispose()`) or on account change (`switchAccount()`, which runs the
 *   same cleanup engine plus `accountSwitched` hooks and epoch bump);
 * - in-flight async work is guarded by epoch + accountId + AbortSignal so a late
 *   account A response can never write into account B DOM/state.
 *
 * Zero imports: safe for `apps/web/src/domain/` boundaries (ADR 0009).
 */

export const LIFECYCLE_PHASES = Object.freeze(['unmounted', 'mounted', 'rendered', 'disposed']);

export const ACTIVE_LIFECYCLE_PHASES = Object.freeze(['mounted', 'rendered']);

export const RESOURCE_KINDS = Object.freeze([
    'route',
    'listener',
    'timer',
    'polling',
    'editor',
    'widget',
    'observer',
]);

export const ACCOUNT_CHANGE_REASON = 'accountSwitched';

export class LifecyclePhaseError extends Error {
    constructor(operation, phase) {
        super(`ScreenLifecycleController.${operation} cannot run in phase "${phase}"`);
        this.name = 'LifecyclePhaseError';
        this.code = 'INVALID_LIFECYCLE_PHASE';
        this.operation = operation;
        this.phase = phase;
    }
}

function defaultEnv() {
    return {
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (handle) => globalThis.clearTimeout(handle),
        setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
        clearInterval: (handle) => globalThis.clearInterval(handle),
        fetch: (input, init) => globalThis.fetch(input, init),
        AbortController: globalThis.AbortController,
        ResizeObserver: globalThis.ResizeObserver,
        MutationObserver: globalThis.MutationObserver,
        PerformanceObserver: globalThis.PerformanceObserver,
    };
}

function clearElementChildren(el) {
    if (!el) return;
    if (typeof el.replaceChildren === 'function') {
        el.replaceChildren();
    } else if ('children' in el && Array.isArray(el.children)) {
        el.children.length = 0;
    }
}

export class ScreenLifecycleController {
    constructor(options = {}) {
        this.screenName = String(options.screenName || 'screen');
        this.accountId = String(options.accountId ?? 'anonymous');
        this.root = options.root ?? null;
        this.env = { ...defaultEnv(), ...(options.env || {}) };
        this.onAccountSwitchedHook = typeof options.onAccountSwitched === 'function' ? options.onAccountSwitched : null;

        this.phase = 'unmounted';
        this.epoch = 0;
        this.disposeReason = null;
        this.abortController = null;
        this.renderCleanup = null;

        this._nextResourceId = 1;
        this._resources = new Map();
        this._accountHooks = new Set();
        this.metrics = {
            staleResultsIgnored: 0,
            committedAsyncResults: 0,
            pollErrors: 0,
            disposeErrors: 0,
        };
        this._accountCleanupCount = 0;

        const self = this;
        this.api = Object.freeze({
            controller: this,
            get signal() {
                return self.abortController ? self.abortController.signal : null;
            },
            get accountId() {
                return self.accountId;
            },
            get screenName() {
                return self.screenName;
            },
            on: (target, type, handler, listenerOptions) => this.on(target, type, handler, listenerOptions),
            timer: (callback, delayMs) => this.setTimer(callback, delayMs),
            polling: (config) => this.startPolling(config),
            observer: (kindName, callback) => this.createObserver(kindName, callback),
            editor: (instance) => this.registerEditor(instance),
            widget: (instance) => this.registerWidget(instance),
            route: (disposeFn) => this.trackResource('route', disposeFn),
            track: (kind, disposeFn) => this.trackResource(kind, disposeFn),
            runAsync: (task, onCommit, onError) => this.runAsync(task, onCommit, onError),
        });
    }

    _assertActive(operation) {
        if (!ACTIVE_LIFECYCLE_PHASES.includes(this.phase)) {
            throw new LifecyclePhaseError(operation, this.phase);
        }
    }

    _clearMountRoot() {
        clearElementChildren(this.root);
    }

    /** unmounted -> mounted: binds mount root, fresh AbortController and route-scope cleanup. */
    mount(rootElement) {
        if (this.phase !== 'unmounted') {
            throw new LifecyclePhaseError('mount', this.phase);
        }
        if (rootElement !== undefined) this.root = rootElement;
        this.epoch += 1;
        this.abortController = new this.env.AbortController();
        this.disposeReason = null;
        this.phase = 'mounted';
        // Route-scoped owner entry: leaving the route always clears mount DOM via this controller.
        this.trackResource('route', () => this._clearMountRoot());
        return this;
    }

    /** mounted/rendered -> rendered: builds DOM/view and registers optional render cleanup. */
    render(viewBuilder) {
        if (!ACTIVE_LIFECYCLE_PHASES.includes(this.phase)) {
            throw new LifecyclePhaseError('render', this.phase);
        }
        if (this.renderCleanup) {
            const previous = this.renderCleanup;
            this.renderCleanup = null;
            previous();
        }
        if (typeof viewBuilder === 'function') {
            const cleanup = viewBuilder(this.root, this.api);
            if (typeof cleanup === 'function') this.renderCleanup = cleanup;
        }
        this.phase = 'rendered';
        return this;
    }

    /**
     * Attaches listeners and other lifecycle resources ONLY inside the active
     * lifecycle boundary. Calling in `unmounted` or `disposed` throws.
     */
    attachListeners(setupFn) {
        this._assertActive('attachListeners');
        if (typeof setupFn !== 'function') {
            throw new TypeError('attachListeners requires a setup function');
        }
        const extraCleanup = setupFn(this.api);
        if (typeof extraCleanup === 'function') {
            this.trackResource('listener', extraCleanup);
        }
        return this;
    }

    /** Registers a DOM/EventTarget listener owned by this controller. */
    on(target, type, handler, options) {
        this._assertActive('on');
        target.addEventListener(type, handler, options);
        this.trackResource('listener', () => target.removeEventListener(type, handler, options));
        return handler;
    }

    /** Registers a one-shot setTimeout tracked as a `timer` resource until cleared or fired. */
    setTimer(callback, delayMs = 0) {
        this._assertActive('setTimer');
        const epoch = this.epoch;
        let record = null;
        const handle = this.env.setTimeout(() => {
            if (record) this._unregisterFired(record);
            if (this.phase !== 'disposed' && epoch === this.epoch) callback();
        }, delayMs);
        record = this._insertResource('timer', () => this.env.clearTimeout(handle));
        return handle;
    }

    /**
     * Polling loop = setInterval + AbortController. Registered as ONE `polling`
     * resource whose disposer clears the interval and aborts the in-flight fetch.
     */
    startPolling(config = {}) {
        this._assertActive('startPolling');
        const { intervalMs = 1000, task, immediate = false } = config;
        if (typeof task !== 'function') throw new TypeError('startPolling requires a task function');
        const epoch = this.epoch;
        const pollAbort = new this.env.AbortController();
        let stopped = false;

        const tick = () => {
            if (stopped || this.phase === 'disposed' || epoch !== this.epoch || pollAbort.signal.aborted) {
                return Promise.resolve({ skipped: true });
            }
            return Promise.resolve()
                .then(() => task(pollAbort.signal))
                .catch((error) => {
                    if (!pollAbort.signal.aborted) this.metrics.pollErrors += 1;
                    return { skipped: true, error };
                });
        };

        const handle = this.env.setInterval(tick, intervalMs);
        const record = this._insertResource('polling', () => {
            stopped = true;
            this.env.clearInterval(handle);
            pollAbort.abort();
        });
        if (immediate) tick();

        return {
            signal: pollAbort.signal,
            stop: () => this._disposeRecord(record),
        };
    }

    /** Creates a ResizeObserver / MutationObserver / PerformanceObserver disconnected on dispose. */
    createObserver(kindName, callback) {
        this._assertActive('createObserver');
        const ObserverCtor = this.env[kindName];
        if (typeof ObserverCtor !== 'function') {
            throw new Error(`Observer constructor unavailable: ${kindName}`);
        }
        const observer = new ObserverCtor(callback);
        this.trackResource('observer', () => observer.disconnect());
        return observer;
    }

    /** Editor handle ({ dispose() } or { destroy() }) cleaned as an `editor` resource. */
    registerEditor(instance) {
        this._assertActive('registerEditor');
        if (!instance || (typeof instance.dispose !== 'function' && typeof instance.destroy !== 'function')) {
            throw new TypeError('registerEditor requires an editor handle with dispose() or destroy()');
        }
        this.trackResource('editor', () => {
            if (typeof instance.dispose === 'function') instance.dispose();
            else instance.destroy();
        });
        return instance;
    }

    /** Widget handle ({ dispose() }) cleaned as a `widget` resource. */
    registerWidget(instance) {
        this._assertActive('registerWidget');
        if (!instance || typeof instance.dispose !== 'function') {
            throw new TypeError('registerWidget requires a widget handle with dispose()');
        }
        this.trackResource('widget', () => instance.dispose());
        return instance;
    }

    /** Explicit registry entry with { kind, disposeFn }. */
    trackResource(kind, disposeFn) {
        this._assertActive('trackResource');
        return this._insertResource(kind, disposeFn).id;
    }

    _insertResource(kind, disposeFn) {
        if (!RESOURCE_KINDS.includes(kind)) throw new TypeError(`Unknown resource kind: ${kind}`);
        if (typeof disposeFn !== 'function') throw new TypeError('disposeFn must be a function');
        const record = {
            id: this._nextResourceId,
            kind,
            ownerScreen: this.screenName,
            ownerAccountId: this.accountId,
            disposeFn,
            disposed: false,
        };
        this._nextResourceId += 1;
        this._resources.set(record.id, record);
        return record;
    }

    _unregisterFired(record) {
        if (this._resources.get(record.id) === record) {
            record.disposed = true;
            this._resources.delete(record.id);
        }
    }

    _disposeRecord(record) {
        if (record.disposed) return false;
        record.disposed = true;
        this._resources.delete(record.id);
        record.disposeFn();
        return true;
    }

    onAccountSwitched(hookFn) {
        if (typeof hookFn !== 'function') throw new TypeError('hookFn must be a function');
        this._accountHooks.add(hookFn);
        return () => this._accountHooks.delete(hookFn);
    }

    _runAccountHooks(context, errors) {
        this._accountCleanupCount += 1;
        const hooks = [...this._accountHooks];
        if (this.onAccountSwitchedHook) hooks.push(this.onAccountSwitchedHook);
        for (const hook of hooks) {
            try {
                hook(context);
            } catch (error) {
                errors.push(`accountSwitched hook: ${String(error?.message || error)}`);
            }
        }
    }

    _cleanupResources(reason, errors) {
        if (this.abortController) this.abortController.abort();
        if (this.renderCleanup) {
            const cleanup = this.renderCleanup;
            this.renderCleanup = null;
            try {
                cleanup();
            } catch (error) {
                errors.push(`renderCleanup: ${String(error?.message || error)}`);
            }
        }
        const records = [...this._resources.values()].reverse();
        let disposedCount = 0;
        for (const record of records) {
            try {
                if (this._disposeRecord(record)) disposedCount += 1;
            } catch (error) {
                errors.push(`${record.kind}: ${String(error?.message || error)}`);
            }
        }
        this.metrics.disposeErrors += errors.length;
        return { disposedCount, remainingResources: this._resources.size, reason };
    }

    /**
     * Terminal screen leave: mounted/rendered -> disposed. Idempotent: repeated
     * calls after the first are safe no-ops with `alreadyDisposed: true`.
     */
    dispose(reason = 'route-leave') {
        if (this.phase === 'disposed') {
            return {
                disposed: true,
                alreadyDisposed: true,
                reason: this.disposeReason || reason,
                disposedCount: 0,
                resourceCounts: this.resourceCounts(),
                errors: [],
            };
        }
        const errors = [];
        this.phase = 'disposed';
        this.disposeReason = reason;
        this.epoch += 1;
        const summary = this._cleanupResources(reason, errors);
        if (reason === ACCOUNT_CHANGE_REASON || reason === 'account-change') {
            this._runAccountHooks(
                {
                    ownerScreen: this.screenName,
                    previousAccountId: this.accountId,
                    nextAccountId: null,
                    reason: ACCOUNT_CHANGE_REASON,
                },
                errors,
            );
        }
        return {
            disposed: true,
            alreadyDisposed: false,
            ...summary,
            epoch: this.epoch,
            resourceCounts: this.resourceCounts(),
            errors,
        };
    }

    /**
     * Account switch cleanup owner path: runs the exact same resource cleanup
     * engine as dispose(), aborts old in-flight work, fires `accountSwitched`
     * hooks, bumps epoch and prepares the controller in `mounted` phase for the
     * new account's render + attachListeners.
     */
    switchAccount(nextAccountId) {
        this._assertActive('switchAccount');
        if (nextAccountId === undefined || nextAccountId === null || nextAccountId === '') {
            throw new TypeError('switchAccount requires a non-empty nextAccountId');
        }
        const previousAccountId = this.accountId;
        const nextId = String(nextAccountId);
        const errors = [];
        const summary = this._cleanupResources(ACCOUNT_CHANGE_REASON, errors);
        this.epoch += 1;
        this.abortController = new this.env.AbortController();
        this.accountId = nextId;
        this.phase = 'mounted';
        this.disposeReason = null;
        this._runAccountHooks(
            {
                ownerScreen: this.screenName,
                previousAccountId,
                nextAccountId: nextId,
                reason: ACCOUNT_CHANGE_REASON,
                resourceCounts: this.resourceCounts(),
            },
            errors,
        );
        return {
            previousAccountId,
            nextAccountId: nextId,
            epoch: this.epoch,
            disposedCount: summary.disposedCount,
            remainingResources: summary.remainingResources,
            resourceCounts: this.resourceCounts(),
            errors,
        };
    }

    /**
     * Epoch + accountId + AbortSignal guarded async work. Late results from an
     * older account/epoch/disposed controller never call `onCommit`.
     */
    runAsync(task, onCommit, onError) {
        this._assertActive('runAsync');
        const epoch = this.epoch;
        const accountId = this.accountId;
        const signal = this.abortController.signal;
        let started;
        try {
            started = typeof task === 'function' ? task(signal) : task;
        } catch (error) {
            started = Promise.reject(error);
        }
        return Promise.resolve(started).then(
            (value) => {
                const staleReason = this._staleReason(epoch, accountId, signal);
                if (staleReason) {
                    this.metrics.staleResultsIgnored += 1;
                    return { committed: false, reason: staleReason };
                }
                this.metrics.committedAsyncResults += 1;
                if (typeof onCommit === 'function') onCommit(value);
                return { committed: true, value };
            },
            (error) => {
                const staleReason = this._staleReason(epoch, accountId, signal);
                if (staleReason) {
                    this.metrics.staleResultsIgnored += 1;
                    return { committed: false, reason: staleReason };
                }
                if (typeof onError === 'function') onError(error);
                return { committed: false, reason: 'error', error: String(error?.message || error) };
            },
        );
    }

    _staleReason(epoch, accountId, signal) {
        if (epoch !== this.epoch) return 'stale-epoch';
        if (accountId !== this.accountId) return 'account-mismatch';
        if (this.phase === 'disposed') return 'disposed';
        if (signal.aborted) return 'aborted';
        return null;
    }

    /** Live resource registry snapshot grouped by kind (no disposeFn leaks out). */
    resourceCounts() {
        const byKind = {};
        for (const kind of RESOURCE_KINDS) byKind[kind] = 0;
        for (const record of this._resources.values()) byKind[record.kind] += 1;
        return { total: this._resources.size, byKind };
    }

    /** Public registry records without function references. */
    resourceRecords() {
        return [...this._resources.values()].map((record) => ({
            kind: record.kind,
            ownerScreen: record.ownerScreen,
            ownerAccountId: record.ownerAccountId,
        }));
    }
}

/** Functional facade mirroring the four lifecycle boundaries. */
export function mount(controller, rootElement) {
    return controller.mount(rootElement);
}

export function render(controller, viewBuilder) {
    return controller.render(viewBuilder);
}

export function attachListeners(controller, setupFn) {
    return controller.attachListeners(setupFn);
}

export function dispose(controller, reason) {
    return controller.dispose(reason);
}
