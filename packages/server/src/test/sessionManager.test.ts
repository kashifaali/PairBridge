import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MAX_SHARED_FILES_PER_OWNER, defaultSharingRules, serverMessageSchema, type ClientMessage, type ErrorCode, type ServerMessage } from '@pairbridge/protocol';
import { SessionManager } from '../sessionManager';

function fixture() {
	const manager = new SessionManager();
	const inbox = new Map<string, ServerMessage[]>();
	for (const connection of ['host', 'guest', 'other', 'outsider']) {
		inbox.set(connection, []);
		manager.connect(connection, message => { serverMessageSchema.parse(message); inbox.get(connection)!.push(message); });
	}
	const send = (connection: string, type: ClientMessage['type'], payload: object) => {
		const reply = manager.handle(connection, { protocolVersion: 2, requestId: randomUUID(), type, payload });
		serverMessageSchema.parse(reply);
		return reply;
	};
	const created = send('host', 'session.create', { displayName: 'Host' });
	assert.equal(created.type, 'session.created');
	if (created.type !== 'session.created') { throw new Error('Expected created session'); }
	const sessionId = created.payload.sessionId;
	send('host', 'scope.set', { sessionId, scopeId: 'test_scope', rules: defaultSharingRules });
	const join = (connection = 'guest') => {
		const pending = send(connection, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: connection });
		assert.equal(pending.type, 'session.joinPending');
		if (pending.type !== 'session.joinPending') { throw new Error('Expected pending request'); }
		return pending.payload.joinRequestId;
	};
	const approve = (joinRequestId: string) => {
  const reply = send('host', 'session.approve', { sessionId, joinRequestId });
  if (reply.type === 'session.approved') {
   const connection = [...inbox].find(([, messages]) => messages.some(message => message.type === 'session.joined' && message.payload.participantId === reply.payload.participantId))?.[0];
   if (connection) { send(connection, 'scope.set', { sessionId, scopeId: 'test_scope', rules: defaultSharingRules }); }
  }
  return reply;
 };
	return { manager, send, inbox, created, sessionId, join, approve };
}
function expectError(response: ServerMessage, code: ErrorCode): void {
	assert.equal(response.type, 'error');
	if (response.type === 'error') { assert.equal(response.payload.code, code); }
}

test('invite creates a pending request, only approval grants membership, and no file access is automatic', () => {
	const f = fixture();
	const request = f.join();
	const prompt = f.inbox.get('host')!.find(message => message.type === 'session.approvalRequested');
	assert.ok(prompt && prompt.payload.joinRequestId === request);
	const resource = { sessionId: f.sessionId, ownerId: f.created.payload.hostId, fileId: 'file_1' };
	for (const type of ['file.open', 'file.subscribe', 'file.unsubscribe', 'sync.resync'] as const) {
		expectError(f.send('guest', type, resource), 'APPROVAL_REQUIRED');
	}
	const approved = f.approve(request);
	assert.equal(approved.type, 'session.approved');
	const joined = f.inbox.get('guest')!.find(message => message.type === 'session.joined');
	assert.ok(joined && joined.payload.hostId === f.created.payload.hostId);
	assert.notEqual(joined.payload.participantId, joined.payload.hostId);
	expectError(f.send('guest', 'file.open', resource), 'FILE_NOT_SHARED');
	expectError(f.send('host', 'file.open', resource), 'FILE_NOT_SHARED');
});

test('rejection denies membership and a rejected connection can request again', () => {
	const f = fixture(); const request = f.join();
	assert.equal(f.send('host', 'session.reject', { sessionId: f.sessionId, joinRequestId: request }).type, 'session.requestRejected');
	assert.ok(f.inbox.get('guest')!.some(message => message.type === 'session.rejected'));
	expectError(f.send('guest', 'file.open', { sessionId: f.sessionId, ownerId: f.created.payload.hostId, fileId: 'file_1' }), 'NOT_AUTHORIZED');
	assert.notEqual(f.join(), request);
});

