// /version can stay healthy after the kernel stops accepting new cgroups.
// Run a fixed, bounded command through the same queue used for submissions.
const request = {
    cmd: [{
        args: ['/usr/bin/printf', 'ready'],
        files: [{ content: '' }, { name: 'stdout', max: 128 }, { name: 'stderr', max: 128 }],
        cpuLimit: 250_000_000, clockLimit: 1_000_000_000,
        memoryLimit: 32 * 1024 * 1024, procLimit: 4,
    }],
};

try {
    const response = await fetch('http://127.0.0.1:5050/run', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request), redirect: 'error', signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) {
        process.exitCode = 1;
    } else {
        const payload = await response.json();
        const result = Array.isArray(payload) ? payload[0] : null;
        if (result?.status !== 'Accepted' || result.exitStatus !== 0 || result.files?.stdout !== 'ready') {
            process.exitCode = 1;
        }
    }
} catch {
    process.exitCode = 1;
}
