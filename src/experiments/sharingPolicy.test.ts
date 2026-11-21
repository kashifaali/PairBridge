import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, symlink, unlink, rm, rename } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, resolve, parse } from 'node:path';
import { defaultSharingRules, sharingRulesSchema, pathDenial, isTextContent } from '@pairbridge/protocol';
import { resolveSharingFile, reviewRoot, assertScope, validateRoot } from '../sharingPolicy';

async function fixture() {
 const base = await mkdtemp(join(tmpdir(), 'pairbridge-policy-')); const root = join(base, 'allowed'); await mkdir(root);
 await writeFile(join(root, 'source.ts'), '// synthetic allowed'); await writeFile(join(base, 'outside.ts'), '// synthetic outside');
 return { base, root, options: { roots: [root] } };
}
test('explicit root is mandatory; drive/home/system/temp roots and non-directories are rejected', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 for (const root of [parse(f.root).root, homedir(), tmpdir(), join(f.root, 'source.ts')]) { await assert.rejects(validateRoot(root)); }
 await assert.rejects(resolveSharingFile(join(f.root, 'source.ts'), { roots: [] }), /review/);
 await assert.rejects(validateRoot('relative/root'), /absolute/);
});
test('canonical boundaries deny traversal escapes, sibling-prefix requests and directories as files', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 assert.equal((await resolveSharingFile(join(f.root, 'source.ts'), f.options)).relativePath, 'source.ts');
 await assert.rejects(resolveSharingFile(resolve(f.root, '../outside.ts'), f.options), /outside/);
 await assert.rejects(resolveSharingFile(f.root + '-sibling/source.ts', f.options), /outside/);
 await mkdir(join(f.root, 'folder')); await assert.rejects(resolveSharingFile(join(f.root, 'folder'), f.options), /regular/);
});
for (const name of ['.env', '.env.local', '.ENV.PRODUCTION', '.env.example', 'id.key', 'cert.pem', '.npmrc', '.netrc', 'credentials.json']) {
 test('mandatory exclusion: ' + name, async t => {
  const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true })); await writeFile(join(f.root, name), 'synthetic');
  await assert.rejects(resolveSharingFile(join(f.root, name), { roots: [f.root], rules: { ...defaultSharingRules, includeGenerated: true, gitignore: '!**\n' } }), /excluded/);
 });
}
test('mandatory directory exclusions apply at any depth and cannot be unignored', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 for (const name of ['.git', '.ssh', '.aws', '.gnupg']) {
  await mkdir(join(f.root, name)); await writeFile(join(f.root, name, 'source.ts'), 'synthetic');
  await assert.rejects(resolveSharingFile(join(f.root, name, 'source.ts'), f.options), /excluded/);
 }
});
test('generated paths are excluded by default and may be explicitly included without weakening mandatory rules', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 for (const name of ['node_modules', 'dist', 'build', 'out', 'coverage', '.next']) {
  await mkdir(join(f.root, name)); await writeFile(join(f.root, name, 'source.ts'), 'synthetic');
  await assert.rejects(resolveSharingFile(join(f.root, name, 'source.ts'), f.options), /excluded/);
  await resolveSharingFile(join(f.root, name, 'source.ts'), { roots: [f.root], rules: { ...defaultSharingRules, includeGenerated: true } });
 }
});
test('all symlinks including safe internal links, directory links and root aliases are rejected', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 for (const [name, target] of [['escape.ts', join(f.base, 'outside.ts')], ['internal.ts', join(f.root, 'source.ts')], ['env-alias.ts', join(f.root, '.env')]]) {
  await symlink(target, join(f.root, name)); await assert.rejects(resolveSharingFile(join(f.root, name), f.options), /ymlink/);
 }
 await symlink(f.root, join(f.base, 'root-alias')); await assert.rejects(reviewRoot(join(f.base, 'root-alias')), /ymlink/);
 await mkdir(join(f.root, 'nested')); await writeFile(join(f.root, 'nested', 'safe.ts'), '// safe');
 await symlink(join(f.root, 'nested'), join(f.root, 'dir-alias')); await assert.rejects(resolveSharingFile(join(f.root, 'dir-alias', 'safe.ts'), f.options), /ymlink/);
});
test('root .gitignore supports nested patterns and negations without overriding hard or custom exclusions', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 await writeFile(join(f.root, '.gitignore'), '*.local\n!safe.local\n.env\n!.env\n');
 for (const name of ['secret.local', 'safe.local', '.env']) { await writeFile(join(f.root, name), 'synthetic'); }
 const review = await reviewRoot(f.root); const options = { roots: [f.root], rules: review.scope.rules };
 await assert.rejects(resolveSharingFile(join(f.root, 'secret.local'), options), /gitignore/);
 await resolveSharingFile(join(f.root, 'safe.local'), options);
 await assert.rejects(resolveSharingFile(join(f.root, '.env'), options), /excluded/);
 await assert.rejects(resolveSharingFile(join(f.root, 'safe.local'), { roots: [f.root], rules: { ...review.scope.rules, excludedNames: ['*.local'] } }), /exclusion/);
});
test('gitignore comments are not transmitted as policy; comment edits still require review', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 await writeFile(join(f.root, '.gitignore'), '# SYNTHETIC_PRIVATE_COMMENT\n*.local\n\\#literal\n');
 const review = await reviewRoot(f.root);
 assert.equal(review.scope.rules.gitignore, '*.local\n\\#literal'); assert.ok(!JSON.stringify(review.scope.rules).includes('SYNTHETIC_PRIVATE_COMMENT'));
 await writeFile(join(f.root, '.gitignore'), '# changed comment\n*.local\n\\#literal\n');
 await assert.rejects(assertScope(review.scope), /gitignore changed/);
});
test('reviewed policy is immutable and .gitignore/root identity changes invalidate it', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 const review = await reviewRoot(f.root); await assertScope(review.scope);
 assert.ok(Object.isFrozen(review.scope)); assert.ok(Object.isFrozen(review.scope.rules.excludedNames));
 await writeFile(join(f.root, '.gitignore'), 'source.ts\n'); await assert.rejects(assertScope(review.scope), /gitignore changed/);
 await unlink(join(f.root, '.gitignore')); await rename(f.root, f.root + '-old'); await mkdir(f.root);
 await assert.rejects(assertScope(review.scope), /identity changed/);
});
test('bounded preview explains blocked entries and does not traverse excluded directories', async t => {
 const f = await fixture(); t.after(() => rm(f.base, { recursive: true, force: true }));
 await writeFile(join(f.root, '.env'), 'SYNTHETIC_ONLY=1'); await mkdir(join(f.root, 'node_modules')); await writeFile(join(f.root, 'node_modules', 'hidden.js'), 'synthetic');
 const review = await reviewRoot(f.root);
 assert.ok(review.entries.find(entry => entry.path === '.env' && !entry.allowed));
 assert.ok(!review.entries.some(entry => entry.path.includes('hidden.js')));
 for (let i = 0; i < 220; i++) { await writeFile(join(f.root, 'file-' + i + '.ts'), '// synthetic'); }
 const bounded = await reviewRoot(f.root); assert.equal(bounded.entries.length, 200); assert.equal(bounded.truncated, true);
});
test('invalid or oversized exclusion configuration fails closed', () => {
 for (const name of ['', '../secret', '/absolute', 'foo/bar', '!*.key', ' '.repeat(3), 'x'.repeat(129), 'line\n']) {
  assert.equal(sharingRulesSchema.safeParse({ ...defaultSharingRules, excludedNames: [name] }).success, false, JSON.stringify(name));
 }
 assert.equal(sharingRulesSchema.safeParse({ ...defaultSharingRules, gitignore: '😀'.repeat(4097) }).success, false);
});
test('unsupported binary extensions and binary-like buffers are denied', () => {
 for (const name of ['file.png', 'archive.zip', 'run.exe', 'font.woff2']) { assert.ok(pathDenial(name, defaultSharingRules)); }
 for (const text of ['a\0b', 'a\u0001b', 'a\u001bb']) { assert.equal(isTextContent(text), false); }
 assert.equal(isTextContent('سلام\nexport const value = 1;\t\r\n'), true);
});

test('reviewed root creation identity cannot change even when device/inode match', async t => {
 const f = await fixture(); t.after(() => rm(f.base, {recursive:true,force:true}));
 const {scope}=await reviewRoot(f.root);
 await assertScope(scope);
 // Models a recreated root whose device/inode was reused by the filesystem.
 const previousLifetime={...scope,birthtimeMs:scope.birthtimeMs-1};
 await assert.rejects(assertScope(previousLifetime),/identity changed/);
 // Ordinary content changes do not invalidate the folder's lifetime identity.
 await writeFile(join(f.root,'another.ts'),'// synthetic'); await assertScope(scope);
});
