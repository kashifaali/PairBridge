import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { mkdtemp, writeFile, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { SharedFile, ServerMessage } from '@pairbridge/protocol';
import { faultRelay } from '@pairbridge/server/out/test/faultRelay';
import { SessionClient, SessionRequestError } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { reviewRoot } from '../sharingPolicy';
import { defaultSharingRules } from '@pairbridge/protocol';
import { sharedUri } from '../sharedDocumentProvider';

type MessageEvent = 'file' | 'message';
function next(client: SessionClient, type: ServerMessage['type'], event: MessageEvent = 'message'): Promise<ServerMessage> {
	return new Promise((resolve, reject) => {
		const receive = (message: ServerMessage) => { if (message.type === type) { clearTimeout(timer); client.off(event, receive); resolve(message); } };
		const timer = setTimeout(() => { client.off(event, receive); reject(new Error(`Missing ${type}`)); }, 5000);
		client.on(event, receive);
	});
}
function disconnected(client: SessionClient): Promise<void> { return new Promise(resolve => client.once('disconnected', () => resolve())); }
function identity(client: SessionClient) { const state = client.state; if (state.kind !== 'host' && state.kind !== 'member') { throw new Error('Missing membership'); } return state; }
function stateKind(client: SessionClient): string { return client.state.kind; }
async function textIs(document: vscode.TextDocument, content: string): Promise<void> {
	if (document.getText() === content) { return; }
	await new Promise<void>((resolve, reject) => {
		const listener = vscode.workspace.onDidChangeTextDocument(event => { if (event.document === document && document.getText() === content) { clearTimeout(timer); listener.dispose(); resolve(); } });
		const timer = setTimeout(() => { listener.dispose(); reject(new Error('Editor did not converge')); }, 5000);
	});
}
const burstResults: object[] = [];

suite('PB-05 E2/E3/E4 experiments', function () {
	this.timeout(25000);
	let relay: Awaited<ReturnType<typeof faultRelay>>;
	let host: SessionClient;
	let guest: SessionClient;
	let sharing: FileSharing | undefined;
	let folder: string;
	async function approve() {
		const pending = host.pendingRequests[0]; const joined = next(guest, 'session.joined');
		await host.decide(pending.joinRequestId, true); await joined;
	}
	async function joinPending() {
		const state = host.state; if (state.kind !== 'host') { throw new Error('Missing host'); }
		const prompt = next(host, 'session.approvalRequested'); await guest.join(state.inviteCode, 'Viewer'); await prompt;
	}
	async function publish(file: SharedFile, revision: number, content: string, first = false) {
		return host.request({ protocolVersion: 2, requestId: randomUUID(), type: first ? 'file.share' : 'document.snapshot', payload: { ...file, revision, content } });
	}
	async function offered(content = 'revision one') {
		const state = identity(host);
		await host.request({ protocolVersion: 2, requestId: randomUUID(), type: 'scope.set', payload: { sessionId: state.sessionId, scopeId: 'test_scope', rules: defaultSharingRules } });
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: randomUUID(), scopeId: 'test_scope', generation: randomUUID(), relativePath: 'example.ts', languageId: 'typescript' };
		const available = next(guest, 'file.available', 'file'); await publish(file, 1, content, true); await available;
		return file;
	}
	setup(async () => {
		relay = await faultRelay(); host = new SessionClient(); guest = new SessionClient();
		await host.connect(relay.url); await guest.connect(relay.url); await host.start('Owner'); await joinPending(); await approve();
		folder = await mkdtemp(join(tmpdir(), 'pairbridge-e4-'));
	});
	teardown(async () => {
		if (sharing) { await sharing.stop().catch(() => {}); }
		for (const document of vscode.workspace.textDocuments.filter(doc => doc.isDirty)) { await vscode.window.showTextDocument(document); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		if (sharing) { sharing.dispose(); sharing = undefined; }
		host.dispose(); guest.dispose(); await relay.close();
		await rm(folder, { recursive: true, force: true });
	});
	suiteTeardown(async () => {
		if (process.env.PAIRBRIDGE_PB05_EDITOR_RESULTS) { await writeFile(process.env.PAIRBRIDGE_PB05_EDITOR_RESULTS, JSON.stringify({ experiment: 'PB-05 E4 native typing', node: process.version, editor: vscode.version,
			topology: 'VS Code host + production FileSharing source controller + synthetic local file + test relay + remote client on loopback; no remote editor rendering measured.', cases: burstResults }, null, 2) + '\n'); }
	});

	test('E2 dropped updates recover through full resync; delayed/duplicate/lifecycle snapshots stay rejected', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope); const file = await offered(); const editor = await sharing.open(file);
		relay.dropUpdates(true); await publish(file, 3, 'latest unsaved buffer');
		assert.equal(editor.document.getText(), 'revision one');
		await sharing.resync(editor.document.uri); await textIs(editor.document, 'latest unsaved buffer');
		const replay = next(guest, 'document.snapshot', 'file'); relay.replaySnapshot({ ...file, revision: 1, content: 'old replay' }); await replay;
		assert.equal(sharing.provider.provideTextDocumentContent(editor.document.uri), 'latest unsaved buffer');
		const unknown = next(guest, 'document.snapshot', 'file'); relay.replaySnapshot({ ...file, generation: 'wrong_lifecycle', revision: 9, content: 'wrong' }); await unknown;
		assert.equal(sharing.provider.provideTextDocumentContent(editor.document.uri), 'latest unsaved buffer');
	});

	test('E3 reviewed scope switch during a held read cannot restore an old cached document', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope);
		const file = await offered('synthetic old-scope content'); relay.delayReads(true);
		const rejected = assert.rejects(sharing.open(file), /changed|discarded|shared/);
		await relay.waitForHeld();
		const removed = next(guest, 'file.unshared', 'file');
		await host.request({ protocolVersion: 2, requestId: randomUUID(), type: 'scope.set', payload: { sessionId: file.sessionId, scopeId: 'replacement_scope', rules: defaultSharingRules } }); await removed;
		relay.delayReads(false); relay.releaseReads(); await rejected;
		assert.equal(sharing.provider.fileFor(sharedUri(file)), undefined);
		assert.ok(!sharing.provider.provideTextDocumentContent(sharedUri(file)).includes('synthetic old-scope content'));
		assert.equal(guest.availableFiles.length, 0);
	});

	test('E3 revoke during a held read discards a valid-but-late content response', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope); const file = await offered('synthetic private content');
		relay.delayReads(true);
		const rejected = assert.rejects(sharing.open(file), /changed|discarded|approval/);
		await relay.waitForHeld(); const revoked = next(guest, 'session.revoked');
		await host.request({ protocolVersion: 2, requestId: randomUUID(), type: 'session.revoke', payload: { sessionId: identity(host).sessionId, participantId: identity(guest).participantId } });
		await revoked; relay.delayReads(false); relay.releaseReads(); await rejected;
		assert.equal(stateKind(guest), 'idle'); assert.equal(sharing.provider.fileFor(sharedUri(file)), undefined);
		assert.equal(sharing.provider.provideTextDocumentContent(sharedUri(file)).includes('synthetic private content'), false);
		await assert.rejects(guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId } }), error => error instanceof SessionRequestError && error.code === 'NOT_AUTHORIZED');
	});

	test('E2 interrupted transport clears cached text; reconnect requires new approval and fresh source truth', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope); const old = await offered(); const editor = await sharing.open(old);
		const hostLost = disconnected(host); const guestLost = disconnected(guest); relay.interrupt(); await Promise.all([hostLost, guestLost]);
		await textIs(editor.document, '// PairBridge: this shared file is no longer available.\n');
		assert.equal(stateKind(host), 'idle'); assert.equal(stateKind(guest), 'idle');
		await host.connect(relay.url); await guest.connect(relay.url); await host.start('Owner again'); await joinPending();
		await assert.rejects(guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: { sessionId: identity(host).sessionId, ownerId: identity(host).participantId, fileId: old.fileId } }), error => error instanceof SessionRequestError && error.code === 'APPROVAL_REQUIRED');
		await approve(); const fresh = await offered('fresh owner buffer');
		await assert.rejects(sharing.resync(editor.document.uri), /rejoin|approval|available/);
		const reopened = await sharing.open(fresh); await textIs(reopened.document, 'fresh owner buffer');
		assert.notEqual(fresh.generation, old.generation);
	});

	test('E2 viewer-only transport loss requires reapproval and resubscribes to the still-live owner latest revision', async () => {
		sharing = new FileSharing(guest); await sharing.setScope((await reviewRoot(folder)).scope); const file = await offered(); const oldId = identity(guest).participantId;
		const editor = await sharing.open(file);
		const lost = disconnected(guest); relay.interruptLastConnection(); await lost;
		await textIs(editor.document, '// PairBridge: this shared file is no longer available.\n');
		assert.equal(stateKind(host), 'host'); await publish(file, 8, 'latest owner text while viewer disconnected');
		await guest.connect(relay.url); await joinPending();
		await assert.rejects(guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId } }), error => error instanceof SessionRequestError && error.code === 'APPROVAL_REQUIRED');
		const available = next(guest, 'file.available', 'file'); await approve(); await available;
		assert.notEqual(identity(guest).participantId, oldId);
		const reopened = await sharing.open(guest.availableFiles[0]);
		await textIs(reopened.document, 'latest owner text while viewer disconnected');
	});

	test('E3 owner controller rejects excluded/outside sources and stops a live retargeted symlink', async () => {
		const outside = await mkdtemp(join(tmpdir(), 'pairbridge-outside-'));
		const config = vscode.workspace.getConfiguration('pairbridge');
		const prior = config.inspect<string>('shareRoot')?.globalValue;
		const oldExclusions = config.inspect<string[]>('excludedNames')?.globalValue;
		sharing = new FileSharing(host); await sharing.setScope((await reviewRoot(folder)).scope);
		const contents: string[] = [];
		const received = (message: ServerMessage) => { if (message.type === 'document.snapshot') { contents.push(message.payload.content); } };
		guest.on('file', received);
		try {
			await config.update('shareRoot', folder, vscode.ConfigurationTarget.Global);
			await sharing.setScope((await reviewRoot(folder)).scope);
			await writeFile(join(folder, '.env'), 'SYNTHETIC_ONLY=private');
			await writeFile(join(outside, 'secret.ts'), '// synthetic outside boundary');
			await assert.rejects(sharing.share(await vscode.workspace.openTextDocument(vscode.Uri.file(join(folder, '.env')))), /excluded/);
			await assert.rejects(sharing.share(await vscode.workspace.openTextDocument(vscode.Uri.file(join(outside, 'secret.ts')))), /outside/);
			assert.equal(guest.availableFiles.length, 0);
			await writeFile(join(folder, 'safe.ts'), '// allowed buffer');
			const alias = join(folder, 'alias.ts'); await writeFile(alias, '// allowed buffer');
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(alias));
			const editor = await vscode.window.showTextDocument(document);
			const available = next(guest, 'file.available', 'file'); await sharing.share(document); await available;
			const file = guest.availableFiles[0]; await guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId } });
			const removed = next(guest, 'file.unshared', 'file');
			await unlink(alias); await symlink(join(outside, 'secret.ts'), alias);
			await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// edited\n')); await removed;
			assert.equal(guest.availableFiles.length, 0);
			assert.ok(!contents.some(content => content.includes('synthetic outside boundary')));
		} finally {
			guest.off('file', received);
			await config.update('shareRoot', prior, vscode.ConfigurationTarget.Global);
			await config.update('excludedNames', oldExclusions, vscode.ConfigurationTarget.Global);
			await rm(outside, { recursive: true, force: true });
		}
	});

	for (const bytes of [8 * 1024, 128 * 1024]) {
		test(`E4 sustained typing (${bytes} bytes) publishes before typing stops, with bounded coalescing`, async () => {
			sharing = new FileSharing(host); await sharing.setScope((await reviewRoot(folder)).scope); const path = join(folder, 'synthetic.ts'); await writeFile(path, '// synthetic\n' + 'x'.repeat(bytes - 13));
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path)); const editor = await vscode.window.showTextDocument(document);
			const available = next(guest, 'file.available', 'file'); await sharing.share(document); await available;
			const file = guest.availableFiles[0]; await guest.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.open', payload: { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId } });
			let received = ''; let deliveries = 0; let beforeStop = 0; let typing = true; let latestEditAt = 0;
			const ages: number[] = []; const before = process.memoryUsage(); const start = performance.now();
			const receive = (message: ServerMessage) => { if (message.type === 'document.snapshot') { received = message.payload.content; deliveries++; if (typing) { beforeStop++; } ages.push(performance.now() - latestEditAt); } };
			guest.on('file', receive);
			try {
				for (let i = 0; i < 30; i++) { latestEditAt = performance.now(); await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '// edit\n')); await new Promise(resolve => setTimeout(resolve, 40)); }
				typing = false; const finalEditAt = latestEditAt;
				await new Promise<void>((resolve, reject) => {
					if (received === document.getText()) { resolve(); return; }
					const check = () => { if (received === document.getText()) { clearTimeout(timer); guest.off('file', check); resolve(); } };
					const timer = setTimeout(() => { guest.off('file', check); reject(new Error('Typing did not converge')); }, 5000);
					guest.on('file', check);
				});
				assert.ok(beforeStop > 0, 'Coalescing must not wait for typing to stop'); assert.ok(deliveries < 30, 'Do not queue one snapshot per keystroke');
				assert.equal(received, document.getText()); const after = process.memoryUsage();
				burstResults.push({ initialContentBytes: bytes, edits: 30, deliveredSnapshots: deliveries, deliveriesDuringTyping: beforeStop,
					elapsedMs: Number((performance.now() - start).toFixed(2)), lastEditToConvergenceMs: Number((performance.now() - finalEditAt).toFixed(2)),
					latestEditAgeAtReceiptMs: ages.map(age => Number(age.toFixed(2))),
					unforcedGcProcessMemoryDeltaBytes: { heapUsed: after.heapUsed - before.heapUsed, rss: after.rss - before.rss }, converged: true });
			} finally { guest.off('file', receive); }
		});
	}
});
