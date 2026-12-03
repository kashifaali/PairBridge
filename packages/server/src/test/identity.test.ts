import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { io, type Socket } from 'socket.io-client';
import { defaultSharingRules, PROTOCOL_VERSION, serverMessageSchema, type ServerMessage } from '@pairbridge/protocol';
import { createRelayServer } from '../relay';
import { identityService } from '../identity';

test('verified readiness creates exactly one session and preserves legacy invite sessions', { timeout: 15000 }, async t => {
 const url = 'https://synthetic.supabase.co';
 const hostId = randomUUID(), guestId = randomUUID(), outsiderId = randomUUID();
 const requestId = randomUUID();
 const accepted = { requester_id: hostId, recipient_id: guestId };
 let claimed = false;
 const token = (user: string, expiresAt = Date.now() + 120000, session = randomUUID()) => 'e30.' + Buffer.from(JSON.stringify({
  iss: url + '/auth/v1', aud: 'authenticated', role: 'authenticated', sub: user, session_id: session, exp: Math.floor(expiresAt / 1000)
 })).toString('base64url') + '.test';
 const hostSession = randomUUID();
 const hostToken = token(hostId, Date.now() + 120000, hostSession), refreshed = token(hostId, Date.now() + 180000, hostSession);
 const guestToken = token(guestId), outsiderToken = token(outsiderId);
 const trusted = new Map([[hostToken,hostId], [refreshed,hostId], [guestToken,guestId], [outsiderToken,outsiderId]]);
 const identity = identityService({ url, publishableKey: 'sb_publishable_test', serverKey: 'sb_secret_test' }, async (input, options) => {
  const path = new URL(String(input));
  const headers = new Headers(options?.headers);
  if (path.pathname === '/auth/v1/user') {
   const id = trusted.get(headers.get('authorization')?.slice(7) ?? '');
   return id ? Response.json({ id, identities: [{ provider: 'github', id: id === hostId ? '101' : '102', identity_data: { user_name: id === hostId ? 'VerifiedHost' : 'VerifiedGuest' } }] }) : new Response(null, { status: 401 });
  }
  assert.equal(headers.get('apikey'),'sb_secret_test');
  if (path.pathname === '/rest/v1/session_requests') {
   return Response.json(claimed || path.searchParams.get('id') !== 'eq.' + requestId ? [] : [accepted]);
  }
  assert.equal(path.pathname,'/rest/v1/rpc/pb_claim_request');
  assert.deepEqual(JSON.parse(String(options?.body)), { request_id: requestId, requester: hostId, recipient: guestId });
  assert.equal(claimed,false);
  claimed = true;
  return Response.json({ requester: 'VerifiedHost', recipient: 'VerifiedGuest' });
 });
 const relay = createRelayServer(identity);
 const base = await relay.listen(0);
 const sockets: Socket[] = [];
 t.after(async () => { for (const socket of sockets) { socket.disconnect(); } await relay.close(); });
 assert.deepEqual(await (await fetch(base + '/identity/config')).json(), { url, publishableKey: 'sb_publishable_test' });
 const connect = async (accessToken?: string) => {
  const socket = io(base, { transports: ['websocket'], forceNew: true, autoConnect: false, reconnection: false,
   timeout: 2000, auth: accessToken === undefined ? {} : { accessToken, username: 'Forged', userId: hostId, peerProfiles: true } });
  sockets.push(socket);
  const connected = new Promise<void>((resolve, reject) => {
   socket.once('connect',resolve); socket.once('connect_error',reject);
  });
  socket.connect(); await connected; return socket;
 };
 const send = async (socket: Socket, type: string, payload: object) => serverMessageSchema.parse(
  await socket.timeout(2000).emitWithAck('pairbridge:request', { protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type, payload }));
 const ready = (socket: Socket) => socket.timeout(2000).emitWithAck('pairbridge:ready', requestId);
 const event = (socket: Socket) => new Promise<ServerMessage>(resolve => {
  socket.once('pairbridge:message', (message: unknown) => resolve(serverMessageSchema.parse(message)));
 });
 const legacyHost = await connect(), legacyGuest = await connect();
 assert.equal(await ready(legacyGuest),'unauthorized');
 await assert.rejects(connect('invalid'), /PAIRBRIDGE_AUTH_REQUIRED/);
 await assert.rejects(connect(token(hostId, Date.now() - 1000)), /PAIRBRIDGE_AUTH_REQUIRED/);
 await assert.rejects(connect(token(hostId)), /PAIRBRIDGE_AUTH_REQUIRED/);
 const legacy = await send(legacyHost,'session.create',{ displayName: 'Legacy host' });
 assert.equal(legacy.type,'session.created');
 if (legacy.type !== 'session.created') { throw new Error('Legacy invite unavailable.'); }
 const invite = await send(legacyGuest,'session.joinRequest',{ displayName: 'Legacy guest',inviteCode: legacy.payload.inviteCode });
 assert.equal(invite.type,'session.joinPending');
 assert.equal((await send(legacyHost,'session.approve',invite.payload)).type,'session.approved');

 const firstHost = await connect(hostToken), guest = await connect(guestToken), outsider = await connect(outsiderToken);
 assert.equal(await ready(outsider),'unavailable');
 assert.equal(await ready(firstHost),'waiting');
 assert.equal(claimed,false);
 firstHost.disconnect();
 assert.equal(await ready(guest),'waiting');
 assert.equal(claimed,false);
 const host = await connect(hostToken);
 assert.equal(await host.timeout(2000).emitWithAck('pairbridge:identityRefresh',refreshed),true);
 const joinedHost = event(host), joinedGuest = event(guest);
 assert.equal(await ready(host),'started');
 assert.equal(claimed,true);
 const joined = [await joinedHost,await joinedGuest];
 assert.ok(joined[0].type==='session.connected' && joined[1].type==='session.connected');
 assert.equal(joined[0].payload.peerName,'VerifiedGuest');
 assert.equal(joined[1].payload.peerName,'VerifiedHost');
 assert.equal(joined[1].payload.peerAvatar,'https://avatars.githubusercontent.com/u/101');
 const { sessionId, participantId } = joined[0].payload;
 assert.equal(joined[1].payload.sessionId,sessionId);
 assert.notEqual(sessionId,legacy.payload.sessionId);
 const unshared = await send(guest,'file.open',{ sessionId,ownerId:participantId,fileId:'example' });
 assert.equal(unshared.type,'error');
 assert.deepEqual((unshared.payload as { code?:string }).code,'FILE_NOT_SHARED');
 const forbiddenInvite = await send(host,'session.refreshInvite',{ sessionId });
 assert.equal(forbiddenInvite.type,'error');
 for (const [owner, viewer, detail] of [[host,guest,joined[0]],[guest,host,joined[1]]] as const) {
  const scopeId = randomUUID(), fileId = randomUUID(), generation = randomUUID();
  const ownerId = detail.payload.participantId;
  assert.equal((await send(owner,'scope.set',{ sessionId,scopeId,rules:defaultSharingRules })).type,'scope.ready');
  const file = { sessionId,ownerId,scopeId,fileId,generation,relativePath:'safe.ts',languageId:'typescript',revision:1,content:'// synthetic' };
  assert.equal((await send(owner,'file.share',file)).type,'file.available');
  assert.equal((await send(viewer,'file.open',{ sessionId,ownerId,fileId })).type,'document.snapshot');
 }
 assert.equal((await send(host,'session.end',{ sessionId })).type,'session.ended');
 const inviteHost = await connect(hostToken), inviteGuest = await connect(guestToken);
 const inviteSession = await send(inviteHost,'session.create',{ displayName: 'Forged host', quickJoin: true });
 assert.equal(inviteSession.type,'session.created');
 if (inviteSession.type !== 'session.created') { throw new Error('Invite was not created.'); }
 const hostNotice = event(inviteHost);
 const admission = await send(inviteGuest,'session.join',{ inviteCode: inviteSession.payload.inviteCode, displayName: 'Forged guest' });
 assert.ok(admission.type === 'session.admitted');
 assert.equal(admission.payload.peerName,'VerifiedHost');
 assert.equal(admission.payload.peerAvatar,'https://avatars.githubusercontent.com/u/101');
 const peerJoined = await hostNotice;
 assert.ok(peerJoined.type === 'session.peerJoined');
 assert.equal(peerJoined.payload.peerName,'VerifiedGuest');
 assert.equal(peerJoined.payload.peerAvatar,'https://avatars.githubusercontent.com/u/102');
 assert.equal(await ready(await connect(hostToken)),'unavailable');
 assert.equal(await guest.timeout(2000).emitWithAck('pairbridge:identityRefresh',hostToken),false);
});
