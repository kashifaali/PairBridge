// Browser-level UI check. Uses an existing Chromium executable, no project dependency install.
// PAIRBRIDGE_CHROMIUM=/path/to/chromium node scripts/test-session-browser.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const root = path.resolve(__dirname, '..');
async function main() {
 const wsFolder = (await fs.readdir(path.join(root,'node_modules/.pnpm'))).find(name=>name.startsWith('ws@'));
 const WebSocket = require(path.join(root,'node_modules/.pnpm',wsFolder,'node_modules/ws'));
 const executable = process.env.PAIRBRIDGE_CHROMIUM;
 assert.ok(executable,'Set PAIRBRIDGE_CHROMIUM to an installed Chromium executable.');
 const output = await fs.mkdtemp(path.join(tmpdir(),'pairbridge-session-browser-'));
 const server = createServer(async(req,res)=>{
  const file = /^\/(session\.(?:css|js)|(?:pairbridge|link|more|shield|folder|refresh|copy|chevron|plus)\.svg)$/.exec(req.url);
  if (!file) {res.writeHead(404);res.end();return;}
  try {res.setHeader('Content-Type',file[1].endsWith('.js')?'text/javascript':file[1].endsWith('.css')?'text/css':'image/svg+xml');res.end(await fs.readFile(path.join(root,file[1]==='pairbridge.svg'?'media':'media/session',file[1])));} catch {res.writeHead(500);res.end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin = 'http://127.0.0.1:'+server.address().port;
 const browser = spawn(executable,['--headless','--no-sandbox','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+path.join(output,'profile'),'about:blank'],{stdio:['ignore','ignore','pipe']});
 let socket;
 try {
  const address = await new Promise((resolve,reject)=>{
   let log='';const timer=setTimeout(()=>reject(Error('Chromium startup timeout')),15000);
   browser.stderr.on('data',chunk=>{log+=chunk;const match=/DevTools listening on (ws:\/\/\S+)/.exec(log);if(match){clearTimeout(timer);resolve(match[1]);}});
   browser.once('error',reject); browser.once('exit',()=>{clearTimeout(timer);reject(Error('Chromium exited: '+log));});
  });
  socket = new WebSocket(address);await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  let id=0;const pending=new Map();let sessionId;
  socket.on('message',data=>{const message=JSON.parse(data);const item=pending.get(message.id);if(item){clearTimeout(item.timer);pending.delete(message.id);message.error?item.reject(Error(message.error.message)):item.resolve(message.result);}});
  const send = (method,params={})=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject,timer:setTimeout(()=>reject(Error('CDP timeout: '+method)),10000)});socket.send(JSON.stringify({id:key,method,params,...(sessionId?{sessionId}:{})}));});
  const target = await send('Target.createTarget',{url:'about:blank'});
  sessionId=(await send('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
  await send('Page.enable');await send('Runtime.enable');
  const evaluate = async expression=>{const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails){throw Error(JSON.stringify(result.exceptionDetails));}return result.result.value;};
  const icons = Object.fromEntries(['link','more','shield','folder','refresh','copy','chevron','plus'].map(name=>[name,origin+'/'+name+'.svg']));
  icons.logo=origin+'/pairbridge.svg';
  const html = '<html><head><link rel="stylesheet" href="'+origin+'/session.css"></head><body><main id="app"></main></body></html>';
  const frame = (await send('Page.getFrameTree')).frameTree.frame.id;
  await send('Page.setDocumentContent',{frameId:frame,html});
  await evaluate(`document.getElementById('app').dataset.icons=${JSON.stringify(JSON.stringify(icons))};window.sent=[];window.acquireVsCodeApi=()=>({postMessage:message=>sent.push(message)});`);
  await evaluate(await fs.readFile(path.join(root,'media/session/session.js'),'utf8'));
  const base = {state:{kind:'idle'},title:'Ready to connect',detail:'',busy:false,connecting:false,actions:['startSession','joinSession'],requests:[],canReconnect:false};
  let revision=0;
  const render = async(model,review)=>{await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify({type:'state',revision:++revision,model,review})}}));`);};
  const click = selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const last = ()=>evaluate('sent[sent.length-1]');
  await render(base);await click('[data-action="joinForm"]');
  await evaluate('document.getElementById("invite").focus()');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await evaluate('document.activeElement.id'),'name');
  await evaluate(`for(const [key,value] of Object.entries({invite:'012345',name:'Developer B'})){const input=document.getElementById(key);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));}document.getElementById('join').requestSubmit();`);
  assert.deepEqual((await last()).input,{inviteCode:'012345',displayName:'Developer B'});
  const pendingModel={...base,state:{kind:'pending'},title:'Waiting for approval',actions:['cancelJoin']};
  await render(pendingModel);await click('[data-action="cancelJoin"]');assert.equal((await last()).action,'cancelJoin');
  const hostile='<img src=x onerror="window.injected=true">';
  const host={...base,state:{kind:'host',inviteCode:'8fd97b7f1a3aa03d80158701d31fff4c'},title:'Session active · Host',folder:'demo',requests:[{joinRequestId:'request1',displayName:hostile}],actions:['reviewJoinRequests','copyInviteCode','refreshInvite','endSession','configureSharing','shareFiles']};
  await render(host);assert.equal(await evaluate('window.injected'),undefined);
  await click('[popovertarget="invite-requests"]');
  assert.ok(await evaluate('document.getElementById("invite-requests").matches(":popover-open")'));
  await click('[data-action="approve"]');assert.deepEqual((await last()).input,{joinRequestId:'request1',approve:true});
  host.requests[0].displayName='Alex';
  const review={id:'review-demo',folder:'/tmp/demo',relay:'http://127.0.0.1:43123',entries:[{path:'src/demo.ts',allowed:true,reason:''},{path:'.env',allowed:false,reason:'Sensitive file'}],mandatory:['.env'],generated:['node_modules'],additional:[],gitignore:true,truncated:false};
  await render({...base,busy:true},review);assert.equal(await evaluate('document.querySelector(' + JSON.stringify('[data-action="review:confirm"]') + ').disabled'),false);
  await click('[data-action="review:confirm"]');assert.equal((await last()).choice,'confirm');
  assert.equal((await last()).reviewId,'review-demo');
  assert.equal(await evaluate(`document.querySelector('[data-action="review:confirm"]').textContent`),'Start session');
  const member={...base,state:{kind:'member'},title:'Session active · Participant',actions:['configureSharing','leaveSession']};
  const photo = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="gold"/></svg>');
  const signedIn = {...base,connections:{busy:false,online:true,profile:{username:'alice',avatar_url:photo},profiles:[{user_id:'bob',username:'bob',avatar_url:photo,online:true}],requests:[{id:'incoming_request',username:'charlie',status:'pending',incoming:true,peer_online:false}]}};
  await render(signedIn);
  assert.equal(await evaluate('document.querySelectorAll(".online-dot").length'),2);
  assert.equal(await evaluate('document.querySelector("#github-search button").getAttribute("aria-label")'),'Search GitHub users');
  assert.ok(await evaluate('(()=>{const input=document.querySelector("#github-username").getBoundingClientRect();const button=document.querySelector("#github-search button").getBoundingClientRect();return button.top>=input.top && button.bottom<=input.bottom;})()'));
  assert.equal(await evaluate('document.querySelector("#session-requests").matches(":popover-open")'),false);
  await click('#requests-toggle');
  assert.ok(await evaluate('document.querySelector("#session-requests").matches(":popover-open")'));
  await render(signedIn);
  assert.ok(await evaluate('document.querySelector("#session-requests").matches(":popover-open")'));
  await click('#session-requests [data-action=githubAccept]');
  assert.equal((await last()).input,'incoming_request');
  await render(signedIn);
  await click('#session-requests [popovertargetaction=hide]');
  await click('[data-action=joinForm]');
  assert.equal(await evaluate('document.querySelector("#name") === null'),true);
  await evaluate(`const field=document.querySelector('#invite');field.value='000123';field.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#join').requestSubmit();`);
  assert.deepEqual((await last()).input,{inviteCode:'000123'});
  await render({...member, peer:'alice',peerAvatar:photo,connections:signedIn.connections});
  assert.ok(await evaluate('document.querySelectorAll(".person")[1].textContent.includes("@alice") && !!document.querySelectorAll(".person")[1].querySelector("img.avatar")'));
  assert.equal(await evaluate('document.querySelector("[data-action=leaveSession]").getAttribute("aria-label")'),'Leave session');
  assert.equal(await evaluate('document.querySelector(".action-bar") === null'),true);
  await click('[data-action=leaveSession]');
  assert.equal((await last()).action,'leaveSession');
  const ai = {enabled:true, granted:true, canConsent:true, consent:true, attachmentName:'client.ts', attachmentId:'editor_1',
   answer:'Check your teammate’s field <img src=x onerror="window.injected=true">', references:[{path:'src/api.ts',line:12}]};
  await render({...member,assistant:ai});
  assert.equal(await evaluate('document.querySelector("#assistant-attach").checked'),false);
  await evaluate(`const aiField=document.querySelector('#assistant-question');aiField.value='Find the field mismatch';aiField.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#assistant-attach').click();document.querySelector('#assistant-form').requestSubmit();`);
  assert.deepEqual((await last()).input,{question:'Find the field mismatch',attach:'editor_1'});
  await render({...member,assistant:ai});
  assert.equal(await evaluate('document.querySelector("#assistant-attach").checked'),false);
  assert.equal(await evaluate('document.querySelector(".assistant-answer img")===null'),true);
  await click('[data-action=assistantOpen]');
  assert.equal((await last()).input,0);
  await render({...member,assistant:{...ai,granted:false,answer:undefined}});
  assert.equal(await evaluate('document.querySelector("#assistant-form")===null'),true);
  const scenes=[['idle',base],['host',{...host,requests:[]}],['participant',member],['waiting',pendingModel],['approval',host],['disconnected',{...base,state:{kind:'idle',reason:'disconnected'},title:'Disconnected · content unavailable',detail:'Reconnect with fresh approval.',canReconnect:true,actions:['startSession','joinSession','reconnectSession']}],['github-profile',signedIn]];
  for(const theme of ['dark','light','high-contrast']) {
   await evaluate(`document.body.className='vscode-${theme}';document.documentElement.style.cssText=${JSON.stringify('--vscode-font-family:Ubuntu,Arial,sans-serif;--vscode-foreground:#e8ebef;--vscode-sideBar-background:#181b20;--vscode-descriptionForeground:#abb4c2;--vscode-editorWidget-background:#20242b;--vscode-widget-border:#333a45;--vscode-button-background:#2875d5;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:#20242b;--vscode-button-secondaryForeground:#e8ebef;--vscode-textLink-foreground:#7ab4ff;--vscode-list-inactiveSelectionBackground:#243b58;--vscode-input-background:#101215;--vscode-input-foreground:#e8ebef;--vscode-focusBorder:#7ab4ff;--vscode-testing-iconPassed:#7dddb5;--vscode-errorForeground:#f4a1a1;--vscode-editorWarning-foreground:#f0cb82;--vscode-contrastBorder:#fff')};`);
   if(theme==='light'){await evaluate(`document.documentElement.style.setProperty('--vscode-foreground','#202020');document.documentElement.style.setProperty('--vscode-sideBar-background','#f3f3f3');document.documentElement.style.setProperty('--vscode-editorWidget-background','#fff');document.documentElement.style.setProperty('--vscode-descriptionForeground','#555');`);}
   for(const width of [280,336]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:860,deviceScaleFactor:1,mobile:false});
    for(const [name,model] of scenes) {
     await render(model);
     assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'),`${name} overflows at ${width}/${theme}`);
     await evaluate('Promise.all([...document.images].map(img=>img.decode()))');
     if(name==='github-profile') {
      const photos = await evaluate(`[...document.querySelectorAll('img.avatar')].map(img => {
       const style = getComputedStyle(img), {width,height} = img.getBoundingClientRect();
       return {width,height,padding:style.padding,radius:style.borderRadius,fit:style.objectFit};
      })`);
      assert.deepEqual(photos, Array(2).fill({width:28,height:28,padding:'0px',radius:'50%',fit:'cover'}));
     }
     if(width===336&&theme==='dark') {const shot=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(output,name+'.png'),Buffer.from(shot.data,'base64'));}
    }
    await render({...base,busy:true},review);assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
   }
  }
  await send('Emulation.setDeviceMetricsOverride',{width:280,height:420,deviceScaleFactor:1,mobile:false});
  await render({...host,requests:[]});assert.ok(await evaluate('document.documentElement.scrollHeight<=innerHeight'));
  assert.equal(await evaluate('document.querySelector("[data-action=shareCurrentFile]").disabled'),true);
  await click('[data-action="manage"]');assert.ok(await evaluate('document.body.textContent.includes("Session controls")'));
  await click('[data-action="stopSharingFolder"]');assert.equal((await last()).action,'stopSharingFolder');
  for(const width of [240,280,336]) {
   for(const height of [360,600,860]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    await render({...base,busy:true}, {...review, entries:Array.from({length:200},(_,i)=>({path:'src/long-folder-name/file-'+i+'.ts',allowed:true,reason:'Eligible text file'}))});
    assert.ok(await evaluate('document.documentElement.scrollHeight<=innerHeight && document.documentElement.scrollWidth<=innerWidth'));
    assert.ok(await evaluate('(()=>{const r=document.querySelector(".review-actions").getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight;})()'));
    await evaluate('document.querySelector(".content").scrollTop=10000');
    assert.ok(await evaluate('(()=>{const r=document.querySelector(".review-actions").getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight;})()'));
    await click('[popovertarget="sharing-policy"]');
    assert.ok(await evaluate('document.getElementById("sharing-policy").matches(":popover-open")'));
    assert.ok(await evaluate('document.getElementById("sharing-policy").textContent.includes("Always excluded: .env")'));
    await click('[popovertargetaction="hide"]');
   }
  }
  await send('Emulation.setDeviceMetricsOverride',{width:280,height:600,deviceScaleFactor:1,mobile:false});
  for(const [name,model,scope] of [['compact-review',{...base,busy:true},review],['compact-host',{...host,requests:[]}],['compact-idle',base]]) {
   await render(model,scope);await evaluate('Promise.all([...document.images].map(img=>img.decode()))');
   assert.equal(await evaluate('document.querySelector("header")'),null);
   assert.equal(await evaluate('document.querySelector("footer")'),null);
   assert.equal(await evaluate('document.body.textContent.includes("Help & diagnostics")'),false);
   if(name==='compact-idle'){assert.ok(await evaluate('document.querySelector(".brand-logo").src.endsWith("/pairbridge.svg")'));}
   if(name==='compact-review'){assert.equal(await evaluate('document.body.textContent.includes("preview entries; no content uploaded")'),false);}
   const shot=await send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(output,name+'.png'),Buffer.from(shot.data,'base64'));
  }
  const manifest=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
  const sessionMenus=manifest.contributes.menus['view/title'].filter(item=>item.when==='view == pairbridge.session');
  assert.ok(!sessionMenus.some(item=>item.command==='pairbridge.manageSession' || item.group==='navigation'));
  assert.deepEqual(sessionMenus.map(item=>item.command),['pairbridge.showDiagnostics','pairbridge.clearDiagnostics']);
  const views=manifest.contributes.views.pairbridge;
  assert.equal(views[0].initialSize,1);assert.equal(views[1].initialSize,1);
  for(const welcome of manifest.contributes.viewsWelcome.filter(item=>item.view==='pairbridge.sharedFiles')) {
   assert.ok(welcome.contents.startsWith('No files shared yet.'));
   assert.ok(!welcome.contents.includes('command:'));
  }
  console.log('PASS: six-digit join, signed-in identity, inline search, request popover, presence, session exit, legacy approval, escaping, keyboard navigation, management, 42 scene/theme/width layouts, round GitHub avatars, real logo, empty placeholders, policy popover, unavailable actions and fixed review buttons across 9 narrow/short viewports. Screenshots: '+output);
 } finally {socket?.close();browser.kill('SIGTERM');await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
