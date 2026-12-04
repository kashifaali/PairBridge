import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { matchesReply } from './responseValidation';
import { assistantStatusSchema, assistantReplySchema, type AssistantReply, parseServerMessage, PAIRBRIDGE_HOSTED_RELAY, sharedFileKey, type ClientMessage, type ServerMessage, type ErrorCode, type SharedFile, type SharedScope } from '@pairbridge/protocol';

export type TerminalReason = 'disconnected' | 'revoked' | 'left' | 'ended' | 'rejected';
export type SessionState = { kind: 'idle'; reason?: TerminalReason }
	| { kind: 'pending'; sessionId: string; joinRequestId: string }
	| { kind: 'host'; sessionId: string; participantId: string; inviteCode: string; quickJoin?: boolean }
	| { kind: 'member'; sessionId: string; participantId: string; hostId: string };
export type ApprovalRequest = Extract<ServerMessage, { type: 'session.approvalRequested' }>['payload'];

export class SessionRequestError extends Error {
	constructor(readonly code: ErrorCode, message: string) { super(message); }
}

export class RelayUnavailableError extends Error {
 readonly code = 'RELAY_UNAVAILABLE';
 constructor() { super('Cannot connect to the PairBridge relay. Start the relay and check the configured server URL.'); }
}

// One live connection is one server-assigned identity. No automatic reconnect or request replay.
export class SessionClient extends EventEmitter<{
	state: [SessionState];
	message: [ServerMessage];
	file: [ServerMessage];
	disconnected: [string];
}> {
	private socket?: Socket;
 private socketToken?: string;
 private readyRequest?: string;
 get identityConnected(): boolean { return !!this.socketToken && !!this.socket?.connected; }
 resetIdentity(): void {
  this.recovery = undefined; this.recovering = undefined; this.applicant = undefined;
  this.readyRequest = undefined; if (this.socketToken) { this.disconnect(); } this.socketToken = undefined;
 }
 async refreshIdentity(token: string): Promise<void> {
  const socket = this.socket;
  if (!socket?.connected || !this.socketToken) { return; }
  const ok: unknown = await socket.timeout(5000).emitWithAck('pairbridge:identityRefresh', token);
  if (ok !== true || this.socket !== socket || !socket.connected) { throw new Error('Relay authentication expired.'); }
  this.socketToken = token;
 }
 async ready(requestId: string): Promise<unknown> {
  const socket = this.socket;
  if (!socket?.connected || !this.socketToken || this.state.kind !== 'idle') { throw new Error('Verified relay connection required.'); }
  this.readyRequest = requestId;
  this.applicant = undefined; this.recovery = undefined; this.recovering = undefined;
  try {
   const result: unknown = await socket.timeout(11000).emitWithAck('pairbridge:ready', requestId);
   if (result !== 'waiting') { this.readyRequest = undefined; }
   return result;
  } catch (error) {
   if (this.socket === socket) { this.readyRequest = undefined; this.disconnect(); }
   throw error;
  }
 }

	private serverUrl?: string;
	get endpoint(): string | undefined { return this.serverUrl; }
	private scopeEpoch = 0;
 get connectionEpoch(): number { return this.scopeEpoch; }
 private joinCorrelation?: string;
 private applicant?: { inviteCode: string; displayName: string; quick?: boolean };
 private recovery?: { endpoint: string; sessionId: string; inviteCode: string; displayName: string; quick?: boolean };
 private recovering?: string;
 get canReconnect(): boolean { return this.state.kind === 'idle' && !!this.recovery; }
 get reconnectsDirectly(): boolean { return !!this.recovery?.quick; }
 get recoveringSessionId(): string | undefined { return this.recovering; }
 private participant?: { participantId: string; displayName: string; avatarUrl?: string };
 get approvedParticipant() { return this.participant; }
 async reconnectAndRejoin(token?: string): Promise<void> {
  const recovery = this.recovery;
  if (!this.canReconnect || !recovery) { throw new Error('No interrupted participant session to recover. Start or join a session.'); }
  await this.connect(recovery.endpoint, token);
  this.recovering = recovery.sessionId;
  try {
   if (recovery.quick) { this.applicant = recovery; }
   await this.request({ protocolVersion: 2, requestId: randomUUID(), type: recovery.quick ? 'session.join' : 'session.joinRequest',
    payload: { inviteCode: recovery.inviteCode, displayName: recovery.displayName } });
  } catch (error) {
   this.recovering = undefined;
   if (error instanceof SessionRequestError && error.code === 'SESSION_NOT_FOUND') { this.recovery = undefined; }
   this.emit('state', this.state); throw error;
  }
 }
 async revokeParticipant(): Promise<void> {
  const state = this.state; const participant = this.participant;
  if (state.kind !== 'host' || !participant) { throw new Error('No approved participant to revoke.'); }
  await this.request({ protocolVersion: 2, requestId: randomUUID(), type: 'session.revoke', payload: { sessionId: state.sessionId, participantId: participant.participantId } });
 }
	private currentState: SessionState = { kind: 'idle' };
	private readonly scopes = new Map<string, SharedScope>();
	get remoteScopes(): SharedScope[] { return [...this.scopes.values()]; }
	private readonly files = new Map<string, SharedFile>();
	get availableFiles(): SharedFile[] { return [...this.files.values()]; }
	private readonly pending = new Map<string, ApprovalRequest>();
	get state(): SessionState { return this.currentState; }
	get pendingRequests(): ApprovalRequest[] { return [...this.pending.values()]; }

	async connect(url: string, token?: string): Promise<void> {
		const endpoint = new URL(url);
		if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
			|| endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
			throw new Error('PairBridge server URL must be an HTTP(S) origin, for example http://127.0.0.1:43123.');
		}
		if (endpoint.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) { throw new Error('Use HTTPS/WSS for a non-loopback PairBridge relay.'); }
		if (token && endpoint.origin !== PAIRBRIDGE_HOSTED_RELAY) { throw new Error('GitHub sessions use the hosted PairBridge relay.'); }
  if (this.socket?.connected && this.serverUrl === endpoint.origin && token === this.socketToken) { return; }
		if (this.state.kind !== 'idle') { throw new Error('Leave or end the current session before changing the relay.'); }
		this.socket?.removeAllListeners();
		this.socket?.disconnect();
		this.serverUrl = endpoint.origin;
  this.socketToken = token;
  this.readyRequest = undefined;
		const socket = io(endpoint.origin, { transports: ['websocket'], reconnection: false, autoConnect: false, timeout: endpoint.protocol === 'https:' ? 90000 : 5000, forceNew: true, auth: { ...(token && { accessToken: token }), peerProfiles: true } });
		this.socket = socket;
		this.scopeEpoch += 1;
		socket.on('pairbridge:message', (input: unknown) => {
			if (this.socket !== socket || !socket.connected) { return; }
			const parsed = parseServerMessage(input);
			if (!parsed.ok) { socket.disconnect(); return; }
			this.accept(parsed.value);
			this.emit('message', parsed.value);
		});
		socket.on('disconnect', reason => {
   if (this.socket !== socket) { return; }
   this.readyRequest = undefined;
   const state = this.state;
   if (state.kind === 'member' && this.applicant && this.serverUrl) { this.recovery = { endpoint: this.serverUrl, sessionId: state.sessionId, ...this.applicant }; }
   // Keep an explicit leave/revoke/end reason if transport closes afterwards.
   if (state.kind !== 'idle') { this.setState({ kind: 'idle', reason: 'disconnected' }); }
			this.emit('state', this.state);
			this.emit('disconnected', reason);
		});
		await new Promise<void>((resolve, reject) => {
			const cleanup = () => { socket.off('connect', connected); socket.off('connect_error', failed); };
			const connected = () => { cleanup(); resolve(); };
			const failed = () => {
				cleanup(); socket.disconnect();
				reject(new RelayUnavailableError());
			};
			socket.once('connect', connected);
			socket.once('connect_error', failed);
			socket.connect();
		});
	}

 async assistantStatus(sessionId: string) {
  if (!this.socket?.connected) { return { supported: false, enabled: false, granted: false }; }
  try { return assistantStatusSchema.parse(await this.socket.timeout(1800).emitWithAck('pairbridge:assistantStatus', sessionId)); }
  catch { return { supported: false, enabled: false, granted: false }; }
 }
 async askAssistant(input: {sessionId: string; question: string; attachment?: {name: string; content: string}}): Promise<AssistantReply> {
  const socket = this.socket, epoch = this.scopeEpoch;
  if (!socket?.connected) { throw new Error('Join a session first.'); }
  const result = assistantReplySchema.parse(await socket.timeout(48000).emitWithAck('pairbridge:assistantAsk', input));
  if (this.socket !== socket || epoch !== this.scopeEpoch || !socket.connected) { throw new Error('Session changed.'); }
  return result;
 }

	request(input: ClientMessage): Promise<ServerMessage> {
		const socket = this.socket;
		if (!socket?.connected) { return Promise.reject(new Error('PairBridge is disconnected. Start or join a session again.')); }
		const epoch = this.scopeEpoch;
		return new Promise((resolve, reject) => {
			socket.timeout(5000).emit('pairbridge:request', input, (error: Error | null, response: unknown) => {
				if (this.socket !== socket || !socket.connected || this.scopeEpoch !== epoch) {
					reject(new Error('Session changed before the relay reply; the old result was discarded.')); return;
				}
				if (error) {
					socket.disconnect();
					reject(new Error('Request result is unknown because the relay did not reply. Connection closed; start or join again.'));
					return;
				}
				const parsed = parseServerMessage(response);
				if (!parsed.ok || !matchesReply(input, parsed.value)) {
					socket.disconnect(); reject(new Error('Relay returned an invalid response. Connection closed.')); return;
				}
				if (parsed.value.type === 'error') {
					reject(new SessionRequestError(parsed.value.payload.code, parsed.value.payload.message)); return;
				}
				// Apply acknowledgement state synchronously before subsequent pushed events.
				this.accept(parsed.value, true);
				resolve(parsed.value);
			});
		});
	}

	async start(displayName: string, quickJoin = false): Promise<ServerMessage> {
  this.recovery = undefined; this.recovering = undefined;
		return this.request({ protocolVersion: 2, requestId: randomUUID(), type: 'session.create', payload: { displayName, ...(quickJoin && { quickJoin: true as const }) } });
	}
	async join(inviteCode: string, displayName: string, quick = false): Promise<ServerMessage> {
  this.recovery = undefined; this.recovering = undefined; this.applicant = { inviteCode, displayName, quick };
		return this.request({ protocolVersion: 2, requestId: randomUUID(), type: quick ? 'session.join' : 'session.joinRequest', payload: { inviteCode, displayName } });
	}
	async decide(joinRequestId: string, approve: boolean): Promise<ServerMessage> {
		if (this.state.kind !== 'host') { throw new Error('Only the session host can review join requests.'); }
		try {
			return await this.request({ protocolVersion: 2, requestId: randomUUID(), type: approve ? 'session.approve' : 'session.reject',
				payload: { sessionId: this.state.sessionId, joinRequestId } });
		} catch (error) {
			if (error instanceof SessionRequestError && error.code === 'REQUEST_NOT_FOUND') {
				this.pending.delete(joinRequestId); this.emit('state', this.state);
			}
			throw error;
		}
	}
	async leave(): Promise<ServerMessage> {
		if (this.state.kind === 'idle') { throw new Error('There is no active session to leave.'); }
		return this.request({ protocolVersion: 2, requestId: randomUUID(), type: this.state.kind === 'host' ? 'session.end' : 'session.leave',
			payload: { sessionId: this.state.sessionId } });
	}

	disconnect(): void { this.socket?.disconnect(); }

	dispose(): void {
		this.removeAllListeners();
		this.socket?.removeAllListeners();
		this.socket?.disconnect();
		this.socket = undefined;
		this.scopeEpoch += 1;
		this.currentState = { kind: 'idle' };
  this.recovery = undefined; this.recovering = undefined; this.applicant = undefined; this.participant = undefined;
		this.pending.clear();
		this.files.clear(); this.scopes.clear();
	}

	private accept(message: ServerMessage, acknowledgement = false): void {
		const state = this.currentState;
		switch (message.type) {
   case 'session.connected': {
    if (!this.identityConnected || state.kind !== 'idle' || this.readyRequest !== message.requestId) { return; }
    this.readyRequest = undefined;
    const { sessionId, participantId, hostId, peerId, peerName, peerAvatar } = message.payload;
    this.participant = { participantId: peerId, displayName: peerName, ...(peerAvatar && { avatarUrl: peerAvatar }) };
    this.setState(participantId === hostId ? { kind: 'host', sessionId, participantId, inviteCode: '' }
     : { kind: 'member', sessionId, participantId, hostId });
    break;
   }
			case 'session.created':
				if (!acknowledgement || state.kind !== 'idle') { return; }
				this.setState({ kind: 'host', sessionId: message.payload.sessionId, participantId: message.payload.participantId, inviteCode: message.payload.inviteCode, ...(/^\d{6}$/.test(message.payload.inviteCode) && { quickJoin: true }) }); break;
			case 'session.inviteUpdated':
				if (acknowledgement && state.kind === 'host' && state.sessionId === message.payload.sessionId) { this.currentState = { ...state, inviteCode: message.payload.inviteCode }; }
				break;
   case 'session.admitted': {
    if (!acknowledgement || state.kind !== 'idle' || !this.applicant?.quick) { return; }
    const { sessionId, participantId, hostId, peerId, peerName, peerAvatar, resumeCode, scopes, files } = message.payload;
    this.participant = { participantId: peerId, displayName: peerName, avatarUrl: peerAvatar };
    this.applicant = { ...this.applicant, inviteCode: resumeCode };
    this.recovery = undefined;
    this.setState({ kind: 'member', sessionId, participantId, hostId });
    for (const scope of scopes) {
     if (scope.sessionId !== sessionId || scope.ownerId !== hostId) { continue; }
     this.scopes.set(scope.ownerId, scope);
     this.emit('file', { ...message, type: 'scope.available', payload: scope });
    }
    for (const file of files) {
     if (file.sessionId !== sessionId || file.ownerId !== hostId) { continue; }
     this.files.set(sharedFileKey(file), file);
     this.emit('file', { ...message, type: 'file.available', payload: file });
    }
    this.recovering = undefined;
    break;
   }
   case 'session.peerJoined': {
    if (state.kind !== 'host' || !state.quickJoin || acknowledgement || state.sessionId !== message.payload.sessionId) { return; }
    const { peerId, peerName, peerAvatar } = message.payload;
    this.participant = { participantId: peerId, displayName: peerName, avatarUrl: peerAvatar };
    this.currentState = { ...state, inviteCode: '' };
    break;
   }
			case 'session.joinPending':
				if (!acknowledgement || state.kind !== 'idle') { return; }
				this.joinCorrelation = message.requestId;
				this.setState({ kind: 'pending', ...message.payload }); break;
			case 'session.joined':
				if (state.kind !== 'pending' || state.sessionId !== message.payload.sessionId || this.joinCorrelation !== message.requestId) { return; }
				this.setState({ kind: 'member', ...message.payload }); break;
			case 'session.approvalRequested':
				if (state.kind === 'host' && state.sessionId === message.payload.sessionId) { this.pending.set(message.payload.joinRequestId, message.payload); }
				break;
			case 'session.approved':
    if (acknowledgement && state.kind === 'host' && state.sessionId === message.payload.sessionId) {
     this.participant = { participantId: message.payload.participantId, displayName: this.pending.get(message.payload.joinRequestId)?.displayName ?? 'Participant' };
    }
    this.pending.delete(message.payload.joinRequestId); break;
   case 'session.requestRejected':
			case 'session.joinCancelled':
				this.pending.delete(message.payload.joinRequestId); break;
			case 'session.rejected':
				if (state.kind === 'pending' && state.joinRequestId === message.payload.joinRequestId) { this.setState({ kind: 'idle', reason: 'rejected' }); }
				break;
			case 'session.ended':
				if (state.kind !== 'idle' && state.sessionId === message.payload.sessionId) { this.setState({ kind: 'idle', reason: 'ended' }); }
				break;
			case 'session.left':
			case 'session.revoked':
				if (state.kind !== 'idle' && state.sessionId === message.payload.sessionId
					&& (state.kind === 'pending' || state.participantId === message.payload.participantId)) { this.setState({ kind: 'idle', reason: message.type === 'session.revoked' ? 'revoked' : 'left' }); }
    if (state.kind === 'host' && state.sessionId === message.payload.sessionId && this.participant?.participantId === message.payload.participantId) { this.participant = undefined; }
				break;
		}
  if ((this.state.kind === 'host' || this.state.kind === 'member') && 'sessionId' in message.payload && this.state.sessionId === message.payload.sessionId) {
   if (message.type === 'scope.available' && message.payload.ownerId !== this.state.participantId) { this.scopes.set(message.payload.ownerId, message.payload); }
   if (message.type === 'scope.unavailable') {
    if (this.scopes.get(message.payload.ownerId)?.scopeId === message.payload.scopeId) { this.scopes.delete(message.payload.ownerId); }
    for (const [key, file] of this.files) { if (file.ownerId === message.payload.ownerId && file.scopeId === message.payload.scopeId) { this.files.delete(key); } }
   }
   if (['scope.available', 'scope.unavailable', 'source.request', 'source.release', 'tree.changed', 'file.relocated'].includes(message.type)) { this.emit('file', message); }
  }
		if (message.type === 'file.available' || message.type === 'file.unshared' || message.type === 'document.snapshot') {
			if ((this.state.kind === 'host' || this.state.kind === 'member') && this.state.sessionId === message.payload.sessionId) {
				const key = sharedFileKey(message.payload);
				if (message.type === 'file.available' && message.payload.ownerId !== this.state.participantId) { this.files.set(key, message.payload); }
				if (message.type === 'file.unshared' && this.files.get(key)?.generation === message.payload.generation) { this.files.delete(key); }
				this.emit('file', message);
			}
		}
		this.emit('state', this.state);
	}

	private setState(state: SessionState): void {
		if (JSON.stringify(state) !== JSON.stringify(this.currentState)) { this.scopeEpoch += 1; }
		this.currentState = state;
		if (state.kind === 'idle') {
   this.pending.clear(); this.files.clear(); this.scopes.clear(); this.participant = undefined; this.joinCorrelation = undefined;
   if (state.reason !== 'disconnected') { this.recovery = undefined; this.recovering = undefined; this.applicant = undefined; }
  }
	}
}
