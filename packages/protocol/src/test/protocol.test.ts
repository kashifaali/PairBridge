import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	clientMessageSchema, serverMessageSchema, documentSnapshotSchema,
	parseClientMessage, parseServerMessage, relativePathSchema,
	MAX_DOCUMENT_BYTES, defaultSharingRules, type ClientMessage, type ServerMessage
} from '../index';

const envelope = { protocolVersion: 2 as const, requestId: 'request_1' };
const session = { sessionId: 'session_1' };
const resource = { ...session, ownerId: 'participant_guest', fileId: 'file_1' };
const decision = { ...session, joinRequestId: 'join_1' };
const membership = { ...session, participantId: 'participant_guest', hostId: 'participant_host' };
const snapshot = {
	...envelope, type: 'document.snapshot' as const,
	payload: { ...resource, scopeId: 'test_scope', generation: 'generation_1', revision: 1, relativePath: 'src/StatusBadge.tsx', languageId: 'typescriptreact', content: 'export const status = <span>Ready</span>;\n' }
};
const clientSamples: ClientMessage[] = [
 { ...envelope, type: 'scope.set', payload: { ...session, scopeId: 'test_scope', rules: defaultSharingRules } },
 { ...envelope, type: 'scope.clear', payload: session },
 { ...envelope, type: 'session.refreshInvite', payload: session },
	{ ...envelope, type: 'file.share', payload: snapshot.payload },
	{ ...envelope, type: 'file.unshare', payload: { ...resource, generation: 'generation_1' } },
	{ ...envelope, type: 'session.create', payload: { displayName: 'Kashif' } },
	{ ...envelope, type: 'session.joinRequest', payload: { inviteCode: 'invite_1', displayName: 'Teammate' } },
	{ ...envelope, type: 'session.approve', payload: decision },
	{ ...envelope, type: 'session.reject', payload: decision },
	{ ...envelope, type: 'session.leave', payload: session },
	{ ...envelope, type: 'session.end', payload: session },
	{ ...envelope, type: 'session.revoke', payload: { ...session, participantId: 'participant_guest' } },
	{ ...envelope, type: 'file.open', payload: resource },
	{ ...envelope, type: 'file.subscribe', payload: resource },
	{ ...envelope, type: 'file.unsubscribe', payload: resource },
	{ ...envelope, type: 'sync.ack', payload: { ...resource, generation: 'generation_1', revision: 2 } },
	{ ...envelope, type: 'sync.resync', payload: resource },
	snapshot
];
const serverSamples: ServerMessage[] = [
 { ...envelope, type: 'scope.ready', payload: { ...session, ownerId: resource.ownerId, scopeId: 'test_scope' } },
 { ...envelope, type: 'scope.cleared', payload: { ...session, ownerId: resource.ownerId } },
 { ...envelope, type: 'session.inviteUpdated', payload: { ...session, inviteCode: 'new_invite' } },
	{ ...envelope, type: 'file.available', payload: { ...resource, scopeId: 'test_scope', generation: 'generation_1', relativePath: 'src/demo.ts', languageId: 'typescript' } },
	{ ...envelope, type: 'file.unshared', payload: { ...resource, generation: 'generation_1', reason: 'stopped' } },
	{ ...envelope, type: 'file.unsubscribed', payload: resource },
	{ ...envelope, type: 'sync.ack', payload: { ...resource, generation: 'generation_1', revision: 1 } },
	{ ...envelope, type: 'session.approved', payload: { ...decision, participantId: 'participant_guest' } },
	{ ...envelope, type: 'session.requestRejected', payload: decision },
	{ ...envelope, type: 'session.joinCancelled', payload: decision },
	{ ...envelope, type: 'session.left', payload: { ...session, participantId: 'participant_guest' } },
	{ ...envelope, type: 'session.created', payload: { ...membership, participantId: 'participant_host', inviteCode: 'invite_1' } },
	{ ...envelope, type: 'session.joinPending', payload: decision },
	{ ...envelope, type: 'session.approvalRequested', payload: { ...decision, displayName: 'Teammate' } },
	{ ...envelope, type: 'session.joined', payload: membership },
	{ ...envelope, type: 'session.rejected', payload: decision },
	{ ...envelope, type: 'session.ended', payload: session },
	{ ...envelope, type: 'session.revoked', payload: { ...session, participantId: 'participant_guest' } },
	snapshot,
	{ ...envelope, type: 'error', payload: { code: 'APPROVAL_REQUIRED', message: 'Approval is required.' } }
];

for (const [direction, schema, samples, parse] of [
	['client', clientMessageSchema, clientSamples, parseClientMessage],
	['server', serverMessageSchema, serverSamples, parseServerMessage]
] as const) {
	for (const sample of samples) {
		test(`${direction} ${sample.type}: round trips JSON and rejects unknown or missing fields`, () => {
			const wire = JSON.parse(JSON.stringify(sample));
			assert.deepEqual(parse(wire), { ok: true, value: sample });
			assert.equal(schema.safeParse({ ...sample, role: 'host' }).success, false);
			assert.equal(schema.safeParse({ ...sample, payload: { ...sample.payload, role: 'host' } }).success, false);
			for (const key of Object.keys(wire)) {
				const incomplete = structuredClone(wire);
				delete incomplete[key];
				assert.equal(schema.safeParse(incomplete).success, false, `missing envelope ${key}`);
			}
			for (const key of Object.keys(wire.payload)) {
				const incomplete = structuredClone(wire);
				delete incomplete.payload[key];
				assert.equal(schema.safeParse(incomplete).success, false, `missing payload ${key}`);
			}
		});
	}
}

