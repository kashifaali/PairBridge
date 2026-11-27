import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { SessionManager } from './sessionManager';
import { MAX_FRAME_BYTES, REQUESTS_PER_WINDOW, REQUEST_WINDOW_MS } from '@pairbridge/protocol';

export function createRelayServer() {
	const http = createServer((request, response) => {
		const healthy = request.url === '/healthz';
		const known = healthy || request.url === '/';
		response.writeHead(known ? 200 : 404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
		response.end(healthy ? 'ok\n' : known ? 'PairBridge relay\n' : 'Not found\n');
	});
	const io = new Server(http, { maxHttpBufferSize: MAX_FRAME_BYTES, transports: ['websocket'],
		allowRequest: (request, callback) => callback(null, !request.headers.origin) });
	const sessions = new SessionManager();
	io.use((_socket, next) => {
		next(io.sockets.sockets.size >= 200 ? new Error('Relay connection capacity reached.') : undefined);
	});
	io.on('connection', socket => {
		sessions.connect(socket.id, message => socket.emit('pairbridge:message', message), socket.handshake.address);
		let windowStart = Date.now();
		let requests = 0;
		socket.on('pairbridge:request', async (input: unknown, acknowledge: unknown) => {
			if (Date.now() - windowStart >= REQUEST_WINDOW_MS) { windowStart = Date.now(); requests = 0; }
			if (++requests > REQUESTS_PER_WINDOW) { socket.disconnect(true); return; }
			if (typeof acknowledge !== 'function') { return; }
   try {
    const response = await sessions.request(socket.id, input);
    if (socket.connected) { acknowledge(response); }
   } catch {
    // An unexpected relay failure must not leave an unknown in-flight session.
    socket.disconnect(true);
   }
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
