# Friday 5PM AZ Outage & DB Failover

- **World**: World 3: Chaos & Multi-AZ Resilience (`world-3-chaos`)
- **Difficulty**: medium
- **SLA**: p95 <= 140ms, errorRate <= 0.01
- **Budgets**: Gold <= $560/mo | Silver <= $640/mo | Hard <= $720/mo

## Brief

At Friday 5 PM, a full Availability Zone blackout triggers `az_outage` and `primary_failover` under 3,200 RPS. Any single point of failure (`replicas < 2` or missing `standbyMultiAz: true` on primary DB) triggers `SPOF_DURING_FAILOVER`. Meet availability ≥ 99%, Gold ≤ $560/month.
