import type { Store } from '../../platform/store.ts';
import type { CodeNaviService } from '../../application/codenavi-service.ts';
import { sendJson } from '../../platform/http/response.ts';
import {
    sanitizeMetricCode,
    verifyMetricsAuth,
    type MetricsRegistry,
} from '../../platform/observability/index.ts';
import type { HttpEdgeController } from '../types.ts';

export interface SystemControllerDeps {
    store: Pick<Store, 'kind' | 'ping'>;
    service: Pick<CodeNaviService, 'listSharedCapabilities'>;
    metrics: MetricsRegistry;
    devLocal: boolean;
    metricsToken?: string;
    startedAtMs: number;
    isDraining: () => boolean;
}

/**
 * Edge system controller owning root redirect (`/`), liveness (`/healthz`, process only —
 * never a datastore or registry read), readiness (`/readyz`, the dependency probe, including
 * draining & `?strict=1`), and Prometheus metrics (`/metrics`, fail-closed auth).
 */
export function createSystemController(deps: SystemControllerDeps): HttpEdgeController {
    return async function handleSystemRoutes(state) {
        const { req, res, url, pathname, requestId } = state;
        if (!url || !pathname) return false;

        if (pathname === '/') {
            res.writeHead(302, { Location: '/codenavi', 'Cache-Control': 'no-store' });
            res.end();
            return true;
        }

        if (pathname === '/healthz' || pathname === '/system/health') {
            // Liveness is the process, not its dependencies: a supervisor that restarts on
            // this probe must never see a datastore outage here. Dependency health is
            // /readyz; keeping that split avoids a Mongo blip turning into a restart loop.
            sendJson(res, 200, {
                ok: true,
                store: deps.store.kind,
                devLocal: deps.devLocal,
            });
            return true;
        }

        if (pathname === '/readyz' || pathname === '/system/ready') {
            const uptimeSec = Math.floor((Date.now() - deps.startedAtMs) / 1000);
            if (deps.isDraining()) {
                deps.metrics.setGauge('codenavi_ready_state', 0);
                sendJson(res, 503, {
                    ok: false,
                    store: deps.store.kind,
                    draining: true,
                    uptimeSec,
                    error: { code: 'SHUTTING_DOWN', requestId },
                });
                return true;
            }
            try {
                await deps.store.ping();
                const capabilities = (await deps.service.listSharedCapabilities()).length;
                deps.metrics.setGauge('codenavi_capabilities_live', capabilities);
                if (url.searchParams.get('strict') === '1' && capabilities === 0) {
                    deps.metrics.setGauge('codenavi_ready_state', 0);
                    sendJson(res, 503, {
                        ok: false,
                        store: deps.store.kind,
                        draining: false,
                        uptimeSec,
                        capabilities,
                        error: { code: 'CAPABILITIES_EMPTY', requestId },
                    });
                    return true;
                }
                deps.metrics.setGauge('codenavi_ready_state', 1);
                sendJson(res, 200, {
                    ok: true,
                    store: deps.store.kind,
                    draining: false,
                    uptimeSec,
                    capabilities,
                });
                return true;
            } catch {
                deps.metrics.setGauge('codenavi_ready_state', 0);
                sendJson(res, 503, {
                    ok: false,
                    store: deps.store.kind,
                    draining: false,
                    uptimeSec,
                    error: { code: 'STORE_NOT_READY', requestId },
                });
                return true;
            }
        }

        if (pathname === '/metrics' || pathname === '/system/metrics') {
            const authResult = verifyMetricsAuth(req, {
                devLocal: deps.devLocal,
                metricsToken: deps.metricsToken,
            });
            if (!authResult.allowed) {
                deps.metrics.incCounter('codenavi_http_errors_total', {
                    route: '/metrics',
                    status: String(authResult.status),
                    code: sanitizeMetricCode(authResult.code),
                });
                sendJson(res, authResult.status, {
                    error: { code: authResult.code, requestId },
                });
                return true;
            }
            const capabilities = (await deps.service.listSharedCapabilities()).length;
            deps.metrics.setGauge('codenavi_capabilities_live', capabilities);
            deps.metrics.setGauge('codenavi_ready_state', deps.isDraining() ? 0 : 1);
            const payload = deps.metrics.renderPrometheus();
            res.writeHead(200, {
                'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
                'Cache-Control': 'no-store',
            });
            res.end(payload);
            return true;
        }

        return false;
    };
}
