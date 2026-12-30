#!/usr/bin/env node
/**
 * Offline audit for Algorithm Phases 53–58 (TC-53..TC-58).
 *
 * - Import-safe: importing this module performs NO file writes and starts NO processes.
 * - `--write-dossier` writes apps/web/src/domain/algorithm-learning/curriculum-dossier-v1.json (LF).
 * - Evidence labels: `offline-curriculum-audit` and `local-preview` (local runtimes on host).
 *   local-preview is NOT go-judge G6 certification and never claims Phase 52's 128 pairs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
    RUNTIMES,
    checkStdio,
    checkStructured,
    decodeStructuredResult,
    generateHarness,
    stringifyWire,
    validateAlgorithmSpec,
    validateInput,
} from '../../packages/judge-algorithm/src/index.ts';

import {
    ACCUMULATE_INPUTS,
    ACCUMULATE_SPECS,
    ACCUMULATE_SOURCES,
    composeFunctionSource,
    checkStarterAgainstSpec,
} from '../../tests/spec-models/domain/algorithm-learning/harness-codec.mjs';
import {
    auditCurriculum,
    analyzePrerequisiteDag,
    canSelectLevel,
    flowAdjacencyFromPrerequisites,
    isJ3StdinStdoutAllowed,
    shortestPath,
    returnAfterDropoutPath,
    ALGORITHM_WORLD_RULES,
    PEDAGOGICAL_PREREQUISITES,
    LEVEL_KNOWLEDGE_GROUP,
    KNOWLEDGE_GROUP_LABELS,
    J3_INTRO_STDIN_ALLOWLIST,
} from '../../tests/spec-models/domain/algorithm-learning/curriculum-graph.mjs';
import {
    solveLevelVariant,
    newVariantInputForLevel,
    VARIANT_SOLVERS,
} from '../../tests/spec-models/domain/algorithm-learning/curriculum-solvers.mjs';

export { auditCurriculum };

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const DOSSIER_RELATIVE_PATH = 'apps/web/src/domain/algorithm-learning/curriculum-dossier-v1.json';
export const EVIDENCE_LABEL_LOCAL_PREVIEW = 'local-preview';

function readJson(rootDir, rel) {
    return JSON.parse(fs.readFileSync(path.join(rootDir, rel), 'utf8').replace(/\r\n/g, '\n'));
}

function canonical(value) {
    if (value === undefined) return '"__undef__"';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

function probeCommand(cmd, args) {
    try {
        const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
        if (r.error || r.status !== 0) return { available: false, command: cmd, version: null, error: r.error ? r.error.message : (r.stderr || '').slice(0, 200) };
        const text = `${r.stdout || ''}${r.stderr || ''}`.trim().split(/\r?\n/)[0] || '';
        return { available: true, command: cmd, version: text };
    } catch (err) {
        return { available: false, command: cmd, version: null, error: String(err.message || err) };
    }
}

/** Probe local runtimes without Docker or network. C++ also checks C:/msys64 path. */
export function detectLocalRuntimes() {
    const nodeProbe = { available: true, command: process.execPath, version: process.version };
    const pythonProbe = probeCommand('python', ['--version']);
    let cppProbe = probeCommand('g++', ['--version']);
    if (!cppProbe.available) cppProbe = probeCommand('C:/msys64/mingw64/bin/g++.exe', ['--version']);
    const javacProbe = probeCommand('javac', ['-version']);
    const javaProbe = probeCommand('java', ['-version']);
    return {
        javascript: nodeProbe,
        python: pythonProbe,
        cpp: cppProbe,
        java: { ...javaProbe, available: javacProbe.available && javaProbe.available, javacVersion: javacProbe.version },
    };
}

function cleanChildEnv() {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    return env;
}

/**
 * Execute a `generateHarness` plan on local runtimes in an OS temp directory.
 * Returns verdicts from judge-algorithm's real checkStdio / checkStructured.
 * Scope: local-preview (host runtimes, not go-judge sandbox, not G6).
 */
