import { lstat, realpath, opendir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { hardExcludedNames, defaultSharingRules, sharingRulesSchema, pathDenial, isTextContent, MAX_DOCUMENT_BYTES, type SharingRules } from '@pairbridge/protocol';

export const protectedNames = hardExcludedNames;
export interface SharingPolicyOptions { roots: string[]; excludedNames?: string[]; rules?: SharingRules }
export interface ResolvedShare { root: string; realPath: string; relativePath: string; dev: number; ino: number; birthtimeMs: number; size: number }
export interface RootIdentity { root: string; dev: number; ino: number; birthtimeMs: number }
export interface ReviewedScope extends RootIdentity { id: string; rules: SharingRules; respectGitignore: boolean; gitignoreHash: string; settingsFingerprint?: string; relayOrigin?: string }
export interface PreviewEntry { path: string; allowed: boolean; reason: string }
export interface ScopeReview { scope: ReviewedScope; entries: PreviewEntry[]; truncated: boolean }

function inside(root: string, file: string): boolean {
 const relative = path.relative(root, file);
 return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}
function policy(options: SharingPolicyOptions): SharingRules { return sharingRulesSchema.parse(options.rules ?? { ...defaultSharingRules, excludedNames: options.excludedNames ?? [] }); }

export async function validateRoot(root: string): Promise<RootIdentity> {
 if (!path.isAbsolute(root)) { throw new Error('Choose an absolute local folder.'); }
 const logical = path.resolve(root);
 const info = await lstat(logical);
 if (info.isSymbolicLink() || !info.isDirectory()) { throw new Error('Choose a real local directory; symlinks and junctions are unsupported.'); }
 const canonical = await realpath(logical);
 const home = await realpath(homedir());
 const broadRoots = new Set([path.parse(canonical).root, home, path.dirname(home), await realpath(tmpdir()), '/etc', '/proc', '/sys', '/dev', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/boot', '/root']);
 if (broadRoots.has(canonical)) { throw new Error('Choose a project folder, not an entire drive, home, system or temporary directory.'); }
 if (pathDenial(canonical.split(path.sep).filter(Boolean).join('/'), { ...defaultSharingRules, includeGenerated: true }, true)) { throw new Error('Sensitive/internal folders cannot be a sharing root.'); }
 return { root: canonical, dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs };
}
export async function readRootGitignore(root: string): Promise<string> {
 const file = path.join(root, '.gitignore');
 let info;
 try { info = await lstat(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return ''; } throw error; }
 if (info.isSymbolicLink() || !info.isFile() || info.size > 16384) { throw new Error('Root .gitignore must be a regular file at most 16 KiB, or explicitly turn off its import and review again.'); }
 const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
 try {
  const current = await handle.stat();
  if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size > 16384) { throw new Error('Root .gitignore changed while checking. Review again.'); }
  const buffer = Buffer.alloc(16385); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
  if (bytesRead > 16384) { throw new Error('Root .gitignore exceeds 16 KiB.'); }
  const text = buffer.subarray(0, bytesRead).toString('utf8');
  if (!isTextContent(text)) { throw new Error('Root .gitignore must be text.'); }
  return text;
 } finally { await handle.close(); }
}
export async function assertScope(scope: ReviewedScope): Promise<void> {
 const current = await validateRoot(scope.root);
 if (current.root !== scope.root || current.dev !== scope.dev || current.ino !== scope.ino || current.birthtimeMs !== scope.birthtimeMs) { throw new Error('Sharing root identity changed. Review the folder again.'); }
 if (scope.respectGitignore && createHash('sha256').update(await readRootGitignore(scope.root)).digest('hex') !== scope.gitignoreHash) { throw new Error('Root .gitignore changed. Review the folder again.'); }
}
export async function resolveSharingFile(filePath: string, options: SharingPolicyOptions): Promise<ResolvedShare> {
 if (!path.isAbsolute(filePath) || !options.roots.length || options.roots.some(root => !path.isAbsolute(root))) { throw new Error('Select and review one absolute sharing root first.'); }
 const logical = path.resolve(filePath);
 const root = options.roots.map(item => path.resolve(item)).find(item => inside(item, logical));
 if (!root) { throw new Error('Selected file is outside the reviewed sharing root.'); }
 const rootInfo = await validateRoot(root);
 const relativePath = path.relative(root, logical).split(path.sep).join('/');
 const denial = pathDenial(relativePath, policy(options)); if (denial) { throw new Error(denial); }
 let current = rootInfo.root; let info = await lstat(current);
 const segments = relativePath.split('/');
 for (let i = 0; i < segments.length; i++) {
  current = path.join(current, segments[i]); info = await lstat(current);
  if (info.isSymbolicLink()) { throw new Error('Symlinks and junctions are unsupported for sharing.'); }
  if (i < segments.length - 1 && !info.isDirectory()) { throw new Error('Source parent is not a directory.'); }
 }
 if (!info.isFile()) { throw new Error('Only regular text files can be shared.'); }
 const canonical = await realpath(logical);
 if (!inside(rootInfo.root, canonical)) { throw new Error('Source escapes the reviewed root.'); }
 return { root: rootInfo.root, realPath: canonical, relativePath, dev: info.dev, ino: info.ino, birthtimeMs: info.birthtimeMs, size: info.size };
}
export async function reviewRoot(folder: string, options: { excludedNames?: string[]; includeGenerated?: boolean; respectGitignore?: boolean } = {}): Promise<ScopeReview> {
 const identity = await validateRoot(folder);
 const respectGitignore = options.respectGitignore ?? true;
 const rawGitignore = respectGitignore ? await readRootGitignore(identity.root) : '';
 // Comments/blank lines are not needed by the relay. Keep only effective rule lines.
 const gitignore = rawGitignore.split(/\r?\n/).filter(line => line.length && !line.startsWith('#')).join('\n');
 const rules = sharingRulesSchema.parse({ excludedNames: options.excludedNames ?? [], includeGenerated: options.includeGenerated ?? false, gitignore });
 const rootDenial = pathDenial(identity.root.split(path.sep).filter(Boolean).join('/'), { ...rules, gitignore: '' }, true);
 if (rootDenial) { throw new Error(rootDenial + ' Choose another root or explicitly review generated/custom exclusions.'); }
 const scope: ReviewedScope = Object.freeze({ ...identity, id: randomUUID(), respectGitignore, gitignoreHash: createHash('sha256').update(rawGitignore).digest('hex'), rules: Object.freeze({ ...rules, excludedNames: Object.freeze([...rules.excludedNames]) as unknown as string[] }) });
 const entries: PreviewEntry[] = []; const pending = [''];
 while (pending.length && entries.length < 200) {
  const relative = pending.shift()!;
  let current = scope.root;
  for (const segment of relative.split('/').filter(Boolean)) {
   current = path.join(current, segment);
   const info = await lstat(current);
   if (info.isSymbolicLink() || !info.isDirectory()) { throw new Error('Preview directory changed or became a symlink. Review again.'); }
  }
  if (relative && !inside(scope.root, await realpath(current))) { throw new Error('Preview directory escapes the sharing root.'); }
  const directory = await opendir(path.join(scope.root, relative));
  try {
   while (entries.length < 200) {
    const item = await directory.read(); if (!item) { break; }
    const name = relative ? `${relative}/${item.name}` : item.name;
    let reason = pathDenial(name, rules, item.isDirectory());
    if (item.isSymbolicLink()) { reason = 'Symlink/junction excluded.'; }
    else if (!item.isDirectory() && !item.isFile()) { reason = 'Only regular text files are supported.'; }
    else if (!reason && item.isFile()) {
     const checked = await resolveSharingFile(path.join(scope.root, name), { roots: [scope.root], rules });
     const info = await lstat(checked.realPath); if (info.size > MAX_DOCUMENT_BYTES) { reason = 'Disk file exceeds 256 KiB; an explicitly selected edited buffer is checked separately.'; }
    }
    entries.push({ path: name + (item.isDirectory() ? '/' : ''), allowed: !reason, reason: reason ?? (item.isDirectory() ? 'Eligible directory' : 'Eligible text candidate; buffer validation occurs before sharing') });
    if (!reason && item.isDirectory()) { pending.push(name); }
   }
  } finally { await directory.close(); }
 }
 await assertScope(scope);
 return { scope, entries, truncated: entries.length === 200 || pending.length > 0 };
}
