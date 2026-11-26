import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { sessionViewModel, permittedViewAction, escapeHtml } from '../sessionViewModel';

const idle = () => sessionViewModel({state:{kind:'idle'},busy:false,connecting:false,actions:['startSession','joinSession'],requests:[],canReconnect:false});
test('session view rejects arbitrary extension commands and privileged idle actions', () => {
 const model = idle();
 for (const action of ['workbench.action.terminal.new','endSession','revokeParticipant','browseSharedFiles','stopSharingFolder',null,{}]) { assert.equal(permittedViewAction(action,model),false); }
 assert.equal(permittedViewAction('joinSession',model),true);
});
test('busy and connecting views permit diagnostics but no session mutations', () => {
 for (const model of [{...idle(),busy:true},{...idle(),connecting:true}]) {
  assert.equal(permittedViewAction('startSession',model),false);
  assert.equal(permittedViewAction('showDiagnostics',model),true);
 }
});
test('stop folder requires an active role and an actually reviewed folder', () => {
 assert.equal(permittedViewAction('stopSharingFolder',{...idle(),folder:'demo'}),false);
 const model = {...idle(),state:{kind:'member' as const,sessionId:'s',participantId:'p',hostId:'h'}};
 assert.equal(permittedViewAction('stopSharingFolder',model),false);
 assert.equal(permittedViewAction('stopSharingFolder',{...model,folder:'demo'}),true);
 assert.equal(permittedViewAction('browseSharedFiles',model),true);
});
test('untrusted names and paths are escaped before embedding into HTML attributes', () => {
 assert.equal(escapeHtml('<img src="x" onerror=\'alert(1)\'>&'), '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt;&amp;');
});
for (const reason of ['disconnected','revoked','rejected','ended','left'] as const) {
 test(`terminal view explains ${reason} without claiming live content`, () => {
  const model = sessionViewModel({...idle(),state:{kind:'idle',reason}});
  assert.ok(model.title.length); assert.ok(model.detail.length);
  assert.equal(permittedViewAction('browseSharedFiles',model),false);
 });
}
