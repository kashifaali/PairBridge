import type { ErrorCode } from '@pairbridge/protocol';

export type DiagnosticCode = ErrorCode | 'RELAY_UNAVAILABLE' | 'CONNECTION_LOST' | 'REQUEST_TIMEOUT' | 'ACTION_FAILED';
export type DiagnosticOperation = 'session' | 'sharing' | 'browse' | 'connection';
export interface Failure { code: DiagnosticCode; message: string; next: string }
const guidance: Partial<Record<DiagnosticCode, [string, string]>> = {
 SESSION_NOT_FOUND: ['Invite expired or session ended.', 'Ask the host for a fresh invite.'],
 APPROVAL_REQUIRED: ['Host approval is required.', 'Wait for approval or cancel your request.'],
 NOT_AUTHORIZED: ['Access is no longer authorized.', 'Request access from the host again.'],
 SCOPE_CHANGED: ['The sharing folder changed.', 'Refresh Shared Files and choose a current file.'],
 SCOPE_REQUIRED: ['No sharing folder is reviewed.', 'Select and review your sharing folder.'],
 EXCLUDED_FILE: ['This file is excluded by sharing policy.', 'Choose an allowed file. Sensitive exclusions cannot be bypassed.'],
 UNSUPPORTED_FILE: ['This file is not supported text.', 'Choose a regular text file.'],
 PAYLOAD_TOO_LARGE: ['This file exceeds the 256 KiB limit.', 'Choose a smaller text file.'],
 FILE_NOT_FOUND: ['The owner could not provide this file.', 'Refresh Shared Files, then retry.'],
 FILE_NOT_SHARED: ['This file is no longer shared.', 'Refresh Shared Files and choose an available file.'],
 RATE_LIMITED: ['Too many requests.', 'Wait a moment before retrying.'],
 SESSION_FULL: ['The session or file limit was reached.', 'Close shared tabs or stop a selected share, then retry.'],
 REVISION_MISMATCH: ['The file revision changed.', 'Refresh Shared Files and reopen the current file.'],
 RELAY_UNAVAILABLE: ['Cannot reach the PairBridge relay. No session was started.', 'Start the relay with node pairbridge-relay.cjs (or pnpm run server in the source project), keep its terminal open, and check PairBridge: Server URL.'],
 CONNECTION_LOST: ['Connection closed. Shared content is unavailable.', 'Reconnect if available, or start/join a new session.'],
 REQUEST_TIMEOUT: ['The relay did not acknowledge the action. Its result is unknown.', 'Reconnect and check session status before trying again.'],
 ACTION_FAILED: ['PairBridge could not complete the action.', 'Check your session and reviewed folder, then retry.'],
 INVALID_MESSAGE: ['An invalid relay response was rejected.', 'Restart matching relay and extension versions, then join again.'],
 UNSUPPORTED_PROTOCOL_VERSION: ['Relay and extension versions differ.', 'Restart matching relay and extension versions.'],
 REQUEST_NOT_FOUND: ['That request is no longer available.', 'Refresh the session and choose a current request.'],
 SESSION_ENDED: ['The session ended.', 'Start or join a new session.'],
 ALREADY_IN_SESSION: ['A session is already active.', 'Leave or end it before starting another.'],
 JOIN_REJECTED: ['The host rejected the request.', 'Contact the host before requesting access again.'],
 INTERNAL_ERROR: ['The relay could not complete the action.', 'Check the relay, then start or join again.']
};
// Never render or retain raw Error.message, stacks, payloads, paths or tokens.
export function describeFailure(error: unknown): Failure {
 let code: DiagnosticCode = 'ACTION_FAILED';
 if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && Object.hasOwn(guidance, error.code)) { code = error.code as DiagnosticCode; }
 else {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/did not reply|result is unknown|timeout/i.test(message)) { code = 'REQUEST_TIMEOUT'; }
  else if (/cannot connect to the PairBridge relay/i.test(message)) { code = 'RELAY_UNAVAILABLE'; }
  else if (/connect|disconnected|relay.*URL/i.test(message)) { code = 'CONNECTION_LOST'; }
  else if (/256 KiB|byte limit/i.test(message)) { code = 'PAYLOAD_TOO_LARGE'; }
  else if (/excluded/i.test(message)) { code = 'EXCLUDED_FILE'; }
  else if (/binary|unsupported/i.test(message)) { code = 'UNSUPPORTED_FILE'; }
  else if (/invalid.*response/i.test(message)) { code = 'INVALID_MESSAGE'; }
  else if (/scope|review|outside|identity changed|EACCES|ENOENT|EPERM/i.test(message)) { code = 'SCOPE_CHANGED'; }
 }
 const [message, next] = guidance[code]!;
 return { code, message, next };
}
export const DIAGNOSTIC_LIMIT = 100;
export const DIAGNOSTIC_TTL_MS = 30 * 60 * 1000;
export class DiagnosticBuffer {
 private records: { time: number; operation: DiagnosticOperation; code: DiagnosticCode }[] = [];
 constructor(private readonly now: () => number = Date.now) {}
 add(operation: DiagnosticOperation, error: unknown): Failure {
  const failure = describeFailure(error);
  // Runtime allowlist too: callers cannot smuggle arbitrary values into metadata.
  const safeOperation = ['session', 'sharing', 'browse', 'connection'].includes(operation) ? operation : 'session';
  this.records.push({ time: this.now(), operation: safeOperation, code: failure.code });
  this.records = this.records.slice(-DIAGNOSTIC_LIMIT); this.prune(); return failure;
 }
 private prune(): void { const cutoff = this.now() - DIAGNOSTIC_TTL_MS; this.records = this.records.filter(record => record.time > cutoff); }
 render(): string { this.prune(); return 'PairBridge diagnostics — codes only; no source, paths or invites.\n' + this.records.map(record => `${new Date(record.time).toISOString()} ${record.operation} ${record.code}`).join('\n'); }
 clear(): void { this.records = []; }
}
