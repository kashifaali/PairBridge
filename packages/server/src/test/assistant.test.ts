import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { defaultSharingRules, type ClientMessage, type ServerMessage } from '@pairbridge/protocol';
import { SessionManager } from '../sessionManager';
import { createAssistant } from '../assistant';

test('Ask PairBridge uses two tools, returns verified evidence, and enforces consent and quotas', async () => {
 const sessions = new SessionManager();
 const send = (peer: string, type: ClientMessage['type'], payload: object, requestId = randomUUID(), internal = true) =>
  sessions.request(peer, { type, protocolVersion: 2, requestId, payload }, internal);
 let snapshotText = 'requireField("productId");';
 sessions.connect('owner', (message: ServerMessage) => {
  if (message.type !== 'source.request') { return; }
  const { sessionId, ownerId, scopeId, query } = message.payload;
  assert.ok(message.payload.grantId);
  const base = { sessionId, ownerId, scopeId };
  const file = { fileId: 'api-file', generation: 'generation', relativePath: 'api.ts' };
  const result = query.kind === 'tree' ? { kind: 'tree', page: { ...base, directoryId: query.directoryId, cursor: query.cursor,
   entries: [{ ...file, kind: 'file' }] } }
   : { kind: 'read', snapshot: { ...base, ...file, languageId: 'typescript', revision: 1, content: snapshotText } };
  void send('owner','source.result',{ sessionId, scopeId, result }, message.requestId as ReturnType<typeof randomUUID>);
 });
 sessions.connect('viewer', () => {});
 const start = await send('owner','session.create',{displayName:'Owner',quickJoin:true});
 assert.equal(start.type,'session.created');
 const {sessionId, inviteCode, participantId:ownerId} = start.payload;
 const admitted = await send('viewer','session.join',{inviteCode,displayName:'Viewer'});
 assert.equal(admitted.type,'session.admitted');
 const scopeId = 'scope';
 const scope = {sessionId,scopeId,ownerId};
 await send('owner','scope.set',{sessionId,scopeId,browse:true,rules:defaultSharingRules});
 const user = {userId:'allowed',sessionId:'login',expiresAt:Date.now()+120000};
 const ask = {sessionId,question:'Find the mismatch',attachment:{name:'client.ts',content:'send({itemId});'}};
 let calls=0;
 const grant = () => send('owner','assistant.grant',{...scope,viewerId:admitted.payload.participantId,grantId:randomUUID()});
 const revoke = () => send('owner','assistant.grant',{...scope,viewerId:null,grantId:null});
 let revokeDuringRequest = false;
 const fetcher: typeof fetch = async (_url, init) => {
  calls++;
  const body=JSON.parse(String(init?.body));
  assert.equal(body.store,false);
  const toolResults=body.input.filter((item: {type?:string})=>item.type==='function_call_output');
  if (revokeDuringRequest) { await revoke(); assert.ok(init?.signal?.aborted); }
  if (!toolResults.length) {
   assert.match(body.input[0].content, /client\.ts/);
   return Response.json({output:[{type:'function_call',name:'list_shared_files',call_id:'list',arguments:JSON.stringify({directoryId:'root',cursor:0})}]});
  }
  if (toolResults.length===1) {
   assert.equal(JSON.parse(toolResults[0].output).entries[0].relativePath,'api.ts');
   return Response.json({output:[{type:'function_call',name:'read_file_lines',call_id:'read',arguments:JSON.stringify({fileId:'api-file',startLine:1,endLine:1})}]});
  }
  const evidence=JSON.parse(toolResults[1].output);
  assert.equal(evidence.lines[0].text,snapshotText);
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({
   answer:'Check the required field.', references:[{readId:evidence.readId,line:1},{readId:evidence.readId,line:800},{readId:'made-up',line:1}]
  })}]}]});
 };
 const assistant = createAssistant(sessions,{OPENAI_API_KEY:'fixture'},fetcher);
 assert.equal((await assistant.ask('viewer',ask,user)).ok,false);
 assert.equal((await assistant.ask('viewer',ask)).ok,false);
 assert.equal((await assistant.ask('viewer',ask,{...user,expiresAt:Date.now()-1})).ok,false);
 assert.equal(assistant.status('viewer',sessionId,{...user,userId:'other'}).enabled,true);
 assert.equal(assistant.status('viewer',sessionId).enabled,false);
 assert.equal(calls,0);
 assert.equal((await grant()).type,'assistant.grantChanged');
 assert.equal((await send('viewer','tree.list',{...scope,purpose:'assistant',directoryId:'root',cursor:0},randomUUID(),false)).type,'error');
 const other = await assistant.ask('viewer',ask,{...user,userId:'other'});
 assert.equal(other.ok,true);
 const result=await assistant.ask('viewer',ask,user);
 assert.equal(result.ok,true);
 assert.deepEqual(result.references.map(ref=>[ref.file.relativePath,ref.line]),[['api.ts',1]]);
 snapshotText='requireField("itemId");';
 assert.equal((await assistant.ask('viewer',ask,user)).ok,true);
 await revoke();
 const before=calls;
 assert.equal((await assistant.ask('viewer',ask,user)).ok,false);
 assert.equal(calls,before);
 await grant();
 revokeDuringRequest=true;
 assert.equal((await assistant.ask('viewer',ask,user)).ok,false);
 assert.equal(calls,before+1);
 revokeDuringRequest = false;
 await grant();
 for (let index = 0; index < 7; index++) { assert.equal((await assistant.ask('viewer',ask,user)).ok,true); }
 const exhausted = calls;
 assert.equal((await assistant.ask('viewer',ask,user)).ok,false);
 assert.equal(calls,exhausted);
});
