import type { AssistantPanel } from './assistantPanel';
import type { ConnectionsModel } from './connections';
import type { SessionState } from './sessionClient';
import type { SessionAction } from './sessionActions';
import { sessionPresentation } from './sessionPresentation';

export interface SessionViewModel {
 state: SessionState;
 title: string;
 detail: string;
 busy: boolean;
 connecting: boolean;
 actions: SessionAction[];
 folder?: string;
 requests: { joinRequestId: string; displayName: string }[];
 peer?: string;
 peerAvatar?: string;
 reconnectsDirectly?: boolean;
 canReconnect: boolean;
 connections?: ConnectionsModel;
 assistant?: AssistantPanel['model'];
}
export function sessionViewModel(input: Omit<SessionViewModel, 'title' | 'detail'>): SessionViewModel {
 return { ...input, ...sessionPresentation(input.state, input.connecting) };
}
export function escapeHtml(value: string): string {
 return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
// The webview is a presentation surface, never a source of command authority.
export function permittedViewAction(action: unknown, model: SessionViewModel): action is string {
 if (action === 'showDiagnostics' || action === 'clearDiagnostics') { return true; }
 if (model.busy || model.connecting) { return false; }
 if (typeof action === 'string' && [
  'githubSignIn','githubSignOut','githubSearch','githubRequest','githubAccept','githubDecline','githubCancel','githubReady','githubStopWaiting'
 ].includes(action)) { return !!model.connections && !model.connections.busy; }
 if (typeof action === 'string' && ['assistantAsk','assistantOpen','assistantAllow','assistantRevoke'].includes(action)) {
  return !!model.assistant && ['host','member'].includes(model.state.kind);
 }
 if (action === 'manageSession') { return true; }
 if (action === 'stopSharingFolder') { return !!model.folder && ['host', 'member'].includes(model.state.kind); }
 if (action === 'browseSharedFiles') { return ['host', 'member'].includes(model.state.kind); }
 return model.actions.includes(action as SessionAction);
}
