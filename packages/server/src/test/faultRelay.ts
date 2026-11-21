// Test/experiment harness only. Uses production session authority, with controllable delivery faults.
import { createServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { ClientMessage, ServerMessage, DocumentSnapshot } from '@pairbridge/protocol';
import { SessionManager } from '../sessionManager';

export async function faultRelay() {
	const http = createServer();
	const io = new Server(http, { transports: ['websocket'], maxHttpBufferSize: 2 * 1024 * 1024 });
	const manager = new SessionManager();
	let lastConnectionId: string | undefined;
	let dropSnapshots = false;
 let nextReply: ((response: ServerMessage) => ServerMessage) | undefined;
	let delayReads = false;
	const held: Array<() => void> = [];
	let whenHeld: (() => void) | undefined;
	const pushes = new Map<string, ServerMessage>();
	io.on('connection', (socket: Socket) => {
		lastConnectionId = socket.id;
		manager.connect(socket.id, message => {
			if (message.type === 'document.snapshot') {
				pushes.set(socket.id, message);
				if (dropSnapshots) { return; }
			}
			socket.emit('pairbridge:message', message);
		});
		socket.on('pairbridge:request', async (input: ClientMessage, ack: (response: ServerMessage) => void) => {
			const response = await manager.request(socket.id, input);
			if (delayReads && (input.type === 'file.open' || input.type === 'sync.resync')) {
				held.push(() => ack(response)); whenHeld?.(); whenHeld = undefined;
			} else { const transform = nextReply; nextReply = undefined; ack(transform ? transform(response) : response); }
		});
		socket.on('disconnect', () => manager.disconnect(socket.id));
	});
	await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
	const address = http.address(); if (!address || typeof address === 'string') { throw new Error('No port'); }
	return {
		url: `http://127.0.0.1:${address.port}`,
		corruptNextReply(transform: (response: ServerMessage) => ServerMessage) { nextReply = transform; },
		dropUpdates(value: boolean) { dropSnapshots = value; },
		delayReads(value: boolean) { delayReads = value; },
		waitForHeld(): Promise<void> { return held.length ? Promise.resolve() : new Promise(resolve => { whenHeld = resolve; }); },
		releaseReads() { for (const release of held.splice(0)) { release(); } },
		inject(message: ServerMessage) { io.emit('pairbridge:message', message); },
		replayLastSnapshots() { for (const [id, message] of pushes) { io.sockets.sockets.get(id)?.emit('pairbridge:message', message); } },
		replaySnapshot(payload: DocumentSnapshot['payload']) { for (const id of pushes.keys()) { io.sockets.sockets.get(id)?.emit('pairbridge:message', { protocolVersion: 2, requestId: 'replayed_update', type: 'document.snapshot', payload }); } },
		interruptLastConnection() { if (lastConnectionId) { io.sockets.sockets.get(lastConnectionId)?.conn.close(); } },
		interrupt() { for (const socket of io.sockets.sockets.values()) { socket.conn.close(); } },
		async close(): Promise<void> { await new Promise<void>(resolve => io.close(() => resolve())); }
	};
}