test('pending, approved and unrelated peers cannot approve, reject or end another host session', () => {
	const f = fixture(); const request = f.join();
	for (const type of ['session.approve', 'session.reject'] as const) {
		expectError(f.send('guest', type, { sessionId: f.sessionId, joinRequestId: request }), 'APPROVAL_REQUIRED');
		expectError(f.send('outsider', type, { sessionId: f.sessionId, joinRequestId: request }), 'NOT_AUTHORIZED');
	}
	f.approve(request);
	for (const type of ['session.approve', 'session.reject'] as const) {
		expectError(f.send('guest', type, { sessionId: f.sessionId, joinRequestId: request }), 'NOT_AUTHORIZED');
	}
	expectError(f.send('guest', 'session.end', { sessionId: f.sessionId }), 'NOT_AUTHORIZED');
	expectError(f.send('guest', 'session.revoke', { sessionId: f.sessionId, participantId: f.created.payload.hostId }), 'NOT_AUTHORIZED');
});

test('invalid invites/sessions and role or participant spoofing fail', () => {
	const f = fixture();
	expectError(f.send('guest', 'session.joinRequest', { inviteCode: 'wrong_invite', displayName: 'Guest' }), 'SESSION_NOT_FOUND');
	expectError(f.send('guest', 'file.open', { sessionId: 'not_a_session', ownerId: 'owner_1', fileId: 'file_1' }), 'SESSION_NOT_FOUND');
	expectError(f.send('guest', 'session.approve', { sessionId: f.sessionId, joinRequestId: 'join_1', role: 'host' }), 'INVALID_MESSAGE');
	expectError(f.send('guest', 'session.create', { displayName: 'Guest', participantId: f.created.payload.hostId }), 'INVALID_MESSAGE');
	expectError(f.manager.handle('not_registered', { protocolVersion: 2, requestId: 'r', type: 'session.create', payload: { displayName: 'x' } }), 'NOT_AUTHORIZED');
	const own = f.send('outsider', 'session.create', { displayName: 'Other host' }); assert.equal(own.type, 'session.created');
	expectError(f.send('outsider', 'session.end', { sessionId: f.sessionId }), 'NOT_AUTHORIZED');
});

test('a connection cannot create duplicate sessions or bypass one-approved-guest capacity', () => {
	const f = fixture();
	expectError(f.send('host', 'session.create', { displayName: 'Host' }), 'ALREADY_IN_SESSION');
	const one = f.join(); const two = f.join('other'); f.approve(one);
	expectError(f.approve(two), 'SESSION_FULL');
	expectError(f.send('outsider', 'session.joinRequest', { inviteCode: f.created.payload.inviteCode, displayName: 'Outsider' }), 'SESSION_FULL');
	expectError(f.approve(one), 'REQUEST_NOT_FOUND');
});

test('leave cancels pending approval and removes approved membership; host membership remains', () => {
	const f = fixture(); const first = f.join();
	assert.equal(f.send('guest', 'session.leave', { sessionId: f.sessionId }).type, 'session.left');
	assert.ok(f.inbox.get('host')!.some(message => message.type === 'session.joinCancelled' && message.payload.joinRequestId === first));
	expectError(f.approve(first), 'REQUEST_NOT_FOUND');
	const second = f.join(); f.approve(second);
	f.send('guest', 'session.leave', { sessionId: f.sessionId });
	expectError(f.send('guest', 'file.open', { sessionId: f.sessionId, ownerId: f.created.payload.hostId, fileId: 'f' }), 'NOT_AUTHORIZED');
	assert.equal(f.send('host', 'session.end', { sessionId: f.sessionId }).type, 'session.ended');
});

test('host end clears pending/approved members and invalidates its old invite', () => {
	const f = fixture(); const request = f.join(); f.join('other'); f.approve(request);
	f.send('host', 'session.end', { sessionId: f.sessionId });
	for (const connection of ['guest', 'other']) {
		assert.ok(f.inbox.get(connection)!.some(message => message.type === 'session.ended'));
		assert.equal(f.send(connection, 'session.create', { displayName: connection }).type, 'session.created');
	}
	expectError(f.send('outsider', 'session.joinRequest', { inviteCode: f.created.payload.inviteCode, displayName: 'Outsider' }), 'SESSION_NOT_FOUND');
});

