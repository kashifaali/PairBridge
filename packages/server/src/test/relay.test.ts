import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { serverMessageSchema, type ClientMessage, type ServerMessage } from '@pairbridge/protocol';
import { createRelayServer } from '../relay';

async function connect(url: string): Promise<Socket> {
	const socket = io(url, { transports: ['websocket'], autoConnect: false, reconnection: false, forceNew: true, timeout: 2000 });
	await new Promise<void>((resolve, reject) => {
		socket.once('connect', resolve);
		socket.once('connect_error', reject);
		socket.connect();
	});
	return socket;
}
async function send(socket: Socket, type: ClientMessage['type'], payload: object): Promise<ServerMessage> {
	const response: unknown = await socket.timeout(3000).emitWithAck('pairbridge:request', { protocolVersion: 2, requestId: randomUUID(), type, payload });
	return serverMessageSchema.parse(response);
}
function next(socket: Socket, type: ServerMessage['type']): Promise<ServerMessage> {
	return new Promise((resolve, reject) => {
		const receive = (input: unknown) => {
			const message = serverMessageSchema.parse(input);
			if (message.type === type) { clearTimeout(timeout); socket.off('pairbridge:message', receive); resolve(message); }
		};
		const timeout = setTimeout(() => { socket.off('pairbridge:message', receive); reject(new Error(`Missing ${type}`)); }, 3000);
		socket.on('pairbridge:message', receive);
	});
}

test('real relay requires host approval, derives identity from sockets, and grants no automatic file scope', { timeout: 10000 }, async t => {
	const relay = createRelayServer(); const url = await relay.listen(0);
	const sockets: Socket[] = [];
	t.after(async () => { for (const socket of sockets) { socket.disconnect(); } await relay.close(); });
	const host = await connect(url); sockets.push(host);
	const guest = await connect(url); sockets.push(guest);
	const outsider = await connect(url); sockets.push(outsider);
	const created = await send(host, 'session.create', { displayName: 'Host' });
	assert.equal(created.type, 'session.created'); if (created.type !== 'session.created') { return; }
	const approvalPrompt = next(host, 'session.approvalRequested');
	const pending = await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' });
	assert.equal(pending.type, 'session.joinPending'); if (pending.type !== 'session.joinPending') { return; }
	await approvalPrompt;
	const resource = { sessionId: created.payload.sessionId, ownerId: created.payload.hostId, fileId: 'file_1' };
	assert.deepEqual((await send(guest, 'file.open', resource)).payload, { code: 'APPROVAL_REQUIRED', message: 'Host approval is required.' });
	const forged = await send(outsider, 'session.approve', pending.payload);
	assert.equal(forged.type, 'error'); if (forged.type === 'error') { assert.equal(forged.payload.code, 'NOT_AUTHORIZED'); }
	const forgedRole = await send(guest, 'session.approve', { ...pending.payload, role: 'host' });
	assert.equal(forgedRole.type, 'error'); if (forgedRole.type === 'error') { assert.equal(forgedRole.payload.code, 'INVALID_MESSAGE'); }
	const joined = next(guest, 'session.joined');
	const approved = await send(host, 'session.approve', pending.payload); assert.equal(approved.type, 'session.approved');
	const membership = await joined; assert.equal(membership.type, 'session.joined');
	if (membership.type === 'session.joined') { assert.notEqual(membership.payload.participantId, membership.payload.hostId); }
	const read = await send(guest, 'file.open', resource);
	assert.equal(read.type, 'error'); if (read.type === 'error') { assert.equal(read.payload.code, 'FILE_NOT_SHARED'); }
	const forbiddenEnd = await send(guest, 'session.end', { sessionId: created.payload.sessionId });
	assert.equal(forbiddenEnd.type, 'error'); if (forbiddenEnd.type === 'error') { assert.equal(forbiddenEnd.payload.code, 'NOT_AUTHORIZED'); }
});

test('real relay rejection and pending cancellation deny membership and notify the host', { timeout: 10000 }, async t => {
	const relay = createRelayServer(); const url = await relay.listen(0);
	const host = await connect(url); const guest = await connect(url);
	t.after(async () => { host.disconnect(); guest.disconnect(); await relay.close(); });
	const created = await send(host, 'session.create', { displayName: 'Host' });
	assert.equal(created.type, 'session.created'); if (created.type !== 'session.created') { return; }
	const pending = await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' });
	assert.equal(pending.type, 'session.joinPending'); if (pending.type !== 'session.joinPending') { return; }
	const cancelled = next(host, 'session.joinCancelled');
	await send(guest, 'session.leave', { sessionId: created.payload.sessionId });
	assert.equal((await cancelled).type, 'session.joinCancelled');
	const again = await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' });
	assert.equal(again.type, 'session.joinPending'); if (again.type !== 'session.joinPending') { return; }
	const rejected = next(guest, 'session.rejected');
	assert.equal((await send(host, 'session.reject', again.payload)).type, 'session.requestRejected');
	await rejected;
	const denied = await send(guest, 'file.subscribe', { sessionId: created.payload.sessionId, ownerId: created.payload.hostId, fileId: 'f' });
	assert.equal(denied.type, 'error'); if (denied.type === 'error') { assert.equal(denied.payload.code, 'NOT_AUTHORIZED'); }
});

