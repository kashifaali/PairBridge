import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { parseClientMessage, PROTOCOL_VERSION, MAX_SHARED_FILES_PER_OWNER, MAX_SUBSCRIPTIONS_PER_VIEWER, INVITE_TTL_MS, pathDenial, sharedFileKey, type SharingRules, type ErrorCode, type ServerMessage, type DocumentSnapshot, type SourceQuery, type ClientMessage, type SharedScope, type SharedFile } from '@pairbridge/protocol';
import type { VerifiedIdentity } from './identity';

type Membership = { kind: 'host' | 'member'; sessionId: string }
	| { kind: 'pending'; sessionId: string; joinRequestId: string };
interface Peer {
	participantId: string;
	displayName?: string;
 profile?: VerifiedIdentity['profile'];
 profileSupport?: boolean;
	send: (message: ServerMessage) => void;
	membership?: Membership;
	address: string;
}
interface PendingJoin { connectionId: string; requestId: string }
interface SharedDocument { snapshot: DocumentSnapshot['payload']; subscribers: Set<string>; lazy?: boolean }
interface AssistantGrant { id: string; viewer: string; cancellation: AbortController }
interface Session {
	shares: Map<string, SharedDocument>;
	id: string;
	inviteCode: string;
	direct?: boolean;
 quickJoin?: boolean;
 resumeCode?: string;
 resumeExpiresAt?: number;
	inviteExpiresAt: number;
	scopes: Map<string, { id: string; rules: SharingRules; browse?: boolean; label?: string; assistant?: AssistantGrant }>;
	hostConnectionId: string;
	guestConnectionId?: string;
	pending: Map<string, PendingJoin>;
}

interface RoutedRead {
 viewer: string; owner: string; scope: SharedScope; query: SourceQuery; grant?: AssistantGrant;
 finish: (message: ServerMessage) => void;
}

// One host + one approved participant per ephemeral prototype session.
// Connection IDs come only from the transport, never from message payloads.
export class SessionManager {
	private readonly peers = new Map<string, Peer>();
	private readonly sessions = new Map<string, Session>();
	private readonly invites = new Map<string, string>();
	private readonly routed = new Map<string, RoutedRead>();
	private readonly failedJoins = new Map<string, { start: number; count: number }>();
 private quickFailures = { start: 0, count: 0 };
 private readonly reserved = new Set<string>();
 constructor(private readonly now: () => number = Date.now) {}

 isIdle(connectionId: string): boolean {
  const peer = this.peers.get(connectionId);
  return !!peer && !peer.membership;
 }
 reservePair(host: string, guest: string): boolean {
  if (host === guest || !this.isIdle(host) || !this.isIdle(guest) || this.reserved.has(host) || this.reserved.has(guest)
   || this.sessions.size + this.reserved.size / 2 >= 100) { return false; }
  this.reserved.add(host); this.reserved.add(guest);
  return true;
 }
 releasePair(host: string, guest: string): void {
  this.reserved.delete(host); this.reserved.delete(guest);
 }
 startPair(requestId: string, hostConnectionId: string, guestConnectionId: string, names: { requester: string; recipient: string }): void {
  const host = this.peers.get(hostConnectionId), guest = this.peers.get(guestConnectionId);
  if (!host || !guest || !this.reserved.has(hostConnectionId) || !this.reserved.has(guestConnectionId)
   || host.membership || guest.membership) { throw new Error('Participants are not ready.'); }
  const id = randomUUID();
  this.sessions.set(id, { id, direct: true, inviteCode: '', inviteExpiresAt: 0, hostConnectionId, guestConnectionId,
   pending: new Map(), shares: new Map(), scopes: new Map() });
  host.membership = { kind: 'host', sessionId: id };
  guest.membership = { kind: 'member', sessionId: id };
  host.displayName = names.requester;
  guest.displayName = names.recipient;
  for (const [peer, other] of [[host,guest],[guest,host]]) {
   peer.send({ protocolVersion: PROTOCOL_VERSION, requestId, type: 'session.connected', payload: {
    sessionId: id, participantId: peer.participantId, hostId: host.participantId,
    ...this.peerProfile(other, peer.profileSupport)
   } });
  }
 }


	connect(connectionId: string, send: Peer['send'], address = connectionId, profile?: VerifiedIdentity['profile'], profileSupport = false): void {
		if (this.peers.has(connectionId)) {
			throw new Error('Connection already registered.');
		}
		this.peers.set(connectionId, { participantId: randomUUID(), send, address, profile, profileSupport });
	}

