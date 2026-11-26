import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

function start(port: string): Promise<{ code: number | string | null | undefined; stderr: string }> {
 return new Promise(resolveResult => {
  execFile(process.execPath,[resolve(__dirname,'../main.js')],{timeout:5000,env:{...process.env,PAIRBRIDGE_PORT:port}},(error,_stdout,stderr)=>{
   resolveResult({code:error?.code,stderr});
  });
 });
}
test('CLI explains occupied relay port, exits unsuccessfully and leaves existing listener intact',async()=>{
 const occupied=createServer();occupied.listen(0,'127.0.0.1');await once(occupied,'listening');
 try {
  const address=occupied.address();assert.ok(address && typeof address!=='string');
  const result=await start(String(address.port));assert.equal(result.code,1);
  assert.match(result.stderr,/RELAY_PORT_IN_USE/);assert.ok(result.stderr.includes(String(address.port)));
  assert.match(result.stderr,/already in use/);assert.equal(occupied.listening,true);
 } finally {await new Promise<void>((resolveClose,reject)=>occupied.close(error=>error?reject(error):resolveClose()));}
});
for (const port of ['0','65536','PRIVATE_TOKEN_DO_NOT_LOG']) {
 test('CLI rejects invalid port configuration without echoing raw values: '+(port.includes('TOKEN')?'redacted':port),async()=>{
  const result=await start(port);assert.equal(result.code,1);assert.match(result.stderr,/RELAY_INVALID_PORT/);
  assert.ok(!result.stderr.includes('PRIVATE_TOKEN_DO_NOT_LOG'));
 });
}
