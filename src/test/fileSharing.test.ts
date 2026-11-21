import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { createRelayServer } from '@pairbridge/server';
import { MAX_DOCUMENT_BYTES, type ServerMessage, type SharedFile } from '@pairbridge/protocol';
import { SessionClient } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { reviewRoot } from '../sharingPolicy';
import { defaultSharingRules } from '@pairbridge/protocol';
import { SharedDocumentProvider, sharedUri } from '../sharedDocumentProvider';

function fileEvent(client: SessionClient, type: ServerMessage['type']): Promise<ServerMessage> {
	return new Promise((resolve, reject) => {
		const listener = (message: ServerMessage) => { if (message.type === type) { clearTimeout(timer); client.off('file', listener); resolve(message); } };
		const timer = setTimeout(() => { client.off('file', listener); reject(new Error(`Missing ${type}`)); }, 5000);
		client.on('file', listener);
	});
}
function messageEvent(client: SessionClient, type: ServerMessage['type']): Promise<void> {
	return new Promise((resolve, reject) => {
		const listener = (message: ServerMessage) => { if (message.type === type) { clearTimeout(timer); client.off('message', listener); resolve(); } };
		const timer = setTimeout(() => { client.off('message', listener); reject(new Error(`Missing ${type}`)); }, 5000);
		client.on('message', listener);
	});
}
function textIs(document: vscode.TextDocument, text: string): Promise<void> {
	if (document.getText() === text) { return Promise.resolve(); }
	return new Promise((resolve, reject) => {
		const listener = vscode.workspace.onDidChangeTextDocument(event => { if (event.document === document && document.getText() === text) { clearTimeout(timer); listener.dispose(); resolve(); } });
		const timer = setTimeout(() => { listener.dispose(); reject(new Error('Remote editor did not refresh')); }, 5000);
	});
}
function approvedState(client: SessionClient) {
	const state = client.state;
	if (state.kind !== 'host' && state.kind !== 'member') { throw new Error('Missing approved membership'); }
	return state;
}
function resource(file: SharedFile) { return { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId }; }
async function publish(client: SessionClient, file: SharedFile, revision: number, content: string, share = false) {
	return client.request({ protocolVersion: 2, requestId: randomUUID(), type: share ? 'file.share' : 'document.snapshot', payload: { ...file, revision, content } });
}

