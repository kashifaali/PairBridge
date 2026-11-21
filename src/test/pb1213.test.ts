import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as vscode from 'vscode';
import { createRelayServer } from '@pairbridge/server';
import { faultRelay } from '@pairbridge/server/out/test/faultRelay';
import { defaultSharingRules, type ServerMessage, type SharedFile } from '@pairbridge/protocol';
import { SessionClient, SessionRequestError } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { SharedDocumentProvider, sharedUri } from '../sharedDocumentProvider';
import { reviewRoot } from '../sharingPolicy';

function next(client: SessionClient, type: ServerMessage['type'], event: 'message' | 'file' = 'message'): Promise<ServerMessage> {
 return new Promise((resolve, reject) => {
  const receive = (message: ServerMessage) => { if (message.type === type) { clearTimeout(timer); client.off(event, receive); resolve(message); } };
  const timer = setTimeout(() => { client.off(event, receive); reject(Error(`Missing ${type}`)); }, 6000);
  client.on(event, receive);
 });
}
async function until(check: () => boolean, label: string): Promise<void> {
 const end = Date.now() + 7000;
 while (!check()) { if (Date.now() >= end) { throw Error(label); } await new Promise(resolve => setTimeout(resolve, 30)); }
}
function active(client: SessionClient) { const state = client.state; if (state.kind !== 'host' && state.kind !== 'member') { throw Error('Missing membership'); } return state; }
function invite(client: SessionClient) { const state = client.state; if (state.kind !== 'host') { throw Error('Missing host'); } return state.inviteCode; }

