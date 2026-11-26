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
 canReconnect: boolean;
}
export function sessionViewModel(input: Omit<SessionViewModel, 'title' | 'detail'>): SessionViewModel {
 return { ...input, ...sessionPresentation(input.state, input.connecting) };
}
export function escapeHtml(value: string): string {
 return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
// The webview is a presentation surface, never a source of command authority.
export function permittedViewAction(action: unknown, model: SessionViewModel): action is SessionAction | 'stopSharingFolder' | 'browseSharedFiles' | 'showDiagnostics' | 'clearDiagnostics' | 'manageSession' {
 if (action === 'showDiagnostics' || action === 'clearDiagnostics') { return true; }
 if (model.busy || model.connecting) { return false; }
 if (action === 'manageSession') { return true; }
 if (action === 'stopSharingFolder') { return !!model.folder && ['host', 'member'].includes(model.state.kind); }
 if (action === 'browseSharedFiles') { return ['host', 'member'].includes(model.state.kind); }
 return model.actions.includes(action as SessionAction);
}
