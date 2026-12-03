// Executed by a separate test-driver extension in a fresh profile, outside the checkout.
const vscode=require('vscode');const assert=require('node:assert/strict');const fs=require('node:fs/promises');const {join}=require('node:path');
exports.run=async()=>{
 const directory=process.env.PAIRBRIDGE_INSTALLED_TEST;const extension=vscode.extensions.getExtension(process.env.PAIRBRIDGE_EXPECTED_ID);assert.ok(extension,'VSIX was not installed');
 assert.ok(extension.extensionPath.startsWith(join(directory,'extensions')));assert.equal(extension.packageJSON.main,'./dist/extension.cjs');assert.equal(extension.packageJSON.dependencies,undefined);
 assert.equal(extension.packageJSON.publisher,'KashifAli');
 assert.equal(extension.packageJSON.version,process.env.PAIRBRIDGE_EXPECTED_VERSION);
 assert.equal(extension.packageJSON.license,'MIT');
 assert.equal(extension.packageJSON.preview===true,process.env.PAIRBRIDGE_EXPECTED_PREVIEW==='true');
 assert.equal(vscode.workspace.getConfiguration('pairbridge').get('serverUrl'),'https://pairbridge-relay.onrender.com');
 const icon=await fs.readFile(join(extension.extensionPath,extension.packageJSON.icon));
 assert.equal(icon.subarray(1,4).toString(),'PNG');assert.equal(icon.readUInt32BE(16),256);assert.equal(icon.readUInt32BE(20),256);
 await fs.access(join(extension.extensionPath,'LICENSE.txt'));await fs.access(join(extension.extensionPath,'PRIVACY.md'));
 await fs.access(join(extension.extensionPath,'dist/pairbridge-mcp.cjs'));
 await extension.activate();const commands=await vscode.commands.getCommands(true);
 for(const command of ['startSession','joinSession','revokeParticipant','reconnectSession','manageSession','openTreeFile','showDiagnostics','connectCodex','allowCodexReads','revokeCodexReads','disconnectCodex']) {assert.ok(commands.includes('pairbridge.'+command),command);}
 await vscode.commands.executeCommand('pairbridge.openDemoSharedFile');const editor=vscode.window.activeTextEditor;assert.ok(editor);const doc=editor.document;
 assert.equal(doc.uri.scheme,'pairbridge');assert.equal(doc.languageId,'typescriptreact');assert.equal(doc.isDirty,false);assert.equal(doc.isUntitled,false);
 const previous=doc.getText();await vscode.commands.executeCommand('pairbridge.updateDemoSharedFile');
 const until=async(check)=>{const end=Date.now()+5000;while(!check()){if(Date.now()>end){throw Error('Installed document did not update');}await new Promise(r=>setTimeout(r,30));}};
 await until(()=>doc.getText()!==previous);assert.ok(doc.getText().includes('Demo revision: 2'));
 const clipboard=await vscode.env.clipboard.readText();
 try {
  editor.selection=new vscode.Selection(0,0,0,2);await vscode.env.clipboard.writeText('package copy pending');
  await vscode.commands.executeCommand('workbench.action.focusWindow');await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');await new Promise(r=>setTimeout(r,150));
  await vscode.commands.executeCommand('editor.action.clipboardCopyAction');const end=Date.now()+5000;while(await vscode.env.clipboard.readText()!=='//'){if(Date.now()>end){throw Error('Installed readonly copy failed');}await new Promise(r=>setTimeout(r,30));}
  const original=doc.getText();await vscode.commands.executeCommand('type',{text:'forbidden'});await vscode.commands.executeCommand('paste',{text:'forbidden'});assert.equal(doc.getText(),original);assert.equal(doc.isDirty,false);
 } finally {await vscode.env.clipboard.writeText(clipboard);}
 const localPath=join(directory,'local.ts');await fs.writeFile(localPath,'// local\n');const local=await vscode.workspace.openTextDocument(vscode.Uri.file(localPath));const localEditor=await vscode.window.showTextDocument(local,{viewColumn:vscode.ViewColumn.Beside});assert.notEqual(localEditor.viewColumn,editor.viewColumn);
 assert.equal(await localEditor.edit(edit=>edit.insert(new vscode.Position(0,0),'// editable\n')),true);assert.equal(await local.save(),true);assert.ok((await fs.readFile(localPath,'utf8')).includes('editable'));
 await vscode.commands.executeCommand('workbench.action.closeAllEditors');await vscode.commands.executeCommand('pairbridge.openDemoSharedFile');assert.ok(vscode.window.activeTextEditor.document.getText().includes('Demo revision: 2'));
 await vscode.commands.executeCommand('pairbridge.session.focus');await vscode.commands.executeCommand('pairbridge.showDiagnostics');await vscode.commands.executeCommand('pairbridge.clearDiagnostics');
 await fs.writeFile(join(directory,'installed-results.json'),JSON.stringify({passed:true,installedExtension:true,editor:vscode.version,extensionId:extension.id,checks:['publisher, version, MIT license, Preview, hosted relay default and packaged PNG/docs','fresh-profile VSIX installation','installed activation outside checkout','production command registration and bundled Codex MCP entry','native TSX readonly tab','same document revision update','actual clipboard copy','typing/pasting blocked','local editable file alongside and saved','close/reopen latest revision','session view and diagnostics commands']}));
 await vscode.commands.executeCommand('workbench.action.closeAllEditors');
};