suite('PB-12/13 focused native recovery and cleanup', function () {
 this.timeout(25000);
 let relay: Awaited<ReturnType<typeof faultRelay>>;
 let host: SessionClient; let guest: SessionClient; let sharing: FileSharing | undefined;
 async function approve() { const joined = next(guest, 'session.joined'); await host.decide(host.pendingRequests[0].joinRequestId, true); await joined; }
 async function join() { const prompt = next(host, 'session.approvalRequested'); await guest.join(invite(host), 'Viewer'); await prompt; await approve(); }
 async function offer() {
  const state = active(host);
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'scope.set',payload:{sessionId:state.sessionId,scopeId:'scope',rules:defaultSharingRules}});
  const file: SharedFile = {sessionId:state.sessionId,ownerId:state.participantId,scopeId:'scope',fileId:'file',generation:'generation',relativePath:'synthetic.ts',languageId:'typescript'};
  const available = next(guest,'file.available','file');
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'file.share',payload:{...file,revision:1,content:'initial'}}); await available; return file;
 }
 setup(async () => {
  relay = await faultRelay(); host = new SessionClient(); guest = new SessionClient();
  await host.connect(relay.url); await guest.connect(relay.url); await host.start('Owner'); await join();
 });
 teardown(async () => {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors'); sharing?.dispose(); sharing = undefined;
  host.dispose(); guest.dispose(); await relay.close();
 });
 test('explicit reconnect requires approval, restores the existing native tab with full latest truth, then resumes updates', async () => {
  sharing = new FileSharing(guest); const file = await offer(); const editor = await sharing.open(file); const previousId = active(guest).participantId;
  const lost = new Promise<void>(resolve => guest.once('disconnected', () => resolve())); relay.interruptLastConnection(); await lost;
  await until(() => !editor.document.getText().includes('initial'), 'Old text retained');
  assert.equal(sharing.provider.isLive(editor.document.uri),false); assert.equal(guest.canReconnect,true);
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'document.snapshot',payload:{...file,revision:9,content:'latest while offline'}});
  const prompt=next(host,'session.approvalRequested'); await guest.reconnectAndRejoin(); await prompt;
  assert.equal(guest.state.kind,'pending'); assert.equal(sharing.provider.isLive(editor.document.uri),false);
  await assert.rejects(guest.request({protocolVersion:2,requestId:randomUUID(),type:'file.open',payload:{sessionId:file.sessionId,ownerId:file.ownerId,fileId:file.fileId}}), e=>e instanceof SessionRequestError && e.code==='APPROVAL_REQUIRED');
  await approve(); await until(()=>editor.document.getText()==='latest while offline','Full recovery failed');
  assert.notEqual(active(guest).participantId,previousId); assert.equal(sharing.reviewedScope,undefined);
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'document.snapshot',payload:{...file,revision:10,content:'live again'}});
  await until(()=>editor.document.getText()==='live again','Subscription not restored');
 });
 test('revoke clears host participant controls and guest text, denies reconnect shortcut and retry reads', async () => {
  sharing=new FileSharing(guest); const file=await offer(); const editor=await sharing.open(file);
  assert.equal(host.approvedParticipant?.displayName,'Viewer');
  const revoked=next(guest,'session.revoked'); await host.revokeParticipant(); await revoked;
  assert.equal(host.approvedParticipant,undefined); assert.deepEqual(guest.state,{kind:'idle',reason:'revoked'}); assert.equal(guest.canReconnect,false);
  await until(()=>!editor.document.getText().includes('initial'),'Revoked bytes retained');
  await assert.rejects(guest.reconnectAndRejoin(),/No interrupted/);
  await assert.rejects(guest.request({protocolVersion:2,requestId:randomUUID(),type:'file.subscribe',payload:{sessionId:file.sessionId,ownerId:file.ownerId,fileId:file.fileId}}),e=>e instanceof SessionRequestError && e.code==='NOT_AUTHORIZED');
  // A new ordinary join is still pending until the host explicitly approves again.
  const prompt=next(host,'session.approvalRequested'); await guest.join(invite(host),'Viewer again'); await prompt;
  assert.equal(guest.state.kind,'pending'); assert.equal(sharing.provider.isLive(editor.document.uri),false);
 });
 test('revoke during an acknowledged-but-held read prevents late content from restoring a tab', async () => {
  sharing=new FileSharing(guest); const file=await offer(); relay.delayReads(true);
  const rejected=assert.rejects(sharing.open(file),/changed|discarded|approval/); await relay.waitForHeld();
  const revoked=next(guest,'session.revoked'); await host.revokeParticipant(); await revoked; relay.releaseReads(); await rejected;
  assert.equal(sharing.provider.fileFor(sharedUri(file)),undefined); assert.equal(sharing.provider.isLive(sharedUri(file)),false);
 });
 test('unknown acknowledgement timeout closes authority and a delayed result cannot recreate membership', async () => {
  sharing=new FileSharing(guest); const file=await offer(); relay.delayReads(true);
  const rejected=assert.rejects(sharing.open(file),/unknown|discarded|changed/); await relay.waitForHeld(); await rejected;
  assert.deepEqual(guest.state,{kind:'idle',reason:'disconnected'}); assert.equal(guest.availableFiles.length,0);
  relay.releaseReads(); await new Promise(resolve=>setTimeout(resolve,100)); assert.equal(guest.state.kind,'idle');
  assert.equal(sharing.provider.isLive(sharedUri(file)),false);
 });
 for (const fault of ['wrong operation', 'wrong resource', 'wrong request ID'] as const) {
  test(`invalid acknowledgement (${fault}) disconnects without applying its state or content`, async () => {
   sharing=new FileSharing(guest); const file=await offer();
   relay.corruptNextReply(response => {
    if (fault==='wrong operation') { return {protocolVersion:2,requestId:response.requestId,type:'session.created',payload:{sessionId:'forged',participantId:'forged',hostId:'forged',inviteCode:'forged'}}; }
    if (fault==='wrong request ID') { return {...response,requestId:'wrong_request'}; }
    assert.ok(response.type==='document.snapshot'); return {...response,payload:{...response.payload,fileId:'another_file'}};
   });
   await assert.rejects(sharing.open(file),/invalid response/);
   assert.equal(guest.state.kind,'idle'); assert.equal(sharing.provider.isLive(sharedUri(file)),false);
  });
 }

 test('a delayed approval from an older join attempt cannot approve a new pending request', async () => {
  const left=next(host,'session.left'); await guest.leave(); await left;
  const prompt=next(host,'session.approvalRequested'); await guest.join(invite(host),'First attempt'); await prompt;
  const oldPending=guest.state; assert.ok(oldPending.kind==='pending');
  const joined=next(guest,'session.joined'); await host.decide(host.pendingRequests[0].joinRequestId,true); const oldJoined=await joined;
  const leftAgain=next(host,'session.left'); await guest.leave(); await leftAgain;
  const newPrompt=next(host,'session.approvalRequested'); await guest.join(invite(host),'Second attempt'); await newPrompt;
  relay.inject(oldJoined); await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(guest.state.kind,'pending'); await approve(); assert.equal(guest.state.kind,'member');
 });
 test('on-demand reconnect fetches full owner truth after fresh approval and invalid scopes stay unavailable', async () => {
  sharing=new FileSharing(guest); const state=active(host); const scope={sessionId:state.sessionId,ownerId:state.participantId,scopeId:'browse_scope'};
  let content='first source buffer'; let revision=0;
  host.on('file',message=>{
   if(message.type!=='source.request') { return; }
   const query=message.payload.query; if(query.kind!=='read') { return; }
   void host.request({protocolVersion:2,requestId:message.requestId,type:'source.result',payload:{sessionId:scope.sessionId,scopeId:scope.scopeId,result:{kind:'read',snapshot:{...scope,fileId:query.fileId,generation:query.generation,relativePath:'lazy.ts',languageId:'typescript',revision:++revision,content}}}}).catch(()=>{});
  });
  const available=next(guest,'scope.available','file'); await host.request({protocolVersion:2,requestId:randomUUID(),type:'scope.set',payload:{sessionId:scope.sessionId,scopeId:scope.scopeId,rules:defaultSharingRules,browse:true}}); await available;
  const file:SharedFile={...scope,fileId:'lazy',generation:'lazy_generation',relativePath:'lazy.ts',languageId:'typescript'};
  const editor=await sharing.open(file); assert.equal(editor.document.getText(),content);
  let lost=new Promise<void>(resolve=>guest.once('disconnected',()=>resolve())); relay.interruptLastConnection(); await lost; content='current unsaved owner truth';
  let prompt=next(host,'session.approvalRequested'); await guest.reconnectAndRejoin(); await prompt; await approve();
  await until(()=>editor.document.getText()===content,'On-demand reconnect did not fetch owner truth');
  lost=new Promise<void>(resolve=>guest.once('disconnected',()=>resolve())); relay.interruptLastConnection(); await lost;
  await until(()=>!editor.document.getText().includes('current unsaved owner truth'),'Disconnected document refresh did not settle');
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'scope.set',payload:{sessionId:scope.sessionId,scopeId:'new_scope',rules:defaultSharingRules,browse:true}});
  prompt=next(host,'session.approvalRequested'); await guest.reconnectAndRejoin(); await prompt; await approve();
  assert.equal(sharing.provider.isLive(editor.document.uri),false); assert.ok(!editor.document.getText().includes('current unsaved owner truth'));
 });

 test('a delayed full resync cannot overwrite a newer live push', async () => {
  sharing=new FileSharing(guest); const file=await offer(); const editor=await sharing.open(file);
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'document.snapshot',payload:{...file,revision:10,content:'revision ten'}});
  await until(()=>editor.document.getText()==='revision ten','Initial update missing');
  relay.delayReads(true); const refresh=sharing.resync(editor.document.uri); await relay.waitForHeld();
  await host.request({protocolVersion:2,requestId:randomUUID(),type:'document.snapshot',payload:{...file,revision:12,content:'revision twelve'}});
  await until(()=>editor.document.getText()==='revision twelve','Newer update missing');
  relay.releaseReads(); await refresh;
  assert.equal(sharing.provider.provideTextDocumentContent(editor.document.uri),'revision twelve');
 });
 test('host loses access to guest-owned files when revoking that guest', async () => {
  sharing=new FileSharing(host); const state=active(guest);
  await guest.request({protocolVersion:2,requestId:randomUUID(),type:'scope.set',payload:{sessionId:state.sessionId,scopeId:'guest_scope',rules:defaultSharingRules}});
  const file:SharedFile={sessionId:state.sessionId,ownerId:state.participantId,scopeId:'guest_scope',fileId:'guest_file',generation:'guest_generation',relativePath:'guest.ts',languageId:'typescript'};
  const available=next(host,'file.available','file'); await guest.request({protocolVersion:2,requestId:randomUUID(),type:'file.share',payload:{...file,revision:1,content:'guest-owned buffer'}}); await available;
  const editor=await sharing.open(file); assert.equal(editor.document.getText(),'guest-owned buffer');
  const revoked=next(guest,'session.revoked'); await host.revokeParticipant(); await revoked;
  await until(()=>!editor.document.getText().includes('guest-owned buffer'),'Host retained guest content');
  assert.equal(host.availableFiles.length,0); assert.equal(host.state.kind,'host'); assert.equal(sharing.provider.isLive(editor.document.uri),false);
 });
 test('ending clears both terminal states and invalidates the invite', async () => {
  const code=invite(host); const ended=next(guest,'session.ended'); await host.leave(); await ended;
  assert.deepEqual(host.state,{kind:'idle',reason:'ended'}); assert.deepEqual(guest.state,{kind:'idle',reason:'ended'});
  assert.equal(guest.canReconnect,false);
  await assert.rejects(guest.join(code,'Viewer'),e=>e instanceof SessionRequestError && e.code==='SESSION_NOT_FOUND');
 });
 test('provider retains the revision watermark while resync hides content', () => {
  const p=new SharedDocumentProvider();
  try { const file:SharedFile={sessionId:'s',ownerId:'o',scopeId:'c',fileId:'f',generation:'g',relativePath:'a.ts',languageId:'typescript'};
   const uri=p.expect(file); assert.equal(p.apply({...file,revision:12,content:'latest'}),true); p.suspend(uri);
   assert.equal(p.apply({...file,revision:11,content:'late'}),false); assert.equal(p.isLive(uri),false);
   assert.equal(p.apply({...file,revision:12,content:'latest'}),true); assert.equal(p.apply({...file,revision:12,content:'conflicting duplicate'}),false);
   assert.equal(p.provideTextDocumentContent(uri),'latest');
  } finally { p.dispose(); }
 });
});

