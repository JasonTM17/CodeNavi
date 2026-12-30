/**
 * Pure browser-safe teaching flow model for Phase 64 / Strategy (CartPricer).
 *
 * No Node builtins, no DOM, no environment globals, no component imports.
 * State transitions are immutable and return serializable plain objects.
 */

export const STRATEGY_TEACHING_STEPS = Object.freeze([
    'cart-setup',
    'policy-swap-on-same-cart',
    'pattern-naming',
]);

export const STRATEGY_POLICY_CATALOG = Object.freeze([
    Object.freeze({ policyId: 'regular', className: 'RegularPricing', ruleVi: 'Giá thường: unitCents * qty, không giảm.' }),
    Object.freeze({ policyId: 'bulk', className: 'BulkDiscountPricing', ruleVi: 'Giảm 15% khi qty >= 10, ngược lại giá thường.' }),
    Object.freeze({ policyId: 'vip', className: 'VipTierPricing', ruleVi: 'Giảm 20% (hệ số 80/100) cho mọi số lượng.' }),
]);

const KNOWN_POLICY_IDS = new Set(STRATEGY_POLICY_CATALOG.map((p) => p.policyId));

function cloneSession(session) {
    return {
        ...session,
        completedSteps: [...session.completedSteps],
        history: session.history.map((entry) => ({ ...entry })),
    };
}

export function createStrategyTeachingSession(options = {}) {
    const cartId = typeof options.cartId === 'string' && options.cartId.length ? options.cartId : 'cart-1';
    const initialPolicyId = typeof options.initialPolicyId === 'string' && options.initialPolicyId.length
        ? options.initialPolicyId
        : 'regular';
    return {
        cartId,
        stepIndex: 0,
        currentStep: STRATEGY_TEACHING_STEPS[0],
        completedSteps: [],
        patternNameVisible: false,
        patternName: null,
        activePolicyId: initialPolicyId,
        policySwapCount: 0,
        history: [
            {
                event: 'session-created',
                cartId,
                activePolicyId: initialPolicyId,
                step: 'cart-setup',
                patternNameVisible: false,
            },
        ],
    };
}

function failure(state, code, reasonVi) {
    return { ok: false, code, reasonVi, state: cloneSession(state) };
}

export function completeCartSetup(session) {
    if (session.currentStep !== 'cart-setup') {
        return failure(session, 'CART_SETUP_ALREADY_DONE_OR_OUT_OF_ORDER', 'Bước dựng giỏ hàng chỉ hoàn tất khi đang ở cart-setup.');
    }
    const next = cloneSession(session);
    next.stepIndex = 1;
    next.currentStep = STRATEGY_TEACHING_STEPS[1];
    next.completedSteps.push('cart-setup');
    next.history.push({
        event: 'cart-setup-completed',
        cartId: next.cartId,
        activePolicyId: next.activePolicyId,
        step: next.currentStep,
        patternNameVisible: next.patternNameVisible,
    });
    return { ok: true, code: 'CART_SETUP_COMPLETED', state: next };
}

export function swapTeachingPolicy(session, policyId) {
    if (session.stepIndex < 1) {
        return failure(session, 'CART_SETUP_REQUIRED_BEFORE_SWAP', 'Phải dựng giỏ hàng trước khi tráo chính sách giá.');
    }
    if (typeof policyId !== 'string' || !policyId.trim()) {
        return failure(session, 'INVALID_POLICY_ID', 'Định danh chính sách giá phải là chuỗi khác rỗng.');
    }
    const previousPolicyId = session.activePolicyId;
    const next = cloneSession(session);
    // Cart identity is deliberately preserved: only the injected policy reference changes.
    next.activePolicyId = policyId;
    next.policySwapCount += 1;
    next.history.push({
        event: 'policy-swapped-on-same-cart',
        cartId: next.cartId,
        fromPolicyId: previousPolicyId,
        toPolicyId: policyId,
        step: next.currentStep,
        patternNameVisible: next.patternNameVisible,
    });
    return {
        ok: true,
        code: 'POLICY_SWAPPED_ON_SAME_CART',
        policyChanged: previousPolicyId !== policyId,
        cartIdentityUnchanged: next.cartId === session.cartId,
        state: next,
    };
}

