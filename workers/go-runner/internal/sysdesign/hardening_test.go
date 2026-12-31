package sysdesign

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

func hardeningSpecJSON(t *testing.T, wave map[string]any, overrides map[string]any) []byte {
	t.Helper()
	spec := map[string]any{
		"version":           1,
		"world":             "hardening-test",
		"worldTitle":        "Hardening Test",
		"scenarioBrief":     "Graph and parity invariants.",
		"sla":               map[string]any{"maxP95Ms": 500, "maxErrorRate": 0.99, "hardBudgetUsd": 50000, "silverBudgetUsd": 40000, "goldBudgetUsd": 35000},
		"allowedComponents": sortedComponentTypes(),
		"publicWaves":       []any{wave},
		"hiddenWaves":       []any{},
		"starterTopology":   map[string]any{"nodes": []any{}, "edges": []any{}},
	}
	for k, v := range overrides {
		spec[k] = v
	}
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatalf("marshal hardening spec: %v", err)
	}
	return raw
}

func hardeningTopo(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal hardening topology: %v", err)
	}
	return string(raw)
}

func hardeningFailoverSpec(t *testing.T) []byte {
	t.Helper()
	return hardeningSpecJSON(t, map[string]any{
		"id": "hardening-failover", "visibility": "public", "durationTicks": 5, "rps": 500, "readRatio": 0.9,
		"fault": map[string]any{"kind": "az_outage", "startTick": 1, "endTick": 3},
	}, map[string]any{
		"sla": map[string]any{"maxP95Ms": 140, "maxErrorRate": 0.02, "hardBudgetUsd": 500, "silverBudgetUsd": 400, "goldBudgetUsd": 350},
	})
}

