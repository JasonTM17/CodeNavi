import type { CppDriverSnippet } from './types.ts';
import type { ExpectedPhaseCounts } from './harness-driver-types.ts';

export function normalizeCppSnippet(raw: string | CppDriverSnippet | undefined): CppDriverSnippet {
    if (!raw) return { decl: '', body: '' };
    if (typeof raw === 'string') return { decl: '', body: raw };
    return { decl: raw.decl || '', body: raw.body || '' };
}

export function buildCppDriver(
    phaseA: CppDriverSnippet,
    phaseB: CppDriverSnippet,
    phaseC: CppDriverSnippet | null,
    expectedCounts: ExpectedPhaseCounts,
): string {
    return `#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>

#include "submission.cpp"

namespace __cn_rt {
struct PhaseState {
    int passed = 0;
    int total = 0;
    bool errored = false;
    void check(bool cond) {
        total++;
        if (cond) passed++;
    }
    template <typename A, typename B>
    void assertEq(const A& a, const B& b) {
        total++;
        if (a == b) passed++;
    }
};

inline void emit(const std::string& nonce, const std::string& phase, bool passed, int passedCount, int totalCount, const std::string& reasonCode) {
    std::cout << "__CN_PAT_" << nonce << "__ "
              << "{\\"phase\\":\\"" << phase << "\\",\\"passed\\":" << (passed ? "true" : "false")
              << ",\\"passedCount\\":" << passedCount << ",\\"totalCount\\":" << totalCount;
    if (!reasonCode.empty()) {
        std::cout << ",\\"reasonCode\\":\\"" << reasonCode << "\\"";
    }
    std::cout << "}\\n";
}
} // namespace __cn_rt

${phaseA.decl || ''}
${phaseB.decl || ''}
${phaseC?.decl || ''}

int main() {
    std::string __cn_nonce;
    if (!std::getline(std::cin, __cn_nonce)) return 2;
    while (!__cn_nonce.empty() && (__cn_nonce.back() == '\\r' || __cn_nonce.back() == '\\n' || __cn_nonce.back() == ' ')) {
        __cn_nonce.pop_back();
    }
    if (__cn_nonce.empty()) return 2;

    bool __cn_okA = false;
    {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
${phaseA.body}
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : ${expectedCounts.phaseA};
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "A", ok, __st.passed, tot, ok ? "" : "FUNCTIONAL_PARITY_FAILED");
        __cn_okA = ok;
    }

    bool __cn_okB = false;
    if (__cn_okA) {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
${phaseB.body}
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : ${expectedCounts.phaseB};
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "B", ok, __st.passed, tot, ok ? "" : "PATTERN_INVARIANT_FAILED");
        __cn_okB = ok;
    } else {
        __cn_rt::emit(__cn_nonce, "B", false, 0, ${expectedCounts.phaseB}, "SKIPPED_PHASE_A_FAILED");
    }
${phaseC ? `
    if (__cn_okB) {
        __cn_rt::PhaseState __st;
        auto check = [&](bool cond) { __st.check(cond); };
        auto assertEq = [&](const auto& a, const auto& b) { __st.assertEq(a, b); };
        (void)check; (void)assertEq;
        try {
${phaseC.body}
        } catch (...) {
            __st.errored = true;
        }
        int tot = __st.total > 0 ? __st.total : ${expectedCounts.phaseC};
        bool ok = !__st.errored && __st.total > 0 && __st.passed == __st.total;
        __cn_rt::emit(__cn_nonce, "C", ok, __st.passed, tot, ok ? "" : "OCP_EXTENSION_PROBE_FAILED");
    } else {
        __cn_rt::emit(__cn_nonce, "C", false, 0, ${expectedCounts.phaseC}, __cn_okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
    }
` : ''}
    std::cout << "__CN_PAT_" << __cn_nonce << "__ {\\"phase\\":\\"DONE\\",\\"ok\\":true}\\n";
    std::cout.flush();
    return 0;
}
`;
}