export function executeHarnessLocal({ spec, source, runtime, input, expected, timeoutMs = 60000, runtimesDetected = null }) {
    const detected = runtimesDetected || detectLocalRuntimes();
    const runtimeInfo = detected[runtime];
    if (!runtimeInfo || !runtimeInfo.available) {
        return {
            mode: spec.mode,
            runtime,
            evidenceScope: EVIDENCE_LABEL_LOCAL_PREVIEW,
            status: 'NOT_RUN_HOST_RUNTIME_MISSING',
            exitCode: null,
            verdict: 'NOT_RUN',
        };
    }
    const plan = generateHarness(spec, runtime, source);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-tc55-'));
    for (const [name, content] of Object.entries(plan.files)) {
        fs.writeFileSync(path.join(dir, name), content, { encoding: 'utf8' });
    }
    const env = cleanChildEnv();
    let compilerExitCode = null;
    let compilerStderr = '';
    let run;
    let outputText = '';

    const isStdio = spec.mode === 'stdin_stdout';
    const stdinPayload = isStdio ? input : stringifyWire(validateInput(spec, input));

    if (runtime === 'javascript') {
        run = spawnSync(process.execPath, [isStdio ? 'submission.cjs' : 'runner.cjs'], {
            cwd: dir, input: stdinPayload, encoding: 'utf8', timeout: timeoutMs, env, windowsHide: true,
        });
        outputText = isStdio ? (run.stdout || '') : (fs.existsSync(path.join(dir, 'result.json')) ? fs.readFileSync(path.join(dir, 'result.json'), 'utf8') : '');
    } else if (runtime === 'python') {
        run = spawnSync(runtimeInfo.command, isStdio ? ['-I', 'submission.py'] : ['-I', 'runner.py'], {
            cwd: dir, input: stdinPayload, encoding: 'utf8', timeout: timeoutMs, env, windowsHide: true,
        });
        outputText = isStdio ? (run.stdout || '') : (fs.existsSync(path.join(dir, 'result.json')) ? fs.readFileSync(path.join(dir, 'result.json'), 'utf8') : '');
    } else if (runtime === 'cpp') {
        const target = isStdio ? 'program.exe' : 'program.exe';
        const src = isStdio ? 'submission.cpp' : 'main.cpp';
        const comp = spawnSync(runtimeInfo.command, ['-std=c++17', '-O2', '-pipe', '-o', target, src], {
            cwd: dir, encoding: 'utf8', timeout: timeoutMs, env, windowsHide: true,
        });
        compilerExitCode = comp.status;
        compilerStderr = (comp.stderr || '').slice(0, 1000);
        run = comp.status === 0
            ? spawnSync(path.join(dir, 'program.exe'), [], { cwd: dir, input: stdinPayload, encoding: 'utf8', timeout: timeoutMs, env, windowsHide: true })
            : { status: null, stdout: '', stderr: 'compile failed' };
        outputText = isStdio ? (run.stdout || '') : (fs.existsSync(path.join(dir, 'result.json')) ? fs.readFileSync(path.join(dir, 'result.json'), 'utf8') : '');
    } else {
        const compileFiles = isStdio ? ['-encoding', 'UTF-8', 'Main.java'] : ['-encoding', 'UTF-8', 'Main.java', 'CN.java', plan.sourceFile];
        const comp = spawnSync('javac', compileFiles, { cwd: dir, encoding: 'utf8', timeout: timeoutMs, env, windowsHide: true });
        compilerExitCode = comp.status;
        compilerStderr = (comp.stderr || '').slice(0, 1000);
        run = comp.status === 0
            ? spawnSync('java', ['-cp', dir, 'Main'], { cwd: dir, input: stdinPayload, encoding: 'utf8', timeout: timeoutMs, env, windowsHide: true })
            : { status: null, stdout: '', stderr: 'compile failed' };
        outputText = isStdio ? (run.stdout || '') : (fs.existsSync(path.join(dir, 'result.json')) ? fs.readFileSync(path.join(dir, 'result.json'), 'utf8') : '');
    }

    const check = isStdio
        ? checkStdio(spec, outputText, expected)
        : checkStructured(spec, input, outputText, expected);
    let decoded = null;
    if (!isStdio && outputText) {
        try { decoded = decodeStructuredResult(spec, input, outputText); } catch (err) { decoded = { error: err.message }; }
    }
    return {
        mode: spec.mode,
        runtime,
        evidenceScope: EVIDENCE_LABEL_LOCAL_PREVIEW,
        status: 'EXECUTED_LOCAL_PREVIEW',
        compilerExitCode,
        compilerStderr: compilerStderr || undefined,
        exitCode: run.status ?? null,
        signal: run.signal ?? null,
        stdout: isStdio ? outputText : undefined,
        stderr: (run.stderr || '').slice(0, 500),
        resultRaw: isStdio ? undefined : outputText,
        decoded,
        verdict: check.verdict,
        reason: check.reason,
        harnessFiles: Object.keys(plan.files).sort(),
        harnessPlanEntrypoint: plan.entrypoint,
        harnessPlanSourceFile: plan.sourceFile,
        tempDir: dir,
    };
}

/** Run the full 3-mode x 4-runtime TC-55 matrix on local-preview runtimes. */
export function runTc55LocalMatrix() {
    const detected = detectLocalRuntimes();
    if (!detected.javascript.available || !detected.python.available) {
        throw new Error('TC-55 requires node and python on host; missing runtime must fail rather than skip');
    }
    const cases = [
        { mode: 'stdin_stdout', input: ACCUMULATE_INPUTS.stdin_stdout, expected: '5' },
        { mode: 'function', input: ACCUMULATE_INPUTS.function, expected: 5 },
        { mode: 'class_sequence', input: ACCUMULATE_INPUTS.class_sequence, expected: ACCUMULATE_INPUTS.class_sequence_expected },
    ];
    const matrix = [];
    for (const item of cases) {
        for (const runtime of RUNTIMES) {
            const result = executeHarnessLocal({
                spec: ACCUMULATE_SPECS[item.mode],
                source: ACCUMULATE_SOURCES[item.mode][runtime],
                runtime,
                input: item.input,
                expected: item.expected,
                runtimesDetected: detected,
            });
            if (item.mode === 'class_sequence' && result.status === 'EXECUTED_LOCAL_PREVIEW') {
                const fresh = executeHarnessLocal({
                    spec: ACCUMULATE_SPECS.class_sequence,
                    source: ACCUMULATE_SOURCES.class_sequence[runtime],
                    runtime,
                    input: ACCUMULATE_INPUTS.class_sequence_fresh,
                    expected: ACCUMULATE_INPUTS.class_sequence_fresh_expected,
                    runtimesDetected: detected,
                });
                result.freshInstance = { verdict: fresh.verdict, resultRaw: fresh.resultRaw, exitCode: fresh.exitCode };
            }
            result.learnerStarterCheck = checkStarterAgainstSpec(
                ACCUMULATE_SPECS[item.mode],
                ACCUMULATE_SOURCES[item.mode][runtime],
                runtime,
            );
            matrix.push(result);
        }
    }
    return { evidenceScope: EVIDENCE_LABEL_LOCAL_PREVIEW, runtimesDetected: detected, matrix };
}