	handle(connectionId: string, input: unknown): ServerMessage {
		const parsed = parseClientMessage(input);
		if (!parsed.ok) {
			const candidate = typeof input === 'object' && input !== null && 'requestId' in input ? input.requestId : undefined;
			const requestId = typeof candidate === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(candidate) ? candidate : randomUUID();
			return this.error(requestId, parsed.error.code, parsed.error.message);
		}
		const message = parsed.value;
		const { requestId } = message;
		const peer = this.peers.get(connectionId);
		if (!peer) {
			return this.error(requestId, 'NOT_AUTHORIZED', 'Connection is not registered.');
		}
		const reply = <T extends ServerMessage['type']>(type: T, payload: Extract<ServerMessage, { type: T }>['payload']) =>
			({ protocolVersion: PROTOCOL_VERSION, requestId, type, payload }) as Extract<ServerMessage, { type: T }>;

		switch (message.type) {
			case 'session.create': {
				if (peer.membership || this.reserved.has(connectionId)) {
					return this.error(requestId, 'ALREADY_IN_SESSION', 'Leave or end your current session first.');
				}
				if (this.sessions.size + this.reserved.size / 2 >= 100) {
					return this.error(requestId, 'SESSION_FULL', 'Relay session capacity reached.');
				}
				peer.displayName = peer.profile?.username ?? message.payload.displayName;
				const id = randomUUID();
				const quickJoin = message.payload.quickJoin;
				const inviteCode = this.issueInvite(quickJoin);
				this.sessions.set(id, { id, quickJoin, inviteCode, inviteExpiresAt: this.now() + INVITE_TTL_MS, hostConnectionId: connectionId, pending: new Map(), shares: new Map(), scopes: new Map() });
				this.invites.set(inviteCode, id);
				peer.membership = { kind: 'host', sessionId: id };
				return reply('session.created', { sessionId: id, participantId: peer.participantId, hostId: peer.participantId, inviteCode });
			}
			case 'session.join':
			case 'session.joinRequest': {
				if (peer.membership || this.reserved.has(connectionId)) {
					return this.error(requestId, 'ALREADY_IN_SESSION', 'Leave or end your current session first.');
				}
				const failures = this.failedJoins.get(peer.address);
				if (failures && this.now() - failures.start < 60000 && failures.count >= 5) {
					return this.error(requestId, 'RATE_LIMITED', 'Too many invalid invites. Wait one minute before retrying.');
				}
				const quick = message.type === 'session.join';
    const code = message.payload.inviteCode;
    const id = this.invites.get(code);
				const session = id ? this.sessions.get(id) : undefined;
				const resuming = quick && session?.resumeCode === code;
    const expiry = resuming ? session.resumeExpiresAt : session?.inviteExpiresAt;
    const global = this.quickFailures;
    if (quick && this.now() - global.start >= 60000) { global.start = this.now(); global.count = 0; }
    if (quick && global.count >= 100) {
     return this.error(requestId, 'RATE_LIMITED', 'Too many invalid invites. Wait one minute before retrying.');
    }
    if (!session || quick !== !!session.quickJoin || this.now() >= (expiry ?? 0)) {
     if (session && quick === !!session.quickJoin && this.now() >= (expiry ?? 0) && !session.guestConnectionId) { this.invites.delete(code); }
     if (quick) { global.count++; }
					for (const [key, item] of this.failedJoins) { if (this.now() - item.start >= 60000) { this.failedJoins.delete(key); } }
					if (!failures || this.now() - failures.start >= 60000) {
						if (this.failedJoins.size >= 2000) { return this.error(requestId, 'RATE_LIMITED', 'Join attempts are temporarily limited. Retry later.'); }
						this.failedJoins.set(peer.address, { start: this.now(), count: 1 });
					} else { failures.count++; }
					return this.error(requestId, 'SESSION_NOT_FOUND', 'Invite is invalid, expired or the session has ended.');
				}
				if (session.guestConnectionId || session.pending.size >= 16) {
					return this.error(requestId, 'SESSION_FULL', 'Session or pending request capacity reached.');
				}
				peer.displayName = peer.profile?.username ?? message.payload.displayName;
				if (message.type === 'session.join') {
     const host = this.peers.get(session.hostConnectionId)!;
     this.invites.delete(code);
     this.clearResume(session);
     session.guestConnectionId = connectionId;
     peer.membership = { kind: 'member', sessionId: session.id };
     const resumeCode = randomBytes(16).toString('hex');
     session.resumeCode = resumeCode;
     this.invites.set(resumeCode, session.id);
     host.send(reply('session.peerJoined', { sessionId: session.id, ...this.peerProfile(peer, true) }));
     const scope = this.scopeDescription(session, host.participantId);
     const files = [...session.shares.values()].filter(share => share.snapshot.ownerId === host.participantId && !share.lazy)
      .map(share => this.available(share.snapshot, requestId).payload);
     return reply('session.admitted', { sessionId: session.id, participantId: peer.participantId, hostId: host.participantId,
      ...this.peerProfile(host, true), resumeCode, scopes: scope ? [scope] : [], files });
    }
    const joinRequestId = randomUUID();
				session.pending.set(joinRequestId, { connectionId, requestId });
				peer.membership = { kind: 'pending', sessionId: session.id, joinRequestId };
				this.peers.get(session.hostConnectionId)?.send(reply('session.approvalRequested', {
					sessionId: session.id, joinRequestId, displayName: peer.displayName
				}));
				return reply('session.joinPending', { sessionId: session.id, joinRequestId });
			}
			case 'session.approve':
			case 'session.reject': {
				const access = this.authorize(peer, message.payload.sessionId, requestId, true);
				if ('type' in access) { return access; }
				const { joinRequestId } = message.payload;
				const pending = access.pending.get(joinRequestId);
				const applicant = pending ? this.peers.get(pending.connectionId) : undefined;
				if (!pending || !applicant || applicant.membership?.kind !== 'pending'
					|| applicant.membership.joinRequestId !== joinRequestId) {
					return this.error(requestId, 'REQUEST_NOT_FOUND', 'Join request is no longer pending.');
				}
				if (message.type === 'session.reject') {
					access.pending.delete(joinRequestId);
					applicant.membership = undefined;
					applicant.send({ ...reply('session.rejected', { sessionId: access.id, joinRequestId }), requestId: pending.requestId });
					return reply('session.requestRejected', { sessionId: access.id, joinRequestId });
				}
				if (access.guestConnectionId) {
					return this.error(requestId, 'SESSION_FULL', 'This prototype supports one approved participant.');
				}
				access.pending.delete(joinRequestId);
				access.guestConnectionId = pending.connectionId;
				applicant.membership = { kind: 'member', sessionId: access.id };
				applicant.send({ ...reply('session.joined', {
					sessionId: access.id, participantId: applicant.participantId, hostId: peer.participantId
				}), requestId: pending.requestId });
				for (const [ownerId, scope] of access.scopes) {
     if (scope.browse) { applicant.send({ protocolVersion: PROTOCOL_VERSION, requestId, type: 'scope.available', payload: this.scopeDescription(access, ownerId)! }); }
    }
    for (const shared of access.shares.values()) {
					applicant.send(this.available(shared.snapshot, requestId));
				}
				return reply('session.approved', { sessionId: access.id, joinRequestId, participantId: applicant.participantId });
			}
			case 'session.leave': {
				const session = this.sessions.get(message.payload.sessionId);
				if (!session) { return this.error(requestId, 'SESSION_NOT_FOUND', 'Session does not exist.'); }
				if (peer.membership?.sessionId !== session.id) {
					return this.error(requestId, 'NOT_AUTHORIZED', 'You do not belong to this session.');
				}
				if (peer.membership.kind === 'host') {
					return this.error(requestId, 'NOT_AUTHORIZED', 'Use End Session as the session host.');
				}
				const cancelled = peer.membership.kind === 'pending' ? peer.membership.joinRequestId : undefined;
				this.clearResume(session);
				this.removeParticipant(connectionId, peer, session);
				const response = reply('session.left', { sessionId: session.id, participantId: peer.participantId });
				this.peers.get(session.hostConnectionId)?.send(cancelled
					? reply('session.joinCancelled', { sessionId: session.id, joinRequestId: cancelled })
					: response);
				return response;
			}
			case 'session.end': {
				const access = this.authorize(peer, message.payload.sessionId, requestId, true);
				if ('type' in access) { return access; }
				this.endSession(access, requestId, connectionId);
				return reply('session.ended', { sessionId: access.id });
			}
			case 'session.revoke': {
				const access = this.authorize(peer, message.payload.sessionId, requestId, true);
				if ('type' in access) { return access; }
				const guest = access.guestConnectionId ? this.peers.get(access.guestConnectionId) : undefined;
				if (!guest || guest.participantId !== message.payload.participantId) {
					return this.error(requestId, 'REQUEST_NOT_FOUND', 'Approved participant was not found.');
				}
				this.clearResume(access);
				this.clearPeerShares(access, guest, access.guestConnectionId!);
				guest.membership = undefined;
				access.guestConnectionId = undefined;
				const response = reply('session.revoked', { sessionId: access.id, participantId: guest.participantId });
				guest.send(response);
				return response;
			}
			case 'session.refreshInvite': {
				const access = this.authorize(peer, message.payload.sessionId, requestId, true);
				if ('type' in access) { return access; }
    if (access.direct) { return this.error(requestId, 'NOT_AUTHORIZED', 'GitHub sessions require a fresh request.'); }
				this.invites.delete(access.inviteCode);
				this.clearResume(access);
				access.inviteCode = this.issueInvite(access.quickJoin, access.inviteCode); access.inviteExpiresAt = this.now() + INVITE_TTL_MS;
				this.invites.set(access.inviteCode, access.id);
				return reply('session.inviteUpdated', { sessionId: access.id, inviteCode: access.inviteCode });
			}
   case 'tree.changed': case 'file.relocate': {
    const access = this.authorize(peer, message.payload.sessionId, requestId);
    if ('type' in access) { return access; }
    const scope = access.scopes.get(peer.participantId);
    if (message.payload.ownerId !== peer.participantId) { return this.error(requestId, 'NOT_AUTHORIZED', 'Only the source owner can change its tree.'); }
    if (!scope || scope.id !== message.payload.scopeId) { return this.error(requestId, 'SCOPE_CHANGED', 'Sharing scope changed.'); }
    if (message.type === 'tree.changed') {
     const invalidated = new Set(message.payload.invalidated ?? []);
     if (invalidated.size) { this.invalidateAssistantReads(scope.assistant); }
     this.cancelRoutes(route => route.scope.ownerId === peer.participantId && route.scope.scopeId === scope.id && (route.query.kind === 'tree' || invalidated.has(route.query.fileId)));
     for (const [key, share] of access.shares) { if (share.snapshot.ownerId === peer.participantId && invalidated.has(share.snapshot.fileId)) { this.removeShare(access, key, 'stopped'); } }
     const result = reply('tree.changed', message.payload); this.notifyMembers(access, result, connectionId); return result;
    }
    const { previous, replacement, onDemand } = message.payload;
    if ([previous, replacement].some(file => file.ownerId !== peer.participantId || file.scopeId !== scope.id || file.sessionId !== access.id || pathDenial(file.relativePath, scope.rules))
     || previous.fileId === replacement.fileId) { return this.error(requestId, 'NOT_AUTHORIZED', 'Invalid relocation identity.'); }
    const share = access.shares.get(sharedFileKey(replacement));
    if (!share || share.snapshot.generation !== replacement.generation || share.snapshot.relativePath !== replacement.relativePath) { return this.error(requestId, 'FILE_NOT_SHARED', 'Replacement file unavailable.'); }
    share.lazy = onDemand;
    const result = reply('file.relocated', message.payload); this.notifyMembers(access, result, connectionId); return result;
   }
			case 'tree.list': case 'file.read': case 'source.result':
    return this.error(requestId, 'INVALID_MESSAGE', 'This operation requires asynchronous source routing.');
   case 'assistant.grant': {
    const access = this.authorize(peer, message.payload.sessionId, requestId);
    if ('type' in access) { return access; }
    const { ownerId, scopeId, grantId, viewerId } = message.payload;
    const scope = access.scopes.get(peer.participantId);
    if (ownerId !== peer.participantId || !scope?.browse || scope.id !== scopeId) {
     return this.error(requestId, 'SCOPE_CHANGED', 'Review your own sharing folder before granting Ask PairBridge access.');
    }
    const viewer = connectionId === access.hostConnectionId ? access.guestConnectionId : access.hostConnectionId;
    if (grantId && (!viewer || this.peers.get(viewer)?.participantId !== viewerId)) {
     return this.error(requestId, 'NOT_AUTHORIZED', 'The approved teammate changed. Confirm Ask PairBridge access again.');
    }
    this.cancelRoutes(route => route.grant !== undefined && route.scope.sessionId === access.id && route.owner === connectionId);
    scope.assistant?.cancellation.abort();
    scope.assistant = grantId && viewer ? { id: grantId, viewer, cancellation: new AbortController() } : undefined;
    return reply('assistant.grantChanged', message.payload);
   }
   case 'scope.set':
			case 'scope.clear': {
				const access = this.authorize(peer, message.payload.sessionId, requestId);
				if ('type' in access) { return access; }
				if (message.type === 'scope.set' && access.scopes.get(peer.participantId)?.id === message.payload.scopeId) {
					return this.error(requestId, 'SCOPE_CHANGED', 'A new review must use a new scope identity.');
				}
				this.withdrawScope(access, peer.participantId);
				for (const [key, share] of access.shares) {
					if (share.snapshot.ownerId === peer.participantId) { this.removeShare(access, key, 'replaced'); }
				}
				access.scopes.delete(peer.participantId);
				if (message.type === 'scope.clear') { return reply('scope.cleared', { sessionId: access.id, ownerId: peer.participantId }); }
				access.scopes.set(peer.participantId, { id: message.payload.scopeId, rules: message.payload.rules, browse: message.payload.browse, label: message.payload.label });
    if (message.payload.browse) { this.notifyMembers(access, { protocolVersion: PROTOCOL_VERSION, requestId, type: 'scope.available', payload: this.scopeDescription(access, peer.participantId)! }, connectionId); }
				return reply('scope.ready', { sessionId: access.id, ownerId: peer.participantId, scopeId: message.payload.scopeId });
			}
			default: {
				const access = this.authorize(peer, message.payload.sessionId, requestId);
				if ('type' in access) { return access; }
				const payload = message.payload;
				const key = sharedFileKey(payload);
				const owned = access.shares.get(key);
				const scope = access.scopes.get(payload.ownerId);
				if (message.type === 'file.share') {
					if (payload.ownerId !== peer.participantId) { return this.error(requestId, 'NOT_AUTHORIZED', 'Only the owner can share this file.'); }
					if (!scope) { return this.error(requestId, 'SCOPE_REQUIRED', 'Review your sharing folder first.'); }
					if (message.payload.scopeId !== scope.id) { return this.error(requestId, 'SCOPE_CHANGED', 'Sharing scope changed. Review and select the file again.'); }
					if (pathDenial(message.payload.relativePath, scope.rules)) { return this.error(requestId, 'EXCLUDED_FILE', 'This file is excluded by the reviewed sharing policy.'); }
					if (message.payload.revision !== 1) { return this.error(requestId, 'REVISION_MISMATCH', 'New shares start at revision 1.'); }
					// Each explicit share starts a new lifecycle; never accept a delayed replay as a new share.
					if (owned) { return this.error(requestId, 'REVISION_MISMATCH', 'Stop sharing before starting a new file lifecycle.'); }
					const count = [...access.shares.values()].filter(share => share.snapshot.ownerId === peer.participantId).length;
					if (count >= MAX_SHARED_FILES_PER_OWNER) { return this.error(requestId, 'SESSION_FULL', 'Each participant can share at most 10 files. Stop sharing one first.'); }
					access.shares.set(key, { snapshot: message.payload, subscribers: new Set() });
					const available = this.available(message.payload, requestId);
					this.notifyMembers(access, available, connectionId);
					return available;
				}
				if ((message.type === 'file.unshare' || message.type === 'document.snapshot') && payload.ownerId !== peer.participantId) {
					return this.error(requestId, 'NOT_AUTHORIZED', 'Only the owner can change this shared file.');
				}
				if (!owned || owned.snapshot.fileId !== payload.fileId) { return this.error(requestId, 'FILE_NOT_SHARED', 'The selected file is not shared.'); }
				if (!scope || owned.snapshot.scopeId !== scope.id || pathDenial(owned.snapshot.relativePath, scope.rules)) {
					return this.error(requestId, 'SCOPE_CHANGED', 'This file is no longer in the reviewed sharing scope.');
				}
				if (message.type === 'file.unshare') {
					if (message.payload.generation !== owned.snapshot.generation) { return this.error(requestId, 'REVISION_MISMATCH', 'File lifecycle has changed.'); }
					return this.removeShare(access, key, 'stopped', requestId)!;
				}
				if (message.type === 'document.snapshot') {
					if (message.payload.scopeId !== scope.id || message.payload.generation !== owned.snapshot.generation || message.payload.relativePath !== owned.snapshot.relativePath
						|| message.payload.languageId !== owned.snapshot.languageId) { return this.error(requestId, 'REVISION_MISMATCH', 'File lifecycle or metadata has changed.'); }
					if (message.payload.revision > owned.snapshot.revision) {
						owned.snapshot = message.payload;
						for (const subscriber of owned.subscribers) {
							const viewer = this.peers.get(subscriber);
							if (viewer?.membership?.sessionId === access.id && viewer.membership.kind !== 'pending') { viewer.send(message); }
						}
					}
					return reply('sync.ack', { sessionId: access.id, ownerId: payload.ownerId, fileId: payload.fileId,
						generation: owned.snapshot.generation, revision: owned.snapshot.revision });
				}
				if (message.type === 'file.unsubscribe') {
					owned.subscribers.delete(connectionId);
					this.releaseLazy(access, key, owned);
					return reply('file.unsubscribed', { sessionId: access.id, ownerId: payload.ownerId, fileId: payload.fileId });
				}
				if (message.type === 'sync.ack') {
					if (message.payload.generation !== owned.snapshot.generation || message.payload.revision > owned.snapshot.revision) {
						return this.error(requestId, 'REVISION_MISMATCH', 'Unknown document revision.');
					}
					return reply('sync.ack', message.payload);
				}
				const subscriptions = [...access.shares.values()].filter(share => share.subscribers.has(connectionId)).length;
				if (!owned.subscribers.has(connectionId) && subscriptions >= MAX_SUBSCRIPTIONS_PER_VIEWER) {
					return this.error(requestId, 'SESSION_FULL', 'Close a shared tab before opening more than 10 live subscriptions.');
				}
				owned.subscribers.add(connectionId);
				return reply('document.snapshot', owned.snapshot);
			}
		}
	}


