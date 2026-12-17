import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sameOriginApiPath } from './document-path.ts';

test('a path on our own API goes through the panel proxy', () => {
  assert.equal(sameOriginApiPath('/v1/uploads/private?public_id=a&format=jpg'), '/api/v1/uploads/private?public_id=a&format=jpg');
  assert.equal(sameOriginApiPath('/v1/uploads/file/eventseva/x/y'), '/api/v1/uploads/file/eventseva/x/y');
});

test('anything that could leave this origin is not treated as a path', () => {
  // Protocol-relative: the browser would read this as another host.
  assert.equal(sameOriginApiPath('//evil.example.com/x'), null);
  assert.equal(sameOriginApiPath('https://evil.example.com/x'), null);
  assert.equal(sameOriginApiPath('javascript:alert(1)'), null);
  // Not an API path at all.
  assert.equal(sameOriginApiPath('/v2/somewhere'), null);
  assert.equal(sameOriginApiPath('/../etc/passwd'), null);
  assert.equal(sameOriginApiPath(undefined), null);
  assert.equal(sameOriginApiPath(null), null);
});
