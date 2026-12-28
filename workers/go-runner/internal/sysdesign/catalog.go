package sysdesign

// TierSpec mirrors the clean judge-sysdesign COMPONENT_CATALOG tier rows.
type TierSpec struct {
	Tier               string
	MonthlyCostUsd     float64
	CapacityRps        float64
	BaseLatencyMs      float64
	MaxConnections     float64
	IopsRead           float64
	IopsWrite          float64
	MemoryGb           float64
	CacheHitBase       float64
	HasCacheHitBase    bool
	TokenCapacityPerSec float64
	HasTokenCapacity   bool
}

var tiers = []string{"t1_starter", "t2_standard", "t3_scale", "t4_enterprise"}

func tierRow(tier string, cost, cap, base, maxConn, iopsRead, iopsWrite, mem float64) TierSpec {
	return TierSpec{Tier: tier, MonthlyCostUsd: cost, CapacityRps: cap, BaseLatencyMs: base, MaxConnections: maxConn, IopsRead: iopsRead, IopsWrite: iopsWrite, MemoryGb: mem}
}

func withCacheHit(t TierSpec, hit float64) TierSpec {
	t.CacheHitBase = hit
	t.HasCacheHitBase = true
	return t
}

func withTokenCap(t TierSpec, tok float64) TierSpec {
	t.TokenCapacityPerSec = tok
	t.HasTokenCapacity = true
	return t
}

