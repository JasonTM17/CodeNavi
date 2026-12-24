export function fixturePathKind(info) {
    if (info.isSymbolicLink()) return 'symlink';
    if (info.isDirectory()) return 'directory';
    if (info.isFile()) return 'file';
    return 'other';
}

export function fixtureAccessError(info, platform = process.platform) {
    if (info === null || info === undefined) return 'fixture file does not exist';
    if (info.isSymbolicLink()) return 'fixture must not be a symlink';
    if (!info.isFile()) return 'fixture must be a regular file';
    if (platform !== 'win32' && (info.mode & 0o077) !== 0) {
        return 'fixture must be private to the owner (0600)';
    }
    return null;
}
