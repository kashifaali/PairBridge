import type { ClientMessage, ServerMessage } from '@pairbridge/protocol';

const replies: Record<ClientMessage['type'], ServerMessage['type']> = {
 'session.join': 'session.admitted', 'session.create': 'session.created', 'session.joinRequest': 'session.joinPending',
 'session.approve': 'session.approved', 'session.reject': 'session.requestRejected',
 'session.leave': 'session.left', 'session.end': 'session.ended', 'session.revoke': 'session.revoked',
 'session.refreshInvite': 'session.inviteUpdated', 'scope.set': 'scope.ready', 'scope.clear': 'scope.cleared',
 'file.share': 'file.available', 'file.unshare': 'file.unshared', 'file.open': 'document.snapshot',
 'file.subscribe': 'document.snapshot', 'file.unsubscribe': 'file.unsubscribed',
 'file.read': 'document.snapshot', 'tree.list': 'tree.entries', 'tree.changed': 'tree.changed',
 'assistant.grant': 'assistant.grantChanged', 'file.relocate': 'file.relocated', 'source.result': 'source.accepted',
 'document.snapshot': 'sync.ack', 'sync.resync': 'document.snapshot', 'sync.ack': 'sync.ack'
};
// An acknowledgement must describe this operation, not just reuse its request ID.
export function matchesReply(request: ClientMessage, response: ServerMessage): boolean {
 if (response.requestId !== request.requestId) { return false; }
 if (response.type === 'error') { return true; }
 if (response.type !== replies[request.type]) { return false; }
 const sent = request.payload as unknown as Record<string, unknown>;
 const received = response.payload as unknown as Record<string, unknown>;
 for (const key of ['sessionId', 'ownerId', 'scopeId', 'fileId', 'generation', 'joinRequestId', 'participantId', 'directoryId', 'cursor', 'grantId', 'viewerId', 'relativePath', 'languageId']) {
  if (key in sent && key in received && sent[key] !== received[key]) { return false; }
 }
 if (request.type === 'document.snapshot' && response.type === 'sync.ack' && response.payload.revision < request.payload.revision) { return false; }
 return true;
}
