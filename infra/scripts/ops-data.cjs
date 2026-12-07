'use strict';
// Read-only operational inspection. No source, identities or credentials are printed.
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { MongoClient } = require('mongodb');
const { ACTIVE } = require('../../backend/src/domain/validation.cjs');

(async () => {
    const uri =
        process.env.CODENAVI_MONGO_URL ||
        JSON.parse(
            readFileSync(
                resolve(process.env.CODENAVI_DATA_DIR || '/data/codenavi', 'config.json'),
                'utf8',
            ),
        ).uri;
    const dbName = process.env.CODENAVI_MONGO_DB || 'codenavi';
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
        await client.connect();
        const db = client.db(dbName);
        const active = await db.collection('records').countDocuments({
            $or: [
                { 'codenavi.lifecycle': { $in: ACTIVE } },
                { 'codenavi.cleanupPending': true },
            ],
        });
        const reservations = await db
            .collection('codenavi.operations')
            .countDocuments({ readyAt: { $exists: false } });
        const validations = await db
            .collection('codenavi.revisions')
            .countDocuments({ $or: [{ validationActive: true }, { validationCleanupPending: true }] });
        const collections = [
            'problems',
            'records',
            'bookmarks',
            'tasks',
            'codenavi.revisions',
            'codenavi.operations',
            'codenavi.publications',
            'codenavi.audit',
            'codenavi.auth.users',
            'codenavi.auth.sessions',
            'codenavi.auth.counters',
        ];
        const counts = {};
        for (const name of collections) counts[name] = await db.collection(name).countDocuments();
        console.log(
            JSON.stringify({
                activeOrCleanupPending: active,
                pendingReservations: reservations,
                activeValidations: validations,
                counts,
            }),
        );
        if (process.argv[2] === 'drain' && (active || reservations || validations)) process.exitCode = 3;
    } finally {
        await client.close();
    }
})().catch(() => {
    console.error('Operational database inspection failed; no connection details printed.');
    process.exitCode = 2;
});