test('disconnect removes pending requests, frees guest slots and ends sessions when the host disconnects', () => {
	const f = fixture(); const abandoned = f.join(); f.manager.disconnect('guest');
	expectError(f.approve(abandoned), 'REQUEST_NOT_FOUND');
	f.manager.connect('guest', message => f.inbox.get('guest')!.push(message));
	f.approve(f.join()); f.manager.disconnect('guest');
	f.approve(f.join('other'));
	f.manager.disconnect('host');
	assert.ok(f.inbox.get('other')!.some(message => message.type === 'session.ended'));
	expectError(f.send('outsider', 'session.joinRequest', { inviteCode: f.created.payload.inviteCode, displayName: 'Outsider' }), 'SESSION_NOT_FOUND');
});

test('revocation stops future reads without granting host rights to the participant', () => {
	const f = fixture(); const approved = f.approve(f.join());
	if (approved.type !== 'session.approved') { throw new Error('Expected approval'); }
	assert.equal(f.send('host', 'session.revoke', { sessionId: f.sessionId, participantId: approved.payload.participantId }).type, 'session.revoked');
	expectError(f.send('guest', 'file.subscribe', { sessionId: f.sessionId, ownerId: f.created.payload.hostId, fileId: 'f' }), 'NOT_AUTHORIZED');
	assert.ok(f.inbox.get('guest')!.some(message => message.type === 'session.revoked'));
});

test('snapshots cannot spoof another owner even after membership approval', () => {
	const f = fixture(); f.approve(f.join());
	expectError(f.send('guest', 'document.snapshot', { sessionId: f.sessionId, ownerId: f.created.payload.hostId, fileId: 'f', scopeId: 'test_scope', generation: 'g', revision: 1,
		relativePath: 'demo.ts', languageId: 'typescript', content: 'secret' }), 'NOT_AUTHORIZED');
});

function snapshotFor(sessionId: string, ownerId: string, content = 'unsaved text') {
	return { sessionId, ownerId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), revision: 1, relativePath: 'demo.ts', languageId: 'typescript', content };
}

test('either participant explicitly shares one file; availability never contains source bytes', () => {
	const f = fixture(); const approved = f.approve(f.join());
	if (approved.type !== 'session.approved') { throw new Error('Expected approval'); }
	for (const [owner, viewer, ownerId] of [['host', 'guest', f.created.payload.hostId], ['guest', 'host', approved.payload.participantId]]) {
		const snapshot = snapshotFor(f.sessionId, ownerId);
		const available = f.send(owner, 'file.share', snapshot);
		assert.equal(available.type, 'file.available'); assert.ok(!('content' in available.payload));
		assert.ok(f.inbox.get(viewer)!.some(message => message.type === 'file.available' && message.payload.ownerId === ownerId));
		assert.equal(f.inbox.get(viewer)!.filter(message => message.type === 'document.snapshot').length, 0);
		const opened = f.send(viewer, 'file.open', snapshotResource(snapshot));
		assert.equal(opened.type, 'document.snapshot'); if (opened.type === 'document.snapshot') { assert.equal(opened.payload.content, 'unsaved text'); }
	}
});
function snapshotResource(snapshot: { sessionId: string; ownerId: string; fileId: string }) { return { sessionId: snapshot.sessionId, ownerId: snapshot.ownerId, fileId: snapshot.fileId }; }