suite('PB-12 on-demand lifecycle and restart integration', function () {
 this.timeout(25000);
 test('owner lazy revision stays monotonic after final unsubscribe and full read gets the current buffer', async () => {
  const relay=createRelayServer(); const host=new SessionClient(); const guest=new SessionClient(); let sharing:FileSharing|undefined;
  const root=await mkdtemp(join(tmpdir(),'pb1213-owner-'));
  try {
   const url=await relay.listen(0); await host.connect(url); await guest.connect(url); await host.start('Owner');
   const prompt=next(host,'session.approvalRequested'); await guest.join(invite(host),'Viewer'); await prompt;
   const joined=next(guest,'session.joined'); await host.decide(host.pendingRequests[0].joinRequestId,true); await joined;
   await writeFile(join(root,'example.ts'),'initial'); sharing=new FileSharing(host);
   const available=next(guest,'scope.available','file'); await sharing.setScope((await reviewRoot(root)).scope); const scopeMessage=await available;
   assert.ok(scopeMessage.type==='scope.available'); const scope=scopeMessage.payload;
   const page=await guest.request({protocolVersion:2,requestId:randomUUID(),type:'tree.list',payload:{...scopeIdentity(scope),directoryId:'root',cursor:0}});
   assert.ok(page.type==='tree.entries'); const entry=page.payload.entries[0]; assert.ok(entry);
   const read=()=>guest.request({protocolVersion:2,requestId:randomUUID(),type:'file.read',payload:{...scopeIdentity(scope),fileId:entry.fileId,generation:entry.generation}});
   const first=await read(); assert.ok(first.type==='document.snapshot');
   const released=next(host,'source.release','file'); await guest.request({protocolVersion:2,requestId:randomUUID(),type:'file.unsubscribe',payload:{sessionId:scope.sessionId,ownerId:scope.ownerId,fileId:entry.fileId}}); await released;
   const document=await vscode.workspace.openTextDocument(vscode.Uri.file(join(root,'example.ts')));
   const editor=await vscode.window.showTextDocument(document); await editor.edit(edit=>edit.replace(new vscode.Range(0,0,document.lineCount,0),'latest unsaved'));
   const second=await read(); assert.ok(second.type==='document.snapshot'); assert.ok(second.payload.revision>first.payload.revision); assert.equal(second.payload.content,'latest unsaved');
  } finally {
   for (const doc of vscode.workspace.textDocuments.filter(doc=>doc.isDirty)) { await vscode.window.showTextDocument(doc); await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
   await vscode.commands.executeCommand('workbench.action.closeAllEditors'); sharing?.dispose(); host.dispose(); guest.dispose(); await relay.close(); await rm(root,{recursive:true,force:true});
  }
 });
 test('server restart rejects recovery of the old session and never restores old permissions', async () => {
  let relay=createRelayServer(); const host=new SessionClient(); const guest=new SessionClient();
  try {
   const url=await relay.listen(0); const port=Number(new URL(url).port); await host.connect(url); await guest.connect(url); await host.start('Owner');
   const prompt=next(host,'session.approvalRequested'); await guest.join(invite(host),'Viewer'); await prompt;
   const joined=next(guest,'session.joined'); await host.decide(host.pendingRequests[0].joinRequestId,true); await joined;
   const lost=new Promise<void>(resolve=>guest.once('disconnected',()=>resolve())); guest.disconnect(); await lost; await relay.close();
   assert.equal(guest.canReconnect,true); relay=createRelayServer(); await relay.listen(port);
   await assert.rejects(guest.reconnectAndRejoin(),e=>e instanceof SessionRequestError && e.code==='SESSION_NOT_FOUND');
   assert.equal(guest.state.kind,'idle'); assert.equal(guest.canReconnect,false); assert.equal(guest.availableFiles.length,0);
  } finally { host.dispose(); guest.dispose(); await relay.close(); }
 });
});
function scopeIdentity(scope: {sessionId:string;ownerId:string;scopeId:string}) { return {sessionId:scope.sessionId,ownerId:scope.ownerId,scopeId:scope.scopeId}; }
