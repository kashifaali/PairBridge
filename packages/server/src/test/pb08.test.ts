import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { defaultSharingRules, INVITE_TTL_MS, PROTOCOL_VERSION, type ClientMessage, type ServerMessage, type SharingRules } from '@pairbridge/protocol';
import { SessionManager } from '../sessionManager';
function fixture() {
 let clock = 1000; const manager = new SessionManager(() => clock); const inbox: Record<string, ServerMessage[]> = {};
 for (const id of ['host', 'guest', 'outsider']) { inbox[id] = []; manager.connect(id, message => inbox[id].push(message)); }
 const send = (id: string, type: ClientMessage['type'], payload: object) => manager.handle(id, { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type, payload });
 const created = send('host', 'session.create', { displayName: 'Host' }); if (created.type !== 'session.created') { throw new Error('Missing host'); }
 const sessionId = created.payload.sessionId;
 const pending = send('guest', 'session.joinRequest', { inviteCode: created.payload.inviteCode, displayName: 'Guest' }); if (pending.type !== 'session.joinPending') { throw new Error('Missing pending'); }
 const approve = () => { const result = send('host', 'session.approve', pending.payload); if (result.type !== 'session.approved') { throw new Error('Missing member'); } return result.payload.participantId; };
 const scope = (owner = 'host', scopeId = 'scope_1', rules: SharingRules = defaultSharingRules) => send(owner, 'scope.set', { sessionId, scopeId, rules });
 const file = (ownerId = created.payload.participantId, relativePath = 'src/safe.ts', scopeId = 'scope_1') => ({ sessionId, ownerId, scopeId, fileId: randomUUID(), generation: randomUUID(), revision: 1, relativePath, languageId: 'typescript', content: '// synthetic safe content' });
 return { manager, inbox, send, created, sessionId, pending, approve, scope, file, advance: (ms: number) => { clock += ms; } };
}
function code(reply: ServerMessage, expected: string) { assert.equal(reply.type, 'error'); if (reply.type === 'error') { assert.equal(reply.payload.code, expected); } }
function resource(file: { sessionId: string; ownerId: string; fileId: string }) { return { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId }; }
test('owner must register a reviewed scope; pending and unrelated peers cannot register another scope', () => {
 const f = fixture(); const file = f.file(); code(f.send('host', 'file.share', file), 'SCOPE_REQUIRED');
 code(f.scope('guest'), 'APPROVAL_REQUIRED'); code(f.scope('outsider'), 'NOT_AUTHORIZED');
 assert.equal(f.scope().type, 'scope.ready'); assert.equal(f.send('host', 'file.share', file).type, 'file.available');
});
for (const path of ['.env', '.git/config', '.ssh/id_rsa', 'node_modules/index.js', 'dist/app.js', 'image.png']) {
 test('relay denies reviewed policy violation: ' + path, () => {
  const f = fixture(); f.approve(); f.scope();
  code(f.send('host', 'file.share', f.file(undefined, path)), 'EXCLUDED_FILE');
  assert.equal(f.inbox.guest.filter(message => message.type === 'file.available').length, 0);
 });
}
test('generated override is explicit and cannot unignore sensitive paths; custom/gitignore policy applies at relay', () => {
 const f = fixture(); f.approve(); f.scope('host', 'scope_1', { includeGenerated: true, excludedNames: ['*.local'], gitignore: '*.log\n!.env\n' });
 assert.equal(f.send('host', 'file.share', f.file(undefined, 'dist/source.ts')).type, 'file.available');
 for (const path of ['.env', 'secret.local', 'debug.log']) { code(f.send('host', 'file.share', f.file(undefined, path)), 'EXCLUDED_FILE'); }
});
test('scope switch invalidates catalogue, subscriptions, old cached reads and delayed old-scope snapshots', () => {
 const f = fixture(); f.approve(); f.scope(); const file = f.file(); f.send('host', 'file.share', file); f.send('guest', 'file.open', resource(file));
 assert.equal(f.scope('host', 'scope_2').type, 'scope.ready');
 assert.ok(f.inbox.guest.some(message => message.type === 'file.unshared' && message.payload.fileId === file.fileId));
 for (const type of ['file.open', 'file.subscribe', 'sync.resync'] as const) { code(f.send('guest', type, resource(file)), 'FILE_NOT_SHARED'); }
 code(f.send('host', 'document.snapshot', { ...file, revision: 99 }), 'FILE_NOT_SHARED');
 code(f.send('host', 'file.share', file), 'SCOPE_CHANGED');
 assert.equal(f.send('host', 'file.share', f.file(undefined, 'src/new.ts', 'scope_2')).type, 'file.available');
});
test('clearing own scope leaves peer-owned content intact and cannot be forged for the peer', () => {
 const f = fixture(); const guestId = f.approve(); f.scope(); f.scope('guest'); const hostFile = f.file(); const guestFile = f.file(guestId);
 f.send('host', 'file.share', hostFile); f.send('guest', 'file.share', guestFile);
 code(f.send('guest', 'scope.clear', { sessionId: f.sessionId, ownerId: hostFile.ownerId }), 'INVALID_MESSAGE');
 assert.equal(f.send('host', 'scope.clear', { sessionId: f.sessionId }).type, 'scope.cleared');
 code(f.send('guest', 'file.open', resource(hostFile)), 'FILE_NOT_SHARED');
 assert.equal(f.send('host', 'file.open', resource(guestFile)).type, 'document.snapshot');
 code(f.send('host', 'file.share', hostFile), 'SCOPE_REQUIRED');
});
test('same-scope identity cannot be replayed with weaker rules', () => {
 const f = fixture(); f.scope(); code(f.scope('host', 'scope_1', { ...defaultSharingRules, includeGenerated: true }), 'SCOPE_CHANGED');
 code(f.send('host', 'file.share', f.file(undefined, 'dist/app.ts')), 'EXCLUDED_FILE');
});
test('invalid and binary messages never echo source content or absolute paths', () => {
 const f = fixture(); f.scope();
 for (const content of ['private\0secret', '\u001bprivate']) {
  const response = f.send('host', 'file.share', { ...f.file(), content }); code(response, 'INVALID_MESSAGE'); assert.ok(!JSON.stringify(response).includes('private'));
 }
 for (const relativePath of ['../outside', '/etc/passwd', 'C:/secret', 'folder\\secret', 'bad\nname']) { code(f.send('host', 'file.share', f.file(undefined, relativePath)), 'INVALID_MESSAGE'); }
});
test('viewer subscription quota is bounded independently of owner share capacity', () => {
 const f = fixture(); const guestId = f.approve(); f.scope(); f.scope('guest');
 const files = Array.from({ length: 10 }, () => f.file());
 for (const file of files) { f.send('host', 'file.share', file); assert.equal(f.send('guest', 'file.open', resource(file)).type, 'document.snapshot'); }
 const own = f.file(guestId); f.send('guest', 'file.share', own);
 code(f.send('guest', 'file.open', resource(own)), 'SESSION_FULL');
 f.send('guest', 'file.unsubscribe', resource(files[0])); assert.equal(f.send('guest', 'file.open', resource(own)).type, 'document.snapshot');
});
test('invite expiry affects new joins, not approved membership; refreshing invalidates only the prior invite', () => {
 const f = fixture(); f.approve(); f.scope(); const file = f.file(); f.send('host', 'file.share', file); f.advance(INVITE_TTL_MS + 1);
 assert.equal(f.send('guest', 'file.open', resource(file)).type, 'document.snapshot');
 f.send('guest', 'session.leave', { sessionId: f.sessionId });
 code(f.send('guest', 'session.joinRequest', { inviteCode: f.created.payload.inviteCode, displayName: 'Retry' }), 'SESSION_NOT_FOUND');
 code(f.send('guest', 'session.refreshInvite', { sessionId: f.sessionId }), 'NOT_AUTHORIZED');
 const refreshed = f.send('host', 'session.refreshInvite', { sessionId: f.sessionId }); assert.equal(refreshed.type, 'session.inviteUpdated');
 if (refreshed.type === 'session.inviteUpdated') { assert.equal(f.send('guest', 'session.joinRequest', { inviteCode: refreshed.payload.inviteCode, displayName: 'Retry' }).type, 'session.joinPending'); }
});
test('failed-join throttle survives connection replacement and resets after one minute', () => {
 const f = fixture();
 for (let i = 0; i < 5; i++) { code(f.send('outsider', 'session.joinRequest', { inviteCode: 'wrong_invite', displayName: 'Probe' }), 'SESSION_NOT_FOUND'); }
 f.manager.disconnect('outsider'); f.manager.connect('outsider', () => {}, 'outsider');
 code(f.send('outsider', 'session.joinRequest', { inviteCode: f.created.payload.inviteCode, displayName: 'Probe' }), 'RATE_LIMITED');
 f.advance(60001); assert.equal(f.send('outsider', 'session.joinRequest', { inviteCode: f.created.payload.inviteCode, displayName: 'Retry' }).type, 'session.joinPending');
});