test('live subscriptions reject stale revisions/generations and reopening returns the latest snapshot', () => {
	const f = fixture(); f.approve(f.join()); const snapshot = snapshotFor(f.sessionId, f.created.payload.hostId);
	f.send('host', 'file.share', snapshot);
	f.send('host', 'document.snapshot', { ...snapshot, revision: 2, content: 'before open' });
	assert.equal(f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length, 0);
	f.send('guest', 'file.open', snapshotResource(snapshot));
	f.send('host', 'document.snapshot', { ...snapshot, revision: 4, content: 'latest' });
	f.send('host', 'document.snapshot', { ...snapshot, revision: 3, content: 'old' });
	f.send('host', 'document.snapshot', { ...snapshot, revision: 4, content: 'duplicate old' });
	assert.equal(f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length, 1);
	expectError(f.send('host', 'document.snapshot', { ...snapshot, generation: 'wrong', revision: 5 }), 'REVISION_MISMATCH');
	f.send('guest', 'file.unsubscribe', snapshotResource(snapshot));
	f.send('host', 'document.snapshot', { ...snapshot, revision: 5, content: 'while closed' });
	assert.equal(f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length, 1);
	const reopened = f.send('guest', 'file.open', snapshotResource(snapshot));
	assert.equal(reopened.type, 'document.snapshot'); if (reopened.type === 'document.snapshot') { assert.equal(reopened.payload.content, 'while closed'); assert.equal(reopened.payload.revision, 5); }
});

test('pending/unrelated viewers and forged owners cannot share, read or alter content', () => {
	const f = fixture(); const snapshot = snapshotFor(f.sessionId, f.created.payload.hostId);
	f.send('host', 'file.share', snapshot); const request = f.join();
	assert.ok(!f.inbox.get('guest')!.some(message => message.type === 'file.available' || message.type === 'document.snapshot'));
	expectError(f.send('guest', 'file.share', snapshot), 'APPROVAL_REQUIRED');
	expectError(f.send('guest', 'file.open', snapshotResource(snapshot)), 'APPROVAL_REQUIRED');
	expectError(f.send('outsider', 'file.open', snapshotResource(snapshot)), 'NOT_AUTHORIZED');
	for (const relativePath of ['../outside.ts', '/outside/absolute.ts', 'C:/outside.ts']) {
		expectError(f.send('guest', 'file.open', { ...snapshotResource(snapshot), relativePath }), 'INVALID_MESSAGE');
	}
	f.approve(request);
	assert.ok(f.inbox.get('guest')!.some(message => message.type === 'file.available'));
	expectError(f.send('guest', 'file.share', snapshot), 'NOT_AUTHORIZED');
	expectError(f.send('guest', 'file.unshare', { ...snapshotResource(snapshot), generation: snapshot.generation }), 'NOT_AUTHORIZED');
	expectError(f.send('guest', 'document.snapshot', { ...snapshot, revision: 2 }), 'NOT_AUTHORIZED');
	expectError(f.send('guest', 'file.open', { ...snapshotResource(snapshot), fileId: 'not_selected' }), 'FILE_NOT_SHARED');
});

test('adding a file preserves existing shares; stopping one invalidates only its identity', () => {
	const f = fixture(); f.approve(f.join()); const snapshot = snapshotFor(f.sessionId, f.created.payload.hostId);
	f.send('host', 'file.share', snapshot); f.send('guest', 'file.open', snapshotResource(snapshot));
	const replacement = snapshotFor(f.sessionId, f.created.payload.hostId, 'different file');
	f.send('host', 'file.share', replacement);
	assert.ok(!f.inbox.get('guest')!.some(message => message.type === 'file.unshared' && message.payload.fileId === snapshot.fileId));
	assert.equal(f.send('guest', 'file.open', snapshotResource(snapshot)).type, 'document.snapshot');
	f.send('host', 'file.unshare', { ...snapshotResource(snapshot), generation: snapshot.generation });
	expectError(f.send('host', 'document.snapshot', { ...snapshot, revision: 9 }), 'FILE_NOT_SHARED');
	expectError(f.send('guest', 'file.open', snapshotResource(snapshot)), 'FILE_NOT_SHARED');
	f.send('host', 'file.unshare', { ...snapshotResource(replacement), generation: replacement.generation });
	expectError(f.send('guest', 'file.open', snapshotResource(replacement)), 'FILE_NOT_SHARED');
});

