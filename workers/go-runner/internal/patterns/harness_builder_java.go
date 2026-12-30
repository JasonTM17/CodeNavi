package patterns

// Java pattern driver harness (split from harness_builder.go for the worker LOC
// budget). It emits the same nonce/trace protocol as the cpp/python/javascript
// drivers using a real javac/java pair.

const javaDriverTemplate = `import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Objects;

public class Driver {
    interface Check {
        void accept(boolean cond);
    }

    interface AssertEq {
        void accept(Object actual, Object expected);
    }

    private static String nonce = "";
    private static PrintWriter trace;
    private static Check check;
    private static AssertEq assertEq;
    private static int passed;
    private static int total;
    private static boolean errored;
__PHASE_A_DECL__
__PHASE_B_DECL__
__PHASE_C_DECL__
__PHASE_C_METHOD__
    private static void begin() {
        passed = 0;
        total = 0;
        errored = false;
        check = cond -> {
            total++;
            if (cond) passed++;
        };
        assertEq = (actual, expected) -> {
            total++;
            if (Objects.equals(actual, expected) || String.valueOf(actual).equals(String.valueOf(expected))) passed++;
        };
    }

    private static void emit(String phase, boolean ok, int passedCount, int totalCount, String reasonCode) {
        StringBuilder sb = new StringBuilder();
        sb.append("__CN_PAT_").append(nonce).append("__ {");
        sb.append("\"phase\":\"").append(phase).append("\"");
        sb.append(",\"passed\":").append(ok ? "true" : "false");
        sb.append(",\"passedCount\":").append(passedCount);
        sb.append(",\"totalCount\":").append(totalCount);
        if (reasonCode != null && !reasonCode.isEmpty()) {
            sb.append(",\"reasonCode\":\"").append(reasonCode).append("\"");
        }
        sb.append("}");
        trace.println(sb.toString());
    }

    private static void emitDone() {
        trace.println("__CN_PAT_" + nonce + "__ {\"ok\":true,\"phase\":\"DONE\"}");
    }

    private static boolean phaseA() {
        begin();
        try {
__PHASE_A_BODY__
        } catch (Throwable t) {
            errored = true;
        }
        int tot = total > 0 ? total : __COUNT_A__;
        boolean ok = !errored && total > 0 && passed == total;
        emit("A", ok, passed, tot, ok ? "" : "FUNCTIONAL_PARITY_FAILED");
        return ok;
    }

    private static boolean phaseB() {
        begin();
        try {
__PHASE_B_BODY__
        } catch (Throwable t) {
            errored = true;
        }
        int tot = total > 0 ? total : __COUNT_B__;
        boolean ok = !errored && total > 0 && passed == total;
        emit("B", ok, passed, tot, ok ? "" : "PATTERN_INVARIANT_FAILED");
        return ok;
    }

    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String addr = in.readLine();
        String rawNonce = in.readLine();
        if (addr == null || rawNonce == null) {
            System.exit(2);
        }
        addr = addr.trim();
        nonce = rawNonce.trim();
        int colon = addr.lastIndexOf(':');
        if (addr.isEmpty() || nonce.isEmpty() || colon < 0) {
            System.exit(2);
        }
        String host = addr.substring(0, colon);
        int port = Integer.parseInt(addr.substring(colon + 1).trim());
        if (port <= 0) {
            System.exit(2);
        }
        Socket socket = new Socket(host, port);
        socket.setSoTimeout(5000);
        trace = new PrintWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8), false);
        try {
            boolean okA = phaseA();
            boolean okB = false;
            if (okA) {
                okB = phaseB();
            } else {
                emit("B", false, 0, __COUNT_B__, "SKIPPED_PHASE_A_FAILED");
            }
__PHASE_C_BLOCK__
__DONE_EMIT__
        } finally {
            trace.flush();
            socket.close();
        }
        System.exit(0);
    }
}
`

const javaDoneEmitDefault = `            emitDone();`

const javaPhaseCBlock = `            if (okB) {
                phaseC();
            } else {
                emit("C", false, 0, __COUNT_C__, okA ? "SKIPPED_PHASE_B_FAILED" : "SKIPPED_PHASE_A_FAILED");
            }`

const javaPhaseCMethod = `
    private static boolean phaseC() {
        begin();
        try {
__PHASE_C_BODY__
        } catch (Throwable t) {
            errored = true;
        }
        int tot = total > 0 ? total : __COUNT_C__;
        boolean ok = !errored && total > 0 && passed == total;
        emit("C", ok, passed, tot, ok ? "" : "OCP_EXTENSION_PROBE_FAILED");
        return ok;
    }
`
