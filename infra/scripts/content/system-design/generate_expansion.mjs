#!/usr/bin/env node
/**
 * Generates and self-verifies 8 senior/staff System Design Crash Lab scenarios
 * (slugs 13..20, problemIds 92..99) without shifting existing IDs 41..52.
 * Each pack ships with a 3-star AC reference, 4 WA mutants, hidden chaos waves,
 * and bilingual VI/EN statements/editorials.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { simulateArchitecture } from '../../../../packages/judge-sysdesign/src/index.ts';

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '../../../..');
const sysdesignRoot = join(root, 'content', 'problems', 'system-design');
const domain = require(join(root, 'apps/api/src/domain/validation.cjs'));

const DEFAULT_LIMITS = {
    cpuMs: 2000,
    wallMs: 5000,
    memoryMb: 256,
    pids: 16,
    outputBytes: 262144,
    compileMs: 1000,
    maxSourceBytes: 65536,
};

const json = (obj) => JSON.stringify(obj, null, 2);

const NEW_PACKS = [
    {
        problemId: 92,
        slug: '13-global-static-download-hub',
        title: 'Global Artifact Download Hub & Cache Stampede',
        world: 'world-1-surge',
        worldTitle: 'World 1: Traffic Surge & Caching',
        difficulty: 'medium',
        tags: ['cdn', 'object-storage', 'cache-stampede', 'world-1'],
        scenarioBrief: 'Serve 9,000 RPS of SDK artifact downloads (65% static) plus dynamic metadata APIs surviving a hidden cache_flush.',
        statement: {
            vi: 'Kho phân phối gói SDK toàn cầu đạt **9.000 RPS** (65% file nhị phân tĩnh, 88% đọc). Đỉnh ẩn kích hoạt `cache_flush` làm tràn origin nếu thiếu `dns_cdn`, `object_storage` và `singleflightLock: true`. Hãy giữ p95 ≤ 115ms, lỗi ≤ 1% với ngân sách Gold ≤ $380/tháng.',
            en: 'A global SDK artifact hub serves **9,000 RPS** (65% static binaries, 88% reads). The hidden peak fires `cache_flush`, overloading origin without `dns_cdn`, `object_storage`, and `singleflightLock: true`. Meet p95 ≤ 115ms and errorRate ≤ 1% under a $380/month Gold budget.',
        },
        editorial: {
            vi: 'Kết hợp `dns_cdn` (`staticOffloadRatio: 0.94`) + `object_storage` để giải phóng toàn bộ 65% lưu lượng file lớn khỏi `app_server`. Đặt `redis_cache` có `singleflightLock: true` chắn trước `primary_db` để đứng vững qua đợt `cache_flush`.',
            en: 'Pair `dns_cdn` (`staticOffloadRatio: 0.94`) with `object_storage` to offload 65% static binaries away from `app_server`. Guard `primary_db` with `redis_cache` (`singleflightLock: true`) to survive `cache_flush`.',
        },
        allowedComponents: ['client_ingress', 'dns_cdn', 'object_storage', 'load_balancer', 'app_server', 'redis_cache', 'primary_db'],
        sla: { maxP95Ms: 115, maxP99Ms: 240, maxErrorRate: 0.01, minAvailability: 0.99, hardBudgetUsd: 520, silverBudgetUsd: 450, goldBudgetUsd: 380 },
        publicWaves: [
            { id: 'wave-release-day', title: 'SDK Release Baseline', visibility: 'public', durationTicks: 8, rps: 3800, staticRatio: 0.65, readRatio: 0.88 },
        ],
        hiddenWaves: [
            {
                id: 'wave-artifact-flush',
                title: 'Mirror Surge & Cache Flush',
                visibility: 'hidden',
                durationTicks: 10,
                rps: 9000,
                staticRatio: 0.65,
                readRatio: 0.88,
                faultSchedule: [{ kind: 'cache_flush', startTick: 4, endTick: 4 }],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'cdn', type: 'dns_cdn', tier: 't1_starter', replicas: 1, config: { staticOffloadRatio: 0.94 } },
                { id: 'obj', type: 'object_storage', tier: 't1_starter', replicas: 1 },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 20 } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: true } },
                { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'cdn' },
                { from: 'cdn', to: 'obj' },
                { from: 'cdn', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'db' },
            ],
        },
        mutants: [
            // No CDN
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // Missing singleflightLock
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'cdn', type: 'dns_cdn', tier: 't1_starter', replicas: 1, config: { staticOffloadRatio: 0.94 } },
                    { id: 'obj', type: 'object_storage', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: false } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'cdn' }, { from: 'cdn', to: 'obj' }, { from: 'cdn', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // Missing cache
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'cdn', type: 'dns_cdn', tier: 't1_starter', replicas: 1, config: { staticOffloadRatio: 0.94 } },
                    { id: 'obj', type: 'object_storage', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'cdn' }, { from: 'cdn', to: 'obj' }, { from: 'cdn', to: 'app' }, { from: 'app', to: 'db' }],
            },
            // Over-budget db
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'cdn', type: 'dns_cdn', tier: 't1_starter', replicas: 1 },
                    { id: 'obj', type: 'object_storage', tier: 't2_standard', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't3_scale', replicas: 3 },
                    { id: 'db', type: 'primary_db', tier: 't3_scale', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'cdn' }, { from: 'cdn', to: 'obj' }, { from: 'cdn', to: 'app' }, { from: 'app', to: 'db' }],
            },
        ],
    },
    {
        problemId: 93,
        slug: '14-search-autocomplete-burst',
        title: 'Search Autocomplete Storm & Read Offload',
        world: 'world-1-surge',
        worldTitle: 'World 1: Traffic Surge & Caching',
        difficulty: 'hard',
        tags: ['cache', 'read-replica', 'search-index', 'world-1'],
        scenarioBrief: 'Absorb a 6,500 RPS read-heavy search/autocomplete surge with CDN, Redis singleflight, and search_index offload.',
        statement: {
            vi: 'Hệ thống gợi ý tìm kiếm đạt **6.500 RPS** (94% đọc, 20% tĩnh) kèm đợt `cache_flush` và `bot_flood` ẩn. Dùng `guardrail_waf`, `redis_cache` (`singleflightLock: true`), `search_index` hoặc `read_replica` để bảo vệ `primary_db` trong ngân sách Gold ≤ $480/tháng.',
            en: 'An autocomplete search engine faces **6,500 RPS** (94% reads, 20% static) with hidden `cache_flush` and `bot_flood`. Combine `guardrail_waf`, `redis_cache` (`singleflightLock: true`), and `search_index` or `read_replica` under a $480/month Gold budget.',
        },
        editorial: {
            vi: 'Lọc bot ngay tại `guardrail_waf`, cắt lưu lượng đọc lặp qua `redis_cache` (`singleflightLock: true`) và phân tải truy vấn văn bản sang `search_index` + `read_replica` giúp `primary_db` t1 đứng vững.',
            en: 'Drop abusive bots at `guardrail_waf`, absorb hot prefixes via `redis_cache` (`singleflightLock: true`), and offload text lookups to `search_index` so a small `primary_db` stays healthy.',
        },
        allowedComponents: ['client_ingress', 'dns_cdn', 'guardrail_waf', 'load_balancer', 'app_server', 'redis_cache', 'search_index', 'read_replica', 'primary_db'],
        sla: { maxP95Ms: 130, maxP99Ms: 260, maxErrorRate: 0.015, minAvailability: 0.985, hardBudgetUsd: 640, silverBudgetUsd: 560, goldBudgetUsd: 480 },
        publicWaves: [
            { id: 'wave-search-steady', title: 'Peak Typing Load', visibility: 'public', durationTicks: 8, rps: 2800, staticRatio: 0.2, readRatio: 0.94, botRatio: 0.1 },
        ],
        hiddenWaves: [
            {
                id: 'wave-search-storm',
                title: 'Scraper Flood & Flush',
                visibility: 'hidden',
                durationTicks: 10,
                rps: 6500,
                staticRatio: 0.2,
                readRatio: 0.94,
                botRatio: 0.15,
                faultSchedule: [
                    { kind: 'bot_flood', startTick: 2, endTick: 7 },
                    { kind: 'cache_flush', startTick: 5, endTick: 5 },
                ],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'cdn', type: 'dns_cdn', tier: 't1_starter', replicas: 1 },
                { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1, config: { botBlockRatio: 0.95 } },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3, config: { dbPoolSize: 20 } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 120, singleflightLock: true } },
                { id: 'idx', type: 'search_index', tier: 't1_starter', replicas: 1 },
                { id: 'rr', type: 'read_replica', tier: 't1_starter', replicas: 1, config: { readReplicaRatio: 0.85 } },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'cdn' },
                { from: 'cdn', to: 'waf' },
                { from: 'waf', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'idx' },
                { from: 'app', to: 'rr' },
                { from: 'app', to: 'db' },
            ],
        },
        mutants: [
            // No WAF
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 120, singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // No singleflight
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 120, singleflightLock: false } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // Only 1 app server
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 120, singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // Over-budget enterprise db
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't3_scale', replicas: 3 },
                    { id: 'db', type: 'primary_db', tier: 't4_enterprise', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'db' }],
            },
        ],
    },
    {
        problemId: 94,
        slug: '15-notification-fanout-burst',
        title: 'Push Notification Fanout & Queue Smoothing',
        world: 'world-2-bottleneck',
        worldTitle: 'World 2: High-Traffic Write Bottlenecks',
        difficulty: 'medium',
        tags: ['queue', 'background-job', 'connection-pool', 'world-2'],
        scenarioBrief: 'Buffer a 2,600 RPS write-heavy push notification campaign (75% async writes) without saturating primary_db IOPS or connection slots.',
        statement: {
            vi: 'Chiến dịch gửi thông báo đẩy tạo **2.600 RPS** (75% ghi bất đồng bộ). Ghi trực tiếp vào `primary_db` sẽ vỡ write IOPS và cạn connection pool. Hãy đặt `message_queue`, `worker_pool` và `pgbouncer_pooler` để đạt 3 sao với Gold ≤ $340/tháng.',
            en: 'A push notification fanout drives **2,600 RPS** (75% async writes). Writing directly to `primary_db` saturates IOPS and exhausts connection slots. Buffer writes with `message_queue`, `worker_pool`, and `pgbouncer_pooler` under a $340/month Gold budget.',
        },
        editorial: {
            vi: 'Đẩy 75% tác vụ ghi qua `message_queue` → `worker_pool` (`dbPoolSize: 10`), gom socket qua `pgbouncer_pooler` trước `primary_db` t2 để giữ latency thấp và IOPS ổn định.',
            en: 'Route 75% write traffic through `message_queue` → `worker_pool` (`dbPoolSize: 10`) and multiplex sockets with `pgbouncer_pooler` in front of a t2 `primary_db`.',
        },
        allowedComponents: ['client_ingress', 'load_balancer', 'app_server', 'message_queue', 'worker_pool', 'pgbouncer_pooler', 'redis_cache', 'primary_db'],
        sla: { maxP95Ms: 120, maxP99Ms: 250, maxErrorRate: 0.01, minAvailability: 0.99, hardBudgetUsd: 540, silverBudgetUsd: 470, goldBudgetUsd: 400 },
        publicWaves: [
            { id: 'wave-notify-steady', title: 'Scheduled Campaign', visibility: 'public', durationTicks: 8, rps: 800, readRatio: 0.25 },
        ],
        hiddenWaves: [
            { id: 'wave-notify-burst', title: 'Breaking News Fanout', visibility: 'hidden', durationTicks: 10, rps: 1200, readRatio: 0.25 },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 60 } },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 20 } },
                { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1, config: { queueMaxDepth: 50000 } },
                { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 1, config: { dbPoolSize: 10 } },
                { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'mq', kind: 'async' },
                { from: 'mq', to: 'worker', kind: 'async' },
                { from: 'worker', to: 'pgb', kind: 'write' },
                { from: 'app', to: 'pgb', kind: 'read' },
                { from: 'pgb', to: 'db' },
            ],
        },
        mutants: [
            // Queue without worker
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1 },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'app', to: 'db' }],
            },
            // Pool exhaustion
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3, config: { dbPoolSize: 80 } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
            },
            // Undersized db t1
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1 },
                    { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 1 },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }],
            },
            // Over-budget db t3 + worker t3
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'mq', type: 'message_queue', tier: 't2_standard', replicas: 1 },
                    { id: 'worker', type: 'worker_pool', tier: 't3_scale', replicas: 2 },
                    { id: 'db', type: 'primary_db', tier: 't3_scale', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }],
            },
        ],
    },
    {
        problemId: 95,
        slug: '16-payment-webhook-storm',
        title: 'Payment Webhook Retry Storm & Connection Guard',
        world: 'world-2-bottleneck',
        worldTitle: 'World 2: High-Traffic Write Bottlenecks',
        difficulty: 'hard',
        tags: ['rate-limiting', 'backoff', 'queue', 'connection-pool', 'world-2'],
        scenarioBrief: 'Survive a 3,200 RPS payment webhook flood with bot retries and downstream slowdown under tight SLOs.',
        statement: {
            vi: 'Cổng thanh toán nhận **3.200 RPS** webhook (55% ghi, 25% lưu lượng lặp lại/bot). Đỉnh ẩn kết hợp `bot_flood` và `downstream_slowdown`. Tuyệt đối không dùng `retryPolicy: "immediate"`. Hãy phối hợp `guardrail_waf`, `api_gateway`, `exponential_backoff`, `message_queue`, `worker_pool` và `pgbouncer_pooler`. Gold ≤ $470/tháng.',
            en: 'A payment webhook endpoint absorbs **3,200 RPS** (55% writes, 25% duplicate/bot traffic). The hidden wave triggers `bot_flood` and `downstream_slowdown`. Never use `retryPolicy: "immediate"`; combine `guardrail_waf`, `api_gateway`, `exponential_backoff`, `message_queue`, `worker_pool`, and `pgbouncer_pooler`. Gold ≤ $470/month.',
        },
        editorial: {
            vi: 'Chặn burst lặp ở biên bằng `guardrail_waf` + `api_gateway` (`rateLimitRps`), bật `retryPolicy: "exponential_backoff"` và `circuitBreaker: true` trên `app_server`, đẩy ghi qua `message_queue` + `worker_pool` + `pgbouncer_pooler`.',
            en: 'Shed abusive bursts at the edge with `guardrail_waf` + `api_gateway`, enable `retryPolicy: "exponential_backoff"` and `circuitBreaker: true` on `app_server`, and smooth writes through `message_queue`, `worker_pool`, and `pgbouncer_pooler`.',
        },
        allowedComponents: ['client_ingress', 'guardrail_waf', 'api_gateway', 'load_balancer', 'app_server', 'redis_cache', 'message_queue', 'worker_pool', 'pgbouncer_pooler', 'primary_db'],
        sla: { maxP95Ms: 145, maxP99Ms: 280, maxErrorRate: 0.015, minAvailability: 0.985, hardBudgetUsd: 880, silverBudgetUsd: 760, goldBudgetUsd: 660 },
        publicWaves: [
            { id: 'wave-pay-steady', title: 'Checkout Steady', visibility: 'public', durationTicks: 8, rps: 1500, readRatio: 0.45, botRatio: 0.15 },
        ],
        hiddenWaves: [
            {
                id: 'wave-pay-storm',
                title: 'Webhook Flood & Slowdown',
                visibility: 'hidden',
                durationTicks: 10,
                rps: 3200,
                readRatio: 0.45,
                botRatio: 0.25,
                faultSchedule: [
                    { kind: 'bot_flood', startTick: 2, endTick: 6 },
                    { kind: 'downstream_slowdown', startTick: 4, endTick: 8 },
                ],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2, config: { retryPolicy: 'immediate', dbPoolSize: 60 } },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1, config: { botBlockRatio: 0.95 } },
                { id: 'gw', type: 'api_gateway', tier: 't2_standard', replicas: 1, config: { rateLimitRps: 3600 } },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { retryPolicy: 'exponential_backoff', circuitBreaker: true, dbPoolSize: 20 } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 60, singleflightLock: true } },
                { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1, config: { queueMaxDepth: 50000 } },
                { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 1, config: { dbPoolSize: 10 } },
                { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't3_scale', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'waf' },
                { from: 'waf', to: 'gw' },
                { from: 'gw', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'mq', kind: 'async' },
                { from: 'mq', to: 'worker', kind: 'async' },
                { from: 'worker', to: 'pgb', kind: 'write' },
                { from: 'app', to: 'pgb', kind: 'read' },
                { from: 'pgb', to: 'db' },
            ],
        },
        mutants: [
            // Immediate retry storm
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { retryPolicy: 'immediate' } },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1 },
                    { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 1 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }],
            },
            // Missing WAF
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { retryPolicy: 'exponential_backoff' } },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1 },
                    { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 1 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }],
            },
            // No async queue
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { retryPolicy: 'exponential_backoff', dbPoolSize: 20 } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'db' }],
            },
            // Over-budget db
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't3_scale', replicas: 3 },
                    { id: 'db', type: 'primary_db', tier: 't4_enterprise', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'db' }],
            },
        ],
    },
    {
        problemId: 96,
        slug: '17-rolling-deploy-zero-downtime',
        title: 'Zero-Downtime Rolling Deploy & Health Checks',
        world: 'world-3-chaos',
        worldTitle: 'World 3: Chaos & Multi-AZ Resilience',
        difficulty: 'hard',
        tags: ['rolling-deploy', 'health-check', 'multi-zone', 'world-3'],
        scenarioBrief: 'Survive simultaneous deploy_rollout and node_unhealthy faults without dropping traffic.',
        statement: {
            vi: 'Dịch vụ cốt lõi **2.800 RPS** (75% đọc) trải qua đợt triển khai `deploy_rollout` và sự cố `node_unhealthy` ngay trong giờ cao điểm. Bất kỳ tầng quan trọng nào chỉ có 1 replica sẽ gây `DEPLOY_ROLLOUT_DOWNTIME` hoặc `NODE_UNHEALTHY_OUTAGE`. Duy trì dự phòng N+1 trong ngân sách Gold ≤ $540/tháng.',
            en: 'A core service at **2,800 RPS** (75% reads) encounters both `deploy_rollout` and `node_unhealthy` faults during peak traffic. Any single-replica critical tier triggers downtime. Maintain N+1 redundancy inside a $540/month Gold budget.',
        },
        editorial: {
            vi: 'Dùng `app_server` t2 ×3 (khi mất 1 replica lúc rollout vẫn dư 4.400 RPS), `load_balancer` ×2, `redis_cache` ×2 (`singleflightLock: true`), và `primary_db` t1 có `standbyMultiAz: true`.',
            en: 'Deploy `app_server` t2 ×3 (losing 1 replica still leaves 4,400 RPS), `load_balancer` ×2, `redis_cache` ×2 (`singleflightLock: true`), and `primary_db` t1 with `standbyMultiAz: true`.',
        },
        allowedComponents: ['client_ingress', 'load_balancer', 'app_server', 'redis_cache', 'pgbouncer_pooler', 'primary_db', 'read_replica'],
        sla: { maxP95Ms: 120, maxP99Ms: 240, maxErrorRate: 0.01, minAvailability: 0.99, hardBudgetUsd: 720, silverBudgetUsd: 620, goldBudgetUsd: 540 },
        publicWaves: [
            { id: 'wave-rollout-base', title: 'Normal Day Traffic', visibility: 'public', durationTicks: 8, rps: 1800, readRatio: 0.75 },
        ],
        hiddenWaves: [
            {
                id: 'wave-rollout-chaos',
                title: 'Peak Rollout & Unhealthy Node',
                visibility: 'hidden',
                durationTicks: 10,
                rps: 2800,
                readRatio: 0.75,
                faultSchedule: [
                    { kind: 'deploy_rollout', startTick: 2, endTick: 5, targetType: 'app_server' },
                    { kind: 'node_unhealthy', startTick: 4, endTick: 7, targetType: 'redis_cache' },
                    { kind: 'az_outage', startTick: 6, endTick: 8 },
                ],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3, config: { dbPoolSize: 20, retryPolicy: 'exponential_backoff' } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { ttlSeconds: 120, singleflightLock: true } },
                { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
            ],
            edges: [
                { from: 'ingress', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'pgb' },
                { from: 'pgb', to: 'db' },
            ],
        },
        mutants: [
            // Single app replica
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't3_scale', replicas: 1 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // Single cache replica
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // No standbyMultiAz on DB
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: false } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
            // Single LB replica
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: true } },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
            },
        ],
    },
    {
        problemId: 97,
        slug: '18-multitenant-sharded-analytics',
        title: 'Multi-Tenant Sharded Telemetry & AZ Outage',
        world: 'world-3-chaos',
        worldTitle: 'World 3: Chaos & Multi-AZ Resilience',
        difficulty: 'hard',
        tags: ['sharding', 'hot-shard', 'queue', 'failover', 'world-3'],
        scenarioBrief: 'Scale skewed multi-tenant telemetry writes at 5,200 RPS across sharded_db + queue/worker surviving hot_tenant_spike and az_outage.',
        statement: {
            vi: 'Nền tảng telemetry đa khách hàng nhận **5.200 RPS** (50% ghi) gặp đồng thời `hot_tenant_spike` và `az_outage`. Dùng khóa phân mảnh cân bằng (`shardKeyQuality: "balanced"`), `standbyMultiAz: true`, `message_queue` + `worker_pool` và dự phòng N+1 với Gold ≤ $960/tháng.',
            en: 'A multi-tenant telemetry platform receives **5,200 RPS** (50% writes) under simultaneous `hot_tenant_spike` and `az_outage`. Pair balanced `sharded_db` (`standbyMultiAz: true`), async `message_queue` + `worker_pool`, and N+1 compute within a $960/month Gold budget.',
        },
        editorial: {
            vi: 'Làm mượt luồng ghi lớn bằng `message_queue` ×2 + `worker_pool` t2 ×2, gom kết nối qua `pgbouncer_pooler`, và phân mảnh `sharded_db` (4 shard cân bằng, `standbyMultiAz: true`).',
            en: 'Smooth heavy writes using `message_queue` ×2 + `worker_pool` t2 ×2, multiplex via `pgbouncer_pooler`, and shard writes across 4 balanced partitions with `standbyMultiAz: true`.',
        },
        allowedComponents: ['client_ingress', 'load_balancer', 'app_server', 'redis_cache', 'message_queue', 'worker_pool', 'pgbouncer_pooler', 'sharded_db', 'primary_db'],
        sla: { maxP95Ms: 165, maxP99Ms: 320, maxErrorRate: 0.015, minAvailability: 0.985, hardBudgetUsd: 1280, silverBudgetUsd: 1120, goldBudgetUsd: 960 },
        publicWaves: [
            { id: 'wave-tel-base', title: 'Multi-Tenant Telemetry', visibility: 'public', durationTicks: 8, rps: 2600, readRatio: 0.5, hotKeySkew: 0.3 },
        ],
        hiddenWaves: [
            {
                id: 'wave-tel-chaos',
                title: 'Hot Tenant + AZ Failover',
                visibility: 'hidden',
                durationTicks: 10,
                rps: 5200,
                readRatio: 0.5,
                hotKeySkew: 0.45,
                faultSchedule: [
                    { kind: 'hot_tenant_spike', startTick: 2, endTick: 7 },
                    { kind: 'az_outage', startTick: 4, endTick: 8 },
                ],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 4, config: { dbPoolSize: 20, retryPolicy: 'exponential_backoff' } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { ttlSeconds: 60, singleflightLock: true } },
                { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2, config: { queueMaxDepth: 50000 } },
                { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 10 } },
                { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
                { id: 'sdb', type: 'sharded_db', tier: 't1_starter', replicas: 1, config: { shardCount: 4, shardKeyQuality: 'balanced', standbyMultiAz: true } },
            ],
            edges: [
                { from: 'ingress', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'mq', kind: 'async' },
                { from: 'mq', to: 'worker', kind: 'async' },
                { from: 'worker', to: 'pgb', kind: 'write' },
                { from: 'app', to: 'pgb', kind: 'read' },
                { from: 'pgb', to: 'sdb' },
            ],
        },
        mutants: [
            // Poor hot shard key
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 4 },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2 },
                    { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 2 },
                    { id: 'sdb', type: 'sharded_db', tier: 't1_starter', replicas: 1, config: { shardCount: 4, shardKeyQuality: 'poor_hot_key', standbyMultiAz: true } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'sdb' }],
            },
            // Single primary instead of sharded
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 4 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'db' }],
            },
            // No standbyMultiAz
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 4 },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2 },
                    { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 2 },
                    { id: 'sdb', type: 'sharded_db', tier: 't1_starter', replicas: 1, config: { shardCount: 4, shardKeyQuality: 'balanced', standbyMultiAz: false } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'sdb' }],
            },
            // Over-budget shards
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 4 },
                    { id: 'sdb', type: 'sharded_db', tier: 't2_standard', replicas: 1, config: { shardCount: 8, shardKeyQuality: 'balanced', standbyMultiAz: true } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'sdb' }],
            },
        ],
    },
    {
        problemId: 98,
        slug: '19-enterprise-vector-rag-scale',
        title: 'Enterprise Hybrid Vector RAG at Scale',
        world: 'world-4-ai',
        worldTitle: 'World 4: AI / RAG & Token Governance',
        difficulty: 'hard',
        tags: ['rag', 'vector-search', 'semantic-cache', 'model-routing', 'world-4'],
        scenarioBrief: 'Scale a high-QPS enterprise RAG knowledge engine (1,800 RPS, 30% AI) through token_flood and cache_flush inside tight token budgets.',
        statement: {
            vi: 'Nền tảng tìm kiếm tri thức doanh nghiệp **1.800 RPS** (30% RAG/LLM ~750 token/request, 15% bot). Đợt ẩn kích hoạt `token_flood` và `cache_flush`. Kết hợp `guardrail_waf`, `semanticCache`, `vector_db` đủ replica, `tieredRouting: true`, `maxTokensPerReq >= 750` để giữ Gold ≤ $1.180/tháng.',
            en: 'An enterprise RAG knowledge engine runs at **1,800 RPS** (30% RAG/LLM at ~750 tokens/request, 15% bots). The hidden peak fires `token_flood` and `cache_flush`. Combine `guardrail_waf`, `semanticCache`, replicated `vector_db`, `tieredRouting: true`, and `maxTokensPerReq >= 750` under a $1,180/month Gold budget.',
        },
        editorial: {
            vi: 'Bật `semanticCache: true` + `singleflightLock: true` trên Redis để giảm hơn nửa lưu lượng tới LLM/vector DB, định tuyến mô hình phân tầng (`tieredRouting: true`) trên `llm_router` và chặn bot bằng `guardrail_waf`.',
            en: 'Enable `semanticCache: true` + `singleflightLock: true` on Redis to cut duplicate inference/vector calls, turn on `tieredRouting: true` on `llm_router`, and block bot traffic at `guardrail_waf`.',
        },
        allowedComponents: ['client_ingress', 'guardrail_waf', 'api_gateway', 'load_balancer', 'app_server', 'redis_cache', 'vector_db', 'llm_router', 'primary_db'],
        sla: { maxP95Ms: 210, maxP99Ms: 380, maxErrorRate: 0.02, minAvailability: 0.98, hardBudgetUsd: 1480, silverBudgetUsd: 1320, goldBudgetUsd: 1180 },
        publicWaves: [
            { id: 'wave-rag-scale-base', title: 'Enterprise Knowledge Load', visibility: 'public', durationTicks: 8, rps: 1000, readRatio: 0.85, aiRatio: 0.25, botRatio: 0.1, avgTokensPerReq: 750 },
        ],
        hiddenWaves: [
            {
                id: 'wave-rag-scale-peak',
                title: 'Token Flood & Flush',
                visibility: 'hidden',
                durationTicks: 10,
                rps: 1800,
                readRatio: 0.85,
                aiRatio: 0.3,
                botRatio: 0.15,
                avgTokensPerReq: 750,
                faultSchedule: [
                    { kind: 'token_flood', startTick: 3, endTick: 7 },
                    { kind: 'cache_flush', startTick: 5, endTick: 5 },
                ],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 1 },
                { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
                { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1, config: { botBlockRatio: 0.95 } },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 20, retryPolicy: 'exponential_backoff' } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: true, semanticCache: true } },
                { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 2 },
                { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 4, config: { tieredRouting: true, maxTokensPerReq: 750, circuitBreaker: true } },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'waf' },
                { from: 'waf', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'vec' },
                { from: 'app', to: 'llm' },
                { from: 'app', to: 'db' },
            ],
        },
        mutants: [
            // No semanticCache / tieredRouting
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: true, semanticCache: false } },
                    { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 2 },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 3, config: { tieredRouting: false, maxTokensPerReq: 1000 } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
            },
            // Truncated context budget
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: true, semanticCache: true } },
                    { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 2 },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 4, config: { tieredRouting: true, maxTokensPerReq: 300 } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
            },
            // No singleflightLock
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: false, semanticCache: true } },
                    { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 2 },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 4, config: { tieredRouting: true, maxTokensPerReq: 750 } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
            },
            // Only 1 llm_router
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 180, singleflightLock: true, semanticCache: true } },
                    { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 2 },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1, config: { tieredRouting: true, maxTokensPerReq: 750 } },
                    { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
            },
        ],
    },
    {
        problemId: 99,
        slug: '20-codereview-agent-fleet',
        title: 'AI Code-Review Agent Fleet (Chaos Boss)',
        world: 'world-4-ai',
        worldTitle: 'World 4: AI / RAG & Token Governance',
        difficulty: 'hard',
        tags: ['agent-loop-cost', 'guardrails', 'multi-zone', 'token-cost', 'world-4'],
        scenarioBrief: 'Staff-level capstone: survive 2,800 RPS agent reviews with simultaneous az_outage, bot_flood, cache_flush, and token_flood.',
        statement: {
            vi: 'Đội AI Agent review code ở **2.800 RPS** (60% đọc, 40% ghi kết quả review, 20% LLM ~900 token/req, 20% bot). Đỉnh ẩn kích hoạt đồng thời `az_outage`, `bot_flood`, `cache_flush` và `token_flood`. Thiết kế kiến trúc đa vùng tối ưu token đạt 3 sao trong ngân sách Gold ≤ $2.050/tháng.',
            en: 'An autonomous code-review agent fleet handles **2,800 RPS** (60% reads, 40% async review writes, 20% LLM at ~900 tokens/req, 20% bots). The hidden peak fires `az_outage`, `bot_flood`, `cache_flush`, and `token_flood` simultaneously. Meet SLOs inside a $2,050/month Gold budget.',
        },
        editorial: {
            vi: 'Xử lý trọn vẹn 4 mặt trận: `guardrail_waf` + `api_gateway` chặn bot, `redis_cache` ×2 (`singleflightLock` + `semanticCache`), `message_queue` ×2 + `worker_pool` ×2 + `pgbouncer_pooler` + `primary_db` t2 (`standbyMultiAz`), cùng `vector_db` ×2 + `llm_router` t1 ×5 (`tieredRouting`, `maxTokensPerReq: 900`).',
            en: 'Cover all four failure axes: `guardrail_waf` + `api_gateway` drop bots, `redis_cache` ×2 (`singleflightLock` + `semanticCache`), `message_queue` ×2 + `worker_pool` ×2 + `pgbouncer_pooler` + `primary_db` t2 (`standbyMultiAz`), plus `vector_db` ×2 and `llm_router` t1 ×5 (`tieredRouting`, `maxTokensPerReq: 900`).',
        },
        allowedComponents: ['client_ingress', 'guardrail_waf', 'api_gateway', 'load_balancer', 'app_server', 'redis_cache', 'message_queue', 'worker_pool', 'pgbouncer_pooler', 'primary_db', 'vector_db', 'llm_router'],
        sla: { maxP95Ms: 215, maxP99Ms: 390, maxErrorRate: 0.02, minAvailability: 0.98, hardBudgetUsd: 2650, silverBudgetUsd: 2350, goldBudgetUsd: 2050 },
        publicWaves: [
            { id: 'wave-review-base', title: 'PR Review Steady', visibility: 'public', durationTicks: 8, rps: 1500, readRatio: 0.6, aiRatio: 0.16, botRatio: 0.12, avgTokensPerReq: 900 },
        ],
        hiddenWaves: [
            {
                id: 'wave-review-chaos',
                title: 'Quad-Fault Release Freeze',
                visibility: 'hidden',
                durationTicks: 12,
                rps: 2800,
                readRatio: 0.6,
                aiRatio: 0.2,
                botRatio: 0.2,
                avgTokensPerReq: 900,
                faultSchedule: [
                    { kind: 'az_outage', startTick: 2, endTick: 6 },
                    { kind: 'bot_flood', startTick: 2, endTick: 7 },
                    { kind: 'cache_flush', startTick: 4, endTick: 4 },
                    { kind: 'token_flood', startTick: 5, endTick: 9 },
                ],
            },
        ],
        starter: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 1 },
                { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
        },
        reference: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1, config: { botBlockRatio: 0.95 } },
                { id: 'gw', type: 'api_gateway', tier: 't1_starter', replicas: 1, config: { rateLimitRps: 3000 } },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3, config: { dbPoolSize: 20, retryPolicy: 'exponential_backoff', circuitBreaker: true } },
                { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { ttlSeconds: 180, singleflightLock: true, semanticCache: true } },
                { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2, config: { queueMaxDepth: 50000 } },
                { id: 'worker', type: 'worker_pool', tier: 't1_starter', replicas: 2, config: { dbPoolSize: 10 } },
                { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 2 },
                { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 5, config: { tieredRouting: true, maxTokensPerReq: 900, circuitBreaker: true } },
            ],
            edges: [
                { from: 'ingress', to: 'waf' },
                { from: 'waf', to: 'gw' },
                { from: 'gw', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'cache' },
                { from: 'app', to: 'mq', kind: 'async' },
                { from: 'mq', to: 'worker', kind: 'async' },
                { from: 'worker', to: 'pgb', kind: 'write' },
                { from: 'app', to: 'pgb', kind: 'read' },
                { from: 'pgb', to: 'db' },
                { from: 'app', to: 'vec' },
                { from: 'app', to: 'llm' },
            ],
        },
        mutants: [
            // No standbyMultiAz
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: true, semanticCache: true } },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2 },
                    { id: 'worker', type: 'worker_pool', tier: 't1_starter', replicas: 2 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: false } },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 5, config: { tieredRouting: true, maxTokensPerReq: 900 } },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }, { from: 'app', to: 'llm' }],
            },
            // No singleflightLock
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: false, semanticCache: true } },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2 },
                    { id: 'worker', type: 'worker_pool', tier: 't1_starter', replicas: 2 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 5, config: { tieredRouting: true, maxTokensPerReq: 900 } },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }, { from: 'app', to: 'llm' }],
            },
            // No semanticCache / tieredRouting
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: true, semanticCache: false } },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2 },
                    { id: 'worker', type: 'worker_pool', tier: 't1_starter', replicas: 2 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                    { id: 'llm', type: 'llm_router', tier: 't2_standard', replicas: 4, config: { tieredRouting: false, maxTokensPerReq: 1200 } },
                ],
                edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }, { from: 'app', to: 'llm' }],
            },
            // No WAF
            {
                nodes: [
                    { id: 'ingress', type: 'client_ingress' },
                    { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
                    { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 3 },
                    { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { singleflightLock: true, semanticCache: true } },
                    { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 2 },
                    { id: 'worker', type: 'worker_pool', tier: 't1_starter', replicas: 2 },
                    { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
                    { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 5, config: { tieredRouting: true, maxTokensPerReq: 900 } },
                ],
                edges: [{ from: 'ingress', to: 'lb' }, { from: 'lb', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'mq', kind: 'async' }, { from: 'mq', to: 'worker', kind: 'async' }, { from: 'worker', to: 'db' }, { from: 'app', to: 'llm' }],
            },
        ],
    },
];

const catalogPath = join(sysdesignRoot, 'catalog.json');
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
const existing = (catalog.problems || []).filter((p) => p.problemId <= 52);
const report = [];

for (const pack of NEW_PACKS) {
    const systemDesign = {
        version: 1,
        world: pack.world,
        worldTitle: pack.worldTitle,
        scenarioBrief: pack.scenarioBrief,
        sla: pack.sla,
        allowedComponents: pack.allowedComponents,
        publicWaves: pack.publicWaves,
        hiddenWaves: pack.hiddenWaves,
        starterTopology: pack.starter,
    };

    const refRes = simulateArchitecture(systemDesign, json(pack.reference), { purpose: 'submit' });
    const starterRes = simulateArchitecture(systemDesign, json(pack.starter), { purpose: 'submit' });
    const mutResults = pack.mutants.map((m) => simulateArchitecture(systemDesign, json(m), { purpose: 'submit' }));

    report.push({
        slug: pack.slug,
        ref: { verdict: refRes.verdict, stars: refRes.stars, cost: refRes.monthlyCostUsd, gold: pack.sla.goldBudgetUsd, reason: refRes.reasonCode },
        starter: starterRes.verdict,
        mutants: mutResults.map((r) => `${r.verdict}:${r.reasonCode || 'OK'}`),
    });

    if (refRes.verdict !== 'AC' || refRes.stars !== 3) {
        console.error(`REF_FAIL ${pack.slug}:`, JSON.stringify(report.at(-1)));
        process.exitCode = 1;
        continue;
    }
    if (starterRes.verdict !== 'WA') {
        console.error(`STARTER_FAIL ${pack.slug}:`, starterRes.verdict);
        process.exitCode = 1;
        continue;
    }
    if (!mutResults.every((r) => r.verdict === 'WA')) {
        console.error(`MUTANT_FAIL ${pack.slug}:`, JSON.stringify(report.at(-1)));
        process.exitCode = 1;
        continue;
    }

    const manifest = {
        contractVersion: 1,
        title: pack.title,
        statement: pack.statement,
        mode: 'system_design',
        runtimes: ['sysdesign_sim'],
        difficulty: pack.difficulty,
        tags: pack.tags,
        limits: DEFAULT_LIMITS,
        systemDesign,
        samples: pack.publicWaves.map((w) => ({ input: { waveId: w.id }, expected: { sloMet: true } })),
        testcases: [
            ...pack.publicWaves.map((w) => ({ id: w.id, input: { waveId: w.id }, expected: { sloMet: true }, hidden: false })),
            ...pack.hiddenWaves.map((w) => ({ id: w.id, input: { waveId: w.id }, expected: { sloMet: true }, hidden: true })),
        ],
        starterCode: { sysdesign_sim: json(pack.starter) },
        referenceSolutions: { sysdesign_sim: json(pack.reference) },
        mutantSolutions: { sysdesign_sim: pack.mutants.map((m) => json(m)) },
        editorial: pack.editorial,
        provenance: { author: 'CodeNavi', license: 'CC0-1.0', origin: 'original' },
    };

    const validated = domain.validateManifest(manifest);
    const dir = join(sysdesignRoot, pack.slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'problem.json'), `${JSON.stringify(validated, null, 2)}\n`, 'utf8');

    existing.push({
        problemId: pack.problemId,
        slug: pack.slug,
        title: pack.title,
        world: pack.world,
        difficulty: pack.difficulty,
        mode: 'system_design',
        goldBudgetUsd: pack.sla.goldBudgetUsd,
        hardBudgetUsd: pack.sla.hardBudgetUsd,
        mutants: pack.mutants.length,
    });
}

if (!process.exitCode) {
    existing.sort((a, b) => a.problemId - b.problemId);
    writeFileSync(
        catalogPath,
        `${JSON.stringify({ contractVersion: 1, count: existing.length, problems: existing }, null, 2)}\n`,
        'utf8',
    );
    console.log(`Generated & verified ${NEW_PACKS.length} new System Design labs (total ${existing.length}).`);
}
for (const row of report) {
    console.log(JSON.stringify(row));
}