// componentCatalog is the complete clean component catalog (17 types x 4 tiers).
var componentCatalog = map[string]map[string]TierSpec{
	"client_ingress": {
		"t1_starter":    tierRow("t1_starter", 0, 250000, 2, 1000000, 0, 0, 0),
		"t2_standard":   tierRow("t2_standard", 0, 500000, 2, 1000000, 0, 0, 0),
		"t3_scale":      tierRow("t3_scale", 0, 1000000, 2, 2000000, 0, 0, 0),
		"t4_enterprise": tierRow("t4_enterprise", 0, 2500000, 1, 5000000, 0, 0, 0),
	},
	"dns_cdn": {
		"t1_starter":    withCacheHit(tierRow("t1_starter", 20, 25000, 5, 100000, 50000, 0, 32), 0.90),
		"t2_standard":   withCacheHit(tierRow("t2_standard", 55, 80000, 4, 300000, 160000, 0, 128), 0.93),
		"t3_scale":      withCacheHit(tierRow("t3_scale", 140, 250000, 3, 1000000, 500000, 0, 512), 0.95),
		"t4_enterprise": withCacheHit(tierRow("t4_enterprise", 320, 750000, 2, 3000000, 1500000, 0, 2048), 0.97),
	},
	"guardrail_waf": {
		"t1_starter":    tierRow("t1_starter", 25, 8000, 3, 50000, 0, 0, 8),
		"t2_standard":   tierRow("t2_standard", 70, 25000, 2.5, 150000, 0, 0, 24),
		"t3_scale":      tierRow("t3_scale", 160, 80000, 2, 500000, 0, 0, 64),
		"t4_enterprise": tierRow("t4_enterprise", 380, 250000, 1.5, 1500000, 0, 0, 128),
	},
	"api_gateway": {
		"t1_starter":    tierRow("t1_starter", 25, 3000, 4, 20000, 0, 0, 4),
		"t2_standard":   tierRow("t2_standard", 65, 10000, 3, 60000, 0, 0, 16),
		"t3_scale":      tierRow("t3_scale", 160, 35000, 2.5, 200000, 0, 0, 32),
		"t4_enterprise": tierRow("t4_enterprise", 380, 100000, 2, 600000, 0, 0, 64),
	},
	"load_balancer": {
		"t1_starter":    tierRow("t1_starter", 18, 6000, 2, 50000, 0, 0, 4),
		"t2_standard":   tierRow("t2_standard", 45, 20000, 1.5, 150000, 0, 0, 8),
		"t3_scale":      tierRow("t3_scale", 110, 60000, 1.2, 500000, 0, 0, 16),
		"t4_enterprise": tierRow("t4_enterprise", 260, 180000, 1, 1500000, 0, 0, 32),
	},
	"app_server": {
		"t1_starter":    tierRow("t1_starter", 30, 650, 12, 2000, 0, 0, 4),
		"t2_standard":   tierRow("t2_standard", 75, 2200, 9, 8000, 0, 0, 16),
		"t3_scale":      tierRow("t3_scale", 180, 6500, 7, 24000, 0, 0, 32),
		"t4_enterprise": tierRow("t4_enterprise", 420, 18000, 5, 64000, 0, 0, 64),
	},
	"worker_pool": {
		"t1_starter":    tierRow("t1_starter", 25, 500, 15, 500, 0, 0, 4),
		"t2_standard":   tierRow("t2_standard", 65, 2000, 12, 1500, 0, 0, 16),
		"t3_scale":      tierRow("t3_scale", 150, 6500, 10, 4000, 0, 0, 32),
		"t4_enterprise": tierRow("t4_enterprise", 340, 18000, 8, 10000, 0, 0, 64),
	},
	"pgbouncer_pooler": {
		"t1_starter":    tierRow("t1_starter", 15, 6000, 1.5, 60, 0, 0, 2),
		"t2_standard":   tierRow("t2_standard", 35, 18000, 1.2, 110, 0, 0, 4),
		"t3_scale":      tierRow("t3_scale", 80, 50000, 1, 220, 0, 0, 8),
		"t4_enterprise": tierRow("t4_enterprise", 180, 140000, 0.8, 450, 0, 0, 16),
	},
	"redis_cache": {
		"t1_starter":    withCacheHit(tierRow("t1_starter", 25, 15000, 1.5, 10000, 15000, 8000, 4), 0.86),
		"t2_standard":   withCacheHit(tierRow("t2_standard", 70, 45000, 1.2, 30000, 45000, 24000, 16), 0.91),
		"t3_scale":      withCacheHit(tierRow("t3_scale", 170, 120000, 1, 80000, 120000, 65000, 64), 0.94),
		"t4_enterprise": withCacheHit(tierRow("t4_enterprise", 390, 300000, 0.8, 200000, 300000, 150000, 256), 0.96),
	},
	"message_queue": {
		"t1_starter":    tierRow("t1_starter", 25, 6000, 3, 5000, 12000, 12000, 8),
		"t2_standard":   tierRow("t2_standard", 65, 20000, 2.5, 15000, 40000, 40000, 32),
		"t3_scale":      tierRow("t3_scale", 150, 65000, 2, 50000, 120000, 120000, 128),
		"t4_enterprise": tierRow("t4_enterprise", 340, 180000, 1.5, 150000, 320000, 320000, 512),
	},
	"primary_db": {
		"t1_starter":    tierRow("t1_starter", 40, 700, 10, 100, 800, 350, 8),
		"t2_standard":   tierRow("t2_standard", 110, 2200, 8, 200, 2500, 1100, 32),
		"t3_scale":      tierRow("t3_scale", 260, 6000, 6, 400, 7000, 3200, 64),
		"t4_enterprise": tierRow("t4_enterprise", 620, 15000, 5, 800, 18000, 8000, 256),
	},
	"read_replica": {
		"t1_starter":    tierRow("t1_starter", 35, 1200, 9, 150, 1600, 0, 8),
		"t2_standard":   tierRow("t2_standard", 90, 3800, 7, 300, 4800, 0, 32),
		"t3_scale":      tierRow("t3_scale", 210, 10500, 5.5, 600, 13000, 0, 64),
		"t4_enterprise": tierRow("t4_enterprise", 480, 28000, 4.5, 1200, 35000, 0, 256),
	},
	"sharded_db": {
		"t1_starter":    tierRow("t1_starter", 55, 1200, 11, 150, 1500, 800, 16),
		"t2_standard":   tierRow("t2_standard", 130, 3200, 9, 350, 4000, 2200, 32),
		"t3_scale":      tierRow("t3_scale", 290, 8500, 7, 800, 10000, 5500, 128),
		"t4_enterprise": tierRow("t4_enterprise", 650, 22000, 6, 1800, 26000, 14000, 512),
	},
	"search_index": {
		"t1_starter":    tierRow("t1_starter", 35, 2500, 8, 2000, 4000, 1200, 8),
		"t2_standard":   tierRow("t2_standard", 90, 8000, 6, 6000, 12000, 3600, 32),
		"t3_scale":      tierRow("t3_scale", 210, 24000, 5, 18000, 36000, 10000, 128),
		"t4_enterprise": tierRow("t4_enterprise", 490, 70000, 4, 50000, 100000, 28000, 512),
	},
	"object_storage": {
		"t1_starter":    tierRow("t1_starter", 12, 10000, 18, 50000, 15000, 4000, 1024),
		"t2_standard":   tierRow("t2_standard", 30, 35000, 15, 150000, 50000, 12000, 4096),
		"t3_scale":      tierRow("t3_scale", 75, 120000, 12, 500000, 150000, 35000, 16384),
		"t4_enterprise": tierRow("t4_enterprise", 180, 400000, 10, 1500000, 500000, 100000, 65536),
	},
	"vector_db": {
		"t1_starter":    tierRow("t1_starter", 45, 800, 14, 1500, 2000, 400, 16),
		"t2_standard":   tierRow("t2_standard", 110, 2600, 10, 5000, 7000, 1200, 64),
		"t3_scale":      tierRow("t3_scale", 260, 8000, 8, 15000, 22000, 3500, 256),
		"t4_enterprise": tierRow("t4_enterprise", 580, 24000, 6, 45000, 65000, 10000, 1024),
	},
	"llm_router": {
		"t1_starter":    withTokenCap(tierRow("t1_starter", 40, 220, 85, 1000, 0, 0, 16), 250000),
		"t2_standard":   withTokenCap(tierRow("t2_standard", 95, 750, 65, 3000, 0, 0, 32), 900000),
		"t3_scale":      withTokenCap(tierRow("t3_scale", 220, 2200, 50, 10000, 0, 0, 64), 3000000),
		"t4_enterprise": withTokenCap(tierRow("t4_enterprise", 480, 6500, 40, 30000, 0, 0, 128), 9000000),
	},
}

func hasComponentType(componentType string) bool {
	_, ok := componentCatalog[componentType]
	return ok
}

func isValidTier(tier string) bool {
	for _, t := range tiers {
		if t == tier {
			return true
		}
	}
	return false
}

func getTierSpec(componentType, tier string) TierSpec {
	def, ok := componentCatalog[componentType]
	if !ok {
		return TierSpec{}
	}
	spec, ok := def[tier]
	if !ok {
		return def["t1_starter"]
	}
	return spec
}