const TYPICAL_ERRORS = Object.freeze({
    1: 'Cộng cả n (số phần tử) vào tổng hoặc dùng Number của JavaScript cho tổng int64 vượt 2^53-1 (|a_i| ≤ 10^12), hoặc đảo dấu cộng số âm.',
    2: 'Chỉ gộp đoạn giao nhau mà không gộp đoạn chạm nhau tại một điểm (đoạn đóng [l,r]), hoặc quên lấy max(r) khi đoạn sau nằm trọn trong đoạn trước như [10,12] và [11,11].',
    3: 'Dùng DFS đi sâu một nhánh tới đích rồi dừng (không đảm bảo số bước ít nhất), hoặc đánh dấu đã thăm khi lấy ra khỏi queue gây lặp đỉnh do cạnh trùng/khuyên.',
    4: 'Duyệt ngân sách tăng dần trong vòng lặp trong làm lặp lại một lô nhiều lần (nhầm 0/1 với unbounded), hoặc tham chọn v_i lớn nhất bỏ qua chi phí c_i và ngân sách B.',
    5: 'Dùng lại một vị trí hai lần (trả [i,i] khi 2*a[i] = target, ví dụ [0,0] trên [3] target 6) hoặc trả giá trị thay vì chỉ số i, j.',
    6: 'Khi gặp ký tự trùng gán start = lastSeen + 1 mà không lấy max với start hiện tại nên biên trái nhảy lùi khi ký tự trùng nằm ngoài cửa sổ, hoặc bỏ qua phân biệt hoa thường/dấu cách.',
    7: 'Dừng khi một dãy hết mà quên nối phần còn lại của dãy kia, hoặc lọc bỏ phần tử bằng nhau trong khi đề yêu cầu giữ đầy đủ số lần xuất hiện.',
    8: 'Dừng ở bất kỳ vị trí nào có giá trị ≥ target thay vì chỉ số nhỏ nhất, hoặc chuyển int64 sang Number khiến vị trí ≥ 2^53 so sánh sai lệch.',
    9: 'Dùng Map gom mất các mã trùng nhau (đề yêu cầu giữ mã trùng), hoặc chỉ sắp các nhóm mà quên sắp từ điển từng nhóm trước khi sắp nhóm theo mã đầu tiên.',
    10: 'Chỉ đếm và trả số vùng mà quên đổi ô đất đã thăm thành 0 ngay trong grid (đề chấm cả mutation arguments), hoặc duyệt 8 hướng (nối chéo) thay vì 4 hướng.',
    11: 'Quên cộng chi phí ô đầu hoặc ô cuối (đề tính cả hai đầu), hoặc chọn ô nhỏ hơn cục bộ tại mỗi bước thay vì lấy min từ ô trên và ô trái qua bảng DP.',
    12: 'Chỉ so số lượng ngoặc mở và đóng nên chấp nhận sai thứ tự như ([)], hoặc pop khi ngăn xếp rỗng khi chuỗi bắt đầu bằng ngoặc đóng thay vì trả false.',
    13: 'Ghi đè cur.next = prev trước khi lưu con trỏ next kế tiếp làm mất toàn bộ phần đuôi danh sách hoặc tạo chu trình, và trả nhầm con trỏ đầu cũ.',
    14: 'Gộp hai node cùng giá trị làm một nên mất số lần xuất hiện, hoặc quên nối phần đuôi còn lại khi một danh sách kết thúc sớm hơn.',
    15: 'Đếm số cạnh thay vì số node trên đường gốc-lá dài nhất (cây 1 node bị trả 0 thay vì 1), hoặc trả 1 cho cây rỗng [] thay vì 0.',
    16: 'Không chốt kích thước queue đầu mỗi tầng nên đẩy con vừa thêm vào ngay mảng tầng hiện tại, trộn hai tầng liên tiếp vào cùng một danh sách.',
    17: 'Cài LRU như FIFO (không đẩy khóa vừa get lên đầu gần dùng nhất nên loại sai khóa), giữ dữ liệu khi capacity = 0, hoặc trả 0 thay vì null khi thiếu khóa.',
    18: 'Khi pop một giá trị min chỉ giảm bộ min không đếm số lượng bản trùng nên minimum() nhảy sang giá trị lớn hơn ngay, hoặc trả 0 thay vì null khi pop trên hàng rỗng.',
    19: 'Đếm khoảng [time-width, time] hai đầu đóng thay vì (time-width, time] nên tính cả sự kiện đúng mốc time-width, hoặc dùng Set làm mất các hit cùng timestamp.',
    20: 'Dùng chung cờ kết thúc từ cho search và startsWith (coi tiền tố đi qua được là từ đầy đủ), hoặc trả false cho prefix rỗng khi danh bạ đã có ít nhất một từ.',
    68: 'Chỉ nhìn hai cột kề thay vì lấy min(maxLeft, maxRight), hoặc cộng dồn lượng nước bằng kiểu 32-bit trong khi đề cảnh báo tổng có thể vượt int32.',
    69: 'Chỉ xét hình chữ nhật chiều rộng 1 tại mỗi cột, hoặc khi gặp cột thấp hơn chỉ pop một thanh thay vì pop hết các thanh cao hơn còn lại trong ngăn xếp.',
    70: 'Cộng phí thay thế 1 ngay cả khi hai ký tự đang xét đã bằng nhau, hoặc khởi tạo hàng/cột biên bằng 0 thay vì số lệnh chèn/xóa cho chuỗi rỗng.',
    71: 'Nhầm dãy con với dãy con liên tiếp, hoặc dùng so sánh <= khi tìm vị trí chèn trên mảng tails khiến các giá trị bằng nhau bị xem là tăng nghiêm ngặt.',
    72: 'Áp dụng tham lấy mệnh giá lớn nhất (coins [1,3,4] amount 6 cho 4+1+1 = 3 xu thay vì 2 xu), hoặc quên trả -1 khi không đổi được và trả -1 nhầm cho amount = 0.',
    73: 'Trả thứ tự topological hợp lệ bất kỳ chứ không nhỏ nhất từ điển (không ưu tiên môn nhỏ nhất đang sẵn sàng), hoặc cộng indegree hai lần cho cạnh trùng.',
    74: 'Dùng BFS đếm số cạnh thay vì tổng trọng số Dijkstra, đi ngược hướng cạnh có hướng, hoặc làm tràn/làm tròn khoảng cách khi w tới 10^12 trên đường dài.',
    75: 'Tại cùng thờI điểm t xử lý sự kiện vào (+1) trước sự kiện ra (-1) nên cuộc họp kết thúc tại t và bắt đầu tại t bị tính trùng phòng (sai khoảng nửa mở [start, end)).',
    76: 'Tham chọn từ dài nhất trong dictionary ở mỗi lần cắt rồi mắc kẹt giữa chừng, hoặc trả false cho chuỗi text rỗng trong khi đề quy định luôn trả true.',
    77: 'Giảm số thành phần ngay cả khi connect nối hai máy đã liên thông (hoặc nối một máy với chính nó), không kiểm tra find(a) !== find(b) trước khi hợp nhất.',
    78: 'Nạp token vượt capacity trần, trừ token ngay cả khi allow trả false, hoặc không cập nhật mốc last sau mỗi lệnh allow khiến khoảng nạp bị tính chồng lấn.',
    79: 'Bắt buộc đường đi tốt nhất phải đi qua gốc cây, hoặc ép kết quả tối thiểu bằng 0 trong khi cây toàn số âm (đề yêu cầu đường đi ≥ 1 node và trả max giá trị âm lớn nhất).',
});

