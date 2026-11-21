import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MAX_SHARED_FILES_PER_OWNER } from '@pairbridge/protocol';
import type { SessionState } from '../sessionClient';
import { availableSessionActions, actionContext, sessionActions } from '../sessionActions';

const populated = { owned: 3, available: 3, pendingRequests: 1, shareableEditor: true, remoteEditor: true };
const host: SessionState = { kind: 'host', sessionId: 'session', participantId: 'host', inviteCode: 'invite' };
const guest: SessionState = { kind: 'member', sessionId: 'session', participantId: 'guest', hostId: 'host' };
const actions = (state: SessionState, files: Parameters<typeof availableSessionActions>[1] = populated) => [...availableSessionActions(state, files)].sort();

test('idle shows start/join only, even when old resource flags are populated', () => {
	assert.deepEqual(actions({ kind: 'idle' }), ['joinSession', 'sessionStatus', 'startSession']);
});
test('pending exposes cancellation without host/member actions', () => {
	assert.deepEqual(actions({ kind: 'pending', sessionId: 'session', joinRequestId: 'request' }), ['cancelJoin', 'sessionStatus']);
});
test('host has host actions and file actions, without start/join/leave', () => {
	assert.deepEqual(actions(host), ['configureSharing', 'copyInviteCode', 'endSession', 'openSharedFile', 'refreshInvite', 'resyncSharedFile', 'reviewJoinRequests', 'sessionStatus', 'shareCurrentFile', 'shareFiles', 'stopSharing']);
});
test('approved guest has the same file actions but cannot copy invites or end sessions', () => {
	assert.deepEqual(actions(guest), ['configureSharing', 'leaveSession', 'openSharedFile', 'resyncSharedFile', 'sessionStatus', 'shareCurrentFile', 'shareFiles', 'stopSharing']);
});
test('a received editor cannot be re-shared; selecting local files remains possible', () => {
	const available = actions(guest, { ...populated, shareableEditor: false });
	assert.ok(!available.includes('shareCurrentFile')); assert.ok(available.includes('shareFiles')); assert.ok(available.includes('resyncSharedFile'));
});
test('empty catalogues and absent editors remove unavailable file actions', () => {
	assert.deepEqual(actions(host, { owned: 0, available: 0, pendingRequests: 0, shareableEditor: false, remoteEditor: false }), ['configureSharing', 'copyInviteCode', 'endSession', 'refreshInvite', 'sessionStatus', 'shareFiles']);
});
test('full owner capacity permits stopping/opening files but disables adding more', () => {
	const available = actions(guest, { ...populated, owned: MAX_SHARED_FILES_PER_OWNER });
	assert.ok(!available.includes('shareFiles')); assert.ok(!available.includes('shareCurrentFile'));
	assert.ok(available.includes('stopSharing')); assert.ok(available.includes('openSharedFile'));
});
test('manifest palette visibility and enablement are wired to every action context', () => {
	const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'));
	assert.ok(manifest.activationEvents.includes('onStartupFinished'));
	for (const action of sessionActions) {
		const id = `pairbridge.${action}`;
		const command = manifest.contributes.commands.find((item: { command: string }) => item.command === id);
		const menu = manifest.contributes.menus.commandPalette.find((item: { command: string }) => item.command === id);
		assert.ok(command?.enablement.includes(actionContext(action)), id);
		assert.ok(command?.enablement.includes('!pairbridge.busy'), id);
		assert.ok(menu?.when.includes(actionContext(action)), id);
	}
});

test('PB-12 reconnect is offered only for an explicitly recoverable idle session', () => {
 assert.ok(actions({kind:'idle',reason:'disconnected'}, {...populated,reconnectable:true}).includes('reconnectSession'));
 assert.ok(!actions(guest,{...populated,reconnectable:true}).includes('reconnectSession'));
});
test('PB-13 revoke is offered only to a host with an approved participant', () => {
 assert.ok(actions(host,{...populated,participant:true}).includes('revokeParticipant'));
 assert.ok(!actions(guest,{...populated,participant:true}).includes('revokeParticipant'));
 assert.ok(!actions(host).includes('revokeParticipant'));
});
