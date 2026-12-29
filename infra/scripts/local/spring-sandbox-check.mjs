// Exercise the same go-judge client and endpoint that will run the submission.
// These bounded local checks do not issue a production runtime attestation.
export async function checkLocalSandbox(client) {
    const limits = { cpuMs: 1000, wallMs: 5000, outputBytes: 1024, memoryMb: 256, pids: 32 };
    const probe = {
        runtime: 'javascript',
        files: { 'check.cjs': [
            "const action = require('fs').readFileSync(0,'utf8');",
            "if (action === 'slow') setTimeout(() => {}, 4000);",
            "else if (action === 'cpu') { const end = Date.now()+3000; while(Date.now()<end){} }",
            "else if (action === 'output') process.stdout.write('a'.repeat(65536));",
            "else process.stdout.write('ready');",
        ].join('\n') },
        runArgv: ['/usr/bin/node', 'check.cjs'],
    };
    const signal = AbortSignal.timeout(11000);
    const artifact = await client.compile(probe, limits, signal);
    let primaryError;
    try {
        const run = (input, budget = limits) => client.run(artifact, input, budget, signal);
        const ready = await run('ready');
        if (ready.verdict !== 'OK' || ready.stdout !== 'ready') throw new Error('Sandbox execution check failed');
        const cpu = await run('cpu', { ...limits, cpuMs: 120 });
        const output = await run('output');
        const resourceLimitsVerified = cpu.verdict === 'TLE' && output.verdict === 'OLE';
        if (!resourceLimitsVerified) throw new Error('Sandbox limit checks failed');
        const cancel = new AbortController();
        const reason = new Error('Local cancellation probe');
        const started = performance.now();
        const timer = setTimeout(() => cancel.abort(reason), 250);
        let cancellationVerified = false;
        let cancelError;
        try {
            await client.run(artifact, 'slow', limits, cancel.signal);
        } catch (error) {
            cancelError = error;
            cancellationVerified = error === reason && cancel.signal.aborted && performance.now() - started < 3000;
        } finally {
            clearTimeout(timer);
        }
        if (!cancellationVerified) {
            const detail = cancelError instanceof Error && cancelError.message
                ? `: ${cancelError.message}` : '';
            throw new Error(`Sandbox did not confirm cancellation${detail}`, cancelError ? { cause: cancelError } : undefined);
        }
        return { resourceLimitsVerified, cancellationVerified };
    } catch (error) {
        primaryError = error;
        throw error;
    } finally {
        try {
            await client.dispose(artifact);
        } catch (disposeError) {
            if (!primaryError) throw disposeError;
        }
    }
}
