import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, symlink, unlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveSharingFile } from '../sharingPolicy';

async function fixture() {
	const base = await mkdtemp(join(tmpdir(), 'pairbridge-policy-'));
	const root = join(base, 'allowed'); await mkdir(root);
	await writeFile(join(root, 'source.ts'), '// synthetic allowed');
	await writeFile(join(base, 'outside.ts'), '// synthetic outside');
	return { base, root, options: { roots: [root] } };
}

test('E3 canonical boundaries allow selected text and deny traversal, sibling-prefix and directory requests', async t => {
	const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
	assert.equal((await resolveSharingFile(join(f.root, 'source.ts'), f.options)).relativePath, 'source.ts');
	await assert.rejects(resolveSharingFile(resolve(f.root, '../outside.ts'), f.options), /outside/);
	await assert.rejects(resolveSharingFile(f.root + '-sibling/source.ts', f.options), /outside/);
	await mkdir(join(f.root, 'folder'));
	await assert.rejects(resolveSharingFile(join(f.root, 'folder'), f.options), /regular/);
});

test('E3 external symlinks and excluded target aliases are denied; safe internal links are allowed', async t => {
	const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
	await symlink(join(f.base, 'outside.ts'), join(f.root, 'escape.ts'));
	await assert.rejects(resolveSharingFile(join(f.root, 'escape.ts'), f.options), /outside/);
	await writeFile(join(f.root, '.env'), 'SYNTHETIC_ONLY=1');
	await symlink(join(f.root, '.env'), join(f.root, 'alias.ts'));
	await assert.rejects(resolveSharingFile(join(f.root, 'alias.ts'), f.options), /excluded/);
	await symlink(join(f.root, 'source.ts'), join(f.root, 'internal.ts'));
	assert.equal((await resolveSharingFile(join(f.root, 'internal.ts'), f.options)).relativePath, 'internal.ts');
});

test('E3 protected basenames and user exclusions are checked before content capture', async t => {
	const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
	for (const name of ['.env', '.env.local', '.ENV.PRODUCTION', 'id.key', 'cert.pem']) {
		await writeFile(join(f.root, name), 'synthetic');
		await assert.rejects(resolveSharingFile(join(f.root, name), f.options), /excluded/);
	}
	for (const name of ['.git', 'node_modules']) {
		await mkdir(join(f.root, name)); await writeFile(join(f.root, name, 'source.ts'), 'synthetic');
		await assert.rejects(resolveSharingFile(join(f.root, name, 'source.ts'), f.options), /excluded/);
	}
	await assert.rejects(resolveSharingFile(join(f.root, 'source.ts'), { ...f.options, excludedNames: ['source.*'] }), /excluded/);
});

test('E3 a symlink retarget or deleted source fails revalidation', async t => {
	const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
	const link = join(f.root, 'current.ts'); await symlink(join(f.root, 'source.ts'), link);
	await resolveSharingFile(link, f.options);
	await unlink(link); await symlink(join(f.base, 'outside.ts'), link);
	await assert.rejects(resolveSharingFile(link, f.options), /outside/);
	await unlink(join(f.root, 'source.ts'));
	await assert.rejects(resolveSharingFile(join(f.root, 'source.ts'), f.options), /missing/);
});

test('no-folder workflow scopes to selected parent; configured root may itself be a canonical alias', async t => {
	const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
	assert.equal((await resolveSharingFile(join(f.root, 'source.ts'), { roots: [] })).relativePath, 'source.ts');
	await symlink(f.root, join(f.base, 'root-alias'));
	assert.equal((await resolveSharingFile(join(f.base, 'root-alias/source.ts'), { roots: [join(f.base, 'root-alias')] })).realPath, join(f.root, 'source.ts'));
});