suite('PB-04 selected-file sharing', function () {
	this.timeout(15000);
	let relay: ReturnType<typeof createRelayServer>;
	let host: SessionClient;
	let guest: SessionClient;
	let sharing: FileSharing | undefined;
	let folder: string;
	setup(async () => {
		relay = createRelayServer(); const url = await relay.listen(0);
		host = new SessionClient(); guest = new SessionClient();
		await host.connect(url); await guest.connect(url); await host.start('Host');
		const state = host.state; if (state.kind !== 'host') { throw new Error('Host missing'); }
		const prompt = messageEvent(host, 'session.approvalRequested'); await guest.join(state.inviteCode, 'Guest'); await prompt;
		const joined = messageEvent(guest, 'session.joined'); await host.decide(host.pendingRequests[0].joinRequestId, true); await joined;
		folder = await mkdtemp(join(tmpdir(), 'pairbridge-pb04-'));
  for (const client of [host, guest]) { await client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'scope.set', payload: { sessionId: approvedState(client).sessionId, scopeId: 'test_scope', rules: defaultSharingRules } }); }
	});
	teardown(async () => {
		if (sharing) { await sharing.stop().catch(() => {}); }
		for (const document of vscode.workspace.textDocuments.filter(doc => doc.isDirty)) {
			await vscode.window.showTextDocument(document); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		}
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		// Let native editor cleanup finish before unregistering its content provider.
		if (sharing) { sharing.dispose(); sharing = undefined; }
		host.dispose(); guest.dispose(); await relay.close();
		await rm(folder, { recursive: true, force: true });
	});

	for (const direction of ['host-to-guest', 'guest-to-host']) {
		test(`${direction}: captures initial unsaved local buffer and reflects subsequent typing`, async () => {
			const owner = direction === 'host-to-guest' ? host : guest;
			const viewer = owner === host ? guest : host;
			sharing = new FileSharing(owner, message => { throw new Error(message); }); await sharing.setScope((await reviewRoot(folder)).scope);
			const path = join(folder, 'source.ts'); await writeFile(path, '// saved\n');
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
			const editor = await vscode.window.showTextDocument(document);
			await editor.edit(edit => edit.insert(new vscode.Position(1, 0), '// unsaved\n'));
			assert.equal(document.isDirty, true);
			const available = fileEvent(viewer, 'file.available'); await sharing.share(document); await available;
			const file = viewer.availableFiles[0]; assert.ok(file);
			const initial = await viewer.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: resource(file) });
			assert.equal(initial.type, 'document.snapshot'); if (initial.type === 'document.snapshot') { assert.equal(initial.payload.content, document.getText()); }
			assert.equal(await readFile(path, 'utf8'), '// saved\n');
			const update = fileEvent(viewer, 'document.snapshot');
			await editor.edit(edit => edit.insert(new vscode.Position(2, 0), '// live typing\n'));
			const received = await update; assert.equal(received.type, 'document.snapshot');
			if (received.type === 'document.snapshot') { assert.equal(received.payload.content, document.getText()); assert.ok(received.payload.revision > 1); }
			const ended = fileEvent(viewer, 'file.unshared'); await sharing.stop(); await ended;
			assert.equal(viewer.availableFiles.length, 0);
		});
	}

	test('remote content opens natively, blocks typing, updates the same tab, reopens latest and stops cleanly', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope);
		const state = approvedState(host);
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), relativePath: 'StatusBadge.tsx', languageId: 'typescriptreact' };
		const available = fileEvent(guest, 'file.available'); await publish(host, file, 1, 'export const Badge = <span>One</span>;\n', true); await available;
		const local = await vscode.workspace.openTextDocument({ language: 'typescript' });
		const localEditor = await vscode.window.showTextDocument(local, { viewColumn: vscode.ViewColumn.One });
		const editor = await sharing.open(guest.availableFiles[0]); const document = editor.document;
		assert.notEqual(editor.viewColumn, localEditor.viewColumn);
		assert.equal(document.uri.scheme, 'pairbridge-shared'); assert.equal(document.languageId, 'typescriptreact'); assert.equal(document.isDirty, false);
		const original = document.getText(); await vscode.commands.executeCommand('type', { text: 'forbidden' }); assert.equal(document.getText(), original);
		editor.selection = new vscode.Selection(0, 0, 0, 6); assert.equal(document.getText(editor.selection), 'export');
		await vscode.window.showTextDocument(local);
		await publish(host, file, 3, 'export const Badge = <span>Three</span>;\n'); await textIs(document, 'export const Badge = <span>Three</span>;\n');
		assert.equal(vscode.window.activeTextEditor?.document, local);
		await publish(host, file, 2, 'stale'); assert.equal(document.getText(), 'export const Badge = <span>Three</span>;\n');
		await vscode.window.showTextDocument(document); await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		await publish(host, file, 4, 'export const Badge = <span>Four</span>;\n');
		const reopened = await sharing.open(file); await textIs(reopened.document, 'export const Badge = <span>Four</span>;\n');
		const ended = fileEvent(guest, 'file.unshared'); await host.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.unshare', payload: { ...resource(file), generation: file.generation } }); await ended;
		await textIs(reopened.document, '// PairBridge: this shared file is no longer available.\n');
		assert.equal(reopened.document.isDirty, false); assert.equal(guest.availableFiles.length, 0);
	});

	test('reopening a cached URI through the native editor restores the latest snapshot and subscription', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope);
		const state = approvedState(host);
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), relativePath: 'reopen.ts', languageId: 'typescript' };
		const available = fileEvent(guest, 'file.available'); await publish(host, file, 1, 'const revision = 1;\n', true); await available;
		const editor = await sharing.open(file);
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		// Allow the tab-close event to unsubscribe before publishing while it is closed.
		await new Promise(resolve => setTimeout(resolve, 100));
		await publish(host, file, 2, 'const revision = 2;\n');
		const reopened = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(editor.document.uri));
		await textIs(reopened.document, 'const revision = 2;\n');
		await publish(host, file, 3, 'const revision = 3;\n');
		await textIs(reopened.document, 'const revision = 3;\n');
	});

	test('disposing during share startup cannot advertise a file after disposal', async () => {
		sharing = new FileSharing(host); await sharing.setScope((await reviewRoot(folder)).scope);
		const document = await vscode.workspace.openTextDocument({ content: '// synthetic', language: 'typescript' });
		const pending = sharing.share(document);
		sharing.dispose();
		await assert.rejects(pending, /disposed/);
		assert.equal(guest.availableFiles.length, 0);
	});

	test('a language unavailable in the viewer falls back to readable plain text and keeps updating', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope);
		const state = approvedState(host);
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), relativePath: 'custom.demo', languageId: 'pairbridge-uninstalled-language' };
		const available = fileEvent(guest, 'file.available'); await publish(host, file, 1, 'synthetic custom language', true); await available;
		const editor = await sharing.open(file);
		assert.equal(editor.document.languageId, 'plaintext');
		assert.equal(editor.document.getText(), 'synthetic custom language');
		await publish(host, file, 2, 'custom language update'); await textIs(editor.document, 'custom language update');
	});

	test('simultaneous sharing keeps each owner independent when one stops', async () => {
		sharing = new FileSharing(host); await sharing.setScope((await reviewRoot(folder)).scope);
		const document = await vscode.workspace.openTextDocument({ content: '// host initial\n', language: 'typescript' });
		const source = await vscode.window.showTextDocument(document);
		let available = fileEvent(guest, 'file.available'); await sharing.share(document); await available;
		const hostFile = guest.availableFiles[0];
		await guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: resource(hostFile) });
		const state = approvedState(guest);
		const guestFile: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), relativePath: 'guest.ts', languageId: 'typescript' };
		available = fileEvent(host, 'file.available'); await publish(guest, guestFile, 1, '// guest initial\n', true); await available;
		const remote = await sharing.open(guestFile);
		const changed = fileEvent(guest, 'document.snapshot');
		await source.edit(edit => edit.insert(new vscode.Position(0, 0), '// host live\n')); await changed;
		await publish(guest, guestFile, 2, '// guest live\n'); await textIs(remote.document, '// guest live\n');
		const removed = fileEvent(guest, 'file.unshared'); await sharing.stop(); await removed;
		assert.equal(guest.availableFiles.length, 0);
		assert.equal(host.availableFiles.length, 1);
		await publish(guest, guestFile, 3, '// guest still sharing\n'); await textIs(remote.document, '// guest still sharing\n');
	});

	test('disposing an active owner withdraws its file while the session remains connected', async () => {
		sharing = new FileSharing(host); await sharing.setScope((await reviewRoot(folder)).scope);
		const document = await vscode.workspace.openTextDocument({ content: '// disposable share', language: 'typescript' });
		const available = fileEvent(guest, 'file.available'); await sharing.share(document); await available;
		const removed = fileEvent(guest, 'file.unshared'); sharing.dispose(); await removed;
		assert.equal(guest.availableFiles.length, 0);
		assert.equal(host.state.kind, 'host'); assert.equal(guest.state.kind, 'member');
	});

	test('oversized/binary text is denied and crossing the live UTF-8 limit stops sharing', async () => {
		const reported: string[] = [];
		sharing = new FileSharing(host, message => reported.push(message)); await sharing.setScope((await reviewRoot(folder)).scope);
		for (const content of ['x'.repeat(MAX_DOCUMENT_BYTES + 1), 'binary\0content']) {
			await assert.rejects(sharing.share(await vscode.workspace.openTextDocument({ content })), /256 KiB|Binary/);
		}
		assert.equal(guest.availableFiles.length, 0);
		const document = await vscode.workspace.openTextDocument({ content: 'x'.repeat(MAX_DOCUMENT_BYTES - 1) });
		const editor = await vscode.window.showTextDocument(document);
		const available = fileEvent(guest, 'file.available'); await sharing.share(document); await available;
		const removed = fileEvent(guest, 'file.unshared');
		await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'é')); await removed;
		assert.equal(guest.availableFiles.length, 0);
		assert.ok(reported.some(message => message.includes('256 KiB')));
	});

	test('provider ignores stale/equal snapshots and unknown lifecycle generations', () => {
		const provider = new SharedDocumentProvider();
		const state = approvedState(host);
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: 'f', scopeId: 'test_scope', generation: 'g', relativePath: 'demo.ts', languageId: 'typescript' };
		const uri = provider.expect(file);
		assert.equal(provider.apply({ ...file, revision: 5, content: 'new' }), true);
		assert.equal(provider.apply({ ...file, revision: 4, content: 'old' }), false);
		assert.equal(provider.apply({ ...file, revision: 5, content: 'duplicate' }), false);
		assert.equal(provider.apply({ ...file, generation: 'other', revision: 8, content: 'wrong lifecycle' }), false);
		assert.equal(provider.provideTextDocumentContent(uri), 'new');
		provider.invalidate(file); assert.equal(provider.apply({ ...file, revision: 9, content: 'late' }), false);
		assert.notEqual(provider.provideTextDocumentContent(sharedUri(file)), 'late'); provider.dispose();
	});

	for (const direction of ['host-to-guest', 'guest-to-host']) {
		test(`${direction}: three local buffers stay shared, update independently and stop individually`, async () => {
			const owner = direction === 'host-to-guest' ? host : guest; const viewer = owner === host ? guest : host;
			sharing = new FileSharing(owner); await sharing.setScope((await reviewRoot(folder)).scope);
			const documents: vscode.TextDocument[] = [];
			for (let i = 0; i < 3; i++) {
				const document = await vscode.workspace.openTextDocument({ content: `// ${direction} file ${i}\n`, language: 'typescript' });
				documents.push(document); await vscode.window.showTextDocument(document, { preview: true });
				const available = fileEvent(viewer, 'file.available'); await sharing.share(document); await available;
			}
			assert.equal(sharing.ownedFiles.length, 3); assert.equal(viewer.availableFiles.length, 3);
			for (const document of documents) {
				assert.ok(vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === document.uri.toString() && !tab.isPreview)), 'Shared sources stay pinned when opening other previews');
			}
			await sharing.share(documents[0]); assert.equal(sharing.ownedFiles.length, 3);
			const files = [...viewer.availableFiles];
			assert.equal(new Set(files.map(file => file.relativePath)).size, 3, 'Untitled buffers must have distinct names');
			for (let i = 0; i < 3; i++) {
				const opened = await viewer.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: resource(files[i]) });
				assert.ok(opened.type === 'document.snapshot' && opened.payload.content === documents[i].getText());
			}
			for (let i = 0; i < 3; i++) {
				const editor = await vscode.window.showTextDocument(documents[i], { preview: false });
				const changed = fileEvent(viewer, 'document.snapshot');
				await editor.edit(edit => edit.insert(new vscode.Position(0, 0), `// update ${i}\n`));
				const update = await changed;
				assert.ok(update.type === 'document.snapshot' && update.payload.fileId === files[i].fileId && update.payload.content === documents[i].getText());
			}
			const removed = fileEvent(viewer, 'file.unshared'); await sharing.stop(files[1]); await removed;
			assert.equal(sharing.ownedFiles.length, 2); assert.equal(viewer.availableFiles.length, 2);
			assert.ok(viewer.availableFiles.some(file => file.fileId === files[0].fileId));
			assert.ok(viewer.availableFiles.some(file => file.fileId === files[2].fileId));
		});
	}

	test('viewer keeps three native tabs, chooses its own focus, and loses only an explicitly stopped file', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope); const state = approvedState(host);
		const files: SharedFile[] = Array.from({ length: 3 }, (_, i) => ({ sessionId: state.sessionId, ownerId: state.participantId,
			fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), relativePath: `source-${i}.ts`, languageId: 'typescript' }));
		for (let i = 0; i < 3; i++) { const available = fileEvent(guest, 'file.available'); await publish(host, files[i], 1, `// source ${i}\n`, true); await available; }
		const local = await vscode.workspace.openTextDocument({ content: '// local editable', language: 'typescript' });
		await vscode.window.showTextDocument(local, { viewColumn: vscode.ViewColumn.One });
		const editors: vscode.TextEditor[] = [];
		for (const file of files) { editors.push(await sharing.open(file)); }
		for (const editor of editors) {
			assert.ok(vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === editor.document.uri.toString())));
		}
		assert.equal(new Set(editors.map(editor => editor.viewColumn)).size, 1, 'Reuse the remote editor group for multiple tabs');
		await vscode.window.showTextDocument(editors[2].document);
		const selected = vscode.window.activeTextEditor!.document;
		await publish(host, files[0], 2, '// first changed\n'); await textIs(editors[0].document, '// first changed\n');
		assert.equal(vscode.window.activeTextEditor?.document, selected);
		const unchanged = selected.getText(); await vscode.commands.executeCommand('type', { text: 'blocked' }); assert.equal(selected.getText(), unchanged);
		const removed = fileEvent(guest, 'file.unshared');
		await host.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.unshare', payload: { ...resource(files[1]), generation: files[1].generation } }); await removed;
		await textIs(editors[1].document, '// PairBridge: this shared file is no longer available.\n');
		assert.equal(guest.availableFiles.length, 2);
		await publish(host, files[2], 2, '// third still live\n'); await textIs(editors[2].document, '// third still live\n');
		const ended = messageEvent(guest, 'session.ended'); await host.leave(); await ended;
		for (const editor of editors) { await textIs(editor.document, '// PairBridge: this shared file is no longer available.\n'); }
		assert.equal(guest.availableFiles.length, 0);
	});

	test('a failing live file stops alone and pending edits to other files converge', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope);
		const good = await vscode.workspace.openTextDocument({ content: '// safe\n', language: 'typescript' });
		const oversized = await vscode.workspace.openTextDocument({ content: 'x'.repeat(MAX_DOCUMENT_BYTES - 1) });
		for (const document of [good, oversized]) { const available = fileEvent(host, 'file.available'); await sharing.share(document); await available; }
		const goodFile = host.availableFiles[0];
		await host.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: resource(goodFile) });
		const removed = fileEvent(host, 'file.unshared');
		const badEditor = await vscode.window.showTextDocument(oversized); await badEditor.edit(edit => edit.insert(new vscode.Position(0, 0), 'XX'));
		const goodEditor = await vscode.window.showTextDocument(good);
		const changed = fileEvent(host, 'document.snapshot'); await goodEditor.edit(edit => edit.insert(new vscode.Position(0, 0), '// live\n'));
		await removed; const update = await changed;
		assert.ok(update.type === 'document.snapshot' && update.payload.fileId === goodFile.fileId && update.payload.content === good.getText());
		assert.equal(sharing.ownedFiles.length, 1); assert.equal(host.availableFiles.length, 1);
	});

	test('continuous edits to one file do not starve other dirty files in the shared publish queue', async () => {
		sharing = new FileSharing(host); await sharing.setScope((await reviewRoot(folder)).scope);
		const documents: vscode.TextDocument[] = [];
		for (let i = 0; i < 3; i++) {
			const document = await vscode.workspace.openTextDocument({ content: `// queue ${i}\n`, language: 'typescript' }); documents.push(document);
			const available = fileEvent(guest, 'file.available'); await sharing.share(document); await available;
		}
		const files = [...guest.availableFiles];
		for (const file of files) { await guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: resource(file) }); }
		const received = new Map<string, string>(); const duringTyping = new Set<string>(); let typing = true;
		const receive = (message: ServerMessage) => {
			if (message.type === 'document.snapshot') { received.set(message.payload.fileId, message.payload.content); if (typing) { duringTyping.add(message.payload.fileId); } }
		};
		guest.on('file', receive);
		try {
			const edit = new vscode.WorkspaceEdit();
			for (const document of documents) { edit.insert(document.uri, new vscode.Position(0, 0), '// dirty\n'); }
			assert.equal(await vscode.workspace.applyEdit(edit), true);
			const editor = await vscode.window.showTextDocument(documents[0]);
			for (let i = 0; i < 40; i++) { await editor.edit(change => change.insert(new vscode.Position(0, 0), '// typing\n')); await new Promise(resolve => setTimeout(resolve, 40)); }
			typing = false;
			assert.ok(duringTyping.has(files[1].fileId) && duringTyping.has(files[2].fileId), 'Other files must publish before continuous typing stops');
			await new Promise<void>((resolve, reject) => {
				const converged = () => documents.every((document, i) => received.get(files[i].fileId) === document.getText());
				if (converged()) { resolve(); return; }
				const check = () => { if (converged()) { clearTimeout(timer); guest.off('file', check); resolve(); } };
				const timer = setTimeout(() => { guest.off('file', check); reject(new Error('Multiple files did not converge')); }, 5000);
				guest.on('file', check);
			});
		} finally { guest.off('file', receive); }
	});
});
