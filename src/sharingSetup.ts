import * as vscode from 'vscode';
import { hardExcludedNames, defaultExcludedNames } from '@pairbridge/protocol';
import { assertScope, reviewRoot, type ReviewedScope, type ScopeReview } from './sharingPolicy';
import type { SessionClient } from './sessionClient';
import type { FileSharing } from './fileSharing';
import { sharingConfiguration, assertReviewedSettings } from './sharingConfiguration';

export interface FolderReviewUI {
	chooseFolder(): Promise<string | undefined>;
	confirm(review: ScopeReview): Promise<'confirm' | 'choose' | 'cancel'>;
}
interface ReviewItem extends vscode.QuickPickItem { action?: 'confirm' | 'choose' | 'cancel' }
export function reviewDialog(review: ScopeReview): Promise<'confirm' | 'choose' | 'cancel'> {
	return new Promise(resolve => {
		const picker = vscode.window.createQuickPick<ReviewItem>(); picker.ignoreFocusOut = true;
		picker.title = 'Review PairBridge sharing folder'; picker.placeholder = 'Read the scope/exclusions, then select Confirm Folder. Preview rows do not confirm sharing.';
		picker.matchOnDescription = true;
		picker.items = [
			{ label: 'Confirm Folder', description: 'Expose allowed folder names/paths for browsing. Content is fetched only when opened; read-only.', action: 'confirm' },
			{ label: 'Choose Another Folder', action: 'choose' }, { label: 'Cancel', action: 'cancel' },
			{ label: 'Folder: ' + review.scope.root, detail: 'One reviewed root for your own files. Selecting a root does not expose another participant’s files.' },
			{ label: 'Relay: ' + review.scope.relayOrigin },
			...Array.from({ length: Math.ceil(hardExcludedNames.length / 4) }, (_, index) => ({ label: 'Always excluded: ' + hardExcludedNames.slice(index * 4, index * 4 + 4).join(', '), description: 'Mandatory protection' })),
			{ label: 'Generated/dependency exclusions', description: review.scope.rules.includeGenerated ? 'Explicitly included; mandatory exclusions still apply' : defaultExcludedNames.join(', ') },
			{ label: 'Additional exclusions', description: review.scope.rules.excludedNames.join(', ') || 'None' },
			{ label: 'Root .gitignore', description: review.scope.respectGitignore ? 'Imported; nested .gitignore files are not imported' : 'Explicitly disabled in settings' },
			{ label: 'Limits', description: '256 KiB UTF-8 per selected file; 10 active file buffers per owner; tree pages of 100 entries; no symlinks/binary files/code execution' },
			{ label: 'New text buffers', description: 'Untitled buffers are separate explicit selections; root selection does not automatically share them.' },
			{ label: review.truncated ? 'Limited preview: first 200 entries, not a complete inventory' : 'Preview: ' + review.entries.length + ' entries; no content uploaded', kind: vscode.QuickPickItemKind.Separator },
			...review.entries.map(entry => ({ label: (entry.allowed ? 'Exposed: ' : 'Excluded: ') + entry.path, description: entry.reason }))
		];
		let settled = false;
		const finish = (choice: 'confirm' | 'choose' | 'cancel') => {
			if (settled) { return; } settled = true; accept.dispose(); hide.dispose(); picker.dispose(); resolve(choice);
		};
		const accept = picker.onDidAccept(() => { const action = picker.selectedItems[0]?.action; if (action) { finish(action); } });
		const hide = picker.onDidHide(() => finish('cancel'));
		picker.show();
	});
}
function safeRelayOrigin(value: string): string {
	let endpoint: URL;
	try { endpoint = new URL(value); } catch { throw new Error('Correct the PairBridge Server URL before reviewing sharing.'); }
	if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) { throw new Error('Use an HTTP(S) origin without embedded credentials, path or token.'); }
	return endpoint.origin;
}
export async function chooseFolder(): Promise<string | undefined> {
	const configured = vscode.workspace.getConfiguration('pairbridge').get<string>('shareRoot', '').trim();
	const options: Array<vscode.QuickPickItem & { folder?: string }> = [];
	for (const folder of vscode.workspace.workspaceFolders ?? []) { if (folder.uri.scheme === 'file') { options.push({ label: 'Use Open Workspace: ' + folder.name, description: folder.uri.fsPath, folder: folder.uri.fsPath }); } }
	if (configured) { options.push({ label: 'Use Configured Folder', description: configured, folder: configured }); }
	options.push({ label: 'Select Folder / Browse', description: 'Choose a local project folder from your system' });
	const choice = await vscode.window.showQuickPick(options, { placeHolder: 'Choose your sharing root' });
	if (!choice) { return undefined; }
	if (choice.folder) { return choice.folder; }
	const selected = await vscode.window.showOpenDialog({ title: 'Select a local project folder', openLabel: 'Review Folder', canSelectFiles: false, canSelectFolders: true, canSelectMany: false });
	if (!selected?.length) { return undefined; }
	if (selected[0].scheme !== 'file') { throw new Error('Select a local filesystem folder.'); }
	return selected[0].fsPath;
}
export async function chooseAndReviewScope(ui: FolderReviewUI = { chooseFolder, confirm: reviewDialog }, relayOrigin?: string): Promise<ReviewedScope | undefined> {
	while (true) {
		const folder = await ui.chooseFolder(); if (!folder) { return undefined; }
		const settings = sharingConfiguration();
		const reviewed = await reviewRoot(folder, settings);
		const review: ScopeReview = { ...reviewed, scope: Object.freeze({ ...reviewed.scope, settingsFingerprint: JSON.stringify(settings), relayOrigin: safeRelayOrigin(relayOrigin ?? settings.serverUrl) }) };
		const decision = await ui.confirm(review);
		if (decision === 'cancel') { return undefined; }
		if (decision === 'confirm') { assertReviewedSettings(review.scope); await assertScope(review.scope); return review.scope; }
	}
}
export async function startReviewedSession(client: SessionClient, sharing: FileSharing, scope: ReviewedScope | undefined, name: string, connect?: () => Promise<void>, quickJoin = false): Promise<boolean> {
	if (!scope) { return false; }
	assertReviewedSettings(scope);
	await assertScope(scope);
	if (connect) { await connect(); }
	await client.start(name, quickJoin);
	try { await sharing.setScope(scope); }
	catch (error) { await client.leave().catch(() => client.disconnect()); throw error; }
	return true;
}
