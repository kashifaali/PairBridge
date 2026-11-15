import { realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';

export const protectedNames = ['.git', 'node_modules', '.env', '.env.*', '*.pem', '*.key'];
export interface SharingPolicyOptions { roots: string[]; excludedNames?: string[] }
export interface ResolvedShare { root: string; realPath: string; relativePath: string }

function inside(root: string, file: string): boolean {
	const relative = path.relative(root, file);
	return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}
function excluded(file: string, patterns: string[]): boolean {
	const segments = file.split(path.sep);
	return patterns.some(pattern => {
		// Deliberately support basename globs only, not arbitrary path expressions.
		const expression = new RegExp(`^${pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
		return segments.some(segment => expression.test(segment));
	});
}

export async function resolveSharingFile(filePath: string, options: SharingPolicyOptions): Promise<ResolvedShare> {
	if (!path.isAbsolute(filePath) || options.roots.some(root => !path.isAbsolute(root))) { throw new Error('Sharing paths and configured root must be absolute.'); }
	const roots = options.roots.length ? options.roots : [path.dirname(filePath)];
	const logical = path.resolve(filePath);
	const root = roots.map(item => path.resolve(item)).find(item => inside(item, logical));
	if (!root) { throw new Error('Selected file is outside the allowed sharing root.'); }
	const patterns = [...protectedNames, ...(options.excludedNames ?? [])];
	if (excluded(logical, patterns)) { throw new Error('This file or directory is excluded from sharing.'); }
	try {
		const [canonicalRoot, canonicalFile] = await Promise.all([realpath(root), realpath(logical)]);
		if (!inside(canonicalRoot, canonicalFile)) { throw new Error('A symbolic link points outside the allowed sharing root.'); }
		if (excluded(canonicalFile, patterns)) { throw new Error('The resolved file is excluded from sharing.'); }
		if (!(await stat(canonicalFile)).isFile()) { throw new Error('Only regular text files can be shared.'); }
		return { root: canonicalRoot, realPath: canonicalFile, relativePath: path.relative(root, logical).split(path.sep).join('/') };
	} catch (error) {
		if (error instanceof Error && 'code' in error) { throw new Error('Sharing source or root is missing or cannot be inspected.'); }
		throw error;
	}
}
