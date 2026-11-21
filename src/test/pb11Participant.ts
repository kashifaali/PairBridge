import * as assert from 'node:assert/strict';
import { access, readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { SessionClient, SessionRequestError } from '../sessionClient';
import { FileSharing } from '../fileSharing';
import { reviewRoot } from '../sharingPolicy';
import { SharedTree } from '../sharedTree';
export async function scenario(owner: boolean, client: SessionClient, sharing: FileSharing, directory: string, root: string): Promise<void> {
 const mark = (name: string) => writeFile(join(directory, name), '{}');
 const until = async (check: () => boolean | Promise<boolean>, label: string) => {
  const deadline = Date.now() + 20000;
  while (!await check()) {
   for (const name of ['owner-error','viewer-error']) { try { throw new Error(await readFile(join(directory,name),'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { throw e; } } }
   if (Date.now() > deadline) { throw Error(label); } await new Promise(r=>setTimeout(r,40));
  }
 };
 const stage = (name: string) => until(async()=>{try{await access(join(directory,name));return true;}catch{return false;}},name);
 const tree = new SharedTree(client, sharing);
 try {
  if (owner) {
   await sharing.setScope((await reviewRoot(root)).scope); await stage('viewer-ready');
   await new Promise(r=>setTimeout(r,500)); const old=join(root,'old.ts'),next=join(root,'renamed.ts');
   await writeFile(old,'// saved\n'); const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(old)); const editor=await vscode.window.showTextDocument(doc);
   await editor.edit(e=>e.insert(new vscode.Position(0,0),'// dirty\n')); await sharing.share(doc); await stage('viewer-open');
   const previous=sharing.ownedFiles[0]; const edit=new vscode.WorkspaceEdit();edit.renameFile(vscode.Uri.file(old),vscode.Uri.file(next));assert.equal(await vscode.workspace.applyEdit(edit),true);await stage('viewer-renamed');
   await assert.rejects(client.request({protocolVersion:2,requestId:randomUUID(),type:'document.snapshot',payload:{...previous,revision:9999,content:'// stale'}}),e=>e instanceof SessionRequestError&&e.code==='FILE_NOT_SHARED');
   const current=await vscode.workspace.openTextDocument(vscode.Uri.file(next));assert.equal(current.isDirty,true); await current.save();await unlink(next);await stage('viewer-deleted');
   await writeFile(next,'// recreated\n');await stage('viewer-recreated');
   const lazy=new vscode.WorkspaceEdit();lazy.renameFile(vscode.Uri.file(next),vscode.Uri.file(join(root,'lazy.ts')));assert.equal(await vscode.workspace.applyEdit(lazy),true);await stage('viewer-lazy');
   const excluded=new vscode.WorkspaceEdit();excluded.renameFile(vscode.Uri.file(join(root,'lazy.ts')),vscode.Uri.file(join(root,'.env.secret')));assert.equal(await vscode.workspace.applyEdit(excluded),true);await stage('viewer-excluded');
   const folder=join(root,'folder');await mkdir(folder);const child=join(folder,'child.ts');await writeFile(child,'// nested\n');const nested=await vscode.workspace.openTextDocument(vscode.Uri.file(child));const ne=await vscode.window.showTextDocument(nested);await ne.edit(e=>e.insert(new vscode.Position(0,0),'// nested-dirty\n'));await sharing.share(nested);await stage('viewer-nested');
   const rename=new vscode.WorkspaceEdit();rename.renameFile(vscode.Uri.file(folder),vscode.Uri.file(join(root,'moved')));assert.equal(await vscode.workspace.applyEdit(rename),true);await stage('viewer-folder');
   const movedSource=await vscode.workspace.openTextDocument(vscode.Uri.file(join(root,'moved','child.ts'))); await vscode.window.showTextDocument(movedSource); await new Promise(r=>setTimeout(r,200));
   const outside=new vscode.WorkspaceEdit();outside.renameFile(vscode.Uri.file(join(root,'moved')),vscode.Uri.file(join(directory,'outside')));assert.equal(await vscode.workspace.applyEdit(outside),true);await stage('viewer-outside');
  } else {
   await until(()=>client.remoteScopes.length===1,'scope');let changes=0;client.on('file',m=>{if(m.type==='tree.changed'){changes++;}});await mark('viewer-ready');
   await until(()=>client.availableFiles.some(f=>f.relativePath==='old.ts'),'initial file');await until(()=>changes>0,'create invalidation');
   const old=client.availableFiles.find(f=>f.relativePath==='old.ts')!;await sharing.open(old);await mark('viewer-open');
   let renamed:vscode.TextDocument|undefined;
   await until(()=>{renamed=vscode.workspace.textDocuments.find(d=>!d.isClosed&&sharing.provider.fileFor(d.uri)?.relativePath==='renamed.ts');return !!renamed&&renamed.getText().startsWith('// dirty\n');},'dirty rename follow');await mark('viewer-renamed');
   await until(()=>renamed!.getText().includes('no longer available'),'delete invalidation');await mark('viewer-deleted');
   let fresh:vscode.TextEditor|undefined;
   await until(async()=>{tree.refresh();const node=tree.getChildren()[0];if(!node){return false;}tree.getChildren(node);await until(()=>!node.loading,'tree');const entry=node.children?.find(n=>n.label==='renamed.ts');if(!entry?.entry){return false;}fresh=await sharing.openEntry(node.scope!,entry.entry);return fresh.document.getText()==='// recreated\n';},'recreated bytes');
   assert.notEqual(fresh!.document.uri.toString(),renamed!.uri.toString());await mark('viewer-recreated');
   let lazy:vscode.TextDocument|undefined;await until(()=>{lazy=vscode.workspace.textDocuments.find(d=>!d.isClosed&&sharing.provider.fileFor(d.uri)?.relativePath==='lazy.ts');return !!lazy&&lazy.getText()==='// recreated\n';},'lazy rename');
   const uri=lazy!.uri;await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>t.input instanceof vscode.TabInputText&&t.input.uri.toString()===uri.toString()));await new Promise(r=>setTimeout(r,200));const reopened=await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));await until(()=>reopened.document.getText()==='// recreated\n','lazy reopen');await mark('viewer-lazy');
   await until(()=>reopened.document.getText().includes('no longer available'),'excluded move');await mark('viewer-excluded');
   await until(()=>client.availableFiles.some(f=>f.relativePath==='folder/child.ts'),'nested');await sharing.open(client.availableFiles.find(f=>f.relativePath==='folder/child.ts')!);await mark('viewer-nested');
   let moved:vscode.TextDocument|undefined;await until(()=>{moved=vscode.workspace.textDocuments.find(d=>!d.isClosed&&sharing.provider.fileFor(d.uri)?.relativePath==='moved/child.ts');return !!moved&&moved.getText().includes('nested-dirty');},'directory rename');await mark('viewer-folder');
   await until(()=>moved!.getText().includes('no longer available'),'outside move');await mark('viewer-outside');
  }
 } catch(e){await writeFile(join(directory,owner?'owner-error':'viewer-error'),String(e));throw e;}
 finally {tree.dispose();}
}
export async function run():Promise<void>{
 const dir=process.env.PB11_DIRECTORY!; const control=JSON.parse(await readFile(join(dir,'control.json'),'utf8'));
 const ext=vscode.extensions.all.find(e=>e.packageJSON.name==='pairbridge');if(ext){await ext.activate();}
 const client=new SessionClient();const sharing=new FileSharing(client);
 try{await client.connect(control.url);await client.join(control.invite,'Child');while(client.state.kind!=='member'){await new Promise(r=>setTimeout(r,40));}await scenario(control.owner==='guest',client,sharing,dir,control.root);}
 finally{for(const d of vscode.workspace.textDocuments.filter(d=>d.isDirty)){await vscode.window.showTextDocument(d);await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');}await vscode.commands.executeCommand('workbench.action.closeAllEditors');sharing.dispose();client.dispose();}
}
