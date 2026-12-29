import { getTierSpec } from './catalog.ts';
import { convexQueueLatencyMs } from './simulation-primitives.ts';
import { azFactorFor as computeAzFactorFor, disruptionFactorFor as computeDisruptionFactorFor } from './simulation-hazards.ts';
import type { HazardTickContext } from './simulation-hazards.ts';
import type { NodeRuntime } from './simulation-graph.ts';
import { addCrash as recordCrash, recordNodeMetric as recordMetric } from './simulation-state.ts';
import type { TickContext } from './simulation-state.ts';
import type { ComponentType, CrashDiagnostic } from './types.ts';

/**
 * Stages 1-5 of a simulation tick: static offload, WAF/bot defense, gateway rate
 * limiting, load balancing and app-server compute with retry amplification.
 */
export function runTrafficStages(tick: TickContext): void {
    const {
        graph,
        run,
        waveId,
        globalTick,
        botRatio,
        staticRatio,
        incomingRps,
        staticRps,
        dynamicTotalRps,
        botRps,
        legitDynamicRps,
    } = tick;
    const { nodesOfType, isReachableFromType } = graph;
    const retryCarryFactor = tick.waveState.retryCarryFactor;

    let tickLatencySum = tick.latencySum;
    let tickDropped = tick.dropped;
    let tickMaxUtil = tick.maxUtil;

    const addCrash = (crash: CrashDiagnostic) => recordCrash(run.crashes, crash);
    const recordNodeMetric = (
        r: NodeRuntime,
        rps: number,
        util: number,
        dropped: number,
        latencyMs: number,
    ) => recordMetric(run, r, rps, util, dropped, latencyMs);

    const hazardCtx: HazardTickContext = {
        tick: globalTick,
        waveId,
        crashes: run.crashes,
        fallbackTargetIds: run.fallbackTargetIds,
        azFaultActive: tick.azFaultActive,
        disruptionActive: tick.disruptionActive,
        disruptionFaults: tick.disruptionFaults,
    };
    const azFactorFor = (nodes: NodeRuntime[], isPrimaryDb = false): number =>
        computeAzFactorFor(hazardCtx, nodes, isPrimaryDb);
    const disruptionFactorFor = (nodes: NodeRuntime[], type: ComponentType): number =>
        computeDisruptionFactorFor(hazardCtx, nodes, type);

    // 1. DNS / CDN & Object Storage static offload
    const cdns = nodesOfType('dns_cdn');
    const objectStores = nodesOfType('object_storage');
    let originStaticLeak = staticRps;
    let cdnDeliveredStatic = 0;

    if (cdns.length > 0) {
        const cdnCap = cdns.reduce((acc, r) => acc + getTierSpec('dns_cdn', r.tier).capacityRps * r.replicas, 0);
        const hasObj = objectStores.length > 0 && isReachableFromType('dns_cdn', 'object_storage');
        const offload = cdns[0].node.config?.staticOffloadRatio ?? (hasObj ? 0.93 : 0.75);
        const served = Math.min(staticRps, cdnCap);
        const droppedCdn = Math.max(0, staticRps - cdnCap);
        tickDropped += droppedCdn;
        const rhoCdn = cdnCap > 0 ? staticRps / cdnCap : 1;
        const latCdn = convexQueueLatencyMs(getTierSpec('dns_cdn', cdns[0].tier).baseLatencyMs, rhoCdn);
        tickMaxUtil = Math.max(tickMaxUtil, rhoCdn);
        for (const r of cdns) {
            recordNodeMetric(r, staticRps / cdns.length, rhoCdn, droppedCdn / cdns.length, latCdn);
        }
        cdnDeliveredStatic = served * offload;
        const originFetch = served - cdnDeliveredStatic;
        if (hasObj) {
            const objCap = objectStores.reduce((acc, r) => acc + getTierSpec('object_storage', r.tier).capacityRps * r.replicas, 0)
                * disruptionFactorFor(objectStores, 'object_storage');
            const objServed = Math.min(originFetch, objCap);
            const objDropped = Math.max(0, originFetch - objCap);
            tickDropped += objDropped;
            cdnDeliveredStatic += objServed;
            originStaticLeak = 0;
            const rhoObj = objCap > 0 ? originFetch / objCap : 1;
            for (const r of objectStores) {
                recordNodeMetric(r, originFetch / objectStores.length, rhoObj, objDropped / objectStores.length, 15);
            }
        } else {
            originStaticLeak = originFetch;
        }
        if (staticRps > 0) tickLatencySum += latCdn * staticRatio;
    } else if (objectStores.length > 0 && isReachableFromType('client_ingress', 'object_storage')) {
        // Static hits object_storage via app_server if no CDN
        originStaticLeak = staticRps;
    }

    // 2. Guardrail WAF bot defense
    const wafs = nodesOfType('guardrail_waf');
    let passingBots = botRps;
    let blockedBots = 0;
    if (wafs.length > 0) {
        const wafCap = wafs.reduce((acc, r) => acc + getTierSpec('guardrail_waf', r.tier).capacityRps * r.replicas, 0)
            * disruptionFactorFor(wafs, 'guardrail_waf');
        const wafDemand = dynamicTotalRps + originStaticLeak;
        const rhoWaf = wafCap > 0 ? wafDemand / wafCap : 1;
        const latWaf = convexQueueLatencyMs(getTierSpec('guardrail_waf', wafs[0].tier).baseLatencyMs, rhoWaf);
        tickLatencySum += latWaf;
        tickMaxUtil = Math.max(tickMaxUtil, rhoWaf);
        const wafDrop = Math.max(0, wafDemand - wafCap);
        tickDropped += wafDrop * (legitDynamicRps / Math.max(1, wafDemand));
        const blockRatio = wafs[0].node.config?.botBlockRatio ?? 0.94;
        blockedBots = botRps * blockRatio;
        passingBots = Math.max(0, botRps - blockedBots);
        for (const r of wafs) {
            recordNodeMetric(r, wafDemand / wafs.length, rhoWaf, wafDrop / wafs.length, latWaf);
        }
    } else if (botRatio >= 0.25 && dynamicTotalRps > 150) {
        addCrash({
            reasonCode: 'BOT_FLOOD_UNMITIGATED',
            severity: 'degraded',
            tick: globalTick,
            waveId,
            nodeId: null,
            message: 'High bot/prompt-flood traffic reaching origin without guardrail_waf',
            metric: botRps,
            threshold: 0,
        });
    }

    // 3. API Gateway + Rate Limiter
    const gateways = nodesOfType('api_gateway');
    let postEdgeDynamicRps = legitDynamicRps + passingBots + originStaticLeak;
    if (gateways.length > 0) {
        const gwCap = gateways.reduce((acc, r) => acc + getTierSpec('api_gateway', r.tier).capacityRps * r.replicas, 0)
            * disruptionFactorFor(gateways, 'api_gateway');
        const configuredLimit = gateways.reduce((acc, r) => acc + (r.node.config?.rateLimitRps ?? 0), 0);
        const effectiveCap = configuredLimit > 0 ? Math.min(gwCap, configuredLimit) : gwCap;
        const gwDemand = postEdgeDynamicRps;
        const rhoGw = gwCap > 0 ? Math.min(gwDemand, effectiveCap) / gwCap : 1;
        const latGw = convexQueueLatencyMs(getTierSpec('api_gateway', gateways[0].tier).baseLatencyMs, rhoGw);
        tickLatencySum += latGw;
        tickMaxUtil = Math.max(tickMaxUtil, rhoGw);
        const shed = Math.max(0, gwDemand - effectiveCap);
        if (shed > 0) {
            // Shed hits bots proportionally first if rate limiter is active, or legit if overloaded
            const legitShare = (legitDynamicRps + originStaticLeak) / Math.max(1, gwDemand);
            tickDropped += shed * legitShare;
            postEdgeDynamicRps = effectiveCap;
        }
        for (const r of gateways) {
            recordNodeMetric(r, gwDemand / gateways.length, rhoGw, shed / gateways.length, latGw);
        }
    }

    // 4. Load Balancer
    const lbs = nodesOfType('load_balancer');
    if (lbs.length > 0) {
        const azFactor = azFactorFor(lbs, false);
        const lbCap = lbs.reduce((acc, r) => acc + getTierSpec('load_balancer', r.tier).capacityRps * r.replicas, 0)
            * azFactor * disruptionFactorFor(lbs, 'load_balancer');
        const rhoLb = lbCap > 0 ? postEdgeDynamicRps / lbCap : 10;
        const latLb = convexQueueLatencyMs(getTierSpec('load_balancer', lbs[0].tier).baseLatencyMs, rhoLb);
        tickLatencySum += latLb;
        tickMaxUtil = Math.max(tickMaxUtil, rhoLb);
        const lbDemand = postEdgeDynamicRps;
        const lbDrop = Math.max(0, lbDemand - lbCap);
        tickDropped += lbDrop;
        postEdgeDynamicRps = Math.max(0, lbDemand - lbDrop);
        for (const r of lbs) {
            recordNodeMetric(r, lbDemand / lbs.length, rhoLb, lbDrop / lbs.length, latLb);
        }
    }

    // 5. App Server + Retry Storm Modeling
    const apps = nodesOfType('app_server');
    let appPassingRps = postEdgeDynamicRps;
    const hasImmediateRetry = apps.some((a) => a.node.config?.retryPolicy === 'immediate');
    const hasCircuitBreaker = apps.some((a) => a.node.config?.circuitBreaker === true);
    const hasBackoff = apps.some((a) => a.node.config?.retryPolicy === 'exponential_backoff');

    if (apps.length > 0) {
        const azFactor = azFactorFor(apps, false);
        const appCap = apps.reduce((acc, r) => acc + getTierSpec('app_server', r.tier).capacityRps * r.replicas, 0)
            * azFactor * disruptionFactorFor(apps, 'app_server');
        const amplifiedDemand = postEdgeDynamicRps * retryCarryFactor;
        const rhoApp = appCap > 0 ? amplifiedDemand / appCap : 10;
        const latApp = convexQueueLatencyMs(getTierSpec('app_server', apps[0].tier).baseLatencyMs, rhoApp);
        tickLatencySum += latApp;
        tickMaxUtil = Math.max(tickMaxUtil, rhoApp);
        const appDrop = Math.max(0, amplifiedDemand - appCap);
        if (appDrop > 0) {
            tickDropped += Math.min(postEdgeDynamicRps, appDrop);
            appPassingRps = Math.max(0, postEdgeDynamicRps - Math.min(postEdgeDynamicRps, appDrop));
        }
        for (const r of apps) {
            recordNodeMetric(r, amplifiedDemand / apps.length, rhoApp, appDrop / apps.length, latApp);
        }
    }

    // If static assets leaked onto app_server without object_storage, penalize bandwidth & primary_db
    const unoffloadedStatic = (cdns.length === 0 && staticRatio >= 0.4 && objectStores.length === 0)
        ? staticRps
        : 0;
    if (unoffloadedStatic > 0 && staticRatio >= 0.4) {
        tickLatencySum += 45 * (unoffloadedStatic / Math.max(1, incomingRps));
        if (cdns.length === 0) {
            addCrash({
                reasonCode: 'ORIGIN_BANDWIDTH_EXHAUSTED',
                severity: 'degraded',
                tick: globalTick,
                waveId,
                nodeId: apps[0]?.node.id ?? null,
                message: 'Heavy static media traffic hitting origin without dns_cdn and object_storage',
                metric: unoffloadedStatic,
                threshold: 0,
            });
        }
    }

    tick.latencySum = tickLatencySum;
    tick.dropped = tickDropped;
    tick.maxUtil = tickMaxUtil;
    tick.appPassingRps = appPassingRps;
    tick.hasImmediateRetry = hasImmediateRetry;
    tick.hasCircuitBreaker = hasCircuitBreaker;
    tick.hasBackoff = hasBackoff;
}
