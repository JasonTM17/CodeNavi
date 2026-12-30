/**
 * TC-58 — Pure curriculum prerequisite graph, paths, selection policy, J3 gate and audit.
 * Browser-safe pure module: campaign/catalog data is passed in via parameters.
 */

import { topologicalSortKahn } from './complexity-counters.mjs';

export const ALGORITHM_WORLD_RULES = Object.freeze({
    'algo-1-foundations': Object.freeze({
        expectedLevelIds: Object.freeze(Array.from({ length: 20 }, (_, i) => String(i + 1))),
        bossIds: Object.freeze(['10', '20']),
        maxStars: 60,
    }),
    'algo-2-advanced': Object.freeze({
        expectedLevelIds: Object.freeze(Array.from({ length: 12 }, (_, i) => String(68 + i))),
        bossIds: Object.freeze(['79']),
        maxStars: 36,
    }),
});

export const J3_INTRO_STDIN_ALLOWLIST = Object.freeze(['1', '2', '3', '4']);

/**
 * Pedagogical prerequisites (recommended learning order ONLY, never hard locks).
 * Built from real `topics` and `statement.vi` of the 32 problems:
 * - array basics 1..4/5..8 first; hash-map 5 before string grouping 9;
 * - BFS/graph 3 before flood-fill 10, tree traversals 15, topo 73 and Dijkstra 74;
 * - 0/1 knapsack 4 before advanced DP variants 11, 70, 71, 72, 76;
 * - linked lists 13 -> 14; stack 12 -> queue/bracket/monotonic 18, 69; class state 17/19 -> 20/78;
 * - intervals 2 before meeting-room sweep line 75.
 */
export const PEDAGOGICAL_PREREQUISITES = Object.freeze({
    '1': [],
    '2': ['1'],
    '3': ['1'],
    '4': ['1'],
    '5': ['1'],
    '6': ['1'],
    '7': ['1'],
    '8': ['5'],
    '9': ['5'],
    '10': ['3'],
    '11': ['4'],
    '12': ['1'],
    '13': ['5'],
    '14': ['7', '13'],
    '15': ['3'],
    '16': ['15'],
    '17': ['5'],
    '18': ['12'],
    '19': ['18'],
    '20': ['9'],
    '68': ['7'],
    '69': ['12'],
    '70': ['4', '6'],
    '71': ['4', '8'],
    '72': ['4'],
    '73': ['3'],
    '74': ['3'],
    '75': ['2'],
    '76': ['4'],
    '77': ['3'],
    '78': ['19'],
    '79': ['15'],
});

export const KNOWLEDGE_GROUP_LABELS = Object.freeze({
    array: 'Mảng và xử lý dãy/chuỗi/khoảng',
    'data-structure': 'Cấu trúc dữ liệu, danh sách, cây và lớp trạng thái',
    graph: 'Đồ thị, lưới liên thông và đường đi',
    'dynamic-programming': 'Quy hoạch động và tối ưu hóa',
});

export const LEVEL_KNOWLEDGE_GROUP = Object.freeze({
    '1': 'array', '2': 'array', '5': 'array', '6': 'array', '7': 'array', '8': 'array', '68': 'array', '75': 'array',
    '9': 'data-structure', '12': 'data-structure', '13': 'data-structure', '14': 'data-structure',
    '15': 'data-structure', '16': 'data-structure', '17': 'data-structure', '18': 'data-structure',
    '19': 'data-structure', '20': 'data-structure', '69': 'data-structure', '77': 'data-structure', '78': 'data-structure', '79': 'data-structure',
    '3': 'graph', '10': 'graph', '73': 'graph', '74': 'graph',
    '4': 'dynamic-programming', '11': 'dynamic-programming', '70': 'dynamic-programming', '71': 'dynamic-programming', '72': 'dynamic-programming', '76': 'dynamic-programming',
});

