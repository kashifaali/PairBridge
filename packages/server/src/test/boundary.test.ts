import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateIncomingClientMessage } from '../index';

test('server boundary accepts a valid client request through the shared contract', () => {
	const request = { protocolVersion: 2, requestId: 'request_1', type: 'session.create', payload: { displayName: 'Kashif' } };
	const result = validateIncomingClientMessage(request);
	assert.equal(result.ok, true);
	if (result.ok && result.value.type === 'session.create') {
		assert.equal(result.value.payload.displayName, 'Kashif');
	}
});

test('server boundary rejects spoofed roles and missing fields with typed errors', () => {
	for (const payload of [{ displayName: 'Kashif', role: 'host' }, {}]) {
		const result = validateIncomingClientMessage({ protocolVersion: 2, requestId: 'request_1', type: 'session.create', payload });
		assert.equal(result.ok, false);
		if (!result.ok) {
			assert.equal(result.error.code, 'INVALID_MESSAGE');
		}
	}
});
