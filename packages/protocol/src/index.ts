import { z } from 'zod';
import { isTextContent, sharingRulesSchema } from './sharingRules';
export * from './sharingRules';

export const PROTOCOL_VERSION = 2;
export const MAX_DOCUMENT_BYTES = 256 * 1024;
// Bound aggregate full-snapshot memory while allowing independently selected files.
export const MAX_SHARED_FILES_PER_OWNER = 10;
export const MAX_SUBSCRIPTIONS_PER_VIEWER = 10;
export const INVITE_TTL_MS = 10 * 60 * 1000;
export const MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const REQUESTS_PER_WINDOW = 50;
export const REQUEST_WINDOW_MS = 5000;

export const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const displayNameSchema = z.string().min(1).max(80).refine(value => value.trim().length > 0);
const revisionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const relativePathSchema = z.string().min(1).max(1024).refine(path =>
	!/[\\:\u0000-\u001f\u007f]/.test(path)
	&& path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..'),
	'Expected a normalized relative path'
);

export const errorCodeSchema = z.enum([
	'INVALID_MESSAGE',
	'UNSUPPORTED_PROTOCOL_VERSION',
	'SESSION_NOT_FOUND',
	'APPROVAL_REQUIRED',
	'JOIN_REJECTED',
	'NOT_AUTHORIZED',
	'FILE_NOT_SHARED',
	'FILE_NOT_FOUND',
	'PAYLOAD_TOO_LARGE',
	'REVISION_MISMATCH',
	'SESSION_ENDED',
	'INTERNAL_ERROR',
	'ALREADY_IN_SESSION',
	'SESSION_FULL',
	'REQUEST_NOT_FOUND'
,	'SCOPE_REQUIRED', 'SCOPE_CHANGED', 'EXCLUDED_FILE', 'UNSUPPORTED_FILE', 'RATE_LIMITED'
]);
export const protocolErrorSchema = z.strictObject({
	code: errorCodeSchema,
	message: z.string().min(1).max(256)
});
export type ProtocolError = z.infer<typeof protocolErrorSchema>;
export type ErrorCode = z.infer<typeof errorCodeSchema>;

const envelope = {
	protocolVersion: z.literal(PROTOCOL_VERSION),
	requestId: idSchema
};
const session = { sessionId: idSchema };
const resource = { ...session, ownerId: idSchema, fileId: idSchema };
const decision = { ...session, joinRequestId: idSchema };
export const quickInviteSchema = z.string().regex(/^\d{6}$/);
const resumeCodeSchema = z.string().regex(/^[a-f0-9]{32}$/);
const peerProfile = { peerId: idSchema, peerName: displayNameSchema,
 peerAvatar: z.string().regex(/^https:\/\/avatars\.githubusercontent\.com\/u\/\d{1,24}$/).optional() };
const membership = { ...session, participantId: idSchema, hostId: idSchema };

export const documentSnapshotSchema = z.strictObject({
	...envelope,
	type: z.literal('document.snapshot'),
	payload: z.strictObject({
		...resource,
		generation: idSchema,
		scopeId: idSchema,
		revision: revisionSchema,
		relativePath: relativePathSchema,
		languageId: z.string().min(1).max(80),
		content: z.string().refine(isTextContent, 'Only text content is supported').refine(content => new TextEncoder().encode(content).byteLength <= MAX_DOCUMENT_BYTES,
			'Snapshot exceeds the content byte limit')
	})
});

// File availability contains metadata only; content is sent only after opening/subscribing.
export const sharedFileSchema = documentSnapshotSchema.shape.payload.omit({ content: true, revision: true });
export type SharedFile = z.infer<typeof sharedFileSchema>;
export function sharedFileKey(file: Pick<SharedFile, 'ownerId' | 'fileId'>): string {
	return `${file.ownerId}/${file.fileId}`;
}
const fileLifecycle = { ...resource, generation: idSchema };
const fileAvailableSchema = z.strictObject({ ...envelope, type: z.literal('file.available'), payload: sharedFileSchema });
const fileUnsharedSchema = z.strictObject({ ...envelope, type: z.literal('file.unshared'), payload: z.strictObject({
	...fileLifecycle, reason: z.enum(['stopped', 'replaced', 'owner-left'])
}) });
const syncAckSchema = z.strictObject({ ...envelope, type: z.literal('sync.ack'), payload: z.strictObject({ ...fileLifecycle, revision: revisionSchema }) });

// Bounded metadata pages; no file contents are included in the shared tree.
export const MAX_TREE_PAGE_ENTRIES = 100;
export const MAX_CATALOG_ENTRIES = 10000;
export const sharedScopeSchema = z.strictObject({ ...session, ownerId: idSchema, scopeId: idSchema,
 label: z.string().min(1).max(128), ownerName: displayNameSchema });
export type SharedScope = z.infer<typeof sharedScopeSchema>;
export const treeEntrySchema = z.strictObject({ fileId: idSchema, generation: idSchema,
 relativePath: relativePathSchema, kind: z.enum(['directory', 'file']) });