const EXPLANATION_QUESTIONS = Object.freeze({
    1: 'Khi n = 0 tổng khởi tạo bằng bao nhiêu, và vì sao thẻ n = 3 (số phần tử) không được cộng vào tổng các giá trị a[i]?',
    2: 'Với hai đoạn đóng [1,3] và [3,7], điểm x = 3 có thuộc cả hai không và vì sao chúng gộp thành [1,7] còn [10,12] không gộp vào?',
    3: 'Vì sao tầng thứ k trong BFS là tập tất cả các trạm có số bước đúng k từ s, và khi nào khoảng cách từ s tới t phải là -1?',
    4: 'Trong bảng DP ngân sách B, vì sao vòng lặp chi phí b phải chạy từ B xuống c_i để mỗi lô chỉ được chọn tối đa một lần?',
    5: 'Vì sao với values = [3, 3] và target = 6 thì hai chỉ số [0, 1] hợp lệ còn [0, 0] không hợp lệ dù tổng giá trị đều bằng 6?',
    6: 'Với cửa sổ [start, i], bất biến nào bảo đảm không có ký tự lặp và vì sao start chỉ được nhảy tiến chứ không nhảy lùi?',
    7: 'Khi left = [1,3,3] và right = [2,3,4], vì sao kết quả phải giữ đủ ba số 3 và điều kiện chọn left[i] <= right[j] có tác dụng gì?',
    8: 'Khi dãy có nhiều giá trị bằng target (như [1,3,3,7] với target 3), vì sao vùng [lo, hi) thu hẹp hi về mid để tìm đúng chỉ số đầu tiên?',
    9: 'Vì sao chữ ký tần suất 26 chữ a-z biểu diễn đúng quan hệ cùng nhóm, và hai cấp sắp xếp (trong nhóm rồi giữa nhóm) khác nhau ra sao?',
    10: 'Vì sao hai ô 1 nằm chéo nhau không tạo cùng vùng đất theo quy ước 4 hướng, và vì sao đề chấm cả grid sau lờI gọi chứ không chỉ số vùng?',
    11: 'Tại ô (r, c) không nằm trên biên trên/trái, vì sao chi phí tối thiểu chỉ cần xét min của ô trên và ô trái mà không cần đi chéo?',
    12: 'Vì sao chuỗi rỗng trả true còn ([)] phải bị từ chối ngay tại dấu đóng thứ hai khi đối chiếu với đỉnh ngăn xếp?',
    13: 'Trong bước đảo liên kết cur.next = prev, vì sao phải lưu nextNode = cur.next trước khi gán và head mới sau vòng lặp trỏ tới đâu?',
    14: 'Khi hai danh sách đều có giá trị 3 (như [1,3] và [2,3]), vì sao kết quả phải giữ cả hai lần xuất hiện và làm sao tránh tạo vòng lặp next?',
    15: 'Vì sao cây rỗng có chiều sâu 0 còn mảng level-order [1,2,3,null,4] có chiều sâu 3, và bỏ các null cuối có làm đổi cây không?',
    16: 'Vì sao phải ghi lại kích thước hàng đợi đầu mỗi vòng tầng, và cây rỗng phải trả [] thay vì [[]] vì lý do gì?',
    17: 'Sau chuỗi put(1,10), put(2,20), get(1), vì sao thứ tự khóa theo độ mới đổi thành [2,1] và lệnh put(3,30) kế tiếp loại khóa nào?',
    18: 'Khi hàng đợi chứa hai phần tử có cùng giá trị nhỏ nhất và pop() được gọi một lần, vì sao minimum() ngay sau đó vẫn trả giá trị cũ?',
    19: 'Với width = 3 và các sự kiện tại thờI điểm 1 và 2, vì sao count(3) trả 2 còn count(4) trả 1 theo khoảng (time - width, time]?',
    20: 'Sau khi chỉ insert("route"), vì sao search("rou") là false còn startsWith("rou") là true, và startsWith("") phụ thuộc điều kiện nào?',
    68: 'Tại cột i lượng nước giữ được là max(0, min(maxLeft, maxRight) - heights[i]); vì sao maxLeft và maxRight phải là cực trị trên cả nửa dãy chứ không chỉ cột kề?',
    69: 'Khi pop một chiều cao h khỏi monotonic stack tại vị trí i, vì sao chiều rộng hình chữ nhật ứng với thanh đó được tính từ đỉnh mới của ngăn xếp tới i?',
    70: 'Khi source[i-1] === target[j-1], vì sao dp[i][j] nhận giá trị dp[i-1][j-1] mà không cộng chi phí, và hàng/cột cơ sở khi một chuỗi rỗng bằng bao nhiêu?',
    71: 'Vì sao dãy có phần tử trùng không thể tạo bước nhảy bằng nhau trong dãy tăng nghiêm ngặt, và việc dùng lower_bound trong patience sorting bảo đảm điều đó thế nào?',
    72: 'Với coins = [1,3,4] và amount = 6, vì sao chọn hai đồng xu 3 tối ưu hơn tham chọn xu 4, và vì sao bài này cho phép dùng lại mệnh giá còn màn 4 thì không?',
    73: 'Khi môn 1 và môn 2 cùng đủ điều kiện học tại một bước, vì sao chọn môn có chỉ số nhỏ nhất bảo đảm thứ tự từ điển nhỏ nhất toàn cục?',
    74: 'Trên đồ thị có cạnh trực tiếp giá 12 (1 cạnh) và đường hai cạnh giá 5+5 = 10, vì sao BFS theo số cạnh và Dijkstra theo trọng số đưa ra lựa chọn khác nhau?',
    75: 'Với hai khoảng nửa mở [0, 10) và [10, 20), vì sao chúng dùng chung được phòng và thứ tự xử lý sự kiện cùng mốc thờI gian t = 10 phải như thế nào?',
    76: 'Vì sao dp[i] phải là OR trên mọi vị trí cắt j < i thay vì chỉ thử từ dài nhất, và vì sao dp[0] được đặt bằng true?',
    77: 'Vì sao lệnh connect(1, 0) sau khi đã connect(0, 1) phải trả false và không làm giảm số thành phần liên thông hiện tại?',
    78: 'Với capacity 10 và tốc độ nạp 2 token/giây, sau allow(100,6) còn 4 token thì vì sao allow(101,6) lại đủ token và available() sau đó là 0?',
    79: 'Vì sao khi tính giá trị nhánh đóng góp lên cha ta kẹp về 0 nếu âm, nhưng khi cập nhật đáp án tốt nhất lại phải xét cả node.val + leftGain + rightGain và từng node đơn lẻ?',
});

