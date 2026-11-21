// The built-in extensionHost launcher reuses windows for the same extension path.
// A separate VS Code process/user-data directory gives the second participant
// an independent extension host while the first remains under the debugger.
const { spawn } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const executable = process.argv[2];
if (!executable) {
  console.error('Launch this script through the PB-03 Participant debug configuration.');
  process.exit(1);
}
const workspace = path.resolve(__dirname, '..');
const profiles = path.join(workspace, '.vscode-test');
mkdirSync(profiles, { recursive: true });
const profile = mkdtempSync(path.join(profiles, 'manual-participant-'));
// Use VS Code's in-window picker in the isolated Linux profile. Native system
// dialogs can fail in a separately launched development process (Open Folder
// and untitled Save As both use them). Never change the user's normal profile.
if (process.platform === 'linux') {
  const user = path.join(profile, 'User');
  mkdirSync(user, { recursive: true });
  writeFileSync(path.join(user, 'settings.json'), JSON.stringify({
    'files.simpleDialog.enable': true
  }, null, 2) + '\n');
}
const environment = { ...process.env };
// Do not inherit the parent Node debugger or redirect this app into the source instance.
for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'VSCODE_INSPECTOR_OPTIONS', 'VSCODE_IPC_HOOK_CLI']) {
  delete environment[key];
}
const child = spawn(executable, [
  '--new-window',
  '--disable-extensions',
  '--skip-welcome',
  '--skip-release-notes',
  `--extensionDevelopmentPath=${workspace}`,
  `--user-data-dir=${profile}`,
  ...process.argv.slice(3)
], { cwd: workspace, env: environment, stdio: 'ignore' });

const cleanup = () => {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* A locked cache can be cleared after VS Code exits. */ }
};
child.once('error', error => {
  console.error(`Could not start the second VS Code participant: ${error.message}`);
  cleanup();
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  cleanup();
  process.exitCode = signal ? 0 : (code ?? 1);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => child.kill('SIGTERM'));
}
console.log('Opening the second participant in a separate VS Code window. Close that window to stop it.');
