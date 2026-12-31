// Graph-invariant validation for the System Design simulator, split out of
// simulator_validate.go so the production file stays inside the 600-LOC gate.
package sysdesign

import "fmt"

func componentLayer(componentType string) int {
	switch componentType {
	case "client_ingress":
		return 0
	case "dns_cdn", "guardrail_waf", "api_gateway", "load_balancer":
		return 1
	case "app_server", "worker_pool", "message_queue", "llm_router":
		return 2
	default:
		return 3
	}
}

func waveEffectiveReadRatio(wave TrafficWave) float64 {
	if wave.ReadRatio != nil {
		return clamp(*wave.ReadRatio, 0, 1)
	}
	if wave.WriteRatio != nil {
		return clamp(1-*wave.WriteRatio, 0, 1)
	}
	return 0.85
}

func specRequiresDurableStorage(spec *Spec) bool {
	if spec == nil {
		return false
	}
	check := func(wave TrafficWave) bool {
		readRatio := waveEffectiveReadRatio(wave)
		writeRatio := 1 - readRatio
		return readRatio+writeRatio > 0
	}
	for _, wave := range spec.PublicWaves {
		if check(wave) {
			return true
		}
	}
	for _, wave := range spec.HiddenWaves {
		if check(wave) {
			return true
		}
	}
	return false
}

func specHasSynchronousHttpTraffic(spec *Spec) bool {
	if spec == nil {
		return false
	}
	check := func(wave TrafficWave) bool {
		if !(wave.Rps > 0) {
			return false
		}
		staticRatio := 0.0
		if wave.StaticRatio != nil {
			staticRatio = clamp(*wave.StaticRatio, 0, 0.95)
		}
		return 1-staticRatio > 0
	}
	for _, wave := range spec.PublicWaves {
		if check(wave) {
			return true
		}
	}
	for _, wave := range spec.HiddenWaves {
		if check(wave) {
			return true
		}
	}
	return false
}

func hasReachableType(reachable map[string]bool, nodes []TopologyNode, targets map[string]bool) bool {
	for _, n := range nodes {
		if reachable[n.ID] && targets[n.Type] {
			return true
		}
	}
	return false
}

func reachesTypeFromStarts(starts []string, adj map[string][]string, nodeTypeByID map[string]string, targets map[string]bool) bool {
	seen := map[string]bool{}
	queue := make([]string, 0, len(starts))
	for _, id := range starts {
		if !seen[id] {
			seen[id] = true
			queue = append(queue, id)
		}
	}
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		if targets[nodeTypeByID[id]] {
			return true
		}
		for _, next := range adj[id] {
			if !seen[next] {
				seen[next] = true
				queue = append(queue, next)
			}
		}
	}
	return false
}

func validateGraphInvariants(
	spec *Spec,
	nodes []TopologyNode,
	edges []TopologyEdge,
	adj map[string][]string,
	reachable map[string]bool,
	nodeTypeByID map[string]string,
) *ValidationError {
	for i, edge := range edges {
		if !reachable[edge.From] {
			continue
		}
		fromType := nodeTypeByID[edge.From]
		toType := nodeTypeByID[edge.To]
		if componentLayer(fromType) > componentLayer(toType) {
			return vErr("INVALID_EDGE_ORDER", fmt.Sprintf("topology.edges[%d]", i),
				"Edges from client_ingress must follow ingress -> edge -> compute -> data layer order")
		}
		if fromType == "client_ingress" && edge.Kind != "sync" && edge.Kind != "static" {
			return vErr("INVALID_EDGE_ORDER", fmt.Sprintf("topology.edges[%d]", i),
				"Edges from client_ingress must be sync or static")
		}
	}

	durableTargets := map[string]bool{"primary_db": true, "sharded_db": true}
	requiresDurable := specRequiresDurableStorage(spec)
	if requiresDurable && !hasReachableType(reachable, nodes, durableTargets) {
		return vErr("MISSING_DATA_TIER_PATH", "topology.edges",
			"Read/write traffic requires a directed path from client_ingress to primary_db or sharded_db")
	}

	if specHasSynchronousHttpTraffic(spec) {
		appServerIDs := []string{}
		for _, n := range nodes {
			if reachable[n.ID] && n.Type == "app_server" {
				appServerIDs = append(appServerIDs, n.ID)
			}
		}
		if len(appServerIDs) == 0 {
			return vErr("MISSING_APP_SERVER_PATH", "topology.nodes",
				"Synchronous HTTP traffic requires a reachable app_server before the data tier")
		}
		if requiresDurable && !reachesTypeFromStarts(appServerIDs, adj, nodeTypeByID, durableTargets) {
			return vErr("MISSING_APP_SERVER_PATH", "topology.edges",
				"Synchronous HTTP traffic requires app_server on a directed path before primary_db or sharded_db")
		}
	}
	return nil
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
