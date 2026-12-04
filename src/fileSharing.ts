import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { documentSnapshotSchema, MAX_DOCUMENT_BYTES, MAX_CATALOG_ENTRIES, MAX_SHARED_FILES_PER_OWNER, relativePathSchema, pathDenial, isTextContent, type SharedFile, type ServerMessage, type SharedScope, type TreeEntry, type SourceResult, type SourceQuery } from '@pairbridge/protocol';
import { SharedFolderCatalog } from './sharedFolderCatalog';
import { SessionClient } from './sessionClient';
import { assertScope, resolveSharingFile, type ReviewedScope, type ResolvedShare } from './sharingPolicy';
import * as path from 'node:path';
import { hasLikelyCredential } from '@pairbridge/protocol';
import { assertReviewedSettings } from './sharingConfiguration';
import { SharedDocumentProvider, sharedScheme, sharedUri } from './sharedDocumentProvider';

interface LocalShare { document: vscode.TextDocument; file: SharedFile; revision: number; source?: ResolvedShare; ready: boolean; lazy?: boolean }

// Selected buffers and on-demand reads are confined to one explicitly reviewed folder.
export class FileSharing implements vscode.Disposable {
	readonly provider = new SharedDocumentProvider();
	private readonly local = new Map<string, LocalShare>();
	private readonly pending = new Set<LocalShare>();
	private readonly changes = new vscode.EventEmitter<void>();
	readonly onDidChangeShares = this.changes.event;
	get ownedFiles(): SharedFile[] { return [...this.local.values()].filter(local => !local.lazy).map(local => local.file); }
	isSharing(uri: vscode.Uri): boolean { return this.local.has(uri.toString()); }
	private timer?: ReturnType<typeof setTimeout>;
	private publishing = false;
	private disposed = false;
	private epoch = 0;
	private scope?: ReviewedScope;
	private settingScope = false;
	private assistantGrantId?: string;
	get allowsAssistantReads(): boolean { return !!this.assistantGrantId; }
 private readonly deletedBuffers = new WeakSet<vscode.TextDocument>();
 private readonly invalidatedIds = new Set<string>();
 private treeTimer?: ReturnType<typeof setTimeout>;
 private readonly renaming = new Map<string, { local: LocalShare; text: string; dirty: boolean }[]>();
 private renameTimer?: ReturnType<typeof setTimeout>;
	private catalog?: SharedFolderCatalog;
	private sourceQueue: Promise<void> = Promise.resolve();
	private readonly opening = new Map<string, Promise<vscode.TextEditor>>();
	get reviewedScope(): ReviewedScope | undefined { return this.scope; }
	private readonly scopeWatchers: vscode.Disposable[] = [];
	private readonly sourceWatchers = new Map<string, vscode.Disposable>();
	private readonly retiredViews = new Set<string>();
	private readonly viewing = new Map<string, SharedFile>();
 private readonly recoveryViews = new Map<string, SharedFile>();
	private readonly subscriptions: vscode.Disposable[];
	private readonly onFile = (message: ServerMessage) => {
  if (message.type === 'scope.available' || message.type === 'file.available') { this.restoreViews(); }
  if (message.type === 'file.relocated') { void this.followRelocation(message.payload).catch(error => { if (this.client.availableFiles.some(file => file.fileId === message.payload.replacement.fileId && file.generation === message.payload.replacement.generation)) { this.report(String(error)); } }); }
		if (message.type === 'document.snapshot' && this.viewing.has(sharedUri(message.payload).toString())) { this.provider.apply(message.payload); }
  if (message.type === 'source.request') {
   this.sourceQueue = this.sourceQueue.then(() => this.serveSource(message)).catch(() => {});
  }
  if (message.type === 'source.release') {
   const local = [...this.local.values()].find(item => item.file.scopeId === message.payload.scopeId && item.file.fileId === message.payload.fileId && item.file.generation === message.payload.generation);
   if (local?.lazy) { this.dropLocal(local); }
  }
  if (message.type === 'scope.unavailable') {
   for (const [key, file] of this.viewing) { if (file.ownerId === message.payload.ownerId && file.scopeId === message.payload.scopeId) { this.viewing.delete(key); } }
   this.provider.invalidateScope(message.payload.ownerId, message.payload.scopeId);
  }
		if (message.type === 'file.unshared') {
			for (const [key, file] of this.viewing) {
				if (file.sessionId === message.payload.sessionId && file.ownerId === message.payload.ownerId
					&& file.fileId === message.payload.fileId && file.generation === message.payload.generation) {
      this.retiredViews.add(key);
      if (this.retiredViews.size > 100) { this.retiredViews.delete(this.retiredViews.values().next().value!); }
      this.viewing.delete(key);
     }
			}
			this.provider.invalidate(message.payload);
		}
	};
	private readonly onState = () => {
		const state = this.client.state;
		if (state.kind === 'host' && !this.client.approvedParticipant) { this.assistantGrantId = undefined; }
		if (state.kind !== 'host' && state.kind !== 'member') {
   if (state.kind === 'idle' && state.reason === 'disconnected' && this.client.canReconnect) {
    if (this.viewing.size) {
     this.recoveryViews.clear();
     for (const [key, file] of this.viewing) { if (this.recoveryViews.size < MAX_SHARED_FILES_PER_OWNER) { this.recoveryViews.set(key, file); } }
    }
   } else if (!this.client.recoveringSessionId) { this.recoveryViews.clear(); }
   this.clear();
  }
	};

