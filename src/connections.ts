import * as vscode from 'vscode';
import { isUuid, PAIRBRIDGE_HOSTED_RELAY } from '@pairbridge/protocol';
import { GitHubAuth, type Profile } from './githubAuth';
import type { SessionClient } from './sessionClient';

interface Request {
 id: string;
 requester_id: string;
 recipient_id: string;
 username: string | null;
 avatar_url?: string;
 status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
 started_at: string | null;
 peer_online: boolean;
}
interface Activity {
 self_online?: boolean;
 requests: Request[];
 connections: { user_id: string; username: string | null; avatar_url?: string; online?: boolean }[];
}
export const connectionActions = ['githubSignIn', 'githubSignOut', 'githubSearch', 'githubRequest',
 'githubAccept', 'githubDecline', 'githubCancel', 'githubReady', 'githubStopWaiting'] as const;

const messages: Record<string, string> = {
 RATE_LIMITED: 'Too many attempts. Wait one minute and retry.',
 PROFILE_UNAVAILABLE: 'This GitHub profile is unavailable.',
 REQUEST_UNAVAILABLE: 'That request is no longer available.',
 INVALID_USERNAME: 'Enter at least two characters of a GitHub username.'
};

export class Connections implements vscode.Disposable {
 private readonly auth: GitHubAuth;
 private readonly disposables: vscode.Disposable[] = [];
 private readonly interval: ReturnType<typeof setInterval>;
 private activity?: Activity;
 private waiting?: string;
 private syncing = false;
 private acting = false;
 private profiles: Profile[] = [];
 private search?: { prefix: string; refreshed: number };
 private socketToken?: string;
 private lastHeartbeat = 0;
 private status?: string;
 private disposed = false;
 constructor(context: vscode.ExtensionContext, private readonly client: SessionClient, private readonly changed: () => void) {
  this.auth = new GitHubAuth(context, () => {
   if (this.disposed) { return; }
   if (!this.auth.profile) { this.activity = undefined; this.profiles = []; this.search = undefined; this.waiting = undefined; this.socketToken = undefined; this.lastHeartbeat = 0; client.resetIdentity(); }
   this.changed();
   void this.sync();
  });
  this.disposables.push(vscode.window.registerUriHandler({ handleUri: async uri => {
   try { await this.auth.callback(uri); this.status = undefined; }
   catch { this.status = 'GitHub sign-in did not complete. Try again.'; }
   this.changed();
  }}));
  this.interval = setInterval(() => void this.sync(), 5000);
  void this.auth.restore();
  client.on('state', state => {
   if (this.waiting && (state.kind !== 'idle' || !client.identityConnected)) {
    this.waiting = undefined;
    this.status = state.kind !== 'idle' ? undefined : 'Ready status ended. Choose Ready again.';
    this.changed();
   }
  });
 }
 async tokenForRelay(endpoint?: string): Promise<string | undefined> {
  if (endpoint && this.auth.profile && endpoint.replace(/\/$/, '') === PAIRBRIDGE_HOSTED_RELAY) { return this.auth.token(); }
 }
 get model() {
  return { profile: this.auth.profile, online: this.activity?.self_online === true, profiles: this.profiles, status: this.status, waiting: this.waiting, busy: this.acting,
   requests: this.activity?.requests.map(request => ({ ...request, incoming: request.recipient_id === this.auth.profile?.user_id })),
   recent: this.activity?.connections };
 }
 private async sync() {
  if (this.syncing || !this.auth.profile || this.disposed) { return; }
  this.syncing = true;
  try {
   const profile = this.auth.profile.user_id;
   if (Date.now() - this.lastHeartbeat >= 20000) {
    await this.auth.rpc('pb_heartbeat');
    this.lastHeartbeat = Date.now();
   }
   if (this.client.identityConnected) {
    const token = await this.auth.token();
    if (token !== this.socketToken) { await this.client.refreshIdentity(token); this.socketToken = token; }
   }
   const activity = await this.auth.rpc<Activity>('pb_activity');
   if (this.disposed || this.auth.profile?.user_id !== profile) { return; }
   if (this.waiting && !activity.requests.some(request => request.id === this.waiting && request.status === 'accepted')) {
    this.waiting = undefined;
    if (this.client.state.kind === 'idle') { this.client.disconnect(); }
    this.changed();
   }
   if (this.status === 'Connection data is temporarily unavailable. Retrying…') { this.status = undefined; this.changed(); }
   if (JSON.stringify(activity) !== JSON.stringify(this.activity)) { this.activity = activity; this.changed(); }
   const search = this.search;
   if (search && this.client.state.kind === 'idle' && !this.acting && Date.now() - search.refreshed >= 20000) {
    search.refreshed = Date.now();
    const profiles = await this.auth.rpc<Profile[]>('pb_search_profiles', { prefix: search.prefix });
    if (!this.disposed && this.search === search && this.auth.profile?.user_id === profile &&
     JSON.stringify(profiles) !== JSON.stringify(this.profiles)) {
     this.profiles = profiles; this.changed();
    }
   }
  } catch {
   if (this.auth.profile && this.status !== 'Connection data is temporarily unavailable. Retrying…') {
    this.status = 'Connection data is temporarily unavailable. Retrying…'; this.changed();
   }
  } finally { this.syncing = false; }
 }
 async execute(action: typeof connectionActions[number], input: unknown) {
  if (this.acting || this.disposed) { return; }
  if (action !== 'githubSignIn' && !this.auth.profile) { return; }
  this.acting = true;
  this.status = undefined;
  this.changed();
  try {
   switch (action) {
    case 'githubSignIn':
     if (!this.auth.profile) { await this.auth.signIn(); this.status = 'Complete sign-in in your browser.'; }
     break;
    case 'githubSignOut':
     this.status = 'Signed out.';
     await this.auth.signOut();
     break;
    case 'githubSearch': {
     const prefix = typeof input === 'string' ? input.trim() : '';
     if (!/^[A-Za-z0-9][A-Za-z0-9-]{1,38}$/.test(prefix)) { throw Error('INVALID_USERNAME'); }
     const search = { prefix, refreshed: Date.now() };
     this.search = search;
     this.profiles = await this.auth.rpc<Profile[]>('pb_search_profiles', { prefix });
     if (!this.profiles.length) { this.status = 'No discoverable PairBridge users found.'; }
     break;
    }
    case 'githubRequest': {
     if (!isUuid(input)) { return; }
     const result = await this.auth.rpc<{ duplicate: boolean }>('pb_send_request', { target: input });
     this.status = result.duplicate ? 'A request already exists between you.' : 'Session request sent.';
     break;
    }
    case 'githubAccept':
    case 'githubDecline':
    case 'githubCancel': {
     if (!isUuid(input)) { return; }
     const decision = { githubAccept: 'accepted', githubDecline: 'declined', githubCancel: 'cancelled' }[action];
     const result = await this.auth.rpc<string>('pb_respond_request', { request_id: input, decision });
     this.status = result === 'accepted' ? 'Accepted. Both teammates must choose Ready to start.' : 'Request ' + result + '.';
     break;
    }
    case 'githubReady': {
     if (!isUuid(input) || this.client.state.kind !== 'idle') { return; }
     const token = await this.auth.token();
     this.socketToken = token;
     await this.client.connect(PAIRBRIDGE_HOSTED_RELAY, token);
     const result = await this.client.ready(input);
     if (result === 'waiting' && this.client.state.kind === 'idle') {
      this.waiting = input; this.status = 'Ready. Waiting for your teammate.';
     } else if (result !== 'started') { this.status = 'This request is unavailable, expired, or a teammate is busy.'; }
     break;
    }
    case 'githubStopWaiting':
     if (this.client.state.kind === 'idle') { this.client.disconnect(); this.waiting = undefined; }
     break;
   }
  } catch (error) {
   this.status = error instanceof Error && messages[error.message] || 'Could not complete the GitHub action. Try again or use an invite code.';
  } finally { this.acting = false; this.changed(); void this.sync(); }
 }
 dispose() {
  this.disposed = true;
  clearInterval(this.interval);
  this.auth.dispose();
  for (const disposable of this.disposables) { disposable.dispose(); }
 }
}
export type ConnectionsModel = Connections['model'];
