import { createRelayServer } from './relay';

async function main(): Promise<void> {
	const port = Number(process.env.PAIRBRIDGE_PORT ?? 43123);
	if (!Number.isInteger(port) || port < 1 || port > 65535) { throw new Error('PAIRBRIDGE_PORT must be an integer from 1 to 65535.'); }
	const relay = createRelayServer();
	const url = await relay.listen(port);
	console.log(`PairBridge local relay listening at ${url}`);
	console.log('Local prototype: approved participants can explicitly share selected files read-only.');
	const stop = () => { void relay.close().then(() => process.exit(0)); };
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
}

void main().catch(error => {
	console.error(error instanceof Error ? error.message : 'Relay could not start.');
	process.exitCode = 1;
});