func TestC02PublishedSystemDesignProblemsRejectNoDatabaseAttacks(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..")
	contentDir := filepath.Join(root, "content", "problems", "system-design")
	entries, err := os.ReadDir(contentDir)
	if err != nil {
		t.Fatalf("read system-design content dir: %v", err)
	}
	slugs := []string{}
	for _, entry := range entries {
		if entry.IsDir() && len(entry.Name()) >= 3 && entry.Name()[2] == '-' {
			if _, err := os.Stat(filepath.Join(contentDir, entry.Name(), "problem.json")); err == nil {
				slugs = append(slugs, entry.Name())
			}
		}
	}
	sort.Strings(slugs)
	if len(slugs) != 20 {
		t.Fatalf("expected 20 published system-design problems, got %d", len(slugs))
	}

	workerOnly := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "worker", "type": "worker_pool", "tier": "t1_starter", "replicas": 1},
		},
		"edges": []any{map[string]any{"from": "ingress", "to": "worker"}},
	})
	acceptedNoDB := 0
	acceptedWorkerOnly := 0
	referencesWithThreeStars := 0

	for _, slug := range slugs {
		raw, err := os.ReadFile(filepath.Join(contentDir, slug, "problem.json"))
		if err != nil {
			t.Fatalf("%s: read manifest: %v", slug, err)
		}
		var problem phase52Problem
		if err := json.Unmarshal(raw, &problem); err != nil {
			t.Fatalf("%s: parse manifest: %v", slug, err)
		}
		specRaw := []byte(problem.SystemDesign)
		ref := problem.ReferenceSolutions["sysdesign_sim"]

		refRes := mustSimulate(t, specRaw, ref, "submit")
		if refRes.Verdict == "AC" && refRes.Stars == 3 {
			referencesWithThreeStars++
		} else {
			t.Errorf("%s: reference expected AC 3 stars, got %s/%d ($%v, %s)", slug, refRes.Verdict, refRes.Stars, refRes.MonthlyCostUsd, refRes.ReasonCode)
		}

		var topology map[string]any
		if err := json.Unmarshal([]byte(ref), &topology); err != nil {
			t.Fatalf("%s: parse reference topology: %v", slug, err)
		}
		rawNodes, _ := topology["nodes"].([]any)
		rawEdges, _ := topology["edges"].([]any)
		keptNodes := []any{}
		keptIDs := map[string]bool{}
		for _, rawNode := range rawNodes {
			node, _ := rawNode.(map[string]any)
			nodeType, _ := node["type"].(string)
			if nodeType == "primary_db" || nodeType == "sharded_db" {
				continue
			}
			id, _ := node["id"].(string)
			keptIDs[id] = true
			keptNodes = append(keptNodes, node)
		}
		keptEdges := []any{}
		for _, rawEdge := range rawEdges {
			edge, _ := rawEdge.(map[string]any)
			from, _ := edge["from"].(string)
			to, _ := edge["to"].(string)
			if keptIDs[from] && keptIDs[to] {
				keptEdges = append(keptEdges, edge)
			}
		}
		noDB := hardeningTopo(t, map[string]any{"nodes": keptNodes, "edges": keptEdges})
		noDBRes := mustSimulate(t, specRaw, noDB, "submit")
		if noDBRes.Verdict == "AC" {
			acceptedNoDB++
			t.Errorf("%s: no-database topology must not be accepted (got AC, $%v)", slug, noDBRes.MonthlyCostUsd)
		}
		if noDBRes.ReasonCode != "MISSING_DATA_TIER_PATH" {
			t.Errorf("%s: no-database topology expected MISSING_DATA_TIER_PATH, got %s/%s", slug, noDBRes.Verdict, noDBRes.ReasonCode)
		}

		workerRes := mustSimulate(t, specRaw, workerOnly, "submit")
		if workerRes.Verdict == "AC" {
			acceptedWorkerOnly++
			t.Errorf("%s: client_ingress -> worker_pool must not be accepted", slug)
		}
		if workerRes.Verdict != "CE" {
			t.Errorf("%s: client_ingress -> worker_pool expected CE, got %s/%s", slug, workerRes.Verdict, workerRes.ReasonCode)
		}
	}
	if referencesWithThreeStars != 20 {
		t.Errorf("expected 20/20 references 3-star AC, got %d", referencesWithThreeStars)
	}
	if acceptedNoDB != 0 || acceptedWorkerOnly != 0 {
		t.Errorf("expected 0/20 accepted no-db/worker-only attacks, got noDB=%d workerOnly=%d", acceptedNoDB, acceptedWorkerOnly)
	}
}