function summarizePublicExample(input) {
    const s = typeof input === 'string' ? input.replace(/\n/g, '⏎') : JSON.stringify(input);
    return s.length > 110 ? `${s.slice(0, 107)}...` : s;
}

/** Build 32-row dossier from real campaign, catalog and problem.json files. */
export function buildCurriculumAudit({ rootDir = DEFAULT_ROOT, runReferenceHarness = true } = {}) {
    const campaign = readJson(rootDir, 'content/game/campaign.json');
    const catalog = readJson(rootDir, 'content/problems/algorithms/catalog.json');
    const problemsDir = path.join(rootDir, 'content/problems/algorithms');
    const catalogBySlug = new Map(catalog.problems.map((p) => [p.slug, p]));
    const catalogById = new Map(catalog.problems.map((p) => [Number(p.problemId), p]));

    const algoWorlds = campaign.worlds.filter((w) => w.pillar === 'algorithm');
    const worldIssues = [];
    for (const w of algoWorlds) {
        const rule = ALGORITHM_WORLD_RULES[w.id];
        if (!rule) { worldIssues.push(`unexpected algo world ${w.id}`); continue; }
        const wl = campaign.levels.filter((l) => l.worldId === w.id);
        const ids = wl.map((l) => String(l.levelId)).sort((a, b) => Number(a) - Number(b));
        if (!isDeepStrictEqual(ids, [...rule.expectedLevelIds])) worldIssues.push(`${w.id} levelIds mismatch`);
        if (w.maxStars !== rule.maxStars || w.maxStars !== 3 * wl.length) worldIssues.push(`${w.id} maxStars mismatch`);
        const bosses = wl.filter((l) => l.isBoss === true).map((l) => String(l.levelId)).sort((a, b) => Number(a) - Number(b));
        if (!isDeepStrictEqual(bosses, [...rule.bossIds].sort((a, b) => Number(a) - Number(b)))) worldIssues.push(`${w.id} bosses mismatch`);
    }

    const levels = campaign.levels.filter((l) => {
        const w = campaign.worlds.find((ww) => ww.id === l.worldId);
        return w && w.pillar === 'algorithm';
    });
    const uniqueIds = new Set(levels.map((l) => String(l.levelId)));

    const dag = analyzePrerequisiteDag([...uniqueIds], PEDAGOGICAL_PREREQUISITES, { numericIds: true });
    const recommendedOrder = dag.topologicalOrder || [];
    const topoPos = new Map(recommendedOrder.map((id, i) => [id, i]));
    const adjacency = flowAdjacencyFromPrerequisites(PEDAGOGICAL_PREREQUISITES);

    // Group-first levels: first level of each knowledge group in recommendedOrder + first level of each chapterId.
    const groupFirstLevels = {};
    for (const group of Object.keys(KNOWLEDGE_GROUP_LABELS)) {
        groupFirstLevels[group] = recommendedOrder.find((id) => LEVEL_KNOWLEDGE_GROUP[id] === group) || null;
    }
    const chapterFirstLevels = [];
    for (const l of levels.slice().sort((a, b) => topoPos.get(String(a.levelId)) - topoPos.get(String(b.levelId)))) {
        if (!chapterFirstLevels.some((c) => c.chapterId === l.chapterId)) {
            chapterFirstLevels.push({ chapterId: l.chapterId, levelId: String(l.levelId) });
        }
    }

    const problemsById = new Map();
    const rows = [];
    const knownInputsByLevel = {};
    let solverCasesChecked = 0;
    let solverFailures = 0;
    const harnessVariantChecks = [];
    let referenceHarnessFailures = 0;

    for (const level of levels) {
        const id = String(level.levelId);
        const catEntry = catalogBySlug.get(level.slug);
        if (!catEntry) throw new Error(`Catalog missing slug ${level.slug}`);
        if (catEntry.mode !== (catalogById.get(Number(id))?.mode)) throw new Error(`problemId/slug mode mismatch on ${id}`);
        const problem = readJson(rootDir, `content/problems/algorithms/${level.slug}/problem.json`);
        problemsById.set(id, problem);

        if (problem.title !== level.title || catEntry.title !== level.title) {
            throw new Error(`Title mismatch between campaign/catalog/problem.json on ${id}`);
        }
        if (problem.mode !== catEntry.mode) throw new Error(`Mode mismatch on ${id}`);

        const vi = typeof problem.statement?.vi === 'string' ? problem.statement.vi.trim() : '';
        const en = typeof problem.statement?.en === 'string' ? problem.statement.en.trim() : '';
        const bilingual = vi.length > 0 && en.length > 0;

        // Cross-check pure solver against all public samples and testcases (offline only; no hidden data written to dossier).
        const allCases = [...problem.samples.map((s) => ({ ...s, kind: 'sample' })), ...problem.testcases.map((t) => ({ ...t, kind: 'testcase' }))];
        let localSolverOk = true;
        for (const tc of allCases) {
            const got = solveLevelVariant(id, tc.input);
            let ok;
            if (Number(id) === 5) {
                const [vals, target] = tc.input;
                ok = Array.isArray(got) && got.length === 2 && got[0] !== got[1] && vals[got[0]] + vals[got[1]] === target;
            } else {
                ok = isDeepStrictEqual(got, tc.expected);
            }
            solverCasesChecked += 1;
            if (!ok) { localSolverOk = false; solverFailures += 1; }
        }

        // Fresh newVariant input guaranteed distinct from all samples AND testcases.
        const existing = new Set([...problem.samples, ...problem.testcases].map((t) => canonical(t.input)));
        const publicSampleInputs = new Set(problem.samples.map((s) => canonical(s.input)));
        knownInputsByLevel[id] = [...problem.samples, ...problem.testcases].map((t) => t.input);

        let newVariantInput;
        let salt = 1;
        while (salt < 1000) {
            const candidate = newVariantInputForLevel(id, salt);
            const key = canonical(candidate);
            if (!existing.has(key) && !publicSampleInputs.has(key)) {
                try {
                    validateInput(problem.algorithm, candidate);
                    newVariantInput = candidate;
                    break;
                } catch {
                    // keep trying next salt (should not happen for valid templates)
                }
            }
            salt += 1;
        }
        if (newVariantInput === undefined) throw new Error(`Could not construct non-colliding newVariant input for ${id}`);
        const newVariantExpected = solveLevelVariant(id, newVariantInput);

        let refHarnessVerdict = 'NOT_RUN';
        if (runReferenceHarness) {
            const refRun = executeHarnessLocal({
                spec: problem.algorithm,
                source: problem.referenceSolutions.javascript,
                runtime: 'javascript',
                input: newVariantInput,
                expected: newVariantExpected,
            });
            refHarnessVerdict = refRun.verdict;
            if (refRun.verdict !== 'AC') referenceHarnessFailures += 1;
            harnessVariantChecks.push({
                levelId: id,
                runtime: 'javascript',
                exitCode: refRun.exitCode,
                verdict: refRun.verdict,
                reason: refRun.reason,
            });
        }

        // Public example strictly from samples (never hidden).
        const sampleIdx = 0;
        const example = {
            sampleIndex: sampleIdx,
            input: structuredClone(problem.samples[sampleIdx].input),
            expected: structuredClone(problem.samples[sampleIdx].expected),
            summary: summarizePublicExample(problem.samples[sampleIdx].input),
            fromHiddenTestcase: false,
        };

        // Manifest & runtime check using real package validators.
        let algorithmSpecValid = false;
        let algorithmSpecError = null;
        let manifestHarnessGenerated = false;
        try {
            const validatedSpec = validateAlgorithmSpec(problem.algorithm);
            algorithmSpecValid = true;
            manifestHarnessGenerated = problem.runtimes.every((rt) => {
                try {
                    const plan = generateHarness(validatedSpec, rt, problem.starterCode[rt]);
                    return Boolean(plan && plan.entrypoint && plan.sourceFile);
                } catch {
                    return false;
                }
            });
        } catch (err) {
            algorithmSpecError = err.message;
        }

        const runtimesMatchPackage = isDeepStrictEqual([...problem.runtimes].sort(), [...RUNTIMES].sort());
        const prereqs = PEDAGOGICAL_PREREQUISITES[id] || [];
        const groupKey = LEVEL_KNOWLEDGE_GROUP[id];

        rows.push({
            levelId: id,
            problemId: Number(id),
            slug: level.slug,
            title: level.title,
            worldId: level.worldId,
            chapterId: level.chapterId,
            isBoss: Boolean(level.isBoss),
            knowledgeGroup: groupKey,
            knowledgeGroupLabel: KNOWLEDGE_GROUP_LABELS[groupKey],
            topics: [...level.topics],
            prerequisiteIds: [...prereqs],
            prerequisiteTitles: prereqs.map((p) => levels.find((l) => String(l.levelId) === p)?.title || p),
            recommendedRank: topoPos.get(id),
            mode: problem.mode,
            bilingual,
            bilingualLengths: { vi: vi.length, en: en.length },
            example,
            typicalError: TYPICAL_ERRORS[Number(id)],
            explanationQuestion: EXPLANATION_QUESTIONS[Number(id)],
            newVariant: {
                input: newVariantInput,
                expected: newVariantExpected,
                verifiedDistinctFromTests: true,
                differsFromAllSamplesAndTestcases: true,
                verificationMethod: runReferenceHarness
                    ? 'pure-reference-solver (verified on all samples+testcases offline) + real referenceSolutions.javascript executed via generateHarness on node'
                    : 'pure-reference-solver (verified on all samples+testcases offline)',
                solverCheckedAgainstSamplesAndTestcases: localSolverOk,
                referenceHarnessNodeVerdict: refHarnessVerdict,
            },
            runtimeCheck: {
                mode: problem.mode,
                runtimes: [...problem.runtimes],
                packageRuntimes: [...RUNTIMES],
                runtimesMatchPackage,
                algorithmSpecValid,
                algorithmSpecError,
                manifestHarnessGenerated,
            },
            f20OfflineOk: false, // computed after global audit below
            catalogStatus: catEntry.status,
            problemStatus: problem.status ?? catEntry.status,
            phase52Certification: 'draft-unverified (chưa chứng nhận G6)',
            phase52G6Certified: false,
        });
    }

    const audit = auditCurriculum(rows, { knownInputsByLevel });
    const rowOkById = new Map(audit.perLevel.map((r) => [r.levelId, r.ok]));
    for (const row of rows) {
        row.f20OfflineOk = Boolean(
            rowOkById.get(row.levelId) &&
            row.bilingual &&
            row.runtimeCheck.algorithmSpecValid &&
            row.runtimeCheck.manifestHarnessGenerated &&
            row.runtimeCheck.runtimesMatchPackage &&
            row.newVariant.solverCheckedAgainstSamplesAndTestcases &&
            (runReferenceHarness ? row.newVariant.referenceHarnessNodeVerdict === 'AC' : true) &&
            !row.phase52G6Certified,
        );
    }

    // Shortest paths from intro '1' to group representatives and bosses on directed prerequisite flow graph.
    const groupReps = { array: '5', 'data-structure': '18', graph: '3', 'dynamic-programming': '4' };
    const shortestPathChecks = {};
    for (const [group, target] of Object.entries({ ...groupReps, boss10: '10', boss20: '20', boss79: '79' })) {
        const p = shortestPath('1', target, adjacency);
        shortestPathChecks[group] = { fromId: '1', toId: target, path: p, exists: p.length > 0 && p[0] === '1' && p[p.length - 1] === target };
    }

    // Dropout paths under multiple completed sets.
    const dropoutSamples = [
        { label: 'chưa làm bài nào', completedIds: [] },
        { label: 'đã làm nửa chặng nền', completedIds: ['1', '2', '3', '5', '6', '7'] },
        { label: 'bỏ sót tiền đề quan trọng (làm 15 nhưng thiếu 3)', completedIds: ['1', '15'] },
    ].map((sample) => {
        const target = sample.label.includes('15') ? '16' : '74';
        const path = returnAfterDropoutPath(target, sample.completedIds, PEDAGOGICAL_PREREQUISITES);
        return { ...sample, targetId: target, path };
    });

    const campaignLevels = campaign.levels;
    const j3AllowedIds = campaignLevels.map((l) => String(l.levelId)).filter((id) =>
        isJ3StdinStdoutAllowed(id, campaignLevels, catalogBySlug));
    const stdioLevels = catalog.problems.filter((p) => p.mode === 'stdin_stdout').map((p) => String(p.problemId)).sort((a, b) => Number(a) - Number(b));
    const level74Slug = catalogById.get(74)?.slug;

    const dossier = {
        dossierVersion: 1,
        evidenceScope: 'offline-curriculum-audit (F20 offline) + local-preview harness; NOT G6 / Phase 52 certification',
        summary: {
            worldCount: algoWorlds.length,
            totalLevels: levels.length,
            uniqueLevelIds: uniqueIds.size,
            bosses: levels.filter((l) => l.isBoss).map((l) => String(l.levelId)),
            maxStarsByWorld: Object.fromEntries(algoWorlds.map((w) => [w.id, w.maxStars])),
            worldIssues,
            solverCasesChecked,
            solverFailures,
            referenceHarnessChecked: harnessVariantChecks.length,
            referenceHarnessFailures,
            allBilingualOk: rows.every((r) => r.bilingual),
            typicalErrorUniqueCount: new Set(rows.map((r) => r.typicalError)).size,
            explanationQuestionUniqueCount: new Set(rows.map((r) => r.explanationQuestion)).size,
            offlineF20AuditOk: audit.ok,
            failedIds: audit.failedIds,
        },
        recommendedOrder,
        topologicalSort: {
            hasCycle: dag.hasCycle,
            cycleNodes: dag.cycleNodes,
            schedulable: dag.schedulable,
            processedSteps: dag.steps,
            unknownPrerequisites: dag.unknownPrerequisites,
        },
        groupFirstLevels,
        chapterFirstLevels: chapterFirstLevels.map((c) => c.levelId),
        chapterFirstDetail: chapterFirstLevels,
        shortestPathChecks,
        groupRepresentatives: groupReps,
        dropoutSamples,
        selectionPolicyExample: {
            learnerWithoutCompletedPrerequisites: { completedIds: [], recommendedRankIgnored: true },
            canSelectLevel5WithoutLevel1: canSelectLevel({ completedIds: [] }, { levelId: '5' }),
            canSelectLevel74InOpenPolicy: canSelectLevel({}, { levelId: '74' }),
            note: 'recommendedOrder là thứ tự khuyến nghị sư phạm; canSelectLevel tuân thủ quyền chọn môn theo policy campaign, không khóa chết bằng prerequisiteIds.',
        },
        j3Gate: {
            c17Status: 'deferred (predicate kiểm điều kiện, không bật C17)',
            introAllowlist: [...J3_INTRO_STDIN_ALLOWLIST],
            stdinStdoutLevels: stdioLevels,
            level74Slug,
            allowedByPredicate: j3AllowedIds,
            level74Allowed: isJ3StdinStdoutAllowed('74', campaignLevels, catalogBySlug),
        },
        rows,
    };

    return { dossier, audit, problemsById, campaign, catalog, catalogBySlug, harnessVariantChecks };
}

