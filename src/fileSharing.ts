import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { documentSnapshotSchema, MAX_DOCUMENT_BYTES, MAX_SHARED_FILES_PER_OWNER, relativePathSchema, type SharedFile, type ServerMessage } from '@pairbridge/protocol';
import { SessionClient } from './sessionClient';
import { resolveSharingFile, type ResolvedShare } from './sharingPolicy';
import { SharedDocumentProvider, sharedScheme, sharedUri } from './sharedDocumentProvider';

interface LocalShare { document: vscode.TextDocument; file: SharedFile; revision: number; source?: ResolvedShare; ready: boolean }

// Captures only the explicitly selected editor buffer. Never traverses a workspace or reads arbitrary paths.
export class FileSharing implements vscode.Disposable {
	readonly provider = new SharedDocumentProvider();
	private readonly local = new Map<string, LocalShare>();
	private readonly pending = new Set<LocalShare>();
	private readonly changes = new vscode.EventEmitter<void>();
	readonly onDidChangeShares = this.changes.event;
	get ownedFiles(): SharedFile[] { return [...this.local.values()].map(local => local.file); }
	isSharing(uri: vscode.Uri): boolean { return this.local.has(uri.toString()); }
	private timer?: ReturnType<typeof setTimeout>;
	private publishing = false;
	private disposed = false;
	private epoch = 0;
	private readonly viewing = new Map<string, SharedFile>();
	private readonly subscriptions: vscode.Disposable[];
	private readonly onFile = (message: ServerMessage) => {
		if (message.type === 'document.snapshot') { this.provider.apply(message.payload); }
		if (message.type === 'file.unshared') {
			for (const [key, file] of this.viewing) {
				if (file.sessionId === message.payload.sessionId && file.ownerId === message.payload.ownerId
					&& file.fileId === message.payload.fileId && file.generation === message.payload.generation) { this.viewing.delete(key); }
			}
			this.provider.invalidate(message.payload);
		}
	};
	private readonly onState = () => {
		const state = this.client.state;
		if (state.kind !== 'host' && state.kind !== 'member') { this.clear(); }
	};

