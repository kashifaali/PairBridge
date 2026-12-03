import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { bridgeRequest, MAX_READ_LINES, MAX_RESULT_BYTES, type BridgeRequest } from './codexTransport';
import { SessionClient, SessionRequestError } from './sessionClient';

type SessionBinding = { sessionId: string; participantId: string; epoch: number };
type ActiveBridge = { server: Server; directory: string; socket: string; session: SessionBinding };
const disconnected = 'Enable the PairBridge Codex connection in the VS Code window with your active session.';

export class CodexBridge {
 private active?: ActiveBridge;
 private opening = false;
 private startEpoch = 0;
 private disposed = false;

 constructor(private readonly client: SessionClient) {
  client.on('state', this.onState);
 }

 private session(): SessionBinding {
  const state = this.client.state;
  if (state.kind !== 'host' && state.kind !== 'member') { throw new Error(disconnected); }
  return { sessionId: state.sessionId, participantId: state.participantId, epoch: this.client.connectionEpoch };
 }

 private matches(session: SessionBinding): boolean {
  const state = this.client.state;
  return (state.kind === 'host' || state.kind === 'member') && state.sessionId === session.sessionId
   && state.participantId === session.participantId && this.client.connectionEpoch === session.epoch;
 }

 private readonly onState = () => {
  if (this.active && !this.matches(this.active.session)) { this.stop(); }
 };

