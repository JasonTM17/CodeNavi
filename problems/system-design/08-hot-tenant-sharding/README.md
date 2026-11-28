# Hot-Tenant Sharding & Skew Defense

- **World**: World 3: Chaos & Multi-AZ Resilience (`world-3-chaos`)
- **Difficulty**: hard
- **SLA**: p95 <= 140ms, errorRate <= 0.01
- **Budgets**: Gold <= $680/mo | Silver <= $780/mo | Hard <= $900/mo

## Brief

A B2B SaaS platform handles 4,500 RPS (45% writes) with a `hot_tenant_spike`. A single `primary_db` saturates write IOPS, while `sharded_db` with `shardKeyQuality: "poor_hot_key"` pins traffic to one shard (`HOT_SHARD_SKEW`). Use `shardKeyQuality: "balanced"` with Multi-AZ. Gold ≤ $680/month.
