# Short-Video Media Feed Origin Shield

- **World**: World 1: Traffic Surge & Caching (`world-1-surge`)
- **Difficulty**: easy
- **SLA**: p95 <= 110ms, errorRate <= 0.01
- **Budgets**: Gold <= $440/mo | Silver <= $500/mo | Hard <= $560/mo

## Brief

A short-video feed serves 18,000 RPS where 75% of requests are static thumbnails and video segments. Pair `dns_cdn` with `object_storage` so static traffic never hits `app_server`. Meet p95 ≤ 110ms, errorRate ≤ 1%, Gold ≤ $440/month.
