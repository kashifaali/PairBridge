import * as vscode from 'vscode';

export const demoSharedUri = vscode.Uri.parse('pairbridge:/demo/StatusBadge.tsx');

export class DemoSharedDocumentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
	private revision = 1;
	private readonly changes = new vscode.EventEmitter<vscode.Uri>();
	readonly onDidChange = this.changes.event;

	provideTextDocumentContent(): string {
		return [
			'// PairBridge PB-01: local simulation of a participant\'s shared file.',
			'// Read-only: select and copy normally. No local backing file is used.',
			`// Demo revision: ${this.revision}`,
			'',
			'export function StatusBadge() {',
			'  return (',
			'    <span role="status">',
			`      Shared code · revision ${this.revision}`,
			'    </span>',
			'  );',
			'}',
			''
		].join('\n');
	}

	update(): number {
		this.revision += 1;
		this.changes.fire(demoSharedUri);
		return this.revision;
	}

	dispose(): void {
		this.changes.dispose();
	}
}
