import * as vscode from 'vscode';
import { CodexBridge } from './codexBridge';
import { SessionRequestError, type SessionClient } from './sessionClient';
import type { FileSharing } from './fileSharing';
import { existsSync } from 'node:fs';

export function registerCodexCommands(context: vscode.ExtensionContext, client: SessionClient, sharing: FileSharing): void {
 const bridge = new CodexBridge(client);
 let changingConsent = false;
 const register = (command: string, action: () => Promise<void> | void) => vscode.commands.registerCommand('pairbridge.' + command, async () => {
  try { await action(); }
  catch (error) {
   const message = error instanceof SessionRequestError && error.code === 'INVALID_MESSAGE'
    ? 'This PairBridge relay needs the Codex update. Use an updated local relay.'
    : error instanceof SessionRequestError || !(error instanceof Error) || 'code' in error
     ? 'PairBridge could not complete this Codex action. Check your session and retry.'
     : error.message;
   void vscode.window.showWarningMessage(message);
  }
 });
 const setConsent = async (allow: boolean) => {
  if (changingConsent || allow === sharing.allowsCodexReads) { return; }
  const state = client.state;
  const scope = sharing.reviewedScope;
  if (!scope || (state.kind !== 'host' && state.kind !== 'member')) { throw new Error('Review a folder in an active PairBridge session first.'); }
  const teammate = client.approvedParticipant;
  if (allow && state.kind === 'host' && !teammate) { throw new Error('Approve your teammate before granting Codex access.'); }
  changingConsent = true;
  try {
   if (allow) {
    const choice = await vscode.window.showWarningMessage('Allow your teammate to send code from your reviewed folder and selected shares to Codex for this session?', {
     modal: true,
     detail: 'This includes unsaved edits and eligible files added to this folder while access is on. Revoke Teammate Codex Reads stops future requests. Code already sent may remain in the teammate’s chat.'
    }, 'Allow Codex Reads');
    if (!choice) { return; }
    if (client.state !== state || (state.kind === 'host' && client.approvedParticipant !== teammate)) {
     throw new Error('The session or teammate changed. Confirm Codex access again.');
    }
   }
   await sharing.setCodexAccess(allow, scope);
   void vscode.window.showInformationMessage(allow ? 'Your teammate can now read your shared files with Codex.' : 'Your teammate’s future Codex reads are blocked.');
  } finally { changingConsent = false; }
 };
 context.subscriptions.push(
  bridge,
  register('connectCodex', async () => {
   if (vscode.env.remoteName) { throw new Error('Open a local VS Code window to connect PairBridge to Codex.'); }
   const bundle = context.asAbsolutePath('dist/pairbridge-mcp.cjs');
   const executable = existsSync(bundle) ? bundle : context.asAbsolutePath('out/codexMcp.js');
   if (!existsSync(executable)) { throw new Error('Build PairBridge with pnpm run compile, then try again.'); }
   const socket = await bridge.start();
   const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
   await vscode.env.clipboard.writeText(`codex mcp add pairbridge -- node ${quote(executable)} ${quote(socket)}`);
   void vscode.window.showInformationMessage('Copied the PairBridge MCP setup command. Run it in a terminal, then start a new Codex session.');
  }),
  register('disconnectCodex', () => {
   bridge.stop();
   void vscode.window.showInformationMessage('PairBridge disconnected from Codex in this window.');
  }),
  register('allowCodexReads', () => setConsent(true)),
  register('revokeCodexReads', () => setConsent(false))
 );
}