export type TreeEntry = z.infer<typeof treeEntrySchema>;
const treeQuerySchema = z.strictObject({ kind: z.literal('tree'), directoryId: idSchema,
 cursor: z.number().int().min(0).max(MAX_CATALOG_ENTRIES) });
const readQuerySchema = z.strictObject({ kind: z.literal('read'), fileId: idSchema, generation: idSchema });
export const sourceQuerySchema = z.discriminatedUnion('kind', [treeQuerySchema, readQuerySchema]);
export type SourceQuery = z.infer<typeof sourceQuerySchema>;
export const treePageSchema = z.strictObject({ ...session, ownerId: idSchema, scopeId: idSchema,
 directoryId: idSchema, cursor: z.number().int().min(0).max(MAX_CATALOG_ENTRIES),
 entries: z.array(treeEntrySchema).max(MAX_TREE_PAGE_ENTRIES),
 nextCursor: z.number().int().positive().max(MAX_CATALOG_ENTRIES).optional() });
export type TreePage = z.infer<typeof treePageSchema>;
const sourceResultSchema = z.discriminatedUnion('kind', [
 z.strictObject({ kind: z.literal('tree'), page: treePageSchema }),
 z.strictObject({ kind: z.literal('read'), snapshot: documentSnapshotSchema.shape.payload }),
 z.strictObject({ kind: z.literal('error'), error: protocolErrorSchema })
]);
export type SourceResult = z.infer<typeof sourceResultSchema>;
const sourceScope = { ...session, ownerId: idSchema, scopeId: idSchema };
const assistantPurpose = { purpose: z.literal('assistant').optional() };
const assistantGrant = { ...sourceScope, grantId: idSchema.nullable(), viewerId: idSchema.nullable() };

