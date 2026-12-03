import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRelayServer } from '@pairbridge/server';
import { CodexBridge } from '../codexBridge';
import { FileSharing } from '../fileSharing';
import { SessionClient } from '../sessionClient';
import { reviewRoot } from '../sharingPolicy';

interface Entry { fileId: string; generation: string; relativePath: string; kind: string }
interface Listing { scopeId: string; entries: Entry[]; nextCursor?: number }
interface Read { lines: { line: number; text: string }[]; revision: number; nextStartLine?: number; nextStartColumn?: number }

suite('PairBridge Codex MCP', function () {
 this.timeout(30000);
 if (process.platform !== 'linux' && process.platform !== 'darwin') { return; }
 for (const ownerRole of ['host', 'guest']) {
  test(`${ownerRole} can approve and revoke real MCP reads without opening a shared tab`, async () => {
   const directory = await mkdtemp(join(tmpdir(), 'pairbridge-mcp-test-'));
   const root = join(directory, 'shared');
   const relay = createRelayServer();
   const host = new SessionClient();
   const guest = new SessionClient();
   const [owner, viewer] = ownerRole === 'host' ? [host, guest] : [guest, host];
   const sharing = new FileSharing(owner);
   const bridge = new CodexBridge(viewer);
   const mcp = new Client({ name: 'pairbridge-test', version: '1.0.0' });
   let editable: vscode.TextEditor | undefined;
   let untitled: vscode.TextDocument | undefined;
   try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'pages'));
    await Promise.all(Array.from({ length: 103 }, (_, index) => writeFile(join(root, 'pages', index + '.txt'), 'sample')));
    const sourcePath = join(root, 'src', 'api.ts');
    const longLine = '\\'.repeat(30000);
    await Promise.all([
     writeFile(sourcePath, 'export const endpoint = "/api/items";\nexport const field = "itemId";'),
     writeFile(join(root, '.env'), 'EXCLUDED=synthetic'),
     writeFile(join(root, 'blocked.ts'), 'const apiKey = "synthetic-credential";'),
     writeFile(join(root, 'large-line.txt'), longLine),
     writeFile(join(directory, 'outside.txt'), 'outside-marker')
    ]);
    await symlink(join(directory, 'outside.txt'), join(root, 'escape.txt'));

    const url = await relay.listen(0);
    await Promise.all([host.connect(url), guest.connect(url)]);
    await host.start('Demo host');
    assert.equal(host.state.kind, 'host');
    const approval = once(host, 'message');
    await guest.join(host.state.inviteCode, 'Demo guest');
    assert.equal((await approval)[0].type, 'session.approvalRequested');
    const joined = once(guest, 'message');
    await host.decide(host.pendingRequests[0].joinRequestId, true);
    assert.equal((await joined)[0].type, 'session.joined');
    const reviewed = (await reviewRoot(root)).scope;
    const available = once(viewer, 'file');
    await sharing.setScope(reviewed);
    assert.equal((await available)[0].type, 'scope.available');

    const path = await bridge.start();
    await mcp.connect(new StdioClientTransport({
     command: 'node', args: [process.env.PAIRBRIDGE_TEST_MCP_ENTRY ?? join(__dirname, '..', 'codexMcp.js'), path]
    }));
    const tools = await mcp.listTools();
    assert.deepEqual(tools.tools.map(tool => tool.name).sort(), ['list_shared_files', 'read_shared_file']);
    assert.ok(tools.tools.every(tool => tool.annotations?.readOnlyHint));
    async function result(name: string, args: Record<string, unknown> = {}) {
     const response = await mcp.callTool({ name, arguments: args });
     const content = response.content;
     assert.ok(Array.isArray(content) && content[0].type === 'text');
     return { failed: response.isError === true, text: content[0].text as string };
    }
    async function successful<T>(name: string, args?: Record<string, unknown>): Promise<T> {
     const response = await result(name, args);
     assert.equal(response.failed, false, response.text);
     return JSON.parse(response.text) as T;
    }
    const denied = await result('list_shared_files');
    assert.equal(denied.failed, true);
    assert.match(denied.text, /allow Codex access/);

    untitled = await vscode.workspace.openTextDocument({ content: 'untitled sample', language: 'plaintext' });
    const selected = once(viewer, 'file');
    await sharing.share(untitled);
    assert.equal((await selected)[0].type, 'file.available');

    await sharing.setCodexAccess(true, reviewed);
    const rootList = await successful<Listing>('list_shared_files');
    assert.ok(!rootList.entries.some(entry => ['.env', 'escape.txt', 'outside.txt'].includes(entry.relativePath)));
    const src = rootList.entries.find(entry => entry.relativePath === 'src')!;
    const nested = await successful<Listing>('list_shared_files', { scopeId: rootList.scopeId, directoryId: src.fileId });
    assert.equal(nested.entries[0].relativePath, 'src/api.ts');
    const pages = rootList.entries.find(entry => entry.relativePath === 'pages')!;
    const directoryInput = { scopeId: rootList.scopeId, directoryId: pages.fileId };
    const firstPage = await successful<Listing>('list_shared_files', directoryInput);
    assert.equal(firstPage.entries.length, 100);
    assert.ok(firstPage.nextCursor);
    const secondPage = await successful<Listing>('list_shared_files', { ...directoryInput, cursor: firstPage.nextCursor });
    assert.equal(new Set([...firstPage.entries, ...secondPage.entries].map(entry => entry.fileId)).size, 103);
    assert.equal(secondPage.nextCursor, undefined);
    const resource = (entry: Entry) => ({ fileId: entry.fileId, generation: entry.generation, scopeId: rootList.scopeId });
    const api = resource(nested.entries[0]);
    const first = await successful<Read>('read_shared_file', { ...api, startLine: 2, endLine: 2 });
    assert.deepEqual(first.lines, [{ line: 2, text: 'export const field = "itemId";' }]);
    assert.equal(sharing.ownedFiles.length, 1, 'MCP reads must create no selected shares or native tabs');
    assert.ok(!vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.scheme === 'pairbridge-shared')));

    editable = await vscode.window.showTextDocument(vscode.Uri.file(sourcePath), { preview: false });
    await editable.edit(builder => builder.insert(new vscode.Position(0, 0), '// unsaved\n'));
    assert.ok(editable.document.isDirty);
    const fresh = await successful<Read>('read_shared_file', { ...api, endLine: 1 });
    assert.equal(fresh.lines[0].text, '// unsaved');
    assert.ok(fresh.revision > first.revision);
    const namedEvent = once(viewer, 'file');
    await sharing.share(editable.document);
    assert.equal((await namedEvent)[0].type, 'file.available');
    const afterShare = await successful<Listing>('list_shared_files');
    const namedEntry = afterShare.entries.find(entry => entry.relativePath === 'src/api.ts')!;
    const named = resource(namedEntry);
    assert.notEqual(named.fileId, api.fileId);
    assert.equal((await successful<Read>('read_shared_file', named)).lines[0].text, '// unsaved');
    const unshared = once(viewer, 'file');
    await sharing.stop(sharing.ownedFiles.find(file => file.fileId === named.fileId));
    assert.equal((await unshared)[0].type, 'file.unshared');
    assert.equal((await result('read_shared_file', named)).failed, true);
    const manual = resource(rootList.entries.find(entry => entry.relativePath.startsWith('untitled/'))!);
    assert.equal((await successful<Read>('read_shared_file', manual)).lines[0].text, 'untitled sample');
    await sharing.stop(sharing.ownedFiles[0]);
    assert.equal((await result('read_shared_file', manual)).failed, true);
    assert.equal((await result('read_shared_file', { ...api, generation: 'stale_generation' })).failed, true);
    assert.equal((await result('read_shared_file', { ...api, path: '/etc/passwd' })).failed, true);
    const blocked = resource(rootList.entries.find(entry => entry.relativePath === 'blocked.ts')!);
    const secret = await result('read_shared_file', blocked);
    assert.equal(secret.failed, true);
    assert.match(secret.text, /possible credential/);
    assert.ok(!secret.text.includes('synthetic-credential'));

    const large = resource(rootList.entries.find(entry => entry.relativePath === 'large-line.txt')!);
    let combined = '';
    let column: number | undefined = 1;
    while (column !== undefined && combined.length < longLine.length) {
     const chunk: Read = await successful<Read>('read_shared_file', { ...large, startColumn: column });
     combined += chunk.lines[0].text;
     column = chunk.nextStartColumn;
    }
    assert.equal(combined, longLine);

    await sharing.setCodexAccess(false);
    assert.match((await result('read_shared_file', api)).text, /allow Codex access/);
    // Human browsing remains available after the separate Codex grant is withdrawn.
    const human = await viewer.request({ protocolVersion: 2, requestId: 'human_list', type: 'tree.list', payload: {
     sessionId: viewer.remoteScopes[0].sessionId, scopeId: rootList.scopeId,
     ownerId: viewer.remoteScopes[0].ownerId, directoryId: src.fileId, cursor: 0
    } });
    assert.equal(human.type, 'tree.entries');
    await sharing.setCodexAccess(true, reviewed);
    await sharing.clearScope();
    assert.equal((await result('read_shared_file', api)).failed, true);
    await viewer.leave();
    assert.match((await result('list_shared_files')).text, /connection closed/);
   } finally {
    await mcp.close();
    bridge.dispose();
    if (editable?.document.isDirty) {
     await vscode.window.showTextDocument(editable.document);
     await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    if (untitled && !untitled.isClosed) {
     await vscode.window.showTextDocument(untitled);
     await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    sharing.dispose();
    host.dispose();
    guest.dispose();
    await relay.close();
    await rm(directory, { recursive: true, force: true });
   }
  });
 }
});
