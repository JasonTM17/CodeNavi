package sysdesign

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
)

func isValidFaultKind(kind string) bool {
	switch kind {
	case "az_outage", "primary_failover", "cache_flush", "bot_flood", "hot_tenant_spike",
		"token_flood", "downstream_slowdown", "node_unhealthy", "deploy_rollout":
		return true
	}
	return false
}

func validateFiniteRange(v *float64, field string, min, max float64) *ValidationError {
	if v == nil || math.IsNaN(*v) || math.IsInf(*v, 0) || *v < min || *v > max {
		return vErr("INVALID_CONFIG", field, "Expected finite number in ["+formatJSNumber(min)+", "+formatJSNumber(max)+"] at "+field)
	}
	return nil
}

func validateConfig(cfg *NodeConfig, nodeField string) *ValidationError {
	if cfg == nil {
		return nil
	}
	check := func(v *float64, key string, min, max float64) *ValidationError {
		if v == nil {
			return nil
		}
		return validateFiniteRange(v, nodeField+".config."+key, min, max)
	}
	if err := check(cfg.RateLimitRps, "rateLimitRps", 0, 1e8); err != nil {
		return err
	}
	if err := check(cfg.BotBlockRatio, "botBlockRatio", 0, 1); err != nil {
		return err
	}
	if err := check(cfg.StaticOffloadRatio, "staticOffloadRatio", 0, 1); err != nil {
		return err
	}
	if err := check(cfg.TtlSeconds, "ttlSeconds", 0, 86400*30); err != nil {
		return err
	}
	if err := check(cfg.DbPoolSize, "dbPoolSize", 1, 10000); err != nil {
		return err
	}
	if cfg.RetryPolicy != "" && cfg.RetryPolicy != "none" && cfg.RetryPolicy != "exponential_backoff" && cfg.RetryPolicy != "immediate" {
		return vErr("INVALID_CONFIG", nodeField+".config.retryPolicy", "")
	}
	if err := check(cfg.ShardCount, "shardCount", 1, 128); err != nil {
		return err
	}
	if cfg.ShardCount != nil && *cfg.ShardCount != math.Trunc(*cfg.ShardCount) {
		return vErr("INVALID_CONFIG", nodeField+".config.shardCount", "")
	}
	if cfg.ShardKeyQuality != "" && cfg.ShardKeyQuality != "balanced" && cfg.ShardKeyQuality != "poor_hot_key" {
		return vErr("INVALID_CONFIG", nodeField+".config.shardKeyQuality", "")
	}
	if err := check(cfg.MaxTokensPerReq, "maxTokensPerReq", 1, 1000000); err != nil {
		return err
	}
	if err := check(cfg.QueueMaxDepth, "queueMaxDepth", 1, 1e9); err != nil {
		return err
	}
	if err := check(cfg.BatchSize, "batchSize", 1, 10000); err != nil {
		return err
	}
	if err := check(cfg.ReadReplicaRatio, "readReplicaRatio", 0, 1); err != nil {
		return err
	}
	if err := check(cfg.ReplicaLagMs, "replicaLagMs", 0, maxReplicaLagMs); err != nil {
		return err
	}
	if err := check(cfg.CacheHitRatio, "cacheHitRatio", 0, 1); err != nil {
		return err
	}
	return nil
}