 // Source I/O is asynchronous. Legacy selected-file requests remain synchronous
 // for protocol experiments, while the transport always uses this entry point.
 async request(connectionId: string, input: unknown, internal = true): Promise<ServerMessage> {
  const parsed = parseClientMessage(input);
  if (!parsed.ok) { return this.handle(connectionId, input); }
  const message = parsed.value;
  if (message.type === 'source.result') { return this.acceptSource(connectionId, message); }
  const peer = this.peers.get(connectionId);
  if (!peer || !('sessionId' in message.payload)) { return this.handle(connectionId, input); }
  let query: SourceQuery;
  let ownerId: string;
  let scopeId: string;
  if (message.type === 'tree.list') {
   query = { kind: 'tree', directoryId: message.payload.directoryId, cursor: message.payload.cursor };
   ownerId = message.payload.ownerId; scopeId = message.payload.scopeId;
  } else if (message.type === 'file.read') {
   query = { kind: 'read', fileId: message.payload.fileId, generation: message.payload.generation };
   ownerId = message.payload.ownerId; scopeId = message.payload.scopeId;
  } else if (message.type === 'file.open' || message.type === 'file.subscribe' || message.type === 'sync.resync') {
   const session = this.sessions.get(message.payload.sessionId);
   const file = session?.shares.get(sharedFileKey(message.payload))?.snapshot;
   if (!file || !session?.scopes.get(file.ownerId)?.browse) { return this.handle(connectionId, input); }
   query = { kind: 'read', fileId: file.fileId, generation: file.generation };
   ownerId = file.ownerId; scopeId = file.scopeId;
  } else { return this.handle(connectionId, input); }
  const session = this.authorize(peer, message.payload.sessionId, message.requestId);
  if ('type' in session) { return session; }
  const scope = this.scopeDescription(session, ownerId);
  if (!scope || scope.scopeId !== scopeId) { return this.error(message.requestId, 'SCOPE_CHANGED', 'The shared folder is no longer available. Refresh the tree.'); }
  const owner = this.connectionFor(session, ownerId);
  if (!owner || owner === connectionId) { return this.error(message.requestId, 'NOT_AUTHORIZED', 'Only another approved participant can browse this folder.'); }
  const assistant = (message.type === 'tree.list' || message.type === 'file.read') && message.payload.purpose === 'assistant';
  const grant = assistant ? session.scopes.get(ownerId)?.assistant : undefined;
  if (assistant && (!internal || grant?.viewer !== connectionId)) {
   return this.error(message.requestId, 'NOT_AUTHORIZED', 'The file owner has not granted Ask PairBridge access.');
  }
  if (this.routed.size >= 200 || [...this.routed.values()].filter(route => route.viewer === connectionId).length >= 8) {
   return this.error(message.requestId, 'RATE_LIMITED', 'Too many pending reads. Wait before retrying.');
  }
  if (!grant && query.kind === 'read' && [...session.shares.values()].filter(share => share.subscribers.has(connectionId)).length >= MAX_SUBSCRIPTIONS_PER_VIEWER
   && !session.shares.get(sharedFileKey({ ownerId, fileId: query.fileId }))?.subscribers.has(connectionId)) {
   return this.error(message.requestId, 'SESSION_FULL', 'Close a shared tab before opening more than 10 live subscriptions.');
  }
  return new Promise(resolve => {
   const requestId = randomUUID();
   const timer = setTimeout(() => {
    const route = this.routed.get(requestId);
    route?.finish(this.error(message.requestId, 'FILE_NOT_FOUND', 'The file owner did not respond. Refresh and retry.'));
   }, 3500);
   const route: RoutedRead = { viewer: connectionId, owner, scope, query, grant, finish: result => {
    clearTimeout(timer); this.routed.delete(requestId); resolve({ ...result, requestId: message.requestId });
   } };
   this.routed.set(requestId, route);
   this.peers.get(owner)!.send({ protocolVersion: PROTOCOL_VERSION, requestId, type: 'source.request', payload: { sessionId: session.id, ownerId, scopeId, query, ...(grant ? { grantId: grant.id } : {}) } });
  });
 }

