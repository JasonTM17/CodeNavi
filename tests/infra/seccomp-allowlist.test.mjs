/**
 * Static proof for infra/docker/sandbox/seccomp-go-runner.json (audit finding A02).
 *
 * The judge runner and its four toolchains (g++, javac/java, node, python3) cannot
 * even be exec'd under a deny-by-default profile that lacks the dynamic-loader and
 * runtime primitives (openat/mmap/mprotect/... see the mandatory list below), and a
 * `SCMP_CMP_NE 3` socket rule is bypassed by `SOCK_RAW | SOCK_CLOEXEC`.
 *
 * This test evaluates the profile the way libseccomp does: multiple comparisons in
 * one rule are ANDed, an allow rule only matches when every comparison matches, and
 * anything not matched falls through to the fail-closed defaultAction.
 *
 * Live enforcement inside a real Linux kernel is NOT_RUN here; the exact CI command
 * is in the A02 report of the audit plan (docs/security-phase02.md documents the
 * static-only limitation).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PROFILE_PATH = resolve(
    process.env.CODENAVI_SECCOMP_PROFILE
        ?? resolve(import.meta.dirname, '../../infra/docker/sandbox/seccomp-go-runner.json'),
);
const PROFILE = JSON.parse(readFileSync(PROFILE_PATH, 'utf8'));

// SOCK_* type constants (asm-generic) and the flag bits that share arg1.
const SOCK_TYPE_MASK = 0xf;
const SOCK_STREAM = 1;
const SOCK_DGRAM = 2;
const SOCK_RAW = 3;
const SOCK_NONBLOCK = 0x800;
const SOCK_CLOEXEC = 0x80000;

// Primitives every supported toolchain needs, proven from the runtime contracts:
// Go (workers/go-runner/internal/sandbox/proc_unix.go setpgid, runtime mmap/futex),
// g++/javac/java/node/python3 dynamic loaders (mmap/mprotect/munmap/openat/pread64),
// and the Spring bridge socket options (setsockopt).
const MANDATORY_SYSCALLS = [
    'arch_prctl',
    'brk',
    'chdir',
    'clone',
    'close',
    'execve',
    'exit_group',
    'fcntl',
    'fstat',
    'futex',
    'getcpu',
    'getcwd',
    'getdents64',
    'getpid',
    'getrandom',
    'getrusage',
    'ioctl',
    'lstat',
    'mmap',
    'mmap2',
    'mprotect',
    'mremap',
    'munmap',
    'newfstatat',
    'open',
    'openat',
    'pipe2',
    'pread64',
    'prlimit64',
    'pwrite64',
    'read',
    'readlink',
    'rt_sigaction',
    'rt_sigprocmask',
    'rt_sigreturn',
    'rt_sigtimedwait',
    'sched_getaffinity',
    'set_robust_list',
    'set_tid_address',
    'setpgid',
    'setsockopt',
    'statx',
    'tgkill',
    'wait4',
    'waitid',
    'write',
];
const FORBIDDEN_ALLOWED = [
    'mount',
    'ptrace',
    'unshare',
    'setns',
    'bpf',
    'kexec_load',
    'perf_event_open',
    'userfaultfd',
    'open_by_handle_at',
    'io_uring_setup',
    'io_uring_enter',
    'memfd_create',
];

const rules = Array.isArray(PROFILE.syscalls) ? PROFILE.syscalls : [];
const allowRules = rules.filter((rule) => rule.action === 'SCMP_ACT_ALLOW');
const denyRules = rules.filter((rule) => rule.action === 'SCMP_ACT_ERRNO');
const allowedNames = new Set(allowRules.flatMap((rule) => rule.names ?? []));
const deniedNames = new Set(denyRules.flatMap((rule) => rule.names ?? []));

function comparisonMatches(comparison, value) {
    const mask = typeof comparison.value === 'number' ? comparison.value : 0;
    switch (comparison.op) {
        case 'SCMP_CMP_MASKED_EQ':
            return (value & mask) === (comparison.valueTwo ?? 0);
        case 'SCMP_CMP_EQ':
            return value === comparison.value;
        case 'SCMP_CMP_NE':
            return value !== comparison.value;
        default:
            throw new Error(`unsupported comparison ${comparison.op}`);
    }
}

// libseccomp ANDs the comparisons of one rule and an allow rule matches only when
// every comparison matches; a syscall with no matching allow rule hits defaultAction.
function syscallAllowed(name, argIndexOne) {
    return allowRules.some((rule) => {
        if (!(rule.names ?? []).includes(name)) return false;
        const args = rule.args ?? [];
        if (args.length === 0) return true;
        return args.every((comparison) =>
            comparison.index === 1 && typeof argIndexOne === 'number'
                ? comparisonMatches(comparison, argIndexOne)
                : false);
    });
}

test('the profile stays fail-closed and keeps an explicit deny list for auditability', () => {
    assert.equal(PROFILE.defaultAction, 'SCMP_ACT_ERRNO', 'any unmatched syscall must be refused');
    assert.ok(PROFILE.architectures.length >= 2, 'the profile declares the judged architectures');
    assert.ok(denyRules.length >= 1 && deniedNames.size >= 20, 'explicit deny rules stay documented');
    for (const syscall of FORBIDDEN_ALLOWED) {
        assert.ok(!allowedNames.has(syscall), `${syscall} must never be allowed`);
    }
    assert.ok(deniedNames.has('clone3'), 'clone3 stays ENOSYS so clone is the only thread path');
    const cloneRule = allowRules.find((rule) => (rule.names ?? []).includes('clone'));
    assert.deepEqual(cloneRule.args, [{ index: 0, value: 2114060288, valueTwo: 0, op: 'SCMP_CMP_MASKED_EQ' }],
        'clone keeps the namespace-flag mask');
});

test('every mandatory Linux loader and toolchain syscall is allowed', () => {
    const missing = MANDATORY_SYSCALLS.filter((syscall) => !allowedNames.has(syscall));
    assert.deepEqual(missing, [], `deny-by-default profile blocks mandatory syscalls: ${missing.join(', ')}`);
});

test('SOCK_RAW is refused with or without SOCK_CLOEXEC/SOCK_NONBLOCK while stream and dgram stay usable', () => {
    const socketRules = allowRules.filter((rule) => (rule.names ?? []).includes('socket'));
    assert.ok(socketRules.length >= 1, 'socket must be allowed for bridge traffic');

    for (const type of [SOCK_RAW, SOCK_RAW | SOCK_CLOEXEC, SOCK_RAW | SOCK_NONBLOCK,
        SOCK_RAW | SOCK_CLOEXEC | SOCK_NONBLOCK]) {
        assert.equal(syscallAllowed('socket', type), false, `socket(${type}) must not be allowed`);
        assert.equal((type & SOCK_TYPE_MASK), SOCK_RAW, 'raw sockets keep the SOCK_RAW type nibble');
    }
    for (const type of [SOCK_STREAM, SOCK_STREAM | SOCK_CLOEXEC, SOCK_DGRAM, SOCK_DGRAM | SOCK_NONBLOCK]) {
        assert.equal(syscallAllowed('socket', type), true, `socket(${type}) must stay usable`);
    }
    for (const rule of socketRules) {
        for (const comparison of rule.args ?? []) {
            assert.equal(comparison.op, 'SCMP_CMP_MASKED_EQ', 'socket is decided by a type mask, not by inequality');
            assert.equal((comparison.value & SOCK_TYPE_MASK), SOCK_TYPE_MASK, 'the socket mask covers the whole type nibble');
            assert.notEqual(comparison.valueTwo, SOCK_RAW, 'no allow rule may compare against SOCK_RAW');
        }
    }
    // Every other socket type (SOCK_SEQPACKET, SOCK_RDM, SOCK_PACKET...) falls through to ERRNO.
    for (const type of [4, 5, 6, 10, 5 | SOCK_CLOEXEC]) {
        assert.equal(syscallAllowed('socket', type), false, `socket type ${type} must be refused`);
    }
});
