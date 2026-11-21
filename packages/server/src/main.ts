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
	console.error('[RELAY_START_FAILED] Relay could not start. Check the configured port and relay settings.');
	process.exitCode = 1;
});
