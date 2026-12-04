import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { defaultSharingRules, hasLikelyCredential, isTextContent, pathDenial, type AssistantReply } from '@pairbridge/protocol';
import type { SessionClient } from './sessionClient';
import type { FileSharing } from './fileSharing';
import { resolveSharingFile } from './sharingPolicy';

export class AssistantPanel implements vscode.Disposable {
 private status = { supported: false, enabled: false, granted: false };
 private answer?: Extract<AssistantReply, { ok: true }>;
 private error?: string;
 private working = false;
 private polling = false;
 private consentBusy = false;
 private epoch = -1;
 private disposed = false;
 private attachmentDocument?: vscode.TextDocument;
 private attachmentId?: string;
 private readonly timer: ReturnType<typeof setInterval>;

 constructor(private readonly client: SessionClient, private readonly sharing: FileSharing, private readonly refresh: () => void) {
  this.timer = setInterval(() => void this.poll(), 2000);
  client.on('state', this.onState);
 }

 private readonly onState = () => {
  if (this.epoch === this.client.connectionEpoch) { return; }
  this.epoch = this.client.connectionEpoch;
  this.status = { supported: false, enabled: false, granted: false };
  this.answer = undefined; this.error = undefined;
  this.refresh();
  void this.poll();
 };

 private async poll() {
  const state = this.client.state, epoch = this.client.connectionEpoch;
  if (this.polling || this.disposed || (state.kind !== 'host' && state.kind !== 'member')) { return; }
  this.polling = true;
  try {
   const status = await this.client.assistantStatus(state.sessionId);
   if (!this.disposed && epoch === this.client.connectionEpoch &&
     (status.supported !== this.status.supported || status.enabled !== this.status.enabled || status.granted !== this.status.granted)) {
    this.status = status;
    if (!status.granted) { this.answer = undefined; }
    this.refresh();
   }
  } finally { this.polling = false; }
 }

 get model() {
  const state = this.client.state, active = state.kind === 'host' || state.kind === 'member';
  const doc = vscode.window.activeTextEditor?.document;
  if (doc !== this.attachmentDocument) { this.attachmentDocument = doc; this.attachmentId = doc ? randomUUID() : undefined; }
  return { ...this.status, working: this.working, error: this.error,
   canConsent: active && this.status.supported && !!this.sharing.reviewedScope && (state.kind === 'member' || !!this.client.approvedParticipant),
   consent: this.sharing.allowsAssistantReads,
   attachmentId: this.attachmentId,
   attachmentName: doc?.uri.scheme === 'file' ? basename(doc.uri.fsPath) : undefined,
   answer: this.answer?.answer,
   references: this.answer?.references.map(({ file, line }) => ({ path: file.relativePath, line })) };
 }

 async execute(action: string, input: unknown) {
  const state = this.client.state, epoch = this.client.connectionEpoch;
  if (state.kind !== 'host' && state.kind !== 'member') { return; }
  if (action === 'assistantAllow' || action === 'assistantRevoke') {
   if (this.consentBusy || !this.model.canConsent) { return; }
   const scope = this.sharing.reviewedScope;
   const teammate = this.client.approvedParticipant?.participantId;
   const allow = action === 'assistantAllow';
   this.consentBusy = true;
   try {
    if (allow && !await vscode.window.showWarningMessage('Allow Ask PairBridge to send eligible shared code to OpenAI?', {
     modal: true, detail: 'This includes unsaved edits from your reviewed folder. Revoking stops future reads. Code already sent is subject to OpenAI API data policies.'
    }, 'Allow Ask PairBridge')) { return; }
    if (epoch !== this.client.connectionEpoch || teammate !== this.client.approvedParticipant?.participantId || this.sharing.reviewedScope !== scope) { return; }
    await this.sharing.setAssistantAccess(allow, scope);
    this.error = undefined;
   } catch { this.error = 'Could not change AI access. Check the session and try again.'; }
   finally { this.consentBusy = false; this.refresh(); }
   return;
  }
  if (action === 'assistantOpen') {
   const reference = typeof input === 'number' && Number.isInteger(input) ? this.answer?.references[input] : undefined;
   if (!reference || !this.status.granted) { return; }
   try {
    const editor = await this.sharing.open(reference.file);
    const position = new vscode.Position(Math.min(reference.line, editor.document.lineCount) - 1, 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position));
   } catch { this.error = 'The referenced file is unavailable. Ask again for a fresh result.'; }
   return;
  }
  if (action !== 'assistantAsk' || this.working || !this.status.granted || !input || typeof input !== 'object') { return; }
  const { question, attach } = input as Record<string, unknown>;
  if (typeof question !== 'string' || !question.trim() || question.length > 1500) { return; }
  this.working = true; this.error = undefined; this.answer = undefined; this.refresh();
  try {
   const attachment = attach !== undefined ? await this.attachment(attach) : undefined;
   if (epoch !== this.client.connectionEpoch || this.disposed) { return; }
   const result = await this.client.askAssistant({ sessionId: state.sessionId, question: question.trim(), attachment });
   if (epoch !== this.client.connectionEpoch || this.disposed) { return; }
   if (result.ok) { this.answer = result; }
   else { this.error = result.message; }
  } catch (error) {
   if (epoch === this.client.connectionEpoch) { this.error = error instanceof AttachmentError ? error.message : 'Could not complete the question. Check your session and retry.'; }
  } finally { this.working = false; this.refresh(); }
 }

 private async attachment(selection: unknown) {
  const doc = vscode.window.activeTextEditor?.document;
  const folder = doc?.uri.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(doc.uri) : undefined;
  if (typeof selection !== 'string' || selection !== this.attachmentId || doc !== this.attachmentDocument || !doc || !folder || folder.uri.scheme !== 'file') { throw new AttachmentError('Open a text file in your local workspace to attach it.'); }
  const rules = defaultSharingRules;
  try {
   if (pathDenial(doc.uri.fsPath.split(/[\\/]/).filter(Boolean).join('/'), rules)) { throw new Error(); }
   await resolveSharingFile(doc.uri.fsPath, { roots: [folder.uri.fsPath], rules });
  } catch { throw new AttachmentError('This file is excluded or unavailable.'); }
  const content = doc.getText();
  if (!content || !isTextContent(content) || Buffer.byteLength(content) > 8192 || hasLikelyCredential(content)) {
   throw new AttachmentError('Attach a nonempty text file up to 8 KiB without credentials.');
  }
  return { name: basename(doc.uri.fsPath), content };
 }

 dispose() {
  this.disposed = true; clearInterval(this.timer); this.client.off('state', this.onState);
 }
}
class AttachmentError extends Error {}
