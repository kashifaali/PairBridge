import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { parseServerMessage, sharedFileKey, type ClientMessage, type ServerMessage, type ErrorCode, type SharedFile } from '@pairbridge/protocol';

export type SessionState = { kind: 'idle' }
	| { kind: 'pending'; sessionId: string; joinRequestId: string }
	| { kind: 'host'; sessionId: string; participantId: string; inviteCode: string }
	| { kind: 'member'; sessionId: string; participantId: string; hostId: string };
export type ApprovalRequest = Extract<ServerMessage, { type: 'session.approvalRequested' }>['payload'];

export class SessionRequestError extends Error {
	constructor(readonly code: ErrorCode, message: string) { super(message); }
}

// One live connection is one server-assigned identity. No automatic reconnect or request replay.
export class SessionClient extends EventEmitter<{
	state: [SessionState];
	message: [ServerMessage];
	file: [ServerMessage];
	disconnected: [string];
}> {
	private socket?: Socket;
	private serverUrl?: string;
	private scopeEpoch = 0;
	private currentState: SessionState = { kind: 'idle' };
	private readonly files = new Map<string, SharedFile>();
	get availableFiles(): SharedFile[] { return [...this.files.values()]; }
	private readonly pending = new Map<string, ApprovalRequest>();
	get state(): SessionState { return this.currentState; }
	get pendingRequests(): ApprovalRequest[] { return [...this.pending.values()]; }

	async connect(url: string): Promise<void> {
		const endpoint = new URL(url);
		if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
			|| endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
			throw new Error('PairBridge server URL must be an HTTP(S) origin, for example http://127.0.0.1:43123.');
		}
		if (this.socket?.connected && this.serverUrl === endpoint.origin) { return; }
		if (this.state.kind !== 'idle') { throw new Error('Leave or end the current session before changing the relay.'); }
		this.socket?.removeAllListeners();
		this.socket?.disconnect();
		this.serverUrl = endpoint.origin;
		const socket = io(endpoint.origin, { transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 5000, forceNew: true });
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
			this.setState({ kind: 'idle' });
			this.emit('state', this.state);
			this.emit('disconnected', reason);
		});
		await new Promise<void>((resolve, reject) => {
			const cleanup = () => { socket.off('connect', connected); socket.off('connect_error', failed); };
			const connected = () => { cleanup(); resolve(); };
			const failed = () => {
				cleanup(); socket.disconnect();
				reject(new Error('Cannot connect to the PairBridge relay. Start it with pnpm run server and check the server URL.'));
			};
			socket.once('connect', connected);
			socket.once('connect_error', failed);
			socket.connect();
		});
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
				if (!parsed.ok || parsed.value.requestId !== input.requestId) {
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

	async start(displayName: string): Promise<ServerMessage> {
		return this.request({ protocolVersion: 1, requestId: randomUUID(), type: 'session.create', payload: { displayName } });
	}
	async join(inviteCode: string, displayName: string): Promise<ServerMessage> {
		return this.request({ protocolVersion: 1, requestId: randomUUID(), type: 'session.joinRequest', payload: { inviteCode, displayName } });
	}
	async decide(joinRequestId: string, approve: boolean): Promise<ServerMessage> {
		if (this.state.kind !== 'host') { throw new Error('Only the session host can review join requests.'); }
		try {
			return await this.request({ protocolVersion: 1, requestId: randomUUID(), type: approve ? 'session.approve' : 'session.reject',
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
		return this.request({ protocolVersion: 1, requestId: randomUUID(), type: this.state.kind === 'host' ? 'session.end' : 'session.leave',
			payload: { sessionId: this.state.sessionId } });
	}

	dispose(): void {
		this.removeAllListeners();
		this.socket?.removeAllListeners();
		this.socket?.disconnect();
		this.socket = undefined;
		this.scopeEpoch += 1;
		this.currentState = { kind: 'idle' };
		this.pending.clear();
		this.files.clear();
	}

	private accept(message: ServerMessage, acknowledgement = false): void {
		const state = this.currentState;
		switch (message.type) {
			case 'session.created':
				if (!acknowledgement || state.kind !== 'idle') { return; }
				this.setState({ kind: 'host', sessionId: message.payload.sessionId, participantId: message.payload.participantId, inviteCode: message.payload.inviteCode }); break;
			case 'session.joinPending':
				if (!acknowledgement || state.kind !== 'idle') { return; }
				this.setState({ kind: 'pending', ...message.payload }); break;
			case 'session.joined':
				if (state.kind !== 'pending' || state.sessionId !== message.payload.sessionId) { return; }
				this.setState({ kind: 'member', ...message.payload }); break;
			case 'session.approvalRequested':
				if (state.kind === 'host' && state.sessionId === message.payload.sessionId) { this.pending.set(message.payload.joinRequestId, message.payload); }
				break;
			case 'session.approved':
			case 'session.requestRejected':
			case 'session.joinCancelled':
				this.pending.delete(message.payload.joinRequestId); break;
			case 'session.rejected':
				if (state.kind === 'pending' && state.joinRequestId === message.payload.joinRequestId) { this.setState({ kind: 'idle' }); }
				break;
			case 'session.ended':
				if (state.kind !== 'idle' && state.sessionId === message.payload.sessionId) { this.setState({ kind: 'idle' }); }
				break;
			case 'session.left':
			case 'session.revoked':
				if (state.kind !== 'idle' && state.sessionId === message.payload.sessionId
					&& (state.kind === 'pending' || state.participantId === message.payload.participantId)) { this.setState({ kind: 'idle' }); }
				break;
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
		if (state.kind === 'idle') { this.pending.clear(); this.files.clear(); }
	}
}