	constructor(readonly client: SessionClient, private readonly report: (message: string) => void = () => {}) {
		client.on('file', this.onFile);
		client.on('state', this.onState);
		this.subscriptions = [
			vscode.workspace.registerTextDocumentContentProvider(sharedScheme, this.provider),
			vscode.workspace.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration('pairbridge')) { for (const local of this.local.values()) { this.schedule(local); } }
			}),
			vscode.workspace.onDidChangeTextDocument(event => {
				const local = this.local.get(event.document.uri.toString());
				if (local && event.contentChanges.length) { this.schedule(local); }
			}),
			vscode.workspace.onDidCloseTextDocument(document => {
				const local = this.local.get(document.uri.toString());
				if (local) { void this.stop(local.file).catch(error => this.report(String(error))); }
			}),
			vscode.window.tabGroups.onDidChangeTabs(event => {
				for (const tab of event.closed) {
					if (!(tab.input instanceof vscode.TabInputText)) { continue; }
					const uri = tab.input.uri;
					const file = this.provider.fileFor(uri);
					const stillOpen = vscode.window.tabGroups.all.some(group => group.tabs.some(other => other.input instanceof vscode.TabInputText && other.input.uri.toString() === uri.toString()));
					if (file && !stillOpen) { this.viewing.delete(uri.toString()); void this.requestResource('file.unsubscribe', file).catch(() => {}); }
				}
				for (const tab of event.opened) {
					if (!(tab.input instanceof vscode.TabInputText)) { continue; }
					const uri = tab.input.uri;
					const file = this.provider.fileFor(uri);
					if (file && !this.viewing.has(uri.toString())) {
						// Native navigation can reopen a cached URI without using our open command.
						this.viewing.set(uri.toString(), file);
						void this.resync(uri).catch(error => {
							this.viewing.delete(uri.toString());
							if (!this.disposed) { this.provider.invalidate(file); this.report(error instanceof Error ? error.message : 'Shared file could not reopen.'); }
						});
					}
				}
			})
		];
	}

	async share(document: vscode.TextDocument): Promise<void> {
		const state = this.identity();
		if (!['file', 'untitled'].includes(document.uri.scheme) || document.isClosed) { throw new Error('Select a local text file or untitled editor to share.'); }
		const key = document.uri.toString();
		const existing = this.local.get(key);
		if (existing) { this.schedule(existing); return; }
		if (this.local.size >= MAX_SHARED_FILES_PER_OWNER) { throw new Error('You can share at most 10 files. Stop sharing one first.'); }
		const source = await (document.uri.scheme === 'file' ? this.resolveSource(document) : Promise.resolve(undefined));
		const relativePath = source?.relativePath ?? document.uri.path.split('/').pop() ?? 'Untitled.txt';
		relativePathSchema.parse(relativePath);
		this.checkContent(document.getText());
		this.identity();
		// Pin selected source tabs so switching a preview does not unload an earlier share.
		const sourceEditor = vscode.window.visibleTextEditors.find(editor => editor.document === document);
		await vscode.window.showTextDocument(document, { preview: false, preserveFocus: true, viewColumn: sourceEditor?.viewColumn });
		if (source) {
			const checked = await this.resolveSource(document);
			if (checked.realPath !== source.realPath || checked.root !== source.root || checked.relativePath !== source.relativePath) { throw new Error('Sharing source changed while starting. Select it again.'); }
		}
		const current = this.identity();
		if (document.isClosed) { throw new Error('The source editor closed while starting. Select it again.'); }
		if (current.sessionId !== state.sessionId || current.participantId !== state.participantId) { throw new Error('Session changed. Select the file again.'); }
		if (this.local.has(key)) { return; }
		if (this.local.size >= MAX_SHARED_FILES_PER_OWNER) { throw new Error('You can share at most 10 files. Stop sharing one first.'); }
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, fileId: randomUUID(), generation: randomUUID(), relativePath, languageId: document.languageId };
		const initialContent = document.getText(); this.checkContent(initialContent);
		const local: LocalShare = { document, file, revision: 1, source, ready: false };
		this.local.set(key, local); this.changes.fire();
		try {
			await this.client.request({ protocolVersion: 1, requestId: randomUUID(), type: 'file.share', payload: { ...file, revision: 1, content: initialContent } });
			this.identity();
			if (this.local.get(key) !== local) { throw new Error('Sharing stopped while starting. Select the file again.'); }
			local.ready = true;
		} catch (error) {
			if (this.local.get(key) === local) { this.local.delete(key); this.pending.delete(local); this.changes.fire(); }
			throw error;
		}
	}

	async stop(file?: SharedFile): Promise<void> {
		const selected = [...this.local.values()].filter(local => !file || sharedUri(local.file).toString() === sharedUri(file).toString());
		for (const local of selected) { this.local.delete(local.document.uri.toString()); this.pending.delete(local); }
		if (!this.pending.size) { clearTimeout(this.timer); this.timer = undefined; }
		if (selected.length) { this.changes.fire(); }
		const state = this.client.state;
		for (const local of selected) {
			if ((state.kind === 'host' || state.kind === 'member') && state.sessionId === local.file.sessionId) {
				await this.client.request({ protocolVersion: 1, requestId: randomUUID(), type: 'file.unshare', payload: {
					sessionId: local.file.sessionId, ownerId: local.file.ownerId, fileId: local.file.fileId, generation: local.file.generation
				} });
			}
		}
	}

	async open(file: SharedFile): Promise<vscode.TextEditor> {
		const state = this.identity();
		if (file.sessionId !== state.sessionId || !this.client.availableFiles.some(item => sharedUri(item).toString() === sharedUri(file).toString())) { throw new Error('This file is no longer shared in your session.'); }
		const uri = this.provider.expect(file);
		this.viewing.set(uri.toString(), file);
		let response: ServerMessage;
		try { response = await this.requestResource('file.open', file); }
		catch (error) { this.viewing.delete(uri.toString()); throw error; }
		if (response.type !== 'document.snapshot') { throw new Error('Relay did not return a shared document.'); }
		this.assertCurrentFile(file);
		this.provider.apply(response.payload);
		let document = await vscode.workspace.openTextDocument(uri);
		const languages = await vscode.languages.getLanguages();
		document = await vscode.languages.setTextDocumentLanguage(document, languages.includes(file.languageId) ? file.languageId : 'plaintext');
		this.assertCurrentFile(file);
		const existingGroup = vscode.window.tabGroups.all.find(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()));
		const remoteColumn = vscode.window.visibleTextEditors.find(editor => editor.document.uri.scheme === sharedScheme)?.viewColumn;
		return vscode.window.showTextDocument(document, { viewColumn: existingGroup?.viewColumn ?? remoteColumn ?? (vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.One), preview: false });
	}

	async resync(uri: vscode.Uri): Promise<void> {
		const file = this.provider.fileFor(uri);
		if (!file) { throw new Error('Open an available shared file first. After disconnection, rejoin and obtain approval again.'); }
		this.assertCurrentFile(file);
		const response = await this.requestResource('sync.resync', file);
		this.assertCurrentFile(file);
		if (response.type !== 'document.snapshot') { throw new Error('Resync did not return a full snapshot.'); }
		this.provider.apply(response.payload);
		this.provider.refresh(uri);
	}

	private assertCurrentFile(file: SharedFile): void {
		const state = this.identity();
		if (this.disposed || state.sessionId !== file.sessionId
			|| !this.client.availableFiles.some(item => sharedUri(item).toString() === sharedUri(file).toString())) {
			throw new Error('The file or session changed; the old result was discarded.');
		}
	}

	private async resolveSource(document: vscode.TextDocument): Promise<ResolvedShare> {
		const config = vscode.workspace.getConfiguration('pairbridge', document.uri);
		const configured = config.get<string>('shareRoot', '').trim();
		try {
			return await resolveSharingFile(document.uri.fsPath, {
				roots: configured ? [configured] : (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath),
				excludedNames: config.get<string[]>('excludedNames', [])
			});
		} catch (error) {
			if (error instanceof Error && error.message.includes('outside the allowed sharing root')) {
				throw new Error(`${error.message} Open your own source folder in this participant window or set pairbridge.shareRoot to its absolute path. New unsaved text files can also be shared.`);
			}
			throw error;
		}
	}

	dispose(): void {
		if (this.disposed) { return; }
		this.disposed = true;
		this.client.off('file', this.onFile); this.client.off('state', this.onState);
		void this.stop().catch(() => {});
		// Do not queue provider refreshes immediately before unregistering the scheme.
		this.clear(false); this.provider.dispose();
		this.changes.dispose();
		for (const subscription of this.subscriptions) { subscription.dispose(); }
	}

	private identity() {
		if (this.disposed) { throw new Error('PairBridge file sharing has been disposed.'); }
		const state = this.client.state;
		if (state.kind !== 'host' && state.kind !== 'member') { throw new Error('Start a session or wait for approval before sharing/opening files.'); }
		return state;
	}
	private requestResource(type: 'file.open' | 'file.unsubscribe' | 'sync.resync', file: SharedFile) {
		return this.client.request({ protocolVersion: 1, requestId: randomUUID(), type, payload: { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId } });
	}
	private checkContent(content: string): void {
		if (content.includes('\0')) { throw new Error('Binary-like content cannot be shared.'); }
		if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) { throw new Error('Shared text must be at most 256 KiB. Sharing has stopped if a live file exceeded this limit.'); }
	}
	private clear(notify = true): void {
		this.epoch += 1; clearTimeout(this.timer); this.timer = undefined; this.local.clear(); this.pending.clear();
		this.viewing.clear();
		if (notify) { this.provider.invalidate(); this.changes.fire(); }
	}
	private schedule(local: LocalShare): void {
		if (this.disposed || this.local.get(local.document.uri.toString()) !== local) { return; }
		this.pending.add(local);
		this.armTimer();
	}
	private armTimer(): void {
		if (!this.disposed && this.pending.size && !this.timer && !this.publishing) {
			this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, 300);
		}
	}
	private async flush(): Promise<void> {
		const local = this.pending.values().next().value;
		if (!local || this.publishing || this.disposed) { return; }
		this.pending.delete(local);
		if (!local.ready) { this.schedule(local); return; }
		this.publishing = true;
		const epoch = this.epoch;
		try {
			const version = local.document.version;
			const content = local.document.getText(); this.checkContent(content);
			if (local.source) {
				const checked = await this.resolveSource(local.document);
				if (checked.realPath !== local.source.realPath || checked.root !== local.source.root || checked.relativePath !== local.source.relativePath) { throw new Error('Sharing source identity or root changed. Share it again explicitly.'); }
			}
			if (this.local.get(local.document.uri.toString()) !== local || this.epoch !== epoch) { return; }
			if (local.document.version !== version) { this.pending.add(local); return; }
			const message = documentSnapshotSchema.parse({ protocolVersion: 1, requestId: randomUUID(), type: 'document.snapshot', payload: { ...local.file, revision: ++local.revision, content } });
			await this.client.request(message);
		} catch (error) {
			if (this.local.get(local.document.uri.toString()) === local) {
				await this.stop(local.file).catch(() => {});
				this.report(`${local.file.relativePath}: ${error instanceof Error ? error.message : 'Sharing stopped.'}`);
			}
		} finally {
			this.publishing = false;
			this.armTimer();
		}
	}
}
