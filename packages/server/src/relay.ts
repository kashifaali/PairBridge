import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { SessionManager } from './sessionManager';

export function createRelayServer() {
	const http = createServer((_request, response) => {
		response.writeHead(200, { 'Content-Type': 'text/plain' });
		response.end('PairBridge PB-03 local relay\n');
	});
	const io = new Server(http, { maxHttpBufferSize: 2 * 1024 * 1024, transports: ['websocket'] });
	const sessions = new SessionManager();
	io.use((_socket, next) => {
		next(io.sockets.sockets.size >= 200 ? new Error('Relay connection capacity reached.') : undefined);
	});
	io.on('connection', socket => {
		sessions.connect(socket.id, message => socket.emit('pairbridge:message', message));
		let windowStart = Date.now();
		let requests = 0;
		socket.on('pairbridge:request', (input: unknown, acknowledge: unknown) => {
			if (typeof acknowledge !== 'function') { return; }
			if (Date.now() - windowStart >= 5000) { windowStart = Date.now(); requests = 0; }
			if (++requests > 50) { socket.disconnect(true); return; }
			acknowledge(sessions.handle(socket.id, input));
		});
		socket.on('disconnect', () => sessions.disconnect(socket.id));
	});
	return {
		async listen(port = 43123, host = '127.0.0.1'): Promise<string> {
			await new Promise<void>((resolve, reject) => {
				const onError = (error: Error) => reject(error);
				http.once('error', onError);
				http.listen(port, host, () => { http.off('error', onError); resolve(); });
			});
			const address = http.address();
			if (!address || typeof address === 'string') { throw new Error('Relay failed to bind a TCP port.'); }
			return `http://${host.includes(':') ? `[${host}]` : host}:${address.port}`;
		},
		async close(): Promise<void> {
			await new Promise<void>(resolve => io.close(() => resolve()));
		}
	};
}
