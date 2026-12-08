# Viral Tech Blog Launch

- **World**: World 1: Traffic Surge & Caching (`world-1-surge`)
- **Difficulty**: easy
- **SLA**: p95 <= 120ms, errorRate <= 0.01
- **Budgets**: Gold <= $270/mo | Silver <= $310/mo | Hard <= $350/mo

## Brief

A viral engineering post just hit the global front page, driving 4,500 RPS (40% static assets, 92% reads). Design a cost-efficient architecture using `dns_cdn`, `redis_cache`, `app_server`, and `primary_db` meeting p95 ≤ 120ms and errorRate ≤ 1% within a $270/month Gold budget.
