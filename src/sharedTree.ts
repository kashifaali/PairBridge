import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { describeFailure } from './diagnostics';
import type { SharedFile, SharedScope, TreeEntry } from '@pairbridge/protocol';
import { SessionClient } from './sessionClient';
import type { FileSharing } from './fileSharing';

export class SharedTreeNode {
 children?: SharedTreeNode[];
 loading = false;
 cursor?: number;
 error?: string;
 constructor(readonly kind: 'owner' | 'directory' | 'file' | 'info' | 'more' | 'selected', readonly label: string,
  readonly scope?: SharedScope, readonly entry?: TreeEntry, readonly parent?: SharedTreeNode, readonly file?: SharedFile) {}
}

export class SharedTree implements vscode.TreeDataProvider<SharedTreeNode>, vscode.Disposable {
 private readonly changes = new vscode.EventEmitter<SharedTreeNode | undefined>();
 readonly onDidChangeTreeData = this.changes.event;
 private roots: SharedTreeNode[] = [];
 private disposed = false;
 private epoch = 0;
 private state = '';
 private readonly onState = () => {
  const state = JSON.stringify(this.client.state);
  if (state !== this.state) { this.state = state; this.refresh(); }
 };
 private readonly onFile = (message: { type: string }) => {
  if (['scope.available', 'scope.unavailable', 'file.available', 'file.unshared', 'tree.changed', 'file.relocated'].includes(message.type)) { this.refresh(); }
 };
 constructor(readonly client: SessionClient, private readonly sharing: FileSharing) {
  client.on('state', this.onState); client.on('file', this.onFile); this.refresh();
 }
 refresh(): void {
  if (this.disposed) { return; } this.epoch++;
  this.roots = this.client.remoteScopes.map(scope => new SharedTreeNode('owner', scope.ownerName + ' — ' + scope.label, scope));
  for (const file of this.client.availableFiles) {
   this.roots.push(new SharedTreeNode('selected', file.relativePath, undefined, undefined, undefined, file));
  }
  this.changes.fire(undefined);
 }
 getChildren(node?: SharedTreeNode): SharedTreeNode[] {
  if (!node) { return this.roots; }
  if (!['owner', 'directory'].includes(node.kind)) { return []; }
  if (!node.children) { node.children = []; void this.load(node); }
  if (node.loading && !node.children.length) { return [new SharedTreeNode('info', 'Loading shared directory…', undefined, undefined, node)]; }
  const result = [...node.children];
  if (node.error) { result.push(new SharedTreeNode('info', node.error, undefined, undefined, node)); }
  else if (!result.length && !node.loading) { result.push(new SharedTreeNode('info', 'Empty folder — no exposed entries', undefined, undefined, node)); }
  if (node.loading && result.length) { result.push(new SharedTreeNode('info', 'Loading shared directory…', undefined, undefined, node)); }
  else if (node.cursor !== undefined) { result.push(new SharedTreeNode('more', 'Load more…', undefined, undefined, node)); }
  return result;
 }
 getTreeItem(node: SharedTreeNode): vscode.TreeItem {
  const item = new vscode.TreeItem(node.label, ['owner', 'directory'].includes(node.kind) ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
  if (node.scope) {
   item.id = [node.scope.sessionId, node.scope.ownerId, node.scope.scopeId, node.entry?.fileId ?? 'root', node.kind].join('/');
   item.tooltip = `Shared by ${node.scope.ownerName}\nSession ${node.scope.sessionId}\nRead-only${node.entry ? '\n' + node.entry.relativePath : ''}`;
   item.description = node.kind === 'owner' ? 'Read-only • ' + node.scope.sessionId.slice(0, 8) : undefined;
  }
  if (node.kind === 'file' || node.kind === 'selected') {
   item.command = { command: 'pairbridge.openTreeFile', title: 'Open Shared File', arguments: [node] };
   item.iconPath = new vscode.ThemeIcon('file-code'); item.contextValue = 'sharedFile';
  } else if (node.kind === 'more') {
   item.command = { command: 'pairbridge.loadMoreSharedFiles', title: 'Load More', arguments: [node.parent] };
   item.iconPath = new vscode.ThemeIcon('ellipsis');
  } else if (node.kind === 'info') {
   const failed = !!node.parent?.error;
   item.iconPath = new vscode.ThemeIcon(failed ? 'warning' : node.parent?.loading ? 'loading~spin' : 'info');
   if (failed) { item.command = { command: 'pairbridge.retrySharedDirectory', title: 'Retry Shared Directory', arguments: [node.parent] }; item.tooltip = node.label + '\nClick to retry, or refresh the tree.'; }
  } else { item.iconPath = new vscode.ThemeIcon(node.kind === 'owner' ? 'person' : 'folder'); }
  item.accessibilityInformation = { label: node.label + (node.kind === 'file' ? ', shared read-only file' : '') };
  return item;
 }
 async load(node: SharedTreeNode, retry = false): Promise<void> {
  if (this.disposed || node.loading || !node.scope || !['owner', 'directory'].includes(node.kind)) { return; }
  const scope = node.scope; const epoch = this.epoch;
  if (!this.client.remoteScopes.some(current => current.scopeId === scope.scopeId && current.ownerId === scope.ownerId)) { return; }
  node.loading = true; node.error = undefined;
  if (retry) { node.children = []; node.cursor = undefined; }
  this.changes.fire(node);
  try {
   const response = await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'tree.list', payload: {
    sessionId: scope.sessionId, ownerId: scope.ownerId, scopeId: scope.scopeId, directoryId: node.entry?.fileId ?? 'root', cursor: node.cursor ?? 0
   } });
   if (this.disposed || epoch !== this.epoch) { return; }
   if (response.type !== 'tree.entries' || response.payload.scopeId !== scope.scopeId || response.payload.ownerId !== scope.ownerId) { throw new Error('Invalid directory response.'); }
   const children = response.payload.entries.map(entry => new SharedTreeNode(entry.kind, entry.relativePath.split('/').pop()!, scope, entry, node));
   node.children = [...(node.children ?? []), ...children].filter((value, index, all) => all.findIndex(other => other.entry?.fileId === value.entry?.fileId) === index);
   node.cursor = response.payload.nextCursor;
  } catch (error) {
   if (!this.disposed && epoch === this.epoch) { const failure=describeFailure(error); node.error = `[${failure.code}] ${failure.message} ${failure.next}`; }
  } finally { node.loading = false; if (!this.disposed && epoch === this.epoch) { this.changes.fire(node); } }
 }
 async open(node: SharedTreeNode): Promise<void> {
  if (!(node instanceof SharedTreeNode)) { throw new Error('Select a file in the PairBridge tree.'); }
  if (node.file) { await this.sharing.open(node.file); }
  else if (node.scope && node.entry) { await this.sharing.openEntry(node.scope, node.entry); }
 }
 dispose(): void { this.disposed = true; this.epoch++; this.client.off('state', this.onState); this.client.off('file', this.onFile); this.roots = []; this.changes.dispose(); }
}
