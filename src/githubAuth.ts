import * as vscode from 'vscode';
import { createHash, randomBytes } from 'node:crypto';
import { isUuid, PAIRBRIDGE_HOSTED_RELAY } from '@pairbridge/protocol';

export interface Profile { user_id: string; username: string; avatar_url: string; online?: boolean }
interface Credentials { access_token: string; refresh_token: string; expiresAt: number }
interface PublicConfig { url: string; publishableKey: string }
interface PendingLogin { config: PublicConfig; verifier: string; nonce: string; expiresAt: number }
const credentialKey = 'pairbridge.github.session';

class AuthError extends Error {
 constructor(readonly status: number, message: string) { super(message); }
}

export class GitHubAuth implements vscode.Disposable {
 private config?: PublicConfig;
 private credentials?: Credentials;
 private pending?: PendingLogin;
 private refreshing?: Promise<Credentials>;
 private generation = 0;
 private storageWrites: Promise<unknown> = Promise.resolve();
 profile?: Profile;
 constructor(private readonly context: { extension: { id: string }; secrets: Pick<vscode.SecretStorage,'get'|'store'|'delete'> },
  private readonly changed: () => void,
  private readonly fetcher: typeof fetch = fetch, private readonly openExternal = vscode.env.openExternal) {}

 private writeStorage(write: () => Thenable<unknown>): Promise<unknown> {
  const result = this.storageWrites.then(write);
  this.storageWrites = result.catch(() => {});
  return result;
 }
 private async configuration(): Promise<PublicConfig> {
  if (!this.config) {
   const response = await this.fetcher(PAIRBRIDGE_HOSTED_RELAY + '/identity/config', {
    redirect: 'error', signal: AbortSignal.timeout(90000)
   });
   if (!response.ok) { throw new Error('GitHub sign-in is unavailable on the hosted relay. You can still use invite codes.'); }
   const config = await response.json() as PublicConfig;
   if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(config.url) || !/^sb_publishable_[\w-]+$/.test(config.publishableKey)) {
    throw new Error('GitHub sign-in configuration was rejected.');
   }
   this.config = config;
  }
  return this.config;
 }
 private async call<T>(config: PublicConfig, path: string, body: object, token?: string): Promise<T> {
  const response = await this.fetcher(config.url + path, {
   method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
   headers: { apikey: config.publishableKey, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
   body: JSON.stringify(body)
  });
  if (!response.ok) {
   const error = await response.json().catch(() => ({})) as { message?: unknown };
   const code = typeof error.message === 'string' && /^[A-Z_]{3,50}$/.test(error.message) ? error.message : 'GITHUB_REQUEST_FAILED';
   throw new AuthError(response.status, code);
  }
  return response.status === 204 ? undefined as T : await response.json() as T;
 }
 private async save(raw: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown }, generation: number) {
  if (generation !== this.generation || typeof raw.access_token !== 'string' || typeof raw.refresh_token !== 'string'
   || typeof raw.expires_in !== 'number' || raw.expires_in <= 0) { throw new Error('GitHub credentials unavailable.'); }
  const credentials = { access_token: raw.access_token, refresh_token: raw.refresh_token, expiresAt: Date.now() + raw.expires_in * 1000 };
  await this.writeStorage(() => this.context.secrets.store(credentialKey, JSON.stringify({ config: this.config, credentials })));
  if (generation !== this.generation) { throw new Error('GitHub sign-in was cancelled.'); }
  this.credentials = credentials;
  return credentials;
 }
 async restore(): Promise<void> {
  const generation = this.generation;
  const raw = await this.context.secrets.get(credentialKey);
  if (!raw || generation !== this.generation) { return; }
  try {
   const saved = JSON.parse(raw) as { config: PublicConfig; credentials: Credentials };
   const config = await this.configuration();
   if (generation !== this.generation) { return; }
   if (saved.config.url !== config.url) { throw new AuthError(401, 'GitHub configuration changed.'); }
   this.credentials = saved.credentials;
   await this.loadProfile(generation);
  } catch (error) {
   if (generation === this.generation && error instanceof AuthError && error.status === 401) { await this.signOut(); }
  }
 }
 async signIn(): Promise<void> {
  const generation = ++this.generation;
  const config = await this.configuration();
  const verifier = randomBytes(48).toString('base64url');
  const nonce = randomBytes(24).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  // The desktop browser opener re-encodes '?' inside a nested redirect URL.
  const redirect = `${vscode.env.uriScheme}://${this.context.extension.id.toLowerCase()}/auth/callback/${nonce}`;
  const authorization = new URL(config.url + '/auth/v1/authorize');
  authorization.search = new URLSearchParams({ provider: 'github', redirect_to: redirect,
   code_challenge: challenge, code_challenge_method: 's256' }).toString();
  if (generation !== this.generation) { return; }
  this.pending = { config, verifier, nonce, expiresAt: Date.now() + 5 * 60_000 };
  if (!await this.openExternal(vscode.Uri.parse(authorization.href))) { this.pending = undefined; throw new Error('Could not open GitHub sign-in.'); }
 }
 async callback(uri: vscode.Uri): Promise<void> {
  if (!/^\/auth\/callback\/[A-Za-z0-9_-]{32}$/.test(uri.path) || uri.authority.toLowerCase() !== this.context.extension.id.toLowerCase()) { return; }
  const generation = this.generation;
  const query = new URLSearchParams(uri.query);
  const pending = this.pending;
  if (!pending || pending.expiresAt < Date.now() || uri.path !== '/auth/callback/' + pending.nonce) { throw new Error('GitHub sign-in expired. Start it again from PairBridge.'); }
  this.pending = undefined;
  const code = query.get('code');
  if (!code || code.length > 512 || query.has('error')) { throw new Error('GitHub sign-in was cancelled or failed.'); }
  const tokens = await this.call<Parameters<GitHubAuth['save']>[0]>(pending.config, '/auth/v1/token?grant_type=pkce', { auth_code: code, code_verifier: pending.verifier });
  await this.save(tokens, generation);
  try { await this.loadProfile(generation); }
  catch (error) { if (generation === this.generation) { await this.signOut(); } throw error; }
 }
 private async loadProfile(generation: number) {
  const profile = await this.rpc<Profile>('pb_sync_profile');
  if (generation === this.generation && isUuid(profile.user_id)) { this.profile = profile; this.changed(); }
 }
 async token(): Promise<string> {
  const credentials = this.credentials;
  if (!credentials) { throw new Error('Continue with GitHub first.'); }
  if (credentials.expiresAt > Date.now() + 90_000) { return credentials.access_token; }
  const generation = this.generation;
  if (!this.refreshing) {
   const refresh = this.call<Parameters<GitHubAuth['save']>[0]>(this.config!, '/auth/v1/token?grant_type=refresh_token', { refresh_token: credentials.refresh_token })
    .then(raw => this.save(raw, generation));
   this.refreshing = refresh;
  }
  const refresh = this.refreshing;
  try { return (await refresh).access_token; }
  catch (error) {
   if (generation === this.generation && error instanceof AuthError && [400,401,403].includes(error.status)) { await this.signOut(); }
   throw error;
  }
  finally { if (refresh === this.refreshing) { this.refreshing = undefined; } }
 }
 async rpc<T>(name: string, body = {}): Promise<T> {
  const generation = this.generation;
  const config = await this.configuration();
  const token = await this.token();
  if (generation !== this.generation) { throw new Error('GitHub session changed.'); }
  const result = await this.call<T>(config, '/rest/v1/rpc/' + name, body, token);
  if (generation !== this.generation) { throw new Error('GitHub session changed.'); }
  return result;
 }
 async signOut(): Promise<void> {
  const token = this.credentials?.access_token;
  this.generation++;
  this.credentials = undefined;
  this.refreshing = undefined;
  this.profile = undefined;
  this.pending = undefined;
  this.changed();
  await this.writeStorage(() => this.context.secrets.delete(credentialKey));
  if (token && this.config) { await this.call(this.config, '/auth/v1/logout?scope=local', {}, token).catch(() => {}); }
 }
 dispose(): void { this.generation++; this.pending = undefined; }
}
