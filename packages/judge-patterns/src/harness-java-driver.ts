import type { JavaDriverSnippet } from './types.ts';
import type { ExpectedPhaseCounts } from './harness-driver-types.ts';

export function normalizeJavaSnippet(raw: string | JavaDriverSnippet | undefined): JavaDriverSnippet {
    if (!raw) return { decl: '', body: '' };
    if (typeof raw === 'string') return { decl: '', body: raw };
    return { decl: raw.decl || '', body: raw.body || '' };
}

export function buildJavaDriver(
    phaseA: JavaDriverSnippet,
    phaseB: JavaDriverSnippet,
    phaseC: JavaDriverSnippet | null,
    expectedCounts: ExpectedPhaseCounts,
): string {
    return `import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.*;

public class Driver {
    static final class PhaseState {
        int passed = 0;
        int total = 0;
        boolean errored = false;
        void check(boolean cond) {
            total++;
            if (cond) passed++;
        }
        void assertEq(Object a, Object b) {
            total++;
            if (Objects.equals(a, b)) passed++;
        }
    }

    static void emit(String nonce, String phase, boolean passed, int passedCount, int totalCount, String reasonCode) {
        StringBuilder sb = new StringBuilder();
        sb.append("__CN_PAT_").append(nonce).append("__ ")
          .append("{\\"phase\\":\\"").append(phase).append("\\",\\"passed\\":").append(passed)
          .append(",\\"passedCount\\":").append(passedCount).append(",\\"totalCount\\":").append(totalCount);
        if (reasonCode != null && !reasonCode.isEmpty()) {
            sb.append(",\\"reasonCode\\":\\"").append(reasonCode).append("\\"");
        }
        sb.append("}");
        System.out.println(sb.toString());
    }

${phaseA.decl || ''}
${phaseB.decl || ''}
${phaseC?.decl || ''}

    static void runPhaseA(PhaseState st) throws Exception {
        final java.util.function.Consumer<Boolean> check = st::check;
        final java.util.function.BiConsumer<Object, Object> assertEq = st::assertEq;
${phaseA.body}
    }

    static void runPhaseB(PhaseState st) throws Exception {
        final java.util.function.Consumer<Boolean> check = st::check;
        final java.util.function.BiConsumer<Object, Object> assertEq = st::assertEq;
${phaseB.body}
    }
${phaseC ? `
    static void runPhaseC(PhaseState st) throws Exception {
        final java.util.function.Consumer<Boolean> check = st::check;
        final java.util.function.BiConsumer<Object, Object> assertEq = st::assertEq;
${phaseC.body}
    }
` : ''}

    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String nonce = br.readLine();
        if (nonce == null) System.exit(2);
        nonce = nonce.trim();
        if (nonce.isEmpty()) System.exit(2);

        boolean okA = false;
        {
            PhaseState st = new PhaseState();
            try { runPhaseA(st); } catch (Throwable t) { st.errored = true; }
            int tot = st.total > 0 ? st.total : ${expectedCounts.phaseA};
            boolean ok = !st.errored && st.total > 0 && st.passed == st.total;
            emit(nonce, "A", ok, st.passed, tot, ok ? null : "FUNCTIONAL_PARITY_FAILED");
            okA = ok;
        }
        boolean okB = false;
        if (okA) {
            PhaseState st = new PhaseState();
            try { runPhaseB(st); } catch (Throwable t) { st.errored = true; }
            int tot = st.total > 0 ? st.total : ${expectedCounts.phaseB};
            boolean ok = !st.errored && st.total > 0 && st.passed == st.total;
            emit(nonce, "B", ok, st.passed, tot, ok ? null : "PATTERN_INVARIANT_FAILED");
            okB = ok;
        } else {
            emit(nonce, "B", false, 0, ${expectedCounts.phaseB}, "SKIPPED_PHASE_A_FAILED");
        }
${phaseC ? `
        if (okB) {
            PhaseState st = new PhaseState();
            try { runPhaseC(st); } catch (Throwable t) { st.errored = true; }
            int tot = st.total > 0 ? st.total : ${expectedCounts.phaseC};
            boolean ok = !st.errored && st.total > 0 && st.passed == st.total;
            emit(nonce, "C", ok, st.passed, tot, ok ? null : "OCP_EXTENSION_PROBE_FAILED");
        } else {
            emit(nonce, "C", false, 0, ${expectedCounts.phaseC}, okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
        }
` : ''}
        System.out.println("__CN_PAT_" + nonce + "__ {\\"phase\\":\\"DONE\\",\\"ok\\":true}");
        System.out.flush();
    }
}
`;
}
