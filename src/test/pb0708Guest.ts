// Native second-process participant used only by the PB-07/08 end-to-end test.
import * as assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { PROTOCOL_VERSION } from '@pairbridge/protocol';
import { SessionClient, SessionRequestError } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { chooseAndReviewScope } from '../sharingSetup';

async function until(check: () => boolean, message: string): Promise<void> {
 const deadline = Date.now() + 30000;
 while (!check()) { if (Date.now() > deadline) { throw new Error(message); } await new Promise(resolve => setTimeout(resolve, 40)); }
}
export async function run(): Promise<void> {
 const directory = process.env.PAIRBRIDGE_E2E_DIRECTORY; if (!directory) { throw new Error('Missing isolated E2E directory'); }
 const extension = vscode.extensions.all.find(item => item.packageJSON.name === 'pairbridge'); if (extension) { await extension.activate(); }
 const control = JSON.parse(await readFile(join(directory, 'control.json'), 'utf8')) as { url: string; invite: string; root: string };
 const client = new SessionClient(); const reports: string[] = []; const sharing = new FileSharing(client, message => reports.push(message));
 const mark = async (stage: string) => writeFile(join(directory, 'guest-' + stage + '.json'), JSON.stringify({ stage }), { mode: 0o600 });
 try {
  await client.connect(control.url); const joined = await client.join(control.invite, 'E2E Guest', true);
  assert.equal(joined.type, 'session.admitted');
  assert.equal(client.approvedParticipant?.displayName, 'E2E Host');
  assert.equal(client.pendingRequests.length, 0);
  await until(() => client.state.kind === 'member' && client.availableFiles.length === 3, 'Guest did not receive approved catalogue');
  const scope = await chooseAndReviewScope({ chooseFolder: async () => control.root, confirm: async review => {
   assert.ok(review.entries.some(entry => entry.path === '.env' && !entry.allowed)); return 'confirm';
  } }, client.endpoint);
  assert.ok(scope); await sharing.setScope(scope);
  const oldFiles = [...client.availableFiles]; const remote: vscode.TextDocument[] = [];
  for (const file of oldFiles) { remote.push((await sharing.open(file)).document); }
  const before = remote[0].getText(); await vscode.window.showTextDocument(remote[0]); await vscode.commands.executeCommand('type', { text: 'forbidden' }); assert.equal(remote[0].getText(), before);
  for (let i = 1; i <= 3; i++) { await sharing.shareUri(vscode.Uri.file(join(control.root, 'file-' + i + '.ts'))); }
  const own = await vscode.workspace.openTextDocument(vscode.Uri.file(join(control.root, 'file-1.ts'))); const ownEditor = await vscode.window.showTextDocument(own);
  await ownEditor.edit(edit => edit.insert(new vscode.Position(0, 0), '// guest unsaved\n'));
  assert.equal(own.isDirty, true); await mark('ready');
  await until(() => remote[0].getText().startsWith('// host unsaved\n'), 'Guest did not receive dirty host buffer update');
  assert.equal(vscode.window.activeTextEditor?.document, own); await mark('observed');
  await until(() => client.availableFiles.length === 0 && remote.every(document => document.getText().includes('no longer available')), 'Old root remained accessible');
  await assert.rejects(client.request({ protocolVersion: PROTOCOL_VERSION, requestId: randomUUID(), type: 'file.open', payload: { sessionId: oldFiles[0].sessionId, ownerId: oldFiles[0].ownerId, fileId: oldFiles[0].fileId } }), error => error instanceof SessionRequestError && error.code === 'FILE_NOT_SHARED');
  assert.equal(sharing.ownedFiles.length, 3); await mark('cleared');
  await until(() => client.availableFiles.length === 1, 'Fresh root file was not available');
  const freshFile = client.availableFiles[0]; assert.notEqual(freshFile.scopeId, oldFiles[0].scopeId);
  const fresh = await sharing.open(freshFile); assert.equal(fresh.document.getText(), '// fresh reviewed root\n'); await mark('fresh');
  await until(() => client.state.kind === 'idle' && fresh.document.getText().includes('no longer available'), 'Session end did not clear guest access');
  assert.equal(sharing.ownedFiles.length, 0); assert.equal(reports.length, 0);
 } catch (error) { await writeFile(join(directory, 'guest-failed.json'), JSON.stringify({ message: error instanceof Error ? error.message : 'Guest failed' }), { mode: 0o600 }); throw error; }
 finally {
  for (const document of vscode.workspace.textDocuments.filter(item => item.isDirty)) { await vscode.window.showTextDocument(document); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors'); sharing.dispose(); client.dispose();
 }
 await mark('done');
}
