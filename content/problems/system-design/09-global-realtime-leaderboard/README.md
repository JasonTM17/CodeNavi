# Global Real-Time Gaming Leaderboard

- **World**: World 3: Chaos & Multi-AZ Resilience (`world-3-chaos`)
- **Difficulty**: hard
- **SLA**: p95 <= 120ms, errorRate <= 0.01
- **Budgets**: Gold <= $1050/mo | Silver <= $1200/mo | Hard <= $1350/mo

## Brief

A global esports leaderboard handles 14,000 RPS (35% static assets, 92% rank queries) alongside a hidden `az_outage`. Combine `dns_cdn`, `redis_cache`, `read_replica`, `search_index`, and Multi-AZ `primary_db` with `pgbouncer_pooler`. Gold ≤ $1,050/month.
