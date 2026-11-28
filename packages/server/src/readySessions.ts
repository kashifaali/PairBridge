import type { Server, Socket } from 'socket.io';
import { isUuid } from '@pairbridge/protocol';
import type { SessionManager } from './sessionManager';
import type { IdentityService, VerifiedIdentity } from './identity';

interface Waiting { socket: Socket; requestId: string }

export function registerReadySessions(io: Server, identity: IdentityService | undefined, sessions: SessionManager): void {
 const waiting = new Map<string, Waiting>();
 const creating = new Set<string>();
 let pendingVerifications = 0;
 const active = (socket: Socket): VerifiedIdentity | undefined => {
  const user = socket.data.identity as VerifiedIdentity | undefined;
  return user && user.expiresAt > Date.now() ? user : undefined;
 };
 io.use(async (socket, next) => {
  const token = socket.handshake.auth?.accessToken;
  if (token === undefined) { next(); return; } // Published invite clients use this path.
  if (!identity || pendingVerifications >= 20) { next(new Error('PAIRBRIDGE_AUTH_REQUIRED')); return; }
  pendingVerifications++;
  try { socket.data.identity = await identity.verify(token); next(); }
  catch { next(new Error('PAIRBRIDGE_AUTH_REQUIRED')); }
  finally { pendingVerifications--; }
 });
 io.on('connection', socket => {
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let readyBusy = false;
  let retryAfter = 0;
  const clearWaiting = () => {
   const user = socket.data.identity as VerifiedIdentity | undefined;
   if (user && waiting.get(user.userId)?.socket === socket) { waiting.delete(user.userId); }
  };
  const armExpiry = (user: VerifiedIdentity) => {
   clearTimeout(expiry);
   expiry = setTimeout(() => socket.disconnect(true), Math.max(0, user.expiresAt - Date.now()));
   expiry.unref();
  };
  if (socket.data.identity) { armExpiry(socket.data.identity); }
  socket.on('disconnect', () => { clearTimeout(expiry); clearWaiting(); });
  socket.on('pairbridge:identityRefresh', async (token: unknown, ack: unknown) => {
   const user = active(socket);
   if (typeof ack !== 'function' || !identity || !user || refreshing) { return; }
   refreshing = true;
   try {
    const refreshed = await identity.verify(token);
    if (!socket.connected || !active(socket) || refreshed.userId !== user.userId || refreshed.sessionId !== user.sessionId) {
     throw new Error('Sign-in changed.');
    }
    socket.data.identity = refreshed;
    armExpiry(refreshed);
    ack(true);
   } catch { ack(false); socket.disconnect(true); }
   finally { refreshing = false; }
  });
  socket.on('pairbridge:ready', async (requestId: unknown, ack: unknown) => {
   if (typeof ack !== 'function') { return; }
   const user = active(socket);
   if (!identity || !user || !isUuid(requestId)) { ack('unauthorized'); return; }
   if (readyBusy || creating.has(user.userId)) { ack('waiting'); return; }
   if (!sessions.isIdle(socket.id)) { ack('busy'); return; }
   if (Date.now() < retryAfter) { ack('rate_limited'); return; }
   retryAfter = Date.now() + 1000;
   readyBusy = true;
   try {
    const request = await identity.accepted(requestId);
    if (!request || ![request.requester_id, request.recipient_id].includes(user.userId)) { ack('unavailable'); return; }
    if (!socket.connected || !active(socket) || !sessions.isIdle(socket.id)) { ack('busy'); return; }
    const { requester_id: requester, recipient_id: recipient } = request;
    waiting.set(user.userId, { socket, requestId });
    const host = waiting.get(requester), guest = waiting.get(recipient);
    if (!host || !guest || host.requestId !== requestId || guest.requestId !== requestId) { ack('waiting'); return; }
    if (creating.has(requester) || creating.has(recipient)) { ack('waiting'); return; }
    const ready = (entry: Waiting, id: string) => entry.socket.connected && active(entry.socket)?.userId === id
      && waiting.get(id) === entry && sessions.isIdle(entry.socket.id);
    if (!ready(host, requester) || !ready(guest, recipient)) { ack('waiting'); return; }
    if (!sessions.reservePair(host.socket.id, guest.socket.id)) { ack('busy'); return; }
    creating.add(requester); creating.add(recipient);
    try {
     const names = await identity.claim(requestId, requester, recipient);
     if (!names || !ready(host, requester) || !ready(guest, recipient)) { ack('unavailable'); return; }
     sessions.startPair(requestId, host.socket.id, guest.socket.id, names);
     ack('started');
    } finally {
     creating.delete(requester); creating.delete(recipient);
     if (waiting.get(requester) === host) { waiting.delete(requester); }
     if (waiting.get(recipient) === guest) { waiting.delete(recipient); }
     sessions.releasePair(host.socket.id, guest.socket.id);
    }
   } catch { ack('unavailable'); }
   finally { readyBusy = false; }
  });
 });
}
