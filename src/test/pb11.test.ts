import * as assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { spawn,type ChildProcess } from 'node:child_process';
import * as vscode from 'vscode';
import { createRelayServer } from '@pairbridge/server';
import { SessionClient } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { scenario } from './pb11Participant';
suite('PB-11 native lifecycle',function(){this.timeout(90000);
 for(const owner of ['host','guest']){test(owner+' owner: two-process create/dirty rename/delete/recreate/directory/excluded/outside/lazy reopen',async()=>{
  const ext=vscode.extensions.all.find(e=>e.packageJSON.name==='pairbridge');if(ext){await ext.activate();}await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const dir=await mkdtemp(join(tmpdir(),'pb11-native-'));const root=join(dir,'project');await mkdir(root);const relay=createRelayServer();const client=new SessionClient();const sharing=new FileSharing(client);let child:ChildProcess|undefined;
  try{const url=await relay.listen(0);await client.connect(url);await client.start('Parent');const state=client.state;if(state.kind!=='host'){throw Error('host');}await writeFile(join(dir,'control.json'),JSON.stringify({url,invite:state.inviteCode,root,owner}));
   client.on('message',m=>{if(m.type==='session.approvalRequested'){void client.decide(m.payload.joinRequestId,true);}});
   const env:Record<string,string|undefined>={...process.env,PB11_DIRECTORY:dir};for(const k of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','VSCODE_INSPECTOR_OPTIONS','VSCODE_IPC_HOOK_CLI']){delete env[k];}
   child=spawn(process.execPath,['--new-window','--disable-extensions','--skip-welcome','--skip-release-notes','--extensionDevelopmentPath='+resolve(__dirname,'../..'),'--extensionTestsPath='+join(__dirname,'pb11Participant.js'),'--user-data-dir='+join(dir,'profile'),'--extensions-dir='+join(dir,'extensions'),...(process.platform==='linux'?['--no-sandbox','--ozone-platform=x11','--disable-gpu']:[])],{env,stdio:'ignore'});
   await scenario(owner==='host',client,sharing,dir,root);const end=Date.now()+15000;while(child.exitCode===null&&Date.now()<end){await new Promise(r=>setTimeout(r,50));}assert.equal(child.exitCode,0);
  }finally{if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(r=>setTimeout(r,300));}for(const d of vscode.workspace.textDocuments.filter(d=>d.isDirty)){await vscode.window.showTextDocument(d);await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');}await vscode.commands.executeCommand('workbench.action.closeAllEditors');sharing.dispose();client.dispose();await relay.close();await rm(dir,{recursive:true,force:true});}
 });}
});