test('invalid primitives, unknown types, wrong directions and versions are rejected without throwing', () => {
	for (const input of [null, undefined, 42, [], 'raw JSON', {}, { ...envelope, type: 'unknown', payload: {} }]) {
		assert.equal(parseClientMessage(input).ok, false);
		assert.equal(parseServerMessage(input).ok, false);
	}
	assert.equal(parseClientMessage({ ...envelope, type: 'session.created', payload: { ...membership, inviteCode: 'invite_1' } }).ok, false);
	assert.equal(parseServerMessage({ ...envelope, type: 'session.create', payload: { displayName: 'Host' } }).ok, false);
	assert.deepEqual(parseClientMessage({ ...{ ...envelope, type: 'session.create', payload: { displayName: 'Host' } }, protocolVersion: 3 }), {
		ok: false, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'Unsupported PairBridge protocol version.' }
	});
	assert.equal(parseClientMessage({ ...{ ...envelope, type: 'session.create', payload: { displayName: 'Host' } }, protocolVersion: '1' }).ok, false);
});

test('safe errors never include the input contents or validation diagnostics', () => {
	const secret = 'private source content';
	const result = parseClientMessage({ ...{ ...envelope, type: 'session.create', payload: { displayName: 'Host' } }, payload: { displayName: secret, role: 'host' } });
	assert.deepEqual(result, { ok: false, error: { code: 'INVALID_MESSAGE', message: 'Message does not match PairBridge protocol v2.' } });
	assert.equal(JSON.stringify(result).includes(secret), false);
	assert.equal(parseServerMessage({ ...envelope, type: 'error', payload: { code: 'WHATEVER', message: 'x' } }).ok, false);
});

test('snapshots can come from either participant, with independent owner and host identities', () => {
	for (const ownerId of ['participant_host', 'participant_guest']) {
		const message = { ...snapshot, payload: { ...snapshot.payload, ownerId } };
		assert.equal(parseClientMessage(message).ok, true);
		assert.equal(parseServerMessage(message).ok, true);
	}
	assert.equal(parseClientMessage({ ...snapshot, payload: { ...snapshot.payload, hostId: 'participant_host' } }).ok, false);
});

test('document identity, lifecycle and revisions reject malformed values', () => {
	for (const key of ['sessionId', 'ownerId', 'fileId', 'generation']) {
		for (const value of ['', '/local/path', ' ', 123, 'x'.repeat(129)]) {
			assert.equal(documentSnapshotSchema.safeParse({ ...snapshot, payload: { ...snapshot.payload, [key]: value } }).success, false);
		}
	}
	for (const revision of [0, -1, 1.5, '2', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
		assert.equal(documentSnapshotSchema.safeParse({ ...snapshot, payload: { ...snapshot.payload, revision } }).success, false);
	}
});

test('relative paths reject traversal, absolute paths, backslashes and control characters', () => {
	for (const path of ['/etc/passwd', '../secret', 'src/../secret', './file.ts', 'C:/secret', 'src\\file.ts', 'src//file.ts', 'src/', 'file\0.ts', 'file\n.ts']) {
		assert.equal(relativePathSchema.safeParse(path).success, false, path);
	}
	for (const path of ['src/StatusBadge.tsx', 'README.md', 'folder with spaces/سلام.ts']) {
		assert.equal(relativePathSchema.safeParse(path).success, true, path);
	}
});

test('empty/unsaved text is allowed; snapshot size is bounded by UTF-8 bytes', () => {
	for (const content of ['', 'unsaved text\n', 'a'.repeat(MAX_DOCUMENT_BYTES)]) {
		assert.equal(documentSnapshotSchema.safeParse({ ...snapshot, payload: { ...snapshot.payload, content } }).success, true);
	}
	for (const content of ['a'.repeat(MAX_DOCUMENT_BYTES + 1), '😀'.repeat(MAX_DOCUMENT_BYTES / 4 + 1)]) {
		assert.equal(documentSnapshotSchema.safeParse({ ...snapshot, payload: { ...snapshot.payload, content } }).success, false);
	}
});

test('blank names, empty correlation IDs and untyped errors are rejected', () => {
	assert.equal(parseClientMessage({ ...{ ...envelope, type: 'session.create', payload: { displayName: 'Host' } }, requestId: '' }).ok, false);
	assert.equal(parseClientMessage({ ...{ ...envelope, type: 'session.create', payload: { displayName: 'Host' } }, payload: { displayName: '   ' } }).ok, false);
	assert.equal(parseServerMessage({ ...envelope, type: 'error', payload: { code: 'INVALID_MESSAGE', message: '' } }).ok, false);
});
