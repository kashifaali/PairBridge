import { isUuid } from '@pairbridge/protocol';

export interface RelayIdentityConfig {
 url: string;
 publishableKey: string;
 serverKey: string;
}

export interface VerifiedIdentity { userId: string; sessionId: string; expiresAt: number; profile?: { username: string; avatarUrl: string } }
export interface AcceptedRequest { requester_id: string; recipient_id: string }

export function identityConfig(env: NodeJS.ProcessEnv): RelayIdentityConfig | undefined {
 const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: publishableKey, SUPABASE_SERVER_KEY: serverKey } = env;
 if (!url && !publishableKey && !serverKey) { return; }
 if (!url || !publishableKey || !serverKey || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url)
  || !publishableKey.startsWith('sb_publishable_') || !serverKey.startsWith('sb_secret_')) {
  throw new Error('Incomplete PairBridge identity configuration.');
 }
 return { url, publishableKey, serverKey };
}

export function identityService(config: RelayIdentityConfig, fetcher = fetch) {
 const { url, publishableKey, serverKey } = config;
 async function call(path: string, key: string, token: string | undefined, body?: object): Promise<unknown> {
  const response = await fetcher(url + path, {
   method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(4000),
   headers: { apikey: key, ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
   body: body && JSON.stringify(body)
  });
  if (!response.ok) { throw new Error('Identity service rejected the request.'); }
  return response.json();
 }
 return {
  publicConfig: { url, publishableKey },
  async verify(token: unknown): Promise<VerifiedIdentity> {
   if (typeof token !== 'string' || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
    throw new Error('Invalid authentication token.');
   }
   const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
   if (claims.iss !== url + '/auth/v1' || claims.aud !== 'authenticated' || claims.role !== 'authenticated'
    || !isUuid(claims.sub) || !isUuid(claims.session_id) || !Number.isSafeInteger(claims.exp)
    || claims.exp * 1000 <= Date.now()) { throw new Error('Invalid authentication claims.'); }
   const user = await call('/auth/v1/user', publishableKey, token) as { id?: unknown; identities?: { provider?: unknown; id?: unknown; provider_id?: unknown; identity_data?: Record<string, unknown> }[] };
   const github = user.identities?.find(identity => identity.provider === 'github');
   if (user.id !== claims.sub || !github || claims.exp * 1000 <= Date.now()) {
    throw new Error('Verified GitHub sign-in required.');
   }
   const username = github.identity_data?.user_name ?? github.identity_data?.preferred_username;
   const providerId = github.identity_data?.provider_id ?? github.provider_id ?? github.id;
   const profile = typeof username === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(username)
    && typeof providerId === 'string' && /^\d{1,24}$/.test(providerId)
    ? { username, avatarUrl: 'https://avatars.githubusercontent.com/u/' + providerId } : undefined;
   return { userId: claims.sub, sessionId: claims.session_id, expiresAt: claims.exp * 1000, ...(profile && { profile }) };
  },
  async accepted(requestId: string): Promise<AcceptedRequest | undefined> {
   const params = new URLSearchParams({ id: 'eq.' + requestId, status: 'eq.accepted', started_at: 'is.null',
    expires_at: 'gt.' + new Date().toISOString(), select: 'requester_id,recipient_id', limit: '1' });
   const rows = await call('/rest/v1/session_requests?' + params, serverKey, undefined) as AcceptedRequest[];
   return rows[0];
  },
  async claim(requestId: string, requester: string, recipient: string): Promise<{ requester: string; recipient: string } | undefined> {
   const value = await call('/rest/v1/rpc/pb_claim_request', serverKey, undefined, { request_id: requestId, requester, recipient });
   if (!value || typeof value !== 'object' || !('requester' in value) || !('recipient' in value)
    || typeof value.requester !== 'string' || typeof value.recipient !== 'string') { return; }
   return { requester: value.requester, recipient: value.recipient };
  }
 };
}
export type IdentityService = ReturnType<typeof identityService>;