 async start(): Promise<string> {
  if (!['linux', 'darwin'].includes(process.platform)) { throw new Error('PairBridge Codex access currently supports Linux and macOS.'); }
  if (this.disposed || this.opening) { throw new Error('The PairBridge Codex connection is unavailable. Try again.'); }
  if (this.active) { return this.active.socket; }
  const session = this.session();
  this.opening = true;
  const epoch = this.startEpoch;
  let bridge: ActiveBridge | undefined;
  try {
   // mkdtemp creates an OS-user-only directory. No TCP listener or shared bearer token.
   const directory = await mkdtemp('/tmp/pairbridge-codex-');
   const socket = join(directory, 'bridge.sock');
   let inFlight = 0;
   const server = createServer({ requestTimeout: 3000, headersTimeout: 3000, keepAliveTimeout: 1000 }, async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/' || request.headers['content-type'] !== 'application/json') {
     response.writeHead(404).end(); return;
    }
    if (inFlight >= 4) { response.writeHead(429).end(); return; }
    inFlight++;
    try {
     let body = '';
     for await (const chunk of request) {
      body += chunk;
      if (Buffer.byteLength(body) > 4096) { response.writeHead(413).end(); return; }
     }
     const input = bridgeRequest.parse(JSON.parse(body));
     const assertActive = () => {
      if (this.active !== bridge || !this.matches(session)) { throw new Error(disconnected); }
     };
     assertActive();
     const result = await this.run(input, session);
     assertActive();
     response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result));
    } catch (error) {
     let message = 'The shared file or folder is unavailable. List the shared files again and retry.';
     if (error instanceof BridgeError || (error instanceof Error && error.message === disconnected)) { message = error.message; }
     if (error instanceof SessionRequestError) {
      if (error.code === 'NOT_AUTHORIZED') { message = 'Ask the file owner to allow Codex access in PairBridge.'; }
      if (error.code === 'INVALID_MESSAGE') { message = 'This PairBridge relay may not support Codex reads. Use the updated relay.'; }
      if (error.code === 'EXCLUDED_FILE') { message = 'The file is blocked by the sharing policy or contains a possible credential.'; }
     }
     response.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: message }));
    } finally { inFlight--; }
   });
   // Bound incomplete requests as well as active tool calls.
   server.setTimeout(8000, socket => socket.destroy());
   bridge = { server, directory, socket, session };
   await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, () => { server.off('error', reject); resolve(); });
   });
   if (this.disposed || epoch !== this.startEpoch || !this.matches(session)) { throw new Error(disconnected); }
   this.active = bridge;
   server.on('error', () => this.stop());
   return socket;
  } catch (error) {
   if (bridge) { this.close(bridge); }
   throw error;
  } finally { this.opening = false; }
 }

 stop(): void {
  this.startEpoch++;
  const bridge = this.active;
  this.active = undefined;
  if (bridge) { this.close(bridge); }
 }

 private close({ server, directory }: ActiveBridge): void {
  server.close();
  server.closeAllConnections();
  void rm(directory, { recursive: true, force: true }).catch(() => {});
 }

 dispose(): void {
  this.disposed = true;
  this.client.off('state', this.onState);
  this.stop();
 }

 private async run(request: BridgeRequest, session: SessionBinding) {
  const scope = this.client.remoteScopes.find(scope => !request.input.scopeId || scope.scopeId === request.input.scopeId);
  if (!scope) { throw new BridgeError('No teammate folder is available. Ask your teammate to review and share a folder.'); }
  const base = { protocolVersion: 2 as const, requestId: randomUUID() };
  const resource = { purpose: 'codex' as const, sessionId: session.sessionId, ownerId: scope.ownerId, scopeId: scope.scopeId };
  const stillShared = () => this.client.remoteScopes.some(current => current.scopeId === scope.scopeId && current.ownerId === scope.ownerId);
  if (request.tool === 'list_shared_files') {
   const { directoryId, cursor } = request.input;
   const response = await this.client.request({ ...base, type: 'tree.list', payload: { ...resource, directoryId, cursor } });
   if (response.type !== 'tree.entries' || !stillShared()) { throw new BridgeError('The shared folder changed. List the root again.'); }
   const { entries, nextCursor } = response.payload;
   // Include explicit shares too, including untitled buffers and files in nested folders.
   const selected = directoryId === 'root' && cursor === 0
    ? this.client.availableFiles.filter(file => file.ownerId === scope.ownerId && file.scopeId === scope.scopeId &&
      !entries.some(entry => entry.fileId === file.fileId))
     .map(({ fileId, generation, relativePath }) => ({ fileId, generation, relativePath, kind: 'file' as const }))
    : [];
   return { scopeId: scope.scopeId, label: scope.label, directoryId, entries: [...entries, ...selected], nextCursor };
  }
  const { fileId, generation, startLine, endLine, startColumn } = request.input;
  if (endLine !== undefined && (endLine < startLine || endLine - startLine >= MAX_READ_LINES)) {
   throw new BridgeError('Choose a range of up to 200 lines with endLine on or after startLine.');
  }
  const response = await this.client.request({ ...base, type: 'file.read', payload: { ...resource, fileId, generation } });
  if (response.type !== 'document.snapshot' || !stillShared()) { throw new BridgeError('The shared file changed. List it again.'); }
  const { relativePath, languageId, content, revision } = response.payload;
  const sourceLines = content.split(/\r\n|\r|\n/);
  if (startLine > sourceLines.length) { throw new BridgeError('startLine is beyond the end of the file.'); }
  if (startColumn > sourceLines[startLine - 1].length + 1) {
   throw new BridgeError('startColumn is beyond the end of the first line.');
  }
  const lines: { line: number; text: string }[] = [];
  let bytes = 0;
  let nextStartColumn: number | undefined;
  for (let line = startLine; line <= Math.min(endLine ?? startLine + MAX_READ_LINES - 1, sourceLines.length); line++) {
   const column = line === startLine ? startColumn : 1;
   const text = sourceLines[line - 1].slice(column - 1);
   const encodedBytes = Buffer.byteLength(JSON.stringify(text)) + 48;
   if (bytes + encodedBytes > MAX_RESULT_BYTES) {
    if (!lines.length) {
     // Even if every character needs escaping, this chunk fits the response budget.
     const chunk = text.slice(0, 4000).replace(/[\uD800-\uDBFF]$/, '');
     lines.push({ line, text: chunk });
     nextStartColumn = column + chunk.length;
    }
    break;
   }
   lines.push({ line, text });
   bytes += encodedBytes;
  }
  const last = lines.at(-1)!.line;
  const nextStartLine = nextStartColumn ? last : last < sourceLines.length ? last + 1 : undefined;
  return { relativePath, languageId, revision, totalLines: sourceLines.length, lines, nextStartLine, nextStartColumn };
 }
}

class BridgeError extends Error {}
