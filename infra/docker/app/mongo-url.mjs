// One MongoDB URI builder for every container role. Two templates is how a split deployment ends up
// with a web tier on one database and a judging tier on another.
export const MONGO_DB = 'codenavi';
export const MONGO_APP_USER = 'codenavi_app';

export function mongoUrlFromSecrets(password, host = process.env.CODENAVI_MONGO_HOST || 'mongo') {
    return `mongodb://${MONGO_APP_USER}:${encodeURIComponent(password)}@${host}:27017/${MONGO_DB}?authSource=${MONGO_DB}`;
}