func parseSpec(raw []byte) (*Spec, *ValidationError) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign", "")
	}
	var known map[string]json.RawMessage
	if err := json.Unmarshal(raw, &known); err != nil {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign", "")
	}
	allowedKeys := map[string]bool{
		"version": true, "world": true, "worldTitle": true, "scenarioBrief": true, "sla": true,
		"allowedComponents": true, "publicWaves": true, "hiddenWaves": true, "starterTopology": true,
		"hiddenFaultSchedules": true, "faultSchedules": true,
	}
	for key := range known {
		if !allowedKeys[key] {
			return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign."+key, "")
		}
	}
	var spec Spec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign", "")
	}
	if spec.Version != 1 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_VERSION", "systemDesign.version", "")
	}
	if spec.World == "" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign.world", "")
	}
	if spec.WorldTitle == "" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign.worldTitle", "")
	}
	if spec.ScenarioBrief == "" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign.scenarioBrief", "")
	}
	if _, ok := known["sla"]; !ok {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SLA", "systemDesign.sla", "")
	}
	if err := validateFiniteRange(spec.SLA.MaxP95Ms, "systemDesign.sla.maxP95Ms", 1, 1e6); err != nil {
		return nil, err
	}
	if err := validateFiniteRange(spec.SLA.MaxErrorRate, "systemDesign.sla.maxErrorRate", 0, 1); err != nil {
		return nil, err
	}
	hardBudget := spec.SLA.HardBudgetUsd
	if hardBudget == nil {
		hardBudget = spec.SLA.MaxMonthlyCostUsd
	}
	if hardBudget != nil {
		if err := validateFiniteRange(hardBudget, "systemDesign.sla.hardBudgetUsd", 0, 1e9); err != nil {
			return nil, err
		}
	}
	if len(spec.AllowedComponents) == 0 || len(spec.AllowedComponents) > 64 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_COMPONENTS", "systemDesign.allowedComponents", "")
	}
	if len(spec.PublicWaves) == 0 || len(spec.PublicWaves) > 20 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_WAVES", "systemDesign.publicWaves", "")
	}
	if len(spec.HiddenWaves) > 50 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_WAVES", "systemDesign.hiddenWaves", "")
	}
	if len(strings.TrimSpace(string(spec.StarterTopology))) == 0 || strings.TrimSpace(string(spec.StarterTopology)) == "null" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_TOPOLOGY", "systemDesign.starterTopology", "")
	}
	if err := validateWaveFaults(spec.PublicWaves, "systemDesign.publicWaves"); err != nil {
		return nil, err
	}
	if err := validateWaveFaults(spec.HiddenWaves, "systemDesign.hiddenWaves"); err != nil {
		return nil, err
	}
	for _, group := range []struct {
		list []FaultInjection
		key  string
	}{{spec.FaultSchedules, "faultSchedules"}, {spec.HiddenFaultSchedules, "hiddenFaultSchedules"}} {
		if len(group.list) > 100 {
			return nil, vErr("INVALID_FAULT_SCHEDULES", "systemDesign."+group.key, "")
		}
		for i, f := range group.list {
			if !isValidFaultKind(f.Kind) {
				return nil, vErr("INVALID_FAULT_KIND", fmt.Sprintf("systemDesign.%s[%d].kind", group.key, i), "")
			}
			if f.TargetType != "" && !hasComponentType(f.TargetType) {
				return nil, vErr("INVALID_FAULT_TARGET", fmt.Sprintf("systemDesign.%s[%d].targetType", group.key, i), "")
			}
		}
	}
	return &spec, nil
}

func validateWaveFaults(waves []TrafficWave, prefix string) *ValidationError {
	check := func(f *FaultInjection, field string) *ValidationError {
		if f == nil {
			return nil
		}
		if !isValidFaultKind(f.Kind) {
			return vErr("INVALID_FAULT_KIND", field+".kind", "")
		}
		if f.TargetType != "" && !hasComponentType(f.TargetType) {
			return vErr("INVALID_FAULT_TARGET", field+".targetType", "")
		}
		return nil
	}
	for i, wave := range waves {
		field := fmt.Sprintf("%s[%d]", prefix, i)
		if err := check(wave.Fault, field+".fault"); err != nil {
			return err
		}
		for j := range wave.FaultSchedule {
			if err := check(&wave.FaultSchedule[j], fmt.Sprintf("%s.faultSchedule[%d]", field, j)); err != nil {
				return err
			}
		}
	}
	return nil
}

