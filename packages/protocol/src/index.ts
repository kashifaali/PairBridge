import { z } from 'zod';

export const PROTOCOL_VERSION = 1;
export const MAX_DOCUMENT_BYTES = 256 * 1024;
// Bound aggregate full-snapshot memory while allowing independently selected files.
export const MAX_SHARED_FILES_PER_OWNER = 10;

const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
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
const membership = { ...session, participantId: idSchema, hostId: idSchema };

export const documentSnapshotSchema = z.strictObject({
	...envelope,
	type: z.literal('document.snapshot'),
	payload: z.strictObject({
		...resource,
		generation: idSchema,
		revision: revisionSchema,
		relativePath: relativePathSchema,
		languageId: z.string().min(1).max(80),
		content: z.string().refine(content => new TextEncoder().encode(content).byteLength <= MAX_DOCUMENT_BYTES,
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

export const clientMessageSchema = z.discriminatedUnion('type', [
	z.strictObject({ ...envelope, type: z.literal('file.share'), payload: documentSnapshotSchema.shape.payload }),
	z.strictObject({ ...envelope, type: z.literal('file.unshare'), payload: z.strictObject(fileLifecycle) }),
	z.strictObject({ ...envelope, type: z.literal('session.create'), payload: z.strictObject({ displayName: displayNameSchema }) }),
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

export const serverMessageSchema = z.discriminatedUnion('type', [
	fileAvailableSchema, fileUnsharedSchema, syncAckSchema,
	z.strictObject({ ...envelope, type: z.literal('file.unsubscribed'), payload: z.strictObject(resource) }),
	z.strictObject({ ...envelope, type: z.literal('session.joinCancelled'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.approved'), payload: z.strictObject({ ...decision, participantId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.requestRejected'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.left'), payload: z.strictObject({ ...session, participantId: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.created'), payload: z.strictObject({ ...membership, inviteCode: idSchema }) }),
	z.strictObject({ ...envelope, type: z.literal('session.joinPending'), payload: z.strictObject(decision) }),
	z.strictObject({ ...envelope, type: z.literal('session.approvalRequested'), payload: z.strictObject({ ...decision, displayName: displayNameSchema }) }),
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
			: { code: 'INVALID_MESSAGE', message: 'Message does not match PairBridge protocol v1.' }
	};
}

export function parseClientMessage(input: unknown): ParseResult<ClientMessage> {
	return parseMessage(clientMessageSchema, input);
}

export function parseServerMessage(input: unknown): ParseResult<ServerMessage> {
	return parseMessage(serverMessageSchema, input);
}
