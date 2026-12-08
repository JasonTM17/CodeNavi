import { createHash, createHmac, createPublicKey, createVerify, randomBytes } from 'node:crypto';
import type { CollectionLike, Store } from '../../repositories/store.ts';

export interface OidcProviderConfig {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    authorizeUrl: string;
    tokenUrl: string;
    jwksUrl: string;
    displayName?: string;
}

export interface OidcIdentity {
    issuer: string;
    sub: string;
}

export interface OidcProfile {
    displayName: string;
    email: string | null;
}

function fail(code: string, status: number): never {
    throw Object.assign(new Error(code), { code, status });
}

function base64urlJson(input: string): any {
    try {
        return JSON.parse(Buffer.from(input, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
}

const STATE_TTL_MS = 10 * 60 * 1000;
const JWKS_CACHE_MS = 60 * 60 * 1000;
const JWKS_FORCED_REFETCH_MIN_MS = 30_000;
const CLOCK_LEEWAY_MS = 60 * 1000;

/**
 * Minimal OpenID Connect relying party: authorization-code flow with PKCE,
 * server-side single-use state/nonce storage, RS256 id_token validation
 * against the provider JWKS. Account linking lives in AuthService; this
 * service only validates the protocol exchange and returns the verified
 * identity and profile claims.
 */
export class OidcService {
    private states: CollectionLike<any>;
    private jwksCache = new Map<string, { keys: any[], fetchedAt: number }>();
    private providers: Record<string, OidcProviderConfig>;
    private stateHmacKey: string;

    constructor(
        store: Store,
        providers: Record<string, OidcProviderConfig>,
        stateHmacKey: string,
    ) {
        this.states = store.collection('codenavi.auth.oidcstates');
        this.providers = providers;
        this.stateHmacKey = stateHmacKey;
    }

    async init() {
        await this.states.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }

    private tokenHash(token: string): string {
        return createHmac('sha256', this.stateHmacKey).update(token).digest('hex');
    }

    providerKeys(): string[] {
        return Object.keys(this.providers);
    }

    provider(key: string): OidcProviderConfig {
        const config = this.providers[key];
        if (!config) fail('OIDC_PROVIDER_UNKNOWN', 404);
        return config;
    }

    async startAuth(domainId: string, providerKey: string, redirectUri: string, sid: string): Promise<string> {
        const config = this.provider(providerKey);
        const state = randomBytes(32).toString('hex');
        const nonce = randomBytes(32).toString('hex');
        const verifier = randomBytes(48).toString('base64url');
        const now = new Date();
        await this.states.insertOne({
            _id: this.tokenHash(state),
            domainId,
            provider: providerKey,
            nonce,
            verifier,
            sid,
            createdAt: now,
            expiresAt: new Date(now.getTime() + STATE_TTL_MS),
            usedAt: null,
        });
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: config.clientId,
            redirect_uri: redirectUri,
            scope: 'openid',
            state,
            nonce,
            code_challenge: challenge,
            code_challenge_method: 'S256',
        });
        return `${config.authorizeUrl}?${params.toString()}`;
    }

    private async consumeState(domainId: string, providerKey: string, state: unknown, sid: string): Promise<any> {
        if (typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state)) fail('OIDC_STATE_INVALID', 400);
        const now = new Date();
        const claimed = await this.states.findOneAndUpdate(
            { _id: this.tokenHash(state), domainId, provider: providerKey, sid, usedAt: null, expiresAt: { $gt: now } },
            { $set: { usedAt: now } },
            { returnDocument: 'after' },
        );
        if (!claimed) fail('OIDC_STATE_INVALID', 400);
        return claimed;
    }

    private lastForcedJwksFetch = new Map<string, number>();

    private async jwks(config: OidcProviderConfig, forceRefresh = false): Promise<any[]> {
        const cached = this.jwksCache.get(config.jwksUrl);
        if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_CACHE_MS) return cached.keys;
        if (forceRefresh) {
            // Bound forced refetches to resist amplification from tokens with random kids.
            const lastForced = this.lastForcedJwksFetch.get(config.jwksUrl) || 0;
            if (cached && Date.now() - lastForced < JWKS_FORCED_REFETCH_MIN_MS) return cached.keys;
            this.lastForcedJwksFetch.set(config.jwksUrl, Date.now());
        }
        const response = await fetch(config.jwksUrl, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) fail('OIDC_PROVIDER_UNREACHABLE', 502);
        const body: any = await response.json();
        if (!body || !Array.isArray(body.keys)) fail('OIDC_PROVIDER_UNREACHABLE', 502);
        this.jwksCache.set(config.jwksUrl, { keys: body.keys, fetchedAt: Date.now() });
        return body.keys;
    }

    private async exchangeCode(config: OidcProviderConfig, code: string, verifier: string, redirectUri: string): Promise<any> {
        const params = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            client_id: config.clientId,
            code_verifier: verifier,
        });
        if (config.clientSecret) params.set('client_secret', config.clientSecret);
        const response = await fetch(config.tokenUrl, {
            method: 'POST',
            signal: AbortSignal.timeout(10000),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: params.toString(),
        });
        if (!response.ok) fail('OIDC_EXCHANGE_FAILED', 502);
        const body: any = await response.json();
        if (!body || typeof body.id_token !== 'string') fail('OIDC_EXCHANGE_FAILED', 502);
        return body;
    }

    private async validateIdToken(config: OidcProviderConfig, idToken: string, expectedNonce: string): Promise<any> {
        const parts = idToken.split('.');
        if (parts.length !== 3) fail('OIDC_TOKEN_INVALID', 400);
        const header = base64urlJson(parts[0]);
        const payload = base64urlJson(parts[1]);
        if (!header || !payload) fail('OIDC_TOKEN_INVALID', 400);
        if (header.alg !== 'RS256' || typeof header.kid !== 'string') fail('OIDC_TOKEN_INVALID', 400);
        let keys = await this.jwks(config);
        let jwk = keys.find((key: any) => key.kid === header.kid && key.kty === 'RSA');
        if (!jwk) {
            // Unknown kid: provider may have rotated keys since the cache was filled.
            // Force one bounded refetch before failing so rotation does not cause a
            // cache-lifetime login outage.
            keys = await this.jwks(config, true);
            jwk = keys.find((key: any) => key.kid === header.kid && key.kty === 'RSA');
        }
        if (!jwk) fail('OIDC_TOKEN_INVALID', 400);
        try {
            const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
            const verifier = createVerify('RSA-SHA256');
            verifier.update(`${parts[0]}.${parts[1]}`);
            if (!verifier.verify(publicKey, parts[2], 'base64url')) fail('OIDC_TOKEN_INVALID', 400);
        } catch (error: any) {
            if (error?.code === 'OIDC_TOKEN_INVALID') throw error;
            fail('OIDC_TOKEN_INVALID', 400);
        }
        const now = Date.now();
        if (payload.iss !== config.issuer) fail('OIDC_TOKEN_INVALID', 400);
        const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
        if (!audiences.includes(config.clientId)) fail('OIDC_TOKEN_INVALID', 400);
        if (typeof payload.exp !== 'number' || payload.exp * 1000 + CLOCK_LEEWAY_MS < now) fail('OIDC_TOKEN_INVALID', 400);
        // Hardening: azp must match the client id whenever present, and is required
        // when the token carries multiple audiences (OIDC Core 3.1.3.7); nbf/iat must
        // not be in the future beyond the clock leeway when present.
        if (payload.azp !== undefined || audiences.length > 1) {
            if (payload.azp !== config.clientId) fail('OIDC_TOKEN_INVALID', 400);
        }
        if (payload.nbf !== undefined) {
            if (typeof payload.nbf !== 'number' || payload.nbf * 1000 - CLOCK_LEEWAY_MS > now) fail('OIDC_TOKEN_INVALID', 400);
        }
        if (payload.iat !== undefined) {
            if (typeof payload.iat !== 'number' || payload.iat * 1000 - CLOCK_LEEWAY_MS > now) fail('OIDC_TOKEN_INVALID', 400);
        }
        if (typeof payload.nonce !== 'string' || payload.nonce !== expectedNonce) fail('OIDC_TOKEN_INVALID', 400);
        if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) fail('OIDC_TOKEN_INVALID', 400);
        return payload;
    }

    /**
     * Consumes the authorization state, exchanges the code, validates the
     * id_token cryptographically and returns the verified identity/profile.
     * Account linking is AuthService's responsibility.
     */
    async validateCallback(
        domainId: string,
        providerKey: string,
        input: { code?: unknown, state?: unknown },
        redirectUri: string,
        sid: string,
    ): Promise<{ identity: OidcIdentity, profile: OidcProfile }> {
        const config = this.provider(providerKey);
        if (typeof input.code !== 'string' || !input.code || input.code.length > 2048) fail('OIDC_CODE_INVALID', 400);
        const state = await this.consumeState(domainId, providerKey, input.state, sid);
        const tokens = await this.exchangeCode(config, input.code, state.verifier, redirectUri);
        const payload = await this.validateIdToken(config, tokens.id_token, state.nonce);
        const displayName = String(payload.name || payload.preferred_username || payload.email || 'OIDC User')
            .slice(0, 64) || 'OIDC User';
        const email = typeof payload.email === 'string' && payload.email.length <= 254 ? payload.email : null;
        return {
            identity: { issuer: config.issuer, sub: payload.sub },
            profile: { displayName, email },
        };
    }
}