func extractAllowedComponentTypes(raw []json.RawMessage) map[string]bool {
	if len(raw) == 0 {
		out := map[string]bool{}
		for k := range componentCatalog {
			out[k] = true
		}
		return out
	}
	set := map[string]bool{}
	for _, entry := range raw {
		trimmed := strings.TrimSpace(string(entry))
		if strings.HasPrefix(trimmed, "\"") {
			var s string
			if json.Unmarshal(entry, &s) == nil && hasComponentType(s) {
				set[s] = true
			}
			continue
		}
		var obj struct {
			Type string `json:"type"`
			ID   string `json:"id"`
			Kind string `json:"kind"`
		}
		if json.Unmarshal(entry, &obj) == nil {
			t := obj.Type
			if t == "" {
				t = obj.Kind
			}
			if t == "" {
				t = obj.ID
			}
			if hasComponentType(t) {
				set[t] = true
			}
		}
	}
	return set
}

func validateTopology(topologyJSON string, spec *Spec) (*Topology, *ValidationError) {
	if strings.TrimSpace(topologyJSON) == "" || len(topologyJSON) > 262144 {
		return nil, vErr("INVALID_TOPOLOGY_JSON", "source", "Topology JSON must be non-empty and <= 256 KiB")
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(topologyJSON), &raw); err != nil {
		return nil, vErr("INVALID_TOPOLOGY_JSON", "source", "Malformed topology JSON")
	}
	if raw == nil {
		return nil, vErr("INVALID_TOPOLOGY_JSON", "topology", "Topology must be a JSON object")
	}
	for key := range raw {
		if key != "nodes" && key != "edges" {
			return nil, vErr("INVALID_TOPOLOGY_SCHEMA", "topology."+key, "Unexpected topology key "+key)
		}
	}
	nodesRaw, hasNodes := raw["nodes"]
	edgesRaw, hasEdges := raw["edges"]
	if !hasNodes || !hasEdges {
		return nil, vErr("INVALID_TOPOLOGY_SCHEMA", "topology", "Topology requires nodes and edges arrays")
	}
	var rawNodes []json.RawMessage
	var rawEdges []json.RawMessage
	if json.Unmarshal(nodesRaw, &rawNodes) != nil || json.Unmarshal(edgesRaw, &rawEdges) != nil {
		return nil, vErr("INVALID_TOPOLOGY_SCHEMA", "topology", "Topology requires nodes and edges arrays")
	}
	if len(rawNodes) < 1 || len(rawNodes) > maxTopologyNodes {
		return nil, vErr("NODE_LIMIT_EXCEEDED", "topology.nodes", "Node count must be between 1 and 40")
	}
	if len(rawEdges) > maxTopologyEdges {
		return nil, vErr("EDGE_LIMIT_EXCEEDED", "topology.edges", "Edge count must be <= 80")
	}
	allowed := extractAllowedComponentTypes(spec.AllowedComponents)
	nodeIDs := map[string]bool{}
	nodes := make([]TopologyNode, 0, len(rawNodes))
	for i, rawNode := range rawNodes {
		nf := fmt.Sprintf("topology.nodes[%d]", i)
		var node map[string]json.RawMessage
		if json.Unmarshal(rawNode, &node) != nil || node == nil {
			return nil, vErr("INVALID_NODE", nf, "")
		}
		for key := range node {
			if key != "id" && key != "type" && key != "tier" && key != "replicas" && key != "config" {
				return nil, vErr("INVALID_NODE", nf+"."+key, "")
			}
		}
		var id string
		if rawID, ok := node["id"]; !ok || json.Unmarshal(rawID, &id) != nil || !validIdent(id) {
			return nil, vErr("INVALID_NODE_ID", nf+".id", "")
		}
		if nodeIDs[id] {
			return nil, vErr("DUPLICATE_NODE_ID", nf+".id", "")
		}
		nodeIDs[id] = true
		var typ string
		if rawType, ok := node["type"]; !ok || json.Unmarshal(rawType, &typ) != nil || !hasComponentType(typ) {
			return nil, vErr("UNKNOWN_COMPONENT", nf+".type", "")
		}
		if !allowed[typ] {
			return nil, vErr("DISALLOWED_COMPONENT", nf+".type", "Component "+typ+" is not allowed in this scenario")
		}
		tier := "t1_starter"
		if rawTier, ok := node["tier"]; ok {
			if json.Unmarshal(rawTier, &tier) != nil || !isValidTier(tier) {
				return nil, vErr("INVALID_TIER", nf+".tier", "")
			}
		}
		replicas := 1
		if rawReplicas, ok := node["replicas"]; ok {
			var rf float64
			if json.Unmarshal(rawReplicas, &rf) != nil || rf != math.Trunc(rf) || rf < 1 || rf > maxNodeReplicas {
				return nil, vErr("INVALID_REPLICAS", nf+".replicas", "")
			}
			replicas = int(rf)
		}
		var cfg *NodeConfig
		if rawConfig, ok := node["config"]; ok {
			if strings.TrimSpace(string(rawConfig)) != "null" {
				var knownCfg map[string]json.RawMessage
				if json.Unmarshal(rawConfig, &knownCfg) != nil || knownCfg == nil {
					return nil, vErr("INVALID_CONFIG", nf+".config", "")
				}
				allowedCfg := map[string]bool{
					"rateLimitRps": true, "botBlockRatio": true, "staticOffloadRatio": true, "ttlSeconds": true,
					"singleflightLock": true, "dbPoolSize": true, "retryPolicy": true, "circuitBreaker": true,
					"standbyMultiAz": true, "shardCount": true, "shardKeyQuality": true, "semanticCache": true,
					"tieredRouting": true, "maxTokensPerReq": true, "queueMaxDepth": true, "batchSize": true,
					"readReplicaRatio": true, "replicaLagMs": true, "cacheHitRatio": true,
				}
				for key := range knownCfg {
					if !allowedCfg[key] {
						return nil, vErr("INVALID_CONFIG", nf+".config."+key, "Unknown config key "+key)
					}
				}
				cfg = &NodeConfig{}
				if err := json.Unmarshal(rawConfig, cfg); err != nil {
					return nil, vErr("INVALID_CONFIG", nf+".config", "")
				}
				if rawBool, ok := knownCfg["singleflightLock"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.singleflightLock", "")
					}
					cfg.SingleflightLock = b
				}
				if rawBool, ok := knownCfg["circuitBreaker"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.circuitBreaker", "")
					}
					cfg.CircuitBreaker = b
				}
				if rawBool, ok := knownCfg["standbyMultiAz"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.standbyMultiAz", "")
					}
					cfg.StandbyMultiAz = b
				}
				if rawBool, ok := knownCfg["semanticCache"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.semanticCache", "")
					}
					cfg.SemanticCache = b
				}
				if rawBool, ok := knownCfg["tieredRouting"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.tieredRouting", "")
					}
					cfg.TieredRouting = b
				}
				if err := validateConfig(cfg, nf); err != nil {
					return nil, err
				}
			}
		}
		nodes = append(nodes, TopologyNode{ID: id, Type: typ, Tier: tier, Replicas: replicas, Config: cfg})
	}
	adj := map[string][]string{}
	indegree := map[string]int{}
	for _, n := range nodes {
		adj[n.ID] = nil
		indegree[n.ID] = 0
	}
	edgeKeys := map[string]bool{}
	edges := make([]TopologyEdge, 0, len(rawEdges))
	for i, rawEdge := range rawEdges {
		ef := fmt.Sprintf("topology.edges[%d]", i)
		var edge map[string]json.RawMessage
		if json.Unmarshal(rawEdge, &edge) != nil || edge == nil {
			return nil, vErr("INVALID_EDGE", ef, "")
		}
		for key := range edge {
			if key != "from" && key != "to" && key != "kind" && key != "weight" {
				return nil, vErr("INVALID_EDGE", ef+"."+key, "")
			}
		}
		var from, to string
		if rawFrom, ok := edge["from"]; !ok || json.Unmarshal(rawFrom, &from) != nil || !nodeIDs[from] {
			return nil, vErr("INVALID_EDGE_ENDPOINT", ef+".from", "")
		}
		if rawTo, ok := edge["to"]; !ok || json.Unmarshal(rawTo, &to) != nil || !nodeIDs[to] {
			return nil, vErr("INVALID_EDGE_ENDPOINT", ef+".to", "")
		}
		if from == to {
			return nil, vErr("SELF_LOOP_FORBIDDEN", ef, "")
		}
		kind := "sync"
		if rawKind, ok := edge["kind"]; ok {
			if json.Unmarshal(rawKind, &kind) != nil {
				return nil, vErr("INVALID_EDGE_KIND", ef+".kind", "")
			}
		}
		switch kind {
		case "sync", "async", "read", "write", "static", "fallback":
		default:
			return nil, vErr("INVALID_EDGE_KIND", ef+".kind", "")
		}
		var weight *float64
		if rawWeight, ok := edge["weight"]; ok {
			var w float64
			if json.Unmarshal(rawWeight, &w) != nil || math.IsNaN(w) || w < 0.01 || w > 100 {
				return nil, vErr("INVALID_CONFIG", ef+".weight", "")
			}
			weight = &w
		}
		sig := from + "->" + to + ":" + kind
		if edgeKeys[sig] {
			return nil, vErr("DUPLICATE_EDGE", ef, "")
		}
		edgeKeys[sig] = true
		edges = append(edges, TopologyEdge{From: from, To: to, Kind: kind, Weight: weight})
		adj[from] = append(adj[from], to)
		indegree[to]++
	}
	// Cycle check via Kahn's algorithm.
	queue := []string{}
	for _, n := range nodes {
		if indegree[n.ID] == 0 {
			queue = append(queue, n.ID)
		}
	}
	visited := 0
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		visited++
		for _, next := range adj[cur] {
			indegree[next]--
			if indegree[next] == 0 {
				queue = append(queue, next)
			}
		}
	}
	if visited != len(nodes) {
		return nil, vErr("TOPOLOGY_CYCLE_DETECTED", "topology.edges", "Topology graph must be a DAG")
	}
	ingress := []string{}
	nodeTypeByID := map[string]string{}
	for _, n := range nodes {
		nodeTypeByID[n.ID] = n.Type
		if n.Type == "client_ingress" {
			ingress = append(ingress, n.ID)
		}
	}
	if len(ingress) == 0 {
		return nil, vErr("MISSING_INGRESS", "topology.nodes", "Topology must include at least one client_ingress node")
	}
	reachable := map[string]bool{}
	bfs := append([]string{}, ingress...)
	for _, id := range bfs {
		reachable[id] = true
	}
	for len(bfs) > 0 {
		cur := bfs[0]
		bfs = bfs[1:]
		for _, next := range adj[cur] {
			if !reachable[next] {
				reachable[next] = true
				bfs = append(bfs, next)
			}
		}
	}
	hasService := false
	for id := range reachable {
		t := nodeTypeByID[id]
		if t == "app_server" || t == "worker_pool" || t == "llm_router" {
			hasService = true
			break
		}
	}
	if !hasService {
		return nil, vErr("NO_SERVICE_REACHABILITY", "topology.edges", "client_ingress must have a directed path to at least one service node (app_server, worker_pool, or llm_router)")
	}
	return &Topology{Nodes: nodes, Edges: edges}, nil
}

func validIdent(id string) bool {
	if len(id) < 1 || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-'
		if !ok {
			return false
		}
	}
	return true
}
