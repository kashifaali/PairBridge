import * as vscode from 'vscode';
import { PAIRBRIDGE_HOSTED_RELAY, quickInviteSchema } from '@pairbridge/protocol';
import { DiagnosticBuffer } from './diagnostics';
import { SessionView } from './sessionView';
import { Connections, connectionActions } from './connections';
import { sessionViewModel } from './sessionViewModel';
import { basename } from 'node:path';
import { actionLabels, sessionPresentation } from './sessionPresentation';
import { SharedTree, SharedTreeNode } from './sharedTree';
import { remoteEditorIdentity } from './remoteEditorIdentity';
import { SessionClient } from './sessionClient';
import { FileSharing } from './fileSharing';
import { AssistantPanel } from './assistantPanel';
import { actionContext, availableSessionActions, sessionActions, type SessionAction } from './sessionActions';
import { chooseAndReviewScope, chooseFolder, reviewDialog, startReviewedSession } from './sharingSetup';

export function registerSessionCommands(context: vscode.ExtensionContext): void {
	const client = new SessionClient();
 const diagnostics = new DiagnosticBuffer();
 const output = vscode.window.createOutputChannel('PairBridge · Safe Diagnostics');
 const refreshDiagnostics = () => output.replace(diagnostics.render());
 const report = (error: unknown, operation: 'session' | 'sharing' | 'browse' | 'connection' = 'session') => {
  const failure = diagnostics.add(operation,error); refreshDiagnostics();
  void vscode.window.showWarningMessage(`[${failure.code}] ${failure.message} ${failure.next}`, 'Open Diagnostics').then(choice => { if(choice) { output.show(true); } });
 };
 const pruneTimer = setInterval(refreshDiagnostics,60000);
 context.subscriptions.push(output,{dispose:()=>{ clearInterval(pruneTimer); diagnostics.clear(); }});
	const sharing = new FileSharing(client, message => report(message,'sharing'));
	const tree = new SharedTree(client, sharing);
	const view = vscode.window.createTreeView('pairbridge.sharedFiles', { treeDataProvider: tree, showCollapseAll: true });
	const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	let busy = false;
 let connecting = false;
 let sessionView: SessionView | undefined;
	const contexts = new Map<string, unknown>();
	const allowed = () => {
		const document = vscode.window.activeTextEditor?.document;
		return availableSessionActions(client.state, { owned: sharing.ownedFiles.length, available: client.availableFiles.length + client.remoteScopes.length,
			pendingRequests: client.pendingRequests.length, reconnectable: client.canReconnect, participant: !!client.approvedParticipant,
			shareableEditor: !!document && !document.isClosed && ['file', 'untitled'].includes(document.uri.scheme) && !sharing.isSharing(document.uri),
			remoteEditor: !!document && !!sharing.provider.fileFor(document.uri) });
	};
	const renderStatus = () => {
		const label = sessionPresentation(client.state,connecting).title;
		status.text = `$(plug) PairBridge: ${label}${client.pendingRequests.length ? ` (${client.pendingRequests.length} pending)` : ''}`;
		status.tooltip = sessionPresentation(client.state,connecting).detail + '\nClick to manage your session.';
		status.command = 'pairbridge.manageSession';
  status.accessibilityInformation = {label:'PairBridge. '+label+'. Activate to manage session.'};
  sessionView?.refresh();
		status.show();
		const actions = allowed();
		const values: Record<string, unknown> = { 'pairbridge.sessionState': client.state.kind, 'pairbridge.busy': busy, 'pairbridge.hasSharingScope': !!sharing.reviewedScope };
		for (const action of sessionActions) { values[actionContext(action)] = actions.has(action); }
		for (const [key, value] of Object.entries(values)) {
			if (contexts.get(key) !== value) { contexts.set(key, value); void vscode.commands.executeCommand('setContext', key, value); }
		}
	};
	const command = (id: string, action: (input?: unknown) => Promise<void>) => vscode.commands.registerCommand(id, async (input?: unknown) => {
		if (busy) { void vscode.window.showInformationMessage('Another PairBridge action is in progress.'); return; }
		if (!allowed().has(id.slice('pairbridge.'.length) as SessionAction)) {
			void vscode.window.showInformationMessage('This action is not available in the current session or editor. Check PairBridge: Show Session Status.'); return;
		}
		busy = true; renderStatus();
		try { await action(input); } catch (error) {
			report(error, ['configureSharing', 'shareCurrentFile', 'shareFiles'].includes(id.slice('pairbridge.'.length)) ? 'sharing' : 'session');
		} finally { busy = false; renderStatus(); }
	});
	const displayName = () => connections.model.profile?.username ?? vscode.window.showInputBox({
		prompt: 'Your display name (shown to the other participant)', value: 'Developer',
		validateInput: value => value.trim().length > 0 && value.length <= 80 ? undefined : 'Enter a name from 1 to 80 characters.'
	});
	const connect = async () => {
		if (client.state.kind !== 'idle') { throw new Error('Leave or end the current session before starting another.'); }
		connecting = true; renderStatus();
  try {
   const url = vscode.workspace.getConfiguration('pairbridge').get<string>('serverUrl', PAIRBRIDGE_HOSTED_RELAY);
   await client.connect(url, await connections.tokenForRelay(url));
  } finally { connecting=false; renderStatus(); }
	};
	const ensureScope = async () => {
		if (sharing.reviewedScope) { return true; }
		const scope = await reviewScope(); if (!scope) { return false; }
		await sharing.setScope(scope); return true;
	};
 const reviewScope = async () => {
  const epoch = client.connectionEpoch;
  const scope = await chooseAndReviewScope({ chooseFolder, confirm: review => sessionView?.confirmReview(review) ?? reviewDialog(review) },
   client.state.kind === 'idle' ? undefined : client.endpoint);
  if (scope && client.connectionEpoch !== epoch) { throw new Error('Session changed while reviewing the folder.'); }
  return scope;
 };
	client.on('state', renderStatus);
	context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(renderStatus), sharing.onDidChangeShares(renderStatus));
	client.on('disconnected', () => { if(client.state.kind==='idle' && client.state.reason==='disconnected') { report({code:'CONNECTION_LOST'},'connection'); } });
	client.on('message', message => {
		if (message.type === 'session.approvalRequested') {
			void vscode.window.showInformationMessage(`${message.payload.displayName} wants to join your PairBridge session.`, 'Review Requests')
				.then(choice => { if (choice) { void vscode.commands.executeCommand('pairbridge.reviewJoinRequests'); } });
		} else if (message.type === 'session.joined') {
			void vscode.window.showInformationMessage('Joined PairBridge session. Browse reviewed shared folders in the PairBridge sidebar; file contents load when opened.');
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
  command('pairbridge.reconnectSession', async () => {
   connecting=true; renderStatus();
   const direct = client.reconnectsDirectly;
   try { await client.reconnectAndRejoin(await connections.tokenForRelay(client.endpoint)); } finally { connecting=false; renderStatus(); }
   void vscode.window.showInformationMessage(direct ? 'Rejoined. Review your folder again if you want to share it.' : 'Rejoin requested. Waiting for host approval.');
  }),
  command('pairbridge.revokeParticipant', async () => {
   const participant = client.approvedParticipant; if (!participant) { return; }
   const choice = await vscode.window.showQuickPick(['Revoke access', 'Cancel'], { placeHolder: `Remove ${participant.displayName}? Reads and sharing stop in both directions. Previously copied text cannot be recalled.` });
   if (choice !== 'Revoke access' || client.approvedParticipant?.participantId !== participant.participantId) { return; }
   await client.revokeParticipant();
   void vscode.window.showInformationMessage('Participant access revoked. Share a new invite if you want to connect again.');
  }),
		command('pairbridge.configureSharing', async () => {
			const scope = await reviewScope();
			if (!scope) { return; }
			await sharing.setScope(scope);
			void vscode.window.showInformationMessage('Sharing folder reviewed and exposed for read-only browsing in the PairBridge sidebar. Previous shares were cleared.');
		}),
		command('pairbridge.shareCurrentFile', async () => {
			const document = vscode.window.activeTextEditor?.document;
			if (!document) { throw new Error('Open the local text file you want to share first.'); }
			if (!await ensureScope()) { return; }
			await sharing.share(document);
			void vscode.window.showInformationMessage('Selected file shared read-only. Unsaved changes will update live.');
		}),
		command('pairbridge.shareFiles', async () => {
			if (!await ensureScope()) { return; }
			const selected = await vscode.window.showOpenDialog({ title: 'Select your local files to share read-only', openLabel: 'Share Files',
				canSelectFiles: true, canSelectFolders: false, canSelectMany: true,
				defaultUri: sharing.reviewedScope ? vscode.Uri.file(sharing.reviewedScope.root) : undefined });
			if (!selected?.length) { return; }
			let shared = 0; const failures: string[] = [];
			for (const uri of selected) {
				try { await sharing.shareUri(uri); shared++; }
				catch (error) { const failure=diagnostics.add('sharing',error); refreshDiagnostics(); failures.push(`[${failure.code}] ${failure.message} ${failure.next}`); }
			}
			if (failures.length) { void vscode.window.showWarningMessage(`${shared} selected file(s) shared; ${failures.length} could not be shared. ${failures[0]}`); }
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
			if (!files.length && client.remoteScopes.length) { await vscode.commands.executeCommand('pairbridge.sharedFiles.focus'); return; }
			if (!files.length) { throw new Error('No shared folder or selected file is currently available. Ask the owner to review a folder.'); }
			const selected = files.length === 1 ? { file: files[0] } : await vscode.window.showQuickPick(files.map(file => ({ label: file.relativePath, file })), { placeHolder: 'Select a shared file' });
			if (selected) { await sharing.open(selected.file); }
		}),
		command('pairbridge.startSession', async () => {
			const scope = await reviewScope(); if (!scope) { return; }
			const name = await displayName(); if (name === undefined) { return; }
			await startReviewedSession(client, sharing, scope, name.trim(), connect, true);
			if (client.state.kind !== 'host') { return; }
			const inviteCode = client.state.inviteCode;
			void vscode.window.showInformationMessage('Session started. Copy the invite to share it privately.', 'Copy Invite Code')
				.then(choice => { if (choice) { return vscode.env.clipboard.writeText(inviteCode); } return undefined; });
		}),
  command('pairbridge.joinSession', async input => {
   const form = input && typeof input === 'object' ? input as Record<string, unknown> : undefined;
   const validInvite = (value: string) => quickInviteSchema.safeParse(value).success || /^[a-f0-9]{32}$/.test(value);
   const inviteCode = form ? form.inviteCode : await vscode.window.showInputBox({
    prompt: 'Enter the six-digit invite from the session host',
    validateInput: value => validInvite(value.trim()) ? undefined : 'Enter a six-digit invite code.'
   });
   if (inviteCode === undefined) { return; }
   if (typeof inviteCode !== 'string' || !validInvite(inviteCode.trim())) { throw new Error('Enter a six-digit invite code.'); }
   const name = connections.model.profile?.username ?? (form ? form.displayName : await displayName());
   if (name === undefined) { return; }
   if (typeof name !== 'string' || !name.trim() || name.length > 80) { throw new Error('Enter a name from 1 to 80 characters.'); }
   await connect();
   const code = inviteCode.trim();
   const result = await client.join(code, name.trim(), quickInviteSchema.safeParse(code).success);
   void vscode.window.showInformationMessage(result.type === 'session.admitted'
    ? 'Joined PairBridge. Browse shared files or review your own folder to share it.'
    : 'Join request sent. Waiting for host approval.');
  }),
		command('pairbridge.reviewJoinRequests', async input => {
			if (client.state.kind !== 'host') { throw new Error('Only the session host can review join requests.'); }
			if (!client.pendingRequests.length) { void vscode.window.showInformationMessage('No pending join requests.'); return; }
   if (input && typeof input === 'object') {
    const decision = input as Record<string, unknown>;
    const request = client.pendingRequests.find(item => item.joinRequestId === decision.joinRequestId);
    if (!request || typeof decision.approve !== 'boolean') { return; }
    await client.decide(request.joinRequestId, decision.approve); return;
   }
			const selected = await vscode.window.showQuickPick(client.pendingRequests.map(request => ({ label: request.displayName, description: request.joinRequestId, request })), { placeHolder: 'Select a pending participant' });
			if (!selected) { return; }
			const action = await vscode.window.showQuickPick(['Approve', 'Reject'], { placeHolder: `Review ${selected.label}. Your reviewed folder will be browsable read-only after approval.` });
			if (!action) { return; }
			await client.decide(selected.request.joinRequestId, action === 'Approve');
			void vscode.window.showInformationMessage(action === 'Approve' ? 'Participant approved. Reviewed folders are available read-only; content is fetched on demand.' : 'Join request rejected.');
		}),
		command('pairbridge.copyInviteCode', async () => {
			if (client.state.kind !== 'host') { throw new Error('Only the session host has an invite code to copy.'); }
			await vscode.env.clipboard.writeText(client.state.inviteCode);
			void vscode.window.showInformationMessage('PairBridge invite code copied.');
		}),
		command('pairbridge.refreshInvite', async () => {
			if (client.state.kind !== 'host') { throw new Error('Only the host can refresh an invite.'); }
			await client.request({ protocolVersion: 2, requestId: 'refresh_' + Date.now(), type: 'session.refreshInvite', payload: { sessionId: client.state.sessionId } });
			void vscode.window.showInformationMessage('New invite ready for 10 minutes. The previous invite no longer works. Use Copy Invite Code.');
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
			const confirm=await vscode.window.showQuickPick(['End session for everyone','Cancel'],{title:'End PairBridge session',placeHolder:'All access and the invite will stop. Copied text cannot be recalled.'});
   if(confirm!=='End session for everyone') { return; }
   await client.leave(); void vscode.window.showInformationMessage('PairBridge session ended.');
		}),
		command('pairbridge.sessionStatus', async () => {
			void vscode.window.showInformationMessage(client.state.kind === 'idle' ? `PairBridge: ${client.state.reason ?? 'no active session'}. ${client.canReconnect ? 'Use Reconnect and Request Approval. ' : ''}Sharing is stopped; old shared tabs are unavailable.`
				: `PairBridge: ${client.state.kind === 'member' ? 'approved participant' : client.state.kind}. ${client.pendingRequests.length} pending requests. You share ${sharing.ownedFiles.length} file(s); the other participant shares ${client.availableFiles.length}. Reviewed folders are browsable read-only; selected files are optional shortcuts.`);
		})
	);
 const treeAction = (id: string, action: (node: SharedTreeNode) => Promise<unknown> | void) => vscode.commands.registerCommand(id, async (node: SharedTreeNode) => {
  try { await action(node); } catch (error) { report(error,'browse'); }
 });
 context.subscriptions.push(tree, view, remoteEditorIdentity(client, sharing.provider),
  treeAction('pairbridge.openTreeFile', node => tree.open(node)),
  treeAction('pairbridge.loadMoreSharedFiles', node => { if (node instanceof SharedTreeNode) { return tree.load(node); } }),
  treeAction('pairbridge.retrySharedDirectory', node => { if (node instanceof SharedTreeNode) { return tree.load(node, true); } }),
  vscode.commands.registerCommand('pairbridge.refreshSharedFiles', () => tree.refresh()),
  vscode.commands.registerCommand('pairbridge.browseSharedFiles', () => vscode.commands.executeCommand('pairbridge.sharedFiles.focus')),
  vscode.commands.registerCommand('pairbridge.stopSharingFolder', async () => {
   if (busy || !sharing.reviewedScope) { return; }
   busy = true; renderStatus();
   try {
    const scope = sharing.reviewedScope;
    const confirm = await vscode.window.showQuickPick(['Stop sharing folder','Cancel'], { title: 'Stop sharing ' + basename(scope.root), placeHolder: 'Withdraw this folder and its shared files from your teammate?' });
    if (confirm !== 'Stop sharing folder' || sharing.reviewedScope !== scope) { return; }
    await sharing.clearScope(); void vscode.window.showInformationMessage('Stopped sharing your folder. Peer-owned shares remain available.');
   }
   catch (error) { report(error,'sharing'); }
   finally { busy = false; renderStatus(); }
  })
 );
 const assistant = new AssistantPanel(client, sharing, renderStatus);
 context.subscriptions.push(assistant);
 const connections = new Connections(context, client, renderStatus);
 context.subscriptions.push(connections);
 sessionView = new SessionView(context.extensionUri, () => sessionViewModel({
  state: client.state, busy, connecting, actions: [...allowed()],
  folder: sharing.reviewedScope ? basename(sharing.reviewedScope.root) : undefined,
  requests: client.pendingRequests, peer: client.approvedParticipant?.displayName, peerAvatar: client.approvedParticipant?.avatarUrl,
  canReconnect: client.canReconnect, reconnectsDirectly: client.reconnectsDirectly,
  connections: connections.model, assistant: assistant.model
 }), async (action,input) => {
  try {
   const connectionAction = connectionActions.find(candidate => candidate === action);
   if (action.startsWith('assistant')) { await assistant.execute(action, input); }
   else if (connectionAction) { await connections.execute(connectionAction, input); }
   else { await vscode.commands.executeCommand('pairbridge.' + action,input); }
  } catch (error) { report(error); }
 });
 context.subscriptions.push(sessionView, vscode.window.registerWebviewViewProvider('pairbridge.session',sessionView),
  vscode.commands.registerCommand('pairbridge.manageSession',async()=>{
   const selected=await vscode.window.showQuickPick([...allowed()].filter(action=>action!=='sessionStatus').map(action=>({label:actionLabels[action],action})),{title:'PairBridge · '+sessionPresentation(client.state).title,placeHolder:'Choose a session or sharing action'});
   if(selected) { await vscode.commands.executeCommand('pairbridge.'+selected.action); }
  }),
  vscode.commands.registerCommand('pairbridge.showDiagnostics',()=>{refreshDiagnostics();output.show(true);}),
  vscode.commands.registerCommand('pairbridge.clearDiagnostics',()=>{diagnostics.clear();refreshDiagnostics();})
 );
 client.on('message', renderStatus);
 renderStatus();
}