 assistantAccess(viewer: string, sessionId: string): { scope: SharedScope; signal: AbortSignal; selected: SharedFile[] } | undefined {
  const peer = this.peers.get(viewer);
  if (!peer) { return; }
  const session = this.authorize(peer, sessionId, 'assistant');
  if ('type' in session) { return; }
  const teammate = this.peers.get((session.hostConnectionId === viewer ? session.guestConnectionId : session.hostConnectionId) ?? '');
  if (!teammate) { return; }
  const scope = this.scopeDescription(session, teammate.participantId);
  const grant = session.scopes.get(teammate.participantId)?.assistant;
  if (!scope || grant?.viewer !== viewer || grant.cancellation.signal.aborted) { return; }
  const selected = [...session.shares.values()]
   .filter(share => !share.lazy && share.snapshot.scopeId === scope.scopeId && share.snapshot.ownerId === scope.ownerId)
   .map(share => this.available(share.snapshot, 'assistant').payload);
  return { scope, signal: grant.cancellation.signal, selected };
 }

 private acceptSource(connectionId: string, message: Extract<ClientMessage, { type: 'source.result' }>): ServerMessage {
  const route = this.routed.get(message.requestId);
  if (!route || route.owner !== connectionId) { return this.error(message.requestId, 'REQUEST_NOT_FOUND', 'Source request is no longer pending.'); }
  const session = this.sessions.get(route.scope.sessionId);
  const viewer = this.peers.get(route.viewer);
  const current = session && this.scopeDescription(session, route.scope.ownerId);
  if (!session || !viewer || !current || current.scopeId !== route.scope.scopeId
   || (route.grant && session.scopes.get(current.ownerId)?.assistant !== route.grant)
   || viewer.membership?.sessionId !== session.id || viewer.membership.kind === 'pending'
   || message.payload.sessionId !== session.id || message.payload.scopeId !== current.scopeId) {
   route.finish(this.error(message.requestId, 'SCOPE_CHANGED', 'Sharing scope changed during the request.'));
   return this.error(message.requestId, 'SCOPE_CHANGED', 'Sharing scope changed during the request.');
  }
  const result = message.payload.result;
  const rules = session.scopes.get(current.ownerId)!.rules;
  const invalid = () => {
   const error = this.error(message.requestId, 'INVALID_MESSAGE', 'Source returned an invalid or unavailable resource.');
   route.finish(error); return error;
  };
  if (result.kind === 'error') { route.finish(this.error(message.requestId, result.error.code, result.error.message)); }
  else if (result.kind === 'tree' && route.query.kind === 'tree') {
   const page = result.page;
   if (page.sessionId !== session.id || page.ownerId !== current.ownerId || page.scopeId !== current.scopeId
    || page.directoryId !== route.query.directoryId || page.cursor !== route.query.cursor
    || (page.nextCursor !== undefined && page.nextCursor <= page.cursor)
    || new Set(page.entries.map(entry => entry.fileId)).size !== page.entries.length
    || page.entries.some(entry => pathDenial(entry.relativePath, rules, entry.kind === 'directory'))) { return invalid(); }
   route.finish({ protocolVersion: PROTOCOL_VERSION, requestId: message.requestId, type: 'tree.entries', payload: page });
  } else if (result.kind === 'read' && route.query.kind === 'read') {
   const snapshot = result.snapshot;
   if (snapshot.sessionId !== session.id || snapshot.ownerId !== current.ownerId || snapshot.scopeId !== current.scopeId
    || snapshot.fileId !== route.query.fileId || snapshot.generation !== route.query.generation || pathDenial(snapshot.relativePath, rules)) { return invalid(); }
   if (route.grant) {
    route.finish({ protocolVersion: PROTOCOL_VERSION, requestId: message.requestId, type: 'document.snapshot', payload: snapshot });
    return { protocolVersion: PROTOCOL_VERSION, requestId: message.requestId, type: 'source.accepted', payload: { sessionId: session.id } };
   }
   const key = sharedFileKey(snapshot); let share = session.shares.get(key);
   if (!share?.subscribers.has(route.viewer) && [...session.shares.values()].filter(value => value.subscribers.has(route.viewer)).length >= MAX_SUBSCRIPTIONS_PER_VIEWER) {
    route.finish(this.error(message.requestId, 'SESSION_FULL', 'Close a shared tab before opening more than 10 live subscriptions.'));
    return this.error(message.requestId, 'SESSION_FULL', 'Subscription limit reached.');
   }
   if (share && (share.snapshot.generation !== snapshot.generation || share.snapshot.scopeId !== snapshot.scopeId
    || share.snapshot.relativePath !== snapshot.relativePath || share.snapshot.languageId !== snapshot.languageId)) { return invalid(); }
   if (!share) {
    if ([...session.shares.values()].filter(value => value.snapshot.ownerId === current.ownerId).length >= MAX_SHARED_FILES_PER_OWNER) {
     route.finish(this.error(message.requestId, 'SESSION_FULL', 'The owner has 10 active files. Close a shared tab or stop a selected share.'));
     return this.error(message.requestId, 'SESSION_FULL', 'Active file limit reached.');
    }
    share = { snapshot, subscribers: new Set(), lazy: true }; session.shares.set(key, share);
   }
   if (snapshot.revision > share.snapshot.revision) { share.snapshot = snapshot; }
   share.subscribers.add(route.viewer);
   route.finish({ protocolVersion: PROTOCOL_VERSION, requestId: message.requestId, type: 'document.snapshot', payload: share.snapshot });
  } else { return invalid(); }
  return { protocolVersion: PROTOCOL_VERSION, requestId: message.requestId, type: 'source.accepted', payload: { sessionId: session.id } };
 }

