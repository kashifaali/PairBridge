import * as assert from 'node:assert/strict';
import { createRelayServer } from '@pairbridge/server';
import { SessionClient, SessionRequestError, RelayUnavailableError } from '../sessionClient';
import type { ServerMessage } from '@pairbridge/protocol';

function nextMessage(client: SessionClient, type: ServerMessage['type']): Promise<ServerMessage> {
	return new Promise((resolve, reject) => {
		const listener = (message: ServerMessage) => {
			if (message.type === type) { clearTimeout(timeout); client.off('message', listener); resolve(message); }
		};
		const timeout = setTimeout(() => { client.off('message', listener); reject(new Error(`Missing ${type}`)); }, 5000);
		client.on('message', listener);
	});
}

function stateKind(client: SessionClient): string { return client.state.kind; }
function hostInvite(client: SessionClient): string {
	const state = client.state;
	if (state.kind !== 'host') { throw new Error('Host missing'); }
	return state.inviteCode;
}

suite('PB-03 extension session client', function () {
	this.timeout(15000);
	let relay: ReturnType<typeof createRelayServer>;
	let host: SessionClient;
	let guest: SessionClient;
	setup(async () => {
		relay = createRelayServer(); const url = await relay.listen(0);
		host = new SessionClient(); guest = new SessionClient();
		await host.connect(url); await guest.connect(url);
	});
	teardown(async () => { host.dispose(); guest.dispose(); await relay.close(); });

 test('unreachable relay is a startup error; retry can create a session normally',async()=>{
  const missing=createRelayServer();const url=await missing.listen(0);await missing.close();
  const client=new SessionClient();let disconnected=false;client.on('disconnected',()=>{disconnected=true;});
  try {
   await assert.rejects(client.connect(url),error=>error instanceof RelayUnavailableError && error.code==='RELAY_UNAVAILABLE');
   assert.deepEqual(client.state,{kind:'idle'});assert.equal(client.canReconnect,false);assert.equal(disconnected,false);
   await client.connect(host.endpoint!);await client.start('Retry');assert.equal(client.state.kind,'host');await client.leave();
  } finally {client.dispose();}
 });

	test('start → pending → approve → member → leave retains the host role', async () => {
		await host.start('Host'); assert.equal(stateKind(host), 'host');
		const invite = hostInvite(host);
		const prompt = nextMessage(host, 'session.approvalRequested');
		await guest.join(invite, 'Guest'); await prompt;
		assert.equal(stateKind(guest), 'pending'); assert.equal(host.pendingRequests.length, 1);
		const joined = nextMessage(guest, 'session.joined');
		await host.decide(host.pendingRequests[0].joinRequestId, true); await joined;
		assert.equal(stateKind(guest), 'member'); assert.equal(stateKind(host), 'host'); assert.equal(host.pendingRequests.length, 0);
		await guest.leave(); assert.equal(stateKind(guest), 'idle'); assert.equal(stateKind(host), 'host');
		await host.leave(); assert.equal(stateKind(host), 'idle');
	});

	test('reject and cancel clear pending UI state; invalid invite keeps the client idle', async () => {
		await host.start('Host');
		await assert.rejects(guest.join('invalid_invite', 'Guest'), error => error instanceof SessionRequestError && error.code === 'SESSION_NOT_FOUND');
		assert.equal(stateKind(guest), 'idle');
		let prompt = nextMessage(host, 'session.approvalRequested'); await guest.join(hostInvite(host), 'Guest'); await prompt;
		const rejected = nextMessage(guest, 'session.rejected'); await host.decide(host.pendingRequests[0].joinRequestId, false); await rejected;
		assert.equal(stateKind(guest), 'idle'); assert.equal(host.pendingRequests.length, 0);
		prompt = nextMessage(host, 'session.approvalRequested'); await guest.join(hostInvite(host), 'Guest'); await prompt;
		const cancelled = nextMessage(host, 'session.joinCancelled'); await guest.leave(); await cancelled;
		assert.equal(host.pendingRequests.length, 0); assert.equal(stateKind(guest), 'idle');
	});

	test('ending while pending clears both states and disconnect never restores membership', async () => {
		await host.start('Host');
		const invite = hostInvite(host);
		const prompt = nextMessage(host, 'session.approvalRequested'); await guest.join(invite, 'Guest'); await prompt;
		const ended = nextMessage(guest, 'session.ended'); await host.leave(); await ended;
		assert.equal(stateKind(host), 'idle'); assert.equal(stateKind(guest), 'idle');
		await assert.rejects(guest.join(invite, 'Guest'), error => error instanceof SessionRequestError && error.code === 'SESSION_NOT_FOUND');
		await host.start('Host');
		const newPrompt = nextMessage(host, 'session.approvalRequested'); await guest.join(hostInvite(host), 'Guest'); await newPrompt;
		const lost = nextMessage(guest, 'session.ended'); host.dispose(); await lost;
		assert.equal(stateKind(guest), 'idle');
	});
});