test('both owners can share three files with colliding file IDs and independent subscriptions', () => {
	const f = fixture(); const approved = f.approve(f.join()); if (approved.type !== 'session.approved') { throw new Error('Missing approval'); }
	for (const [owner, viewer, ownerId] of [['host', 'guest', f.created.payload.hostId], ['guest', 'host', approved.payload.participantId]]) {
		const files = Array.from({ length: 3 }, (_, i) => ({ ...snapshotFor(f.sessionId, ownerId, `${owner} file ${i}`), fileId: `file_${i}`, relativePath: `file-${i}.ts` }));
		for (const file of files) { assert.equal(f.send(owner, 'file.share', file).type, 'file.available'); }
		for (const file of files) {
			const response = f.send(viewer, 'file.open', snapshotResource(file));
			assert.equal(response.type, 'document.snapshot'); if (response.type === 'document.snapshot') { assert.equal(response.payload.content, file.content); }
		}
		f.send(owner, 'document.snapshot', { ...files[2], revision: 2, content: 'third changed' });
		const update = f.inbox.get(viewer)!.filter(message => message.type === 'document.snapshot').at(-1);
		assert.ok(update?.type === 'document.snapshot' && update.payload.fileId === 'file_2' && update.payload.ownerId === ownerId);
		f.send(owner, 'file.unshare', { ...snapshotResource(files[1]), generation: files[1].generation });
		expectError(f.send(viewer, 'file.open', snapshotResource(files[1])), 'FILE_NOT_SHARED');
		assert.equal(f.send(viewer, 'file.open', snapshotResource(files[0])).type, 'document.snapshot');
		assert.equal(f.send(viewer, 'file.open', snapshotResource(files[2])).type, 'document.snapshot');
	}
});

test('file capacity is per owner and stopping a file releases its slot without replacing another', () => {
	const f = fixture(); const approved = f.approve(f.join()); if (approved.type !== 'session.approved') { throw new Error('Missing approval'); }
	const files = Array.from({ length: MAX_SHARED_FILES_PER_OWNER }, () => snapshotFor(f.sessionId, f.created.payload.hostId));
	for (const file of files) { assert.equal(f.send('host', 'file.share', file).type, 'file.available'); }
	const extra = snapshotFor(f.sessionId, f.created.payload.hostId);
	expectError(f.send('host', 'file.share', extra), 'SESSION_FULL');
	assert.equal(f.send('guest', 'file.share', snapshotFor(f.sessionId, approved.payload.participantId)).type, 'file.available');
	f.send('host', 'file.unshare', { ...snapshotResource(files[0]), generation: files[0].generation });
	assert.equal(f.send('host', 'file.share', extra).type, 'file.available');
	assert.equal(f.send('guest', 'file.open', snapshotResource(files[1])).type, 'document.snapshot');
});

for (const exit of ['leave', 'revoke', 'disconnect'] as const) {
	test(`${exit} removes all departed owner files and subscriptions while retaining host files`, () => {
		const f = fixture(); const approved = f.approve(f.join()); if (approved.type !== 'session.approved') { throw new Error('Missing approval'); }
		const hostFiles = Array.from({ length: 3 }, () => snapshotFor(f.sessionId, f.created.payload.hostId));
		const guestFiles = Array.from({ length: 3 }, () => snapshotFor(f.sessionId, approved.payload.participantId));
		for (const file of hostFiles) { f.send('host', 'file.share', file); f.send('guest', 'file.open', snapshotResource(file)); }
		for (const file of guestFiles) { f.send('guest', 'file.share', file); f.send('host', 'file.open', snapshotResource(file)); }
		if (exit === 'disconnect') { f.manager.disconnect('guest'); }
		else if (exit === 'leave') { f.send('guest', 'session.leave', { sessionId: f.sessionId }); }
		else { f.send('host', 'session.revoke', { sessionId: f.sessionId, participantId: approved.payload.participantId }); }
		for (const file of guestFiles) { expectError(f.send('host', 'file.open', snapshotResource(file)), 'FILE_NOT_SHARED'); }
		f.approve(f.join('other'));
		const offers = f.inbox.get('other')!.filter(message => message.type === 'file.available');
		assert.equal(offers.length, 3); assert.ok(offers.every(message => message.type === 'file.available' && message.payload.ownerId === f.created.payload.hostId));
		const before = f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length;
		for (const file of hostFiles) { assert.equal(f.send('host', 'document.snapshot', { ...file, revision: 2 }).type, 'sync.ack'); }
		assert.equal(f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length, before);
	});
}