test('host disconnect ends the live session and invalidates the old invite', { timeout: 10000 }, async t => {
	const relay = createRelayServer(); const url = await relay.listen(0);
	const host = await connect(url); const guest = await connect(url);
	t.after(async () => { host.disconnect(); guest.disconnect(); await relay.close(); });
	const created = await send(host, 'session.create', { displayName: 'Host' });
	assert.equal(created.type, 'session.created'); if (created.type !== 'session.created') { return; }
	await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' });
	const ended = next(guest, 'session.ended'); host.disconnect(); await ended;
	const result = await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' });
	assert.equal(result.type, 'error'); if (result.type === 'error') { assert.equal(result.payload.code, 'SESSION_NOT_FOUND'); }
});

for (const failure of ['request flood', 'oversized transport frame'] as const) {
	test(`real relay disconnects a ${failure} and clears its session`, { timeout: 10000 }, async t => {
		const relay = createRelayServer(); const url = await relay.listen(0);
		const host = await connect(url); const guest = await connect(url);
		t.after(async () => { host.disconnect(); guest.disconnect(); await relay.close(); });
		const created = await send(host, 'session.create', { displayName: 'Synthetic host' });
		if (created.type !== 'session.created') { throw new Error('Session missing'); }
		await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Synthetic guest' });
		if (failure === 'request flood') {
			// Creation used one request; the next 49 remain within the five-second budget.
			for (let i = 0; i < 49; i++) { await send(host, 'file.open', { sessionId: 'unknown', ownerId: 'unknown', fileId: 'unknown' }); }
		}
		const ended = next(guest, 'session.ended');
		const lost = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('Relay did not enforce its transport limit')), 3000);
			host.once('disconnect', () => { clearTimeout(timer); resolve(); });
		});
		host.emit('pairbridge:request', failure === 'request flood'
			? { protocolVersion: 2, requestId: randomUUID(), type: 'session.create', payload: { displayName: 'Over budget' } }
			: { oversized: 'x'.repeat(2 * 1024 * 1024 + 1) }, () => {});
		await Promise.all([lost, ended]);
		const rejected = await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Retry' });
		assert.equal(rejected.type, 'error');
		if (rejected.type === 'error') { assert.equal(rejected.payload.code, 'SESSION_NOT_FOUND'); }
	});
}

test('relay rejects browser-origin handshakes for this native-only MVP', { timeout: 10000 }, async t => {
 const relay = createRelayServer(); const url = await relay.listen(0);
 const socket = io(url, { transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 2000, extraHeaders: { Origin: 'https://untrusted.example' } });
 t.after(async () => { socket.disconnect(); await relay.close(); });
 await new Promise<void>((resolve, reject) => {
  socket.once('connect', () => reject(new Error('Browser origin was accepted')));
  socket.once('connect_error', () => resolve()); socket.connect();
 });
 assert.equal(socket.connected, false);
});

test('requests without acknowledgement cannot bypass the transport rate limit', { timeout: 10000 }, async t => {
 const relay = createRelayServer(); const url = await relay.listen(0); const socket = await connect(url);
 t.after(async () => { socket.disconnect(); await relay.close(); });
 const lost = new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Unacknowledged flood was not limited')), 3000);
  socket.once('disconnect', () => { clearTimeout(timer); resolve(); });
 });
 for (let i = 0; i < 51; i++) { socket.emit('pairbridge:request', { invalid: true }); }
 await lost;
});

test('failed-join address throttle survives reconnecting to the real relay', { timeout: 10000 }, async t => {
 const relay = createRelayServer(); const url = await relay.listen(0); const host = await connect(url); let probe = await connect(url);
 t.after(async () => { host.disconnect(); probe.disconnect(); await relay.close(); });
 const created = await send(host, 'session.create', { displayName: 'Host' }); if (created.type !== 'session.created') { throw new Error('Host missing'); }
 for (let i = 0; i < 5; i++) { assert.equal((await send(probe, 'session.joinRequest', { inviteCode: 'wrong_invite', displayName: 'Probe' })).type, 'error'); }
 probe.disconnect(); probe = await connect(url);
 const rejected = await send(probe, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Probe' });
 assert.ok(rejected.type === 'error' && rejected.payload.code === 'RATE_LIMITED');
});
