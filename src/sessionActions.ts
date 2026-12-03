import type { SessionState } from './sessionClient';
import { MAX_SHARED_FILES_PER_OWNER } from '@pairbridge/protocol';

export const sessionActions = ['startSession', 'joinSession', 'cancelJoin', 'copyInviteCode', 'reviewJoinRequests',
	'reconnectSession', 'revokeParticipant', 'leaveSession', 'endSession', 'shareCurrentFile', 'shareFiles', 'configureSharing', 'refreshInvite', 'openSharedFile', 'stopSharing', 'resyncSharedFile', 'sessionStatus'] as const;
export type SessionAction = typeof sessionActions[number];
export function actionContext(action: SessionAction): string { return `pairbridge.can${action[0].toUpperCase()}${action.slice(1)}`; }

export function availableSessionActions(state: SessionState, files: {
	owned: number; available: number; pendingRequests: number; shareableEditor: boolean; remoteEditor: boolean; reconnectable?: boolean; participant?: boolean;
}): Set<SessionAction> {
	const actions = new Set<SessionAction>(['sessionStatus']);
	if (state.kind === 'idle') { actions.add('startSession'); actions.add('joinSession'); if (files.reconnectable) { actions.add('reconnectSession'); } return actions; }
	if (state.kind === 'pending') { actions.add('cancelJoin'); return actions; }
	if (state.kind === 'host') {
		if (state.inviteCode) { actions.add('copyInviteCode'); }
  if ((state.inviteCode || state.quickJoin) && (!state.quickJoin || !files.participant)) { actions.add('refreshInvite'); }
  actions.add('endSession'); if (files.participant) { actions.add('revokeParticipant'); }
		if (files.pendingRequests) { actions.add('reviewJoinRequests'); }
	} else { actions.add('leaveSession'); }
	actions.add('configureSharing');
	if (files.owned < MAX_SHARED_FILES_PER_OWNER) {
		actions.add('shareFiles');
		if (files.shareableEditor) { actions.add('shareCurrentFile'); }
	}
	if (files.owned) { actions.add('stopSharing'); }
	if (files.available) { actions.add('openSharedFile'); }
	if (files.remoteEditor) { actions.add('resyncSharedFile'); }
	return actions;
}
