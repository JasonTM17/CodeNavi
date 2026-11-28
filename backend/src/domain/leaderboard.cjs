'use strict';

/**
 * Compute practice standings from authoritative finished submit records.
 * Runs, validation jobs and unfinished/attempt-fenced records are excluded by
 * the caller's query; this reducer never mutates or increments stored counters.
 */
function computeLeaderboard(records, profiles, now = new Date()) {
    const names = new Map();
    for (const profile of profiles) {
        if (Number.isSafeInteger(profile.uid)) {
            names.set(profile.uid, typeof profile.displayName === 'string' ? profile.displayName : null);
        }
    }
    const rows = new Map();
    for (const record of records) {
        if (!Number.isSafeInteger(record.uid) || !Number.isSafeInteger(record.pid)) continue;
        const context = record.codenavi || {};
        if (!(context.createdAt instanceof Date)) continue;
        if (!rows.has(record.uid)) {
            rows.set(record.uid, {
                uid: record.uid,
                displayName: names.get(record.uid) || null,
                solvedPids: new Set(),
                solved: 0,
                submissions: 0,
                accepted: 0,
                lastActivityAt: null,
            });
        }
        const row = rows.get(record.uid);
        row.submissions += 1;
        if (context.verdict === 'AC') {
            row.accepted += 1;
            row.solvedPids.add(record.pid);
        }
        if (!row.lastActivityAt || +context.createdAt > +row.lastActivityAt) {
            row.lastActivityAt = context.createdAt;
        }
    }
    const sorted = [...rows.values()].map((row) => ({
        uid: row.uid,
        displayName: row.displayName,
        solved: row.solvedPids.size,
        submissions: row.submissions,
        accepted: row.accepted,
        acceptanceRate: row.submissions ? Math.round((row.accepted / row.submissions) * 1000) / 10 : 0,
        lastActivityAt: row.lastActivityAt,
    })).sort((left, right) =>
        right.solved - left.solved ||
        left.submissions - right.submissions ||
        (+left.lastActivityAt - +right.lastActivityAt) ||
        left.uid - right.uid,
    );
    let previousKey = null;
    let previousRank = 0;
    return {
        generatedAt: now,
        rows: sorted.map((row, index) => {
            const key = `${row.solved}:${row.submissions}`;
            const rank = key === previousKey ? previousRank : index + 1;
            previousKey = key;
            previousRank = rank;
            return { rank, ...row };
        }),
    };
}

module.exports = { computeLeaderboard };
