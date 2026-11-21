import * as assert from 'assert';
import * as vscode from 'vscode';
import { demoSharedUri } from '../demoSharedDocumentProvider';
import { validateIncomingServerMessage } from '../protocol';

async function openDemo(): Promise<vscode.TextEditor> {
	await vscode.commands.executeCommand('pairbridge.openDemoSharedFile');
	const editor = vscode.window.activeTextEditor;
	assert.ok(editor, 'The command should open a native text editor');
	assert.strictEqual(editor.document.uri.toString(), demoSharedUri.toString());
	return editor;
}

function revision(document: vscode.TextDocument): number {
	const match = /Demo revision: (\d+)/.exec(document.getText());
	assert.ok(match, 'The document should have a visible revision');
	return Number(match[1]);
}

function waitForRevision(document: vscode.TextDocument, expected: number): Promise<void> {
	if (revision(document) === expected) {
		return Promise.resolve();
	}
	return new Promise<void>((resolve, reject) => {
		const listener = vscode.workspace.onDidChangeTextDocument(event => {
			if (event.document === document && revision(document) === expected) {
				clearTimeout(timeout);
				listener.dispose();
				resolve();
			}
		});
		const timeout = setTimeout(() => {
			listener.dispose();
			reject(new Error(`Timed out waiting for revision ${expected}`));
		}, 5000);
	});
}

async function updateAndWait(document: vscode.TextDocument): Promise<void> {
	await Promise.all([
		waitForRevision(document, revision(document) + 1),
		vscode.commands.executeCommand('pairbridge.updateDemoSharedFile')
	]);
}

suite('PB-01 native shared document', function () {
	this.timeout(10000);

	teardown(async () => {
		for (const document of vscode.workspace.textDocuments.filter(doc => doc.isDirty)) {
			await vscode.window.showTextDocument(document);
			await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		}
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});

	test('updating before the first open retains the latest in-memory content', async () => {
		assert.ok(!vscode.workspace.textDocuments.some(doc => doc.uri.scheme === 'pairbridge'));
		await vscode.commands.executeCommand('pairbridge.updateDemoSharedFile');
		const { document } = await openDemo();
		assert.strictEqual(revision(document), 2);
		assert.strictEqual(document.languageId, 'typescriptreact');
		assert.strictEqual(document.isUntitled, false);
		assert.strictEqual(document.isDirty, false);
	});

	test('opens beside an editable document and rejects edits to the shared document', async () => {
		const local = await vscode.workspace.openTextDocument({ language: 'typescript' });
		const localEditor = await vscode.window.showTextDocument(local, { viewColumn: vscode.ViewColumn.One });
		const sharedEditor = await openDemo();
		assert.notStrictEqual(sharedEditor.viewColumn, localEditor.viewColumn);
		assert.ok(vscode.window.visibleTextEditors.some(editor => editor.document === local));

		const original = sharedEditor.document.getText();
		await vscode.commands.executeCommand('type', { text: 'forbidden' });
		assert.strictEqual(sharedEditor.document.getText(), original);
		assert.strictEqual(sharedEditor.document.isDirty, false);

		sharedEditor.selection = new vscode.Selection(0, 0, 0, 13);
		assert.strictEqual(sharedEditor.document.getText(sharedEditor.selection), '// PairBridge');
		await vscode.window.showTextDocument(local);
		assert.strictEqual(await localEditor.edit(edit => edit.insert(new vscode.Position(0, 0), '// local edit')), true);
		await updateAndWait(sharedEditor.document);
		assert.strictEqual(vscode.window.activeTextEditor?.document, local);
	});

	test('repeated updates refresh the same open document without making it dirty', async () => {
		const editor = await openDemo();
		const document = editor.document;
		const initialRevision = revision(document);
		await updateAndWait(document);
		await updateAndWait(document);
		assert.strictEqual(revision(document), initialRevision + 2);
		assert.strictEqual(vscode.window.activeTextEditor?.document, document);
		assert.strictEqual(document.isDirty, false);
	});

	test('closing and reopening retains the latest revision', async () => {
		const { document } = await openDemo();
		await updateAndWait(document);
		const latestRevision = revision(document);
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		assert.ok(!vscode.window.visibleTextEditors.some(editor => editor.document.uri.scheme === 'pairbridge'));
		await vscode.commands.executeCommand('pairbridge.updateDemoSharedFile');
		const reopened = (await openDemo()).document;
		await waitForRevision(reopened, latestRevision + 1);
		assert.strictEqual(reopened.isDirty, false);
	});
});

suite('PB-02 extension protocol boundary', () => {
	test('uses the shared contract for snapshots and rejects unexpected fields', () => {
		const snapshot = {
			protocolVersion: 2, requestId: 'request_1', type: 'document.snapshot',
			payload: {
				sessionId: 'session_1', ownerId: 'participant_guest', fileId: 'file_1',
				scopeId: 'test_scope', generation: 'generation_1', revision: 1, relativePath: 'src/demo.ts',
				languageId: 'typescript', content: '// unsaved code\n'
			}
		};
		assert.strictEqual(validateIncomingServerMessage(snapshot).ok, true);
		const rejected = validateIncomingServerMessage({ ...snapshot, role: 'host' });
		assert.deepStrictEqual(rejected, {
			ok: false, error: { code: 'INVALID_MESSAGE', message: 'Message does not match PairBridge protocol v2.' }
		});
	});
});
