'use strict';
// Static deployment-shape regression; `docker compose config` remains the runtime gate.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');

const compose = readFileSync('infra/docker/compose.yaml', 'utf8');

function serviceBlock(name) {
    const start = compose.indexOf(`\n  ${name}:`);
    assert.notEqual(start, -1, `service ${name} missing from compose.yaml`);
    const rest = compose.slice(start + 1);
    const end = rest.search(/\n {2}\S|\nnetworks:/);
    return rest.slice(0, end === -1 ? rest.length : end);
}

test('tmpfs mounts use explicit list entries rather than ambiguous flow scalars', () => {
    assert.doesNotMatch(compose, /tmpfs:\s*\[/);
    const entries = [...compose.matchAll(/^\s+- (["']?)(\/[^\s"']*)\1\s*$/gm)].map((match) => match[2]);
    for (const required of ['/data', '/config', '/tmp:size=128m', '/var/tmp:size=32m']) {
        assert.ok(entries.some((entry) => entry === required || entry.startsWith(`${required},`)
            || entry.startsWith(`${required}:`)), `${required} missing`);
    }
    // A33: the gateway's writable mounts carry an explicit size cap, noexec/nosuid.
    const gateway = serviceBlock('gateway');
    const gatewayTmpfs = [...gateway.matchAll(/^\s+- (\/[^:\n]+):([^\n]*)$/gm)].map((match) => `${match[1]}:${match[2]}`);
    for (const mount of ['/data', '/config']) {
        const entry = gatewayTmpfs.find((candidate) => candidate.startsWith(`${mount}:`));
        assert.ok(entry, `gateway tmpfs ${mount} must declare its options`);
        assert.match(entry, /size=/);
        assert.match(entry, /noexec/);
        assert.match(entry, /nosuid/);
    }
});

test('spring-server runs non-root read-only with cap_drop ALL and connects to postgres over internal database network', () => {
    const spring = serviceBlock('spring-server');
    assert.match(spring, /context:\s*\.\.\/\.\.\/apps\/server/);
    assert.match(spring, /dockerfile:\s*Dockerfile/);
    assert.match(spring, /repo-web:\s*\.\.\/\.\.\/apps\/web/);
    assert.match(spring, /CODENAVI_WEB_DIR:\s*\/app\/web/);
    assert.match(spring, /CODENAVI_CONTENT_SEED_ON_STARTUP:/);
    assert.match(spring, /CODENAVI_OUTBOX_ENABLED:/);
    assert.match(spring, /CODENAVI_REQUEUE_SCHEDULER_ENABLED:/);
    assert.match(spring, /DEEPSEEK_API_KEY:/);
    assert.match(spring, /read_only:\s*true/);
    assert.match(spring, /cap_drop:\s*\[ALL\]/);
    assert.match(spring, /no-new-privileges:true/);
    assert.match(spring, /CODENAVI_PG_URL:/);
    assert.match(spring, /postgres:\s*\{condition:\s*service_healthy\}/);
    assert.match(spring, /networks:\s*\[[^\]]*\bdatabase\b/);

    const pg = serviceBlock('postgres');
    assert.match(pg, /postgres:17-bookworm@sha256:/);
    assert.match(pg, /--data-checksums/);
    assert.match(pg, /synchronous_commit=on/);
    assert.match(pg, /networks:\s*\[database\]/);
    assert.match(compose, /database:\s*\{internal:\s*true\}/);
    assert.match(compose, /control:\s*\{internal:\s*true\}/);

    // C10: production resource math + graceful shutdown + CSP switch wiring.
    assert.match(spring, /pids_limit:\s*512/);
    assert.match(spring, /mem_limit:\s*1\.5g/);
    assert.match(spring, /stop_grace_period:\s*35s/);
    assert.match(spring, /CODENAVI_CSP_REPORT_ONLY:\s*\$\{CODENAVI_CSP_REPORT_ONLY:-false\}/);
    const dockerfile = readFileSync('apps/server/Dockerfile', 'utf8');
    assert.match(dockerfile, /-XX:MaxRAMPercentage=55\.0/);
    assert.match(dockerfile, /-Xss256k/);
    const appYml = readFileSync('apps/server/app/src/main/resources/application.yml', 'utf8');
    assert.match(appYml, /connection-timeout:\s*4000/);
    assert.match(appYml, /timeout-per-shutdown-phase:\s*20s/);
    assert.match(appYml, /max:\s*64/);
    const pgbouncer = serviceBlock('pgbouncer');
    assert.match(pgbouncer, /DB_USER:\s*\$\{CODENAVI_PG_USER:-codenavi_app\}/);
    assert.match(pgbouncer, /AUTH_TYPE:\s*scram-sha-256/);
    assert.match(pgbouncer, /AUTH_FILE:\s*\/etc\/pgbouncer\/userlist\.txt/);
    assert.match(pgbouncer, /apps\/server\/docker\/pgbouncer\.ini:\/etc\/pgbouncer\/pgbouncer\.ini:ro/);
    const pgbouncerIni = readFileSync('apps/server/docker/pgbouncer.ini', 'utf8');
    assert.match(pgbouncerIni, /auth_type\s*=\s*scram-sha-256/);
    assert.match(pgbouncerIni, /auth_file\s*=\s*\/etc\/pgbouncer\/userlist\.txt/);
    assert.match(pgbouncerIni, /reserve_pool_timeout\s*=\s*1\b/);
    const postgresPrimary = serviceBlock('postgres-primary');
    assert.doesNotMatch(postgresPrimary, /statement_timeout=5s/, 'statement_timeout must be per-role, not cluster-wide');
});

test('polyglot profile isolates redis-cache and mongo-projection behind --profile polyglot', () => {
    assert.match(serviceBlock('redis-cache'), /profiles:\s*\[[^\]]*\bpolyglot\b[^\]]*\]/, 'redis-cache');
    assert.match(serviceBlock('mongo-projection'), /profiles:\s*\[polyglot\]/, 'mongo-projection');
    const spring = serviceBlock('spring-server');
    assert.match(spring, /redis-cache:\s*\{condition:\s*service_healthy,\s*required:\s*false\}/);
});

function composeServices(text) {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((line) => /^services:\s*$/.test(line));
    const blocks = {};
    if (start === -1) return blocks;
    let current = null;
    let buffer = [];
    for (let index = start + 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (/^[A-Za-z]/.test(line)) break;
        const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
        if (header) {
            if (current) blocks[current] = buffer.join('\n');
            current = header[1];
            buffer = [];
            continue;
        }
        if (current) buffer.push(line);
    }
    if (current) blocks[current] = buffer.join('\n');
    return blocks;
}

function dependenciesOf(block) {
    const section = /^\s+depends_on:\s*\n((?:[ \t]+[^\n]*\n?)*)/m.exec(block);
    if (!section) return [];
    return [...section[1].matchAll(/^([ \t]+)([A-Za-z0-9_-]+):\s*(\{.*\}|.*)$/gm)].map((match) => match[2]);
}

function startupCycleEdges(services) {
    const edges = new Map();
    for (const [name, block] of Object.entries(services)) {
        const declared = dependenciesOf(block);
        edges.set(name, declared.filter((target) => Object.hasOwn(services, target)));
    }
    return edges;
}

function findStartupCycle(edges) {
    const state = new Map();
    const stack = [];
    const walk = (name) => {
        if (state.get(name) === 'done') return null;
        if (state.get(name) === 'active') return [...stack.slice(stack.indexOf(name)), name].join(' -> ');
        state.set(name, 'active');
        stack.push(name);
        for (const target of edges.get(name) ?? []) {
            const cycle = walk(target);
            if (cycle) return cycle;
        }
        stack.pop();
        state.set(name, 'done');
        return null;
    };
    for (const name of edges.keys()) {
        const cycle = walk(name);
        if (cycle) return cycle;
    }
    return null;
}

test('A01 judge startup order is acyclic: spring-server never waits for a judge worker', () => {
    const spring = serviceBlock('spring-server');
    assert.doesNotMatch(
        spring,
        /sql-worker:\s*\{condition/,
        'spring-server must not wait for sql-worker: the worker heartbeats Spring before Spring is allowed to start',
    );
    const sql = serviceBlock('sql-worker');
    assert.match(sql, /profiles:\s*\[judge\]/);
    assert.match(sql, /depends_on:[\s\S]*spring-server:\s*\{condition:\s*service_healthy,\s*required:\s*false\}/);
    assert.match(sql, /depends_on:[\s\S]*sql-sandbox-pg:\s*\{condition:\s*service_healthy\}/);
    assert.match(spring, /postgres:\s*\{condition:\s*service_healthy\}/);
    assert.match(spring, /healthcheck:/);
    assert.doesNotMatch(spring, /sandbox:/, 'the privileged sandbox service is retired');
    assert.match(serviceBlock('sql-worker'), /healthcheck:[\s\S]*\/tmp\/sql-worker-alive/);
    assert.doesNotMatch(sql, /127\.0\.0\.1:8110\/healthz/, 'the pull worker never listens on 8110');

    const cycle = findStartupCycle(startupCycleEdges(composeServices(compose)));
    assert.equal(cycle, null, `compose depends_on must stay acyclic, found ${cycle}`);
});

test('A04 postgres-replica and both SQL sandboxes start non-root inside cap_drop ALL', () => {
    const replica = serviceBlock('postgres-replica');
    assert.match(replica, /user:\s*"999:999"/, 'postgres refuses to run as UID 0');
    assert.match(replica, /chmod 700 \/var\/lib\/postgresql\/data/);
    assert.match(replica, /exec postgres -c hot_standby=on/);

    for (const name of ['sql-sandbox-pg', 'sql-sandbox-mysql']) {
        const block = serviceBlock(name);
        assert.match(block, /user:\s*"999:999"/, `${name} must not rely on root-only CHOWN/SETUID entrypoint steps`);
        assert.match(block, /cap_drop:\s*\[ALL\]/, `${name} keeps cap_drop ALL`);
        const entries = [...block.matchAll(/^\s+- (\/[^:\n]+):([^\n]*)$/gm)].map((match) => `${match[1]}:${match[2]}`);
        assert.ok(entries.length >= 3, `${name} declares its writable tmpfs mounts`);
        assert.ok(entries.some((entry) => entry.startsWith('/tmp:')), `${name} needs a writable /tmp`);
        for (const entry of entries) {
            assert.match(entry, /noexec/, `${name} tmpfs ${entry} must stay noexec`);
            assert.match(entry, /uid=999,gid=999/, `${name} tmpfs ${entry} must be owned by the runtime uid`);
        }
    }
});

test('compose judge profile is least privilege: no privileged service, no docker socket, no GID 0 fallback', () => {
    assert.doesNotMatch(compose, /privileged:\s*true/);
    assert.doesNotMatch(compose, /\/var\/run\/docker\.sock/);
    assert.doesNotMatch(compose, /CODENAVI_DOCKER_GID:-0/);
    assert.doesNotMatch(compose, /DOCKER_CLI_IMAGE/);
    assert.doesNotMatch(compose, /^\s*group_add:/m);
    assert.doesNotMatch(compose, /--port, '8110'|--port=8110|:8110/);
    assert.equal([...compose.matchAll(/docker\.sock/g)].length, 0);
});

test('SQL judging runs as a pull worker against internal-only ephemeral schema containers', () => {
    const sql = serviceBlock('sql-worker');
    assert.match(sql, /command:\s*\[pull-worker\]/, 'the default command must be pull-worker');
    assert.match(sql, /CODENAVI_SQL_SANDBOX_MODE:\s*ephemeral/);
    assert.match(sql, /CODENAVI_PG_SANDBOX_HOST:\s*sql-sandbox-pg/);
    assert.match(sql, /CODENAVI_MYSQL_SANDBOX_HOST:\s*sql-sandbox-mysql/);
    assert.match(sql, /CODENAVI_SPRING_URL:\s*\$\{CODENAVI_SPRING_URL:-http:\/\/spring-server:8080\}/);
    assert.match(sql, /CODENAVI_WORKER_TOKEN:/);
    assert.match(sql, /CODENAVI_SQL_CONTENT_ROOT:\s*\/app\/content\/problems/);
    assert.match(sql, /depends_on:[\s\S]*sql-sandbox-pg:\s*\{condition:\s*service_healthy\}/);
    assert.match(sql, /networks:\s*\[[^\]]*\bsqlsandbox\b/);
    assert.match(sql, /read_only:\s*true/);
    assert.match(sql, /cap_drop:\s*\[ALL\]/);
    assert.doesNotMatch(sql, /secrets:\s*\[sql_token\]|sql-entrypoint/);
    assert.ok(sql.includes('${CODENAVI_SQL_SLOT_ROOT:-/var/lib/codenavi-sql/slots}:${CODENAVI_SQL_SLOT_ROOT:-/var/lib/codenavi-sql/slots}'));
    assert.ok(sql.includes('../../content/problems:/app/content/problems:ro'));

    const pg = serviceBlock('sql-sandbox-pg');
    assert.match(pg, /postgres:17-bookworm@sha256:/);
    assert.match(pg, /networks:\s*\[sqlsandbox\]/);
    assert.match(pg, /read_only:\s*true/);
    assert.match(pg, /cap_drop:\s*\[ALL\]/);
    assert.match(pg, /healthcheck:[\s\S]*psql/);
    // A readiness probe that does not name a role checks only "the server answers", and
    // pg_isready then defaults to the OS user `postgres` - which POSTGRES_USER replaced in
    // this image. That combination reports healthy while logging `FATAL: role "postgres"
    // does not exist`, and sql-worker gates on service_healthy. Naming a role is not enough
    // either: `pg_isready -U <missing role>` still exits 0 (measured), so the sandbox probe
    // must run a real login + query.
    for (const [index, line] of compose.split(/\r?\n/).entries()) {
        if (!line.includes('pg_isready')) continue;
        if (line.trimStart().startsWith('#')) continue;
        assert.match(
            line,
            /pg_isready -U \S+/,
            `compose.yaml:${index + 1} runs pg_isready without -U, so the probe cannot even name its role`,
        );
    }
    assert.match(
        pg,
        /\n\s*test: \[CMD-SHELL, "psql -U \S+ -d postgres -tAc 'SELECT 1'"\]/,
        'the sandbox probe command itself must be a real login + query',
    );
    assert.doesNotMatch(
        pg,
        /\n\s*test: \[[^\]]*pg_isready/,
        'pg_isready cannot fail on a bad role, so it cannot gate sql-worker',
    );
    assert.doesNotMatch(pg, /ports:/);

    const mysql = serviceBlock('sql-sandbox-mysql');
    assert.match(mysql, /mysql:8\.4@sha256:/);
    assert.match(mysql, /networks:\s*\[sqlsandbox\]/);
    assert.match(mysql, /healthcheck:/);
    assert.doesNotMatch(mysql, /ports:/);

    assert.match(compose, /sqlsandbox:\s*\{internal:\s*true\}/);

    const dockerfile = readFileSync('workers/sql/Dockerfile', 'utf8');
    assert.doesNotMatch(dockerfile, /DOCKER_CLI_IMAGE|COPY --from=docker_cli/, 'no Docker CLI in the worker image');
    assert.doesNotMatch(dockerfile, /EXPOSE 8110/, 'no published worker port');
    assert.match(dockerfile, /^CMD \["pull-worker"\]$/m);
    assert.match(dockerfile, /apt-get install -y --no-install-recommends git/);
    assert.match(dockerfile, /mkdir -p \/var\/lib\/codenavi-sql\/slots && chown -R 1000:1000 \/var\/lib\/codenavi-sql/);
    const cli = readFileSync('workers/sql/src/codenavi_sql/cli.py', 'utf8');
    assert.match(cli, /\["git", "rev-parse", "HEAD"\]/);
    assert.match(cli, /\["git", "status", "--porcelain=v1", "--untracked-files=all"\]/);
    assert.match(cli, /pull-worker/);
});

test('go-runner judge profile keeps containment posture, bridge wiring and the LLM default OFF', () => {
    const runner = serviceBlock('go-runner');
    assert.match(runner, /profiles:\s*\[judge\]/, 'go-runner must stay opt-in under --profile judge');
    assert.match(runner, /user:\s*"\$\{CODENAVI_RUNNER_UID:-10001\}:\$\{CODENAVI_RUNNER_GID:-10001\}"/);
    assert.doesNotMatch(runner, /user:\s*['"]?(?:root|0)(?::0)?['"]?\s*$/m, 'go-runner must not run as root');
    assert.match(runner, /cap_drop:\s*\[ALL\]/);
    assert.match(runner, /no-new-privileges:true/);
    assert.match(runner, /seccomp:\s*\.\/sandbox\/seccomp-go-runner\.json/);
    assert.doesNotMatch(runner, /seccomp:\s*unconfined/);
    assert.match(runner, /read_only:\s*true/);
    assert.match(runner, /pids_limit:\s*256/);
    assert.match(runner, /mem_limit:\s*2g/);
    assert.match(runner, /cgroup:\s*private/);
    assert.match(runner, /networks:\s*\[control\]/);
    assert.match(runner, /CODENAVI_SPRING_URL:\s*\$\{CODENAVI_SPRING_URL:-http:\/\/spring-server:8080\}/);
    assert.match(runner, /CODENAVI_WORKER_TOKEN_FILE:\s*\/run\/secrets\/worker_token/);
    assert.doesNotMatch(runner, /CODENAVI_WORKER_TOKEN:/, 'go-runner must not receive the raw token env variable');
    assert.match(runner, /secrets:\s*\n\s*- source:\s*worker_token[\s\S]*?uid:\s*"10001"[\s\S]*?gid:\s*"10001"[\s\S]*?mode:\s*0?400/);
    assert.match(compose, /^secrets:\s*$/m, 'top-level secrets block is required');
    assert.match(compose, /worker_token:\s*\n\s*file:\s*\$\{CODENAVI_STATE_ROOT:-\.\.\/\.\.\/\.codenavi\}\/secrets\/worker-token/);
    assert.match(runner, /CODENAVI_WORKSPACE_ROOT:\s*\/tmp\/ws/);
    assert.match(runner, /dockerfile:\s*workers\/go-runner\/Dockerfile/);
    assert.doesNotMatch(runner, /DEEPSEEK_API_KEY/, 'judge runner never receives tutor credentials');
    assert.doesNotMatch(runner, /privileged:\s*true/);

    assert.doesNotMatch(compose, /CODENAVI_TUTOR_LLM_ENABLED:-true/);
    assert.match(serviceBlock('spring-server'), /CODENAVI_TUTOR_LLM_ENABLED:\s*\$\{CODENAVI_TUTOR_LLM_ENABLED:-false\}/);

    const dockerfile = readFileSync('workers/go-runner/Dockerfile', 'utf8');
    assert.match(dockerfile, /golang:[0-9.]+-bookworm@sha256:[0-9a-f]{64}/, 'builder image must be digest-pinned');
    assert.match(dockerfile, /debian:[a-z]+-slim@sha256:[0-9a-f]{64}/, 'runtime image must be digest-pinned');
    assert.match(dockerfile, /go build[^\n]*-o \/out\/go-runner \.\/cmd\/go-runner/);
    const buildLine = dockerfile.split('\n').find((line) => line.trimStart().startsWith('RUN go build'));
    assert.ok(buildLine, 'Dockerfile must build the runner explicitly');
    assert.doesNotMatch(buildLine, /-tags/, 'production runner builds without -tags audit');
    assert.match(dockerfile, /^USER 10001:10001$/m);

    const seccomp = JSON.parse(readFileSync('infra/docker/sandbox/seccomp-go-runner.json', 'utf8'));
    assert.equal(seccomp.defaultAction, 'SCMP_ACT_ERRNO');
    const rules = seccomp.syscalls || [];
    const denied = new Set(rules.filter((rule) => rule.action === 'SCMP_ACT_ERRNO').flatMap((rule) => rule.names || []));
    const allowed = new Set(rules.filter((rule) => rule.action === 'SCMP_ACT_ALLOW').flatMap((rule) => rule.names || []));
    for (const syscall of [
        'mount',
        'ptrace',
        'kexec_load',
        'bpf',
        'unshare',
        'setns',
        'userfaultfd',
        'keyctl',
        'perf_event_open',
        'open_by_handle_at',
    ]) {
        assert.ok(denied.has(syscall), `${syscall} must be denied by seccomp-go-runner.json`);
    }
    for (const action of rules) assert.notEqual(action.defaultAction, 'SCMP_ACT_ALLOW');
    const socketRules = rules.filter((rule) => rule.action === 'SCMP_ACT_ALLOW' && (rule.names || []).includes('socket'));
    assert.ok(socketRules.length >= 1, 'socket must be allowed only for bridge traffic');
    // A02: the type nibble is masked (0xF) so SOCK_RAW carries every flag combination
    // into the fail-closed default; only SOCK_STREAM (1) and SOCK_DGRAM (2) are allowed.
    assert.deepEqual(
        socketRules.map((rule) => rule.args.map((arg) => [arg.index, arg.op, arg.value, arg.valueTwo])),
        [
            [[1, 'SCMP_CMP_MASKED_EQ', 15, 1]],
            [[1, 'SCMP_CMP_MASKED_EQ', 15, 2]],
        ],
        'SOCK_RAW must be refused by masked socket rules (tests/infra/seccomp-allowlist.test.mjs proves the mask arithmetic)',
    );
    assert.ok(allowed.has('execve'), 'execve stays allowed so a toolchain variant can exec approved argv');
    assert.ok(allowed.has('clone'), 'clone stays allowed behind the namespace mask rule');
    const cloneRule = rules.find((rule) => (rule.names || []).includes('clone'));
    assert.deepEqual(cloneRule.args, [{ index: 0, value: 2114060288, valueTwo: 0, op: 'SCMP_CMP_MASKED_EQ' }]);
    assert.ok(denied.has('clone3'), 'clone3 must stay ENOSYS so clone is the only thread path');
});

test('bridge endpoints the go-runner compose wiring targets exist in the Spring client', () => {
    const client = readFileSync('workers/go-runner/internal/springclient/client.go', 'utf8');
    for (const endpoint of ['heartbeat', 'claim', 'renew', 'result', 'cancel', 'requeue']) {
        assert.match(client, new RegExp(`/internal/judging/${endpoint}`), endpoint);
    }
    assert.match(client, /\/internal\/judging\/tasks\//);
    assert.match(client, /X-CodeNavi-Worker-Token/);
});

test('SQL worker keeps bind mounts and installs the Git and slot-root prerequisites used by the CLI', () => {
    const sql = serviceBlock('sql-worker');
    assert.ok(sql.includes('${CODENAVI_SQL_SLOT_ROOT:-/var/lib/codenavi-sql/slots}:${CODENAVI_SQL_SLOT_ROOT:-/var/lib/codenavi-sql/slots}'));
    assert.doesNotMatch(sql, /CODENAVI_SQL_SLOT_VOLUME|_sql_slots/);
    const dockerfile = readFileSync('workers/sql/Dockerfile', 'utf8');
    assert.match(dockerfile, /apt-get install -y --no-install-recommends git/);
    assert.match(dockerfile, /mkdir -p \/var\/lib\/codenavi-sql\/slots && chown -R 1000:1000 \/var\/lib\/codenavi-sql/);
    const cli = readFileSync('workers/sql/src/codenavi_sql/cli.py', 'utf8');
    assert.match(cli, /\["git", "rev-parse", "HEAD"\]/);
    assert.match(cli, /\["git", "status", "--porcelain=v1", "--untracked-files=all"\]/);
});

// Phase 6 Step 6.2 web cutover: the legacy Node/Mongo container launcher is retired and the web
// image is a pure static apps/web bundle. Spring Boot stays the one runtime web path.
test('web image is a static apps/web bundle with zero apps/api, Node launcher or MongoDB wiring', () => {
    const dockerfile = readFileSync('infra/docker/app/Dockerfile.web', 'utf8');

    assert.doesNotMatch(dockerfile, /apps\/api/, 'Dockerfile.web must not copy or reference apps/api');
    assert.doesNotMatch(dockerfile, /web-entrypoint\.mjs|mongo-url\.mjs/, 'legacy launcher must be gone');
    assert.doesNotMatch(dockerfile, /mongodb|MONGO_URL|mongo_app_password|MongoClient/i, 'no MongoDB wiring');
    assert.doesNotMatch(dockerfile, /CODENAVI_ROLE|CODENAVI_SESSION_SECRET|CODENAVI_SQL_ENDPOINT/, 'no API/worker role wiring');
    assert.doesNotMatch(dockerfile, /sleep|yarn install|npm run start/, 'no app server bootstrap');
    assert.doesNotMatch(dockerfile, /ENTRYPOINT[^\n]*node/i, 'no Node entrypoint');
    assert.doesNotMatch(dockerfile, /CMD[^\n]*node/i, 'no Node command');

    assert.match(dockerfile, /FROM \$\{NODE_IMAGE\} AS bundle/, 'a Node stage exists only to build apps/web');
    assert.match(dockerfile, /COPY apps\/web \.\/apps\/web/, 'apps/web is the only app source copied');
    assert.match(dockerfile, /node apps\/web\/build\.mjs/, 'the bundle stage runs the apps/web build script');
    assert.match(dockerfile, /nginx-unprivileged:[0-9.]+-alpine@sha256:[0-9a-f]{64}/, 'static runtime is digest-pinned');
    assert.match(dockerfile, /node:[0-9]+-bookworm-slim@sha256:[0-9a-f]{64}/, 'bundle stage image must be digest-pinned');
    assert.match(dockerfile, /COPY --from=bundle[^\n]*\/usr\/share\/nginx\/html\/codenavi/, 'static output lands in the nginx doc root');
    assert.match(dockerfile, /^USER 101:101$/m, 'static runtime runs as the unprivileged nginx user');
    assert.match(dockerfile, /EXPOSE 8080/);
    assert.match(dockerfile, /HEALTHCHECK[^\n]*127\.0\.0\.1:8080\/healthz/);

    assert.equal(existsSync('infra/docker/app/web-entrypoint.mjs'), false, 'web-entrypoint.mjs must be deleted');
    assert.equal(existsSync('infra/docker/app/mongo-url.mjs'), false, 'mongo-url.mjs must be deleted');

    // No compose service builds or runs the bundle image: Spring is the deployed web path.
    assert.doesNotMatch(compose, /dockerfile:\s*infra\/docker\/app\/Dockerfile\.web/);
});

test('Spring Boot remains the served web path for the SPA after the bundle cutover', () => {
    const springDockerfile = readFileSync('apps/server/Dockerfile', 'utf8');
    assert.match(springDockerfile, /repo-web[^\n]*\.\s\/app\/web|COPY --from=repo-web[^\n]*\.\s\/app\/web/);
    assert.match(springDockerfile, /ENV CODENAVI_WEB_DIR=\/app\/web/);
    assert.match(springDockerfile, /ENTRYPOINT\s*\["java"/);
    assert.doesNotMatch(springDockerfile, /apps\/api/, 'the Spring image never copies the legacy backend');

    const spring = serviceBlock('spring-server');
    assert.match(spring, /CODENAVI_WEB_DIR:\s*\/app\/web/);
    assert.match(spring, /repo-web:\s*\.\.\/\.\.\/apps\/web/);
    assert.match(spring, /healthcheck:[\s\S]*\/healthz/);

    assert.ok(existsSync('apps/server/app/src/main/kotlin/vn/codenavi/app/web/WebStaticController.kt'), 'SPA controller');
    const controller = readFileSync('apps/server/app/src/main/kotlin/vn/codenavi/app/web/WebStaticController.kt', 'utf8');
    assert.match(controller, /@GetMapping\("\/codenavi\/src\/\*\*"\)/);
});
