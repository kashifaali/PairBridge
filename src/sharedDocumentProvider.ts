import * as vscode from 'vscode';
import type { DocumentSnapshot, SharedFile } from '@pairbridge/protocol';

type Snapshot = DocumentSnapshot['payload'];
export const sharedScheme = 'pairbridge-shared';
export function sharedUri(file: SharedFile): vscode.Uri {
	return vscode.Uri.from({ scheme: sharedScheme, path: `/${file.sessionId}/${file.ownerId}/${file.scopeId}/${file.fileId}/${file.generation}/[Shared] ${file.relativePath.split('/').pop()}` });
}

export class SharedDocumentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
	private readonly changes = new vscode.EventEmitter<vscode.Uri>();
	readonly onDidChange = this.changes.event;
	private readonly files = new Map<string, { file: SharedFile; snapshot?: Snapshot; revision?: number }>();

	expect(file: SharedFile): vscode.Uri {
		const uri = sharedUri(file);
		if (!this.files.has(uri.toString())) { this.files.set(uri.toString(), { file }); }
		return uri;
	}

	apply(snapshot: Snapshot): boolean {
		const uri = sharedUri(snapshot);
		const entry = this.files.get(uri.toString());
		if (!entry || entry.file.relativePath !== snapshot.relativePath || entry.file.languageId !== snapshot.languageId
			|| (entry.revision !== undefined && (snapshot.revision < entry.revision || (snapshot.revision === entry.revision && !!entry.snapshot)))) { return false; }
		entry.snapshot = snapshot; entry.revision = snapshot.revision;
		this.changes.fire(uri);
		return true;
	}

 suspend(uri: vscode.Uri): void {
  const entry = this.files.get(uri.toString());
  if (entry) { entry.snapshot = undefined; this.changes.fire(uri); }
 }
 isLive(uri: vscode.Uri): boolean { return !!this.files.get(uri.toString())?.snapshot; }
 invalidateScope(ownerId: string, scopeId: string): void {
  for (const entry of [...this.files.values()]) { if (entry.file.ownerId === ownerId && entry.file.scopeId === scopeId) { this.invalidate(entry.file); } }
 }
	refresh(uri: vscode.Uri): void { if (this.files.has(uri.toString())) { this.changes.fire(uri); } }

	fileFor(uri: vscode.Uri): SharedFile | undefined { return this.files.get(uri.toString())?.file; }

	invalidate(file?: Pick<SharedFile, 'sessionId' | 'ownerId' | 'fileId' | 'generation'>): void {
		for (const [key, entry] of this.files) {
			if (file && (entry.file.sessionId !== file.sessionId || entry.file.ownerId !== file.ownerId
				|| entry.file.fileId !== file.fileId || entry.file.generation !== file.generation)) { continue; }
			this.files.delete(key);
			this.changes.fire(sharedUri(entry.file));
		}
	}

	provideTextDocumentContent(uri: vscode.Uri): string {
		const entry = this.files.get(uri.toString());
		return entry?.snapshot?.content ?? '// PairBridge: this shared file is no longer available.\n';
	}

	dispose(): void { this.files.clear(); this.changes.dispose(); }
}