export function completePolicySwapStep(session) {
    if (session.currentStep !== 'policy-swap-on-same-cart') {
        return failure(session, 'NOT_ON_POLICY_SWAP_STEP', 'Chỉ hoàn tất bước tráo chính sách khi đang ở policy-swap-on-same-cart.');
    }
    if (session.policySwapCount < 1) {
        return failure(
            session,
            'POLICY_SWAP_NOT_PERFORMED',
            'Học viên cần tráo ít nhất một chính sách trên cùng giỏ hàng trước khi gọi tên mẫu.',
        );
    }
    const next = cloneSession(session);
    next.stepIndex = 2;
    next.currentStep = STRATEGY_TEACHING_STEPS[2];
    if (!next.completedSteps.includes('policy-swap-on-same-cart')) {
        next.completedSteps.push('policy-swap-on-same-cart');
    }
    next.history.push({
        event: 'policy-swap-step-completed',
        cartId: next.cartId,
        activePolicyId: next.activePolicyId,
        step: next.currentStep,
        patternNameVisible: next.patternNameVisible,
    });
    return { ok: true, code: 'POLICY_SWAP_STEP_COMPLETED', state: next };
}

export function revealPatternName(session) {
    if (!session.completedSteps.includes('policy-swap-on-same-cart')) {
        return failure(
            session,
            'PATTERN_NAME_BLOCKED_BEFORE_POLICY_SWAP',
            'Chưa thể giới thiệu tên Strategy: cần hoàn tất trải nghiệm tráo chính sách trên cùng giỏ hàng trước.',
        );
    }
    const next = cloneSession(session);
    next.patternNameVisible = true;
    next.patternName = 'Strategy';
    next.history.push({
        event: 'pattern-name-revealed',
        cartId: next.cartId,
        activePolicyId: next.activePolicyId,
        step: next.currentStep,
        patternNameVisible: true,
    });
    return { ok: true, code: 'PATTERN_NAME_REVEALED', patternName: 'Strategy', state: next };
}

export function describeSeparatedConcerns() {
    return {
        cartObject: {
            role: 'CartContext',
            symbol: 'CartPricer',
            responsibilityVi: 'Giữ trạng thái giỏ và thứ tự gọi tính tổng; không chứa công thức giảm giá hay rẽ nhánh theo tier.',
            stableAcrossSwaps: true,
        },
        callSite: {
            role: 'PolicyInjectionAndDelegation',
            symbols: ['CartPricer.constructor(strategy)', 'CartPricer.setStrategy(strategy)', 'checkoutTotal -> strategy.calculate(unitCents, qty)'],
            responsibilityVi: 'Điểm tiêm chính sách (setStrategy) và điểm gọi ủy quyền duy nhất (calculate) tới hợp đồng PricingStrategy.',
        },
        interchangeablePolicies: {
            role: 'ConcreteStrategies',
            contract: 'PricingStrategy.calculate(unitCents, qty) -> integer cents',
            items: STRATEGY_POLICY_CATALOG.map((p) => ({ ...p })),
            responsibilityVi: 'Mỗi chính sách đóng gói một công thức giá độc lập và thay thế lẫn nhau qua cùng hợp đồng.',
        },
    };
}

// --- Monolithic starter branch tagging (Item 4) ---

