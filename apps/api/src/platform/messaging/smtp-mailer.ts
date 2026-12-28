import net from 'node:net';
import tls from 'node:tls';

export interface SmtpConfig {
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
    from: string;
    timeoutMs?: number;
}

export interface MailMessage {
    to: string;
    subject: string;
    text: string;
}

const SMTP_TIMEOUT_MS = 10000;

/**
 * Minimal dependency-free SMTP client: EHLO, optional STARTTLS upgrade,
 * optional AUTH LOGIN, single-recipient plain-text DATA. Credentials and
 * message content are never logged; errors carry only SMTP reply codes.
 */
export function parseSmtpUrl(raw: string, fromOverride?: string): SmtpConfig {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error('Invalid CODENAVI_SMTP_URL');
    }
    const secure = url.protocol === 'smtps:';
    if (!secure && url.protocol !== 'smtp:') throw new Error('CODENAVI_SMTP_URL must use smtp:// or smtps://');
    const host = url.hostname;
    if (!host) throw new Error('CODENAVI_SMTP_URL requires a host');
    const port = url.port ? Number(url.port) : secure ? 465 : 25;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SMTP port in CODENAVI_SMTP_URL');
    const user = url.username ? decodeURIComponent(url.username) : undefined;
    const pass = url.password ? decodeURIComponent(url.password) : undefined;
    if ((user && !pass) || (!user && pass)) throw new Error('CODENAVI_SMTP_URL credentials must include both user and password');
    const from = fromOverride || user || '';
    if (!from) throw new Error('CODENAVI_MAIL_FROM is required when the SMTP user is absent');
    return { host, port, secure, user, pass, from };
}

function assertHeaderSafe(value: string, field: string) {
    if (/[\r\n]/.test(value)) throw new Error(`CRLF injection rejected in ${field}`);
}

function dotStuff(text: string): string {
    return text
        .replace(/\r?\n/g, '\r\n')
        .split('\r\n')
        .map((line) => (line.startsWith('.') ? `.${line}` : line))
        .join('\r\n');
}

interface Reply {
    code: number;
    lines: string[];
}

export async function sendMail(config: SmtpConfig, message: MailMessage): Promise<void> {
    assertHeaderSafe(config.from, 'from');
    assertHeaderSafe(message.to, 'to');
    assertHeaderSafe(message.subject, 'subject');

    const timeoutMs = config.timeoutMs ?? SMTP_TIMEOUT_MS;
    let buffer = '';
    const waiters: { resolve: (r: Reply) => void, reject: (e: Error) => void }[] = [];

    const pump = (socket: net.Socket | tls.TLSSocket) => {
        socket.on('data', (chunk: Buffer) => {
            buffer += chunk.toString('utf8');
            for (;;) {
                // A complete reply ends with a final "NNN " line terminated by CRLF.
                const match = /(?:^|\r\n)(\d{3}) [^\r\n]*\r\n/.exec(buffer);
                if (!match) return;
                const end = (match.index || 0) + match[0].length;
                const raw = buffer.slice(0, end);
                buffer = buffer.slice(end);
                const waiter = waiters.shift();
                if (waiter) {
                    waiter.resolve({
                        code: Number(match[1]),
                        lines: raw.split('\r\n').filter((line) => line.length > 0),
                    });
                }
            }
        });
        socket.on('error', (error: Error) => {
            while (waiters.length) waiters.shift()?.reject(error);
        });
        socket.on('close', () => {
            const error = new Error('SMTP connection closed');
            while (waiters.length) waiters.shift()?.reject(error);
        });
        socket.setTimeout(timeoutMs, () => {
            const error = new Error('SMTP timeout');
            while (waiters.length) waiters.shift()?.reject(error);
            socket.destroy();
        });
    };

    const readReply = (): Promise<Reply> => new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
    });

    let socket: net.Socket | tls.TLSSocket = await new Promise((resolve, reject) => {
        const s: net.Socket | tls.TLSSocket = config.secure
            ? tls.connect({ host: config.host, port: config.port, servername: config.host })
            : net.connect({ host: config.host, port: config.port });
        const onError = (error: Error) => reject(error);
        const onTimeout = () => {
            s.destroy();
            reject(new Error('SMTP timeout'));
        };
        const onConnected = () => {
            s.removeListener('error', onError);
            s.removeListener('timeout', onTimeout);
            s.setTimeout(0);
            resolve(s);
        };
        s.once('error', onError);
        s.setTimeout(timeoutMs, onTimeout);
        if (config.secure) {
            s.once('secureConnect', onConnected);
        } else {
            s.once('connect', onConnected);
        }
    });
    pump(socket);

    const send = (line: string) => socket.write(`${line}\r\n`);
    const expect = async (line: string | null, ...codes: number[]): Promise<Reply> => {
        if (line !== null) send(line);
        const reply = await readReply();
        if (!codes.includes(reply.code)) throw new Error(`SMTP unexpected reply ${reply.code}`);
        return reply;
    };

    try {
        await expect(null, 220);
        const ehlo = await expect('EHLO codenavi.local', 250);
        const supportsStarttls = ehlo.lines.some((line) => /STARTTLS/i.test(line));
        if (!config.secure && supportsStarttls) {
            await expect('STARTTLS', 220);
            const plain = socket;
            // Detach plaintext listeners before wrapping so handshake events never fire twice.
            plain.removeAllListeners('data');
            plain.removeAllListeners('error');
            plain.removeAllListeners('close');
            plain.removeAllListeners('timeout');
            plain.setTimeout(0);
            socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
                const upgraded = tls.connect({ socket: plain as net.Socket, servername: config.host });
                const onError = (error: Error) => reject(error);
                const onTimeout = () => {
                    upgraded.destroy();
                    reject(new Error('SMTP timeout'));
                };
                upgraded.once('error', onError);
                upgraded.setTimeout(timeoutMs, onTimeout);
                upgraded.once('secureConnect', () => {
                    upgraded.removeListener('error', onError);
                    upgraded.removeListener('timeout', onTimeout);
                    upgraded.setTimeout(0);
                    resolve(upgraded);
                });
            });
            buffer = '';
            pump(socket);
            await expect('EHLO codenavi.local', 250);
        }
        if (config.user && config.pass) {
            await expect('AUTH LOGIN', 334);
            await expect(Buffer.from(config.user, 'utf8').toString('base64'), 334);
            await expect(Buffer.from(config.pass, 'utf8').toString('base64'), 235);
        }
        await expect(`MAIL FROM:<${config.from}>`, 250);
        await expect(`RCPT TO:<${message.to}>`, 250, 251);
        await expect('DATA', 354);
        const payload = [
            `From: ${config.from}`,
            `To: ${message.to}`,
            `Subject: ${message.subject}`,
            `Date: ${new Date().toUTCString()}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=utf-8',
            'Content-Transfer-Encoding: 8bit',
            '',
            dotStuff(message.text),
            '.',
        ].join('\r\n');
        socket.write(`${payload}\r\n`);
        const delivered = await readReply();
        if (delivered.code !== 250) throw new Error(`SMTP unexpected reply ${delivered.code}`);
        send('QUIT');
        await readReply().catch(() => ({ code: 0, lines: [] }));
    } finally {
        socket.destroy();
    }
}
