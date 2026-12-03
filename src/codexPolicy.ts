// A conservative check for common credential formats in otherwise eligible source.
const knownCredential = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{30,}|sb_secret_[a-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-(?:proj-|live-|test-)?[a-z0-9_-]{20,}|xox[baprs]-[a-z0-9-]{15,}|AIza[a-z0-9_-]{35})\b/i;
const literalSecret = /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|password|secret[_-]?key)["']?\s*[:=]\s*["'`][^\s"'`]{8,}["'`]/i;
const urlCredentials = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|https?):\/\/[^\s/:]+:[^\s/@]+@/i;

export function hasLikelyCredential(content: string): boolean {
 return knownCredential.test(content) || literalSecret.test(content) || urlCredentials.test(content);
}