 private connectionFor(session: Session, ownerId: string): string | undefined {
  return [session.hostConnectionId, session.guestConnectionId].find(id => id && this.peers.get(id)?.participantId === ownerId);
 }
 private scopeDescription(session: Session, ownerId: string): SharedScope | undefined {
  const scope = session.scopes.get(ownerId); const connection = this.connectionFor(session, ownerId);
  if (!scope?.browse || !connection) { return; }
  return { sessionId: session.id, ownerId, scopeId: scope.id, label: scope.label ?? 'Shared folder', ownerName: this.peers.get(connection)?.displayName ?? 'Participant' };
 }
 private cancelRoutes(predicate: (route: RoutedRead) => boolean): void {
  for (const route of [...this.routed.values()]) { if (predicate(route)) { route.finish(this.error('cancelled', 'SCOPE_CHANGED', 'The session or shared folder changed.')); } }
 }
 private invalidateAssistantReads(grant?: AssistantGrant): void {
  if (!grant || grant.cancellation.signal.aborted) { return; }
  grant.cancellation.abort();
  grant.cancellation = new AbortController();
 }
 private withdrawScope(session: Session, ownerId: string): void {
  session.scopes.get(ownerId)?.assistant?.cancellation.abort();
  const scope = this.scopeDescription(session, ownerId);
  if (scope) { this.notifyMembers(session, { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type: 'scope.unavailable', payload: { sessionId: session.id, ownerId, scopeId: scope.scopeId } }); }
  this.cancelRoutes(route => route.scope.sessionId === session.id && route.scope.ownerId === ownerId);
 }
 private releaseLazy(session: Session, key: string, share: SharedDocument): void {
  if (!share.lazy || share.subscribers.size) { return; }
  session.shares.delete(key);
  const file = share.snapshot; const owner = this.connectionFor(session, file.ownerId);
  if (owner) { this.peers.get(owner)?.send({ protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type: 'source.release', payload: { sessionId: session.id, ownerId: file.ownerId, scopeId: file.scopeId, fileId: file.fileId, generation: file.generation } }); }
 }

