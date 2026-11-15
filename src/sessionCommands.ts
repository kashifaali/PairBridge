import * as vscode from 'vscode';
import { SessionClient } from './sessionClient';
import { FileSharing } from './fileSharing';
import { actionContext, availableSessionActions, sessionActions, type SessionAction } from './sessionActions';

export function registerSessionCommands(context: vscode.ExtensionContext): void {
	const client = new SessionClient();
	const sharing = new FileSharing(client, message => { void vscode.window.showErrorMessage(message); });
	const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	let busy = false;
	const contexts = new Map<string, unknown>();
	const allowed = () => {
		const document = vscode.window.activeTextEditor?.document;
		return availableSessionActions(client.state, { owned: sharing.ownedFiles.length, available: client.availableFiles.length,
			pendingRequests: client.pendingRequests.length,
			shareableEditor: !!document && !document.isClosed && ['file', 'untitled'].includes(document.uri.scheme) && !sharing.isSharing(document.uri),
			remoteEditor: !!document && !!sharing.provider.fileFor(document.uri) });
	};
	const renderStatus = () => {
		const label = { idle: 'No session', host: 'Host', pending: 'Awaiting approval', member: 'Joined' }[client.state.kind];
		status.text = `$(plug) PairBridge: ${label}${client.pendingRequests.length ? ` (${client.pendingRequests.length} pending)` : ''}`;
		status.tooltip = 'Use Share Current File or Share Files to share your own selected text read-only.';
		status.command = 'pairbridge.sessionStatus';
		status.show();
		const actions = allowed();
		const values: Record<string, unknown> = { 'pairbridge.sessionState': client.state.kind, 'pairbridge.busy': busy };
		for (const action of sessionActions) { values[actionContext(action)] = actions.has(action); }
		for (const [key, value] of Object.entries(values)) {
			if (contexts.get(key) !== value) { contexts.set(key, value); void vscode.commands.executeCommand('setContext', key, value); }
		}
	};
	const command = (id: string, action: () => Promise<void>) => vscode.commands.registerCommand(id, async () => {
		if (busy) { void vscode.window.showInformationMessage('Another PairBridge action is in progress.'); return; }
		if (!allowed().has(id.slice('pairbridge.'.length) as SessionAction)) {
			void vscode.window.showInformationMessage('This action is not available in the current session or editor. Check PairBridge: Show Session Status.'); return;
		}
		busy = true; renderStatus();
		try { await action(); } catch (error) {
			void vscode.window.showErrorMessage(error instanceof Error ? error.message : 'PairBridge action failed.');
		} finally { busy = false; renderStatus(); }
	});
	const displayName = () => vscode.window.showInputBox({
		prompt: 'Your display name (shown to the other participant)', value: 'Developer',
		validateInput: value => value.trim().length > 0 && value.length <= 80 ? undefined : 'Enter a name from 1 to 80 characters.'
	});
	const connect = async () => {
		if (client.state.kind !== 'idle') { throw new Error('Leave or end the current session before starting another.'); }
		await client.connect(vscode.workspace.getConfiguration('pairbridge').get<string>('serverUrl', 'http://127.0.0.1:43123'));
	};
	client.on('state', renderStatus);
	context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(renderStatus), sharing.onDidChangeShares(renderStatus));
	client.on('disconnected', () => { void vscode.window.showWarningMessage('PairBridge connection closed. Session membership was cleared; start or join again.'); });
	client.on('message', message => {
		if (message.type === 'session.approvalRequested') {
			void vscode.window.showInformationMessage(`${message.payload.displayName} wants to join your PairBridge session.`, 'Review Requests')
				.then(choice => { if (choice) { void vscode.commands.executeCommand('pairbridge.reviewJoinRequests'); } });
		} else if (message.type === 'session.joined') {
			void vscode.window.showInformationMessage('Joined PairBridge session. No files are shared automatically.');
		} else if (message.type === 'session.rejected') {
			void vscode.window.showInformationMessage('The host rejected your join request.');
		} else if (message.type === 'session.ended') {
			void vscode.window.showInformationMessage('The PairBridge session ended.');
		} else if (message.type === 'session.revoked') {
			void vscode.window.showInformationMessage('Your session membership was revoked by the host.');
		}
	});

	client.on('file', message => {
		if (message.type === 'file.available' && (client.state.kind === 'host' || client.state.kind === 'member')
			&& message.payload.ownerId !== client.state.participantId) {
			void vscode.window.showInformationMessage(`Participant shared ${message.payload.relativePath}.`, 'Open Shared File')
				.then(choice => { if (choice) { void vscode.commands.executeCommand('pairbridge.openSharedFile'); } });
		}
	});
	context.subscriptions.push(client, status, sharing,
		command('pairbridge.shareCurrentFile', async () => {
			const document = vscode.window.activeTextEditor?.document;
			if (!document) { throw new Error('Open the local text file you want to share first.'); }
			await sharing.share(document);
			void vscode.window.showInformationMessage('Selected file shared read-only. Unsaved changes will update live.');
		}),
		command('pairbridge.shareFiles', async () => {
			const selected = await vscode.window.showOpenDialog({ title: 'Select your local files to share read-only', openLabel: 'Share Files',
				canSelectFiles: true, canSelectFolders: false, canSelectMany: true,
				defaultUri: vscode.window.activeTextEditor?.document.uri.scheme === 'file' ? vscode.window.activeTextEditor.document.uri : vscode.workspace.workspaceFolders?.[0]?.uri });
			if (!selected?.length) { return; }
			let shared = 0; const failures: string[] = [];
			for (const uri of selected) {
				try { await sharing.share(await vscode.workspace.openTextDocument(uri)); shared++; }
				catch (error) { failures.push(`${uri.path.split('/').pop()}: ${error instanceof Error ? error.message : 'Cannot share this file.'}`); }
			}
			if (failures.length) { void vscode.window.showWarningMessage(`${shared} selected file(s) shared. ${failures.join(' ')}`); }
			else { void vscode.window.showInformationMessage(`${shared} selected file(s) shared read-only. Other shared files remain available.`); }
		}),
		command('pairbridge.resyncSharedFile', async () => {
			const document = vscode.window.activeTextEditor?.document;
			if (!document) { throw new Error('Focus the shared editor tab first.'); }
			await sharing.resync(document.uri);
			void vscode.window.showInformationMessage('Shared file refreshed from the latest authorized snapshot.');
		}),
		command('pairbridge.stopSharing', async () => {
			const files = sharing.ownedFiles;
			const selected = files.length === 1 ? { file: files[0] } : await vscode.window.showQuickPick(files.map(file => ({ label: file.relativePath, file })), { placeHolder: 'Select your file to stop sharing' });
			if (!selected) { return; }
			await sharing.stop(selected.file); void vscode.window.showInformationMessage(`Stopped sharing ${selected.file.relativePath}. Your other shared files remain available.`);
		}),
		command('pairbridge.openSharedFile', async () => {
			const files = client.availableFiles;
			if (!files.length) { throw new Error('No participant file is currently shared. Join and wait for the owner to share a file.'); }
			const selected = files.length === 1 ? { file: files[0] } : await vscode.window.showQuickPick(files.map(file => ({ label: file.relativePath, file })), { placeHolder: 'Select a shared file' });
			if (selected) { await sharing.open(selected.file); }
		}),
		command('pairbridge.startSession', async () => {
			const name = await displayName(); if (name === undefined) { return; }
			await connect(); await client.start(name.trim());
			if (client.state.kind !== 'host') { return; }
			const inviteCode = client.state.inviteCode;
			void vscode.window.showInformationMessage(`Session started. Invite code: ${inviteCode}`, 'Copy Invite Code')
				.then(choice => { if (choice) { return vscode.env.clipboard.writeText(inviteCode); } return undefined; });
		}),
		command('pairbridge.joinSession', async () => {
			const inviteCode = await vscode.window.showInputBox({ prompt: 'Enter the invite code from the session host',
				validateInput: value => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.trim()) ? undefined : 'Enter a valid invite code.' });
			if (inviteCode === undefined) { return; }
			const name = await displayName(); if (name === undefined) { return; }
			await connect(); await client.join(inviteCode.trim(), name.trim());
			void vscode.window.showInformationMessage('Join request sent. Waiting for host approval.');
		}),
		command('pairbridge.reviewJoinRequests', async () => {
			if (client.state.kind !== 'host') { throw new Error('Only the session host can review join requests.'); }
			if (!client.pendingRequests.length) { void vscode.window.showInformationMessage('No pending join requests.'); return; }
			const selected = await vscode.window.showQuickPick(client.pendingRequests.map(request => ({ label: request.displayName, description: request.joinRequestId, request })), { placeHolder: 'Select a pending participant' });
			if (!selected) { return; }
			const action = await vscode.window.showQuickPick(['Approve', 'Reject'], { placeHolder: `Review ${selected.label}. Only explicitly shared files can be opened after approval.` });
			if (!action) { return; }
			await client.decide(selected.request.joinRequestId, action === 'Approve');
			void vscode.window.showInformationMessage(action === 'Approve' ? 'Participant approved. No files are shared automatically.' : 'Join request rejected.');
		}),
		command('pairbridge.copyInviteCode', async () => {
			if (client.state.kind !== 'host') { throw new Error('Only the session host has an invite code to copy.'); }
			await vscode.env.clipboard.writeText(client.state.inviteCode);
			void vscode.window.showInformationMessage('PairBridge invite code copied.');
		}),
		command('pairbridge.leaveSession', async () => {
			if (client.state.kind !== 'member') { throw new Error('Only an approved participant can leave.'); }
			await client.leave(); void vscode.window.showInformationMessage('Left the PairBridge session.');
		}),
		command('pairbridge.cancelJoin', async () => {
			if (client.state.kind !== 'pending') { throw new Error('There is no pending join request.'); }
			await client.leave(); void vscode.window.showInformationMessage('Cancelled the pending join request.');
		}),
		command('pairbridge.endSession', async () => {
			if (client.state.kind !== 'host') { throw new Error('Only the session host can end the session.'); }
			await client.leave(); void vscode.window.showInformationMessage('PairBridge session ended.');
		}),
		command('pairbridge.sessionStatus', async () => {
			void vscode.window.showInformationMessage(client.state.kind === 'idle' ? 'PairBridge: no active session.'
				: `PairBridge: ${client.state.kind === 'member' ? 'approved participant' : client.state.kind}. ${client.pendingRequests.length} pending requests. You share ${sharing.ownedFiles.length} file(s); the other participant shares ${client.availableFiles.length}. Files are available only when explicitly shared by their owner.`);
		})
	);
	renderStatus();
}