test('leave/revoke clears owned content and subscriptions; a new applicant receives no departed owner file', () => {
	const f = fixture(); const approved = f.approve(f.join()); if (approved.type !== 'session.approved') { throw new Error('Missing approval'); }
	const hostFile = snapshotFor(f.sessionId, f.created.payload.hostId);
	const guestFile = snapshotFor(f.sessionId, approved.payload.participantId);
	f.send('host', 'file.share', hostFile); f.send('guest', 'file.share', guestFile);
	f.send('guest', 'file.open', snapshotResource(hostFile)); f.send('host', 'file.open', snapshotResource(guestFile));
	f.send('host', 'session.revoke', { sessionId: f.sessionId, participantId: approved.payload.participantId });
	assert.ok(f.inbox.get('host')!.some(message => message.type === 'file.unshared' && message.payload.ownerId === guestFile.ownerId));
	const previous = f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length;
	f.send('host', 'document.snapshot', { ...hostFile, revision: 2 });
	assert.equal(f.inbox.get('guest')!.filter(message => message.type === 'document.snapshot').length, previous);
	expectError(f.send('host', 'file.open', snapshotResource(guestFile)), 'FILE_NOT_SHARED');
	f.approve(f.join('other'));
	assert.ok(!f.inbox.get('other')!.some(message => message.type === 'file.available' && message.payload.ownerId === guestFile.ownerId));
});

test('Ask PairBridge requires the exact approved viewer and cancels pending routes when the owner revokes', async () => {
 const f = fixture();
 const ownerId = f.created.payload.hostId;
 const scopeId = 'assistant_scope';
 const scope = { sessionId: f.sessionId, scopeId, ownerId };
 assert.equal(f.send('host', 'scope.set', { sessionId: f.sessionId, scopeId, rules: defaultSharingRules, browse: true }).type, 'scope.ready');
 const list = (viewer: string, assistant = true) => f.manager.request(viewer, { protocolVersion: 2, requestId: randomUUID(), type: 'tree.list',
  payload: { ...scope, directoryId: 'root', cursor: 0, ...(assistant ? { purpose: 'assistant' } : {}) } });
 const joinId = f.join();
 expectError(await list('guest'), 'APPROVAL_REQUIRED');
 expectError(await list('outsider'), 'NOT_AUTHORIZED');
 const approved = f.approve(joinId);
 assert.equal(approved.type, 'session.approved');
 if (approved.type !== 'session.approved') { throw new Error('Guest not approved'); }
 const consent = { ...scope, viewerId: approved.payload.participantId, grantId: 'grant_one' };
 expectError(await list('guest'), 'NOT_AUTHORIZED');
 expectError(f.send('host', 'assistant.grant', { ...consent, viewerId: 'wrong_teammate' }), 'NOT_AUTHORIZED');
 expectError(f.send('guest', 'assistant.grant', consent), 'SCOPE_CHANGED');
 assert.equal(f.send('host', 'assistant.grant', consent).type, 'assistant.grantChanged');

 const human = list('guest', false);
 const humanRequest = f.inbox.get('host')!.at(-1);
 assert.ok(humanRequest?.type === 'source.request');
 assert.equal(humanRequest.payload.grantId, undefined);
 const complete = (requestId: string) => f.manager.request('host', { protocolVersion: 2, requestId, type: 'source.result',
  payload: { sessionId: f.sessionId, scopeId, result: { kind: 'tree', page: { ...scope, directoryId: 'root', cursor: 0, entries: [] } } } });
 assert.equal((await complete(humanRequest.requestId)).type, 'source.accepted');
 assert.equal((await human).type, 'tree.entries');

 const pending = list('guest');
 const agentRequest = f.inbox.get('host')!.at(-1);
 assert.ok(agentRequest?.type === 'source.request');
 assert.equal(agentRequest.payload.grantId, 'grant_one');
 const revoked = f.send('host', 'assistant.grant', { ...scope, viewerId: null, grantId: null });
 assert.equal(revoked.type, 'assistant.grantChanged');
 expectError(await pending, 'SCOPE_CHANGED');
 expectError(await complete(agentRequest.requestId), 'REQUEST_NOT_FOUND');
 expectError(await list('guest'), 'NOT_AUTHORIZED');

 assert.equal(f.send('host', 'assistant.grant', consent).type, 'assistant.grantChanged');
 assert.equal(f.send('guest', 'session.leave', { sessionId: f.sessionId }).type, 'session.left');
 assert.equal(f.approve(f.join('other')).type, 'session.approved');
 expectError(await list('other'), 'NOT_AUTHORIZED');
});

