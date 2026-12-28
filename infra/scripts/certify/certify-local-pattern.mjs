#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    certifySubject,
    exitCodeForCertificationError,
    isDirectInvocation,
} from './certify-common.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export function patternSubject() {
    return {
        label: 'Design Pattern',
        bootstrapEntry: './tests/patterns/gojudge-matrix.ts',
        evidenceFileName: 'pattern-evidence.json',
        buildTargets: ['sandbox', 'web'],
        activateServices: ['web', 'gateway'],
        preCommitEnv: [],
        postDigestEnv: ({ evidenceContainerPath }) => [
            `CODENAVI_PATTERN_EVIDENCE=${evidenceContainerPath}`,
        ],
        fragmentUpdates: ({ commit, imageDigest, evidenceDigest }) => ({
            CODENAVI_SOURCE_COMMIT: commit,
            CODENAVI_PATTERN_GOJUDGE_URL: 'http://sandbox:5050',
            CODENAVI_PATTERN_ATTESTATION: '/run/codenavi-certificates/pattern-evidence.json',
            CODENAVI_PATTERN_EVIDENCE_SHA256: evidenceDigest,
            CODENAVI_RUNTIME_IMAGE_DIGEST: imageDigest,
        }),
    };
}

export async function certifyPattern(options = {}) {
    const argv = options.argv ?? process.argv;
    return certifySubject({
        subject: patternSubject(),
        options,
        argv,
        defaultRoot: ROOT,
    });
}

async function main(argv = process.argv) {
    try {
        await certifyPattern({ argv });
        return 0;
    } catch (error) {
        return exitCodeForCertificationError(error);
    }
}

if (isDirectInvocation(import.meta.url)) {
    process.exitCode = await main(process.argv);
}