func TestC02GraphInvariantsEdgeOrderAppServerDurableRoute(t *testing.T) {
	specRaw := hardeningSpecJSON(t, map[string]any{
		"id": "hardening-db", "visibility": "public", "durationTicks": 3, "rps": 200, "readRatio": 0.9,
	}, map[string]any{
		"sla": map[string]any{"maxP95Ms": 500, "maxErrorRate": 0.05, "hardBudgetUsd": 900, "silverBudgetUsd": 700, "goldBudgetUsd": 600},
	})

	missingDB := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
		},
		"edges": []any{map[string]any{"from": "ingress", "to": "app"}},
	})
	if res := mustSimulate(t, specRaw, missingDB, "submit"); res.Verdict != "CE" || res.ReasonCode != "MISSING_DATA_TIER_PATH" {
		t.Fatalf("missing durable data tier expected CE/MISSING_DATA_TIER_PATH, got %s/%s", res.Verdict, res.ReasonCode)
	}

	workerToDB := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "worker", "type": "worker_pool", "tier": "t2_standard", "replicas": 1},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "worker"},
			map[string]any{"from": "worker", "to": "db"},
		},
	})
	if res := mustSimulate(t, specRaw, workerToDB, "submit"); res.Verdict != "CE" || res.ReasonCode != "MISSING_APP_SERVER_PATH" {
		t.Fatalf("worker-to-db without app_server expected CE/MISSING_APP_SERVER_PATH, got %s/%s", res.Verdict, res.ReasonCode)
	}

	appBypassed := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "ingress", "to": "db"},
		},
	})
	if res := mustSimulate(t, specRaw, appBypassed, "submit"); res.Verdict != "CE" || res.ReasonCode != "MISSING_APP_SERVER_PATH" {
		t.Fatalf("app_server bypassed before db expected CE/MISSING_APP_SERVER_PATH, got %s/%s", res.Verdict, res.ReasonCode)
	}

	valid := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1, "config": map[string]any{"standbyMultiAz": true}},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	if res := mustSimulate(t, specRaw, valid, "submit"); res.Verdict == "CE" {
		t.Fatalf("valid ingress->app_server->primary_db topology unexpectedly rejected: %s", res.ReasonCode)
	}

	backwardsEdge := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "lb", "type": "load_balancer", "tier": "t2_standard", "replicas": 1},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
			map[string]any{"id": "cdn", "type": "dns_cdn", "tier": "t1_starter", "replicas": 1},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "lb"},
			map[string]any{"from": "lb", "to": "app"},
			map[string]any{"from": "app", "to": "cdn"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	if res := mustSimulate(t, specRaw, backwardsEdge, "submit"); res.Verdict != "CE" || res.ReasonCode != "INVALID_EDGE_ORDER" {
		t.Fatalf("backwards edge expected CE/INVALID_EDGE_ORDER, got %s/%s", res.Verdict, res.ReasonCode)
	}

	ingressReadEdge := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app", "kind": "read"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	if res := mustSimulate(t, specRaw, ingressReadEdge, "submit"); res.Verdict != "CE" || res.ReasonCode != "INVALID_EDGE_ORDER" {
		t.Fatalf("read edge from ingress expected CE/INVALID_EDGE_ORDER, got %s/%s", res.Verdict, res.ReasonCode)
	}
}

func TestC02FallbackRequiresSeparatelyPaidStandby(t *testing.T) {
	specRaw := hardeningFailoverSpec(t)
	freeFallback := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t1_starter", "replicas": 5, "config": map[string]any{"dbPoolSize": 20}},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t1_starter", "replicas": 1, "config": map[string]any{"standbyMultiAz": false}},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
			map[string]any{"from": "app", "to": "db", "kind": "fallback"},
		},
	})
	res := mustSimulate(t, specRaw, freeFallback, "submit")
	if res.Verdict != "WA" || res.ReasonCode != "SPOF_DURING_FAILOVER" {
		t.Fatalf("fallback targeting the only db node must not grant free standby; got %s/%s", res.Verdict, res.ReasonCode)
	}

	paidFallback := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t1_starter", "replicas": 5, "config": map[string]any{"dbPoolSize": 20}},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t1_starter", "replicas": 1, "config": map[string]any{"standbyMultiAz": false}},
			map[string]any{"id": "db2", "type": "primary_db", "tier": "t1_starter", "replicas": 1, "config": map[string]any{"standbyMultiAz": false}},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
			map[string]any{"from": "app", "to": "db2", "kind": "fallback"},
		},
	})
	res = mustSimulate(t, specRaw, paidFallback, "submit")
	if res.Verdict != "AC" {
		t.Fatalf("paid fallback standby node should survive failover, got %s/%s ($%v)", res.Verdict, res.ReasonCode, res.MonthlyCostUsd)
	}
}

