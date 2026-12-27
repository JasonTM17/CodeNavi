import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const webRoot = dirname(fileURLToPath(import.meta.url));
const entry = resolve(webRoot, 'src/components/antd/index.tsx');
const outDir = resolve(webRoot, 'dist');
const outfile = resolve(outDir, 'antd-ui.js');

mkdirSync(outDir, { recursive: true });

await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    jsx: 'automatic',
    define: {
        'process.env.NODE_ENV': '"production"',
    },
    legalComments: 'none',
    logLevel: 'info',
});