function canonical(value) {
    if (value === undefined) return '"__undef__"';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

/** Directed prerequisite edges [u, v] where u is prerequisite of v. */
export function prerequisiteEdges(prereqMap) {
    const edges = [];
    for (const [id, prereqs] of Object.entries(prereqMap)) {
        for (const p of prereqs || []) edges.push([String(p), String(id)]);
    }
    return edges;
}

/** Run Kahn on a prerequisite map { id: [prereqIds] }. */
export function analyzePrerequisiteDag(nodeIds, prereqMap, options = {}) {
    const ids = nodeIds.map(String);
    const edges = [];
    const unknownPrerequisites = [];
    for (const id of ids) {
        for (const p of prereqMap[id] || []) {
            if (!ids.includes(String(p))) unknownPrerequisites.push({ levelId: id, prerequisiteId: String(p) });
            edges.push([String(p), id]);
        }
    }
    const kahn = topologicalSortKahn(ids, edges, { numericIds: options.numericIds !== false });
    return { ...kahn, unknownPrerequisites };
}

/**
 * Course selection permission vs recommended order.
 * Pedagogical prerequisites NEVER hard-lock level selection; only the campaign
 * access policy (if `subject.campaignUnlockedIds` or `level.campaignLocked` supplied) applies.
 */
export function canSelectLevel(subject = {}, level) {
    const levelId = String(typeof level === 'object' && level !== null ? level.levelId ?? level.id : level);
    if (!levelId || levelId === 'undefined') return false;
    if (subject && subject.campaignLockedIds && subject.campaignLockedIds.map(String).includes(levelId) && !subject.allowCampaignOverride) {
        return false;
    }
    if (subject && Array.isArray(subject.campaignUnlockedIds)) {
        return subject.campaignUnlockedIds.map(String).includes(levelId);
    }
    return true;
}

/**
 * Directed shortest path (BFS) on adjacency list { node: [nextNode, ...] }
 * where an edge u -> v follows a learning-flow link from prerequisite u to v.
 * Returns array of node IDs [fromId, ..., toId], or [] when unreachable.
 */
export function shortestPath(fromId, toId, adjacency) {
    const start = String(fromId);
    const goal = String(toId);
    if (start === goal) return [start];
    const getNeighbors = (u) => {
        if (adjacency instanceof Map) return adjacency.get(u) || [];
        if (typeof adjacency.getNeighbors === 'function') return adjacency.getNeighbors(u);
        return adjacency[u] || [];
    };
    const visited = new Set([start]);
    const prev = new Map();
    const queue = [start];
    for (let h = 0; h < queue.length; h++) {
        const u = queue[h];
        for (const rawV of getNeighbors(u)) {
            const v = String(rawV);
            if (visited.has(v)) continue;
            visited.add(v);
            prev.set(v, u);
            if (v === goal) {
                const path = [v];
                let cur = v;
                while (cur !== start) { cur = prev.get(cur); path.push(cur); }
                return path.reverse();
            }
            queue.push(v);
        }
    }
    return [];
}

/** Build forward learning-flow adjacency { prereqId: [dependentIds...] } from prereqMap. */
export function flowAdjacencyFromPrerequisites(prereqMap) {
    const adj = {};
    for (const id of Object.keys(prereqMap)) adj[id] = adj[id] || [];
    for (const [id, prereqs] of Object.entries(prereqMap)) {
        for (const p of prereqs) {
            const key = String(p);
            if (!adj[key]) adj[key] = [];
            adj[key].push(String(id));
        }
    }
    for (const key of Object.keys(adj)) adj[key].sort((a, b) => Number(a) - Number(b));
    return adj;
}

/**
 * Return-after-dropout path: unfinished prerequisites + target, in valid
 * prerequisite order. Completed IDs are never forced to be relearned.
 */
export function returnAfterDropoutPath(targetId, completedIds = [], prereqMap = PEDAGOGICAL_PREREQUISITES) {
    const target = String(targetId);
    const completed = new Set([...completedIds].map(String));
    if (completed.has(target)) return [];
    const needed = new Set();
    const visit = (id) => {
        const key = String(id);
        if (needed.has(key)) return;
        needed.add(key);
        for (const p of prereqMap[key] || []) visit(p);
    };
    visit(target);
    const allIds = Object.keys(prereqMap);
    const topo = analyzePrerequisiteDag(allIds, prereqMap);
    if (topo.hasCycle) return [];
    return topo.topologicalOrder.filter((id) => needed.has(id) && !completed.has(id));
}

function findCatalogEntry(level, catalogBySlug) {
    if (!catalogBySlug) return null;
    if (typeof catalogBySlug.get === 'function') return catalogBySlug.get(level.slug) || null;
    if (Array.isArray(catalogBySlug)) return catalogBySlug.find((p) => p.slug === level.slug || Number(p.problemId) === Number(level.levelId)) || null;
    return catalogBySlug[level.slug] || null;
}

/**
 * Pure J3 / C17 eligibility predicate (predicate ONLY — never enables C17).
 * Returns true ONLY for intro allowlist IDs '1','2','3','4' that exist in campaign
 * and are verified `stdin_stdout` in catalog. '74' and all other 27 return false.
 */
export function isJ3StdinStdoutAllowed(levelId, campaignLevels, catalogBySlug) {
    const id = String(levelId);
    if (!J3_INTRO_STDIN_ALLOWLIST.includes(id)) return false;
    const levels = Array.isArray(campaignLevels) ? campaignLevels : campaignLevels?.levels;
    if (!Array.isArray(levels)) return false;
    const level = levels.find((l) => String(l.levelId) === id);
    if (!level) return false;
    const entry = findCatalogEntry(level, catalogBySlug);
    return Boolean(entry && entry.mode === 'stdin_stdout' && Number(entry.problemId) === Number(id));
}

/**
 * Pure curriculum audit over dossier rows.
 * Returns { ok, failedIds, perLevel, perLevelById, cycleNodes } — never drops or
 * renames IDs in `perLevel`; fault injection on one row only fails that row's ID.
 */
export function auditCurriculum(input, options = {}) {
    const rows = Array.isArray(input) ? input : Array.isArray(input?.rows) ? input.rows : [];
    const prereqMap = {};
    for (const row of rows) {
        const id = String(row.levelId ?? '');
        prereqMap[id] = (Array.isArray(row.prerequisiteIds) ? row.prerequisiteIds : []).map(String);
    }
    if (options.prerequisiteMap) {
        for (const [k, v] of Object.entries(options.prerequisiteMap)) prereqMap[k] = [...v].map(String);
    }

    const ids = rows.map((r) => String(r.levelId ?? ''));
    const duplicateIds = ids.filter((id, i) => ids.indexOf(id) !== i);
    const knownInputsByLevel = options.knownInputsByLevel || null;

    const perLevel = rows.map((row) => {
        const id = String(row.levelId ?? '');
        const issues = [];
        if (!id) issues.push('missing_level_id');
        if (!row.example || row.example.input === undefined || row.example.expected === undefined) {
            issues.push('missing_public_example');
        }
        if (typeof row.typicalError !== 'string' || row.typicalError.trim().length < 12) {
            issues.push('missing_or_generic_typical_error');
        }
        if (typeof row.explanationQuestion !== 'string' || row.explanationQuestion.trim().length < 10) {
            issues.push('missing_explanation_question');
        }
        const nv = row.newVariant;
        if (!nv || nv.input === undefined) {
            issues.push('missing_new_variant');
        } else {
            if (row.example && canonical(nv.input) === canonical(row.example.input)) {
                issues.push('variant_equals_public_example');
            }
            if (knownInputsByLevel && knownInputsByLevel[id]) {
                const known = new Set(knownInputsByLevel[id].map(canonical));
                if (known.has(canonical(nv.input))) issues.push('variant_collides_with_existing_test_input');
            } else if (nv.verifiedDistinctFromTests !== true) {
                issues.push('variant_distinctness_not_verified');
            }
        }
        if (row.bilingual === false) issues.push('missing_bilingual_statement');
        if (row.mode !== undefined && !['stdin_stdout', 'function', 'class_sequence'].includes(row.mode)) {
            issues.push('unexpected_mode');
        }
        return { levelId: id, ok: issues.length === 0, issues };
    });

    const kahn = analyzePrerequisiteDag(ids.filter(Boolean), prereqMap, { numericIds: true });
    const cycleSet = new Set(kahn.cycleNodes.map(String));
    for (const entry of perLevel) {
        if (cycleSet.has(entry.levelId)) {
            entry.issues.push('prerequisite_cycle_member');
            entry.ok = false;
        }
    }
    for (const u of kahn.unknownPrerequisites) {
        const entry = perLevel.find((e) => e.levelId === u.levelId);
        if (entry) { entry.issues.push(`unknown_prerequisite:${u.prerequisiteId}`); entry.ok = false; }
    }

    const failedIds = [];
    for (const entry of perLevel) {
        if (!entry.ok && entry.levelId && !failedIds.includes(entry.levelId)) failedIds.push(entry.levelId);
    }
    for (const id of kahn.cycleNodes.map(String)) if (!failedIds.includes(id)) failedIds.push(id);

    return {
        ok: failedIds.length === 0,
        failedIds,
        cycleNodes: kahn.cycleNodes,
        hasCycle: kahn.hasCycle,
        perLevel,
        perLevelById: Object.fromEntries(perLevel.map((e) => [e.levelId, e])),
        checkedIds: rows.map((r) => r.levelId),
        duplicateIds: [...new Set(duplicateIds)],
    };
}