	constructor(readonly client: SessionClient, private readonly report: (message: string) => void = () => {}) {
		client.on('file', this.onFile);
		client.on('state', this.onState);
		this.subscriptions = [
   vscode.workspace.onWillRenameFiles(event => {
    for (const file of event.files) {
     this.renaming.set(file.oldUri.fsPath, [...this.local.values()].filter(local => this.under(file.oldUri.fsPath, local.document.uri.fsPath)).map(local => ({ local, text: local.document.getText(), dirty: local.document.isDirty })));
    }
    clearTimeout(this.renameTimer); this.renameTimer = setTimeout(() => this.renaming.clear(), 5000);
   }),
   vscode.workspace.onDidRenameFiles(event => {
    this.sourceQueue = this.sourceQueue.then(async () => {
     for (const file of event.files) { await this.relocate(file.oldUri, file.newUri); }
    }).catch(error => this.report(String(error)));
   }),
			vscode.workspace.registerTextDocumentContentProvider(sharedScheme, this.provider),
			vscode.workspace.onDidChangeConfiguration(event => {
				if ((this.scope || this.settingScope) && ['shareRoot', 'excludedNames', 'includeGenerated', 'respectGitignore', 'serverUrl'].some(key => event.affectsConfiguration('pairbridge.' + key))) {
					void this.clearScope().then(() => this.report('Sharing settings changed. Review your folder again.')).catch(error => this.report(String(error)));
				}
			}),
			vscode.workspace.onDidChangeTextDocument(event => {
				const local = this.local.get(event.document.uri.toString());
				if (local && event.contentChanges.length) { this.schedule(local); }
			}),
			vscode.workspace.onDidCloseTextDocument(document => {
				const local = this.local.get(document.uri.toString());
				if (local && this.isRenaming(local.document.uri.fsPath)) { return; }
				if (local?.lazy) { this.schedule(local); }
				else if (local) { void this.stop(local.file).catch(error => this.report(String(error))); }
			}),
			vscode.window.tabGroups.onDidChangeTabs(event => {
				for (const tab of event.closed) {
					if (!(tab.input instanceof vscode.TabInputText)) { continue; }
					const uri = tab.input.uri;
     this.recoveryViews.delete(uri.toString());
					const file = this.provider.fileFor(uri);
					const stillOpen = vscode.window.tabGroups.all.some(group => group.tabs.some(other => other.input instanceof vscode.TabInputText && other.input.uri.toString() === uri.toString()));
					if (file && !stillOpen) { this.viewing.delete(uri.toString()); this.provider.suspend(uri); void this.requestResource('file.unsubscribe', file).catch(() => {}); }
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
							if (!this.disposed && this.provider.fileFor(uri)) { this.provider.invalidate(file); this.report(error instanceof Error ? error.message : 'Shared file could not reopen.'); }
						});
					}
				}
			})
		];
	}

	async setScope(scope: ReviewedScope): Promise<void> {
		const state = this.identity(); assertReviewedSettings(scope); await assertScope(scope);
		if (scope.relayOrigin && this.client.endpoint !== scope.relayOrigin) { throw new Error('Relay changed after folder review. Review again for this session.'); }
		if (this.identity().sessionId !== state.sessionId) { throw new Error('Session changed during folder review.'); }
		this.settingScope = true; this.clearOwned(); const epoch = this.epoch;
		try {
			const response = await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'scope.set', payload: { sessionId: state.sessionId, scopeId: scope.id, rules: scope.rules, browse: true, label: path.basename(scope.root).slice(0, 128) || 'Shared folder' } });
			if (response.type !== 'scope.ready' || response.payload.sessionId !== state.sessionId || response.payload.ownerId !== state.participantId || response.payload.scopeId !== scope.id) { throw new Error('Relay did not confirm the reviewed scope.'); }
			await assertScope(scope);
			assertReviewedSettings(scope);
			if (this.disposed || epoch !== this.epoch || this.identity().sessionId !== state.sessionId) { throw new Error('Sharing scope changed during setup. Review again.'); }
			this.scope = scope;
			this.catalog = new SharedFolderCatalog(scope, absolute => this.local.get(vscode.Uri.file(absolute).toString())?.file);
   const tree = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(scope.root, '**/*'));
   this.scopeWatchers.push(tree, tree.onDidCreate(uri => this.treeChanged(uri, false)), tree.onDidDelete(uri => this.treeChanged(uri, true)));
			const check = () => { void assertScope(scope).catch(() => { if (this.scope === scope) { void this.clearScope().then(() => this.report('Sharing root or root .gitignore changed. Review again.')).catch(error => this.report(String(error))); } }); };
			const root = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(scope.root), path.basename(scope.root)));
			this.scopeWatchers.push(root, root.onDidChange(check), root.onDidCreate(check), root.onDidDelete(check));
			if (scope.respectGitignore) {
				const rules = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(scope.root, '.gitignore'));
				this.scopeWatchers.push(rules, rules.onDidChange(check), rules.onDidCreate(check), rules.onDidDelete(check));
			}
			this.changes.fire();
		} catch (error) { this.client.disconnect(); this.clearOwned(); throw error; }
		finally { this.settingScope = false; }
	}

	async clearScope(): Promise<void> {
		this.clearOwned(); this.changes.fire();
		const state = this.client.state;
		if (state.kind === 'host' || state.kind === 'member') {
			try {
				const response = await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'scope.clear', payload: { sessionId: state.sessionId } });
				if (response.type !== 'scope.cleared' || response.payload.sessionId !== state.sessionId || response.payload.ownerId !== state.participantId) { throw new Error('Relay did not confirm scope cleanup.'); }
			}
			catch (error) { this.client.disconnect(); throw error; }
		}
	}

	async shareUri(uri: vscode.Uri): Promise<void> {
		this.identity();
		if (uri.scheme !== 'file') { throw new Error('Select a local regular text file.'); }
		const scope = await this.validScope();
		const source = await resolveSharingFile(uri.fsPath, { roots: [scope.root], rules: scope.rules });
		const existing = vscode.workspace.textDocuments.find(document => !document.isClosed && document.uri.toString() === uri.toString());
		if (existing?.isDirty && this.deletedBuffers.has(existing)) { throw new Error('Deleted buffer is not the recreated source.'); }
     if (!existing && source.size > MAX_DOCUMENT_BYTES) { throw new Error('File exceeds 256 KiB and was not loaded.'); }
		if (this.scope !== scope) { throw new Error('Sharing scope changed. Select the file again.'); }
		await this.share(existing ?? await vscode.workspace.openTextDocument(uri));
	}

	async share(document: vscode.TextDocument, relocating = false): Promise<void> {
		const state = this.identity();
		const scope = await this.validScope();
		if (!['file', 'untitled'].includes(document.uri.scheme) || document.isClosed) { throw new Error('Select a local text file or untitled editor to share.'); }
		if (document.isDirty && this.deletedBuffers.has(document)) { throw new Error('This dirty buffer belonged to a deleted file. Save or reload it explicitly before sharing the recreated path.'); }
		const key = document.uri.toString();
		const existing = this.local.get(key);
		if (existing && !existing.lazy) { this.schedule(existing); return; }
		if (existing?.lazy) { await this.stop(existing.file); }
		if (this.local.size >= MAX_SHARED_FILES_PER_OWNER) { throw new Error('You can share at most 10 files. Stop sharing one first.'); }
		const source = await (document.uri.scheme === 'file' ? this.resolveSource(document) : Promise.resolve(undefined));
		const relativePath = source?.relativePath ?? ('untitled/' + (document.uri.path.split('/').pop() || 'Untitled.txt'));
		relativePathSchema.parse(relativePath);
		const denial = pathDenial(relativePath, scope.rules); if (denial) { throw new Error(denial); }
		this.checkContent(document.getText());
		this.identity();
		// Pin selected source tabs so switching a preview does not unload an earlier share.
		const sourceEditor = vscode.window.visibleTextEditors.find(editor => editor.document === document);
		if (!relocating) { await vscode.window.showTextDocument(document, { preview: false, preserveFocus: true, viewColumn: sourceEditor?.viewColumn }); }
		if (source) {
			const checked = await this.resolveSource(document);
			if (checked.realPath !== source.realPath || checked.root !== source.root || checked.relativePath !== source.relativePath || checked.dev !== source.dev || checked.ino !== source.ino) { throw new Error('Sharing source changed while starting. Select it again.'); }
		}
		const current = this.identity();
		if (document.isClosed) { throw new Error('The source editor closed while starting. Select it again.'); }
		if (this.scope !== scope || current.sessionId !== state.sessionId || current.participantId !== state.participantId) { throw new Error('Session or reviewed scope changed. Select the file again.'); }
		if (this.local.has(key)) { return; }
		if (this.local.size >= MAX_SHARED_FILES_PER_OWNER) { throw new Error('You can share at most 10 files. Stop sharing one first.'); }
		const file: SharedFile = { sessionId: state.sessionId, ownerId: state.participantId, scopeId: scope.id, fileId: randomUUID(), generation: randomUUID(), relativePath, languageId: document.languageId };
		const initialContent = document.getText(); this.checkContent(initialContent);
		const local: LocalShare = { document, file, revision: 1, source, ready: false };
		this.local.set(key, local); this.changes.fire();
		try {
			await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.share', payload: { ...file, revision: 1, content: initialContent } });
			this.identity();
			if (this.local.get(key) !== local) { throw new Error('Sharing stopped while starting. Select the file again.'); }
			local.ready = true;
			if (source) {
				const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(document.uri.fsPath), path.basename(document.uri.fsPath)));
				const change = watcher.onDidChange(() => this.schedule(local));
				const remove = watcher.onDidDelete(() => { if (!this.isRenaming(local.document.uri.fsPath)) { if (local.document.isDirty) { this.deletedBuffers.add(local.document); } void this.stop(local.file).catch(error => this.report(String(error))); } });
				this.sourceWatchers.set(key, vscode.Disposable.from(watcher, change, remove));
			}
		} catch (error) {
			if (this.local.get(key) === local) { this.local.delete(key); this.pending.delete(local); this.changes.fire(); }
			throw error;
		}
	}

	async stop(file?: SharedFile): Promise<void> {
		const selected = [...this.local.values()].filter(local => !file || sharedUri(local.file).toString() === sharedUri(file).toString());
		for (const local of selected) {
			const key = [...this.local].find(([, value]) => value === local)?.[0] ?? local.document.uri.toString(); this.local.delete(key); this.pending.delete(local);
			this.sourceWatchers.get(key)?.dispose(); this.sourceWatchers.delete(key);
			if (local.source && !local.lazy && this.catalog?.file(local.file.fileId, local.file.generation)) {
				this.catalog.forget(local.document.uri.fsPath);
			}
		}
		if (!this.pending.size) { clearTimeout(this.timer); this.timer = undefined; }
		if (selected.length) { this.changes.fire(); }
		const state = this.client.state;
		for (const local of selected) {
			if ((state.kind === 'host' || state.kind === 'member') && state.sessionId === local.file.sessionId) {
				await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.unshare', payload: {
					sessionId: local.file.sessionId, ownerId: local.file.ownerId, fileId: local.file.fileId, generation: local.file.generation
				} });
			}
		}
	}

 async setAssistantAccess(allow: boolean, expectedScope?: ReviewedScope): Promise<void> {
  if (!allow) { this.assistantGrantId = undefined; }
  const state = this.identity();
  const teammate = () => state.kind === 'member' ? state.hostId : this.client.approvedParticipant?.participantId;
  const viewerId = allow ? teammate() : null;
  if (viewerId === undefined) { throw new Error('Approve your teammate before granting Ask PairBridge access.'); }
  const scope = await this.validScope();
  if (allow && scope !== expectedScope) { throw new Error('The reviewed folder changed. Confirm Ask PairBridge access again.'); }
  const grantId = allow ? randomUUID() : null;
  const response = await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'assistant.grant',
   payload: { sessionId: state.sessionId, scopeId: scope.id, ownerId: state.participantId, grantId, viewerId } });
  if (response.type !== 'assistant.grantChanged' || this.scope !== scope || (allow && teammate() !== viewerId)) {
   throw new Error('The reviewed folder or teammate changed. Confirm Ask PairBridge access again.');
  }
  this.assistantGrantId = grantId ?? undefined;
 }

 async openEntry(scope: SharedScope, entry: TreeEntry): Promise<vscode.TextEditor> {
  if (entry.kind !== 'file') { throw new Error('Choose a shared file.'); }
  return this.open({ sessionId: scope.sessionId, ownerId: scope.ownerId, scopeId: scope.scopeId,
   fileId: entry.fileId, generation: entry.generation, relativePath: entry.relativePath, languageId: 'plaintext' });
 }
 async open(file: SharedFile): Promise<vscode.TextEditor> {
  const key = sharedUri(file).toString();
  const pending = this.opening.get(key); if (pending) { return pending; }
  const opening = this.openRemote(file); this.opening.set(key, opening);
  try { return await opening; } finally { if (this.opening.get(key) === opening) { this.opening.delete(key); } }
 }
 private async openRemote(file: SharedFile): Promise<vscode.TextEditor> {
  this.assertCurrentFile(file);
  const requestEpoch = this.client.connectionEpoch;
  const uri = sharedUri(file);
  this.viewing.set(uri.toString(), file);
  try {
   const response = await this.fetch(file);
   if (response.type !== 'document.snapshot') { throw new Error('Owner did not return a shared document.'); }
   this.assertCurrentFile(file);
   file = response.payload;
   this.viewing.set(uri.toString(), file);
   this.provider.expect(file); if (!this.provider.apply(response.payload) && !this.provider.isLive(uri)) { throw new Error('Resync returned an obsolete snapshot. Refresh the tree.'); }
   this.provider.refresh(uri);
   let document = await vscode.workspace.openTextDocument(uri);
   const languages = await vscode.languages.getLanguages();
   document = await vscode.languages.setTextDocumentLanguage(document, languages.includes(file.languageId) ? file.languageId : 'plaintext');
   this.assertCurrentFile(file);
   const existingGroup = vscode.window.tabGroups.all.find(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()));
   const remoteColumn = vscode.window.visibleTextEditors.find(editor => editor.document.uri.scheme === sharedScheme)?.viewColumn;
   return await vscode.window.showTextDocument(document, { viewColumn: existingGroup?.viewColumn ?? remoteColumn ?? (vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.One), preview: false });
  } catch (error) {
   if (requestEpoch !== this.client.connectionEpoch) { throw error; }
   this.viewing.delete(uri.toString()); this.provider.invalidate(file);
   await this.requestResource('file.unsubscribe', file).catch(() => {}); throw error;
  }
 }
 private restoreViews(): void {
  const state = this.client.state;
  if (state.kind !== 'member' || state.sessionId !== this.client.recoveringSessionId) { return; }
  for (const [key, file] of this.recoveryViews) {
   if (file.sessionId !== state.sessionId) { this.recoveryViews.delete(key); continue; }
   if (!this.client.availableFiles.some(item => sharedUri(item).toString() === key) && !this.client.remoteScopes.some(scope => scope.ownerId === file.ownerId && scope.scopeId === file.scopeId)) { continue; }
   this.recoveryViews.delete(key);
   const open = vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === key));
   if (!open) { continue; }
   this.provider.expect(file); this.viewing.set(key, file);
   void this.resync(sharedUri(file)).catch(error => { if (!this.disposed && this.client.state.kind === 'member') { this.report(`Shared file could not recover: ${error instanceof Error ? error.message : 'Refresh the tree.'}`); } });
  }
 }
 private fetch(file: SharedFile, resync = false): Promise<ServerMessage> {
  const scope = this.client.remoteScopes.find(scope => scope.ownerId === file.ownerId && scope.scopeId === file.scopeId);
  return scope ? this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.read', payload: {
   sessionId: file.sessionId, ownerId: file.ownerId, scopeId: file.scopeId, fileId: file.fileId, generation: file.generation
  } }) : this.requestResource(resync ? 'sync.resync' : 'file.open', file);
 }

	async resync(uri: vscode.Uri): Promise<void> {
		const file = this.provider.fileFor(uri);
		if (!file) { throw new Error('Open an available shared file first. After disconnection, rejoin and obtain approval again.'); }
		this.assertCurrentFile(file);
		const requestEpoch = this.client.connectionEpoch;
  this.provider.suspend(uri);
  try {
   const response = await this.fetch(file, true);
   this.assertCurrentFile(file);
   if (response.type !== 'document.snapshot') { throw new Error('Resync did not return a full snapshot.'); }
   this.provider.apply(response.payload); this.provider.refresh(uri);
  } catch (error) {
   if (requestEpoch === this.client.connectionEpoch) { this.viewing.delete(uri.toString()); this.provider.invalidate(file); await this.requestResource('file.unsubscribe', file).catch(() => {}); }
   throw error;
  }
	}

	private assertCurrentFile(file: SharedFile): void {
		const state = this.identity();
		if (this.disposed || state.sessionId !== file.sessionId
			|| (!this.client.availableFiles.some(item => sharedUri(item).toString() === sharedUri(file).toString())
    && !this.client.remoteScopes.some(scope => scope.sessionId === file.sessionId && scope.ownerId === file.ownerId && scope.scopeId === file.scopeId))) {
			throw new Error('The file or session changed; the old result was discarded.');
		}
	}

 private under(parent: string, child: string): boolean {
  const relative = path.relative(parent, child); return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
 }
 private isRenaming(absolute: string): boolean { return [...this.renaming.keys()].some(old => this.under(old, absolute)); }
 private treeChanged(uri: vscode.Uri, deleted: boolean): void {
  const scope = this.scope; if (!scope || !this.under(scope.root, uri.fsPath) || uri.fsPath === scope.root) { return; }
  if (deleted) { for (const id of this.catalog?.forget(uri.fsPath) ?? []) { if (this.invalidatedIds.size >= MAX_CATALOG_ENTRIES) { void this.clearScope().catch(() => {}); return; } this.invalidatedIds.add(id); } }
  if (deleted && !this.isRenaming(uri.fsPath)) {
   for (const document of vscode.workspace.textDocuments) { if (document.uri.scheme === 'file' && document.isDirty && this.under(uri.fsPath, document.uri.fsPath)) { this.deletedBuffers.add(document); } }
   for (const local of this.local.values()) { if (this.under(uri.fsPath, local.document.uri.fsPath)) { void this.stop(local.file).catch(() => {}); } }
  }
  const relative = path.relative(scope.root, uri.fsPath).split(path.sep).join('/');
  if (pathDenial(relative, scope.rules, true)) { return; }
  if (this.treeTimer) { return; }
  this.treeTimer = setTimeout(() => {
   this.treeTimer = undefined;
   if (this.scope !== scope || this.disposed) { return; }
   const state = this.client.state;
   if (state.kind === 'host' || state.kind === 'member') {
    void this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'tree.changed', payload: { sessionId: state.sessionId, ownerId: state.participantId, scopeId: scope.id, invalidated: [...this.invalidatedIds] } }).catch(() => {}); this.invalidatedIds.clear();
   }
  }, 200);
 }
 private async relocate(oldUri: vscode.Uri, newUri: vscode.Uri): Promise<void> {
  const selected = this.renaming.get(oldUri.fsPath) ?? [];
  const scope = this.scope;
  this.catalog?.forget(oldUri.fsPath); this.catalog?.forget(newUri.fsPath);
  try {
   for (const { local, text, dirty } of selected) {
    await this.stop(local.file);
    if (!scope || this.scope !== scope) { continue; }
    const target = vscode.Uri.file(path.join(newUri.fsPath, path.relative(oldUri.fsPath, local.source?.realPath ?? local.document.uri.fsPath)));
    try {
     await resolveSharingFile(target.fsPath, { roots: [scope.root], rules: scope.rules });
     const document = await vscode.workspace.openTextDocument(target);
     if (dirty && document.getText() !== text) {
      const edit = new vscode.WorkspaceEdit(); edit.replace(target, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
      if (!await vscode.workspace.applyEdit(edit)) { throw new Error('Could not preserve renamed dirty buffer.'); }
     }
     if (this.disposed || this.scope !== scope) { continue; }
     const displaced = this.local.get(target.toString()); if (displaced) { await this.stop(displaced.file); }
     await this.share(document, true);
     const replacement = this.local.get(target.toString()); if (!replacement?.source) { continue; }
     replacement.lazy = local.lazy; this.catalog?.adopt(replacement.file, replacement.source);
     await this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'file.relocate', payload: { sessionId: local.file.sessionId, ownerId: local.file.ownerId, scopeId: scope.id, previous: local.file, replacement: replacement.file, onDemand: !!local.lazy } });
    } catch (error) {
     // Moves outside the root or into excluded paths deliberately withdraw access.
     if (!this.disposed && this.scope === scope && this.under(scope.root, target.fsPath) && !pathDenial(path.relative(scope.root, target.fsPath).split(path.sep).join('/'), scope.rules)) { this.report(error instanceof Error ? error.message : 'Renamed source unavailable.'); }
    }
   }
  } finally {
   this.renaming.delete(oldUri.fsPath); this.treeChanged(newUri, false);
  }
 }
 private async followRelocation(payload: Extract<ServerMessage, { type: 'file.relocated' }>['payload']): Promise<void> {
  const state = this.client.state;
  if ((state.kind === 'host' || state.kind === 'member') && state.participantId === payload.ownerId) { return; }
  const uri = sharedUri(payload.previous);
  const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString());
  const wasViewed = this.retiredViews.delete(uri.toString());
  if (!tabs.length && !wasViewed) { return; }
  const active = vscode.window.activeTextEditor?.document.uri.toString();
  const editor = await this.open(payload.replacement);
  if (active && active !== uri.toString()) {
   const previous = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === active && !doc.isClosed);
   if (previous) { await vscode.window.showTextDocument(previous, { preserveFocus: false }); }
  }
  if (editor.document.uri.toString() !== uri.toString()) { await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString())); }
 }

 private dropLocal(local: LocalShare): void {
  const key = local.document.uri.toString();
  if (this.local.get(key) !== local) { return; }
  this.local.delete(key); this.pending.delete(local);
  this.sourceWatchers.get(key)?.dispose(); this.sourceWatchers.delete(key);
 }
 private async serveSource(message: Extract<ServerMessage, { type: 'source.request' }>): Promise<void> {
  let local: LocalShare | undefined;
  let result: SourceResult;
  try {
   const state = this.identity(); const scope = await this.validScope(); const catalog = this.catalog;
   if (!catalog || message.payload.sessionId !== state.sessionId || message.payload.ownerId !== state.participantId || message.payload.scopeId !== scope.id) { throw new Error('Reviewed scope changed.'); }
   const { query, grantId } = message.payload;
   if (grantId && this.assistantGrantId !== grantId) { throw new Error('Ask PairBridge access is disabled.'); }
   if (query.kind === 'tree') {
    const page = await catalog.list(query.directoryId, query.cursor);
    if (this.scope !== scope) { throw new Error('Reviewed scope changed.'); }
    result = { kind: 'tree', page: { sessionId: state.sessionId, ownerId: state.participantId, scopeId: scope.id, directoryId: query.directoryId, cursor: query.cursor, ...page } };
   } else if (grantId) {
    result = { kind: 'read', snapshot: await this.readForAssistant(scope, catalog, query, state) };
   } else {
    local = [...this.local.values()].find(item => item.file.fileId === query.fileId && item.file.generation === query.generation);
    if (!local) {
     if (this.local.size >= MAX_SHARED_FILES_PER_OWNER) { throw new Error('Active file limit reached.'); }
     const { uri, document, source } = await this.openCatalogDocument(scope, catalog, query);
     if (this.local.has(uri.toString())) { throw new Error('File identity changed. Refresh the tree.'); }
     local = { document, file: { sessionId: state.sessionId, ownerId: state.participantId, scopeId: scope.id, fileId: query.fileId, generation: query.generation, relativePath: source.relativePath, languageId: document.languageId }, revision: 0, source, ready: false, lazy: true };
     this.local.set(uri.toString(), local);
     const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(path.dirname(uri.fsPath), path.basename(uri.fsPath)));
     this.sourceWatchers.set(uri.toString(), vscode.Disposable.from(watcher, watcher.onDidChange(() => this.schedule(local!)), watcher.onDidDelete(() => { if (!this.isRenaming(local!.document.uri.fsPath)) { if (local!.document.isDirty) { this.deletedBuffers.add(local!.document); } void this.stop(local!.file).catch(() => {}); } })));
    }
    if (local.document.isClosed) { local.document = await vscode.workspace.openTextDocument(local.document.uri); }
    if (local.source) {
     const checked = await this.resolveSource(local.document);
     if (local.source.dev !== checked.dev || local.source.ino !== checked.ino || local.source.birthtimeMs !== checked.birthtimeMs || local.source.realPath !== checked.realPath) { throw new Error('File identity changed.'); }
    }
    const content = local.document.getText(); this.checkContent(content);
    if (this.scope !== scope || this.local.get(local.document.uri.toString()) !== local) { throw new Error('Reviewed scope changed.'); }
    local.revision = catalog.nextRevision(local.file.fileId, local.revision);
    result = { kind: 'read', snapshot: { ...local.file, revision: local.revision, content } };
   }
   if (grantId && this.assistantGrantId !== grantId) { throw new Error('Ask PairBridge access is disabled.'); }
  } catch (error) {
   const detail = error instanceof Error ? error.message : '';
   result = { kind: 'error', error: { code: detail === 'Ask PairBridge access is disabled.' ? 'NOT_AUTHORIZED' : detail === 'Possible credential in source.' ? 'EXCLUDED_FILE' : /256 KiB/.test(detail) ? 'PAYLOAD_TOO_LARGE' : /binary/i.test(detail) ? 'UNSUPPORTED_FILE' : /scope|review/i.test(detail) ? 'SCOPE_CHANGED' : /limit/.test(detail) ? 'SESSION_FULL' : 'FILE_NOT_FOUND',
    message: /^(?:Ask PairBridge access is disabled|Possible credential in source)\.$/.test(detail) ? detail : /256 KiB/.test(detail) ? 'This file exceeds the 256 KiB text limit.' : /binary/i.test(detail) ? 'This file contains unsupported binary content.' : /limit/.test(detail) ? 'Active file or tree limit reached. Close a shared tab or choose a smaller folder.' : 'The requested file or folder is unavailable, excluded or changed. Refresh the shared tree.' } };
  }
  try {
   await this.client.request({ protocolVersion: 2, requestId: message.requestId, type: 'source.result', payload: { sessionId: message.payload.sessionId, scopeId: message.payload.scopeId, result } });
   if (local && result.kind === 'read' && this.local.get(local.document.uri.toString()) === local) { local.ready = true; }
   else if (local && result.kind === 'error') { await this.stop(local.file).catch(() => {}); }
  } catch {
   if (local?.lazy && !local.ready) { this.dropLocal(local); }
  }
 }

 private async openCatalogDocument(scope: ReviewedScope, catalog: SharedFolderCatalog, query: Extract<SourceQuery, { kind: 'read' }>) {
  const node = catalog.file(query.fileId, query.generation);
  if (!node) { throw new Error('Unknown file identity.'); }
  const uri = vscode.Uri.file(path.join(scope.root, node.entry.relativePath));
  const source = await resolveSharingFile(uri.fsPath, { roots: [scope.root], rules: scope.rules });
  if (source.dev !== node.dev || source.ino !== node.ino || source.birthtimeMs !== node.birthtimeMs) { throw new Error('File identity changed.'); }
  const existing = vscode.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.toString() === uri.toString());
  if (existing?.isDirty && this.deletedBuffers.has(existing)) { throw new Error('Deleted buffer is not the recreated source.'); }
  if (!existing && source.size > MAX_DOCUMENT_BYTES) { throw new Error('File exceeds 256 KiB.'); }
  const document = existing ?? await vscode.workspace.openTextDocument(uri);
  this.checkContent(document.getText());
  const checked = await resolveSharingFile(uri.fsPath, { roots: [scope.root], rules: scope.rules });
  if (source.dev !== checked.dev || source.ino !== checked.ino || source.birthtimeMs !== checked.birthtimeMs
   || this.scope !== scope || !catalog.file(query.fileId, query.generation)) { throw new Error('File or scope identity changed.'); }
  return { uri, document, source };
 }

 private async readForAssistant(scope: ReviewedScope, catalog: SharedFolderCatalog, query: Extract<SourceQuery, { kind: 'read' }>, state: ReturnType<FileSharing['identity']>) {
  const selected = [...this.local.values()].find(item => !item.lazy && item.ready &&
   item.file.fileId === query.fileId && item.file.generation === query.generation);
  let document: vscode.TextDocument;
  let relativePath: string;
  if (selected) {
   document = selected.document;
   relativePath = selected.file.relativePath;
   if (selected.source) {
    const checked = await this.resolveSource(document);
    if (selected.source.dev !== checked.dev || selected.source.ino !== checked.ino
     || selected.source.birthtimeMs !== checked.birthtimeMs || selected.source.realPath !== checked.realPath) {
     throw new Error('File identity changed.');
    }
   }
   if (document.isClosed) { throw new Error('Selected file was closed.'); }
  } else {
   const source = await this.openCatalogDocument(scope, catalog, query);
   document = source.document;
   relativePath = source.source.relativePath;
  }
  const content = document.getText();
  this.checkContent(content);
  if (pathDenial(relativePath, scope.rules) || this.scope !== scope ||
   (selected && this.local.get(selected.document.uri.toString()) !== selected)) { throw new Error('File or scope changed.'); }
  if (hasLikelyCredential(content)) { throw new Error('Possible credential in source.'); }
  return { sessionId: state.sessionId, ownerId: state.participantId, scopeId: scope.id, fileId: query.fileId,
   generation: query.generation, relativePath, languageId: document.languageId,
   revision: catalog.nextRevision(query.fileId, selected?.revision ?? 0), content };
 }

	private async resolveSource(document: vscode.TextDocument): Promise<ResolvedShare> {
		const scope = await this.validScope();
		return resolveSharingFile(document.uri.fsPath, { roots: [scope.root], rules: scope.rules });
	}

	private async validScope(): Promise<ReviewedScope> {
		const scope = this.scope; if (!scope) { throw new Error('Select and review your sharing folder first.'); }
		try { assertReviewedSettings(scope); await assertScope(scope); }
		catch {
			if (this.scope === scope) { await this.clearScope(); this.report('Reviewed root or exclusions changed. Sharing stopped; review your folder again.'); }
			throw new Error('Reviewed root or exclusions changed. Review your folder again.');
		}
		this.identity();
		if (this.scope !== scope) { throw new Error('Reviewed sharing scope changed.'); }
		return scope;
	}

	dispose(): void {
		if (this.disposed) { return; }
  if (this.scope) {
   const state = this.client.state;
   if (state.kind === 'host' || state.kind === 'member') { void this.client.request({ protocolVersion: 2, requestId: randomUUID(), type: 'scope.clear', payload: { sessionId: state.sessionId } }).catch(() => {}); }
  }
		this.disposed = true; this.recoveryViews.clear();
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
		return this.client.request({ protocolVersion: 2, requestId: randomUUID(), type, payload: { sessionId: file.sessionId, ownerId: file.ownerId, fileId: file.fileId } });
	}
	private checkContent(content: string): void {
		if (!isTextContent(content)) { throw new Error('Binary-like content cannot be shared.'); }
		if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) { throw new Error('Shared text must be at most 256 KiB. Sharing has stopped if a live file exceeded this limit.'); }
	}
	private clearOwned(): void {
		this.assistantGrantId = undefined;
		this.epoch += 1; clearTimeout(this.treeTimer); this.treeTimer = undefined; clearTimeout(this.renameTimer); this.renaming.clear(); this.invalidatedIds.clear(); clearTimeout(this.timer); this.timer = undefined; this.local.clear(); this.pending.clear(); this.scope = undefined; this.catalog = undefined;
		for (const item of this.scopeWatchers.splice(0)) { item.dispose(); }
		for (const item of this.sourceWatchers.values()) { item.dispose(); } this.sourceWatchers.clear();
	}
	private clear(notify = true): void {
		this.clearOwned();
		this.viewing.clear(); this.retiredViews.clear();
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
			const scope = await this.validScope();
			if (scope.id !== local.file.scopeId) { throw new Error('Sharing scope changed.'); }
			if (local.document.isClosed && local.lazy) { local.document = await vscode.workspace.openTextDocument(local.document.uri); }
			const version = local.document.version;
			const content = local.document.getText(); this.checkContent(content);
			if (local.source) {
				const checked = await this.resolveSource(local.document);
				if (checked.realPath !== local.source.realPath || checked.root !== local.source.root || checked.relativePath !== local.source.relativePath || checked.dev !== local.source.dev || checked.ino !== local.source.ino || checked.birthtimeMs !== local.source.birthtimeMs) { throw new Error('Sharing source identity or root changed. Share it again explicitly.'); }
			}
			if (this.local.get(local.document.uri.toString()) !== local || this.epoch !== epoch) { return; }
			if (local.document.version !== version) { this.pending.add(local); return; }
			local.revision = this.catalog?.nextRevision(local.file.fileId, local.revision) ?? local.revision + 1;
			const message = documentSnapshotSchema.parse({ protocolVersion: 2, requestId: randomUUID(), type: 'document.snapshot', payload: { ...local.file, revision: local.revision, content } });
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
