# Order Outbox & Async Write Smoothing

- **World**: World 2: Bottlenecks & Cascade Storms (`world-2-bottleneck`)
- **Difficulty**: medium
- **SLA**: p95 <= 120ms, errorRate <= 0.01
- **Budgets**: Gold <= $310/mo | Silver <= $350/mo | Hard <= $400/mo

## Brief

An order ingestion pipeline faces a 1,800 RPS burst (70% writes) that saturates synchronous `primary_db` write IOPS (`DB_WRITE_IOPS_SATURATED`). Buffer writes through `message_queue -> worker_pool` to smooth DB ingestion within IOPS limits. Gold ≤ $310/month.
