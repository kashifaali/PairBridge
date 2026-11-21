import * as assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, access, unlink, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import * as vscode from 'vscode';
import { createRelayServer } from '@pairbridge/server';
import { SessionClient } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { chooseAndReviewScope as pickScope, startReviewedSession, type FolderReviewUI } from '../sharingSetup';
import { reviewRoot } from '../sharingPolicy';

async function until(check: () => boolean | Promise<boolean>, message: string, timeout = 10000): Promise<void> {
 const deadline = Date.now() + timeout;
 while (!await check()) { if (Date.now() > deadline) { throw new Error(message); } await new Promise(resolve => setTimeout(resolve, 40)); }
}
suite('PB-07/PB-08 reviewed setup and native end-to-end', function () {
 this.timeout(90000);
 let directory: string; let root: string; let secondRoot: string;
 let relay: ReturnType<typeof createRelayServer>; let client: SessionClient; let sharing: FileSharing;
 let child: ChildProcess | undefined; let url: string;
 const chooseAndReviewScope = (ui: FolderReviewUI) => pickScope(ui, client.endpoint);
 setup(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pairbridge-pb0708-')); root = join(directory, 'host'); secondRoot = join(directory, 'replacement');
  await mkdir(root); await mkdir(secondRoot); await mkdir(join(directory, 'guest'));
  for (const owner of ['host', 'guest']) {
   for (let i = 1; i <= 3; i++) { await writeFile(join(directory, owner, 'file-' + i + '.ts'), '// ' + owner + ' file ' + i + '\n'); }
   await writeFile(join(directory, owner, '.env'), 'SYNTHETIC_ONLY=private\n');
  }
  await writeFile(join(secondRoot, 'file-1.ts'), '// fresh reviewed root\n');
  relay = createRelayServer(); url = await relay.listen(0); client = new SessionClient(); await client.connect(url); sharing = new FileSharing(client);
 });
 teardown(async () => {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await until(() => child?.exitCode !== null || !!child?.signalCode, 'Guest process did not close', 10000); }
  child = undefined;
  await sharing.stop().catch(() => {});
  for (const document of vscode.workspace.textDocuments.filter(item => item.isDirty)) { await vscode.window.showTextDocument(document); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors'); sharing.dispose(); client.dispose(); await relay.close(); await rm(directory, { recursive: true, force: true });
 });
 test('no folder or cancelled review never starts a session or sharing', async () => {
  let confirmations = 0;
  const absent = await chooseAndReviewScope({ chooseFolder: async () => undefined, confirm: async () => { confirmations++; return 'confirm'; } });
  assert.equal(await startReviewedSession(client, sharing, absent, 'Cancelled'), false); assert.equal(confirmations, 0); assert.equal(client.state.kind, 'idle');
  const cancelled = await chooseAndReviewScope({ chooseFolder: async () => root, confirm: async () => 'cancel' });
  assert.equal(await startReviewedSession(client, sharing, cancelled, 'Cancelled'), false); assert.equal(client.state.kind, 'idle'); assert.equal(sharing.reviewedScope, undefined);
 });
 test('choose another folder commits only the final confirmed root; cancelling a later change retains current scope', async () => {
  let chosen = 0;
  const scope = await chooseAndReviewScope({ chooseFolder: async () => chosen++ === 0 ? root : secondRoot, confirm: async () => chosen === 1 ? 'choose' : 'confirm' });
  assert.ok(scope); assert.equal(scope.root, secondRoot);
  assert.equal(await startReviewedSession(client, sharing, scope, 'Host'), true);
  await sharing.shareUri(vscode.Uri.file(join(secondRoot, 'file-1.ts')));
  const previous = sharing.reviewedScope;
  const cancelled = await chooseAndReviewScope({ chooseFolder: async () => root, confirm: async () => 'cancel' });
  assert.equal(cancelled, undefined); assert.equal(sharing.reviewedScope, previous); assert.equal(sharing.ownedFiles.length, 1);
 });
 test('confirmed policy is revalidated after the review; no invite is created if it changed', async () => {
  const scope = (await reviewRoot(root)).scope; await writeFile(join(root, '.gitignore'), 'file-1.ts\n');
  await assert.rejects(startReviewedSession(client, sharing, scope, 'Host'), /gitignore changed/);
  assert.equal(client.state.kind, 'idle'); assert.equal(sharing.ownedFiles.length, 0);
 });
 test('saved-source preflight rejects secrets, outside-root, symlinks and oversized content before loading', async () => {
  await startReviewedSession(client, sharing, (await reviewRoot(root)).scope, 'Host');
  const outside = join(directory, 'outside.ts'); await writeFile(outside, '// outside');
  const huge = join(root, 'huge.ts'); await writeFile(huge, 'x'.repeat(256 * 1024 + 1));
  await symlink(outside, join(root, 'alias.ts'));
  for (const path of [join(root, '.env'), outside, huge, join(root, 'alias.ts')]) {
   await assert.rejects(sharing.shareUri(vscode.Uri.file(path)));
   assert.ok(!vscode.workspace.textDocuments.some(document => document.uri.fsPath === path && !document.isClosed));
  }
  assert.equal(sharing.ownedFiles.length, 0);
 });
 test('new root .gitignore invalidates all live owned shares and forces a fresh review', async () => {
  await startReviewedSession(client, sharing, (await reviewRoot(root)).scope, 'Host');
  await sharing.shareUri(vscode.Uri.file(join(root, 'file-1.ts'))); await sharing.shareUri(vscode.Uri.file(join(root, 'file-2.ts')));
  await writeFile(join(root, '.gitignore'), 'file-1.ts\n');
  await until(() => !sharing.reviewedScope, 'Policy watcher did not invalidate scope');
  assert.equal(sharing.ownedFiles.length, 0);
  await assert.rejects(sharing.shareUri(vscode.Uri.file(join(root, 'file-2.ts'))), /review/);
  await sharing.setScope((await reviewRoot(root)).scope);
  await assert.rejects(sharing.shareUri(vscode.Uri.file(join(root, 'file-1.ts'))), /gitignore/);
  await sharing.shareUri(vscode.Uri.file(join(root, 'file-2.ts')));
 });
 test('settings changed while the review is open cannot confirm an obsolete policy', async () => {
  const config = vscode.workspace.getConfiguration('pairbridge'); const prior = config.inspect<boolean>('includeGenerated')?.globalValue;
  const current = config.get<boolean>('includeGenerated', false);
  try {
   await assert.rejects(chooseAndReviewScope({ chooseFolder: async () => root, confirm: async () => {
    await config.update('includeGenerated', !current, vscode.ConfigurationTarget.Global); return 'confirm';
   } }), /settings changed/);
   assert.equal(client.state.kind, 'idle'); assert.equal(sharing.reviewedScope, undefined);
  } finally { await config.update('includeGenerated', prior, vscode.ConfigurationTarget.Global); }
 });
 test('active setting changes clear sharing rather than silently expanding the reviewed policy', async () => {
  const config = vscode.workspace.getConfiguration('pairbridge'); const prior = config.inspect<boolean>('includeGenerated')?.globalValue;
  const current = config.get<boolean>('includeGenerated', false);
  try {
   const scope = await chooseAndReviewScope({ chooseFolder: async () => root, confirm: async () => 'confirm' });
   await startReviewedSession(client, sharing, scope, 'Host'); await sharing.shareUri(vscode.Uri.file(join(root, 'file-1.ts')));
   await config.update('includeGenerated', !current, vscode.ConfigurationTarget.Global);
   await until(() => !sharing.reviewedScope, 'Settings did not invalidate active scope'); assert.equal(sharing.ownedFiles.length, 0);
  } finally { await config.update('includeGenerated', prior, vscode.ConfigurationTarget.Global); }
 });
 test('non-loopback plaintext relay is rejected without disturbing the current local session', async () => {
  await startReviewedSession(client, sharing, (await reviewRoot(root)).scope, 'Host');
  await assert.rejects(client.connect('http://192.0.2.1:43123'), /HTTPS/);
  assert.equal(client.state.kind, 'host'); await sharing.shareUri(vscode.Uri.file(join(root, 'file-1.ts')));
 });
 test('source retargeted into a symlink stops only that selected file', async () => {
  await startReviewedSession(client, sharing, (await reviewRoot(root)).scope, 'Host');
  await sharing.shareUri(vscode.Uri.file(join(root, 'file-1.ts'))); await sharing.shareUri(vscode.Uri.file(join(root, 'file-2.ts')));
  await unlink(join(root, 'file-1.ts')); await symlink(join(directory, 'outside.ts'), join(root, 'file-1.ts'));
  await until(() => sharing.ownedFiles.length === 1, 'Retargeted source stayed shared');
  assert.equal(sharing.ownedFiles[0].relativePath, 'file-2.ts'); assert.ok(sharing.reviewedScope);
 });
 test('two native VS Code processes complete bidirectional sharing, root switch and session cleanup', async () => {
  await startReviewedSession(client, sharing, (await reviewRoot(root)).scope, 'E2E Host');
  for (let i = 1; i <= 3; i++) { await sharing.shareUri(vscode.Uri.file(join(root, 'file-' + i + '.ts'))); }
  const state = client.state; if (state.kind !== 'host') { throw new Error('Host missing'); }
  await writeFile(join(directory, 'control.json'), JSON.stringify({ url, invite: state.inviteCode, root: join(directory, 'guest') }), { mode: 0o600 });
  client.on('message', message => { if (message.type === 'session.approvalRequested') { void client.decide(message.payload.joinRequestId, true); } });
  const environment = { ...process.env, PAIRBRIDGE_E2E_DIRECTORY: directory };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'VSCODE_INSPECTOR_OPTIONS', 'VSCODE_IPC_HOOK_CLI']) { delete (environment as Record<string, string | undefined>)[key]; }
  child = spawn(process.execPath, ['--new-window', '--disable-extensions', '--skip-welcome', '--skip-release-notes',
   '--extensionDevelopmentPath=' + resolve(__dirname, '../..'), '--extensionTestsPath=' + join(__dirname, 'pb0708Guest.js'),
   '--user-data-dir=' + join(directory, 'profile'), '--extensions-dir=' + join(directory, 'extensions'),
   ...(process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=x11', '--disable-gpu'] : [])], { env: environment, stdio: 'ignore' });
  let spawnError: Error | undefined; child.on('error', error => { spawnError = error; });
  const stage = async (name: string) => until(async () => {
   if (spawnError) { throw spawnError; }
   try { const failure = JSON.parse(await readFile(join(directory, 'guest-failed.json'), 'utf8')); throw new Error('Second native participant: ' + failure.message); }
   catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
   try { await access(join(directory, 'guest-' + name + '.json')); return true; } catch { return false; }
  }, 'Second native participant did not reach ' + name, 40000);
  await stage('ready'); await until(() => client.availableFiles.length === 3, 'Host did not see guest files');
  const guestEditors: vscode.TextEditor[] = []; for (const file of client.availableFiles) { guestEditors.push(await sharing.open(file)); }
  await until(() => guestEditors[0].document.getText().startsWith('// guest unsaved\n'), 'Host did not receive guest dirty buffer');
  const source = await vscode.workspace.openTextDocument(vscode.Uri.file(join(root, 'file-1.ts'))); const editor = await vscode.window.showTextDocument(source);
  await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// host unsaved\n')); await stage('observed');
  await sharing.setScope((await reviewRoot(secondRoot)).scope); await stage('cleared'); assert.equal(client.availableFiles.length, 3);
  await sharing.shareUri(vscode.Uri.file(join(secondRoot, 'file-1.ts'))); await stage('fresh');
  await client.leave(); await stage('done'); await until(() => child?.exitCode !== null, 'Second participant did not exit', 15000);
  assert.equal(child.exitCode, 0); assert.equal(client.state.kind, 'idle'); assert.equal(sharing.ownedFiles.length, 0);
 });
});
