import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { SessionView } from '../sessionView';
import { sessionViewModel } from '../sessionViewModel';
import { reviewRoot } from '../sharingPolicy';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

suite('Figma session view bridge', function () {
 this.timeout(10000);
 test('rejects forged and stale messages; review confirmation and disposal settle safely', async () => {
  let receive: (input: unknown) => unknown = () => {};
  let dispose: () => void = () => {};
  let revision = 0;
  let reviewId: string | undefined;
  const waitForReview = async () => {
   const deadline = Date.now() + 5000;
   while (!reviewId) {
    if (Date.now() > deadline) { throw new Error('Review was not published after focusing the session view.'); }
    await new Promise(resolve => setTimeout(resolve,20));
   }
  };
  const calls: string[] = [];
  const model = sessionViewModel({state:{kind:'idle'},actions:['startSession'],busy:false,connecting:false,requests:[],canReconnect:false});
  const provider = new SessionView(vscode.Uri.file(join(__dirname,'../..')),()=>model,async action=>{calls.push(action);});
  const fake = {webview:{options:{},cspSource:'vscode-webview:',html:'',asWebviewUri:(uri:vscode.Uri)=>uri,
   onDidReceiveMessage:(listener:typeof receive)=>{receive=listener;return new vscode.Disposable(()=>{});},
   postMessage:(message:{revision:number;review?:{id:string}})=>{revision=message.revision;reviewId=message.review?.id;return Promise.resolve(true);}},
   onDidDispose:(listener:()=>void)=>{dispose=listener;return new vscode.Disposable(()=>{});}};
  provider.resolveWebviewView(fake as unknown as vscode.WebviewView);
  assert.match(fake.webview.html,/default-src 'none'/); assert.match(fake.webview.html,/script-src 'nonce-/);
  await receive({type:'ready'});
  await receive({type:'action',revision,action:'endSession'}); assert.deepEqual(calls,[]);
  await receive({type:'action',revision:revision-1,action:'startSession'}); assert.deepEqual(calls,[]);
  await receive({type:'action',revision,action:'startSession'}); assert.deepEqual(calls,['startSession']);
  const folder = await mkdtemp(join(tmpdir(),'pairbridge-webview-review-'));
  try {
   const review = await reviewRoot(folder);
   const pending = provider.confirmReview(review);
   await waitForReview();
   const revisionBeforeRefresh = revision;
   const firstReviewId = reviewId;
   provider.refresh();
   await receive({type:'review',reviewId:'a different review',revision,choice:'cancel'});
   await receive({type:'review',reviewId:firstReviewId,revision:revisionBeforeRefresh,choice:'confirm'});
   assert.equal(await pending,'confirm');
   const next = provider.confirmReview(review);
   await waitForReview();
   dispose(); assert.equal(await next,'cancel');
  } finally {provider.dispose(); await rm(folder,{recursive:true,force:true});}
 });
});
