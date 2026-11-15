import * as vscode from 'vscode';
import { DemoSharedDocumentProvider, demoSharedUri } from './demoSharedDocumentProvider';
import { registerSessionCommands } from './sessionCommands';

export function activate(context: vscode.ExtensionContext) {
	registerSessionCommands(context);
	const provider = new DemoSharedDocumentProvider();

	context.subscriptions.push(
		provider,
		vscode.workspace.registerTextDocumentContentProvider(demoSharedUri.scheme, provider),
		vscode.commands.registerCommand('pairbridge.openDemoSharedFile', async () => {
			const viewColumn = vscode.window.activeTextEditor
				? vscode.ViewColumn.Beside
				: vscode.ViewColumn.One;
			const document = await vscode.workspace.openTextDocument(demoSharedUri);
			const tsxDocument = await vscode.languages.setTextDocumentLanguage(document, 'typescriptreact');
			await vscode.window.showTextDocument(tsxDocument, { viewColumn, preview: false });
		}),
		vscode.commands.registerCommand('pairbridge.updateDemoSharedFile', () => {
			const revision = provider.update();
			void vscode.window.showInformationMessage(`PairBridge demo updated to revision ${revision}.`);
		})
	);
}
