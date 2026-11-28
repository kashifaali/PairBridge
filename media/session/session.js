/* Runs only inside the session WebviewView. No network or workspace access. */
(() => {
 const vscode = acquireVsCodeApi();
 const app = document.getElementById('app');
 const icons = JSON.parse(app.dataset.icons);
 let state, revision = 0, review, screen = 'home', sending = false;
 let draft = { invite: '', name: '' };
 const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const icon = name => `<img class="icon" src="${esc(icons[name])}" alt="" width="16" height="16">`;
 const button = (label, action, kind = 'secondary', extra = '') => `<button type="button" class="${kind}" data-action="${action}" ${extra} ${sending || (state.busy && !review) ? 'disabled' : ''}>${label}</button>`;
 const card = content => `<div class="card">${content}</div>`;
 const heading = (title, extra = '') => `<div class="section-heading"><h2>${title}</h2>${extra}</div>`;
 const person = (name, role) => `<div class="person"><span class="avatar" aria-hidden="true">${esc(name.slice(0,2).toUpperCase())}</span><span class="name">${esc(name)}</span><small>${role}</small></div>`;
 const join = () => `<h1>Join your teammate</h1><p>Paste the invite code they shared with you.</p><form id="join"><label for="invite">Invite code</label><input id="invite" name="invite" autocomplete="off" spellcheck="false" maxlength="128" required value="${esc(draft.invite)}"><label for="name">Display name</label><input id="name" name="name" autocomplete="nickname" maxlength="80" required value="${esc(draft.name)}"><small>Display names are not verified identities.</small><button class="primary" ${sending ? 'disabled' : ''}>Request to join</button></form>${button('Back','back','quiet')}${card(icon('shield')+'<p>The host approves your request before you can browse any shared files.</p>')}`;
 const policyText = () => [
  'Always excluded: ' + review.mandatory.join(', '),
  'Generated/dependencies: ' + (review.generated.join(', ') || 'Explicitly included; mandatory exclusions still apply.'),
  'Additional exclusions: ' + (review.additional.join(', ') || 'None'),
  'Root .gitignore: ' + (review.gitignore ? 'Imported; nested files are not imported.' : 'Disabled in settings.'),
  '256 KiB UTF-8 per text file; 10 active buffers per owner; tree pages of 100.',
  'No symlinks, binary files or code execution. Untitled buffers require separate sharing.',
  'Only your reviewed folder is exposed. Your teammate cannot edit your files.'
 ].join('\n\n');
 const reviewScreen = () => `<h1>Review your folder</h1><p>Choose what your teammate can browse.</p>
  <div class="card folder-card"><div class="row between"><strong class="folder-name">${icon('folder')}${esc(review.folder.split(/[\\\\/]/).pop())}</strong>${button('Change','review:choose','quiet compact')}</div><p class="folder-path" title="${esc(review.folder)}">${esc(review.folder)}</p></div>
  ${heading('Sharing preview', '<button type="button" class="policy-info" popovertarget="sharing-policy" aria-label="Sharing policy and limits" title="' + esc(policyText()) + '">i</button>')}
  <div class="preview" tabindex="0" aria-label="Sharing preview">${review.entries.map(entry => `<div class="preview-row" title="${esc(entry.path + '\\n' + entry.reason)}"><span class="preview-state ${entry.allowed ? 'good' : 'warning'}" aria-label="${entry.allowed ? 'Exposed' : 'Excluded'}">${entry.allowed ? '✓' : '−'}</span><span class="preview-path">${esc(entry.path)}</span></div>`).join('') || '<p>No files in this preview.</p>'}</div>
  ${review.truncated ? '<small>First 200 entries shown. More files may be available.</small>' : ''}
  <div class="review-meta"><span class="row">${icon('shield')}Read-only access</span><span class="relay" title="${esc(review.relay)}">Relay: ${esc(review.relay)}</span></div>
  <div id="sharing-policy" popover role="dialog" aria-label="Sharing policy and limits"><div class="row between"><strong>Sharing policy</strong><button type="button" class="quiet compact" popovertarget="sharing-policy" popovertargetaction="hide" aria-label="Close sharing policy">Close</button></div><p class="policy-copy">${esc(policyText())}</p></div>`;
 const bottomActions = () => review
  ? `<div class="action-bar review-actions" aria-label="Folder review actions">${button(state.state.kind === 'idle' ? 'Confirm folder & start session' : 'Confirm & share folder','review:confirm','primary')}${button('Cancel','review:cancel','quiet compact')}</div>`
  : ['host','member'].includes(state.state.kind)
   ? `<div class="action-bar">${button(state.state.kind === 'host' ? 'End session' : 'Leave session',state.state.kind === 'host' ? 'endSession' : 'leaveSession','danger')}</div>`
   : '';
 const accountActions = ['githubSignIn','githubSignOut','githubSearch','githubRequest','githubAccept','githubDecline','githubCancel','githubReady','githubStopWaiting'];
 let searchDraft = '';
 const accountPanel = () => {
  const account = state.connections;
  if (!account) { return ''; }
  const notice = account.status ? `<small role="status">${esc(account.status)}</small>` : '';
  if (!account.profile) {
   return `${button('Continue with GitHub','githubSignIn','primary')}${notice}`;
  }
  const profile = account.profile;
  const identity = `<div class="row between"><span class="row"><img class="avatar" src="${esc(profile.avatar_url)}" width="22" height="22" alt=""> <strong>@${esc(profile.username)}</strong></span>${button('Sign out','githubSignOut','quiet compact')}</div>`;
  if (state.state.kind !== 'idle') { return card(identity); }
  const accountButton = (label, action, id) => button(label, action, 'quiet compact', `data-request="${esc(id)}"`);
  const results = account.profiles.map(person => card(`<div class="row between"><span class="row"><img class="avatar" src="${esc(person.avatar_url)}" width="22" height="22" alt="">@${esc(person.username)}</span>${accountButton('Request session','githubRequest',person.user_id)}</div>`)).join('');
  const requests = (account.requests || []).filter(request => !request.started_at).map(request => {
   const name = request.username ? '@' + request.username : 'Profile unavailable';
   const status = request.status[0].toUpperCase() + request.status.slice(1);
   let actions = '';
   if (request.status === 'pending') {
    actions = request.incoming ? accountButton('Accept','githubAccept',request.id) + accountButton('Decline','githubDecline',request.id)
     : accountButton('Cancel','githubCancel',request.id);
   }
   if (request.status === 'accepted') {
    actions = account.waiting === request.id ? accountButton('Stop waiting','githubStopWaiting',request.id)
     : accountButton('Ready','githubReady',request.id);
   }
   const presence = ['pending','accepted'].includes(request.status) ? ' · ' + (request.peer_online ? 'Online' : 'Offline') : '';
   return card(`<div class="row between"><strong>${esc(name)}</strong><small>${request.incoming ? 'Incoming' : 'Sent'} · ${status}${presence}</small></div><div class="row wrap">${actions}</div>`);
  }).join('');
  const recent = (account.recent || []).map(peer => card(`<div class="row between"><strong>${peer.username ? '@'+esc(peer.username) : 'Profile unavailable'}</strong>${peer.username ? accountButton('Connect again','githubRequest',peer.user_id) : ''}</div>`)).join('');
  return `${card(identity)}${notice}<form id="github-search"><label for="github-username">Find a teammate</label><input id="github-username" type="search" placeholder="GitHub username" autocomplete="off" spellcheck="false" minlength="2" maxlength="39" required value="${esc(searchDraft)}"><button class="secondary" ${sending || account.busy ? 'disabled' : ''}>Search</button></form>${results}${requests ? heading('Session requests')+requests : ''}${heading('Recent connections')}${recent || '<small>Accepted requests appear here.</small>'}`;
 };
 const home = () => {
  if (state.connecting) { return `${card('<strong>Connecting…</strong><p>No new access is granted before approval.</p>')}<p>Connection attempts time out automatically.</p>`; }
  if (state.state.kind === 'pending') { return `<span class="badge warning">Awaiting approval</span><h1>Almost connected.</h1><p>Your request has been sent. The host needs to approve you before you can view their shared code.</p>${card(`<strong class="row">${icon('shield')}No file access yet</strong><p>You haven’t shared your own folder. You can choose to share after joining.</p>`)}${button('Cancel request','cancelJoin')}`; }
  if (state.state.kind === 'idle') {
   if (state.state.reason) { return `${card(`<strong role="status">${esc(state.title)}</strong><p>${esc(state.detail)}</p>`)}${state.canReconnect ? button('Reconnect & request approval','reconnectSession','primary') : ''}${button('Start new session','startSession')}${button('Join session','joinForm','quiet')}`; }
   return `<div class="hero"><div class="hero-icon"><img class="brand-logo" src="${esc(icons.logo)}" width="28" height="28" alt="PairBridge"></div><h1>Good code.<br>Better together.</h1><p>Share code with a teammate,<br>right inside VS Code.</p></div>${state.connections ? button('Start with invite','startSession') : button('Start session','startSession','primary')}${button(state.connections ? 'Join with invite' : 'Join session','joinForm')}<small class="row">${icon('shield')}You choose what to share. Read-only.</small>`;
  }
  const host = state.state.kind === 'host';
  if (host && state.requests.length && screen !== 'manage') { return `${card('<div class="row between"><strong class="success">Session active</strong><span class="badge">Host</span></div><p>A teammate wants to join.</p>')}${heading('Join request',`<small>${state.requests.length} pending</small>`)}${state.requests.map(request => card(`<div class="row between"><strong>${esc(request.displayName)}</strong><span class="badge warning">Unverified name</span></div><p>Approving grants read-only access to your reviewed folder and shared files.</p>${button('Approve request','approve','primary',`data-request="${esc(request.joinRequestId)}"`)}${button('Reject','reject','secondary',`data-request="${esc(request.joinRequestId)}"`)}`)).join('')}<section>${heading('Your sharing')}<strong class="row">${icon('folder')}${esc(state.folder || 'No folder shared')}</strong><p>Check who sent the request with your teammate before approving.</p></section>`; }
  return `${card(`<div class="row between"><strong class="success">Session active</strong><span class="badge">${host ? 'Host' : 'Participant'}</span></div>`)}
   ${screen === 'manage' ? `<section class="management">${heading('Session controls')}${state.folder ? button('Change sharing folder','configureSharing')+button('Stop sharing folder','stopSharingFolder','danger') : ''}${state.actions.includes('stopSharing') ? button('Stop sharing a file','stopSharing') : ''}${state.actions.includes('revokeParticipant') ? button('Revoke participant access','revokeParticipant','danger') : ''}${button('Back','back','quiet')}</section>` : `
   ${host && state.state.inviteCode ? `<div class="invite-block">${heading('Invite a teammate')}<div class="invite-row"><code class="invite" title="${esc(state.state.inviteCode)}">${esc(state.state.inviteCode)}</code>${button(icon('copy'),'copyInviteCode','icon-button','aria-label="Copy invite code"')}</div><div class="row between"><small>10-minute invite</small>${button(icon('refresh')+'New invite','refreshInvite','quiet compact')}</div></div>` : ''}
   <section>${heading('Participants',`<small>${host && !state.peer ? '1' : '2'} / 2</small>`)}${person('You',host ? 'Host' : 'Participant')}${host ? (state.peer ? person(state.peer,'Participant') : '<small>Waiting for a teammate…</small>') : person('Session host','Host')}<small title="Confirm participant identity with your teammate before approving.">Names are unverified.</small></section>
   <section>${heading('Your sharing',button('Manage','manage','quiet compact'))}${card(`<strong class="folder-name">${icon('folder')}${esc(state.folder || 'No folder shared')}</strong>${state.folder ? '<span class="badge good">Read-only</span>' : button('Select & review folder','configureSharing')}`)}
   ${state.folder ? `<div class="row wrap sharing-links">${button(icon('plus')+'Share files','shareFiles','quiet compact')}${button('Current file','shareCurrentFile','quiet compact')}</div>` : ''}</section>
   <div class="browse-row">${button('Browse shared files','browseSharedFiles','quiet compact')}</div>`}`;

 };
 function render() {
  if (!state) { return; }
  const active = document.activeElement;
  const focus = active?.id;
  const action = active?.dataset?.action;
  const request = active?.dataset?.request;
  const selection = typeof active?.selectionStart === 'number' ? [active.selectionStart,active.selectionEnd] : undefined;
  app.classList.toggle('reviewing',!!review);
  app.innerHTML = `<div id="announcement" class="sr-only" role="status" aria-live="polite">${esc(state.title)}${sending || state.busy ? '. Working…' : ''}</div><div class="content">${review ? reviewScreen() : screen === 'join' && state.state.kind === 'idle' ? join() : accountPanel() + home()}</div>${bottomActions()}`;
  if (focus) {
   const input = document.getElementById(focus); input?.focus();
   if (input && selection) { input.setSelectionRange(...selection); }
  } else if (action) {
   [...app.querySelectorAll('button[data-action]')].find(button=>button.dataset.action===action && button.dataset.request===request)?.focus();
  }
  for (const element of app.querySelectorAll('[data-action]')) {
   const action = element.dataset.action;
   if (accountActions.includes(action) && state.connections && !state.connections.busy) { continue; }
   if (state.actions.includes(action) || ['joinForm','back','manage','browseSharedFiles','stopSharingFolder','approve','reject','showDiagnostics','clearDiagnostics'].includes(action) || action.startsWith('review:')) { continue; }
   element.disabled = true;
  }
 }
 app.addEventListener('input',event => { if (event.target.id === 'github-username') { searchDraft = event.target.value; } if (event.target.id === 'invite') { draft.invite = event.target.value; event.target.setCustomValidity(''); } if (event.target.id === 'name') { draft.name = event.target.value; document.getElementById('invite')?.setCustomValidity(''); } });
 app.addEventListener('submit',event => {
  event.preventDefault(); if (sending || state.busy) { return; }
  if (event.target.id === 'github-search') { send('githubSearch',searchDraft); return; }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(draft.invite.trim()) || !draft.name.trim()) { document.getElementById('invite').setCustomValidity('Enter a valid invite code and display name.'); document.getElementById('invite').reportValidity(); return; }
  send('joinSession',{inviteCode:draft.invite.trim(),displayName:draft.name.trim()});
 });
 function send(action,input) { sending = true; vscode.postMessage({type:'action',revision,action,input}); render(); }
 app.addEventListener('click',event => {
  const target = event.target.closest('button[data-action]'); if (!target || target.disabled) { return; }
  const action = target.dataset.action;
  if (action === 'joinForm') { screen = 'join'; render(); document.getElementById('invite')?.focus(); return; }
  if (action === 'manage' && !['host','member'].includes(state.state.kind)) { send('manageSession'); return; }
  if (action === 'back' || action === 'manage') { screen = action === 'back' ? 'home' : 'manage'; render(); app.querySelector('h1, .content button')?.focus(); return; }
  if (action.startsWith('review:')) { vscode.postMessage({type:'review',revision,choice:action.slice(7)}); return; }
  if (action === 'approve' || action === 'reject') { send('reviewJoinRequests',{joinRequestId:target.dataset.request,approve:action==='approve'}); return; }
  send(action,accountActions.includes(action) ? target.dataset.request : undefined);
 });
 window.addEventListener('message',event => {
  if (event.data.type !== 'state') { return; }
  const previous = state?.state.kind;
  state = event.data.model; revision = event.data.revision; review = event.data.review; sending = false;
  if (previous && previous !== state.state.kind) { screen = 'home'; draft = {invite:'',name:''}; }
  render();
  if (previous && previous !== state.state.kind) { const heading = app.querySelector('h1, .content strong'); if (heading) { heading.tabIndex = -1; heading.focus(); } }
 });
 vscode.postMessage({type:'ready'});
})();