func TestC02ConfigCapsBoundaries(t *testing.T) {
	specRaw := hardeningSpecJSON(t, map[string]any{
		"id": "hardening-caps", "visibility": "public", "durationTicks": 3, "rps": 200, "readRatio": 0.9, "staticRatio": 0.1,
	}, map[string]any{
		"sla": map[string]any{"maxP95Ms": 500, "maxErrorRate": 0.05, "hardBudgetUsd": 900, "silverBudgetUsd": 700, "goldBudgetUsd": 600},
	})
	topology := func(extraNodes []any, extraEdges []any) string {
		nodes := []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1, "config": map[string]any{"standbyMultiAz": true}},
		}
		nodes = append(nodes, extraNodes...)
		edges := []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
		}
		edges = append(edges, extraEdges...)
		return hardeningTopo(t, map[string]any{"nodes": nodes, "edges": edges})
	}

	cases := []struct {
		name      string
		node      map[string]any
		edges     []any
		overCap   float64
		atCap     float64
		configKey string
	}{
		{
			name:      "staticOffloadRatio",
			node:      map[string]any{"id": "cdn", "type": "dns_cdn", "tier": "t1_starter", "replicas": 1},
			edges:     []any{map[string]any{"from": "ingress", "to": "cdn"}, map[string]any{"from": "cdn", "to": "app"}},
			overCap:   1.0,
			atCap:     0.95,
			configKey: "staticOffloadRatio",
		},
		{
			name:      "botBlockRatio",
			node:      map[string]any{"id": "waf", "type": "guardrail_waf", "tier": "t1_starter", "replicas": 1},
			edges:     []any{map[string]any{"from": "ingress", "to": "waf"}, map[string]any{"from": "waf", "to": "app"}},
			overCap:   1.0,
			atCap:     0.95,
			configKey: "botBlockRatio",
		},
		{
			name:      "cacheHitRatio",
			node:      map[string]any{"id": "cache", "type": "redis_cache", "tier": "t1_starter", "replicas": 1},
			edges:     []any{map[string]any{"from": "app", "to": "cache"}},
			overCap:   1.0,
			atCap:     0.96,
			configKey: "cacheHitRatio",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			overNode := map[string]any{}
			for k, v := range tc.node {
				overNode[k] = v
			}
			overNode["config"] = map[string]any{tc.configKey: tc.overCap}
			overRes := mustSimulate(t, specRaw, topology([]any{overNode}, tc.edges), "submit")
			if overRes.Verdict != "CE" || overRes.ReasonCode != "INVALID_CONFIG" {
				t.Fatalf("%s above cap expected CE/INVALID_CONFIG, got %s/%s", tc.name, overRes.Verdict, overRes.ReasonCode)
			}
			atNode := map[string]any{}
			for k, v := range tc.node {
				atNode[k] = v
			}
			atNode["config"] = map[string]any{tc.configKey: tc.atCap}
			atRes := mustSimulate(t, specRaw, topology([]any{atNode}, tc.edges), "submit")
			if atRes.ReasonCode == "INVALID_CONFIG" || atRes.Verdict == "CE" {
				t.Fatalf("%s at cap %v must be accepted, got %s/%s", tc.name, tc.atCap, atRes.Verdict, atRes.ReasonCode)
			}
		})
	}

	nullConfig := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2, "config": nil},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	if res := mustSimulate(t, specRaw, nullConfig, "submit"); res.Verdict != "CE" || res.ReasonCode != "INVALID_CONFIG" {
		t.Fatalf("config:null expected CE/INVALID_CONFIG, got %s/%s", res.Verdict, res.ReasonCode)
	}
}

func TestC25cZeroRpsWaveDoesNotInventDeliveredThroughput(t *testing.T) {
	specRaw := hardeningSpecJSON(t, map[string]any{
		"id": "w-zero", "visibility": "public", "durationTicks": 2, "rps": 0, "readRatio": 0.9,
	}, map[string]any{
		"sla": map[string]any{"maxP95Ms": 500, "maxErrorRate": 0.05, "hardBudgetUsd": 900, "silverBudgetUsd": 700, "goldBudgetUsd": 600},
	})
	topo := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "app", "type": "app_server", "tier": "t2_standard", "replicas": 2},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t2_standard", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	res := mustSimulate(t, specRaw, topo, "submit")
	summary := res.SystemDesignPreview.Summary
	if summary.ThroughputRps != 0 || summary.ErrorRate != 0 || summary.DroppedRps != 0 || summary.Availability != 1 {
		t.Fatalf("zero-rps summary must stay 0 throughput/error/dropped and 1 availability, got %+v", summary)
	}
}