const treeChangedSchema = z.strictObject({ ...envelope, type: z.literal('tree.changed'), payload: z.strictObject({ ...sourceScope, invalidated: z.array(idSchema).max(MAX_CATALOG_ENTRIES).optional() }) });
const relocationPayload = z.strictObject({ ...sourceScope, previous: sharedFileSchema, replacement: sharedFileSchema, onDemand: z.boolean() });
export const clientMessageSchema = z.discriminatedUnion('type', [
 z.strictObject({ ...envelope, type: z.literal('assistant.grant'), payload: z.strictObject(assistantGrant) }),
 treeChangedSchema, z.strictObject({ ...envelope, type: z.literal('file.relocate'), payload: relocationPayload }),
 z.strictObject({ ...envelope, type: z.literal('tree.list'), payload: z.strictObject({ ...sourceScope, ...assistantPurpose, directoryId: idSchema, cursor: z.number().int().min(0).max(MAX_CATALOG_ENTRIES) }) }),
 z.strictObject({ ...envelope, type: z.literal('file.read'), payload: z.strictObject({ ...sourceScope, ...assistantPurpose, fileId: idSchema, generation: idSchema }) }),
 z.strictObject({ ...envelope, type: z.literal('source.result'), payload: z.strictObject({ ...session, scopeId: idSchema, result: sourceResultSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('scope.set'), payload: z.strictObject({ ...session, scopeId: idSchema, rules: sharingRulesSchema, browse: z.boolean().optional(), label: z.string().min(1).max(128).optional() }) }),
	z.strictObject({ ...envelope, type: z.literal('scope.clear'), payload: z.strictObject(session) }),
	z.strictObject({ ...envelope, type: z.literal('session.refreshInvite'), payload: z.strictObject(session) }),
	z.strictObject({ ...envelope, type: z.literal('file.share'), payload: documentSnapshotSchema.shape.payload }),
	z.strictObject({ ...envelope, type: z.literal('file.unshare'), payload: z.strictObject(fileLifecycle) }),
	z.strictObject({ ...envelope, type: z.literal('session.create'), payload: z.strictObject({ displayName: displayNameSchema, quickJoin: z.literal(true).optional() }) }),
 z.strictObject({ ...envelope, type: z.literal('session.join'), payload: z.strictObject({
  inviteCode: z.union([quickInviteSchema, resumeCodeSchema]), displayName: displayNameSchema
 }) }),
	z.strictObject({ ...envelope, type: z.literal('session.joinRequest'), payload: z.strictObject({ inviteCode: idSchema, displayName: displayNameSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.approve'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.reject'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.leave'), payload: z.strictObject(session) }),
	z.strictObject({ ...envelope, type: z.literal('session.end'), payload: z.strictObject(session) }),
	z.strictObject({ ...envelope, type: z.literal('session.revoke'), payload: z.strictObject({ ...session, participantId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('file.open'), payload: z.strictObject(resource) }),
	z.strictObject({ ...envelope, type: z.literal('file.subscribe'), payload: z.strictObject(resource) }),
	z.strictObject({ ...envelope, type: z.literal('file.unsubscribe'), payload: z.strictObject(resource) }),
	z.strictObject({ ...envelope, type: z.literal('sync.ack'), payload: z.strictObject({ ...resource, generation: idSchema, revision: revisionSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('sync.resync'), payload: z.strictObject(resource) }),
	documentSnapshotSchema
]);

export const PAIRBRIDGE_HOSTED_RELAY = 'https://pairbridge-relay.onrender.com';
export function isUuid(input: unknown): input is string {
 return typeof input === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input);
}

export const serverMessageSchema = z.discriminatedUnion('type', [
 z.strictObject({ ...envelope, type: z.literal('session.connected'), payload: z.strictObject({
  ...membership, ...peerProfile
 }) }),
 treeChangedSchema, z.strictObject({ ...envelope, type: z.literal('file.relocated'), payload: relocationPayload }),
 z.strictObject({ ...envelope, type: z.literal('scope.available'), payload: sharedScopeSchema }),
 z.strictObject({ ...envelope, type: z.literal('scope.unavailable'), payload: z.strictObject(sourceScope) }),
 z.strictObject({ ...envelope, type: z.literal('tree.entries'), payload: treePageSchema }),
 z.strictObject({ ...envelope, type: z.literal('source.request'), payload: z.strictObject({ ...sourceScope, query: sourceQuerySchema, grantId: idSchema.optional() }) }),
 z.strictObject({ ...envelope, type: z.literal('assistant.grantChanged'), payload: z.strictObject(assistantGrant) }),
 z.strictObject({ ...envelope, type: z.literal('source.accepted'), payload: z.strictObject(session) }),
 z.strictObject({ ...envelope, type: z.literal('source.release'), payload: z.strictObject({ ...sourceScope, fileId: idSchema, generation: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('scope.ready'), payload: z.strictObject({ ...session, ownerId: idSchema, scopeId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('scope.cleared'), payload: z.strictObject({ ...session, ownerId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.inviteUpdated'), payload: z.strictObject({ ...session, inviteCode: idSchema }) }),
	fileAvailableSchema, fileUnsharedSchema, syncAckSchema,
	z.strictObject({ ...envelope, type: z.literal('file.unsubscribed'), payload: z.strictObject(resource) }),
	z.strictObject({ ...envelope, type: z.literal('session.joinCancelled'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.approved'), payload: z.strictObject({ ...decision, participantId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.requestRejected'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.left'), payload: z.strictObject({ ...session, participantId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.created'), payload: z.strictObject({ ...membership, inviteCode: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.joinPending'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.approvalRequested'), payload: z.strictObject({ ...decision, displayName: displayNameSchema }) }),
 z.strictObject({ ...envelope, type: z.literal('session.admitted'), payload: z.strictObject({
  ...membership, ...peerProfile, resumeCode: resumeCodeSchema,
  scopes: z.array(sharedScopeSchema).max(1), files: z.array(sharedFileSchema).max(MAX_SHARED_FILES_PER_OWNER)
 }) }),
 z.strictObject({ ...envelope, type: z.literal('session.peerJoined'), payload: z.strictObject({ ...session, ...peerProfile }) }),
	z.strictObject({ ...envelope, type: z.literal('session.joined'), payload: z.strictObject(membership) }),
	z.strictObject({ ...envelope, type: z.literal('session.rejected'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.ended'), payload: z.strictObject(session) }),
	z.strictObject({ ...envelope, type: z.literal('session.revoked'), payload: z.strictObject({ ...session, participantId: idSchema }) }),
	documentSnapshotSchema,
	z.strictObject({ ...envelope, type: z.literal('error'), payload: protocolErrorSchema })
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type DocumentSnapshot = z.infer<typeof documentSnapshotSchema>;
export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: ProtocolError };

function parseMessage<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
	const result = schema.safeParse(input);
	if (result.success) {
		return { ok: true, value: result.data };
	}
	// Do not return Zod diagnostics or echo potentially sensitive input to a peer.
	const unsupportedVersion = typeof input === 'object' && input !== null
		&& 'protocolVersion' in input && typeof input.protocolVersion === 'number'
		&& input.protocolVersion !== PROTOCOL_VERSION;
	return {
		ok: false,
		error: unsupportedVersion
			? { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'Unsupported PairBridge protocol version.' }
			: { code: 'INVALID_MESSAGE', message: 'Message does not match PairBridge protocol v2.' }
	};
}

export function parseClientMessage(input: unknown): ParseResult<ClientMessage> {
	return parseMessage(clientMessageSchema, input);
}

export function parseServerMessage(input: unknown): ParseResult<ServerMessage> {
	return parseMessage(serverMessageSchema, input);
}

export const assistantAskSchema = z.strictObject({
 sessionId: idSchema,
 question: z.string().trim().min(1).max(1500),
 attachment: z.strictObject({ name: relativePathSchema, content: z.string().min(1).max(8192) }).optional()
});
export const assistantStatusSchema = z.strictObject({ supported: z.boolean(), enabled: z.boolean(), granted: z.boolean() });
export const assistantReplySchema = z.discriminatedUnion('ok', [
 z.strictObject({ ok: z.literal(false), message: z.string().max(200) }),
 z.strictObject({ ok: z.literal(true), answer: z.string().max(4000), references: z.array(z.strictObject({
  file: sharedFileSchema, line: z.number().int().positive()
 })).max(6) })
]);
export type AssistantReply = z.infer<typeof assistantReplySchema>;

export { hasLikelyCredential } from './assistantPolicy';
