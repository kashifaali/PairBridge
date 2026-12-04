import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasLikelyCredential } from '@pairbridge/protocol';

test('Ask PairBridge blocks common credential literals and connection secrets but allows references and field names', () => {
 for (const content of [
  'const clientSecret = "fake-test-value";',
  'api_key: `synthetic-key`',
  'const url = "postgresql://test:fixture@db.example.test/app";',
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  'token = "' + 'ghp_' + 'a'.repeat(36) + '"'
 ]) { assert.ok(hasLikelyCredential(content)); }
 for (const content of [
  'const apiKey = process.env.API_KEY;',
  'apiKey: string',
  'fetch("/api/products")',
  '{"itemId":"example"}'
 ]) { assert.ok(!hasLikelyCredential(content)); }
});
