import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { io, type Socket } from 'socket.io-client';
import { createRelayServer } from '../relay';
import { MAX_DOCUMENT_BYTES, defaultSharingRules, serverMessageSchema, type ServerMessage } from '@pairbridge/protocol';

async function connect(url: string): Promise<Socket> {
	const socket = io(url, { transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 2000 });
	await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); socket.connect(); });
	return socket;
}
function next(socket: Socket): Promise<ServerMessage> {
	return new Promise((resolve, reject) => {
		const receive = (input: unknown) => {
			const message = serverMessageSchema.parse(input);
			if (message.type === 'document.snapshot') { clearTimeout(timer); socket.off('pairbridge:message', receive); resolve(message); }
		};
		const timer = setTimeout(() => { socket.off('pairbridge:message', receive); reject(new Error('Snapshot receipt timed out')); }, 5000);
		socket.on('pairbridge:message', receive);
	});
}
function percentile(values: number[], p: number) { return Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(3)); }

async function runCase(bytes: number) {
	const relay = createRelayServer(); const url = await relay.listen(0);
	const host = await connect(url); const guest = await connect(url);
	const send = async (socket: Socket, type: string, payload: object) => serverMessageSchema.parse(await socket.timeout(5000).emitWithAck('pairbridge:request', { protocolVersion: 2, requestId: randomUUID(), type, payload }));
	try {
		const created = await send(host, 'session.create', { displayName: 'Synthetic owner' });
		if (created.type !== 'session.created') { throw new Error('Session creation failed'); }
		const pending = await send(guest, 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Synthetic viewer' });
		if (pending.type !== 'session.joinPending') { throw new Error('Join failed'); }
		await send(host, 'session.approve', pending.payload);
		const snapshot = { sessionId: created.payload.sessionId, ownerId: created.payload.hostId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), revision: 1,
			relativePath: 'synthetic.ts', languageId: 'typescript', content: '// synthetic representative TypeScript line\n'.repeat(Math.ceil(bytes / 42)).slice(0, bytes) };
		if (snapshot.content.length !== bytes) { throw new Error('Fixture size mismatch'); }
		await send(host, 'scope.set', { sessionId: snapshot.sessionId, scopeId: 'test_scope', rules: defaultSharingRules });
		await send(host, 'file.share', snapshot);
		await send(guest, 'file.open', { sessionId: snapshot.sessionId, ownerId: snapshot.ownerId, fileId: snapshot.fileId });
		const before = process.memoryUsage(); const latencies: number[] = [];
		for (let revision = 2; revision <= 16; revision++) {
			const receipt = next(guest); const start = performance.now();
			const ack = await send(host, 'document.snapshot', { ...snapshot, revision });
			const received = await receipt;
			if (ack.type !== 'sync.ack' || received.type !== 'document.snapshot' || received.payload.revision !== revision) { throw new Error('Revision failed to converge'); }
			latencies.push(performance.now() - start);
		}
		const after = process.memoryUsage();
		const rejected = await send(host, 'document.snapshot', { ...snapshot, revision: 17, content: 'x'.repeat(MAX_DOCUMENT_BYTES + 1) });
		if (rejected.type !== 'error' || rejected.payload.code !== 'INVALID_MESSAGE') { throw new Error('Over-limit snapshot was not rejected'); }
		return { contentBytes: bytes, samples: latencies.length,
			jsonMessageBytes: Buffer.byteLength(JSON.stringify({ protocolVersion: 2, requestId: randomUUID(), type: 'document.snapshot', payload: snapshot })),
			receiptAndAckMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), max: Number(Math.max(...latencies).toFixed(3)) },
			processMemoryDeltaBytes: { heapUsed: after.heapUsed - before.heapUsed, rss: after.rss - before.rss },
			overLimit: 'INVALID_MESSAGE', converged: true };
	} finally { host.disconnect(); guest.disconnect(); await relay.close(); }
}

async function main() {
	const cases = [];
	for (const bytes of [1024, 16 * 1024, 64 * 1024, MAX_DOCUMENT_BYTES]) { cases.push(await runCase(bytes)); }
	const result = { experiment: 'PB-05 E4', node: process.version, platform: process.platform, architecture: process.arch,
		topology: 'One Node process: relay plus two WebSocket clients on loopback; synthetic ASCII code; no TLS, WAN or editor rendering.',
		method: '15 sequential full snapshots per size. Includes receiver validation and sender acknowledgement. Memory is unforced-GC process delta, not per-file retained memory.',
		cases };
	const output = resolve(process.argv[2] ?? 'docs/pb-05-transport-results.json');
	await writeFile(output, JSON.stringify(result, null, 2) + '\n');
	console.log(`PB-05 E4 results written to ${output}. All sizes converged and over-limit snapshots were rejected.`);
}
void main().catch(error => { console.error(error instanceof Error ? error.message : 'Experiment failed'); process.exitCode = 1; });