	disconnect(connectionId: string): void {
		const peer = this.peers.get(connectionId);
		const session = peer?.membership ? this.sessions.get(peer.membership.sessionId) : undefined;
		if (peer && session) {
			if (peer.membership?.kind === 'host') {
				this.endSession(session, randomUUID(), connectionId);
			} else {
				const cancelled = peer.membership?.kind === 'pending' ? peer.membership.joinRequestId : undefined;
				if (peer.membership?.kind === 'member' && session.resumeCode) {
     session.resumeExpiresAt = this.now() + INVITE_TTL_MS;
    }
    this.removeParticipant(connectionId, peer, session);
				this.peers.get(session.hostConnectionId)?.send(cancelled
					? { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type: 'session.joinCancelled', payload: { sessionId: session.id, joinRequestId: cancelled } }
					: { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(),
					type: 'session.left', payload: { sessionId: session.id, participantId: peer.participantId } });
			}
		}
		this.peers.delete(connectionId);
		this.reserved.delete(connectionId);
	}

 private issueInvite(quickJoin?: boolean, previous?: string): string {
  let code: string;
  do { code = quickJoin ? String(randomInt(1_000_000)).padStart(6, '0') : randomBytes(16).toString('hex'); }
  while (code === previous || this.invites.has(code));
  return code;
 }