function stableStringifyLf(obj) {
    return `${JSON.stringify(obj, null, 2)}\n`.replace(/\r\n/g, '\n');
}

export function writeDossierFile(dossier, rootDir = DEFAULT_ROOT) {
    const target = path.join(rootDir, DOSSIER_RELATIVE_PATH);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, stableStringifyLf(dossier), { encoding: 'utf8' });
    return target;
}

export { composeFunctionSource, VARIANT_SOLVERS };

async function main() {
    const args = process.argv.slice(2);
    const auditResult = buildCurriculumAudit({ runReferenceHarness: true });
    if (args.includes('--write-dossier')) {
        const out = writeDossierFile(auditResult.dossier);
        console.log(`WROTE ${path.relative(DEFAULT_ROOT, out).replaceAll('\\', '/')}`);
    }
    if (args.includes('--tc55-matrix')) {
        const m = runTc55LocalMatrix();
        fs.writeFileSync(process.env.TEMP ? path.join(os.tmpdir(), 'cn-tc55-matrix.json') : 'cn-tc55-matrix.json', stableStringifyLf(m), 'utf8');
        console.log(`TC55_MATRIX total=${m.matrix.length} ac=${m.matrix.filter((r) => r.verdict === 'AC').length} evidenceScope=${m.evidenceScope}`);
    }
    console.log(JSON.stringify({
        ok: auditResult.audit.ok,
        summary: auditResult.dossier.summary,
        recommendedOrder: auditResult.dossier.recommendedOrder,
        j3Gate: auditResult.dossier.j3Gate,
    }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
