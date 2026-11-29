import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { GitHubAuth } from '../githubAuth';

suite('GitHub authentication flow', () => {
 test('opens PKCE login, verifies callback state, refreshes once and clears SecretStorage on sign-out', async () => {
  const user_id = '11111111-1111-4111-8111-111111111111';
  const profile = { user_id, username: 'VerifiedDev', avatar_url: 'https://avatars.githubusercontent.com/u/123' };
  const secrets = new Map<string,string>();
  const context = {
   extension: { id: 'KashifAli.pairbridge' },
   secrets: {
    get: async (key: string) => secrets.get(key),
    store: async (key: string, value: string) => { secrets.set(key,value); },
    delete: async (key: string) => { secrets.delete(key); }
   }
  };
  let launched: URL | undefined;
  let exchanged = 0, refreshed = 0, signedOut = 0;
  let flow: GitHubAuth | undefined;
  const fetcher: typeof fetch = async (input, init) => {
   const url = new URL(String(input));
   const headers = new Headers(init?.headers);
   switch (url.pathname) {
    case '/identity/config':
     assert.equal(headers.has('authorization'),false);
     return Response.json({ url: 'https://synthetic.supabase.co', publishableKey:'sb_publishable_synthetic' });
    case '/auth/v1/token': {
     const body = JSON.parse(String(init?.body));
     if (url.searchParams.get('grant_type') === 'pkce') {
      exchanged++;
      assert.equal(body.auth_code,'fake-auth-code');
      assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),launched?.searchParams.get('code_challenge'));
      return Response.json({ access_token:'initial',refresh_token:'rotate',expires_in:20,provider_token:'discard-me' });
     }
     refreshed++;
     assert.equal(body.refresh_token,'rotate');
     return Response.json({ access_token:'fresh',refresh_token:'fresh-refresh',expires_in:120 });
    }
    case '/rest/v1/rpc/pb_sync_profile':
     assert.equal(headers.get('authorization'),'Bearer fresh');
     return Response.json(profile);
    case '/auth/v1/logout':
     signedOut++;
     assert.equal(headers.get('authorization'),'Bearer fresh');
     return new Response(null,{status:204});
    default: throw new Error('Unexpected identity route.');
   }
  };
  try {
   flow = new GitHubAuth(context, () => {}, fetcher, async uri => { launched = new URL(uri.toString(true)); return true; });
   await flow.signIn();
   assert.equal(launched?.searchParams.get('provider'),'github');
   assert.equal(launched?.searchParams.get('code_challenge_method'),'s256');
   const callback = new URL(launched!.searchParams.get('redirect_to')!);
   assert.equal(callback.protocol,vscode.env.uriScheme+':');
   const browserUri = vscode.Uri.parse(launched!.href);
   const browserUrl = new URL(encodeURI(browserUri.toString(true)));
   assert.equal(browserUrl.searchParams.get('redirect_to'),callback.href);
   assert.match(callback.pathname,/^\/auth\/callback\/[A-Za-z0-9_-]{32}$/);
   const invalid = new URL(callback);
   invalid.pathname = '/auth/callback/' + 'A'.repeat(32);
   invalid.searchParams.set('code','fake-auth-code');
   await assert.rejects(flow.callback(vscode.Uri.parse(invalid.href)),/expired/);
   assert.equal(exchanged,0);
   callback.searchParams.set('code','fake-auth-code');
   await flow.callback(vscode.Uri.parse(callback.href));
   assert.deepEqual(flow.profile,profile);
   assert.equal(exchanged,1); assert.equal(refreshed,1);
   await assert.rejects(flow.callback(vscode.Uri.parse(callback.href)),/expired/);
   assert.equal(exchanged,1);
   assert.ok([...secrets.values()].every(value => !value.includes('discard-me')));
   await flow.signOut();
   assert.equal(flow.profile,undefined);
   assert.equal(secrets.size,0);
   assert.equal(signedOut,1);
   await assert.rejects(flow.token(),/Continue with GitHub/);
  } finally { flow?.dispose(); }
 });
});
