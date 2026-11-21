import ignore from 'ignore';
import { z } from 'zod';

export const hardExcludedNames = ['.git', '.hg', '.svn', '.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx',
	'.ssh', '.aws', '.gnupg', '.npmrc', '.pypirc', '.netrc', 'credentials', 'credentials.json'];
export const defaultExcludedNames = ['node_modules', 'vendor', 'dist', 'build', 'out', 'coverage', '.next', '.cache'];
export const basenamePatternSchema = z.string().min(1).max(128).refine(value => !/[\/\\\u0000-\u001f\u007f!]/.test(value) && value.trim() === value && !['.', '..'].includes(value));
export const sharingRulesSchema = z.strictObject({
	excludedNames: z.array(basenamePatternSchema).max(64),
	includeGenerated: z.boolean(),
	gitignore: z.string().max(16384).refine(value => new TextEncoder().encode(value).byteLength <= 16384)
});
export type SharingRules = z.infer<typeof sharingRulesSchema>;
export const defaultSharingRules: SharingRules = { excludedNames: [], includeGenerated: false, gitignore: '' };

function matches(name: string, patterns: string[]): boolean {
	const value = name.toLowerCase();
	return patterns.some(input => {
		const pattern = input.toLowerCase(); let i = 0; let j = 0; let star = -1; let restart = 0;
		while (i < value.length) {
			if (j < pattern.length && pattern[j] === value[i]) { i++; j++; }
			else if (pattern[j] === '*') { star = j++; restart = i; }
			else if (star >= 0) { j = star + 1; i = ++restart; }
			else { return false; }
		}
		while (pattern[j] === '*') { j++; }
		return j === pattern.length;
	});
}
const binaryExtensions = /\.(?:png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|7z|exe|dll|so|dylib|class|wasm|sqlite|db|mp[34]|woff2?|ttf|otf|der|docx|xlsx|pptx)$/i;

// Shared, deterministic policy: owner checks physical paths; relay checks exposed metadata.
export function pathDenial(relativePath: string, rules: SharingRules, directory = false): string | undefined {
	if (!relativePath || relativePath.length > 1024 || /[\\:\u0000-\u001f\u007f]/.test(relativePath)
		|| relativePath.split('/').some(segment => !segment || segment === '.' || segment === '..')) { return 'Invalid relative path.'; }
	const segments = relativePath.split('/');
	if (segments.some(segment => matches(segment, hardExcludedNames))) { return 'Sensitive or internal file is excluded.'; }
	if (!rules.includeGenerated && segments.some(segment => matches(segment, defaultExcludedNames))) { return 'Generated or dependency path is excluded.'; }
	if (segments.some(segment => matches(segment, rules.excludedNames))) { return 'Custom exclusion applies.'; }
	try { if (rules.gitignore && ignore().add(rules.gitignore).ignores(relativePath + (directory ? '/' : ''))) { return 'Root .gitignore exclusion applies.'; } }
	catch { return 'Invalid exclusion policy; review again.'; }
	if (!directory && binaryExtensions.test(relativePath)) { return 'Only text files are supported.'; }
	return undefined;
}
export function isTextContent(content: string): boolean { return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(content); }
