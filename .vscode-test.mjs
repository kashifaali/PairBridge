import { defineConfig } from '@vscode/test-cli';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// One isolated profile per CLI invocation/configuration; never touch the user's profile.
const profiles = [];
process.once('exit', () => {
 if (process.env.PAIRBRIDGE_KEEP_TEST_PROFILE !== '1') {
  for (const profile of profiles) { rmSync(profile, { recursive: true, force: true }); }
 }
});
function configuration(label, files) {
 const profile = mkdtempSync(join(tmpdir(), `pairbridge-${label}-`)); profiles.push(profile);
 mkdirSync(join(profile, 'user', 'User'), { recursive: true });
 writeFileSync(join(profile, 'user', 'User', 'settings.json'), JSON.stringify({
  'workbench.localHistory.enabled': false, 'window.dialogStyle': 'custom',
  'workbench.startupEditor': 'none', 'telemetry.telemetryLevel': 'off'
 }));
 return {
  label, files, version: process.env.PAIRBRIDGE_TEST_VERSION ?? '1.147.0',
  ...(process.env.PAIRBRIDGE_TEST_VSCODE ? { useInstallation: { fromPath: process.env.PAIRBRIDGE_TEST_VSCODE } } : {}),
  launchArgs: ['--disable-extensions', '--skip-welcome', '--skip-release-notes', '--disable-gpu',
   '--user-data-dir=' + join(profile, 'user'), '--extensions-dir=' + join(profile, 'extensions'),
   ...(process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=x11'] : [])],
  mocha: { parallel: false, retries: 0 }
 };
}
export default defineConfig([
 configuration('full', 'out/test/**/*.test.js'),
 configuration('regression', ['out/test/pb0910.test.js', 'out/test/pb11.test.js', 'out/test/pb1213.test.js', 'out/test/pb1415.test.js'])
]);
