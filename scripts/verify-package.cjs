if (Number(process.versions.node.split('.')[0]) < 24) { console.error('PairBridge packaging verification requires Node.js 24 or newer.'); process.exit(1); }
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {join,resolve}=require('node:path');
const {tmpdir}=require('node:os');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createHash}=require('node:crypto');
const {createServer}=require('node:net');
const {io}=require('socket.io-client');
const {downloadAndUnzipVSCode,resolveCliArgsFromVSCodeExecutablePath,runTests}=require('@vscode/test-electron');
const root=resolve(__dirname,'..');
function cleanEnv() { const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','VSCODE_INSPECTOR_OPTIONS','VSCODE_IPC_HOOK_CLI']) { delete env[key]; }return env; }
async function command(executable,args,env) {
 const child=spawn(executable,args,{env,stdio:['ignore','pipe','pipe']});let output='';
 child.stdout.on('data',data=>{output+=data;});child.stderr.on('data',data=>{output+=data;});
 const timer=setTimeout(()=>child.kill('SIGTERM'),60000);
 try { const [code]=await once(child,'exit');assert.equal(code,0,output);return output; } finally {clearTimeout(timer);}
}
async function relayCheck(directory) {
 const standalone=join(directory,'pairbridge-relay.cjs');await fs.copyFile(join(root,'artifacts/pairbridge-relay.cjs'),standalone);
 const socketServer=createServer();socketServer.listen(0,'127.0.0.1');await once(socketServer,'listening');const port=socketServer.address().port;await new Promise(r=>socketServer.close(r));
 const relay=spawn(process.execPath,[standalone],{cwd:directory,env:{...process.env,PAIRBRIDGE_PORT:String(port)},stdio:['ignore','pipe','pipe']});
 let output='';relay.stdout.on('data',data=>{output+=data;});relay.stderr.on('data',data=>{output+=data;});
 const clients=[];
 try {
  const until=Date.now()+10000;while(!output.includes('listening at')) {if(relay.exitCode!==null||Date.now()>until) {throw Error('Standalone relay did not start: '+output);}await new Promise(r=>setTimeout(r,30));}
  const connect=async()=>{const socket=io(`http://127.0.0.1:${port}`,{transports:['websocket'],reconnection:false});clients.push(socket);await Promise.race([once(socket,'connect'),new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('Relay connect timeout')),5000);t.unref();})]);return socket;};
  const host=await connect(),guest=await connect();let request=0;
  const send=(socket,type,payload)=>socket.timeout(5000).emitWithAck('pairbridge:request',{protocolVersion:2,requestId:'package_'+(++request),type,payload});
  const created=await send(host,'session.create',{displayName:'Package host'});assert.equal(created.type,'session.created');
  const pending=await send(guest,'session.joinRequest',{inviteCode:created.payload.inviteCode,displayName:'Package guest'});assert.equal(pending.type,'session.joinPending');
  const denied=await send(guest,'file.open',{sessionId:created.payload.sessionId,ownerId:created.payload.participantId,fileId:'unknown'});assert.equal(denied.type,'error');assert.equal(denied.payload.code,'APPROVAL_REQUIRED');
  const joined=once(guest,'pairbridge:message');await send(host,'session.approve',{sessionId:created.payload.sessionId,joinRequestId:pending.payload.joinRequestId});assert.equal((await joined)[0].type,'session.joined');
  assert.equal((await send(host,'session.end',{sessionId:created.payload.sessionId})).type,'session.ended');
  assert.equal((await send(guest,'session.joinRequest',{inviteCode:created.payload.inviteCode,displayName:'Package guest'})).type,'error');
 } finally {for(const socket of clients){socket.disconnect();}relay.kill('SIGTERM');if(relay.exitCode===null){await once(relay,'exit');}}
}
async function main() {
 const manifest=JSON.parse(await fs.readFile(join(root,'package.json'),'utf8'));
 const release=JSON.parse(await fs.readFile(join(root,'artifacts/release-manifest.json'),'utf8'));
 for(const [name,expected] of Object.entries(release.sha256)) {
  const actual=createHash('sha256').update(await fs.readFile(join(root,'artifacts',name))).digest('hex');
  assert.equal(actual,expected,'Artifact checksum mismatch: '+name);
 }
 const directory=await fs.mkdtemp(join(tmpdir(),'pairbridge-installed-'));
 try {
  await relayCheck(directory);
  const editor=process.env.PAIRBRIDGE_TEST_VSCODE??await downloadAndUnzipVSCode('1.147.0');
  const user=join(directory,'user'),extensions=join(directory,'extensions'),driver=join(directory,'driver');
  await fs.mkdir(join(user,'User'),{recursive:true});await fs.writeFile(join(user,'User/settings.json'),JSON.stringify({'workbench.localHistory.enabled':false,'window.dialogStyle':'custom','telemetry.telemetryLevel':'off'}));
  await fs.mkdir(driver);await fs.writeFile(join(driver,'package.json'),JSON.stringify({name:'pairbridge-package-test-driver',publisher:'local-test',version:'0.0.1',engines:{vscode:'^1.145.0'}}));
  const [cli,...cliArgs]=resolveCliArgsFromVSCodeExecutablePath(editor,{reuseMachineInstall:true});
  const vsix=join(root,'artifacts',`pairbridge-${release.version}.vsix`);
  const linux=process.platform==='linux'?['--no-sandbox','--ozone-platform=x11']:[];
  await command(cli,[...cliArgs,'--user-data-dir='+user,'--extensions-dir='+extensions,'--install-extension',vsix,'--force',...linux],cleanEnv());
  const listed=await command(cli,[...cliArgs,'--user-data-dir='+user,'--extensions-dir='+extensions,'--list-extensions','--show-versions',...linux],cleanEnv());assert.ok(listed.toLowerCase().includes((release.extensionId+'@'+release.version).toLowerCase()),listed);
  // Copy the harness outside the checkout. PairBridge itself is installed, not loaded with --extensionDevelopmentPath.
  const harness=join(directory,'installed-test.cjs');await fs.copyFile(join(root,'scripts/installed-package-test.cjs'),harness);
  await runTests({vscodeExecutablePath:editor,extensionDevelopmentPath:driver,extensionTestsPath:harness,extensionTestsEnv:{...cleanEnv(),ELECTRON_RUN_AS_NODE:undefined,NODE_OPTIONS:undefined,VSCODE_INSPECTOR_OPTIONS:undefined,VSCODE_IPC_HOOK_CLI:undefined,PAIRBRIDGE_INSTALLED_TEST:directory,PAIRBRIDGE_EXPECTED_ID:release.extensionId,PAIRBRIDGE_EXPECTED_VERSION:release.version,PAIRBRIDGE_EXPECTED_PREVIEW:String(manifest.preview===true)},launchArgs:['--user-data-dir='+user,'--extensions-dir='+extensions,'--skip-welcome','--skip-release-notes','--disable-gpu',...linux]});
  const evidence=JSON.parse(await fs.readFile(join(directory,'installed-results.json'),'utf8'));
  assert.equal(evidence.passed,true);assert.equal(evidence.installedExtension,true);
  await fs.writeFile(join(root,'artifacts/installed-verification.json'),JSON.stringify({...evidence,relayStandalone:'passed: create/pending/denied-before-approval/approve/end/old invite denied',sha256:release.sha256,twoPhysicalLaptops:'pending manual verification'},null,2)+'\n');
  console.log('Installed release package and standalone relay verification passed. Physical two-laptop gate remains pending.');
 } finally {await fs.rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
