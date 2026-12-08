# Connection Pool Apocalypse

- **World**: World 2: Bottlenecks & Cascade Storms (`world-2-bottleneck`)
- **Difficulty**: medium
- **SLA**: p95 <= 110ms, errorRate <= 0.01
- **Budgets**: Gold <= $490/mo | Silver <= $550/mo | Hard <= $620/mo

## Brief

Horizontal scaling of `app_server` replicas (30 DB connections each) pushes outbound connections past `primary_db.maxConnections` (`CONN_POOL_EXHAUSTED`). Insert `pgbouncer_pooler` and cache reads to sustain 5,000 RPS within a $490/month Gold budget.
