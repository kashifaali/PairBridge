import * as vscode from 'vscode';
import type { SessionClient } from './sessionClient';
import { SharedDocumentProvider, sharedScheme } from './sharedDocumentProvider';

export function remoteEditorIdentity(client: SessionClient, provider: SharedDocumentProvider): vscode.Disposable {
 const changes = new vscode.EventEmitter<vscode.Uri | vscode.Uri[]>();
 const status = vscode.window.createStatusBarItem('pairbridge.remoteDocument', vscode.StatusBarAlignment.Right, 99);
 status.name = 'PairBridge shared document';
 const describe = (uri: vscode.Uri) => {
  const file = provider.fileFor(uri);
  const scope = file && client.remoteScopes.find(scope => scope.ownerId === file.ownerId && scope.scopeId === file.scopeId);
  const identity = scope?.ownerName ?? (file ? file.ownerId.slice(0, 8) : 'Participant');
  const session = file?.sessionId ?? uri.path.split('/')[1];
  const state = provider.isLive(uri) ? 'Live' : provider.fileFor(uri) ? 'Stale · refresh required' : client.state.kind === 'idle' && client.state.reason ? { disconnected: 'Disconnected — approval required', revoked: 'Access revoked', left: 'Left session', ended: 'Session ended', rejected: 'Join rejected' }[client.state.reason] : 'Unavailable';
  return { identity, session, state, detail: `PairBridge shared document • ${identity} • session ${session}\nRead-only • ${state}${file ? '\n' + file.relativePath : ''}` };
 };
 const render = () => {
  const uri = vscode.window.activeTextEditor?.document.uri;
  if (uri?.scheme !== sharedScheme) { status.hide(); return; }
  const info = describe(uri);
  status.text = `$(lock) Shared: ${info.identity} • Read-only • ${info.state}`;
  status.tooltip = info.detail; status.accessibilityInformation = { label: info.detail }; status.show();
 };
 const decoration = vscode.window.registerFileDecorationProvider({
  onDidChangeFileDecorations: changes.event,
  provideFileDecoration(uri) {
   if (uri.scheme !== sharedScheme) { return; }
   return { badge: provider.isLive(uri) ? 'R' : '!', tooltip: describe(uri).detail };
  }
 });
 const refresh = provider.onDidChange(uri => { changes.fire(uri); render(); });
 const active = vscode.window.onDidChangeActiveTextEditor(render);
 render();
 return vscode.Disposable.from(decoration, refresh, active, status, changes);
}
