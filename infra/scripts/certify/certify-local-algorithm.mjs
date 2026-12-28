#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    certifySubject,
    exitCodeForCertificationError,
    isDirectInvocation,
} from './certify-common.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export function algorithmSubject(argv = process.argv) {
    const fullScan = argv.includes('--all');
    return {
        label: 'Algorithm',
        bootstrapEntry: './tests/algorithm/live-matrix.ts',
        evidenceFileName: 'algorithm-evidence.json',
        buildTargets: ['sandbox', 'web'],
        activateServices: ['web', 'gateway'],
        preCommitEnv: ['GO_JUDGE_METRICS_URL=http://sandbox:5052/metrics'],
        postDigestEnv: ({ evidenceContainerPath }) => [
            `CODENAVI_ALGORITHM_EVIDENCE=${evidenceContainerPath}`,
            ...(fullScan ? ['CODENAVI_ALGORITHM_ALL=1'] : []),
        ],
        fragmentUpdates: ({ commit, imageDigest, evidenceDigest }) => ({
            CODENAVI_SOURCE_COMMIT: commit,
            CODENAVI_GOJUDGE_URL: 'http://sandbox:5050',
            CODENAVI_GOJUDGE_ATTESTATION: '/run/codenavi-certificates/algorithm-evidence.json',
            CODENAVI_GOJUDGE_EVIDENCE_SHA256: evidenceDigest,
            CODENAVI_RUNTIME_IMAGE_DIGEST: imageDigest,
        }),
    };
}

export async function certifyAlgorithm(options = {}) {
    const argv = options.argv ?? process.argv;
    return certifySubject({
        subject: algorithmSubject(argv),
        options,
        argv,
        defaultRoot: ROOT,
    });
}

async function main(argv = process.argv) {
    try {
        await certifyAlgorithm({ argv });
        return 0;
    } catch (error) {
        return exitCodeForCertificationError(error);
    }
}

if (isDirectInvocation(import.meta.url)) {
    process.exitCode = await main(process.argv);
}
