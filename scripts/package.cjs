if (Number(process.versions.node.split('.')[0]) < 24) { console.error('PairBridge packaging verification requires Node.js 24 or newer.'); process.exit(1); }
const {build} = require('esbuild');
const {createVSIX} = require('@vscode/vsce');
const fs = require('node:fs/promises');
const {join,resolve} = require('node:path');
const {tmpdir} = require('node:os');
const {builtinModules} = require('node:module');
const {createHash} = require('node:crypto');
const yauzl = require('yauzl');
const root=resolve(__dirname,'..');
async function inspect(file) {
 return new Promise((resolve,reject)=>yauzl.open(file,{lazyEntries:true},(error,zip)=>{
  if(error) { reject(error); return; }
  const entries=[]; let manifest='';
  zip.on('error',reject);
  zip.on('entry',entry=>{
   entries.push(entry.fileName);
   if(entry.fileName!=='extension.vsixmanifest') { zip.readEntry(); return; }
   zip.openReadStream(entry,(failure,stream)=>{
    if(failure) { reject(failure); return; }
    stream.setEncoding('utf8'); stream.on('data',text=>{manifest+=text;}); stream.on('error',reject);
    stream.on('end',()=>zip.readEntry());
   });
  });
  zip.on('end',()=>resolve({entries,manifest})); zip.readEntry();
 }));
}
const notices=new Map();
async function collectNotice(input) {
 const absolute=await fs.realpath(resolve(root,input));
 if(!absolute.includes('node_modules')) { return; }
 let folder=require('node:path').dirname(absolute);
 while(folder!==require('node:path').dirname(folder)) {
  try {
   const pkg=JSON.parse(await fs.readFile(join(folder,'package.json'),'utf8'));
   if(pkg.name && pkg.version && folder.endsWith(join('node_modules',...pkg.name.split('/')))) {
    if(pkg.name.startsWith('@pairbridge/')) { return; }
    const key=pkg.name+'@'+pkg.version;
    if(!notices.has(key)) {
     const files=(await fs.readdir(folder)).filter(name=>/^(?:licen[cs]e|copying|notice)(?:[.\-_].*)?$/i.test(name));
     const texts=[];for(const file of files) { if((await fs.stat(join(folder,file))).isFile()) { texts.push(await fs.readFile(join(folder,file),'utf8')); } }
     if(!texts.length) { throw Error('Missing bundled dependency license: '+key); }
     notices.set(key,key+'\n'+texts.join('\n'));
    }
    return;
   }
  } catch(error) { if(error.code!=='ENOENT') { throw error; } }
  folder=require('node:path').dirname(folder);
 }
}
async function bundle(entry,outfile,external) {
 const result=await build({absWorkingDir:root,entryPoints:[entry],outfile,bundle:true,platform:'node',format:'cjs',target:'node22',minify:true,sourcemap:false,metafile:true,external});
 const builtins=new Set([...builtinModules,...builtinModules.map(name=>'node:'+name),...external]);
 for(const input of Object.keys(result.metafile.inputs)) { if(/(?:\/test\/|\.test\.|\/experiments\/)/.test(input)) { throw Error('Test source entered runtime bundle.'); } }
 for(const input of Object.keys(result.metafile.inputs)) { await collectNotice(input); }
 for(const output of Object.values(result.metafile.outputs)) {
  for(const item of output.imports) { if(item.external&&!builtins.has(item.path)) { throw Error('Unbundled runtime dependency: '+item.path); } }
 }
}
async function main() {
 const manifest=JSON.parse(await fs.readFile(join(root,'package.json'),'utf8'));
 const stage=await fs.mkdtemp(join(tmpdir(),'pairbridge-package-')); const output=join(root,'artifacts'); await fs.mkdir(output,{recursive:true});
 try {
  await fs.rm(join(output,'installed-verification.json'),{force:true});
  await fs.rm(join(output,'release-manifest.json'),{force:true});
  await fs.mkdir(join(stage,'dist')); await fs.mkdir(join(stage,'media'));
  const optional=['bufferutil','utf-8-validate'];
  await bundle('src/extension.ts',join(stage,'dist/extension.cjs'),['vscode',...optional]);
  await bundle('src/codexMcp.ts',join(stage,'dist/pairbridge-mcp.cjs'),[]);
  await bundle('packages/server/src/main.ts',join(output,'pairbridge-relay.cjs'),optional);
  const sessionAssets = ['session.css','session.js','link.svg','more.svg','shield.svg','folder.svg','refresh.svg','copy.svg','chevron.svg','plus.svg'];
  const packaged={...manifest,main:'./dist/extension.cjs',repository:{type:'git',url:'https://github.com/kashifaali/PairBridge.git'},files:['dist/extension.cjs','dist/pairbridge-mcp.cjs','media/pairbridge.svg','media/icon.png',...sessionAssets.map(name=>'media/session/'+name),'README.md','CHANGELOG.md','LICENSE','PRIVACY.md','THIRD_PARTY_NOTICES.txt']};
  for(const key of ['scripts','dependencies','devDependencies','overrides','packageManager']) { delete packaged[key]; }
  await fs.writeFile(join(stage,'package.json'),JSON.stringify(packaged,null,2));
  await fs.copyFile(join(root,'media/pairbridge.svg'),join(stage,'media/pairbridge.svg'));
  await fs.copyFile(join(root,'media/icon.png'),join(stage,'media/icon.png'));
  for(const name of ['LICENSE','PRIVACY.md']) { await fs.copyFile(join(root,name),join(stage,name)); }
  await fs.cp(join(root,'media/session'),join(stage,'media/session'),{recursive:true});
  await fs.copyFile(join(root,'README.md'),join(stage,'README.md'));
  await fs.copyFile(join(root,'CHANGELOG.md'),join(stage,'CHANGELOG.md'));
  const legal=[...notices].sort(([a],[b])=>a.localeCompare(b)).map(([,text])=>text).join('\n\n---\n\n');
  await fs.writeFile(join(stage,'THIRD_PARTY_NOTICES.txt'),legal); await fs.writeFile(join(output,'THIRD_PARTY_NOTICES.txt'),legal);
  const file=join(output,`pairbridge-${manifest.version}.vsix`);
  // Build an uploadable bundle. Publishing is a separate authorized action.
  await createVSIX({cwd:stage,packagePath:file,dependencies:false,skipLicense:false});
  const {entries,manifest:vsixManifest}=await inspect(file);
  const flags=vsixManifest.match(/<GalleryFlags>([^<]+)<\/GalleryFlags>/)?.[1].split(',');
  if(!flags?.includes('Public') || flags.includes('Preview')) { throw Error('Expected a stable Marketplace VSIX.'); }
  const allowed=new Set(['extension/package.json','extension/readme.md','extension/changelog.md','extension/media/pairbridge.svg','extension/media/icon.png','extension/LICENSE.txt','extension/PRIVACY.md','extension/dist/extension.cjs','extension/dist/pairbridge-mcp.cjs','extension/THIRD_PARTY_NOTICES.txt','extension.vsixmanifest','[Content_Types].xml']);
  for (const name of sessionAssets) { allowed.add('extension/media/session/'+name); }
  for(const name of entries) { if(!allowed.has(name)) { throw Error('Unexpected archive entry: '+name); } }
  for(const name of allowed) { if(!entries.includes(name)) { throw Error('Missing package entry: '+name); } }
  await fs.copyFile(join(root,'README.md'),join(output,'PAIRBRIDGE-SETUP.md'));
  const files=[`pairbridge-${manifest.version}.vsix`,'pairbridge-relay.cjs','PAIRBRIDGE-SETUP.md','THIRD_PARTY_NOTICES.txt'];
  const hashes={}; for(const name of files) { hashes[name]=createHash('sha256').update(await fs.readFile(join(output,name))).digest('hex'); }
  await fs.writeFile(join(output,'release-manifest.json'),JSON.stringify({extensionId:manifest.publisher+'.'+manifest.name,version:manifest.version,minimumVSCode:manifest.engines.vscode,relayNode:'24.x',sha256:hashes,archiveEntries:entries,twoLaptopGate:'pending manual verification'},null,2)+'\n');
  console.log('Release artifacts ready in artifacts/. Archive allowlist and bundled dependency checks passed.');
 } finally { await fs.rm(stage,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