test('six-digit invitations expire, can only admit one participant, and never grant a legacy join', () => {
 let now = 10000;
 const manager = new SessionManager(() => now);
 const inbox = new Map<string, ServerMessage[]>();
 for (const peer of ['host','guest','other','returning','legacy']) {
  const messages: ServerMessage[] = [];
  inbox.set(peer, messages);
  manager.connect(peer, message => messages.push(serverMessageSchema.parse(message)));
 }
 const send = (peer: string, type: ClientMessage['type'], payload: object) =>
  serverMessageSchema.parse(manager.handle(peer, { protocolVersion: 2, requestId: randomUUID(), type, payload }));
 const created = send('host', 'session.create', { displayName: 'Host', quickJoin: true });
 assert.ok(created.type === 'session.created');
 assert.match(created.payload.inviteCode,/^\d{6}$/);
 const { sessionId, inviteCode } = created.payload;
 const join = (peer: string, code: string) => send(peer,'session.join',{ displayName: peer, inviteCode: code });
 expectError(send('guest','session.joinRequest',{ displayName: 'Old client', inviteCode }), 'SESSION_NOT_FOUND');
 now += 10 * 60 * 1000;
 expectError(join('guest',inviteCode),'SESSION_NOT_FOUND');
 const refreshed = send('host','session.refreshInvite',{ sessionId });
 assert.ok(refreshed.type === 'session.inviteUpdated');
 assert.notEqual(refreshed.payload.inviteCode,inviteCode);
 expectError(join('other',inviteCode),'SESSION_NOT_FOUND');
 const admitted = join('guest',refreshed.payload.inviteCode);
 assert.ok(admitted.type === 'session.admitted');
 assert.equal(admitted.payload.peerName,'Host');
 assert.deepEqual(inbox.get('host')?.map(event => event.type), ['session.peerJoined']);
 expectError(join('other',refreshed.payload.inviteCode),'SESSION_NOT_FOUND');
 manager.disconnect('guest');
 const resumed = join('returning',admitted.payload.resumeCode);
 assert.ok(resumed.type === 'session.admitted');
 assert.equal(resumed.payload.sessionId,sessionId);
 assert.notEqual(resumed.payload.resumeCode,admitted.payload.resumeCode);
 expectError(join('other',admitted.payload.resumeCode),'SESSION_NOT_FOUND');
 assert.equal(send('returning','session.leave',{ sessionId }).type,'session.left');
 expectError(join('other',resumed.payload.resumeCode),'SESSION_NOT_FOUND');

 const legacy = send('legacy','session.create',{ displayName: 'Legacy host' });
 assert.ok(legacy.type === 'session.created');
 expectError(join('other',legacy.payload.inviteCode),'SESSION_NOT_FOUND');
 assert.equal(send('returning','session.joinRequest',{ displayName: 'Legacy guest', inviteCode: legacy.payload.inviteCode }).type,'session.joinPending');
});