function classifyStarterLine(text) {
    const trimmed = text.trim();
    if (!trimmed) return { tag: 'blank', policy: null, isBranchHeader: false };
    if (/^(?:export\s+)?class\s+CartPricer\b/.test(trimmed) || trimmed.startsWith('public class CartPricer')) {
        return { tag: 'stable-class-shell', policy: null, isBranchHeader: false };
    }
    if (/\bcheckoutTotal\s*\(/.test(trimmed) && !/\breturn\b/.test(trimmed) && !/^(?:if|else|elif)\b/.test(trimmed)) {
        return { tag: 'stable-method-signature', policy: null, isBranchHeader: false };
    }
    if (/^(?:else\s+if|elif|if)\b/.test(trimmed) && /\btier\b/.test(trimmed)) {
        const policy = trimmed.includes('vip') ? 'vip' : trimmed.includes('bulk') ? 'bulk' : 'unknown-tier';
        return { tag: 'varying-policy-branch', policy, isBranchHeader: true };
    }
    if (/^return\b/.test(trimmed) && trimmed.includes('unitCents') && trimmed.includes('qty') && !trimmed.includes('?')) {
        return { tag: 'stable-quantity-total', policy: null, isBranchHeader: false };
    }
    if (trimmed.startsWith('module.exports')) {
        return { tag: 'stable-export-shell', policy: null, isBranchHeader: false };
    }
    return { tag: 'stable-orchestration-shell', policy: null, isBranchHeader: false };
}

export function tagMonolithicBranches(source, runtimeId = 'javascript') {
    const rawLines = String(source).replaceAll('\r\n', '\n').split('\n');
    if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
    const lines = rawLines.map((text, index) => {
        const meta = classifyStarterLine(text);
        return { lineNumber: index + 1, text, ...meta };
    });
    const varyingPolicyLineNumbers = lines.filter((l) => l.tag === 'varying-policy-branch').map((l) => l.lineNumber);
    const branchHeaderLineNumbers = lines.filter((l) => l.isBranchHeader).map((l) => l.lineNumber);
    const stableQuantityTotalLineNumbers = lines.filter((l) => l.tag === 'stable-quantity-total').map((l) => l.lineNumber);
    const branchRanges = [];
    for (const line of lines.filter((l) => l.tag === 'varying-policy-branch')) {
        const last = branchRanges[branchRanges.length - 1];
        if (last && last.endLine + 1 === line.lineNumber) {
            last.endLine = line.lineNumber;
            last.lineNumbers.push(line.lineNumber);
            if (!last.policies.includes(line.policy)) last.policies.push(line.policy);
        } else {
            branchRanges.push({
                startLine: line.lineNumber,
                endLine: line.lineNumber,
                lineNumbers: [line.lineNumber],
                policies: [line.policy],
                tag: 'varying-policy-branch',
            });
        }
    }
    return {
        runtimeId,
        totalLines: lines.length,
        lines,
        branchRanges,
        varyingPolicyLineNumbers,
        branchHeaderLineNumbers,
        stableQuantityTotalLineNumbers,
        summary: {
            varyingBranchCount: branchHeaderLineNumbers.length,
            varyingBranchLineCount: varyingPolicyLineNumbers.length,
            stableQuantityTotalLineCount: stableQuantityTotalLineNumbers.length,
        },
    };
}

export function fnv1a32Hex(text) {
    let h = 0x811c9dc5;
    const s = String(text);
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export function compareQuantityCode(beforeSource, afterSource) {
    const a = String(beforeSource);
    const b = String(afterSource);
    return {
        hashAlgorithm: 'fnv1a-32',
        stringByteForByteEqual: a === b,
        unchanged: a === b,
        lengthBefore: a.length,
        lengthAfter: b.length,
        hashBefore: fnv1a32Hex(a),
        hashAfter: fnv1a32Hex(b),
    };
}

// --- Simple function vs Strategy rubric (Item 4) ---

export const SIMPLE_FUNCTION_RUBRIC = Object.freeze({
    summaryVi: 'Một hàm tính tiền thuần hoặc tham số hàm (function value) đã đủ khi chỉ có vài công thức thuần, ít nhu cầu tráo đổi trạng thái vòng đời phức tạp và chưa cần hợp đồng đa hình độc lập.',
    sufficientWhen: Object.freeze([
        'Số chính sách nhỏ (1–2 chính sách) và công thức thuần: chỉ phụ thuộc unitCents, qty, không giữ trạng thái nội bộ.',
        'Chọn chính sách tại một điểm gọi đơn giản (truyền hàm tính giá hoặc tra bảng map tên -> hàm), không cần vòng đời đối tượng chính sách.',
        'Không có bất biến cấu trúc bắt buộc kiểu Context tách biệt khỏi nhiều lớp chính sách có kiểm thử/vòng đời riêng.',
    ]),
    strategyJustifiedWhen: Object.freeze([
        'Cần tráo đổi thuật toán lúc chạy trên cùng đối tượng ngữ cảnh (CartPricer.setStrategy) nhiều lần và nhiều nơi gọi dùng chung đối tượng đó.',
        'Nhiều chính sách phát triển độc lập, có trạng thái/tham số cấu hình riêng hoặc vòng đời riêng, cần kiểm thử và mở rộng mà không sửa lớp giỏ.',
        'Muốn ràng buộc hợp đồng tường minh qua interface/ABC và chấm cấu trúc composition thay vì chỉ chấm đầu ra.',
    ]),
    cartExampleVi: 'Với chỉ Regular và Bulk đơn giản, checkoutWith(policies.bulk, 100, 10) trả 850 và đổi sang policies.regular trả 1000 mà không cần lớp trừu tượng PricingStrategy; khi cần nhiều chính sách có cấu hình riêng và tráo trực tiếp trên giỏ lúc chạy, Strategy giữ CartPricer sạch nhánh.',
});

export function evaluateSimpleFunctionSufficiency(context = {}) {
    const policyCount = Number.isSafeInteger(context.policyCount) ? context.policyCount : 2;
    const needsRuntimeSwap = Boolean(context.needsRuntimeSwap);
    const hasPolicyLifecycleState = Boolean(context.hasPolicyLifecycleState);
    const needsOpenClosedExtension = Boolean(context.needsOpenClosedExtension);
    const sufficient = policyCount <= 2 && !hasPolicyLifecycleState && !needsOpenClosedExtension;
    const reasonsVi = [];
    if (policyCount <= 2) reasonsVi.push(`Số chính sách ${policyCount} nằm trong ngưỡng gọn (1–2 chính sách).`);
    else reasonsVi.push(`Số chính sách ${policyCount} vượt ngưỡng gọn (1–2 chính sách), dễ sinh chuỗi rẽ nhánh dài.`);
    if (!hasPolicyLifecycleState) reasonsVi.push('Các hàm tính giá thuần, không mang trạng thái hoặc vòng đời riêng.');
    else reasonsVi.push('Chính sách có trạng thái/vòng đời riêng nên lớp Strategy bao bọc tốt hơn hàm lẻ.');
    if (needsRuntimeSwap) {
        reasonsVi.push(sufficient
            ? 'Vẫn tráo được bằng cách truyền hàm mới (function value) nếu chưa cần đối tượng chiến lược độc lập.'
            : 'Tráo lúc chạy kết hợp trạng thái/mở rộng nên ưu tiên Strategy object.');
    }
    if (needsOpenClosedExtension) reasonsVi.push('Yêu cầu thêm chính sách mà không sửa giỏ phù hợp hợp đồng Strategy rõ hơn.');
    return {
        sufficient,
        recommendedForm: sufficient ? 'plain-function-parameter' : 'strategy-pattern',
        reasonsVi,
    };
}

export const PURE_PRICING_POLICIES = Object.freeze({
    regular: (unitCents, qty) => unitCents * qty,
    bulk: (unitCents, qty) => (qty >= 10 ? Math.floor((unitCents * qty * 85) / 100) : unitCents * qty),
    vip: (unitCents, qty) => Math.floor((unitCents * qty * 80) / 100),
});

export function pureFunctionCheckoutTotal(policyOrId, unitCents, qty) {
    const fn = typeof policyOrId === 'function' ? policyOrId : PURE_PRICING_POLICIES[policyOrId];
    if (typeof fn !== 'function') throw new TypeError('Unknown pure pricing policy');
    return fn(unitCents, qty);
}

// --- Role-equivalence / graph isomorphism matcher (teaching model only) ---
//
// Honest scope: product code (packages/judge-patterns, apps/web/src) does NOT ship a
// card-graph matcher today; this pure teaching-model matcher proves role equivalence
// independent of node coordinates, array/drag order and arbitrary variable/class labels.

export const ROLE_GRAPH_MATCHER_LABEL = 'teaching-model-graph-matcher';

export const STRATEGY_ROLE_GRAPH = Object.freeze({
    nodes: Object.freeze([
        Object.freeze({ id: 'role-context', role: 'Context', kind: 'class' }),
        Object.freeze({ id: 'role-strategy', role: 'Strategy', kind: 'interface' }),
        Object.freeze({ id: 'role-concrete-1', role: 'ConcreteStrategy', kind: 'class' }),
        Object.freeze({ id: 'role-concrete-2', role: 'ConcreteStrategy', kind: 'class' }),
        Object.freeze({ id: 'role-concrete-3', role: 'ConcreteStrategy', kind: 'class' }),
    ]),
    edges: Object.freeze([
        Object.freeze({ from: 'role-context', to: 'role-strategy', kind: 'uses' }),
        Object.freeze({ from: 'role-concrete-1', to: 'role-strategy', kind: 'implements' }),
        Object.freeze({ from: 'role-concrete-2', to: 'role-strategy', kind: 'implements' }),
        Object.freeze({ from: 'role-concrete-3', to: 'role-strategy', kind: 'implements' }),
    ]),
});

function normalizeNodeKind(raw) {
    const k = String(raw || 'class').toLowerCase();
    return k === 'interface' || k === 'abstract' ? 'interface' : 'class';
}

function prepareGraph(graph) {
    const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const rawEdges = Array.isArray(graph?.edges) ? graph.edges : [];
    const nodes = rawNodes.map((n) => ({
        key: String(n.id),
        kind: normalizeNodeKind(n.kind ?? n.stereotype),
        role: n.role ? String(n.role) : null,
    }));
    const indexByKey = new Map(nodes.map((n, i) => [n.key, i]));
    // Pairwise directed edge multisets: pairSig[i][j] = sorted edge kinds from i to j.
    const pairSig = nodes.map(() => nodes.map(() => []));
    for (const e of rawEdges) {
        const a = indexByKey.get(String(e.from));
        const b = indexByKey.get(String(e.to));
        if (a === undefined || b === undefined) return null;
        pairSig[a][b].push(String(e.kind ?? e.type ?? 'uses'));
    }
    for (const row of pairSig) for (const cell of row) cell.sort();
    return { nodes, pairSig, edgeCount: rawEdges.length };
}

export function matchStrategyRoleGraph(candidateGraph, targetGraph = STRATEGY_ROLE_GRAPH) {
    const cand = prepareGraph(candidateGraph);
    const targ = prepareGraph(targetGraph);
    const base = {
        matcher: ROLE_GRAPH_MATCHER_LABEL,
        label: ROLE_GRAPH_MATCHER_LABEL,
        nodeCount: cand ? cand.nodes.length : 0,
        edgeCount: cand ? cand.edgeCount : 0,
    };
    if (!cand || !targ) {
        return { ...base, isomorphic: false, mapping: null, roles: { Context: [], Strategy: [], ConcreteStrategy: [] }, reason: 'INVALID_GRAPH_SHAPE' };
    }
    if (cand.nodes.length !== targ.nodes.length || cand.edgeCount !== targ.edgeCount) {
        return { ...base, isomorphic: false, mapping: null, roles: { Context: [], Strategy: [], ConcreteStrategy: [] }, reason: 'NODE_OR_EDGE_COUNT_MISMATCH' };
    }

    const n = cand.nodes.length;
    const candOrder = cand.nodes
        .map((node, index) => ({ node, index }))
        .sort((a, b) => {
            const countKind = (kind) => cand.nodes.filter((x) => x.kind === kind).length;
            const diff = countKind(a.node.kind) - countKind(b.node.kind);
            return diff !== 0 ? diff : a.index - b.index;
        })
        .map((x) => x.index);

    const assignedTarget = new Array(n).fill(-1);
    const usedTarget = new Array(targ.nodes.length).fill(false);
    const pairEqual = (ci, cj, ti, tj) =>
        cand.pairSig[ci][cj].length === targ.pairSig[ti][tj].length
        && cand.pairSig[ci][cj].every((v, idx) => v === targ.pairSig[ti][tj][idx]);

    function search(depth) {
        if (depth === n) return true;
        const ci = candOrder[depth];
        for (let ti = 0; ti < targ.nodes.length; ti++) {
            if (usedTarget[ti] || cand.nodes[ci].kind !== targ.nodes[ti].kind) continue;
            let ok = true;
            for (let prev = 0; prev < depth; prev++) {
                const cp = candOrder[prev];
                const tp = assignedTarget[cp];
                if (!pairEqual(ci, cp, ti, tp) || !pairEqual(cp, ci, tp, ti)) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
            assignedTarget[ci] = ti;
            usedTarget[ti] = true;
            if (search(depth + 1)) return true;
            usedTarget[ti] = false;
            assignedTarget[ci] = -1;
        }
        return false;
    }

    const found = search(0);
    if (!found) {
        return {
            ...base,
            isomorphic: false,
            mapping: null,
            roles: { Context: [], Strategy: [], ConcreteStrategy: [] },
            reason: 'NO_ROLE_ISOMORPHISM',
        };
    }
    const mapping = {};
    const roles = { Context: [], Strategy: [], ConcreteStrategy: [] };
    for (let ci = 0; ci < n; ci++) {
        const targetNode = targ.nodes[assignedTarget[ci]];
        const roleName = targetNode.role || targetNode.key;
        mapping[cand.nodes[ci].key] = roleName;
        if (!Object.hasOwn(roles, roleName)) roles[roleName] = [];
        roles[roleName].push(cand.nodes[ci].key);
    }
    return {
        ...base,
        isomorphic: true,
        mapping,
        roles,
        reason: 'ROLE_EQUIVALENT_ISOMORPHISM',
    };
}

export { KNOWN_POLICY_IDS };
