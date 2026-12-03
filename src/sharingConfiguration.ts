import * as vscode from 'vscode';
import { PAIRBRIDGE_HOSTED_RELAY } from '@pairbridge/protocol';
export function sharingConfiguration() {
	const config = vscode.workspace.getConfiguration('pairbridge');
	return { excludedNames: config.get<string[]>('excludedNames', []), includeGenerated: config.get<boolean>('includeGenerated', false),
		respectGitignore: config.get<boolean>('respectGitignore', true), shareRoot: config.get<string>('shareRoot', ''),
		serverUrl: config.get<string>('serverUrl', PAIRBRIDGE_HOSTED_RELAY) };
}
export function assertReviewedSettings(scope: { settingsFingerprint?: string }): void {
	if (scope.settingsFingerprint && scope.settingsFingerprint !== JSON.stringify(sharingConfiguration())) { throw new Error('Sharing settings changed during review. Review your folder again.'); }
}
