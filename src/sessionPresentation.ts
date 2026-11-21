import type { SessionState } from './sessionClient';
import type { SessionAction } from './sessionActions';
export const actionLabels: Record<SessionAction, string> = {
 startSession:'Start Session', joinSession:'Join Session', cancelJoin:'Cancel Join Request', copyInviteCode:'Copy Invite Code',
 reviewJoinRequests:'Review Join Requests', reconnectSession:'Reconnect and Request Approval', revokeParticipant:'Revoke Participant Access',
 leaveSession:'Leave Session', endSession:'End Session', shareCurrentFile:'Share Current File', shareFiles:'Share Files',
 configureSharing:'Select and Review Sharing Folder', refreshInvite:'Refresh Invite Code', openSharedFile:'Open Shared File',
 stopSharing:'Stop Sharing a File', resyncSharedFile:'Resync Shared File', sessionStatus:'Show Session Status'
};
export function sessionPresentation(state: SessionState, connecting = false): { title: string; detail: string; icon: string } {
 if (connecting) { return { title:'Connecting…', detail:'Connecting to the relay. No new access is granted before approval.', icon:'loading~spin' }; }
 if (state.kind === 'pending') { return { title:'Waiting for approval', detail:'Your request is pending. No file access yet. You can cancel below.', icon:'watch' }; }
 if (state.kind === 'host') { return { title:'Session active · Host', detail:'Invite a participant and review their request. Their files require their own folder review.', icon:'broadcast' }; }
 if (state.kind === 'member') { return { title:'Session active · Participant', detail:'Browse peer files read-only. Review your own folder to share back.', icon:'pass' }; }
 const terminal = {
  disconnected:['Disconnected · content unavailable','Reconnect with fresh approval. Host or relay restart requires a new session.','debug-disconnect'],
  revoked:['Access revoked','Sharing and subscriptions stopped in both directions. A fresh join needs host approval.','lock'],
  ended:['Session ended','The old invite and memberships are invalid. Start or join a new session.','circle-slash'],
  left:['You left the session','Your sharing and subscriptions stopped. Join again when you are ready.','sign-out'],
  rejected:['Join request rejected','No file access was granted. Contact the host before joining again.','circle-slash']
 } as const;
 if (state.reason) { const [title,detail,icon]=terminal[state.reason]; return {title,detail,icon}; }
 return { title:'Ready to connect', detail:'Start a session or join with an invite. You choose what to share; received files stay read-only.', icon:'plug' };
}

export const actionIcons: Record<SessionAction,string> = {
 startSession:'add',joinSession:'sign-in',cancelJoin:'close',copyInviteCode:'copy',reviewJoinRequests:'checklist',
 reconnectSession:'debug-restart',revokeParticipant:'shield',leaveSession:'sign-out',endSession:'debug-stop',
 shareCurrentFile:'file-code',shareFiles:'files',configureSharing:'folder-opened',refreshInvite:'refresh',
 openSharedFile:'go-to-file',stopSharing:'circle-slash',resyncSharedFile:'sync',sessionStatus:'info'
};
