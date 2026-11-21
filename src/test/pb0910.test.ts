import * as assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import * as vscode from 'vscode';
import { createRelayServer } from '@pairbridge/server';
import { SessionClient } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { reviewRoot } from '../sharingPolicy';
import { SharedTree, type SharedTreeNode } from '../sharedTree';
async function until(check: () => boolean | Promise<boolean>, message: string, timeout = 10000): Promise<void> {
 const deadline = Date.now() + timeout;
 while (!await check()) { if (Date.now() > deadline) { throw new Error(message); } await new Promise(resolve => setTimeout(resolve, 40)); }
}
suite('PB-09/PB-10 lazy tree and native subscriptions end-to-end', function () {
 this.timeout(120000);
 test('two independent native processes browse, load dirty buffers, copy, close/reopen, share both ways and isolate sessions', async () => {
  // Finish normal startup before installing the isolated test controller for the same URI scheme.
  const extension = vscode.extensions.all.find(item => item.packageJSON.name === 'pairbridge'); if (extension) { await extension.activate(); }
  const directory = await mkdtemp(join(tmpdir(), 'pairbridge-pb0910-')); const root = join(directory, 'host'); const guestRoot = join(directory, 'guest');
  const relay = createRelayServer(); const client = new SessionClient(); const reports: string[] = []; const sharing = new FileSharing(client, m => reports.push(m)); const tree = new SharedTree(client, sharing); let child: ChildProcess | undefined;
  const trace: string[] = [];
  const record = (message: string) => { trace.push(message); if (trace.length > 100) { trace.shift(); } };
  const tabPath = (tab: vscode.Tab) => tab.input instanceof vscode.TabInputText ? tab.input.uri.path : 'other';
  const traces = [
   sharing.provider.onDidChange(uri => record('provider ' + sharing.provider.isLive(uri) + ' ' + uri.path)),
   vscode.window.tabGroups.onDidChangeTabs(event => record('tabs closed=' + event.closed.map(tabPath).join(',') + ' opened=' + event.opened.map(tabPath).join(',')))
  ];
  client.on('file', message => record('message ' + message.type));
  const mark = async (name: string) => writeFile(join(directory, 'host-' + name + '.json'), '{}');
  const stage = async (name: string) => until(async () => {
   try { const failed = JSON.parse(await readFile(join(directory, 'guest-failed.json'), 'utf8')); throw new Error('Second participant: ' + failed.message); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
   try { await access(join(directory, 'guest-' + name + '.json')); return true; } catch { return false; }
  }, 'Guest did not reach ' + name, 45000);
  try {
   for (const folder of [root, guestRoot, join(root, 'src'), join(root, 'empty'), join(root, 'pages'), join(root, 'node_modules')]) { await mkdir(folder); }
   const sourcePath = join(root, 'src', 'StatusBadge.tsx'); await writeFile(sourcePath, 'export const Badge = <span>Shared</span>;\n');
   await writeFile(join(root, '.env'), 'SYNTHETIC_SECRET=excluded\n'); await writeFile(join(root, '.gitignore'), 'ignored.ts\n'); await writeFile(join(root, 'ignored.ts'), '// ignored\n');
   await writeFile(join(root, 'payload.data'), 'binary\0payload'); await writeFile(join(root, 'huge.ts'), 'x'.repeat(256 * 1024 + 1));
   await writeFile(join(guestRoot, 'reply.ts'), '// guest saved\n'); await symlink(join(guestRoot, 'reply.ts'), join(root, 'alias.ts'));
   for (let i = 0; i < 235; i++) { await writeFile(join(root, 'pages', 'entry-' + String(i).padStart(3, '0') + '.ts'), '// not loaded\n'); }
   const url = await relay.listen(0); await client.connect(url); await client.start('Tree Host'); await sharing.setScope((await reviewRoot(root)).scope);
   const state = client.state; if (state.kind !== 'host') { throw new Error('Host missing'); }
   await writeFile(join(directory, 'control.json'), JSON.stringify({ url, invite: state.inviteCode, guestRoot }));
   client.on('message', message => { if (message.type === 'session.approvalRequested') { void client.decide(message.payload.joinRequestId, true); } });
   let releases = 0; client.on('file', message => { if (message.type === 'source.release') { releases++; } });
   const environment = { ...process.env, PAIRBRIDGE_PB0910_E2E: directory };
   for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'VSCODE_INSPECTOR_OPTIONS', 'VSCODE_IPC_HOOK_CLI']) { delete (environment as Record<string, string | undefined>)[key]; }
   child = spawn(process.execPath, ['--new-window', '--disable-extensions', '--skip-welcome', '--skip-release-notes', '--extensionDevelopmentPath=' + resolve(__dirname, '../..'), '--extensionTestsPath=' + join(__dirname, 'pb0910Guest.js'), '--user-data-dir=' + join(directory, 'profile'), '--extensions-dir=' + join(directory, 'extensions'), ...(process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=x11', '--disable-gpu'] : [])], { env: environment, stdio: 'ignore' });
   child.on('error', error => { void writeFile(join(directory, 'guest-failed.json'), JSON.stringify({ message: error.message })); });
   await stage('metadata');
   assert.equal(sharing.ownedFiles.length, 0); assert.ok(!vscode.workspace.textDocuments.some(doc => doc.uri.fsPath.startsWith(root) && !doc.isClosed));
   const document = await vscode.workspace.openTextDocument(vscode.Uri.file(sourcePath)); const editor = await vscode.window.showTextDocument(document);
   await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// dirty-before-open\n')); assert.equal(await readFile(sourcePath, 'utf8'), 'export const Badge = <span>Shared</span>;\n');
   await mark('allow-open'); await stage('opened'); await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// live\n'));
   await stage('one-closed'); assert.equal(releases, 0); await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// one-tab-live\n'));
   await stage('closed'); await until(() => releases === 1, 'Final tab did not release owner subscription');
   await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// after-close\n')); await mark('reopen'); await stage('bidirectional');
   await until(() => client.remoteScopes.length === 1, 'Guest folder missing');
   const guestNode = tree.getChildren().find(node => node.kind === 'owner')!; tree.getChildren(guestNode); await until(() => !guestNode.loading, 'Guest directory did not load'); assert.equal(guestNode.error, undefined);
   const reply = guestNode.children?.find(node => node.label === 'reply.ts') as SharedTreeNode; assert.ok(reply?.entry);
   const remote = await sharing.openEntry(guestNode.scope!, reply.entry!); assert.ok(remote.document.getText().startsWith('// guest-dirty\n'), JSON.stringify({ received: remote.document.getText(), live: sharing.provider.isLive(remote.document.uri), known: !!sharing.provider.fileFor(remote.document.uri), state: client.state, trace: trace.slice(-25), owner: JSON.parse(await readFile(join(directory, 'guest-bidirectional.json'), 'utf8')) }));
   await mark('guest-observed'); await stage('ready-end'); await client.leave(); await stage('ended');
   await client.start('Tree Host Again'); await sharing.setScope((await reviewRoot(root)).scope); const next = client.state; if (next.kind !== 'host') { throw new Error('Missing second host'); }
   await writeFile(join(directory, 'second-session.json'), JSON.stringify({ invite: next.inviteCode })); await mark('second-session'); await stage('second-open');
   await client.leave(); await stage('done'); await until(() => child?.exitCode !== null, 'Guest process did not exit', 15000); assert.equal(child.exitCode, 0); assert.equal(reports.length, 0);
  } finally {
   if (child && child.exitCode === null) { child.kill('SIGTERM'); await until(() => child?.exitCode !== null || !!child?.signalCode, 'Guest process did not terminate'); }
   for (const doc of vscode.workspace.textDocuments.filter(item => item.isDirty)) { await vscode.window.showTextDocument(doc); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
   await vscode.commands.executeCommand('workbench.action.closeAllEditors'); for (const trace of traces) { trace.dispose(); } tree.dispose(); sharing.dispose(); client.dispose(); await relay.close(); await rm(directory, { recursive: true, force: true });
  }
 });
});
