import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isId } from './ids.ts';

test('an id the API issued is an id', () => {
  assert.equal(isId('3f2504e0-4f89-41d3-9a0c-0305e82c3301'), true);
  // Postgres prints them in lower case, but a link someone copied may not have kept it.
  assert.equal(isId('3F2504E0-4F89-41D3-9A0C-0305E82C3301'), true);
});

test('what turns up in a URL instead', () => {
  // The case that rendered as a 500: a word where an id should be.
  assert.equal(isId('does-not-exist'), false);
  assert.equal(isId(''), false);
  assert.equal(isId(undefined), false);
  assert.equal(isId(null), false);
  // Right shape, wrong length, and a stray character inside one.
  assert.equal(isId('3f2504e0-4f89-41d3-9a0c-0305e82c330'), false);
  assert.equal(isId('3f2504e0-4f89-41d3-9a0c-0305e82c3301a'), false);
  assert.equal(isId('3f2504e0-4f89-41d3-9a0c-0305e82c33zz'), false);
  // No padding either side: a trailing newline or space must not pass.
  assert.equal(isId(' 3f2504e0-4f89-41d3-9a0c-0305e82c3301'), false);
  assert.equal(isId('3f2504e0-4f89-41d3-9a0c-0305e82c3301\n'), false);
  // A path dressed up as an id.
  assert.equal(isId('../../etc/passwd'), false);
});
