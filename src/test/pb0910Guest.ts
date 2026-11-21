import * as assert from 'node:assert/strict';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { SessionClient, SessionRequestError } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { SharedTree, SharedTreeNode } from '../sharedTree';
import { reviewRoot } from '../sharingPolicy';
import { sharedUri } from '../sharedDocumentProvider';
async function until(check: () => boolean | Promise<boolean>, message: string): Promise<void> {
 const deadline = Date.now() + 35000;
 while (!await check()) { if (Date.now() > deadline) { throw new Error(message); } await new Promise(resolve => setTimeout(resolve, 40)); }
}
export async function run(): Promise<void> {
 const directory = process.env.PAIRBRIDGE_PB0910_E2E; if (!directory) { throw new Error('Missing isolated E2E directory'); }
 const extension = vscode.extensions.all.find(item => item.packageJSON.name === 'pairbridge'); if (extension) { await extension.activate(); }
 const control = JSON.parse(await readFile(join(directory, 'control.json'), 'utf8')) as { url: string; invite: string; guestRoot: string };
 const client = new SessionClient(); const reports: string[] = []; const sharing = new FileSharing(client, m => reports.push(m)); const tree = new SharedTree(client, sharing);
 const mark = async (name: string, detail: object = {}) => writeFile(join(directory, 'guest-' + name + '.json'), JSON.stringify(detail));
 const stage = (name: string) => until(async () => { try { await access(join(directory, 'host-' + name + '.json')); return true; } catch { return false; } }, 'Host stage missing: ' + name);
 const expand = async (node: SharedTreeNode) => {
  const first = tree.getChildren(node); assert.ok(first.some(item => item.label.includes('Loading')));
  await until(() => !node.loading, 'Directory did not settle'); assert.equal(node.error, undefined);
  return tree.getChildren(node);
 };
 try {
  await client.connect(control.url); await client.join(control.invite, 'Tree Guest');
  await until(() => client.state.kind === 'member' && client.remoteScopes.length === 1, 'Approved root missing');
  assert.equal(client.availableFiles.length, 0);
  const owner = tree.getChildren()[0]; const root = await expand(owner);
  for (const name of ['.env', 'node_modules', 'alias.ts', 'huge.ts', 'ignored.ts']) { assert.ok(!root.some(node => node.label === name), name + ' leaked'); }
  const src = root.find(node => node.label === 'src')!; const files = await expand(src); const status = files.find(node => node.label === 'StatusBadge.tsx')!; assert.ok(status);
  const empty = root.find(node => node.label === 'empty')!; assert.ok((await expand(empty)).some(node => node.label.startsWith('Empty folder')));
  const pages = root.find(node => node.label === 'pages')!; await expand(pages);
  assert.ok(tree.getChildren(pages).some(node => node.kind === 'more'));
  while (pages.cursor !== undefined) { await tree.load(pages); assert.equal(pages.error, undefined); }
  assert.equal(pages.children?.length, 235); assert.equal(new Set(pages.children?.map(node => node.entry!.fileId)).size, 235);
  const bad = new SharedTreeNode('directory', 'unknown', owner.scope, { fileId: 'guessed_directory', generation: 'g', kind: 'directory', relativePath: 'unknown' });
  tree.getChildren(bad); await until(() => !bad.loading, 'Error directory did not settle'); assert.ok(bad.error); assert.ok(tree.getChildren(bad).some(node => !!tree.getTreeItem(node).command));
  const scope = owner.scope!;
  await assert.rejects(client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.read', payload: { sessionId: scope.sessionId, ownerId: scope.ownerId, scopeId: scope.scopeId, fileId: 'guessed_file', generation: 'g' } }), error => error instanceof SessionRequestError && error.code === 'FILE_NOT_FOUND');
  const binary = root.find(node => node.label === 'payload.data')!; await assert.rejects(sharing.openEntry(scope, binary.entry!), error => error instanceof SessionRequestError && error.code === 'UNSUPPORTED_FILE');
  await mark('metadata'); await stage('allow-open');
  const local = await vscode.workspace.openTextDocument({ content: '// local editable\n', language: 'typescript' }); let localEditor: vscode.TextEditor;
  const editor = await sharing.openEntry(scope, status.entry!); const document = editor.document;
  assert.equal(document.languageId, 'typescriptreact'); assert.ok(document.uri.path.includes('[Shared]')); assert.ok(document.getText().startsWith('// dirty-before-open\n'));
  await vscode.window.showTextDocument(document, { viewColumn: editor.viewColumn });
  await until(() => vscode.window.activeTextEditor?.document.uri.toString() === document.uri.toString(), 'Remote editor did not receive focus');
  await vscode.commands.executeCommand('workbench.action.focusWindow');
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await until(() => vscode.window.activeTextEditor?.document === document, 'Shared group lost editor focus');
  await new Promise(r => setTimeout(r, 250));
  const original = document.getText(); const localOriginal = local.getText();
  const focused = vscode.window.activeTextEditor; assert.equal(focused?.document, document);
  focused!.selection = new vscode.Selection(0, 0, 0, 2);
  assert.equal(document.getText(focused!.selection), '//');
  const clipboard = await vscode.env.clipboard.readText();
  try {
   // Verify copy before rejected type/paste can open a read-only notification.
   // A sentinel ensures a no-op copy cannot accidentally satisfy the assertion.
   await vscode.env.clipboard.writeText('PairBridge copy verification pending');
   await vscode.commands.executeCommand('workbench.action.focusWindow');
   await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
   await new Promise(resolve => setTimeout(resolve, 150));
   await vscode.commands.executeCommand('editor.action.clipboardCopyAction');
   await until(async () => await vscode.env.clipboard.readText() === '//', 'Shared selection did not reach clipboard');
   await vscode.commands.executeCommand('type', { text: 'forbidden' });
   await vscode.commands.executeCommand('paste', { text: 'forbidden paste' });
   assert.equal(document.getText(), original); assert.equal(document.isDirty, false); assert.equal(local.getText(), localOriginal);
  } finally { await vscode.env.clipboard.writeText(clipboard); }
  localEditor = await vscode.window.showTextDocument(local, { viewColumn: vscode.ViewColumn.Beside }); assert.notEqual(localEditor.viewColumn, editor.viewColumn);
  await mark('opened'); await until(() => document.getText().startsWith('// live\n'), 'Live dirty change missing'); assert.equal(vscode.window.activeTextEditor?.document, local);
  const duplicate = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
  const count = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === document.uri.toString()).length;
  if (count() < 2) { await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false }); }
  assert.equal(count(), 2); await vscode.commands.executeCommand('workbench.action.closeActiveEditor'); assert.equal(count(), 1); await mark('one-closed');
  await until(() => document.getText().startsWith('// one-tab-live\n'), 'Closing one of two tabs unsubscribed too early');
  const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === document.uri.toString()); await vscode.window.tabGroups.close(tabs); await mark('closed');
  await stage('reopen');
  const reopened = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(document.uri)); await until(() => reopened.document.getText().startsWith('// after-close\n'), 'Native cached URI did not resubscribe');
  await sharing.setScope((await reviewRoot(control.guestRoot)).scope);
  const own = await vscode.workspace.openTextDocument(vscode.Uri.file(join(control.guestRoot, 'reply.ts'))); const ownEditor = await vscode.window.showTextDocument(own);
  assert.equal(await ownEditor.edit(edit => edit.insert(new vscode.Position(0, 0), '// guest-dirty\n')), true); assert.equal(own.isDirty, true); await mark('bidirectional', { expected: own.getText() });
  await stage('guest-observed'); await mark('ready-end');
  await until(() => client.state.kind === 'idle' && reopened.document.getText().includes('no longer available'), 'End did not invalidate remote document');
  const oldUri = reopened.document.uri.toString(); await mark('ended'); await stage('second-session');
  const next = JSON.parse(await readFile(join(directory, 'second-session.json'), 'utf8')) as { invite: string };
  await client.join(next.invite, 'Tree Guest Again'); await until(() => client.state.kind === 'member' && client.remoteScopes.length === 1, 'Second session root missing');
  const nextOwner = tree.getChildren()[0]; const nextRoot = await expand(nextOwner); const nextSrc = await expand(nextRoot.find(node => node.label === 'src')!); const nextFile = nextSrc.find(node => node.label === 'StatusBadge.tsx')!;
  const fresh = await sharing.openEntry(nextOwner.scope!, nextFile.entry!); assert.notEqual(fresh.document.uri.toString(), oldUri); assert.ok(reopened.document.getText().includes('no longer available'));
  assert.equal(sharedUri({ ...sharing.provider.fileFor(fresh.document.uri)!, sessionId: 'different_session' }).toString() === fresh.document.uri.toString(), false);
  await mark('second-open'); await until(() => client.state.kind === 'idle', 'Second session did not end'); assert.equal(client.remoteScopes.length, 0); assert.equal(reports.length, 0); await mark('done');
 } catch (error) { await mark('failed', { message: error instanceof Error ? error.stack : String(error) }); throw error; }
 finally {
  for (const document of vscode.workspace.textDocuments.filter(item => item.isDirty)) { await vscode.window.showTextDocument(document); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors'); tree.dispose(); sharing.dispose(); client.dispose();
 }
}
