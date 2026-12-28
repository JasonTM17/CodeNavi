import { spawnSync } from 'node:child_process';

export const createLocalCommand = (root) => (args, options = {}) => {
    const result = spawnSync(args[0], args.slice(1), {
        cwd: root,
        encoding: 'utf8',
        stdio: options.inherit ? 'inherit' : 'pipe',
        env: options.env || process.env,
    });
    if (result.status !== 0) {
        if (!options.inherit) {
            process.stderr.write(result.stderr || '');
            process.stdout.write(result.stdout || '');
        }
        throw new Error(`Command failed: ${args[0]} (${result.error?.code ?? result.signal ?? result.status})`);
    }
    return (result.stdout || '').trim();
};
