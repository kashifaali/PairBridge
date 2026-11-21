import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { reviewRoot } from '../sharingPolicy';
import { createRelayServer } from '@pairbridge/server';
import { SessionClient } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { availableSessionActions } from '../sessionActions';
import { SessionTree } from '../sessionTree';
import type { SessionRow } from '../sessionTree';

function flatten(rows:SessionRow[]):SessionRow[] { return rows.flatMap(row=>[row,...flatten(row.children??[])]); }
async function until(check:()=>boolean):Promise<void> { const end=Date.now()+5000; while(!check()) { if(Date.now()>end) { throw Error('UI state did not settle'); } await new Promise(r=>setTimeout(r,25)); } }
suite('PB-14/15 native session UX',function(){
 this.timeout(20000);
 suiteSetup(async()=>{ const extension=vscode.extensions.all.find(e=>e.packageJSON.name==='pairbridge'); await extension?.activate(); });
 test('real join/reject/approve/revoke/end transitions expose only valid keyboard-accessible native actions',async()=>{
  const relay=createRelayServer(); const host=new SessionClient(); const guest=new SessionClient(); const sharing=new FileSharing(host);
  let busy=false;
  const actions=()=>availableSessionActions(host.state,{owned:0,available:0,pendingRequests:host.pendingRequests.length,shareableEditor:false,remoteEditor:false,participant:!!host.approvedParticipant});
  const tree=new SessionTree(host,sharing,actions,()=>busy,()=>false);
  const folder=await mkdtemp(join(tmpdir(),'pairbridge-reviewed-ui-'));
  const commands=()=>flatten(tree.getChildren()).map(row=>row.command).filter(Boolean);
  try {
   assert.ok(commands().includes('pairbridge.startSession')); assert.ok(!commands().includes('pairbridge.endSession'));
   const url=await relay.listen(0); await host.connect(url); await guest.connect(url); await host.start('Host');
   const state=host.state; assert.ok(state.kind==='host');
   await guest.join(state.inviteCode,'Guest'); await until(()=>host.pendingRequests.length===1);
   assert.ok(commands().includes('pairbridge.reviewJoinRequests'));
   await host.decide(host.pendingRequests[0].joinRequestId,false); await until(()=>guest.state.kind==='idle');
   await guest.join(state.inviteCode,'Guest'); await until(()=>host.pendingRequests.length===1);
   await host.decide(host.pendingRequests[0].joinRequestId,true); await until(()=>guest.state.kind==='member');
   await sharing.setScope((await reviewRoot(folder)).scope);
   assert.ok(flatten(tree.getChildren()).some(row=>row.label===basename(folder)+' · read-only'));
   assert.ok(commands().includes('pairbridge.stopSharingFolder'));
   assert.ok(commands().includes('pairbridge.revokeParticipant')); assert.ok(!commands().includes('pairbridge.startSession'));
   for(const row of flatten(tree.getChildren())) { const item=tree.getTreeItem(row); assert.ok(item.accessibilityInformation?.label); assert.ok(item.iconPath instanceof vscode.ThemeIcon); }
   busy=true; assert.ok(!commands().includes('pairbridge.revokeParticipant')); busy=false;
   await host.revokeParticipant(); await until(()=>guest.state.kind==='idle'); assert.ok(!commands().includes('pairbridge.revokeParticipant'));
   await host.leave(); assert.equal(tree.getChildren()[0].label,'Session ended'); assert.ok(commands().includes('pairbridge.joinSession'));
  } finally { tree.dispose(); sharing.dispose(); host.dispose(); guest.dispose(); await relay.close(); await rm(folder,{recursive:true,force:true}); }
 });
 test('all native diagnostic commands are registered and work without an active session',async()=>{
  const extension=vscode.extensions.all.find(e=>e.packageJSON.name==='pairbridge'); await extension?.activate();
  const commands=await vscode.commands.getCommands(true);
  for(const command of ['pairbridge.showDiagnostics','pairbridge.clearDiagnostics','pairbridge.manageSession']) { assert.ok(commands.includes(command)); }
  await vscode.commands.executeCommand('pairbridge.session.focus');
  await vscode.commands.executeCommand('pairbridge.showDiagnostics'); await vscode.commands.executeCommand('pairbridge.clearDiagnostics');
  await vscode.commands.executeCommand('workbench.action.closePanel');
 });
});
