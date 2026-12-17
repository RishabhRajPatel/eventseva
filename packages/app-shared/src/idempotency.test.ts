// The rule that stops a retried booking becoming a second booking.
//
// The server keys on (customer, Idempotency-Key). A key minted inside each attempt therefore
// protects nothing: two attempts carry two keys and the server rightly treats them as two
// different requests. These tests pin the behaviour that makes the header mean what it says.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { idempotency, newKey } from './idempotency.ts';

const REQUEST = { serviceId: 's1', startsAt: '2026-12-01T18:00:00+05:30', planId: 'per_hour', expectedTotalPaise: 500_000 };

test('a retry of the same request carries the same key', () => {
  const keys = idempotency();
  const first = keys.keyFor(REQUEST);
  // The request timed out; the customer presses Book again with exactly the same thing.
  const retry = keys.keyFor(REQUEST);
  assert.equal(retry, first, 'a retry must reuse the key, or the server books twice');
});

test('a changed request is a different request and gets its own key', () => {
  const keys = idempotency();
  const first = keys.keyFor(REQUEST);
  // The vendor's price moved and the customer accepted the new one.
  const second = keys.keyFor({ ...REQUEST, expectedTotalPaise: 600_000 });
  assert.notEqual(second, first);
  // And that new one is itself stable.
  assert.equal(keys.keyFor({ ...REQUEST, expectedTotalPaise: 600_000 }), second);
});

test('key equality does not depend on how the object was built', () => {
  const keys = idempotency();
  const a = keys.keyFor({ serviceId: 's1', planId: 'per_hour' });
  const b = keys.keyFor({ serviceId: 's1', planId: 'per_hour' });
  assert.equal(b, a, 'a re-created but identical body is still the same request');
});

test('after a booking succeeds the next one is a new booking', () => {
  const keys = idempotency();
  const first = keys.keyFor(REQUEST);
  keys.done();
  // The customer books the very same thing again on purpose — a second slot, not a retry.
  assert.notEqual(keys.keyFor(REQUEST), first);
});

test('two queues never collide', () => {
  const a = idempotency('book');
  const b = idempotency('cart');
  assert.notEqual(a.keyFor(REQUEST), b.keyFor(REQUEST));
  assert.ok(a.keyFor(REQUEST).startsWith('book-'));
  assert.ok(b.keyFor(REQUEST).startsWith('cart-'));
});

test('the key is shaped the way the API will accept', () => {
  // checkout.controller.ts refuses anything but 8–64 of [A-Za-z0-9_-].
  for (const key of [newKey(), newKey('cart'), idempotency().keyFor(REQUEST)]) {
    assert.match(key, /^[A-Za-z0-9_-]{8,64}$/, key);
  }
});