func TestC05ParityGatewayShedAndLoadBalancerPeakRps(t *testing.T) {
	// Load balancer must record pre-drop demand (20000 RPS) rather than post-drop capacity (6000 RPS).
	lbSpec := hardeningSpecJSON(t, map[string]any{
		"id": "w-lb", "visibility": "public", "durationTicks": 2, "rps": 20000, "readRatio": 0.5, "staticRatio": 0.5,
	}, nil)
	lbTopo := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "gw", "type": "api_gateway", "tier": "t4_enterprise", "replicas": 1},
			map[string]any{"id": "lb", "type": "load_balancer", "tier": "t1_starter", "replicas": 1},
			map[string]any{"id": "app", "type": "app_server", "tier": "t1_starter", "replicas": 1},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t1_starter", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "gw"},
			map[string]any{"from": "gw", "to": "lb"},
			map[string]any{"from": "lb", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	lbRes := mustSimulate(t, lbSpec, lbTopo, "submit")
	var lbLoad *NodeLoad
	for i := range lbRes.SystemDesignPreview.NodeLoad {
		if lbRes.SystemDesignPreview.NodeLoad[i].NodeID == "lb" {
			lbLoad = &lbRes.SystemDesignPreview.NodeLoad[i]
		}
	}
	if lbLoad == nil {
		t.Fatal("lb node load missing")
	}
	if lbLoad.PeakRps != 20000 || lbLoad.CapacityRps != 6000 || lbLoad.DroppedRpsTotal != 28000 {
		t.Fatalf("lb parity mismatch: peak=%v capacity=%v dropped=%v", lbLoad.PeakRps, lbLoad.CapacityRps, lbLoad.DroppedRpsTotal)
	}
	if lbRes.SystemDesignPreview.Summary.ErrorRate != 0.968 {
		t.Fatalf("lb scenario errorRate parity mismatch: got %v want 0.968", lbRes.SystemDesignPreview.Summary.ErrorRate)
	}

	// Gateway shedding counts originStaticLeak in the legitimate share even with zero dynamic traffic.
	staticSpec := hardeningSpecJSON(t, map[string]any{
		"id": "w-static", "visibility": "public", "durationTicks": 1, "rps": 10000, "readRatio": 1.0, "staticRatio": 1.0,
	}, nil)
	staticTopo := hardeningTopo(t, map[string]any{
		"nodes": []any{
			map[string]any{"id": "ingress", "type": "client_ingress"},
			map[string]any{"id": "gw", "type": "api_gateway", "tier": "t1_starter", "replicas": 1},
			map[string]any{"id": "app", "type": "app_server", "tier": "t4_enterprise", "replicas": 1},
			map[string]any{"id": "db", "type": "primary_db", "tier": "t1_starter", "replicas": 1},
		},
		"edges": []any{
			map[string]any{"from": "ingress", "to": "gw"},
			map[string]any{"from": "gw", "to": "app"},
			map[string]any{"from": "app", "to": "db"},
		},
	})
	staticRes := mustSimulate(t, staticSpec, staticTopo, "submit")
	if staticRes.SystemDesignPreview.Summary.ErrorRate != 0.93 {
		t.Fatalf("gateway static-leak errorRate parity mismatch: got %v want 0.93", staticRes.SystemDesignPreview.Summary.ErrorRate)
	}
	if staticRes.NodeStats["gw"].DroppedRpsTotal != 7000 || staticRes.NodeStats["db"].PeakRps != 3000 {
		t.Fatalf("gateway static-leak node parity mismatch: gw=%+v db=%+v", staticRes.NodeStats["gw"], staticRes.NodeStats["db"])
	}
}
