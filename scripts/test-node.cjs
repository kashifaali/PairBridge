// Portable discovery: no shell glob expansion, no success when a suite is missing.
const { readdirSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { spawnSync } = require('node:child_process');
const root = resolve(__dirname, '..');
const group = process.argv[2] ?? 'all';
const groups = {
 all: null,
 regression: /(?:protocol|boundary|sessionManager|pb08|pb0910|pb11|pb1213|sharingPolicy|sessionActions|pb1415)\.test\.js$/,
 boundary: /(?:protocol|boundary|pb08|sharingPolicy)\.test\.js$/,
 lifecycle: /(?:pb0910|pb11|pb1213|sessionManager)\.test\.js$/
};
if (!Object.hasOwn(groups, group)) { console.error('Unknown test group. Use all, regression, boundary or lifecycle.'); process.exit(2); }
function discover(directory) {
 return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? discover(join(directory, entry.name)) : entry.name.endsWith('.test.js') ? [join(directory, entry.name)] : []);
}
try {
 const directories = ['packages/protocol/out/test', 'packages/server/out/test', 'out/experiments'];
 const files = directories.flatMap(directory => {
  const tests = discover(resolve(root, directory));
  if (!tests.length) { throw Error(`No compiled tests in ${directory}. Run compile first.`); }
  return tests;
 }).filter(file => !groups[group] || groups[group].test(file)).sort();
 if (!files.length) { throw Error('No matching tests; refusing an empty pass.'); }
 console.log(`PairBridge Node group: ${group} (${files.length} files)`);
 const result = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
 if (result.error) { throw result.error; }
 process.exit(result.status ?? 1);
} catch (error) { console.error(error.message); process.exit(1); }
