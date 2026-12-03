import * as vscode from 'vscode';
import { randomBytes, randomUUID } from 'node:crypto';
import { hardExcludedNames, defaultExcludedNames } from '@pairbridge/protocol';
import type { ScopeReview } from './sharingPolicy';
import { reviewDialog } from './sharingSetup';
import { escapeHtml, permittedViewAction, type SessionViewModel } from './sessionViewModel';

export class SessionView implements vscode.WebviewViewProvider, vscode.Disposable {
 private view?: vscode.WebviewView;
 private readonly subscriptions: vscode.Disposable[] = [];
 private review?: { id: string; value: ScopeReview; finish: (choice: 'confirm' | 'choose' | 'cancel') => void };
 private revision = 0;
 constructor(private readonly root: vscode.Uri, private readonly model: () => SessionViewModel,
  private readonly execute: (action: string, input?: unknown) => Promise<unknown>) {}
 resolveWebviewView(view: vscode.WebviewView): void {
  this.view = view;
  view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.root, 'media')] };
  const nonce = randomBytes(24).toString('base64');
  const asset = (name: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(this.root, 'media', 'session', name)).toString();
  const icons = Object.fromEntries(['link','more','shield','folder','refresh','copy','chevron','plus'].map(name => [name, asset(name + '.svg')]));
  icons.logo = view.webview.asWebviewUri(vscode.Uri.joinPath(this.root, 'media', 'pairbridge.svg')).toString();
  view.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${view.webview.cspSource} https://avatars.githubusercontent.com; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';"><link rel="stylesheet" href="${asset('session.css')}"></head><body><main id="app" data-icons="${escapeHtml(JSON.stringify(icons))}"></main><script nonce="${nonce}" src="${asset('session.js')}"></script></body></html>`;
  this.subscriptions.push(view.webview.onDidReceiveMessage(message => { void this.receive(message); }),
   view.onDidDispose(() => { if (this.view === view) { this.view = undefined; this.cancelReview(); } }));
 }
 refresh(): void {
  this.revision++;
  void this.view?.webview.postMessage({ type: 'state', revision: this.revision, model: this.model(), review: this.review ? {
   id: this.review.id, folder: this.review.value.scope.root, relay: this.review.value.scope.relayOrigin,
   entries: this.review.value.entries, truncated: this.review.value.truncated,
   mandatory: hardExcludedNames, generated: this.review.value.scope.rules.includeGenerated ? [] : defaultExcludedNames,
   additional: this.review.value.scope.rules.excludedNames, gitignore: this.review.value.scope.respectGitignore
  } : undefined });
 }
 async confirmReview(value: ScopeReview): Promise<'confirm' | 'choose' | 'cancel'> {
  this.cancelReview();
  try { await vscode.commands.executeCommand('pairbridge.session.focus'); }
  catch { return reviewDialog(value); }
  if (!this.view) { return reviewDialog(value); }
  return new Promise(resolve => {
   this.review = { id: randomUUID(), value, finish: choice => { this.review = undefined; this.refresh(); resolve(choice); } };
   this.refresh();
  });
 }
 private cancelReview(): void { this.review?.finish('cancel'); }
 private async receive(message: unknown): Promise<void> {
  if (!message || typeof message !== 'object' || !('type' in message)) { return; }
  const input = message as Record<string, unknown>;
  if (input.type === 'ready') { this.refresh(); return; }
  if (input.type === 'review' && this.review && input.reviewId === this.review.id && typeof input.choice === 'string' && ['confirm','choose','cancel'].includes(input.choice)) {
   this.review?.finish(input.choice as 'confirm' | 'choose' | 'cancel'); return;
  }
  if (input.type !== 'action' || input.revision !== this.revision || this.review || !permittedViewAction(input.action, this.model())) { this.refresh(); return; }
  try { await this.execute(input.action, input.input); } finally { this.refresh(); }
 }
 dispose(): void { this.cancelReview(); for (const item of this.subscriptions.splice(0)) { item.dispose(); } }
}
