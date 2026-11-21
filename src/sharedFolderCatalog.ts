import { lstat, opendir, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { MAX_CATALOG_ENTRIES, MAX_DOCUMENT_BYTES, MAX_TREE_PAGE_ENTRIES, pathDenial, type SharedFile, type TreeEntry } from '@pairbridge/protocol';
import { assertScope, type ReviewedScope } from './sharingPolicy';

interface Node { entry: TreeEntry; dev: number; ino: number; birthtimeMs: number; revision?: number }
// Metadata only: each request scans one directory, never its descendants.
export class SharedFolderCatalog {
 private readonly nodes = new Map<string, Node>();
 private readonly paths = new Map<string, Node>();
 constructor(readonly scope: ReviewedScope, private readonly selected: (absolutePath: string) => SharedFile | undefined) {}
 forget(absolute: string): string[] {
  const retired: string[] = [];
  const relative = path.relative(this.scope.root, absolute).split(path.sep).join('/');
  for (const [name, node] of this.paths) {
   if (name === relative || name.startsWith(relative + '/')) { retired.push(node.entry.fileId); this.paths.delete(name); this.nodes.delete(node.entry.fileId); }
  }
  return retired;
 }
 adopt(file: SharedFile, identity: { dev: number; ino: number; birthtimeMs: number }): void {
  this.forget(path.join(this.scope.root, file.relativePath));
  if (this.nodes.size >= MAX_CATALOG_ENTRIES) { throw new Error('Shared tree metadata limit reached. Review the folder again.'); }
  const node: Node = { entry: { fileId: file.fileId, generation: file.generation, relativePath: file.relativePath, kind: 'file' }, dev: identity.dev, ino: identity.ino, birthtimeMs: identity.birthtimeMs };
  this.paths.set(file.relativePath, node); this.nodes.set(file.fileId, node);
 }
 async directory(id: string): Promise<string> {
  const node = id === 'root' ? undefined : this.nodes.get(id);
  if (id !== 'root' && (!node || node.entry.kind !== 'directory')) { throw new Error('Unknown shared directory. Refresh the tree.'); }
  const relative = node?.entry.relativePath ?? '';
  await assertScope(this.scope);
  let current = this.scope.root;
  for (const segment of relative.split('/').filter(Boolean)) {
   current = path.join(current, segment); const stat = await lstat(current);
   if (stat.isSymbolicLink() || !stat.isDirectory()) { throw new Error('Shared directory is unavailable. Refresh the tree.'); }
  }
  if (relative && pathDenial(relative, this.scope.rules, true)) { throw new Error('Shared directory is excluded.'); }
  if (await realpath(current) !== current) { throw new Error('Shared directory identity changed.'); }
  const stat = await lstat(current);
  if (node && (node.dev !== stat.dev || node.ino !== stat.ino || node.birthtimeMs !== stat.birthtimeMs)) { throw new Error('Shared directory identity changed. Refresh the tree.'); }
  return relative;
 }
 async list(directoryId: string, cursor: number): Promise<{ entries: TreeEntry[]; nextCursor?: number }> {
  const relative = await this.directory(directoryId);
  const directory = await opendir(path.join(this.scope.root, relative));
  const entries: TreeEntry[] = []; let index = 0; let scanned = 0; let ended = false;
  try {
   while (index < MAX_CATALOG_ENTRIES && entries.length < MAX_TREE_PAGE_ENTRIES && scanned < 1000) {
    const item = await directory.read(); if (!item) { ended = true; break; }
    if (index++ < cursor) { continue; } scanned++;
    if (item.isSymbolicLink() || (!item.isDirectory() && !item.isFile())) { continue; }
    const name = relative ? relative + '/' + item.name : item.name;
    const kind = item.isDirectory() ? 'directory' : 'file';
    if (pathDenial(name, this.scope.rules, kind === 'directory')) { continue; }
    const absolute = path.join(this.scope.root, name);
    let stat;
    try { stat = await lstat(absolute); } catch { continue; }
    if (stat.isSymbolicLink() || (kind === 'directory' ? !stat.isDirectory() : !stat.isFile()) || (kind === 'file' && stat.size > MAX_DOCUMENT_BYTES)) { continue; }
    const preferred = kind === 'file' ? this.selected(absolute) : undefined;
    let node = this.paths.get(name);
    if (!node || node.dev !== stat.dev || node.ino !== stat.ino || node.birthtimeMs !== stat.birthtimeMs || node.entry.kind !== kind || (preferred && preferred.fileId !== node.entry.fileId)) {
     if (!node && this.nodes.size >= MAX_CATALOG_ENTRIES) { throw new Error('Shared tree metadata limit reached. Review the folder again to reset it.'); }
     if (node) { this.nodes.delete(node.entry.fileId); }
     node = { entry: { fileId: preferred?.fileId ?? randomUUID(), generation: preferred?.generation ?? randomUUID(), relativePath: name, kind }, dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs };
     this.nodes.set(node.entry.fileId, node); this.paths.set(name, node);
    }
    entries.push(node.entry);
   }
  } finally { await directory.close(); }
  await this.directory(directoryId);
  if (!ended && index >= MAX_CATALOG_ENTRIES) { throw new Error('Directory scan limit is 10,000 entries. Choose a smaller sharing folder.'); }
  return { entries, ...(!ended ? { nextCursor: index } : {}) };
 }
 nextRevision(fileId: string, floor: number): number {
  const node = this.nodes.get(fileId);
  const revision = Math.max(floor, node?.revision ?? 0) + 1;
  if (node) { node.revision = revision; }
  return revision;
 }
 file(fileId: string, generation: string): Node | undefined {
  const node = this.nodes.get(fileId);
  return node?.entry.kind === 'file' && node.entry.generation === generation ? node : undefined;
 }
}
