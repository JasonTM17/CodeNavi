import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createApp } from '../../apps/api/src/app.ts';
import { parseSmtpUrl, sendMail } from '../../apps/api/src/platform/messaging/smtp-mailer.ts';

const CRLF = '\r\n';

/**
 * In-process mock SMTP server speaking just enough protocol for the client:
 * greeting, EHLO capabilities, AUTH LOGIN round-trip, MAIL/RCPT/DATA capture.
 */
async function startMockSmtp() {
    const captured: Array<{ mailFrom: string, rcptTo: string, data: string, authUser?: string }> = [];
    const server = net.createServer((socket) => {
        socket.on('error', () => {});
        let buffer = '';
        let mode: 'commands' | 'data' = 'commands';
        let dataAccum = '';
        let current: any = null;
        let authUser: string | undefined;
        let authStep = 0;
        const write = (line: string) => socket.write(line + CRLF);
        write('220 mock.smtp ready');
        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            for (;;) {
                if (mode === 'data') {
                    const terminator = CRLF + '.' + CRLF;
                    const endIndex = buffer.indexOf(terminator);
                    if (endIndex === -1) {
                        if (buffer.length > 1024 * 1024) socket.destroy();
                        break;
                    }
                    dataAccum += buffer.slice(0, endIndex);
                    buffer = buffer.slice(endIndex + terminator.length);
                    if (current) {
                        current.data = dataAccum;
                        captured.push({ ...current, authUser });
                    }
                    current = null;
                    dataAccum = '';
                    mode = 'commands';
                    write('250 queued');
                    continue;
                }
                const lineEnd = buffer.indexOf(CRLF);
                if (lineEnd === -1) break;
                const line = buffer.slice(0, lineEnd);
                buffer = buffer.slice(lineEnd + 2);
                const upper = line.toUpperCase();
                if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
                    socket.write('250-mock.smtp greets you' + CRLF + '250-AUTH LOGIN' + CRLF + '250 OK' + CRLF);
                } else if (upper === 'AUTH LOGIN') {
                    authStep = 1;
                    write('334 VXNlcm5hbWU6');
                } else if (authStep === 1) {
                    authUser = Buffer.from(line, 'base64').toString('utf8');
                    authStep = 2;
                    write('334 UGFzc3dvcmQ6');
                } else if (authStep === 2) {
                    authStep = 0;
                    write('235 authenticated');
                } else if (upper.startsWith('MAIL FROM:')) {
                    current = { mailFrom: line, rcptTo: '', data: '' };
                    write('250 accepted');
                } else if (upper.startsWith('RCPT TO:')) {
                    if (current) current.rcptTo = line;
                    write('250 accepted');
                } else if (upper === 'DATA') {
                    mode = 'data';
                    dataAccum = '';
                    write('354 end with dot');
                } else if (upper === 'QUIT') {
                    write('221 bye');
                    socket.end();
                } else {
                    write('250 ok');
                }
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;
    return {
        port,
        captured,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

test('smtp client delivers plain-text mail through the SMTP dialogue', async () => {
    const mock = await startMockSmtp();
    try {
        const config = parseSmtpUrl(`smtp://user%40example.com:secret@127.0.0.1:${mock.port}`, undefined);
        await sendMail(config, {
            to: 'learner@example.com',
            subject: 'Hello',
            text: 'Line one.\n.Line two starts with a dot.\nDone.',
        });
        assert.equal(mock.captured.length, 1);
        const mail = mock.captured[0];
        assert.ok(mail.mailFrom.includes('user@example.com'), 'MAIL FROM carries the decoded user');
        assert.ok(mail.rcptTo.includes('learner@example.com'));
        assert.ok(mail.data.includes('Subject: Hello'));
        assert.ok(mail.data.includes('..Line two starts with a dot.'), 'dot-stuffing applied');
        assert.ok(!mail.data.includes('secret'), 'credentials never appear in message data');
    } finally {
        await mock.close();
    }
});

test('smtp url parsing validates scheme, host, ports and credential pairing', () => {
    assert.throws(() => parseSmtpUrl('http://x'), /smtp/);
    assert.throws(() => parseSmtpUrl('smtp://'), /host/i);
    assert.throws(() => parseSmtpUrl('smtp://user@host'), /both user and password/);
    const secure = parseSmtpUrl('smtps://u:p@mail.example.com');
    assert.equal(secure.port, 465);
    assert.equal(secure.secure, true);
    const plain = parseSmtpUrl('smtp://u:p@mail.example.com');
    assert.equal(plain.port, 25);
});

test('smtp client rejects CRLF injection in header fields', async () => {
    const mock = await startMockSmtp();
    try {
        const config = parseSmtpUrl(`smtp://u:p@127.0.0.1:${mock.port}`);
        await assert.rejects(
            sendMail(config, { to: 'a@example.com\r\nBCC: evil@example.com', subject: 'x', text: 'y' }),
            /CRLF/,
        );
        assert.equal(mock.captured.length, 0, 'nothing was sent');
    } finally {
        await mock.close();
    }
});

test('production-style smtp delivery wiring completes a full password-reset round trip', async () => {
    const mock = await startMockSmtp();
    const publicBaseUrl = 'http://127.0.0.1:9999';
    const smtpConfig = parseSmtpUrl(`smtp://mailer%40codenavi.local:secretpass@127.0.0.1:${mock.port}`);
    const app = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        publicBaseUrl,
        passwordResetDelivery: async (_d: string, _u: string, email: string | null, token: string) => {
            if (!email) return;
            await sendMail(smtpConfig, {
                to: email,
                subject: 'CodeNavi password reset',
                text: `Reset link: ${publicBaseUrl}/codenavi/account?reset=${token}`,
            });
        },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        await jar.req('POST', '/codenavi/api/v1/auth/register', { username: 'smtpuser', password: 'correct horse battery', email: 'smtpuser@example.com' });
        await jar.req('POST', '/codenavi/api/v1/auth/logout', {});
        await jar.session();

        const forgot = await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'smtpuser' });
        assert.equal(forgot.status, 200);

        await waitFor(() => mock.captured.length === 1);
        const mail = mock.captured[0];
        assert.ok(mail.rcptTo.includes('smtpuser@example.com'), 'mail addressed to the account email');
        const linkMatch = /reset=([a-f0-9]{64})/.exec(mail.data);
        assert.ok(linkMatch, 'reset link present in delivered mail');
        assert.ok(!mail.data.includes('secretpass'), 'SMTP password never leaks into the message');
        const token = linkMatch![1];

        const reset = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token, password: 'new correct horse battery' });
        assert.equal(reset.status, 200);
        await jar.session();
        const login = await jar.req('POST', '/codenavi/api/v1/auth/login', { username: 'smtpuser', password: 'new correct horse battery' });
        assert.equal(login.status, 200, 'login with the reset password succeeds');
    } finally {
        await app.close();
        await mock.close();
    }
});

