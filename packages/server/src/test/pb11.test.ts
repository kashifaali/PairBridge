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
test('tree invalidation is owner scoped and requires approved membership', () => {
 const f = fixture(); code(f.send('guest', 'tree.changed', f.scope), 'NOT_AUTHORIZED');
 code(f.send('outsider', 'tree.changed', f.scope), 'NOT_AUTHORIZED');
 code(f.send('host', 'tree.changed', { ...f.scope, scopeId: 'stale' }), 'SCOPE_CHANGED');
 assert.equal(f.send('host', 'tree.changed', f.scope).type, 'tree.changed');
 assert.ok(f.inbox.guest.some(m => m.type === 'tree.changed'));
});
test('tree changes cancel held directory reads and reject late replies', async () => {
 const f = fixture(); const pending = f.listing(); const id = f.source().requestId;
 f.send('host', 'tree.changed', f.scope); code(await pending, 'SCOPE_CHANGED');
 code(await f.reply({ kind: 'tree', page: f.page }, 'host', id), 'REQUEST_NOT_FOUND');
});
function metadata(snapshot: ReturnType<typeof fixture>['snapshot']) {
 const { content: _content, revision: _revision, ...file } = snapshot; return file;
}
test('relocation maps only validated replacement identity and withdraws old lifecycle', () => {
 const f = fixture(); f.send('host', 'file.share', f.snapshot);
 f.send('host', 'file.unshare', { sessionId:f.scope.sessionId, ownerId:f.scope.ownerId, fileId:f.snapshot.fileId, generation:f.snapshot.generation });
 const next = { ...f.snapshot, fileId:'replacement', generation:'replacement_gen', relativePath:'renamed.ts' };
 f.send('host', 'file.share', next);
 const payload = { ...f.scope, previous:metadata(f.snapshot), replacement:metadata(next), onDemand:true };
 code(f.send('guest', 'file.relocate', payload), 'NOT_AUTHORIZED');
 code(f.send('host', 'file.relocate', { ...payload, replacement:{ ...payload.replacement, ownerId:'forged_owner' } }), 'NOT_AUTHORIZED');
 assert.equal(f.send('host', 'file.relocate', payload).type, 'file.relocated');
 assert.ok(f.inbox.guest.some(m => m.type === 'file.relocated'));
 code(f.send('host', 'document.snapshot', { ...f.snapshot, revision:999 }), 'FILE_NOT_SHARED');
 f.send('guest', 'file.unsubscribe', { sessionId:next.sessionId, ownerId:next.ownerId, fileId:next.fileId });
 assert.ok(f.inbox.host.some(m => m.type === 'source.release'));
});
test('unsharing a file cancels a held read so deleted snapshots cannot resurrect it', async () => {
 const f = fixture(); f.send('host', 'file.share', f.snapshot);
 const pending = f.read(); const id = f.source().requestId;
 f.send('host', 'file.unshare', { sessionId:f.scope.sessionId, ownerId:f.scope.ownerId, fileId:f.snapshot.fileId, generation:f.snapshot.generation });
 code(await pending, 'SCOPE_CHANGED'); code(await f.reply({ kind:'read', snapshot:f.snapshot }, 'host', id), 'REQUEST_NOT_FOUND');
});

test('unrelated creation does not cancel an authorized file read', async () => {
 const f=fixture(); const pending=f.read(); f.send('host','tree.changed',f.scope);
 await f.reply({kind:'read',snapshot:f.snapshot}); assert.equal((await pending).type,'document.snapshot');
});
test('deleted catalogue identities cancel uncached held reads', async () => {
 const f=fixture(); const pending=f.read(); const id=f.source().requestId;
 f.send('host','tree.changed',{...f.scope,invalidated:[f.snapshot.fileId]}); code(await pending,'SCOPE_CHANGED');
 code(await f.reply({kind:'read',snapshot:f.snapshot},'host',id),'REQUEST_NOT_FOUND');
});
