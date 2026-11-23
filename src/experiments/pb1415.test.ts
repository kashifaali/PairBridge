import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { errorCodeSchema } from '@pairbridge/protocol';
import { DiagnosticBuffer, describeFailure, DIAGNOSTIC_LIMIT, DIAGNOSTIC_TTL_MS } from '../diagnostics';
import { sessionPresentation } from '../sessionPresentation';
import type { SessionState } from '../sessionClient';

const secret='PRIVATE_SOURCE_TOKEN_17391';
for (const code of errorCodeSchema.options) {
 test(`PB-15 ${code} shows stable guidance without trusting error payloads`,()=>{
  const error={code,message:`/home/private/.env ${secret}`,stack:secret,content:secret,inviteCode:secret};
  const f=describeFailure(error); assert.equal(f.code,code); assert.ok(f.message.length>5); assert.ok(f.next.length>5); assert.ok(!JSON.stringify(f).includes(secret));
 });
}
test('PB-15 raw source/path/token errors are never rendered or retained',()=>{
 const buffer=new DiagnosticBuffer();
 for(const error of [new Error(`/home/private/project.ts ${secret}`),secret,{code:secret,message:secret},undefined,new Error(`timeout ${secret}`),new Error(`binary ${secret}`)]) {
  const f=buffer.add('sharing',error); assert.ok(!JSON.stringify(f).includes(secret));
 }
 const log=buffer.render(); for(const value of [secret,'/home/private','.ts','stack','inviteCode']) { assert.ok(!log.includes(value)); }
});
test('PB-15 bounded records expire and explicit clear removes retained metadata',()=>{
 let now=100000000; const buffer=new DiagnosticBuffer(()=>now);
 for(let i=0;i<DIAGNOSTIC_LIMIT+30;i++) { buffer.add('browse',{code:'FILE_NOT_FOUND'}); }
 assert.equal(buffer.render().split('\n').length,DIAGNOSTIC_LIMIT+1);
 now+=DIAGNOSTIC_TTL_MS; assert.equal(buffer.render().split('\n').length,2); // header plus empty body
 buffer.add('session',{code:'NOT_AUTHORIZED'}); assert.ok(buffer.render().includes('NOT_AUTHORIZED'));
 buffer.clear(); assert.ok(!buffer.render().includes('NOT_AUTHORIZED'));
});
test('PB-15 even unexpected operation values cannot enter diagnostic metadata',()=>{
 const buffer=new DiagnosticBuffer(); buffer.add(secret as 'session',new Error(secret)); assert.ok(!buffer.render().includes(secret));
});
for(const reason of ['disconnected','revoked','ended','left','rejected'] as const) {
 test(`PB-14 ${reason} has textual meaning, recovery guidance and a theme icon`,()=>{
  const view=sessionPresentation({kind:'idle',reason}); assert.ok(view.title); assert.ok(view.detail); assert.ok(view.icon); assert.ok(!view.title.includes('Live'));
 });
}
test('PB-14 connecting/waiting cannot imply approved live access',()=>{
 const idle:SessionState={kind:'idle'};
 assert.equal(sessionPresentation(idle,true).title,'Connecting…');
 assert.match(sessionPresentation({kind:'pending',sessionId:'s',joinRequestId:'r'}).detail,/No file access/);
});
test('PB-14 native session view and management/diagnostics commands are contributed',()=>{
 const manifest=JSON.parse(readFileSync(resolve(__dirname,'../../package.json'),'utf8'));
 assert.equal(manifest.contributes.views.pairbridge[0].id,'pairbridge.session');
 for(const name of ['manageSession','showDiagnostics','clearDiagnostics']) { assert.ok(manifest.contributes.commands.some((c:{command:string})=>c.command==='pairbridge.'+name)); }
});

test('startup relay failure gives startup guidance without implying lost membership',()=>{
 const failure=describeFailure({code:'RELAY_UNAVAILABLE',message:secret});
 assert.equal(failure.code,'RELAY_UNAVAILABLE'); assert.match(failure.message,/No session was started/);
 assert.match(failure.next,/Start the relay/); assert.ok(!JSON.stringify(failure).includes(secret));
 assert.equal(describeFailure(new Error('Cannot connect to the PairBridge relay.')).code,'RELAY_UNAVAILABLE');
 assert.equal(describeFailure(new Error('PairBridge is disconnected.')).code,'CONNECTION_LOST');
});
