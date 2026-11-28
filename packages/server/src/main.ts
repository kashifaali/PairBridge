import { createRelayServer } from './relay';
import { identityConfig, identityService } from './identity';

const hosted = process.env.RENDER === 'true';
const portVariable = hosted ? 'PORT' : 'PAIRBRIDGE_PORT';
const port = Number(process.env[portVariable] ?? (hosted ? 10000 : 43123));

async function main(): Promise<void> {
	if (!Number.isInteger(port) || port < 1 || port > 65535) { throw new Error('Invalid port.'); }
	const config = identityConfig(process.env);
	const relay = createRelayServer(config ? identityService(config) : undefined);
	const url = await relay.listen(port, hosted ? '0.0.0.0' : '127.0.0.1');
	console.log(`PairBridge relay listening at ${url}`);
	console.log('Approved participants can browse independently reviewed folders read-only.');
	const stop = () => { void relay.close().then(() => process.exit(0)); };
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
}

void main().catch(error => {
	const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		console.error(`[RELAY_INVALID_PORT] ${portVariable} must be an integer from 1 to 65535.`);
	} else if (code === 'EADDRINUSE') {
		console.error(`[RELAY_PORT_IN_USE] Port ${port} is already in use. A relay may already be running. Use that relay, stop it before restarting, or choose another ${portVariable} and update PairBridge: Server URL.`);
	} else if (code === 'EACCES') {
		console.error(`[RELAY_BIND_DENIED] Cannot bind port ${port}. Choose an available unprivileged ${portVariable} and update PairBridge: Server URL.`);
	} else {
		console.error('[RELAY_START_FAILED] Relay could not start. Check the configured port and relay settings.');
	}
	process.exitCode = 1;
});