 private clearResume(session: Session): void {
  if (session.resumeCode) { this.invites.delete(session.resumeCode); }
  session.resumeCode = undefined;
  session.resumeExpiresAt = undefined;
 }

 private peerProfile(peer: Peer, includeAvatar?: boolean) {
  return { peerId: peer.participantId, peerName: peer.displayName ?? 'Participant',
   ...(includeAvatar && peer.profile ? { peerAvatar: peer.profile.avatarUrl } : {}) };
 }

	private authorize(peer: Peer, sessionId: string, requestId: string, hostOnly = false): Session | ServerMessage {
		const session = this.sessions.get(sessionId);
		if (!session) { return this.error(requestId, 'SESSION_NOT_FOUND', 'Session does not exist.'); }
		if (peer.membership?.sessionId !== sessionId) {
			return this.error(requestId, 'NOT_AUTHORIZED', 'You do not belong to this session.');
		}
		if (peer.membership.kind === 'pending') {
			return this.error(requestId, 'APPROVAL_REQUIRED', 'Host approval is required.');
		}
		if (hostOnly && peer.membership.kind !== 'host') {
			return this.error(requestId, 'NOT_AUTHORIZED', 'Only the session host can perform this action.');
		}
		return session;
	}

	private removeParticipant(connectionId: string, peer: Peer, session: Session): void {
		this.clearPeerShares(session, peer, connectionId);
		if (peer.membership?.kind === 'pending') { session.pending.delete(peer.membership.joinRequestId); }
		if (session.guestConnectionId === connectionId) { session.guestConnectionId = undefined; }
		peer.membership = undefined;
	}

