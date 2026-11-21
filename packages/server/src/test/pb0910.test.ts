import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { defaultSharingRules, parseClientMessage, parseServerMessage, type ServerMessage, type SourceResult } from '@pairbridge/protocol';
import { SessionManager } from '../sessionManager';
function fixture(approve = true) {
 const manager = new SessionManager(); const inbox: Record<string, ServerMessage[]> = {};
 for (const id of ['host', 'guest', 'outsider']) { inbox[id] = []; manager.connect(id, message => inbox[id].push(message)); }
 const send = (id: string, type: string, payload: object) => manager.handle(id, { protocolVersion: 2, requestId: randomUUID(), type, payload });
 const created = send('host', 'session.create', { displayName: 'Host' }); if (created.type !== 'session.created') { throw new Error('Missing host'); }
 const sessionId = created.payload.sessionId; const ownerId = created.payload.participantId;
 const pending = send('guest', 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' }); if (pending.type !== 'session.joinPending') { throw new Error('Missing guest'); }
 if (approve) { send('host', 'session.approve', pending.payload); }
 const scope = { sessionId, ownerId, scopeId: 'scope_a' };
 send('host', 'scope.set', { sessionId, scopeId: scope.scopeId, rules: defaultSharingRules, browse: true, label: 'Project' });
 const request = (type: string, payload: object, id = 'guest') => manager.request(id, { protocolVersion: 2, requestId: randomUUID(), type, payload });
 const listing = () => request('tree.list', { ...scope, directoryId: 'root', cursor: 0 });
 const read = (fileId = 'file_a') => request('file.read', { ...scope, fileId, generation: 'gen_a' });
 const source = () => { const m = inbox.host.filter(m => m.type === 'source.request').at(-1); if (!m || m.type !== 'source.request') { throw new Error('Missing routed source'); } return m; };
 const reply = (result: SourceResult, id = 'host', requestId = source().requestId) => manager.request(id, { protocolVersion: 2, requestId, type: 'source.result', payload: { sessionId, scopeId: scope.scopeId, result } });
 const snapshot = { ...scope, fileId: 'file_a', generation: 'gen_a', relativePath: 'safe.ts', languageId: 'typescript', revision: 1, content: '// synthetic' };
 const page = { ...scope, directoryId: 'root', cursor: 0, entries: [{ fileId: 'file_a', generation: 'gen_a', relativePath: 'safe.ts', kind: 'file' as const }] };
 return { manager, inbox, scope, send, request, listing, read, source, reply, snapshot, page };
}
function code(message: ServerMessage, expected: string) { assert.equal(message.type, 'error'); if (message.type === 'error') { assert.equal(message.payload.code, expected); } }
for (const payload of [ { directoryId: '../escape', cursor: 0 }, { directoryId: 'root', cursor: -1 }, { directoryId: 'root', cursor: 1.5 }, { directoryId: 'root', cursor: 10001 }, { directoryId: 'root', cursor: 0, path: '/etc' } ]) {
 test('malformed directory request denied: ' + JSON.stringify(payload), () => { assert.equal(parseClientMessage({ protocolVersion: 2, requestId: 'r', type: 'tree.list', payload: { sessionId: 's', ownerId: 'o', scopeId: 'c', ...payload } }).ok, false); });
}
test('pending, unrelated and old-scope readers never reach source routing', async () => {
 const f = fixture(false); code(await f.listing(), 'APPROVAL_REQUIRED');
 code(await f.request('tree.list', { ...f.scope, directoryId: 'root', cursor: 0 }, 'outsider'), 'NOT_AUTHORIZED');
 assert.equal(f.inbox.host.filter(m => m.type === 'source.request').length, 0);
 const a = fixture(); a.send('host', 'scope.clear', { sessionId: a.scope.sessionId }); code(await a.listing(), 'SCOPE_CHANGED');
});
test('metadata pages are routed only on demand and contain no source content', async () => {
 const f = fixture(); assert.ok(f.inbox.guest.some(m => m.type === 'scope.available'));
 assert.equal(f.inbox.host.filter(m => m.type === 'source.request').length, 0);
 const pending = f.listing(); await f.reply({ kind: 'tree', page: f.page }); const result = await pending;
 assert.equal(result.type, 'tree.entries'); assert.ok(parseServerMessage(result).ok); assert.ok(!JSON.stringify(result).includes('content'));
});
test('only the intended owner can answer; excluded metadata is rejected by relay', async () => {
 const f = fixture(); const pending = f.listing(); code(await f.reply({ kind: 'tree', page: f.page }, 'outsider'), 'REQUEST_NOT_FOUND');
 code(await f.reply({ kind: 'tree', page: { ...f.page, entries: [{ ...f.page.entries[0], relativePath: '.env' }] } }), 'INVALID_MESSAGE'); code(await pending, 'INVALID_MESSAGE');
});
test('denied opaque file ID returns a typed failure without a path fallback', async () => {
 const f = fixture(); const pending = f.read('guessed_file'); await f.reply({ kind: 'error', error: { code: 'FILE_NOT_FOUND', message: 'Unknown file identity.' } }); code(await pending, 'FILE_NOT_FOUND');
});
test('snapshot identity must match the exact routed request', async () => {
 const f = fixture(); const pending = f.read(); code(await f.reply({ kind: 'read', snapshot: { ...f.snapshot, fileId: 'other_file' } }), 'INVALID_MESSAGE'); code(await pending, 'INVALID_MESSAGE');
});
test('final lazy unsubscribe releases cache and owner buffer; reopening reads fresh content', async () => {
 const f = fixture(); const pending = f.read(); await f.reply({ kind: 'read', snapshot: f.snapshot }); assert.equal((await pending).type, 'document.snapshot');
 const resource = { sessionId: f.scope.sessionId, ownerId: f.scope.ownerId, fileId: f.snapshot.fileId };
 assert.equal(f.send('guest', 'file.unsubscribe', resource).type, 'file.unsubscribed'); assert.ok(f.inbox.host.some(m => m.type === 'source.release'));
 code(f.send('host', 'document.snapshot', { ...f.snapshot, revision: 2 }), 'FILE_NOT_SHARED');
 const next = f.read(); await f.reply({ kind: 'read', snapshot: { ...f.snapshot, revision: 3, content: '// latest dirty buffer' } }); const fresh = await next;
 assert.equal(fresh.type, 'document.snapshot'); if (fresh.type === 'document.snapshot') { assert.equal(fresh.payload.content, '// latest dirty buffer'); }
});
for (const action of ['clear', 'leave', 'end', 'disconnect'] as const) {
 test('pending reads and late replies cancelled on ' + action, async () => {
  const f = fixture(); const pending = f.listing(); const id = f.source().requestId;
  if (action === 'clear') { f.send('host', 'scope.clear', { sessionId: f.scope.sessionId }); }
  if (action === 'leave') { f.send('guest', 'session.leave', { sessionId: f.scope.sessionId }); }
  if (action === 'end') { f.send('host', 'session.end', { sessionId: f.scope.sessionId }); }
  if (action === 'disconnect') { f.manager.disconnect('guest'); }
  code(await pending, 'SCOPE_CHANGED'); code(await f.reply({ kind: 'tree', page: f.page }, 'host', id), 'REQUEST_NOT_FOUND');
 });
}
test('pending read capacity is bounded and scope clear settles every request', async () => {
 const f = fixture(); const pending = Array.from({ length: 8 }, () => f.listing()); code(await f.listing(), 'RATE_LIMITED');
 f.send('host', 'scope.clear', { sessionId: f.scope.sessionId }); for (const result of await Promise.all(pending)) { code(result, 'SCOPE_CHANGED'); }
});

test('owner timeout settles a read and late replies cannot resurrect it', async () => {
 const f = fixture(); const pending = f.listing(); const id = f.source().requestId;
 code(await pending, 'FILE_NOT_FOUND'); code(await f.reply({ kind: 'tree', page: f.page }, 'host', id), 'REQUEST_NOT_FOUND');
});
test('ten open lazy files bound memory; closing one permits an eleventh distinct file', async () => {
 const f = fixture();
 for (let i = 0; i < 10; i++) {
  const pending = f.read('file_' + i); await f.reply({ kind: 'read', snapshot: { ...f.snapshot, fileId: 'file_' + i, relativePath: 'file-' + i + '.ts' } }); assert.equal((await pending).type, 'document.snapshot');
 }
 code(await f.read('file_10'), 'SESSION_FULL');
 assert.equal(f.send('guest', 'file.unsubscribe', { sessionId: f.scope.sessionId, ownerId: f.scope.ownerId, fileId: 'file_0' }).type, 'file.unsubscribed');
 const pending = f.read('file_10'); await f.reply({ kind: 'read', snapshot: { ...f.snapshot, fileId: 'file_10', relativePath: 'file-10.ts' } }); assert.equal((await pending).type, 'document.snapshot');
});
