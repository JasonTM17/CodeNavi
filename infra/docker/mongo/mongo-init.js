// Executed by the official Mongo image only on an empty database volume.
const fs = require('node:fs');
const applicationDb = db.getSiblingDB('codenavi');
applicationDb.createUser({
    user: 'codenavi_app',
    pwd: fs.readFileSync('/run/codenavi-mongo/app', 'utf8').trim(),
    roles: [{ role: 'readWrite', db: 'codenavi' }],
});