test('password reset hook fires but sends nothing when the account has no email', async () => {
    let hookCalls = 0;
    const app = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        passwordResetDelivery: async (_d: string, _u: string, email: string | null, token: string) => {
            hookCalls += 1;
            assert.equal(typeof token, 'string');
            assert.equal(email, null);
        },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        await jar.req('POST', '/codenavi/api/v1/auth/register', { username: 'noemailuser', password: 'correct horse battery' });
        await jar.req('POST', '/codenavi/api/v1/auth/logout', {});
        await jar.session();
        const forgot = await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'noemailuser' });
        assert.equal(forgot.status, 200, 'uniform anti-enumeration response preserved');
        assert.equal(hookCalls, 1);
    } finally {
        await app.close();
    }
});

test('smtp client rejects with SMTP timeout when server stalls after connect', async () => {
    const server = net.createServer(() => {
        // Accept TCP connection and stay silent to simulate a post-connect stall.
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;
    try {
        const config = {
            ...parseSmtpUrl(`smtp://u:p@127.0.0.1:${port}`),
            timeoutMs: 150,
        };
        await assert.rejects(
            sendMail(config, { to: 'learner@example.com', subject: 'Hi', text: 'Body' }),
            /SMTP timeout/,
        );
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

async function waitFor(condition: () => boolean, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
        if (Date.now() >= deadline) throw new Error('waitFor timeout');
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;
    constructor(origin: string) { this.origin = origin; }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        this.csrfToken = res.json?.csrfToken || '';
        return res.json;
    }
    async req(method: string, path: string, body?: unknown) {
        const headers: Record<string, string> = {};
        if (this.cookie) headers.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            headers.Origin = this.origin;
            headers['Content-Type'] = 'application/json';
            if (this.csrfToken) headers['X-CodeNavi-CSRF'] = this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        let json: any = null;
        try { json = await res.json(); } catch {}
        return { status: res.status, headers: res.headers, json };
    }
}
