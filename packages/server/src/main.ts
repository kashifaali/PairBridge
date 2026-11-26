import { createRelayServer } from './relay';

async function main(): Promise<void> {
	const port = Number(process.env.PAIRBRIDGE_PORT ?? 43123);
	if (!Number.isInteger(port) || port < 1 || port > 65535) { throw new Error('PAIRBRIDGE_PORT must be an integer from 1 to 65535.'); }
	const relay = createRelayServer();
	const url = await relay.listen(port);
	console.log(`PairBridge local relay listening at ${url}`);
	console.log('Local MVP: approved participants can browse independently reviewed folders read-only.');
	const stop = () => { void relay.close().then(() => process.exit(0)); };
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
}

void main().catch(error => {
	const port = Number(process.env.PAIRBRIDGE_PORT ?? 43123);
	const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		console.error('[RELAY_INVALID_PORT] PAIRBRIDGE_PORT must be an integer from 1 to 65535.');
	} else if (code === 'EADDRINUSE') {
		console.error(`[RELAY_PORT_IN_USE] Port ${port} is already in use. A relay may already be running. Use that relay, stop it before restarting, or choose another PAIRBRIDGE_PORT and update PairBridge: Server URL.`);
	} else if (code === 'EACCES') {
		console.error(`[RELAY_BIND_DENIED] Cannot bind port ${port}. Choose an available unprivileged PAIRBRIDGE_PORT and update PairBridge: Server URL.`);
	} else {
		console.error('[RELAY_START_FAILED] Relay could not start. Check the configured port and relay settings.');
	}
	process.exitCode = 1;
});
