import { randomBytes, randomUUID } from 'node:crypto';
import { parseClientMessage, PROTOCOL_VERSION, MAX_SHARED_FILES_PER_OWNER, sharedFileKey, type ErrorCode, type ServerMessage, type DocumentSnapshot } from '@pairbridge/protocol';

type Membership = { kind: 'host' | 'member'; sessionId: string }
	| { kind: 'pending'; sessionId: string; joinRequestId: string };
interface Peer {
	participantId: string;
	send: (message: ServerMessage) => void;
	membership?: Membership;
}
interface PendingJoin { connectionId: string; requestId: string }
interface SharedDocument { snapshot: DocumentSnapshot['payload']; subscribers: Set<string> }
interface Session {
	shares: Map<string, SharedDocument>;
	id: string;
	inviteCode: string;
	hostConnectionId: string;
	guestConnectionId?: string;
	pending: Map<string, PendingJoin>;
}

// One host + one approved participant per ephemeral prototype session.
// Connection IDs come only from the transport, never from message payloads.
export class SessionManager {
	private readonly peers = new Map<string, Peer>();
	private readonly sessions = new Map<string, Session>();
	private readonly invites = new Map<string, string>();

	connect(connectionId: string, send: Peer['send']): void {
		if (this.peers.has(connectionId)) {
			throw new Error('Connection already registered.');
		}
		this.peers.set(connectionId, { participantId: randomUUID(), send });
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
				if (peer.membership) {
					return this.error(requestId, 'ALREADY_IN_SESSION', 'Leave or end your current session first.');
				}
				if (this.sessions.size >= 100) {
					return this.error(requestId, 'SESSION_FULL', 'Relay session capacity reached.');
				}
				const id = randomUUID();
				const inviteCode = randomBytes(16).toString('hex');
				this.sessions.set(id, { id, inviteCode, hostConnectionId: connectionId, pending: new Map(), shares: new Map() });
				this.invites.set(inviteCode, id);
				peer.membership = { kind: 'host', sessionId: id };
				return reply('session.created', { sessionId: id, participantId: peer.participantId, hostId: peer.participantId, inviteCode });
			}
			case 'session.joinRequest': {
				if (peer.membership) {
					return this.error(requestId, 'ALREADY_IN_SESSION', 'Leave or end your current session first.');
				}
				const id = this.invites.get(message.payload.inviteCode);
				const session = id ? this.sessions.get(id) : undefined;
				if (!session) {
					return this.error(requestId, 'SESSION_NOT_FOUND', 'Invite is invalid or the session has ended.');
				}
				if (session.guestConnectionId || session.pending.size >= 16) {
					return this.error(requestId, 'SESSION_FULL', 'Session or pending request capacity reached.');
				}
				const joinRequestId = randomUUID();
				session.pending.set(joinRequestId, { connectionId, requestId });
				peer.membership = { kind: 'pending', sessionId: session.id, joinRequestId };
				this.peers.get(session.hostConnectionId)?.send(reply('session.approvalRequested', {
					sessionId: session.id, joinRequestId, displayName: message.payload.displayName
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
				this.clearPeerShares(access, guest, access.guestConnectionId!);
				guest.membership = undefined;
				access.guestConnectionId = undefined;
				const response = reply('session.revoked', { sessionId: access.id, participantId: guest.participantId });
				guest.send(response);
				return response;
			}
			default: {
				const access = this.authorize(peer, message.payload.sessionId, requestId);
				if ('type' in access) { return access; }
				const payload = message.payload;
				const key = sharedFileKey(payload);
				const owned = access.shares.get(key);
				if (message.type === 'file.share') {
					if (payload.ownerId !== peer.participantId) { return this.error(requestId, 'NOT_AUTHORIZED', 'Only the owner can share this file.'); }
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
				if (message.type === 'file.unshare') {
					if (message.payload.generation !== owned.snapshot.generation) { return this.error(requestId, 'REVISION_MISMATCH', 'File lifecycle has changed.'); }
					return this.removeShare(access, key, 'stopped', requestId)!;
				}
				if (message.type === 'document.snapshot') {
					if (message.payload.generation !== owned.snapshot.generation || message.payload.relativePath !== owned.snapshot.relativePath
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
					return reply('file.unsubscribed', { sessionId: access.id, ownerId: payload.ownerId, fileId: payload.fileId });
				}
				if (message.type === 'sync.ack') {
					if (message.payload.generation !== owned.snapshot.generation || message.payload.revision > owned.snapshot.revision) {
						return this.error(requestId, 'REVISION_MISMATCH', 'Unknown document revision.');
					}
					return reply('sync.ack', message.payload);
				}
				owned.subscribers.add(connectionId);
				return reply('document.snapshot', owned.snapshot);
			}
		}
	}

	disconnect(connectionId: string): void {
		const peer = this.peers.get(connectionId);
		const session = peer?.membership ? this.sessions.get(peer.membership.sessionId) : undefined;
		if (peer && session) {
			if (peer.membership?.kind === 'host') {
				this.endSession(session, randomUUID(), connectionId);
			} else {
				const cancelled = peer.membership?.kind === 'pending' ? peer.membership.joinRequestId : undefined;
				this.removeParticipant(connectionId, peer, session);
				this.peers.get(session.hostConnectionId)?.send(cancelled
					? { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type: 'session.joinCancelled', payload: { sessionId: session.id, joinRequestId: cancelled } }
					: { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(),
					type: 'session.left', payload: { sessionId: session.id, participantId: peer.participantId } });
			}
		}
		this.peers.delete(connectionId);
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
		this.sessions.delete(session.id);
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
		const message: Extract<ServerMessage, { type: 'file.unshared' }> = { protocolVersion: PROTOCOL_VERSION, requestId,
			type: 'file.unshared', payload: { sessionId: session.id, ownerId, fileId, generation, reason } };
		this.notifyMembers(session, message);
		return message;
	}

	private clearPeerShares(session: Session, peer: Peer, connectionId: string): void {
		for (const [key, share] of session.shares) {
			share.subscribers.delete(connectionId);
			if (share.snapshot.ownerId === peer.participantId) { this.removeShare(session, key, 'owner-left'); }
		}
	}

	private error(requestId: string, code: ErrorCode, message: string): ServerMessage {
		return { protocolVersion: PROTOCOL_VERSION, requestId, type: 'error', payload: { code, message } };
	}
}
