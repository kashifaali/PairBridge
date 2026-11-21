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

for (const action of ['revoke', 'leave', 'end', 'disconnect'] as const) {
 test(`PB-13 ${action} cancels all eight held reads, rejects late replies and prevents retry routing`, async () => {
  const f = fixture(); const reads: Promise<ServerMessage>[] = []; const ids: string[] = [];
  for (let i = 0; i < 8; i++) { reads.push(f.read('file_' + i)); ids.push(f.source().requestId); }
  code(await f.read('overflow'), 'RATE_LIMITED');
  const joined = f.inbox.guest.find(m => m.type === 'session.joined');
  assert.ok(joined?.type === 'session.joined');
  if (action === 'revoke') { assert.equal(f.send('host', 'session.revoke', { sessionId: f.scope.sessionId, participantId: joined.payload.participantId }).type, 'session.revoked'); }
  if (action === 'leave') { assert.equal(f.send('guest', 'session.leave', { sessionId: f.scope.sessionId }).type, 'session.left'); }
  if (action === 'end') { assert.equal(f.send('host', 'session.end', { sessionId: f.scope.sessionId }).type, 'session.ended'); }
  if (action === 'disconnect') { f.manager.disconnect('guest'); }
  for (const response of await Promise.all(reads)) { code(response, 'SCOPE_CHANGED'); }
  for (const id of ids) { code(await f.reply({ kind: 'read', snapshot: f.snapshot }, 'host', id), 'REQUEST_NOT_FOUND'); }
  const routed = f.inbox.host.filter(m => m.type === 'source.request').length;
  assert.equal((await f.read()).type, 'error');
  assert.equal(f.send('guest', 'file.subscribe', { sessionId: f.scope.sessionId, ownerId: f.scope.ownerId, fileId: f.snapshot.fileId }).type, 'error');
  assert.equal(f.inbox.host.filter(m => m.type === 'source.request').length, routed);
 });
}
test('PB-13 leaving withdraws guest-owned scope, shares and pending host reads independently', async () => {
 const f = fixture(); const joined = f.inbox.guest.find(m => m.type === 'session.joined'); assert.ok(joined?.type === 'session.joined');
 const scope = { sessionId: f.scope.sessionId, ownerId: joined.payload.participantId, scopeId: 'guest_scope' };
 f.send('guest', 'scope.set', { ...{sessionId:scope.sessionId,scopeId:scope.scopeId}, rules:defaultSharingRules, browse:true });
 const pending = f.request('file.read', {...scope,fileId:'guest_file',generation:'guest_gen'},'host');
 f.send('guest','session.leave',{sessionId:scope.sessionId}); code(await pending,'SCOPE_CHANGED');
 assert.ok(f.inbox.host.some(m=>m.type==='scope.unavailable' && m.payload.ownerId===scope.ownerId));
 code(await f.request('file.read',{...scope,fileId:'guest_file',generation:'guest_gen'},'host'),'SCOPE_CHANGED');
 // Host's independent scope is still active.
 assert.equal(f.send('host','tree.changed',f.scope).type,'tree.changed');
});
test('PB-12 source timeout is bounded and a late result cannot resurrect its route', async () => {
 const f=fixture(); const pending=f.read(); const id=f.source().requestId;
 code(await pending,'FILE_NOT_FOUND'); code(await f.reply({kind:'read',snapshot:f.snapshot},'host',id),'REQUEST_NOT_FOUND');
 const retry=f.read(); await f.reply({kind:'read',snapshot:{...f.snapshot,revision:7,content:'latest'}});
 const response=await retry; assert.ok(response.type==='document.snapshot'); assert.equal(response.payload.revision,7);
});
test('PB-12 delayed full reads and duplicate pushes never roll back relay truth', async () => {
 const f=fixture(); f.send('host','file.share',f.snapshot);
 const pending=f.read(); const id=f.source().requestId;
 f.send('host','document.snapshot',{...f.snapshot,revision:8,content:'current'});
 await f.reply({kind:'read',snapshot:{...f.snapshot,revision:2,content:'old'}},'host',id);
 const response=await pending; assert.ok(response.type==='document.snapshot'); assert.equal(response.payload.content,'current');
 for(const revision of [8,7,2]) { const reply=f.send('host','document.snapshot',{...f.snapshot,revision,content:'duplicate or old'}); assert.ok(reply.type==='sync.ack'); assert.equal(reply.payload.revision,8); }
 const fresh=f.send('guest','sync.resync',{sessionId:f.scope.sessionId,ownerId:f.scope.ownerId,fileId:f.snapshot.fileId});
 assert.ok(fresh.type==='document.snapshot'); assert.equal(fresh.payload.content,'current');
});
