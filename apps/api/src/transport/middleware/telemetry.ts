import type { MetricsRegistry, StructuredLogger } from '../../platform/observability/index.ts';
import { AnalyticsConsent } from '../../platform/analytics/consent.ts';
import type {
    AnalyticsDecision,
    AnalyticsEventPayload,
    AnalyticsRecord,
} from '../../platform/analytics/consent.ts';
import type { HttpMiddleware } from '../types.ts';

/**
 * Product-analytics wiring for the HTTP edge (O5). Collection stays off unless the
 * deployment switch (`enabled`) and the product decision (`approved`) are both true,
 * and an event is still refused while any consent gate is unmet. `app.ts` does not
 * pass this option yet, so the effective default is OFF.
 */
export interface TelemetryAnalyticsOptions {
    enabled?: boolean;
    approved?: boolean;
    purposes?: readonly string[];
    retentionDays?: number;
    userOptOut?: boolean;
    windowDays?: number;
    salt?: string;
    now?: () => number;
}

/** Per-process gate handle; `emit` is the only path into the analytics store. */
export interface TelemetryAnalyticsHandle {
    readonly enabled: boolean;
    readonly consent: AnalyticsConsent;
    emit(payload: AnalyticsEventPayload): AnalyticsDecision;
    snapshot(): AnalyticsRecord[];
}

export function createTelemetryAnalyticsHandle(options: TelemetryAnalyticsOptions = {}): TelemetryAnalyticsHandle {
    const consent = new AnalyticsConsent(
        {
            approved: options.enabled === true && options.approved === true,
            purposes: options.purposes ?? [],
            retentionDays: options.retentionDays ?? 0,
            userOptOut: options.userOptOut === true,
            ...(options.windowDays !== undefined ? { windowDays: options.windowDays } : {}),
        },
        {
            ...(options.salt !== undefined ? { salt: options.salt } : {}),
            ...(options.now !== undefined ? { now: options.now } : {}),
        },
    );
    return {
        enabled: consent.collecting,
        consent,
        emit: (payload) => consent.emit(payload),
        snapshot: () => consent.snapshot(),
    };
}

export interface TelemetryMiddlewareDeps {
    metrics: MetricsRegistry;
    logger: StructuredLogger;
    isDraining: () => boolean;
    onRequestStart: () => number;
    onRequestEnd: () => number;
    onDrainedIdle: () => void;
    /** Absent means OFF: the gate is constructed unapproved and stores nothing. */
    analytics?: TelemetryAnalyticsOptions;
}

/**
 * Tracks inflight requests, records Prometheus HTTP counters/histograms, emits
 * structured NDJSON access logs, and signals graceful shutdown when drained.
 *
 * It also owns the O5 analytics consent gate for this process: the handle is built
 * once here (default OFF) and exposed as `middleware.analytics`, so a future event
 * producer calls one gate that already enforces purpose, retention, opt-out,
 * redaction and dedupe. The middleware itself emits no product event because the
 * per-request state carries no session and no problem id (`transport/types.ts:91`).
 */
export function createTelemetryMiddleware(
    deps: TelemetryMiddlewareDeps,
): HttpMiddleware & { readonly analytics: TelemetryAnalyticsHandle } {
    const analytics = createTelemetryAnalyticsHandle(deps.analytics);
    const middleware: HttpMiddleware = async function telemetryMiddleware(state, next) {
        let finalized = false;
        const inflight = deps.onRequestStart();
        deps.metrics.setGauge('codenavi_http_inflight_requests', inflight);

        const finishTelemetry = () => {
            if (finalized) return;
            finalized = true;
            const remaining = deps.onRequestEnd();
            deps.metrics.setGauge('codenavi_http_inflight_requests', remaining);
            const durationSec = Number(process.hrtime.bigint() - state.startedNs) / 1e9;
            const status = state.res.statusCode || 500;
            deps.metrics.incCounter('codenavi_http_requests_total', {
                method: state.method,
                route: state.routeTemplate,
                status: String(status),
            });
            deps.metrics.observeHistogram('codenavi_http_request_duration_seconds', Math.max(0, durationSec), {
                method: state.method,
                route: state.routeTemplate,
            });
            const isStaticAsset =
                state.routeTemplate === '/codenavi/src/*' || state.routeTemplate === '/codenavi/assets/*';
            if (!isStaticAsset || status >= 400) {
                deps.logger.log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'http.request', {
                    requestId: state.requestId,
                    method: state.method,
                    route: state.routeTemplate,
                    status,
                    durationMs: Math.round(durationSec * 1000 * 100) / 100,
                });
            }
            if (deps.isDraining() && remaining === 0) {
                deps.onDrainedIdle();
            }
        };

        state.res.once('finish', finishTelemetry);
        state.res.once('close', finishTelemetry);
        await next();
    };
    Object.defineProperty(middleware, 'analytics', { value: analytics, enumerable: false });
    return middleware as HttpMiddleware & { readonly analytics: TelemetryAnalyticsHandle };
}