	private endSession(session: Session, requestId: string, exceptConnectionId: string): void {
		this.invites.delete(session.inviteCode);
		this.clearResume(session);
		this.sessions.delete(session.id);
		this.cancelRoutes(route => route.scope.sessionId === session.id);
		for (const [id, peer] of this.peers) {
			if (peer.membership?.sessionId === session.id) {
				peer.membership = undefined;
				if (id !== exceptConnectionId) {
					peer.send({ protocolVersion: PROTOCOL_VERSION, requestId, type: 'session.ended', payload: { sessionId: session.id } });
				}
			}
		}
		session.pending.clear();
		session.shares.clear();
		for (const scope of session.scopes.values()) { scope.assistant?.cancellation.abort(); }
		session.scopes.clear();
	}

	private available(snapshot: DocumentSnapshot['payload'], requestId: string): Extract<ServerMessage, { type: 'file.available' }> {
		const { content: _content, revision: _revision, ...metadata } = snapshot;
		return { protocolVersion: PROTOCOL_VERSION, requestId, type: 'file.available', payload: metadata };
	}

	private notifyMembers(session: Session, message: ServerMessage, except?: string): void {
		for (const id of [session.hostConnectionId, session.guestConnectionId]) {
			if (!id || id === except) { continue; }
			const peer = this.peers.get(id);
			if (peer?.membership?.sessionId === session.id && peer.membership.kind !== 'pending') { peer.send(message); }
		}
	}

	private removeShare(session: Session, key: string, reason: 'stopped' | 'replaced' | 'owner-left', requestId: string = randomUUID()): Extract<ServerMessage, { type: 'file.unshared' }> | undefined {
		const share = session.shares.get(key);
		if (!share) { return; }
		session.shares.delete(key);
		share.subscribers.clear();
		const { ownerId, fileId, generation } = share.snapshot;
  this.invalidateAssistantReads(session.scopes.get(ownerId)?.assistant);
  this.cancelRoutes(route => route.scope.sessionId === session.id && route.scope.ownerId === ownerId && route.query.kind === 'read' && route.query.fileId === fileId);
		const message: Extract<ServerMessage, { type: 'file.unshared' }> = { protocolVersion: PROTOCOL_VERSION, requestId,
			type: 'file.unshared', payload: { sessionId: session.id, ownerId, fileId, generation, reason } };
		this.notifyMembers(session, message);
		return message;
	}

	private clearPeerShares(session: Session, peer: Peer, connectionId: string): void {
		this.withdrawScope(session, peer.participantId);
		session.scopes.delete(peer.participantId);
  for (const scope of session.scopes.values()) {
   if (scope.assistant?.viewer === connectionId) { scope.assistant.cancellation.abort(); scope.assistant = undefined; }
  }
		this.cancelRoutes(route => route.viewer === connectionId || route.owner === connectionId);
		for (const [key, share] of session.shares) {
			share.subscribers.delete(connectionId);
			this.releaseLazy(session, key, share);
			if (share.snapshot.ownerId === peer.participantId) { this.removeShare(session, key, 'owner-left'); }
		}
	}

	private error(requestId: string, code: ErrorCode, message: string): ServerMessage {
		return { protocolVersion: PROTOCOL_VERSION, requestId, type: 'error', payload: { code, message } };
	}
}
